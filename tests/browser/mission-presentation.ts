import assert from 'node:assert/strict';
import type {Page} from 'playwright-core';
import type {MissionSnapshot} from '../../shared/mission.js';
import type {GuidanceCatalog,GuidanceDocument,GuidanceEntry} from '../../shared/guidance.js';
import {screenshot,state as workspaceState,stateEndpoint} from './support.ts';

export async function missionPresentationChecks(workspace:Page,screenshots?:string) {
  const snapshot:MissionSnapshot=await(await workspace.request.get('/api/missions')).json();
  const current={...snapshot.missions.at(-1)!,title:'子 Session 配置恢复真实复测：共享模型配置与长任务标题完整显示',
    goal:'一次很小的真实配置复测，标记 ECHIDNA_CONFIG_RESTORE。复用已有子 Session，检查模型与推理强度配置，同时保留任务过程和报告。'},
    report=snapshot.reports.find(row=>row.artifacts.length)!;
  const attempt=snapshot.attempts.find(row=>row.id===report.attempt)!;
  const parent=snapshot.workers.find(worker=>worker.commander)!;
  const fixture=structuredClone(snapshot);
  fixture.missions=[...Array.from({length:6},(_,index)=>({...current,id:'presentation-'+index,
    title:'Previous mission '+index+' · a long title that must fit in a compact task button',state:'completed' as const})),current];
  const paths=['/fixture/verification/main-only/summary.json','/fixture/verification/unordered/summary.json','/fixture/implementation/check.mjs'];
  const selected=fixture.reports.find(row=>row.id===report.id)!;
  selected.artifacts=paths.map(path=>({...report.artifacts[0],path,bytes:64}));
  const page=await workspace.context().newPage();let mutations=0;
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  try {
    const overview=await workspaceState(workspace);let stateFailure=false;
    await page.route(stateEndpoint,route=>route.fulfill(stateFailure?{status:503,json:{error:'State unavailable in connection fixture.'}}:
      {json:{...overview,connected:false,ready:false,revision:overview.revision+1}}));
    await page.route('**/api/missions',route=>route.fulfill({json:fixture}));
    await page.route('**/api/missions/command',route=>{mutations++;return route.fulfill({status:400,json:{error:'Presentation checks must not send commands.'}});});
    await page.route(url=>url.pathname==='/api/missions/inspect',route=>route.fulfill({json:{worker:parent.id,session:parent.session,messages:[]}}));
    await page.route('**/api/missions/artifact?**',route=>route.fulfill({contentType:'text/plain',body:'export const checked = true;\n'}));
    const commander=fixture.workers.find(worker=>worker.commander)!,settings=commander.settings!;
    commander.settings=null;
    await page.goto('/missions/conversation?'+new URLSearchParams({mission:current.id,worker:parent.id}));
    const connection=page.locator('#connection-label');
    await connection.filter({hasText:/Workspace connected$/}).waitFor();
    assert.equal(await page.locator('#connection-status').getAttribute('data-state'),'connected','Command pages describe the workbench connection independently of the standalone Session');
    stateFailure=true;await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    await connection.filter({hasText:/Reconnecting$/}).waitFor();
    stateFailure=false;await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    await connection.filter({hasText:/Workspace connected$/}).waitFor();
    const modelControls=page.locator('.mission-model-controls');await modelControls.waitFor({state:'attached'});
    assert.ok(!await modelControls.isVisible(),'opening a Session does not expose unavailable model settings');
    await page.locator('.mission-transcript .panel-hint').filter({hasText:'No messages in this session yet.'}).waitFor();
    commander.settings=settings;
    const restored=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/missions');
    await page.evaluate(()=>document.dispatchEvent(new Event('workspace-page-change')));await restored;
    await modelControls.waitFor({state:'visible'});
    const provider=settings.current;
    assert.ok((await modelControls.locator('[data-role=text]').textContent())!.includes(provider.model),'the loaded Session model replaces the pending state');
    await page.locator('#overview-link').click();
    await connection.filter({hasText:/Disconnected$/}).waitFor();
    assert.equal(await page.locator('#connection-status').getAttribute('data-state'),'offline','Overview still describes its standalone Session');
    await page.unroute(stateEndpoint);
    await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    await page.goto('/missions?'+new URLSearchParams({mission:current.id,worker:parent.id}));
    const stack=page.getByRole('button',{name:'Choose mission',exact:true}),choices=page.getByRole('dialog',{name:'Missions',exact:true});
    const selectedChoice=choices.locator('.mission-choice-card[aria-pressed=true]');await stack.waitFor();
    assert.equal(await page.locator('.mission-header select').count(),0);
    assert.equal(await page.locator('.mission-choices').count(),0,'the header replaces the scrolling strip with one card stack');
    assert.equal(await stack.locator('.mission-stack-count').innerText(),'7');
    assert.equal(await stack.getAttribute('data-layers'),'2');
    assert.equal(await stack.getAttribute('data-mission'),current.id);
    const create=page.getByRole('button',{name:'New mission',exact:true});
    const choiceBox=(await stack.boundingBox())!,createBox=(await create.boundingBox())!;
    assert.ok(choiceBox.x+choiceBox.width<=createBox.x,'New mission remains separate from the task stack');
    await stack.press('Enter');await choices.waitFor();
    assert.equal(await stack.getAttribute('aria-expanded'),'true');
    assert.equal(await choices.locator('.mission-choice-card').count(),7);
    assert.equal(await choices.locator('.mission-choice-card .icon').count(),7);
    assert.equal(await selectedChoice.getAttribute('data-mission'),current.id);
    assert.ok(await selectedChoice.evaluate(el=>el===document.activeElement),'keyboard opening focuses the current mission');
    assert.equal(await selectedChoice.locator('h4').innerText(),current.title);
    assert.ok(await selectedChoice.locator('h4').evaluate(el=>el.scrollWidth<=el.clientWidth+1),'the card shows the full long title with wrapping');
    assert.equal(await selectedChoice.locator('.mission-card-goal').innerText(),current.goal);
    assert.ok(await selectedChoice.locator('.mission-card-goal').evaluate(el=>el.clientHeight<=parseFloat(getComputedStyle(el).lineHeight)*2+1));
    await screenshot(page,screenshots,'mission-card-grid.png');
    await page.keyboard.press('ArrowDown');
    assert.ok(await choices.locator('.mission-choice-card').nth(2).evaluate(el=>el===document.activeElement));
    await page.keyboard.press('End');
    assert.ok(await choices.locator('.mission-choice-card').last().evaluate(el=>el===document.activeElement));
    await page.keyboard.press('Escape');await choices.waitFor({state:'hidden'});
    assert.equal(await stack.getAttribute('aria-expanded'),'false');assert.ok(await stack.evaluate(el=>el===document.activeElement));
    await stack.press('Space');await choices.waitFor();
    await choices.locator('.mission-choice-card[data-mission=presentation-0]').click();
    await page.waitForURL(url=>url.searchParams.get('mission')==='presentation-0');
    await choices.waitFor({state:'hidden'});assert.equal(await stack.getAttribute('data-mission'),'presentation-0');
    assert.ok(await stack.evaluate(el=>el===document.activeElement),'selection restores focus to the retained stack trigger');
    await page.goBack();await page.locator(`.mission-stack-trigger[data-mission="${current.id}"]`).waitFor();
    await stack.click();await choices.waitFor();await page.locator('.mission-heading h2').click();await choices.waitFor({state:'hidden'});
    assert.equal(await stack.getAttribute('aria-expanded'),'false','an outside click closes the floating grid');
    assert.ok(await stack.evaluate(el=>el===document.activeElement),'dismissing on ordinary outside text restores the stack focus');
    await stack.click();await choices.getByRole('button',{name:'Close mission picker',exact:true}).click();
    await choices.waitFor({state:'hidden'});assert.ok(await stack.evaluate(el=>el===document.activeElement));
    await screenshot(page,screenshots,'mission-task-stack.png');
    await page.setViewportSize({width:1164,height:844});
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.ok(await stack.evaluate(el=>{const box=el.getBoundingClientRect(),parent=el.parentElement!.getBoundingClientRect();return box.left>=parent.left&&box.right+10<=parent.right;}),
      'the current card and its two backing layers fit inside the narrower desktop header');
    await screenshot(page,screenshots,'mission-task-stack-medium.png');
    assert.equal(await stack.getAttribute('title'),current.title,'the full title remains available');
    const text=stack.locator('strong');
    assert.equal(await text.evaluate(el=>getComputedStyle(el).textOverflow),'ellipsis');
    assert.ok(await text.evaluate(el=>el.scrollWidth>el.clientWidth),'the compact face truncates only its title; the grid contains the full title');
    await page.setViewportSize({width:390,height:844});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'task navigation does not widen the mobile page');
    await create.scrollIntoViewIfNeeded();const mobileCreate=(await create.boundingBox())!;
    assert.ok(mobileCreate.x>=0&&mobileCreate.x+mobileCreate.width<=390,'mobile New mission stays reachable');
    await screenshot(page,screenshots,'mission-task-stack-mobile.png');
    await stack.press('Enter');await choices.waitFor();
    const mobilePicker=(await choices.boundingBox())!;
    assert.ok(mobilePicker.x>=8&&mobilePicker.x+mobilePicker.width<=382&&mobilePicker.y>=8&&mobilePicker.y+mobilePicker.height<=836,
      'the mobile grid stays within the viewport');
    assert.ok(await choices.evaluate(el=>el.scrollWidth<=el.clientWidth),'mission cards do not cause horizontal overflow');
    assert.ok(await selectedChoice.evaluate(el=>el.getBoundingClientRect().top>=el.closest('section')!.querySelector('header')!.getBoundingClientRect().bottom),
      'reopening after a scroll brings the active card below the sticky header');
    await page.keyboard.press('ArrowDown');
    assert.ok(await choices.locator('.mission-choice-card').nth(1).evaluate(el=>el===document.activeElement));
    await page.keyboard.press('Home');
    await screenshot(page,screenshots,'mission-card-grid-mobile.png');
    await page.keyboard.press('Escape');await choices.waitFor({state:'hidden'});
    await page.emulateMedia({reducedMotion:'reduce'});await stack.hover();
    assert.equal(await stack.locator('.mission-stack-face').evaluate(el=>getComputedStyle(el).transform),'none');
    assert.equal(await stack.locator('.mission-stack-face').evaluate(el=>getComputedStyle(el).transitionDuration),'0s');
    await page.emulateMedia({reducedMotion:'no-preference'});
    await page.setViewportSize({width:1672,height:941});
    await page.goto('/missions/conversation?'+new URLSearchParams({mission:current.id,worker:attempt.worker,session:attempt.session!}));
    await page.locator('.mission-session-tabs').getByRole('tab',{name:'Results',exact:true}).click();
    const card=page.locator(`.mission-result[data-report="${report.id}"]`);await card.waitFor();
    assert.deepEqual(await card.locator('.mission-result-filepath').allTextContents(),paths.map(path=>path.slice('/fixture/'.length)));
    const code=card.locator('.mission-result-file').filter({has:page.locator('strong',{hasText:'check.mjs'})});
    await code.getByText('Preview result',{exact:true}).click();
    await code.locator('pre').filter({hasText:'export const checked = true;'}).waitFor();
    await page.goto('/missions?mission=missing-mission');await stack.waitFor();
    await page.getByText('This mission could not be found.',{exact:false}).waitFor();
    assert.ok(await page.locator('.mission-intro').isHidden());
    await page.setViewportSize({width:390,height:844});
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await stack.getAttribute('data-mission'),'');await stack.click();await choices.waitFor();
    assert.equal(await selectedChoice.count(),0,'an unknown mission URL does not select an unrelated mission');
    assert.deepEqual(errors,[],'mission navigation and resize produce no page errors');
    assert.equal(mutations,0,'task navigation and retained previews send no commands');
  } finally {await page.close();}
}

