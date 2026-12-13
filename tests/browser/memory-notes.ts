import assert from 'node:assert/strict';
import type {Locator,Page} from 'playwright-core';
import type {MemoryDoc,MemoryScope,WorkspaceState} from '../../shared/workbench.js';
import type {MissionSnapshot,WorkerView} from '../../shared/mission.js';
import {screenshot,state as workspaceState,stateEndpoint,waitText} from './support.ts';

const notePath='notes/review.md',newPath='notes/follow-up.md';
const noteBody='\n\n## Findings\n\nRead **the complete note** before reviewing `evidence.md`.\n\n- Keep the source and its limits together.\n- Compare the result with the acceptance criteria.\n\n'+
  'This paragraph stays readable when the workspace is narrow. The note belongs to the selected identity and scope, and is presented as Markdown rather than an editable field.\n\n'.repeat(5);

async function painted(page:Page) {
  await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
}

async function readable(body:Locator) {
  const area=await body.evaluate(el=>({width:el.clientWidth,height:el.clientHeight,scroll:el.scrollWidth}));
  assert.ok(area.width>=260&&area.height>=220,`the note has usable reading space: ${JSON.stringify(area)}`);
  assert.ok(area.scroll<=area.width+1,'Markdown prose fits the reading column without horizontal scrolling');
  assert.equal(await body.locator('strong').first().innerText(),'the complete note');
  assert.equal(await body.locator('code').first().innerText(),'evidence.md');
  assert.equal(await body.getByRole('listitem').count(),2);
}

