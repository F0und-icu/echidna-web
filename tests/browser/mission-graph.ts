import assert from 'node:assert/strict';
import type {Page} from 'playwright-core';
import type {MissionSnapshot,WorkItem} from '../../shared/mission.js';
import {screenshot} from './support.ts';

/** Graph presentation uses coordinator facts; this fixture performs no mutations. */
export async function missionGraphChecks(workspace:Page,screenshots?:string) {
  const fixture:MissionSnapshot=await(await workspace.request.get('/api/missions')).json();
  const mission=fixture.missions.at(-1)!,original=fixture.items.find(item=>item.mission===mission.id&&item.state==='accepted')!;
  const attempt=fixture.attempts.findLast(attempt=>attempt.item===original.id)!,worker=fixture.workers.find(worker=>worker.id===attempt.worker)!;
  const idle=fixture.workers.find(candidate=>!candidate.commander&&candidate.id!==worker.id)!;
  const oldSession=attempt.session!,currentSession='graph-current-session';
  worker.sessions.push(currentSession);worker.session=currentSession;worker.sessionStates[currentSession]='active';worker.connected=true;worker.ready=false;
  idle.connected=true;idle.ready=true;
  const task=(id:string,title:string,dependencies:string[],state:WorkItem['state']='queued',owner:string|null=null):WorkItem=>({
    ...original,id,title,objective:'## Shared graph task\n\nRead the graph, claim work, and submit a report.',dependencies,state,worker:owner,
    eligibleWorkers:[worker.id,idle.id],blocker:null,dispatched:true,
  });
  const completed={...original,dependencies:[]};
  const waiting=task('graph-waiting','Verify the implementation',['graph-ready']),ready=task('graph-ready','Implement the change',[completed.id]);
  const running=task('graph-running','Inspect the workspace',[],'running',worker.id);
  // Dependants deliberately precede their prerequisite in the snapshot.
  fixture.missions=[{...mission,state:'active',report:null}];fixture.items=[waiting,ready,running,completed];
  fixture.attempts=fixture.attempts.filter(row=>row.item===completed.id);
  fixture.graph={revision:fixture.revision,paths:[],tasks:[
    {item:waiting.id,ready:false,reason:'Waiting for Implement the change to be accepted.',dependencies:[ready.id]},
    {item:ready.id,ready:true,reason:null,dependencies:[]},
    {item:running.id,ready:false,reason:'Claimed by '+worker.name,dependencies:[]},
    {item:completed.id,ready:false,reason:'Accepted',dependencies:[]},
  ],workers:[{worker:worker.id,state:'working',item:running.id},{worker:idle.id,state:'idle',item:null}]};
  const context=await workspace.context().browser()!.newContext({baseURL:new URL(workspace.url()).origin,viewport:{width:1672,height:941},hasTouch:true});
  const page=await context.newPage(),errors:string[]=[],inspected:string[]=[];let mutations=0;
  page.on('pageerror',error=>errors.push(error.message));
  page.on('request',request=>{if(!['GET','HEAD'].includes(request.method()))mutations++;});
  try {
    await page.route('**/api/missions',route=>route.fulfill({json:fixture}));
    await page.route('**/api/missions/command',route=>route.fulfill({status:400,json:{error:'Graph presentation is read-only.'}}));
    await page.route(url=>url.pathname==='/api/missions/inspect',route=>{
      const query=new URL(route.request().url()).searchParams;inspected.push(query.get('session')!);
      return route.fulfill({json:{messages:[
        {role:'user',text:'[Echidna graph wake; not a new operator instruction]\n{"mission":"fixture","item":"fixture-node"}',time:null,state:null},
        {role:'assistant',text:'## Task output\n\nConversation for **'+query.get('session')+'**.'+'\n\nReview note.'.repeat(24),time:null,state:null},
      ]}});
    });
    await page.goto('/missions?mission='+mission.id);
    const map=page.locator('.mission-map'),detail=page.locator('.mission-detail');
    await map.locator('.mission-task[data-task=graph-ready]').waitFor();
    await map.locator('.mission-canvas').press('m');
    const restore=page.getByRole('button',{name:'Restore Task map',exact:true});
    await restore.waitFor();
    assert.ok(await restore.evaluate(button=>button===document.activeElement));
    await restore.press('m');
    await page.getByRole('button',{name:'Maximize Task map',exact:true}).press('m');
    await restore.press('Escape');
    await page.getByRole('button',{name:'Maximize Task map',exact:true}).click();
    await page.getByRole('button',{name:'Fit map',exact:true}).click();
    assert.equal(await map.locator('select').count(),0,'graph controls use icon chips');
    assert.equal(await map.locator('.mission-task').count(),4,'unclaimed nodes stay in the graph');
    const workerNode=map.locator(`.mission-pool-worker[data-key="worker:${idle.id}"]`);
    assert.match(await workerNode.innerText(),/Idle · ready to claim/,'an idle worker with no assigned tasks remains visible');
    assert.equal(await map.locator('.mission-edges path[data-kind=dependency]').count(),2);
    const x=async(id:string)=>Number((await map.locator(`.mission-task[data-task="${id}"]`).getAttribute('transform'))!.match(/translate\(([^ ]+)/)![1]);
    assert.ok(await x(waiting.id)>await x(ready.id),'dependency depth does not depend on snapshot order');
    const readyCard=map.locator(`.mission-task[data-task="${ready.id}"]`),waitingCard=map.locator(`.mission-task[data-task="${waiting.id}"]`);
    assert.match(await readyCard.locator('.mission-task-title').allTextContents().then(lines=>lines.join(' ')),/Implement the change/);
    assert.match(await readyCard.locator('.mission-task-owner').textContent()??'',/Unclaimed/);
    const originalNode=await readyCard.elementHandle();
    await readyCard.press('Enter');
    assert.ok(await originalNode!.evaluate(node=>node.isConnected),'selecting a card preserves its SVG and running animations');
    assert.equal(await readyCard.getAttribute('data-relation'),'selected');
    const path=page.getByRole('button',{name:'Fit selected task path'});
    await path.click();
    await page.waitForFunction(()=>!document.querySelector('.mission-world')!.getAnimations().length);
    assert.ok(await map.evaluate(map=>{
      const stage=map.querySelector('.mission-map-stage')!.getBoundingClientRect();
      return [...map.querySelectorAll('.mission-task[data-relation] .mission-task-card')].every(card=>{
        const box=card.getBoundingClientRect();
        return box.left>=stage.left&&box.right<=stage.right&&box.top>=stage.top&&box.bottom<=stage.bottom;
      });
    }),'the selected path fits in the canvas');
    assert.equal(await map.locator(`.mission-task[data-task="${completed.id}"]`).getAttribute('data-relation'),'upstream');
    assert.equal(await waitingCard.getAttribute('data-relation'),'downstream');
    assert.equal(await map.locator('.mission-task.is-muted').count(),1,'only the unrelated branch is muted');
    assert.equal(await map.locator('.mission-edges path[data-kind=dependency][data-related=true]').count(),2);
    assert.equal(await map.locator('.mission-pool-card[data-relation=eligible]').count(),2,'unclaimed task highlights its configured eligible pool');
    await workerNode.click();
    assert.equal(await readyCard.getAttribute('data-relation'),'eligible');
    assert.equal(await waitingCard.getAttribute('data-relation'),'eligible');
    assert.equal(await map.locator(`.mission-task[data-task="${running.id}"]`).getAttribute('data-relation'),null,'another worker’s claim is not available to this child');
    await map.locator(`.mission-pool-worker[data-key="worker:${worker.id}"]`).click();
    assert.equal(await map.locator(`.mission-task[data-task="${running.id}"]`).getAttribute('data-relation'),'owned');
    await page.keyboard.press('Escape');
    await page.getByRole('button',{name:'Highlight ready tasks',exact:true}).click();
    assert.equal(await map.locator('.mission-task:not(.is-dimmed)').count(),1);
    assert.equal(await map.locator('.mission-task:not(.is-dimmed)').getAttribute('data-task'),ready.id);
    assert.equal(await page.getByRole('button',{name:'Highlight ready tasks',exact:true}).getAttribute('aria-pressed'),'true');
    await page.getByRole('button',{name:'Highlight all tasks',exact:true}).click();
    const search=page.getByRole('searchbox',{name:'Search tasks',exact:true});
    await page.getByRole('button',{name:'Highlight running tasks',exact:true}).click();
    await search.fill('implementation');
    await page.getByRole('button',{name:'Next matching task',exact:true}).click();
    assert.equal(await waitingCard.getAttribute('aria-pressed'),'true','search locates and selects the matching task');
    assert.equal(await waitingCard.evaluate(element=>element.classList.contains('is-dimmed')),false,'search reveals results outside the previous status filter');
    assert.match(await map.locator('.mission-map-search-count').textContent()??'',/1/);
    await search.fill('not-present-in-graph');
    assert.match(await map.locator('.mission-map-search-count').textContent()??'',/0/);
    assert.equal(await page.getByRole('button',{name:'Next matching task',exact:true}).isDisabled(),true);
    await search.fill('');
    await page.keyboard.press('Escape');
    const maximizeMap=page.getByRole('button',{name:'Maximize Task map',exact:true});
    if(await maximizeMap.isVisible())await maximizeMap.click();
    await page.getByRole('button',{name:'Fit map',exact:true}).click();
    await screenshot(page,screenshots,'mission-shared-task-graph.png');
    const beforePool=await map.locator('.mission-map-zoom').textContent();
    for(let index=0;index<10;index++)fixture.workers.push({...idle,id:'graph-extra-'+index,name:'Reusable specialist '+(index+1),session:null,sessions:[],sessionStates:{},connected:false,ready:false,settings:null});
    const poolRefresh=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/missions');
    await page.evaluate(()=>document.dispatchEvent(new Event('workspace-page-change')));await poolRefresh;
    await map.locator('.mission-pool-worker').nth(11).waitFor();
    await page.getByRole('button',{name:'Fit map',exact:true}).click();
    assert.equal(await map.locator('.mission-map-zoom').textContent(),beforePool,'a pool of 12 workers does not shrink the task graph');
    assert.ok(await map.locator('.mission-worker-pool').evaluate(element=>element.scrollWidth>element.clientWidth),'extra identities remain reachable in the compact pool strip');
    const pool=map.locator('.mission-worker-pool'),scrolled=await pool.evaluate(element=>{element.scrollLeft=element.scrollWidth-element.clientWidth;return element.scrollLeft;});
    assert.ok(scrolled>0);
    const retainedWorker=await workerNode.elementHandle();
    await page.getByRole('button',{name:'Browse tasks'}).click();
    const retainedRow=await map.locator('.mission-task-row').first().elementHandle();
    const scrolledRefresh=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/missions');
    await page.evaluate(()=>document.dispatchEvent(new Event('workspace-page-change')));await scrolledRefresh;
    assert.equal(await pool.evaluate(element=>element.scrollLeft),scrolled,'live updates retain access to the scrolled child pool');
    assert.ok(await retainedWorker!.evaluate(worker=>worker.isConnected),'unrelated updates keep the Session controls mounted');
    assert.ok(await retainedRow!.evaluate(row=>row.isConnected),'refreshing the same graph preserves task list buttons');
    await page.getByRole('button',{name:'Browse tasks'}).click();
    await pool.evaluate(element=>{element.scrollLeft=0;});
    await screenshot(page,screenshots,'mission-shared-task-graph-pool-12.png');
    await page.getByRole('button',{name:'Focus active tasks'}).click();
    await page.getByRole('button',{name:'Zoom in',exact:true}).click();
    await page.waitForFunction(()=>!document.querySelector('.mission-world')!.getAnimations().length);
    const mini=map.locator('.mission-minimap'),beforeDrag=await map.locator('.mission-world').getAttribute('transform');
    const box=(await mini.boundingBox())!;
    await page.mouse.move(box.x+38,box.y+33);await page.mouse.down();
    await page.mouse.move(box.x+56,box.y+40,{steps:4});await page.mouse.up();
    assert.notEqual(await map.locator('.mission-world').getAttribute('transform'),beforeDrag);
    await page.getByRole('button',{name:'Inspect selection'}).click();
    await page.getByRole('button',{name:'Maximize Task map',exact:true}).waitFor();
    await page.getByRole('button',{name:'Fit map',exact:true}).click();
    await map.locator(`.mission-task[data-task="${waiting.id}"]`).click();
    await detail.getByText('Waiting for Implement the change to be accepted.',{exact:true}).waitFor();
    assert.equal(await detail.getByRole('button',{name:'View conversation',exact:true}).count(),0,'unclaimed work does not open an unrelated Session');
    await detail.getByRole('button').filter({hasText:ready.title}).click();
    await detail.locator('h3').filter({hasText:ready.title}).waitFor();
    assert.equal(await detail.locator('.mission-task-readiness').innerText(),'Ready to claim');
    assert.deepEqual(await detail.locator('.mission-task-stages li').evaluateAll(stages=>stages.map(stage=>stage.getAttribute('data-observed'))),['true','false','false','false'],'publication does not fabricate a claim, report or acceptance');
    assert.equal(await detail.locator('.mission-prose h2').innerText(),'Shared graph task','task instructions retain Markdown rendering');
    const priorReport=fixture.reports.find(report=>report.id===attempt.report)!;
    fixture.attempts.push({...attempt,id:'graph-prior-attempt',item:ready.id,state:'failed',report:'graph-prior-report'});
    fixture.reports.push({...priorReport,id:'graph-prior-report',attempt:'graph-prior-attempt',decision:'returned',review:'Correct the earlier result before acceptance.'});
    const returnedRefresh=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/missions');
    await page.evaluate(()=>document.dispatchEvent(new Event('workspace-page-change')));await returnedRefresh;
    await detail.getByText('Correct the earlier result before acceptance.',{exact:true}).waitFor();
    assert.deepEqual(await detail.locator('.mission-task-stages li').evaluateAll(stages=>stages.map(stage=>stage.getAttribute('data-observed'))),['true','false','false','false'],'an old returned attempt does not claim or report the newly queued attempt');
    await page.setViewportSize({width:1280,height:800});
    await detail.getByRole('button',{name:'Locate on map',exact:true}).click();
    assert.equal(await readyCard.getAttribute('aria-pressed'),'true');
    await page.waitForFunction(()=>!document.querySelector('.mission-world')!.getAnimations().length);
    assert.ok(await readyCard.evaluate(task=>{
      const stage=task.closest('.mission-map-stage')!.getBoundingClientRect();
      return task.querySelector('.mission-task-card')!.getBoundingClientRect().top>=stage.top
        &&task.querySelector('.mission-task-evidence')!.getBoundingClientRect().bottom<=stage.bottom;
    }),'locating a task shows its whole card and check count on a laptop');
    await page.setViewportSize({width:1672,height:941});
    await detail.getByRole('button').filter({hasText:waiting.title}).click();
    await detail.locator('h3').filter({hasText:waiting.title}).waitFor();
    await detail.getByRole('button').filter({hasText:ready.title}).click();
    fixture.graph.tasks.find(task=>task.item===ready.id)!.ready=false;
    fixture.graph.tasks.find(task=>task.item===ready.id)!.reason='Waiting for the shared workspace.';
    const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/missions');
    await page.evaluate(()=>document.dispatchEvent(new Event('workspace-page-change')));await refreshed;
    await detail.getByText('Waiting for the shared workspace.',{exact:true}).waitFor();
    assert.equal(await map.locator(`.mission-task[data-task="${ready.id}"]`).getAttribute('data-phase'),'waiting','readiness refreshes from the graph projection');
    await map.locator(`.mission-task[data-task="${completed.id}"]`).press('Enter');
    assert.deepEqual(await detail.locator('.mission-task-stages li').evaluateAll(stages=>stages.map(stage=>stage.getAttribute('data-observed'))),['true','true','true','true']);
    await detail.getByRole('button',{name:'View report',exact:true}).click();
    await detail.locator('[role=tab][aria-selected=true]').filter({hasText:'Results'}).waitFor();
    await map.locator(`.mission-task[data-task="${completed.id}"]`).press('Enter');
    await detail.getByRole('button',{name:'View conversation',exact:true}).click();
    await detail.locator('.mission-transcript strong').filter({hasText:oldSession}).waitFor();
    const wake=detail.locator('.mission-handoff');
    assert.equal(await wake.locator('summary').innerText(),'Graph work available · original handoff');
    assert.equal(await wake.evaluate(element=>(element as HTMLDetailsElement).open),false,'graph wake envelopes do not bury child output');
    await wake.locator('summary').click();
    assert.match(await wake.locator('pre').innerText(),/"item":"fixture-node"/,'the original host input remains available');
    assert.equal(await page.getByRole('button',{name:'Session history',exact:true}).getAttribute('data-session'),oldSession,'task output opens its actual attempt, not the worker’s newest Session');
    assert.ok(inspected.includes(oldSession));
    const transcript=detail.locator('.mission-transcript[aria-busy=false]');
    const readingAt=await transcript.evaluate(log=>{log.scrollTop=180;return log.scrollTop;});
    assert.ok(readingAt>0);
    await map.locator('.mission-task[data-task="'+completed.id+'"]').press('Enter');
    await detail.getByRole('button',{name:'View conversation',exact:true}).click();
    assert.equal(await transcript.evaluate(log=>log.scrollTop),readingAt,'returning from a task restores the same reading position');
    for(const width of [820,320,390]){
      await page.setViewportSize({width,height:844});
      assert.ok(await page.locator('.mission-tabs').evaluate(tabs=>tabs.scrollWidth<=tabs.clientWidth),'all Command views fit at '+width);
      assert.ok(await page.locator('.mission-tabs button span').evaluateAll(labels=>
        labels.every(el=>el.clientHeight<=parseFloat(getComputedStyle(el).lineHeight)+1)),'view names stay on one line at '+width);
    }
    await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    assert.ok(await map.evaluate(element=>element.scrollWidth<=element.clientWidth),'graph chips fit the mobile panel');
    assert.ok(await map.locator('.mission-map-filters').evaluate(bar=>bar.scrollWidth<=bar.clientWidth),'all status filters are visible on mobile');
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'graph view does not widen the mobile page');
    await page.getByRole('button',{name:'Browse tasks'}).tap();
    const list=map.getByRole('group',{name:'Task list'});
    await list.waitFor();
    assert.equal(await list.getByRole('button').count(),fixture.items.length);
    await screenshot(page,screenshots,'mission-task-list-mobile.png');
    await page.getByRole('button',{name:'Highlight running tasks'}).tap();
    assert.equal(await list.getByRole('button').count(),1);
    await list.getByRole('button').tap();
    await list.waitFor({state:'hidden'});
    assert.equal(await map.locator('.mission-task[aria-pressed=true]').getAttribute('data-task'),running.id);
    await page.getByRole('button',{name:'Highlight all tasks'}).tap();
    await page.waitForFunction(()=>!document.querySelector('.mission-world')!.getAnimations().length);
    const canvas=map.locator('.mission-canvas'),zoom=map.locator('.mission-map-zoom');
    const surface=(await canvas.boundingBox())!,cx=surface.x+surface.width/2,y=surface.y+surface.height/2;
    const beforePinch=Number.parseInt(await zoom.innerText());
    const cdp=await context.newCDPSession(page);
    const pair=(gap:number)=>[{x:cx-gap,y,id:0},{x:cx+gap,y,id:1}];
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:pair(34)});
    await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:pair(48)});
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await cdp.detach();
    assert.ok(Number.parseInt(await zoom.innerText())>beforePinch,'pinch zooms on the canvas');
    await page.getByRole('button',{name:'Focus selection',exact:true}).tap();
    await screenshot(page,screenshots,'mission-shared-task-graph-mobile.png');
    const main=fixture.workers.find(w=>w.commander)!;
    fixture.workers=fixture.workers.map(w=>w===main?{...w,connected:true,ready:true,recovery:'context',recoveryRequired:true}:w);
    idle.recovery='resume';
    await page.evaluate(()=>document.dispatchEvent(new Event('workspace-page-change')));
    await map.locator('.mission-map-node[data-kind=commander][data-state=recovery]').waitFor({state:'attached'});
    await map.locator('.mission-pool-worker[data-state=recovery]').waitFor({state:'attached'});
    delete idle.recovery;
    fixture.workers=fixture.workers.map(w=>w.commander?main:w);
    await page.setViewportSize({width:1672,height:941});
    const refresh=async()=>{
      const reply=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/missions');
      await page.evaluate(()=>document.dispatchEvent(new Event('workspace-page-change')));await reply;
    };
    completed.question='Did the import lose the empty owner?';
    priorReport.conclusion='excluded';priorReport.summary='[excluded] The source and import each have one empty owner.';
    worker.activity='Reading sample';worker.activityTime='2026-12-12T08:00:00.000Z';
    await refresh();
    const source=map.locator(`.mission-task[data-task="${completed.id}"]`);
    await source.locator('.mission-task-status').filter({hasText:'Excluded'}).waitFor();
    await source.press('Enter');
    await detail.getByText(completed.question,{exact:true}).waitFor();
    await map.getByRole('button',{name:'Fit map',exact:true}).click();
    await page.waitForFunction(()=>!document.querySelector('.mission-world')!.getAnimations().length);
    const beforeBranch=await map.locator('.mission-world').getAttribute('transform');
    const branch=task('repair','Repair the filter',[completed.id]);branch.dispatched=false;
    fixture.items.push(branch);
    const branchState={item:branch.id,ready:false,reason:'Choose a route.',dependencies:[],waitingDecision:[completed.id]};
    fixture.graph.tasks.push(branchState);await refresh();
    const route=map.locator('.mission-edges [data-route=pending]');
    await route.waitFor({state:'attached'});
    assert.equal(await source.getAttribute('aria-pressed'),'true');
    assert.equal(await map.locator('.mission-world').getAttribute('transform'),beforeBranch,'adding a branch preserves the camera');
    await route.press('Enter');
    await detail.locator('.mission-route[data-pending=true]').waitFor();
    const live=map.locator('[data-task=graph-running].mission-task'),mounted=await live.elementHandle();
    worker.activity='Running checks';await refresh();
    await live.locator('.mission-task-evidence').filter({hasText:'Running checks'}).waitFor();
    assert.ok(await live.evaluate(card=>{
      const bounds=card.querySelector('.mission-task-card')!.getBoundingClientRect();
      const activity=card.querySelector('.mission-task-evidence')!.getBoundingClientRect();
      const title=card.querySelector('.mission-task-title')!.getBoundingClientRect();
      return activity.top>=title.bottom-1&&activity.bottom<=bounds.bottom+1&&activity.left>=bounds.left-1&&activity.right<=bounds.right+1;
    }),'the live activity fits below the title at overview zoom');
    assert.ok(await mounted!.evaluate(node=>node.isConnected),'activity updates do not recreate cards');
    await screenshot(page,screenshots,'mission-awaiting-decision.png');
    await live.press('Enter');
    const metadata=detail.locator('.mission-task-metadata');
    await metadata.locator('summary').click();
    worker.activity='Comparing rows';await refresh();
    await detail.getByText(/Comparing rows/).waitFor({state:'attached'});
    assert.ok(await metadata.evaluate(el=>(el as HTMLDetailsElement).open),'live updates keep execution details open');
    const tap=await route.evaluate(el=>{
      const path=el as SVGPathElement;
      const mid=path.getPointAtLength(path.getTotalLength()/2).matrixTransform(path.getScreenCTM()!);
      return {x:mid.x,y:mid.y+7};
    });
    await page.touchscreen.tap(tap.x,tap.y);
    await detail.locator('.mission-route[data-pending=true]').waitFor();
    branch.dispatched=true;branch.decisions=[{reports:[priorReport.id],reason:'The import preserved all rows. Change only the filter.',time:worker.activityTime}];
    Object.assign(branchState,{waitingDecision:undefined,ready:true,reason:null});
    await refresh();
    await map.locator('.mission-edges [data-route=chosen]').waitFor({state:'attached'});
    await detail.getByText(branch.decisions[0].reason,{exact:true}).waitFor();
    await screenshot(page,screenshots,'mission-route-evidence.png');
    await page.setViewportSize({width:390,height:844});
    await detail.locator('.mission-route').scrollIntoViewIfNeeded();
    assert.ok(await detail.locator('.mission-route').evaluate(element=>element.scrollWidth<=element.clientWidth));
    await screenshot(page,screenshots,'mission-route-evidence-mobile.png');
    await detail.locator('.mission-route button').click();
    await detail.getByText(priorReport.summary,{exact:true}).first().waitFor();
    assert.equal(mutations,0);assert.deepEqual(errors,[]);
  }finally{await context.close();}
  await largeGraphChecks(workspace,fixture,screenshots);
  await progressPathChecks(workspace,fixture,screenshots);
}

