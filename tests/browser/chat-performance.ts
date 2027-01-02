import assert from 'node:assert/strict';
import type {Page} from 'playwright-core';
import type {Message} from '../../shared/conversation.js';
import type {WorkspaceState} from '../../shared/workbench.js';
import {openDetails,screenshot,state,stateEndpoint,waitText} from './support.ts';

/** Presentation is available before a held Resume; the held operation is never reported ready. */
export async function chatPerformanceChecks(workspace:Page,screenshots?:string) {
  const base=await state(workspace),page=await workspace.context().newPage(),errors:string[]=[],posts:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  const ids=['A','B','C','D','E','F','G','H','I'],session=(key:string)=>'chat-view-'+key;
  let active='A',revision=base.revision+100,listed=[...ids],failRead=false,interim:Partial<WorkspaceState>|undefined;
  const messages=new Map(ids.map(key=>[key,Array.from({length:key==='A'||key==='B'?1200:40},(_,index):Message=>({
    role:index%2?'assistant':'user',text:`## ${key} saved ${index}\n\nA **verified** paragraph with \`code\`.\n\n- First\n- Second`,
    time:new Date(1796400000000+index*1000).toISOString(),state:null,
  }))]));
  const last=(key:string)=>messages.get(key)!.at(-1)!.text.replace(/^## /,'').split('\n')[0];
  messages.get('A')!.push({role:'assistant',text:'A saved 1200',time:null,state:null,audio_artifact:'voice'});
  messages.get('A')!.splice(1,0,{role:'tool',stage:'recorded',time:null,state:'succeeded',name:'run_command',call_id:'saved-command',text:'{}'});
  const audioQueries:string[]=[],outputQueries:string[]=[];
  const wav=Buffer.alloc(44+8000*2*30);wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);
  wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(8000,24);
  wav.writeUInt32LE(16000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(wav.length-44,40);
  const body=()=>({...base,session:session(active),ready:true,connected:true,revision,
    sessions:listed.map(key=>({id:session(key),title:'Fixture '+key,updated:'2026-12-05T00:00:00Z',status:'active'})),
    requests:[],usage:[],messages:messages.get(active)!,...interim});
  let nextSwitch:{wait:Promise<void>;release:()=>void;reject:boolean;failRead:boolean}|undefined;
  let nextRead:{wait:Promise<void>;release:()=>void}|undefined;
  let savedPreview:Promise<Message[]>|undefined;
  const releases:(()=>void)[]=[];
  function hold(reject=false,failRead=false) {
    let release!:()=>void;const wait=new Promise<void>(resolve=>{release=resolve;});
    nextSwitch={wait,release,reject,failRead};releases.push(release);return release;
  }
  const recent=(key:string)=>page.locator(`.recent-session[data-id="${session(key)}"]`);
  const transcript=()=>page.locator('#conversation-content .conversation-log');
  const notice=page.locator('.conversation-restore');
  async function ready(key:string) {
    await page.locator('#new-session:enabled').waitFor({state:'attached'});await waitText(page.locator('#session-label'),session(key));
    await transcript().locator('.chat-entry').last().filter({hasText:last(key)}).waitFor();
  }
  async function select(key:string) {await recent(key).click();await ready(key);}
  async function refresh() {
    await Promise.all([page.waitForResponse(response=>new URL(response.url()).pathname==='/api/state'),
      page.evaluate(()=>window.dispatchEvent(new Event('online')))]);
    await page.evaluate(async()=>{await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);});
  }
  try {
    await page.route(url=>url.pathname==='/api/session/preview',async route=>{
      const id=new URL(route.request().url()).searchParams.get('session');
      await route.fulfill({json:{session:id,messages:savedPreview?await savedPreview:null}});
    });
    await page.route(stateEndpoint,async route=>{
      const snapshot=body(),pending=nextRead;nextRead=undefined;
      if(pending)await pending.wait;
      await route.fulfill(failRead?{status:503,json:{error:'Held state unavailable.'}}:{json:snapshot});
    });
    await page.route(url=>url.pathname==='/api/memory',route=>route.fulfill({json:{scope:'agent',identity:null,
      available:false,writable:false,path:'',documents:[],text:'',revision:'empty'}}));
    await page.route(url=>url.pathname==='/api/media',route=>{audioQueries.push(new URL(route.request().url()).searchParams.get('session')!);
      return route.fulfill({contentType:'audio/wav',body:wav});});
    await page.route(url=>url.pathname==='/api/command-receipts',route=>{
      const query=new URL(route.request().url()).searchParams;
      assert.equal(query.get('check'),'1');
      assert.equal(query.get('session'),session('A'));
      return route.fulfill({json:{id:'fixture',projectIdentity:'fixture',sessionIdentity:session('A')}});
    });
    await page.route(url=>url.pathname==='/api/command-output',route=>{
      outputQueries.push(new URL(route.request().url()).searchParams.get('session')!);
      return route.fulfill({json:{exit_code:0,streams:[{stream:'stdout',text:'Scoped output',complete:true,retained_bytes:13,observed_bytes:13}]}});
    });
    await page.route(url=>url.pathname==='/api/session',async route=>{
      const {id}=route.request().postDataJSON();posts.push(id);
      const pending=nextSwitch;nextSwitch=undefined;if(pending)await pending.wait;
      if(pending?.reject){await route.fulfill({status:409,json:{error:'Held Session restore rejected.'}});return;}
      active=id.slice(-1);revision++;interim=undefined;failRead=pending?.failRead??false;
      await route.fulfill(failRead?{status:503,json:{error:'Held state unavailable.'}}:{json:body()});
    });
    await page.goto('/');await ready('A');
    await page.keyboard.press('Control+k');
    const search=page.locator('#quick-switch input'),results=page.locator('#quick-results');
    await search.press('ArrowUp');
    await page.waitForFunction(()=>document.querySelector('#quick-results')!.scrollTop>0);
    await search.fill('chat');
    assert.equal(await results.evaluate(list=>list.scrollTop),0,'filtering returns to the first match');
    assert.equal(await search.getAttribute('aria-activedescendant'),await results.getByRole('option').first().getAttribute('id'));
    await search.press('Escape');
    const pinned=await recent('B').elementHandle();
    await pinned.focus();
    const composerChanges=await page.locator('#conversation-content .composer').evaluateHandle(form=>{
      let count=0;
      const observer=new MutationObserver(records=>{count+=records.length;});
      observer.observe(form,{attributes:true,childList:true,subtree:true});
      return ()=>{observer.disconnect();return count;};
    });
    const sessions:WorkspaceState['sessions']=listed.map(key=>({id:session(key),title:'Fixture '+key,updated:'2026-12-05T00:00:00Z',status:'active'}));
    sessions[0].updated='2026-12-05T00:01:00Z';
    sessions[1].background='running';
    interim={sessions};revision++;await refresh();
    await waitText(recent('B').locator('small'),'Running');
    assert.equal(await recent('A').locator('time').getAttribute('datetime'),sessions[0].updated);
    assert.ok(await pinned.evaluate(row=>row===document.activeElement),'changing a background status keeps keyboard focus');
    assert.equal(await composerChanges.evaluate(finish=>finish()),0,'sidebar updates leave the active composer intact');
    interim=undefined;revision++;await refresh();
    assert.ok(await pinned.evaluate(row=>row.isConnected&&!!row.querySelector('time')&&!row.hasAttribute('data-background')));
    const audio=transcript().locator('audio');
    assert.equal(await audio.getAttribute('preload'),'none');
    assert.deepEqual(audioQueries,[],'opening a Chat does not export audio until playback');
    await audio.evaluate(async(element:HTMLAudioElement)=>{element.muted=true;await element.play();
      (window as unknown as {playing:HTMLAudioElement}).playing=element;});
    await page.locator('#message-text').fill('Draft A');
    await transcript().evaluate(log=>{log.scrollTop=280;(window as unknown as {chatRow:Element}).chatRow=log.firstElementChild!;});
    await select('B');await page.locator('#message-text').fill('Draft B');
    assert.equal(await page.locator('#configuration-page .config-sheet').count(),0,'switching Chats does not build hidden editors');
    assert.equal(await page.evaluate(()=>(window as unknown as {playing:HTMLAudioElement}).playing.paused),true,'leaving a cached Session pauses its audio');
    await page.getByRole('link',{name:'Command map',exact:true}).click();
    const finish=hold();await recent('A').click();
    await notice.waitFor();await waitText(notice,session('A'));
    assert.ok(await page.locator('#mission-page').isHidden(),'returning from another page shows the selected preview');
    assert.equal(await transcript().getAttribute('data-session'),session('A'));
    assert.ok(await page.getByRole('heading',{name:'Fixture A',exact:true}).isVisible(),'the heading names the displayed preview');
    assert.equal(await transcript().evaluate(log=>log.firstElementChild===(window as unknown as {chatRow:Element}).chatRow),true,'cached Markdown DOM is retained');
    assert.equal(await page.locator('#message-text').inputValue(),'Draft A');
    const warmDraft=page.locator('#message-text');
    assert.ok(await warmDraft.isEnabled());
    if(await page.evaluate(()=>matchMedia('(pointer:fine)').matches))
      assert.ok(await warmDraft.evaluate(el=>el===document.activeElement));
    await warmDraft.fill('Draft A while restoring');
    await warmDraft.press('Enter');
    assert.ok(await page.getByRole('button',{name:'Send message',exact:true}).isDisabled());
    assert.ok(await page.getByRole('button',{name:'Text model',exact:true}).isHidden());
    assert.equal(await page.locator('#session-label').textContent(),session('B'),'the runtime identity remains authoritative during preview');
    assert.ok(Math.abs(await transcript().evaluate(log=>log.scrollTop)-280)<2,'returning restores the previous scroll');
    await screenshot(page,screenshots,'chat-restoring-desktop.png');
    assert.equal(await transcript().locator('.tool-record').count(),0,'collapsed activity does not build hidden tool cards');
    await waitText(transcript().locator('.activity-count'),'1 tool call');
    await openDetails(transcript().locator('.chat-activity'),true);
    await transcript().locator('.tool-record').waitFor({state:'attached'});
    assert.equal(await transcript().locator('.tool-frames').count(),0,'closed tools retain summaries without materializing their payloads');
    await openDetails(transcript().locator('.tool-record'),true);
    await waitText(transcript().locator('.stream-text'),'Scoped output');
    assert.deepEqual(outputQueries,[session('A')],'lazy cached output reads target the viewed Session, not the still-connected runtime');
    // A state read from the old Session must not overwrite the selected preview.
    for(const update of [undefined,{session:null,connected:false,ready:false,messages:[]},
      {session:session('A'),connected:true,ready:false,messages:[]}] as (Partial<WorkspaceState>|undefined)[]) {
      interim=update;revision++;await refresh();assert.equal(await transcript().getAttribute('data-session'),session('A'));
      assert.equal(await transcript().locator('.chat-entry').count(),1201,'intermediate restore frames do not clear the cached transcript');
    }
    finish();await ready('A');assert.ok(await notice.isHidden());
    assert.equal(await warmDraft.inputValue(),'Draft A while restoring');
    await audio.evaluate(async(element:HTMLAudioElement)=>{element.muted=true;await element.play();});
    await page.locator('.workspace-nav [data-view=requests]').click();
    await transcript().locator('.stream-text').waitFor({state:'detached'});
    await page.waitForFunction(()=>(window as unknown as {playing:HTMLAudioElement}).playing.paused);
    await recent('A').click();await ready('A');
    await audio.evaluate(async(element:HTMLAudioElement)=>{element.muted=true;await element.play();});
    await page.getByRole('link',{name:'Command map',exact:true}).click();
    await page.waitForFunction(()=>(window as unknown as {playing:HTMLAudioElement}).playing.paused);
    await recent('A').click();await ready('A');
    assert.ok(audioQueries.length>0&&audioQueries.every(id=>id===session('A')),'media URLs remain bound to their cached Session');

    const reject=hold(true);await recent('B').click();await notice.waitFor();reject();
    await page.locator('.client-error').filter({hasText:'Held Session restore rejected.'}).waitFor();await ready('A');
    assert.equal(await transcript().getAttribute('data-session'),session('A'),'failed restoration returns to the actual Session');
    assert.equal(await page.locator('#message-text').inputValue(),'Draft A while restoring');
    const postCount=posts.length;await select('B');assert.equal(posts.length,postCount+1,'retry is an explicit single mutation');

    // Only the first and most recent choices should cross the native boundary.
    const slow=hold(),beforeSequence=posts.length;
    await recent('C').click();
    await transcript().locator('.loading-preview').filter({hasText:'Fixture C'}).waitFor();
    await warmDraft.fill('Draft C');
    await recent('D').click();await warmDraft.fill('Draft D');
    await recent('B').click();
    await waitText(notice,session('B'));
    assert.equal(await warmDraft.inputValue(),'Draft B');
    assert.equal(await recent('B').getAttribute('aria-busy'),'true');
    assert.ok(await page.getByRole('button',{name:'Send message',exact:true}).isDisabled());
    assert.deepEqual(posts.slice(beforeSequence),[session('C')]);
    slow();await ready('B');
    assert.deepEqual(posts.slice(beforeSequence),[session('C'),session('B')]);
    assert.equal(await recent('B').getAttribute('aria-busy'),null);
    assert.equal(await warmDraft.inputValue(),'Draft B');
    await select('D');assert.equal(await warmDraft.inputValue(),'Draft D');
    await select('C');assert.equal(await warmDraft.inputValue(),'Draft C');
    await select('B');

    // A late read captured before the switch is followed by a new authoritative read.
    let releaseRead!:()=>void;const wait=new Promise<void>(resolve=>{releaseRead=resolve;});
    nextRead={wait,release:releaseRead};releases.push(releaseRead);
    await Promise.all([page.waitForRequest(request=>new URL(request.url()).pathname==='/api/state'),
      page.evaluate(()=>window.dispatchEvent(new Event('online')))]);
    const switched=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/session');
    await recent('A').click();await switched;assert.ok(await notice.isVisible());releaseRead();await ready('A');

    const unreadable=hold(false,true);await recent('B').click();await notice.waitFor();unreadable();
    await page.locator('.client-error').filter({hasText:'Held state unavailable.'}).waitFor();
    assert.ok(await page.locator('#message-text').isDisabled());
    const beforeRetry=posts.length;failRead=false;await page.getByRole('button',{name:'Retry connection',exact:true}).click();
    await ready('B');assert.equal(posts.length,beforeRetry,'read recovery does not repeat the switch');
    assert.equal(await page.locator('#message-text').inputValue(),'Draft B');

    await select('A');await page.getByRole('link',{name:'Command map',exact:true}).click();
    listed=listed.filter(key=>key!=='B');revision++;await refresh();await recent('B').waitFor({state:'detached'});
    messages.set('B',[{role:'assistant',text:'B saved 0\n\nReplacement content.',time:null,state:null}]);
    listed.push('B');revision++;await refresh();await recent('B').waitFor();
    const replaced=hold();await recent('B').click();assert.ok(await notice.isHidden(),'deleted views are not reused after the same ID returns');
    replaced();await ready('B');assert.equal(await transcript().locator('.chat-entry').count(),1);

    await select('A');await transcript().evaluate(log=>{(window as unknown as {oldest:Element}).oldest=log.firstElementChild!;});
    await select('B');await transcript().evaluate(log=>{(window as unknown as {retained:Element}).retained=log.firstElementChild!;});
    for(const key of ids.slice(2))await select(key);
    const fourth=hold();await recent('B').click();await notice.waitFor();
    assert.equal(await transcript().evaluate(log=>log.firstElementChild===(window as unknown as {retained:Element}).retained),true);
    fourth();await ready('B');
    let showSaved!:(messages:Message[])=>void;
    savedPreview=new Promise(resolve=>{showSaved=resolve;});releases.push(()=>showSaved([]));
    const evicted=hold();await recent('A').click();assert.ok(await notice.isHidden(),'the ninth view evicts the oldest of eight retained Sessions');
    await transcript().locator('.loading-preview').filter({hasText:'Fixture A'}).waitFor();
    await page.locator('#message-text').fill('Written during cold restore');
    assert.ok(await page.getByRole('button',{name:'Send message',exact:true}).isDisabled());
    assert.ok(await page.getByRole('button',{name:'Text model',exact:true}).isHidden());
    showSaved([{role:'assistant',text:'Last saved answer',time:null,state:null}]);
    await notice.waitFor();savedPreview=undefined;await waitText(transcript(),'Last saved answer');
    assert.equal(await page.locator('#session-label').textContent(),session('B'));
    assert.ok(await page.getByRole('button',{name:'Send message',exact:true}).isDisabled());
    evicted();await ready('A');
    assert.equal(await page.locator('#message-text').inputValue(),'Written during cold restore');
    assert.equal(await transcript().evaluate(log=>log.firstElementChild===(window as unknown as {oldest:Element}).oldest),false);

    await page.setViewportSize({width:390,height:844});
    await page.locator('#show-sidebar').click();const mobile=hold();await recent('B').click();await notice.waitFor();
    assert.equal(await page.locator('#show-sidebar').getAttribute('aria-expanded'),'false');
    await page.locator('#sidebar').waitFor({state:'hidden'});
    assert.ok(await page.getByRole('heading',{name:'Fixture B',exact:true}).isVisible());
    await screenshot(page,screenshots,'chat-restoring-mobile.png');mobile();await ready('B');
    const controls:string[]=[],bar=page.locator('#conversation-content .input-recovery');
    const draft=page.locator('#message-text'),submit=page.getByRole('button',{name:'Send message',exact:true});
    await page.route('**/api/message',async route=>{
      const {text}=route.request().postDataJSON();controls.push(text);
      interim={recovery:text==='/compact'?undefined:'context'};revision++;
      await route.fulfill({json:{}});
    });
    await draft.fill('Keep this draft');
    const png=await page.screenshot({clip:{x:0,y:0,width:2,height:2}});
    await page.locator('#image-file').setInputFiles({name:'field-note.png',mimeType:'image/png',buffer:png});
    const preview=page.locator('#conversation-content .image-draft img');
    await preview.waitFor();const source=await preview.getAttribute('src');
    for(const route of ['disabled','unavailable'] as const){
      interim={vision:{route,mode:'disabled',model:null}};revision++;await refresh();
      await page.locator('#conversation-content .attachment-route').waitFor();
      assert.ok(await submit.isDisabled());
      await draft.press('Enter');assert.equal(controls.length,0);
    }
    interim={vision:{mode:'auto',route:'primary_direct',model:'fixture'}};revision++;await refresh();
    await page.locator('#conversation-content .attachment-route').waitFor({state:'hidden'});
    assert.ok(await submit.isEnabled());assert.equal(await preview.getAttribute('src'),source);
    interim={recovery:'resume',capacity:{phase:'stopped',report:{stage:'delivery',
      window:1048576,limit:786432,needed:786957,delivery:786957,outputReserve:131072,toolReserve:131072,
      threshold:8000,target:5000,required:765621,images:0,opaque:1,components:{tools:15371,instructions:2000,
        memory:21,summary:400,input:1200,history:756000,updates:6000,project:0}}}};
    revision++;await refresh();await bar.waitFor();
    await bar.getByText('Turn stopped · 525 tokens over').waitFor();
    await page.locator('#connection-status[data-state=recovery]').waitFor();
    await draft.press('Enter');assert.ok(await submit.isDisabled());
    await bar.getByRole('button',{name:'Resume'}).click();
    await bar.getByRole('button',{name:'Compact'}).waitFor();
    assert.equal(await bar.locator('strong').innerText(),'Context limit reached');
    assert.equal(await draft.inputValue(),'Keep this draft');
    await draft.fill('/context');await draft.press('Enter');
    await page.waitForFunction(()=>document.querySelector<HTMLTextAreaElement>('#message-text')!.value==='');
    await draft.fill('Keep this draft');
    await bar.getByRole('button',{name:'Compact'}).click();
    await bar.waitFor({state:'hidden'});
    await page.locator('#connection-status[data-state=connected]').waitFor();
    assert.deepEqual(controls,['/resume','/context','/compact']);
    assert.equal(await draft.inputValue(),'Keep this draft');
    assert.equal(await preview.getAttribute('src'),source);
    assert.ok(await preview.isVisible());
    interim={vision:{mode:'auto',route:'secondary_tool',model:'fixture'}};revision++;await refresh();
    await page.locator('#conversation-content .attachment-route').waitFor({state:'hidden'});
    assert.ok(await submit.isEnabled());
    assert.deepEqual(errors,[]);
    console.log('Standalone Chat: retained Markdown, eight-view eviction, drafts/scroll, truthful restore state, late reads, failure/retry, deletion and mobile navigation pass.');
  } finally {for(const release of releases)release();await page.close();}
}