// Route-owned documents never write to the demo project or the operator's files.
export async function memoryNotesChecks(workspace:Page,screenshots?:string) {
  const initial=await workspaceState(workspace);
  assert.ok(initial.demo&&initial.session,'Memory acceptance runs only against the offline demo');
  const page=await workspace.context().newPage(),errors:string[]=[],writes:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  let current:WorkspaceState={...initial,sessions:[
    {id:initial.session,title:'Memory first Session',updated:null,status:'active'},
    {id:'memory-second-session',title:'Memory second Session',updated:null,status:'active'}
  ]};
  let added=false;
  type Held={scope:MemoryScope;path:string;arrived:()=>void;gate:Promise<void>;done:()=>void};
  let held:Held|undefined,releasePending:(()=>void)|undefined;
  const label=(scope:MemoryScope)=>scope==='project'?'Project':current.session===initial.session?'First Agent':'Second Agent';
  function memoryDoc(scope:MemoryScope,path:string):MemoryDoc {
    const owner=label(scope),core=path==='core.md',missingCore=scope==='agent'&&current.session!==initial.session,present=!(missingCore&&core);
    return {scope,path,documents:[...(missingCore?[]:['core.md']),notePath,...(added?[newPath]:[])],
      identity:scope==='project'?'fixture-project/'+path:current.session+'/'+path,
      available:present,writable:scope==='project'&&core,present,revision:'fixture-'+owner+'-'+path,
      text:present?'# '+owner+(core?' core':path===newPath?' follow-up':' note')+(core?'\n\nRetain the original core text.':noteBody):'',
      ...(!present?{reason:'No core.md in this Agent scope.'}:{})};
  }
  async function hold(scope:MemoryScope,path:string) {
    let arrived!:()=>void,release!:()=>void,done!:()=>void;
    const ready=new Promise<void>(resolve=>{arrived=resolve;}),gate=new Promise<void>(resolve=>{release=resolve;}),finished=new Promise<void>(resolve=>{done=resolve;});
    held={scope,path,arrived,gate,done};releasePending=release;
    return {ready,async finish(){release();await finished;await painted(page);releasePending=undefined;}};
  }
  await page.route(stateEndpoint,route=>route.fulfill({json:current}));
  await page.route('**/api/session/preview?*',route=>route.fulfill({json:{
    session:new URL(route.request().url()).searchParams.get('session'),messages:null,
  }}));
  await page.route('**/api/session',async route=>{
    const id=route.request().postDataJSON().id;
    assert.ok(current.sessions.some(session=>session.id===id));
    current={...current,session:id,revision:current.revision+1,memory_identity:[current.memory_identity[0],'fixture-agent/'+id]};
    await route.fulfill({json:current});
  });
  await page.route(url=>url.pathname==='/api/memory',async route=>{
    if(route.request().method()!=='GET'){
      writes.push(route.request().method());await route.fulfill({status:405,json:{error:'The memory fixture is read only.'}});return;
    }
    const query=new URL(route.request().url()).searchParams,scope=query.get('scope') as MemoryScope,path=query.get('path')??'core.md';
    assert.ok(scope==='project'||scope==='agent');
    const doc=memoryDoc(scope,path),wait=held?.scope===scope&&held.path===path?held:undefined;
    if(wait){held=undefined;wait.arrived();await wait.gate;}
    await route.fulfill({json:doc});wait?.done();
  });
  const memory=page.locator('#memory-content'),preview=memory.locator('.memory-preview'),editor=memory.locator('textarea');
  const chip=(path:string)=>memory.locator('.memory-documents').getByRole('button',{name:path,exact:true});
  const scope=(name:MemoryScope)=>memory.locator(`[data-scope=${name}]`);
  const heading=(name:string)=>preview.getByRole('heading',{name,exact:true});
  const openMemory=async()=>{await page.locator('.workspace-nav [data-view=memory]').click();await memory.waitFor({state:'visible'});};
  try {
    await page.goto('/');await page.locator('#new-session:enabled').waitFor();await openMemory();
    await heading('Project core').waitFor();
    assert.equal(await memory.locator('select').count(),0,'Memory files use visible chips instead of a dropdown');
    assert.equal(await chip(notePath).locator('.icon').count(),1);
    await memory.locator('.memory-mode').click();
    const core=memoryDoc('project','core.md').text,draft=core+'\n\n## Unsaved core draft';
    await editor.fill(draft);await editor.evaluate(el=>(el as HTMLTextAreaElement).setSelectionRange(3,9));
    await chip(notePath).click();await heading('Project note').waitFor();
    assert.equal(await chip(notePath).getAttribute('aria-pressed'),'true');
    assert.equal(await memory.locator('.memory-path').innerText(),notePath);
    assert.ok(await editor.isHidden());assert.ok(await memory.locator('.memory-mode').isHidden());
    assert.ok(await memory.locator('.memory-save').isHidden());await waitText(memory.locator('.memory-status'),'Read only');
    await readable(preview);await screenshot(page,screenshots,'memory-notes-desktop.png');
    await chip('core.md').click();await waitText(memory.locator('.memory-status'),'Unsaved changes');
    assert.equal(await editor.inputValue(),draft,'returning from a note retains the Core draft');
    assert.deepEqual(await editor.evaluate(el=>[(el as HTMLTextAreaElement).selectionStart,(el as HTMLTextAreaElement).selectionEnd]),[3,9]);
    await scope('agent').click();await heading('First Agent core').waitFor();
    await chip(notePath).click();await heading('First Agent note').waitFor();
    assert.ok(await memory.locator('.memory-mode').isHidden());
    await scope('project').click();assert.equal(await editor.inputValue(),draft,'scope changes preserve the Core draft');
    await editor.fill(core);await memory.locator('.memory-mode').click();

    added=true;
    await memory.getByRole('button',{name:'Refresh memory',exact:true}).click();await chip(newPath).waitFor();
    await chip(newPath).click();await heading('Project follow-up').waitFor();
    added=false;
    const refresh=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/memory');
    await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));await refresh;
    await chip(notePath).click();await heading('Project note').waitFor();
    await chip(newPath).waitFor({state:'detached'});

    await chip('core.md').click();await heading('Project core').waitFor();
    const oldScope=await hold('project',notePath);await chip(notePath).click();await oldScope.ready;
    await scope('agent').click();await heading('First Agent note').waitFor();
    await oldScope.finish();
    assert.equal(await scope('agent').getAttribute('aria-pressed'),'true');
    assert.ok(await heading('First Agent note').isVisible(),'a late Project note cannot replace Agent memory');
    assert.equal(await heading('Project note').count(),0);

    await chip('core.md').click();await heading('First Agent core').waitFor();
    const oldSession=await hold('agent',notePath);await chip(notePath).click();await oldSession.ready;
    await page.locator('.recent-session[data-id="memory-second-session"]').click();await waitText(page.locator('#session-label'),'memory-second-session');
    await openMemory();await waitText(memory.locator('.memory-status'),'Unavailable');
    await waitText(memory.locator('.memory-hint'),'No core.md in this Agent scope.');
    assert.ok(await chip(notePath).isVisible(),'notes remain discoverable when this identity has no Core Memory');
    await oldSession.finish();
    assert.equal(await heading('First Agent note').count(),0,'a late previous Session response cannot replace the new identity');
    await chip(notePath).click();await heading('Second Agent note').waitFor();
    await page.setViewportSize({width:390,height:844});await readable(preview);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await screenshot(page,screenshots,'memory-notes-mobile.png');
    assert.deepEqual(writes,[],'reading notes, refreshing and retaining a draft never saves a file');
    assert.deepEqual(errors,[],'Memory notes produce no browser exceptions');
  } finally {releasePending?.();await page.close();}
}