async function progressPathChecks(workspace:Page,source:MissionSnapshot,screenshots?:string) {
  const fixture=structuredClone(source),mission=fixture.missions[0],template=fixture.items.find(t=>t.state==='accepted')!;
  const attempt=fixture.attempts.find(a=>a.item===template.id)!,report=fixture.reports.find(r=>r.id===attempt.report)!;
  const criteria=['All rows are visible','Original order is preserved'];
  Object.assign(mission,{title:'Restore missing rows',goal:'Show every imported row without changing the original order.',acceptance:criteria,verification:[]});
  fixture.events=[];fixture.attempts=[];fixture.reports=[];fixture.items=[];
  fixture.workers=fixture.workers.filter(w=>w.commander||w.id===attempt.worker);
  const add=(id:string,title:string,dependencies:string[],summary:string,reason?:string,question?:string)=>{
    const decisions=reason?[{reports:dependencies.map(d=>'r-'+d),reason,time:report.submitted}]:undefined;
    fixture.items.push({...template,id,title,question,dependencies,decisions});
    fixture.attempts.push({...attempt,id:'a-'+id,item:id,report:'r-'+id});
    fixture.reports.push({...report,id:'r-'+id,attempt:'a-'+id,summary,conclusion:question?'supported':undefined});
  };
  add('import','Compare the input and import',[],'Both have 120 rows, including 4 with no owner.');
  add('cache','Test a clean cache',[],'Refreshing the cache leaves the count at 116.');
  fixture.items[1].stop={kind:'excluded',reason:'The cache does not affect the missing rows.',time:report.submitted};
  add('filter','Isolate the filter',['import'],'Filtering removes exactly the four unassigned rows.','The loss happens after import.','Does the owner filter skip empty values?');
  add('order','Capture the original order',['import'],'Saved the sequence of all 120 IDs.','Use the original IDs as a control.');
  add('fix','Keep unassigned rows',['filter'],'The list now includes unassigned rows.','Only apply the owner check when a filter is selected.');
  add('verify','Verify the result',['fix','order'],'All 120 rows match the original sequence.','Compare the repaired output with the saved IDs.');
  fixture.graph={revision:fixture.revision,paths:[],workers:[],tasks:fixture.items.map(i=>({
    item:i.id,ready:false,reason:'Task is accepted.',dependencies:[],needsPlan:i.id==='verify',
  }))};
  const context=await workspace.context().browser()!.newContext({baseURL:new URL(workspace.url()).origin,viewport:{width:1672,height:941},hasTouch:true});
  const page=await context.newPage(),errors:string[]=[],writes:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('request',request=>{if(!['GET','HEAD'].includes(request.method()))writes.push(request.method());});
  try{
    await page.route('**/api/missions',route=>route.fulfill({json:fixture}));
    await page.route('**/api/missions/command',route=>route.fulfill({status:400,json:{error:'Read-only path.'}}));
    await page.goto('/missions?mission='+mission.id);
    const map=page.locator('.mission-map'),panel=map.getByRole('region',{name:'Mission progress path'});
    const open=map.getByRole('button',{name:'Show progress path'});
    await page.getByRole('button',{name:'Maximize Task map',exact:true}).click();
    await map.getByRole('button',{name:'Highlight running tasks'}).click();
    await open.click();
    await panel.getByText('1 awaiting a decision').waitFor();
    assert.equal(await panel.locator('.mission-path-level').count(),4);
    assert.equal(await panel.locator('.mission-path-level').first().locator('button').count(),2);
    assert.match(await panel.locator('[data-mode=pending]').innerText(),/Commander to decide/);
    assert.match(await panel.locator('[data-mode=excluded]').innerText(),/cache does not affect/);
    assert.equal(await panel.locator('.mission-path-end').count(),0);
    await page.keyboard.press('Escape');await panel.waitFor({state:'hidden'});
    assert.ok(await open.evaluate(btn=>btn===document.activeElement));
    await open.click();
    mission.state='completed';mission.report='Verified every row and its position.';
    mission.verification=criteria.map((criterion,i)=>({criterion,reports:[i?'r-verify':'r-fix']}));
    fixture.graph.tasks.at(-1)!.needsPlan=false;
    fixture.graph.paths=[
      {mission:mission.id,criterion:criteria[0],items:['import','filter','fix'],ends:['fix']},
      {mission:mission.id,criterion:criteria[1],items:['import','filter','order','fix','verify'],ends:['verify']},
    ];
    await page.evaluate(()=>document.dispatchEvent(new Event('workspace-page-change')));
    await panel.getByText('Verified path',{exact:true}).waitFor();
    const steps=panel.locator('.mission-path-level .mission-path-step');
    assert.equal(await steps.count(),5);
    assert.match(await steps.last().innerText(),/From T05 \+ T04/);
    assert.match(await steps.last().innerText(),/All 120 rows match/);
    assert.equal(await panel.locator('.mission-path-other button').count(),1);
    assert.equal(await map.locator('.mission-task[data-verified=direct]').count(),2);
    assert.equal(await map.locator('.mission-edges path[data-verified][data-route=chosen]').count(),5);
    await screenshot(page,screenshots,'mission-progress-path.png');
    await panel.getByRole('button',{name:'Back to task map'}).click();
    await map.getByRole('button',{name:'Highlight all tasks'}).click();
    await map.getByRole('button',{name:'Fit map',exact:true}).click();
    await page.waitForFunction(()=>!document.querySelector('.mission-world')!.getAnimations().length);
    const merge=map.locator('.mission-edges [data-from="task:order"][data-to="task:verify"]');
    assert.ok(await merge.evaluate(edge=>{
      const path=edge as SVGPathElement,world=path.closest('.mission-world')!;
      const boxes=Array.from(world.querySelectorAll('.mission-task-card,.mission-map-node[data-kind=report]'),el=>el.getBoundingClientRect());
      for(let d=0;d<=path.getTotalLength();d+=4){
        const p=path.getPointAtLength(d).matrixTransform(path.getScreenCTM()!);
        if(boxes.some(b=>b.left<p.x&&p.x<b.right&&b.top<p.y&&p.y<b.bottom))return false;
      }
      return true;
    }),'a cross-level merge clears intermediate cards and report labels');
    await screenshot(page,screenshots,'mission-verified-map.png');
    await map.getByRole('button',{name:'Highlight running tasks'}).click();
    await open.click();
    const first=panel.getByRole('button',{name:criteria[0],exact:true});
    await first.click();assert.equal(await first.getAttribute('aria-pressed'),'true');
    assert.deepEqual(await steps.evaluateAll(rows=>rows.map(row=>row.getAttribute('data-task'))),['import','filter','fix']);
    await panel.locator('.mission-path-other summary').click();
    assert.equal(await panel.locator('.mission-path-other button:visible').count(),3);
    await steps.last().click();await panel.waitFor({state:'hidden'});
    const target=map.locator('.mission-task[data-task=fix]');
    assert.ok(await target.evaluate(el=>el===document.activeElement&&!el.classList.contains('is-dimmed')));
    assert.equal(await target.getAttribute('aria-pressed'),'true');
    await page.getByRole('button',{name:'Inspect selection'}).click();
    await page.locator('.mission-detail').getByText(criteria[0],{exact:true}).waitFor();
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.setViewportSize({width:390,height:844});
    await page.locator('#mission-page').evaluate(el=>el.scrollTop=0);
    await open.tap();
    await panel.getByRole('button',{name:'All criteria',exact:true}).tap();
    assert.equal(await panel.evaluate(el=>getComputedStyle(el).animationName),'none');
    assert.ok(await panel.evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight+1),'the final step fits within the mobile scroll area');
    assert.ok(await panel.locator('.mission-path-body,.mission-path-step,.mission-path-criteria').evaluateAll(nodes=>nodes.every(el=>el.scrollWidth<=el.clientWidth)));
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await screenshot(page,screenshots,'mission-progress-path-mobile.png');
    await panel.getByRole('button',{name:'Back to task map'}).tap();await open.waitFor();
    assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);
  }finally{await context.close();}
}

