import assert from 'node:assert/strict';
import type {Page,Route} from 'playwright-core';
import type {MissionSnapshot,WorkerView} from '../../shared/mission.js';
import type {Message} from '../../shared/conversation.js';
import {openDetails,waitText} from './support.ts';

/** Browser-only long-history fixture; no worker mutation or model request. */
export async function missionPerformanceChecks(page:Page) {
  const snapshot:MissionSnapshot=await(await page.request.get('/api/missions')).json();
  const workers:WorkerView[]=Array.from({length:5},(_,index)=>{
    const id=index?'latency-child-'+index:'commander',session='latency-'+id;
    return {id,name:id,purpose:'Navigation performance fixture',commander:index===0,project:'/fixture/'+id,
      definition:'/fixture/'+id+'/agent.toml',config:'/fixture/config.toml',session,sessions:[session],created:'2026-12-09T00:00:00Z',
      sessionStates:{[session]:'active'},connected:true,ready:true,recoveryRequired:false,activity:'Ready',activityTime:null,settings:snapshot.defaults};
  });
  const fixture:MissionSnapshot={...snapshot,workers,missions:[],items:[],attempts:[],reports:[],lessons:[],evaluations:[],inbox:[],events:[]};
  const messages=new Map(workers.map((worker,index)=>[worker.session!,Array.from({length:index<2?1200:2},(_,i):Message=>({
    role:i%2?'assistant':'user',text:`## ${worker.id} saved ${i}\n\nA **verified** paragraph with \`code\`.\n\n`
      +'A persistent research observation retains its source and limitations. '.repeat(12)+'\n\n- First\n- Second',time:null,state:null,
  }))]));
  const generations=new Map(workers.map(worker=>[worker.session!,0]));
  const outputCalls=new Map<string,number>(),outputQueries:{worker:string|null;session:string|null}[]=[];
  const outputKinds=['single-ok','single-fail','batch-ok','batch-fail'];
  messages.get(workers[0].session!)!.splice(1,0,...outputKinds.map((call):Message=>({role:'tool',stage:'recorded',state:'succeeded',
    time:null,name:call.startsWith('batch')?'run_commands':'run_command',call_id:call,text:'{}',...(call.startsWith('batch')?{count:1}:{})})));
  let releaseOutput!:()=>void;const outputGate=new Promise<void>(resolve=>{releaseOutput=resolve;});
  let outputReadable=true,accessGate:Promise<void>|undefined,releaseAccess=()=>{};
  const output=async(route:Route)=>{
    const query=new URL(route.request().url()).searchParams,call=query.get('call')!;
    outputQueries.push({worker:query.get('worker'),session:query.get('session')});
    if(query.get('check')==='1'){
      await accessGate;
      if(!outputReadable)await route.fulfill({status:403,json:{error:'Worker access revoked.'}});
      else await route.fulfill({json:{id:query.get('worker'),projectIdentity:'project',sessionIdentity:query.get('session')}});
      return;
    }
    const count=(outputCalls.get(call)??0)+1;outputCalls.set(call,count);await outputGate;
    if(call.endsWith('fail')&&count===1){await route.fulfill({status:503,json:{error:'Delayed saved-output read failed.'}});return;}
    await route.fulfill({json:query.get('list')==='true'?{children:[{index:0,state:'succeeded',exit_code:0}]}:
      {exit_code:0,streams:[{stream:'stdout',text:'Delayed saved output.',complete:true,retained_bytes:21,observed_bytes:21}]}});
  };
  const reads:{session:string;start:number}[]=[],failures:string[]=[];
  const errors=(error:Error)=>failures.push(error.message);page.on('pageerror',errors);
  let failed:string|undefined,held:string|undefined,release:()=>void=()=>{},entered:()=>void=()=>{},gate=Promise.resolve();
  const inFlight=new Map<string,number>();let maxInFlight=0;
  const board=(route:Route)=>route.fulfill({json:fixture});
  const sidebar=(route:Route)=>route.fulfill({json:{workers}});
  const inspect=async(route:Route)=>{
    const query=new URL(route.request().url()).searchParams,session=query.get('session')!,rows=messages.get(session)!;
    const id='navigation-fixture:'+session+':'+generations.get(session),start=query.get('cursor')===id?Number(query.get('after')??0):0;
    reads.push({session,start});inFlight.set(session,(inFlight.get(session)??0)+1);maxInFlight=Math.max(maxInFlight,inFlight.get(session)!);
    const response={messages:rows.slice(start),conversation:{id,start,stable:rows.length,total:rows.length}};
    try {
      if(held===session){entered();await gate;}
      if(failed===session)await route.fulfill({status:503,json:{error:'fixture conversation read unavailable'}});
      else await route.fulfill({json:response});
    } finally {inFlight.set(session,inFlight.get(session)!-1);}
  };
  const tree=(worker:WorkerView)=>page.locator(`.mission-tree-item[data-worker="${worker.id}"][data-session="${worker.session}"]`);
  const transcript=page.locator('.mission-transcript');
  async function fresh(worker:WorkerView) {
    const last=messages.get(worker.session!)!.at(-1)!;
    assert.ok('text' in last);
    await transcript.locator('h2').last().filter({hasText:last.text.split('\n')[0].slice(3)}).waitFor();
    await page.locator('.mission-transcript[aria-busy=false]').waitFor();
  }
  async function choose(worker:WorkerView){await tree(worker).click();await fresh(worker);}
  function hold(session:string){held=session;gate=new Promise(resolve=>{release=resolve;});return new Promise<void>(resolve=>{entered=resolve;});}
  await page.route('**/api/missions',board);await page.route('**/api/missions/sidebar',sidebar);await page.route('**/api/missions/inspect?*',inspect);
  await page.route('**/api/missions/output?*',output);
  let acceptSend!:()=>void;
  const sending=new Promise<void>(resolve=>{acceptSend=resolve;});
  let commands=0;
  const send=async(route:Route)=>{commands++;await sending;await route.fulfill({json:{id:'queued-'+commands,state:'queued'}});};
  await page.route('**/api/missions/command',send);
  try {
    const [main,child]=workers;
    await page.goto('/missions/conversation?'+new URLSearchParams({worker:main.id,session:main.session!}));await fresh(main);
    const mainDraft=page.getByRole('textbox',{name:'Message to main Session',exact:true});await mainDraft.fill('Unsent main task');
    const sent=page.waitForRequest('**/api/missions/command');
    const submit=page.locator('.mission-chat-composer .mission-primary');
    const outbox=page.locator('.mission-outbox'),previews=outbox.locator('.mission-pending');
    await mainDraft.press('Enter');
    await mainDraft.evaluate(el=>el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,ctrlKey:true,bubbles:true})));
    assert.equal(await mainDraft.inputValue(),'Unsent main task\n');
    assert.ok(await submit.isEnabled(),'newline and IME confirmation do not submit');
    await mainDraft.press('Control+Enter');
    const command=(await sent).postDataJSON();
    assert.equal(command.action,'worker.send');assert.equal(command.worker,main.id);assert.equal(command.session,main.session);
    assert.equal(command.text,'Unsent main task\n');
    await waitText(outbox,'Sending');
    assert.equal(await previews.locator('.mission-pending-text').textContent(),command.text);
    await transcript.locator('.chat-entry').first().evaluate(row=>{(row as HTMLElement).dataset.retained='main';});
    await transcript.evaluate(el=>{el.scrollTop=0;});
    await page.keyboard.press('Meta+k');
    const search=page.locator('#quick-switch input');
    await search.fill('mission '+child.session);await search.press('Enter');await fresh(child);
    assert.equal(await outbox.count(),0,'a pending main input never appears in a child');
    await transcript.locator('.chat-entry').first().evaluate(row=>{(row as HTMLElement).dataset.retained='child';});
    await choose(main);
    assert.equal(await transcript.locator('.chat-entry').first().getAttribute('data-retained'),'main','A → B → A retains rendered Markdown');
    assert.equal(await mainDraft.inputValue(),command.text,'the pending text belongs to the main Session');
    assert.ok(await submit.isDisabled(),'the pending send survives a round trip through a child Session');
    assert.equal(await submit.getAttribute('aria-busy'),'true');
    await mainDraft.press('Control+Enter');
    await mainDraft.fill('Unsent main task');
    await mainDraft.fill(command.text);
    // The conversation can reach the browser before the HTTP acknowledgement.
    messages.get(main.session!)!.push({role:'user',text:command.text,inbox_id:'queued-1',time:null,state:null},
      {role:'assistant',text:'## Early echo',time:null,state:null});
    await page.evaluate(()=>document.dispatchEvent(new Event('workspace-page-change')));
    await fresh(main);
    acceptSend();
    await page.locator('.mission-chat-composer [type=submit]:enabled').waitFor();
    assert.equal(await previews.count(),0,'a late receipt cannot restore an already rendered preview');
    assert.equal(commands,1,'repeated shortcut while pending does not submit twice');
    assert.equal(await mainDraft.inputValue(),command.text,'typing the same text creates a new draft');
    await mainDraft.fill('Unsent main task');
    await choose(child);await choose(main);
    assert.equal(await mainDraft.inputValue(),'Unsent main task','a late send cannot clear a newer draft after navigation');
    assert.ok(await transcript.evaluate(el=>el.scrollTop<5),'returning retains the reader’s scroll position');
    assert.equal(reads.filter(read=>read.session===main.session&&read.start===0).length,1,'returning reads only the unseen suffix');
    // Lazy output and child-list reads finish while their original reader is detached.
    await openDetails(transcript.locator('.chat-activity'),true);
    const tools=transcript.locator('.tool-record');
    for(let index=0;index<outputKinds.length;index++) {
      const requested=page.waitForRequest(request=>new URL(request.url()).pathname==='/api/missions/output'
        &&new URL(request.url()).searchParams.get('call')===outputKinds[index]);
      await openDetails(tools.nth(index),true);await requested;
    }
    await choose(child);
    const completed=outputKinds.map(call=>page.waitForResponse(response=>new URL(response.url()).pathname==='/api/missions/output'
      &&new URL(response.url()).searchParams.get('call')===call));
    releaseOutput();await Promise.all(completed);
    await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    await choose(main);
    await waitText(tools.nth(0).locator('.stream-text'),'Delayed saved output.');
    await tools.nth(1).getByRole('button',{name:'Retry',exact:true}).waitFor();
    assert.equal(await tools.nth(2).locator('.retained-children .subcommand').count(),1,'detached successful child lists remain usable');
    await tools.nth(3).getByRole('button',{name:'Retry',exact:true}).waitFor();
    assert.deepEqual([...outputCalls.values()],[1,1,1,1],'detached results do not automatically retry');
    await tools.nth(1).getByRole('button',{name:'Retry',exact:true}).click();
    await waitText(tools.nth(1).locator('.stream-text'),'Delayed saved output.');
    await tools.nth(3).getByRole('button',{name:'Retry',exact:true}).click();
    await tools.nth(3).locator('.retained-children .subcommand').waitFor();
    assert.ok(outputQueries.every(row=>row.worker===main.id&&row.session===main.session),'cached output stays bound to the original worker and Session');
    await choose(child);
    outputReadable=false;
    accessGate=new Promise<void>(resolve=>{releaseAccess=resolve;});
    await choose(main);
    assert.ok(await tools.first().locator('.stream-text').isHidden(),'cached output stays hidden while rechecking the worker');
    releaseAccess();
    await waitText(tools.first().locator('.command-unavailable'),'Worker access revoked.');
    assert.equal(await transcript.locator('.subcommand,.stream-text,.frame-source,.tool-frames').count(),0);
    await openDetails(tools.first(),false);
    await openDetails(tools.first(),true);
    assert.equal(await tools.first().locator('.stream-text').count(),0);
    await page.locator('.mission-detail').getByRole('tab',{name:'Results',exact:true}).click();
    await choose(main);
    assert.equal(await page.locator('.mission-detail').getByRole('tab',{name:'Conversation',exact:true}).getAttribute('aria-selected'),'true',
      'reselecting the same Session returns from Results without waiting for a state poll');
    await choose(child);await page.goBack();await fresh(main);
    assert.equal(await mainDraft.inputValue(),'Unsent main task','browser Back restores the main draft');
    await choose(child);
    const waiting=hold(main.session!);
    await tree(main).click();await waiting;
    messages.get(main.session!)!.push({role:'assistant',text:'## Fresh appended answer\n\nCurrent content.',time:null,state:null});
    assert.equal(await transcript.getAttribute('aria-busy'),'true');
    assert.equal(await transcript.locator('.chat-entry').first().getAttribute('data-retained'),'main');
    await page.getByRole('status').filter({hasText:'Refreshing conversation…'}).waitFor();
    await Promise.all([page.waitForResponse(response=>new URL(response.url()).pathname==='/api/missions'),
      page.evaluate(()=>{for(let i=0;i<3;i++)document.dispatchEvent(new Event('workspace-page-change'));})]);
    await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>resolve())));
    held=undefined;release();await fresh(main);
    assert.equal(maxInFlight,1,'concurrent refreshes share one in-flight conversation read');
    assert.equal(await transcript.getByText('Fresh appended answer',{exact:true}).count(),1,'an invalidation after capture triggers a fresh serial delta without another poll');
    await transcript.evaluate(el=>{el.scrollTop=el.scrollHeight;});
    const bounds=await transcript.getByText('Fresh appended answer',{exact:true}).boundingBox(),reader=await transcript.boundingBox();
    assert.ok(bounds&&reader&&bounds.y>=reader.y&&bounds.y+bounds.height<=reader.y+reader.height,'the final message heading is fully visible after scrolling to the end');

    await choose(child);failed=main.session!;await tree(main).click();
    await page.getByRole('alert').filter({hasText:'fixture conversation read unavailable'}).waitFor();
    assert.equal(await transcript.locator('.chat-entry').first().getAttribute('data-retained'),'main','a failed refresh keeps the explicitly stale content');
    failed=undefined;await page.getByRole('button',{name:'Retry',exact:true}).click();await fresh(main);
    await choose(child);generations.set(main.session!,1);
    messages.set(main.session!,[{role:'assistant',text:'## Replacement stream\n\nReplacement cursor.',time:null,state:null}]);
    await choose(main);assert.equal(await transcript.locator('.chat-entry').count(),1,'a changed producer cursor replaces the old history');
    assert.equal(await transcript.locator('[data-retained]').count(),0);

    for(const worker of workers.slice(1))await choose(worker);
    const before=reads.length;await choose(main);
    assert.equal(reads.slice(before).find(read=>read.session===main.session)!.start,0,'the bounded working set evicts the oldest reader');
    const attachment=page.locator('.mission-chat-composer input[type=file]');
    await attachment.setInputFiles({name:'review.png',mimeType:'image/png',buffer:await page.screenshot({clip:{x:0,y:0,width:2,height:2}})});
    main.recovery='context';main.recoveryRequired=true;
    await page.evaluate(()=>document.dispatchEvent(new Event('workspace-page-change')));
    const compact=page.locator('.mission-chat-composer .input-recovery').getByRole('button',{name:'Compact'});
    await compact.waitFor();
    await tree(main).locator('i[data-state=recovery]').waitFor();
    await page.locator('.mission-session-status[data-state=recovery]').waitFor();
    assert.ok(await submit.isDisabled());
    await mainDraft.fill('/context');assert.ok(await submit.isEnabled());
    const inspect=page.waitForRequest(request=>request.method()==='POST'&&request.url().includes('/api/missions/'));
    await mainDraft.press('Control+Enter');
    const request=await inspect;
    assert.equal(new URL(request.url()).pathname,'/api/missions/command');
    assert.equal(request.postDataJSON().text,'/context');
    await page.waitForFunction(()=>document.querySelector<HTMLTextAreaElement>('.mission-chat-composer textarea')!.value==='');
    await mainDraft.fill('Keep my draft');assert.ok(await submit.isDisabled());
    const recovered=page.waitForRequest('**/api/missions/command');
    await compact.click();
    const control=(await recovered).postDataJSON();
    assert.equal(control.worker,main.id);assert.equal(control.text,'/compact');
    assert.equal(await mainDraft.inputValue(),'Keep my draft');
    assert.ok(await page.locator('.mission-chat-composer .image-draft img').isVisible());
    delete main.recovery;main.recoveryRequired=false;
    await page.evaluate(()=>document.dispatchEvent(new Event('workspace-page-change')));
    await compact.waitFor({state:'hidden'});
    assert.ok(await submit.isEnabled());
    messages.get(main.session!)!.push({role:'user',text:'/context',inbox_id:'queued-2',time:null,state:null},
      {role:'assistant',text:'## Context inspected',time:null,state:null});
    await page.evaluate(()=>document.dispatchEvent(new Event('workspace-page-change')));
    await fresh(main);

    const fileRoute='**/api/missions/message?*';
    await page.route(fileRoute,route=>route.fulfill({status:409,json:{error:'Attachment rejected for this Session.'}}),{times:1});
    await submit.click();
    await page.locator('.mission-chat-composer [role=alert]').filter({hasText:'Attachment rejected'}).waitFor();
    assert.equal(await previews.count(),0,'a rejected upload leaves no pending preview');
    assert.equal(await mainDraft.inputValue(),'Keep my draft');
    assert.ok(await page.locator('.mission-chat-composer .image-draft img').isVisible());
    assert.ok(await submit.isEnabled());

    // A stalled map must not delay acceptance of either kind of message.
    const previousUsers=await transcript.locator('.chat-entry.user').count();
    const receipts:string[]=[];
    for(const route of [fileRoute,'**/api/missions/command']) {
      if(route===fileRoute)await page.route(route,r=>{
        messages.get(main.session!)!.push({role:'assistant',text:'## Attachment received',time:null,state:null});
        return r.fulfill({json:{ok:true,id:'queued-upload',state:'queued'}});
      },{times:1});
      let resume!:()=>void;
      const pause=new Promise<void>(resolve=>{resume=resolve;});
      await page.route('**/api/missions',async route=>{await pause;await board(route);},{times:1});
      const refresh=page.waitForRequest('**/api/missions');
      try {
        const [ack]=await Promise.all([page.waitForResponse(route),submit.click()]);
        assert.ok(ack.ok());await refresh;
        receipts.push((await ack.json()).id);
        await page.waitForFunction(()=>document.querySelector<HTMLTextAreaElement>('.mission-chat-composer textarea')!.value==='');
        assert.ok(await submit.isEnabled());
        assert.ok(await mainDraft.evaluate(el=>el===document.activeElement),'click sends and returns focus to the input');
        assert.ok(await page.locator('.mission-chat-composer .image-draft').isHidden());
        assert.equal(await previews.count(),receipts.length);
        await waitText(outbox,'Queued');
        assert.equal(await previews.first().locator('.mission-pending-text').textContent(),'Keep my draft');
        assert.equal(await outbox.locator('.mission-pending-file').textContent(),'review.png');
        await mainDraft.fill('Keep my draft');
        await fresh(main);
        assert.equal(await transcript.locator('.chat-entry.user').count(),previousUsers,'queue admission never invents a transcript entry');
      } finally {resume();}
      await (await refresh).response();
      await fresh(main);
    }
    const showInput=async(id:string)=>{
      messages.get(main.session!)!.push({role:'user',text:'Keep my draft',time:null,state:null,inbox_id:id},
        {role:'assistant',text:'## Acknowledged '+id,time:null,state:null});
      await page.evaluate(()=>document.dispatchEvent(new Event('workspace-page-change')));
      await fresh(main);
    };
    await showInput(receipts[1]);
    assert.equal(await previews.count(),1,'only the matching ID can retire a preview with identical text');
    assert.equal(await previews.locator('.mission-pending-file').textContent(),'review.png');
    await showInput(receipts[0]);
    assert.equal(await previews.count(),0);
    assert.equal(await transcript.locator('.chat-entry.user').count(),previousUsers+2);
    const beforeQueue=await submit.boundingBox();
    await mainDraft.fill('First line\nSecond line\nThird line');
    assert.deepEqual(await submit.boundingBox(),beforeQueue,'growing the draft keeps the send button anchored');
    await mainDraft.fill('Next message');
    main.ready=false;
    fixture.inbox.push({id:'queued',worker:main.id,operatorSession:main.session!,text:'Waiting for input',kind:'operator',state:'queued',created:main.created});
    await page.evaluate(()=>document.dispatchEvent(new Event('workspace-page-change')));
    await waitText(page.locator('.mission-session-status'),'1 queued');
    await waitText(outbox,'Waiting for input');
    await previews.locator('summary').click();
    await previews.locator('pre').filter({hasText:'Waiting for input'}).waitFor();
    assert.deepEqual(await submit.boundingBox(),beforeQueue,'queue updates never move the send button');
    assert.equal(await mainDraft.inputValue(),'Next message');
    assert.ok(await submit.isEnabled(),'the operator can queue a message while the commander is working');
    fixture.inbox[0].state='unknown';
    await page.evaluate(()=>document.dispatchEvent(new Event('workspace-page-change')));
    await waitText(outbox,'Unconfirmed');
    fixture.inbox[0].state='sent';
    await page.evaluate(()=>document.dispatchEvent(new Event('workspace-page-change')));
    await waitText(outbox,'Syncing');
    assert.ok(await previews.locator('pre').isVisible(),'a write to the CLI cannot replace the visible preview before the matching transcript entry');
    await page.route('**/api/missions/command',route=>route.fulfill({status:409,json:{error:'The selected Session changed.'}}),{times:1});
    await mainDraft.press('Control+Enter');
    await page.locator('.mission-chat-composer [role=alert]').filter({hasText:'Session changed'}).waitFor();
    assert.equal(await previews.count(),1,'failure leaves the earlier accepted message visible');
    assert.equal(await mainDraft.inputValue(),'Next message');
    assert.ok(await submit.isEnabled());
    main.ready=true;fixture.inbox=[];
    await choose(child);const deleting=hold(main.session!);await tree(main).click();await deleting;
    main.sessionStates[main.session!]='deleted';
    await page.evaluate(()=>document.dispatchEvent(new Event('workspace-page-change')));
    await page.getByRole('alert').filter({hasText:'permanently deleted'}).waitFor();
    const pending=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/missions/inspect');
    held=undefined;release();await pending;
    await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    assert.equal(await transcript.locator('.chat-entry').count(),0,'a late response cannot restore deleted conversation content');
    assert.equal(await previews.count(),0,'deleting a Session removes its queued previews');
    assert.deepEqual(failures,[]);
    console.log('Command navigation: long-history DOM/delta reuse, drafts, scroll, Back, freshness, coalescing, error/retry, cursor replacement, bounded eviction and deletion passed.');
  } finally {
    acceptSend();await page.unroute('**/api/missions/command',send);
    release();releaseOutput();releaseAccess();await page.unroute('**/api/missions/output?*',output);
    await page.unroute('**/api/missions',board);await page.unroute('**/api/missions/sidebar',sidebar);await page.unroute('**/api/missions/inspect?*',inspect);
    page.off('pageerror',errors);await page.goto('/');
  }
}