export async function missionResearchGuidanceChecks(workspace:Page,screenshots?:string) {
  const snapshot:MissionSnapshot=await(await workspace.request.get('/api/missions')).json();
  assert.ok((await workspaceState(workspace)).demo,'Research presentation uses only the offline demo');
  const main=snapshot.workers.find(worker=>worker.commander)!,child=snapshot.workers.find(worker=>!worker.commander)!;
  assert.ok(main&&child,'the offline mission supplies main and child identities');
  const page=await workspace.context().newPage(),errors:string[]=[];
  let enabled=false,researchMarkdown=true,mutations=0,builtin=false,sourceUnavailable=false,documentUnavailable=false;
  let delayGuide:Promise<void>|undefined,guideEntered:(()=>void)|undefined;
  page.on('pageerror',error=>errors.push(error.message));
  const entries:GuidanceEntry[]=[
    {id:'persona',group:'persona',label:'Persona',path:'persona.md'},
    {id:'work',group:'work',label:'Work',path:'work.md'},
    ...['capability','methods'].map(id=>({id,group:'methods' as const,label:id+'.md',path:id+'.md'})),
    ...['source','web','mobile','binary'].map(id=>({id:'domain-'+id,group:'domains' as const,label:id[0].toUpperCase()+id.slice(1),path:'domains/'+id+'.md'})),
    ...['mapping','hypothesis','experiment','verification','evidence_curation'].map(id=>({id:'phase-'+id,group:'phases' as const,label:id[0].toUpperCase()+id.slice(1).replaceAll('_',' '),path:'phases/'+id+'.md'})),
  ];
  await page.route('**/api/missions/guidance?**',async route=>{
    const query=new URL(route.request().url()).searchParams,id=query.get('document');
    if(query.get('operating')==='true'){
      guideEntered?.();await delayGuide;
      return route.fulfill({json:{text:'# '+query.get('worker')+' platform guide\n\nUse **observed tools** and `/agent reload`.\n'}});
    }
    if(sourceUnavailable)return route.fulfill({status:500,json:{error:'Fixture source catalog unavailable.'}});
    if(id){const entry=entries.find(entry=>entry.id===id)!;
      if(documentUnavailable&&id==='work')return route.fulfill({status:500,json:{error:'Fixture work source unavailable.'}});
      const doc:GuidanceDocument={id,path:entry.path,text:'# '+entry.label+'\n\nUse **observed evidence** with `source.md`.\n',revision:'research-fixture'};
      return route.fulfill({json:doc});}
    const rsiEnabled=enabled&&!builtin;
    const catalog:GuidanceCatalog={name:'Research source fixture',builtin,
      rsi:{source:null,enabled:rsiEnabled,persona:rsiEnabled,methods:rsiEnabled,improvement:rsiEnabled,fixedRulesFile:null},
      research:enabled?{enabled:true,domain:'source',phase:'mapping'}:{enabled:false,domain:null,phase:null},
      documents:enabled&&researchMarkdown?entries:entries.filter(entry=>entry.group!=='domains'&&entry.group!=='phases')};
    return route.fulfill({json:catalog});
  });
  await page.route('**/api/missions/command',route=>{mutations++;return route.fulfill({status:405,json:{error:'Research presentation is read only.'}});});
  const reader=page.locator('.mission-reader-page'),body=reader.locator('.mission-source-content');
  const categories=reader.getByRole('navigation',{name:'Instruction categories',exact:true});
  const files=reader.getByRole('navigation',{name:'Instruction documents',exact:true});
  const identity=(id:string)=>page.getByRole('navigation',{name:'Session identities',exact:true}).locator(`button[data-worker="${id}"]`);
  try {
    await page.goto('/missions/instructions?'+new URLSearchParams({worker:child.id,session:child.session!,mission:snapshot.missions.at(-1)!.id}));
    await reader.locator('.mission-research-status').filter({hasText:'Research is not enabled in this source definition.'}).waitFor();
    assert.deepEqual(await categories.getByRole('button').allTextContents(),['Operating guide','Persona','Work','Methods']);
    assert.equal(await reader.locator('.mission-source-rsi summary').innerText(),'Source RSI disabled');
    assert.ok(await files.isHidden(),'a category with one source does not add a redundant file row');
    assert.equal(await reader.getByRole('button',{name:'Edit source',exact:true}).count(),0);
    await categories.getByRole('button',{name:'Methods',exact:true}).click();
    await files.getByRole('button',{name:'methods.md',exact:true}).click();await body.getByRole('heading',{name:'methods.md',exact:true}).waitFor();
    enabled=true;await identity(main.id).click();
    await reader.locator('.mission-research-status').filter({hasText:'Research source enabled'}).waitFor();
    assert.deepEqual(await categories.getByRole('button').allTextContents(),['Operating guide','Persona','Work','Methods','Domains','Phases']);
    assert.equal(await categories.locator('button .icon').count(),6);
    const rsi=reader.locator('.mission-source-rsi');
    assert.equal(await rsi.locator('summary').innerText(),'Source RSI enabled');
    await rsi.locator('summary').click();
    assert.match(await rsi.innerText(),/Persona: enabled · Methods: enabled · Active improvement: enabled/);
    assert.match(await rsi.innerText(),/current Session binding may differ/);
    assert.equal(await reader.locator('select').count(),0);
    await categories.getByRole('button',{name:'Domains',exact:true}).click();await files.getByRole('button',{name:'Source',exact:true}).waitFor();
    assert.equal(await files.getByRole('button').count(),4);
    await files.getByRole('button',{name:'Web',exact:true}).click();await body.getByRole('heading',{name:'Web',exact:true}).waitFor();
    await categories.getByRole('button',{name:'Phases',exact:true}).click();await files.getByRole('button',{name:'Verification',exact:true}).waitFor();
    assert.equal(await files.getByRole('button').count(),5,'only the active category contributes file choices');
    await files.getByRole('button',{name:'Verification',exact:true}).click();await body.getByRole('heading',{name:'Verification',exact:true}).waitFor();
    assert.equal(await body.locator('strong').innerText(),'observed evidence');assert.equal(await body.locator('code').innerText(),'source.md');
    await reader.getByRole('button',{name:'Edit source',exact:true}).click();
    const dialog=page.locator('.mission-dialog');await dialog.getByRole('textbox',{name:'Instruction source',exact:true}).waitFor();
    assert.match(await dialog.getByRole('textbox',{name:'Instruction source',exact:true}).inputValue(),/^# Verification/);
    await dialog.getByRole('button',{name:'Close',exact:true}).click();
    await identity(child.id).click();await body.getByRole('heading',{name:'Persona',exact:true}).waitFor();
    await categories.getByRole('button',{name:'Domains',exact:true}).click();await files.getByRole('button',{name:'Mobile',exact:true}).click();
    await body.getByRole('heading',{name:'Mobile',exact:true}).waitFor();
    assert.equal(await reader.locator('input,textarea,form').count(),0);assert.equal(await reader.getByRole('button',{name:'Edit source',exact:true}).count(),0);
    await screenshot(page,screenshots,'mission-research-categories.png');
    await page.setViewportSize({width:390,height:844});await categories.scrollIntoViewIfNeeded();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await screenshot(page,screenshots,'mission-research-categories-mobile.png');
    researchMarkdown=false;await identity(main.id).click();
    await reader.locator('.mission-research-status').filter({hasText:'Research source enabled'}).waitFor();
    assert.equal(await categories.getByRole('button',{name:'Domains',exact:true}).count(),0);
    assert.equal(await categories.getByRole('button',{name:'Phases',exact:true}).count(),0,
      'enabled Research with non-Markdown resources is not mislabeled as disabled');
    const operating=categories.getByRole('button',{name:'Operating guide',exact:true});
    documentUnavailable=true;
    await categories.getByRole('button',{name:'Work',exact:true}).click();
    await body.getByText('Fixture work source unavailable.',{exact:true}).waitFor();
    await operating.click();
    await body.getByRole('heading',{name:main.id+' platform guide',exact:true}).waitFor();
    assert.equal(await body.locator('strong').innerText(),'observed tools');
    assert.equal(await body.locator('code').innerText(),'/agent reload');
    assert.match(await reader.locator('.mission-source-caption').innerText(),/not a historical request or loaded Agent instructions/);
    assert.equal(await reader.getByRole('button',{name:'Edit source',exact:true}).count(),0);
    assert.equal(await reader.locator('input,textarea,form').count(),0);
    await screenshot(page,screenshots,'mission-operating-guide-mobile.png');
    sourceUnavailable=true;
    await identity(child.id).click();
    await reader.getByText('Could not read Agent sources. Fixture source catalog unavailable.',{exact:true}).first().waitFor();
    await operating.click();
    await body.getByRole('heading',{name:child.id+' platform guide',exact:true}).waitFor();
    assert.equal(await categories.getByRole('button').count(),1,'source errors leave the platform entry available without fabricated source files');
    assert.equal(await reader.getByRole('button',{name:'Edit source',exact:true}).count(),0);
    sourceUnavailable=documentUnavailable=false;builtin=true;
    await identity(main.id).click();await body.getByRole('heading',{name:'Persona',exact:true}).waitFor();
    assert.equal(await reader.getByRole('button',{name:'Edit source',exact:true}).count(),0,'built-in main instructions remain read only');
    await rsi.locator('summary').click();
    assert.match(await rsi.innerText(),/external Agent definition and start a new Session/);
    let releaseGuide!:()=>void;
    delayGuide=new Promise<void>(resolve=>{releaseGuide=resolve;});
    const entered=new Promise<void>(resolve=>{guideEntered=resolve;});
    try{
      await operating.click();await entered;
      await identity(child.id).click();await body.getByRole('heading',{name:'Persona',exact:true}).waitFor();
      const replied=page.waitForResponse(response=>new URL(response.url()).searchParams.get('operating')==='true');
      releaseGuide();await(await replied).finished();
      assert.equal(await body.getByRole('heading',{name:main.id+' platform guide',exact:true}).count(),0,
        'late platform guidance cannot replace the selected child Session');
      assert.equal(await body.getByRole('heading',{name:'Persona',exact:true}).count(),1);
    }finally{releaseGuide();delayGuide=undefined;guideEntered=undefined;}
    assert.equal(mutations,0,'browsing Research sources or opening the main editor does not change a Session');
    assert.deepEqual(errors,[]);
  }finally{await page.close();}
}