/** A dense saved mission must open at a readable scale, not fit 100 labels into a thumbnail. */
async function largeGraphChecks(workspace:Page,source:MissionSnapshot,screenshots?:string) {
  const fixture=structuredClone(source),mission=fixture.missions[0],template=fixture.items[0];
  const sourceAttempt=fixture.attempts[0],sourceReport=fixture.reports.find(report=>report.id===sourceAttempt.report)!;
  const worker=fixture.workers.find(worker=>!worker.commander)!;
  fixture.items=Array.from({length:100},(_,index):WorkItem=>({
    ...template,id:'dense-'+index,title:index===55?'Active integration check':'Task '+String(index+1).padStart(3,'0')+' · verify bounded deliverable',
    dependencies:index<10?[]:['dense-'+(index-10)],state:index<50?'accepted':index===55?'running':'queued',
    worker:index<50||index===55?worker.id:null,blocker:null,
  }));
  fixture.attempts=fixture.items.filter(task=>['accepted','running'].includes(task.state)).map(task=>({...sourceAttempt,
    id:'attempt-'+task.id,item:task.id,worker:worker.id,state:task.state,session:task.state==='running'?worker.session:sourceAttempt.session,
    ended:task.state==='running'?null:sourceAttempt.ended,report:task.state==='accepted'?'report-'+task.id:null,
  }));
  fixture.reports=fixture.attempts.filter(attempt=>attempt.report!==null).map(attempt=>({...sourceReport,id:attempt.report!,attempt:attempt.id}));
  fixture.graph={revision:fixture.revision,paths:[],tasks:fixture.items.map(task=>{
    const dependencies=task.dependencies.filter(id=>fixture.items.find(task=>task.id===id)!.state!=='accepted'),ready=task.state==='queued'&&!dependencies.length;
    return {item:task.id,ready,reason:ready?null:task.state==='running'?'Claimed by '+worker.name:task.state==='accepted'?'Accepted':'Waiting for accepted dependencies.',dependencies};
  }),workers:[{worker:worker.id,state:'working',item:'dense-55'}]};
  const context=await workspace.context().browser()!.newContext({baseURL:new URL(workspace.url()).origin,viewport:{width:1672,height:941},reducedMotion:'reduce'});
  const page=await context.newPage(),errors:string[]=[],writes:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('request',request=>{if(!['GET','HEAD'].includes(request.method()))writes.push(request.method()+' '+request.url());});
  try {
    await page.route('**/api/missions',route=>route.fulfill({json:fixture}));
    await page.route('**/api/missions/command',route=>route.fulfill({status:400,json:{error:'Read-only graph fixture.'}}));
    await page.goto('/missions?mission='+mission.id);
    const map=page.locator('.mission-map'),active=map.locator('.mission-task[data-task="dense-55"]');
    await active.waitFor();
    assert.equal(await map.locator('.mission-task').count(),100);
    const readability=await active.evaluate(element=>{
      const title=element.querySelector('.mission-task-title')!,card=element.querySelector('.mission-task-card')!;
      return {font:parseFloat(getComputedStyle(title).fontSize)*Math.abs((element as SVGGElement).getScreenCTM()!.a),width:card.getBoundingClientRect().width};
    });
    assert.ok(readability.font>=11.9,JSON.stringify(readability));
    assert.ok(readability.width>=180,JSON.stringify(readability));
    await page.getByRole('button',{name:'Focus active tasks',exact:true}).click();
    const activeBox=(await active.locator('.mission-task-card').boundingBox())!,stage=(await map.locator('.mission-map-stage').boundingBox())!;
    assert.ok(activeBox.x>=stage.x-1&&activeBox.x+activeBox.width<=stage.x+stage.width+1,'active task is horizontally visible');
    assert.ok(activeBox.y>=stage.y-1&&activeBox.y+activeBox.height<=stage.y+stage.height+1,'active task is vertically visible');
    await screenshot(page,screenshots,'mission-task-map-dense-readable.png');
    const search=page.getByRole('searchbox',{name:'Search tasks',exact:true});
    await search.fill('Task 100');await page.getByRole('button',{name:'Next matching task',exact:true}).click();
    const last=map.locator('.mission-task[data-task="dense-99"]');
    assert.equal(await last.getAttribute('aria-pressed'),'true');
    await page.getByRole('button',{name:'Focus selection',exact:true}).click();
    const camera=await map.locator('.mission-world').getAttribute('transform');
    const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/missions');
    await page.evaluate(()=>document.dispatchEvent(new Event('workspace-page-change')));await refreshed;
    assert.equal(await map.locator('.mission-world').getAttribute('transform'),camera,'live snapshots do not refit a dense graph');
    await page.getByRole('button',{name:'Fit map',exact:true}).click();
    assert.ok(Number.parseInt(await map.locator('.mission-map-zoom').innerText())<75,'full overview remains an explicit action');
    await search.fill('');
    await page.setViewportSize({width:390,height:844});
    await page.getByRole('button',{name:'Highlight done tasks',exact:true}).click();
    await page.getByRole('button',{name:'Focus active tasks',exact:true}).click();
    assert.equal(await active.getAttribute('data-relation'),'selected','active focus replaces an unrelated previous selection');
    assert.equal(await active.evaluate(element=>element.classList.contains('is-muted')||element.classList.contains('is-dimmed')),false,'active focus clears conflicting path and status dimming');
    assert.ok((await active.locator('.mission-task-card').boundingBox())!.width>=180,'mobile focus keeps task cards readable');
    assert.ok(await map.evaluate(element=>element.scrollWidth<=element.clientWidth),'dense map controls fit the mobile panel');
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'dense graph does not widen the page');
    assert.ok(await map.locator('.mission-edges path[data-active=true]').evaluateAll(elements=>elements.every(element=>getComputedStyle(element).animationName==='none')),'reduced-motion preference suppresses moving connectors');
    await screenshot(page,screenshots,'mission-task-map-dense-mobile.png');
    await page.setViewportSize({width:1280,height:860});
    await page.goto('/missions?mission='+mission.id+'&task=dense-99');
    await map.locator('.mission-task[data-task="dense-99"][aria-pressed=true]').waitFor();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const linked=(await last.locator('.mission-task-card').boundingBox())!,frame=(await map.locator('.mission-map-stage').boundingBox())!;
    assert.ok(linked.x>=frame.x-1&&linked.x+linked.width<=frame.x+frame.width+1&&
      linked.y>=frame.y-1&&linked.y+linked.height<=frame.y+frame.height+1,'the linked task is visible when another task is active');
    await page.goto('/missions?mission='+mission.id+'&task=missing');
    await active.waitFor();
    assert.equal(await map.locator('.mission-task[aria-pressed=true]').count(),0);
    assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);
  }finally{await context.close();}
}