export async function missionMemoryNotesChecks(workspace:Page,screenshots?:string) {
  assert.ok((await workspaceState(workspace)).demo,'Command Memory acceptance uses the offline demo');
  const response=await workspace.request.get('/api/missions');assert.ok(response.ok());
  const original:MissionSnapshot=await response.json(),page=await workspace.context().newPage(),errors:string[]=[],reads:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  const worker=(id:string,name:string,commander:boolean):WorkerView=>({id,name,commander,purpose:'Memory reader fixture',
    project:'/offline-memory-fixture',definition:'/offline-memory-fixture/'+id,config:'/offline-memory-fixture/config.toml',
    session:id+'-session',sessions:[id+'-session'],sessionStates:{[id+'-session']:'active'},created:'2026-01-01T00:00:00Z',
    connected:false,ready:true,recoveryRequired:false,activity:'',activityTime:null,settings:original.defaults});
  const main=worker('commander','Memory commander',true),child=worker('memory-child','Memory specialist',false);
  const board:MissionSnapshot={...original,workers:[main,child],missions:[{id:'memory-mission',title:'Memory inspection',
    goal:'Inspect identity-owned notes.',acceptance:[],state:'active',commander:main.id,parallelism:1,created:main.created,report:null,verification:[]}],
    items:[],attempts:[],reports:[],lessons:[],evaluations:[],inbox:[],events:[]};
  let added=false,blocked=false,arrived!:()=>void,release!:()=>void,finished!:()=>void;
  const requested=new Promise<void>(resolve=>{arrived=resolve;}),gate=new Promise<void>(resolve=>{release=resolve;}),done=new Promise<void>(resolve=>{finished=resolve;});
  await page.route('**/api/missions',route=>route.fulfill({json:board}));
  await page.route(url=>url.pathname==='/api/missions/memory',async route=>{
    assert.equal(route.request().method(),'GET');
    const query=new URL(route.request().url()).searchParams,id=query.get('worker'),scope=(query.get('scope')??'agent') as MemoryScope,path=query.get('path')??'core.md';
    assert.ok(id===main.id||id===child.id);assert.ok(scope==='agent'||scope==='project');
    reads.push([id,scope,path].join(':'));
    const doc:MemoryDoc={scope,path,documents:['core.md',notePath,...(added?[newPath]:[])],identity:[id,scope,path].join('/'),
      available:true,writable:false,present:true,revision:'fixture',text:'# '+(id===main.id?'Commander':'Specialist')+' '+scope+' '+(path==='core.md'?'core':path===newPath?'follow-up':'note')+noteBody};
    const wait=blocked&&id===child.id&&scope==='agent'&&path===notePath;
    if(wait){blocked=false;arrived();await gate;}
    await route.fulfill({json:doc});if(wait)finished();
  });
  const reader=page.locator('.mission-reader-page'),body=reader.locator('.mission-memory-content');
  const chip=(path:string)=>reader.locator('.memory-documents').getByRole('button',{name:path,exact:true});
  const scope=(name:MemoryScope)=>reader.locator(`.mission-memory-scopes [data-scope=${name}]`);
  const heading=(name:string)=>body.getByRole('heading',{name,exact:true});
  const identity=(id:string)=>page.getByRole('navigation',{name:'Session identities',exact:true}).locator(`button[data-worker="${id}"]`);
  try {
    await page.goto('/missions/memory?'+new URLSearchParams({worker:child.id,session:child.session!,mission:'memory-mission'}));
    await heading('Specialist agent core').waitFor();await chip(notePath).click();await heading('Specialist agent note').waitFor();
    assert.equal(await reader.locator('select,input,textarea,form').count(),0,'Command Memory has chips and Markdown readers only');
    assert.match(await reader.locator('.mission-memory-caption').innerText(),/Read only/);
    await scope('project').click();await heading('Specialist project core').waitFor();
    await chip(notePath).click();await heading('Specialist project note').waitFor();
    await readable(body);await screenshot(page,screenshots,'mission-memory-notes-desktop.png');
    added=true;await reader.getByRole('button',{name:'Refresh',exact:true}).click();await chip(newPath).waitFor();
    await chip(newPath).click();await heading('Specialist project follow-up').waitFor();
    await identity(main.id).click();await heading('Commander agent core').waitFor();
    await scope('project').click();await heading('Commander project core').waitFor();
    await chip(notePath).click();await heading('Commander project note').waitFor();
    await identity(child.id).click();await heading('Specialist agent core').waitFor();
    blocked=true;await chip(notePath).click();await requested;
    await identity(main.id).click();await heading('Commander agent core').waitFor();
    release();await done;await painted(page);
    assert.ok(await heading('Commander agent core').isVisible(),'a late child response cannot replace the selected commander');
    assert.equal(await heading('Specialist agent note').count(),0);
    await chip(notePath).click();await heading('Commander agent note').waitFor();
    await page.setViewportSize({width:390,height:844});await readable(body);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await screenshot(page,screenshots,'mission-memory-notes-mobile.png');
    await body.evaluate(el=>el.scrollIntoView({block:'start'}));
    const visible=await body.evaluate(el=>{const box=el.getBoundingClientRect();return Math.min(box.bottom,innerHeight)-Math.max(box.top,0);});
    assert.ok(visible>=280,'scrolling the mobile reader exposes a usable area of note text');
    await screenshot(page,screenshots,'mission-memory-notes-mobile-body.png');
    for(const id of [main.id,child.id])for(const scope of ['agent','project'])assert.ok(reads.includes(id+':'+scope+':'+notePath));
    assert.deepEqual(errors,[],'Command Memory notes produce no browser exceptions');
  } finally {release();await page.close();}
}
