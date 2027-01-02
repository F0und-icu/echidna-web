import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import type {Page} from 'playwright-core';
import type {SessionSettingsDoc} from '../../shared/settings.js';
import type {MissionSnapshot} from '../../shared/mission.js';
import {ready,screenshot,state,submit} from './support.ts';

async function lifecycle(page:Page,endpoint:string,action:string,click:()=>Promise<void>,status=200) {
  const [response]=await Promise.all([
    page.waitForResponse(response=>new URL(response.url()).pathname===endpoint&&response.request().method()==='POST'&&response.request().postDataJSON().action===action),
    click(),
  ]);
  assert.equal(response.status(),status,await response.text());
  return response;
}

export async function sessionResearchRetentionChecks(workspace:Page) {
  const original=await state(workspace),page=await workspace.context().newPage();
  assert.ok(original.demo&&original.session);
  const manager=page.getByRole('dialog',{name:'Manage Sessions',exact:true});
  try {
    assert.ok((await page.request.post('/api/session',{data:{id:null}})).ok());
    const id=(await state(page)).session!;
    await page.goto('/');await ready(page);
    await submit(page,'Delete this disposable note while preserving unrelated Project history.');
    await page.locator('.chat-entry.assistant').filter({hasText:'The next review is on Friday.'}).waitFor();await ready(page);
    const before=await state(page);
    const resources:SessionSettingsDoc=await(await page.request.get('/api/settings',{params:{session:id,scope:'resources'}})).json();
    assert.equal(before.project,'Field notes');
    // startDemo keeps its Project next to the shared provider.toml; state.project is a display name.
    const project=join(dirname(resources.path),before.project);
    const researchPath=join(project,'.echidna','research.jsonl'),research=await readFile(researchPath);
    assert.ok(research.length>0,'the complete suite has unrelated Research/Memory history');
    await page.locator('.session-manage-trigger').click();
    const row=manager.locator(`.session-manager-row[data-session="${id}"]`);
    await row.getByRole('button',{name:'Delete permanently',exact:true}).click();
    await manager.getByRole('textbox',{name:'Type the Session ID to confirm',exact:true}).fill(id);
    await lifecycle(page,'/api/session/lifecycle','delete',()=>manager.getByRole('button',{name:'Delete permanently',exact:true}).click());
    await manager.getByRole('status').filter({hasText:'Session permanently deleted.'}).waitFor();
    assert.equal((await state(page)).sessions.find(session=>session.id===id)!.status,'deleted');
    assert.equal(await row.count(),0);
    await assert.rejects(readFile(join(project,'.echidna','sessions',id,'events.jsonl')),
      (error:NodeJS.ErrnoException)=>error.code==='ENOENT','the native Session stream was actually removed');
    assert.deepEqual(await readFile(researchPath),research,'unrelated Project facts stay byte-identical');
    assert.equal((await page.request.post('/api/session',{data:{id}})).status(),410);
  } finally {
    await page.close();assert.ok((await workspace.request.post('/api/session',{data:{id:original.session}})).ok());
  }
}

/** Presentation-only fault injection; native dependency and crash behavior has CLI/HTTP coverage. */
export async function sessionDeletionFeedbackChecks(workspace:Page,folder?:string) {
  const page=await workspace.context().newPage(),id='delete-feedback-fixture';
  try {
    await page.goto('/');
    await page.evaluate(async id=>{
      const url='/assets/session-management.js',module=await import(url);
      const root=document.createElement('div');root.id='delete-feedback-fixture';document.body.append(root);
      const row={id,title:'Disposable deletion feedback fixture',status:'active',group:'chat',groupTitle:'Chat Sessions',symbol:'requests',current:false};
      let attempts=0;
      const manager=module.sessionManagement(root,async()=>({rows:[{...row}]}),async()=>{
        if(++attempts===1)throw new Error('Session deletion blocked:\n[research_receipt] hypothesis:fixture: receipt-fixture');
        if(attempts===2){row.status='deleting';throw new Error('Native deletion completed; injected private cleanup failure.');}
        row.status='deleted';
      });
      await manager.open();
    },id);
    const manager=page.locator('#delete-feedback-fixture').getByRole('dialog'),notice=manager.getByRole('status');
    const confirm=async(label:string)=>{
      await manager.getByRole('button',{name:label,exact:true}).click();
      await manager.getByRole('textbox',{name:'Type the Session ID to confirm',exact:true}).fill(id);
      await manager.getByRole('button',{name:'Delete permanently',exact:true}).click();
    };
    await confirm('Delete permanently');
    await notice.filter({hasText:'[research_receipt] hypothesis:fixture: receipt-fixture'}).waitFor();
    assert.equal(await notice.evaluate(el=>getComputedStyle(el).whiteSpace),'pre-wrap');
    assert.equal(await manager.getByRole('button',{name:'Active',exact:true}).getAttribute('aria-pressed'),'true');
    await page.setViewportSize({width:390,height:844});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await screenshot(page,folder,'session-delete-dependency-feedback.png');
    await confirm('Delete permanently');
    await notice.filter({hasText:'injected private cleanup failure'}).waitFor();
    assert.equal(await manager.getByRole('button',{name:'Archived',exact:true}).getAttribute('aria-pressed'),'true');
    await manager.getByText('Deletion incomplete · retry to finish cleanup',{exact:true}).waitFor();
    await confirm('Retry deletion');
    await notice.filter({hasText:'Session permanently deleted.'}).waitFor();
    assert.equal(await manager.locator('.session-manager-row').count(),0);
  } finally {await page.close();}
}

export async function sessionLifecycleChecks(workspace:Page,folder?:string) {
  const original=await state(workspace),page=await workspace.context().newPage();
  assert.ok(original.demo&&original.session);
  const mutations:unknown[]=[];
  page.on('request',request=>{
    if(new URL(request.url()).pathname==='/api/session/lifecycle'&&request.method()==='POST')mutations.push(request.postDataJSON());
  });
  const manager=page.getByRole('dialog',{name:'Manage Sessions',exact:true});
  try {
    assert.ok((await page.request.post('/api/session',{data:{id:null}})).ok());
    const id=(await state(page)).session!;
    await page.goto('/');await ready(page);
    await submit(page,'Archive and restore this offline verification note.');
    await page.locator('.chat-entry.assistant').filter({hasText:'The next review is on Friday.'}).waitFor();
    await ready(page);
    const before=await state(page);
    assert.ok(before.requests.length>0);
    const resources:SessionSettingsDoc=await(await page.request.get('/api/settings',{params:{session:id,scope:'resources'}})).json();
    await page.locator('.session-manage-trigger').click();
    const row=manager.locator(`.session-manager-row[data-session="${id}"]`);
    await lifecycle(page,'/api/session/lifecycle','archive',()=>row.getByRole('button',{name:'Archive',exact:true}).click());
    await manager.getByRole('status').filter({hasText:'Session archived.'}).waitFor();
    assert.equal(await page.locator(`.recent-session[data-id="${id}"]`).count(),0);
    assert.equal((await state(page)).sessions.find(session=>session.id===id)!.status,'archived');
    assert.equal((await state(page)).connected,false,'archiving an idle current Session disconnects it');
    await manager.getByRole('button',{name:'Archived',exact:true}).click();
    await lifecycle(page,'/api/session/lifecycle','restore',()=>row.getByRole('button',{name:'Restore',exact:true}).click());
    await manager.getByRole('status').filter({hasText:'Session restored.'}).waitFor();
    assert.equal((await state(page)).connected,false,'restore makes history visible without starting an execution');
    await manager.getByRole('button',{name:'Close',exact:true}).click();
    await page.locator(`.recent-session[data-id="${id}"]`).click();await ready(page);
    await page.locator('.chat-entry.assistant').filter({hasText:'The next review is on Friday.'}).waitFor();
    const restored=await state(page);
    assert.equal(restored.session,id);
    assert.deepEqual(restored.requests.map(request=>request.id),before.requests.map(request=>request.id));
    assert.ok(restored.messages.some(message=>message.role==='user'&&message.text.startsWith('Archive and restore this offline verification note.')));

    await page.locator('.session-manage-trigger').click();
    const count=mutations.length;
    await row.getByRole('button',{name:'Delete permanently',exact:true}).click();
    const confirmation=manager.getByRole('textbox',{name:'Type the Session ID to confirm',exact:true});
    const remove=manager.getByRole('button',{name:'Delete permanently',exact:true});
    assert.ok(await remove.isDisabled());
    await confirmation.fill('another-session');assert.ok(await remove.isDisabled());
    await manager.getByRole('button',{name:'Back to Sessions',exact:true}).click();
    assert.equal(mutations.length,count,'canceling the confirmation does not send a deletion');
    assert.equal((await state(page)).sessions.find(session=>session.id===id)!.status,'active');
    await row.getByRole('button',{name:'Delete permanently',exact:true}).click();
    await confirmation.fill(id);assert.ok(await remove.isEnabled());
    await screenshot(page,folder,'session-delete-confirmation.png');
    await page.setViewportSize({width:390,height:844});
    await confirmation.scrollIntoViewIfNeeded();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    const confirmationBounds=(await confirmation.boundingBox())!;
    assert.ok(confirmationBounds.x>=0&&confirmationBounds.x+confirmationBounds.width<=390);
    await screenshot(page,folder,'session-delete-confirmation-mobile.png');
    await lifecycle(page,'/api/session/lifecycle','delete',()=>remove.click());
    await manager.getByRole('status').filter({hasText:'Session permanently deleted.'}).waitFor();
    assert.equal((await state(page)).sessions.find(session=>session.id===id)!.status,'deleted');
    assert.equal(await row.count(),0);
    await manager.getByRole('button',{name:'Archived',exact:true}).click();assert.equal(await row.count(),0);
    const reopen=await page.request.post('/api/session',{data:{id}});
    assert.equal(reopen.status(),410,'a deleted Session cannot be reopened from a stale link');
    assert.deepEqual(mutations,[{id,action:'archive'},{id,action:'restore'},{id,action:'delete',confirm:id}]);
    await manager.getByRole('button',{name:'Close',exact:true}).click();
    assert.ok((await page.request.post('/api/session',{data:{id:original.session}})).ok());
    const after:SessionSettingsDoc=await(await page.request.get('/api/settings',{params:{session:original.session,scope:'resources'}})).json();
    assert.equal(after.revision,resources.revision,'Session lifecycle leaves shared provider configuration unchanged');
  } finally {
    await page.close();
    assert.ok((await workspace.request.post('/api/session',{data:{id:original.session}})).ok());
  }
}

export async function projectResetChecks(page:Page,folder?:string) {
  const original=await state(page);
  assert.ok(original.demo&&original.session,'reset only the disposable CLI demo');
  const peer=await page.context().newPage();
  try {
    await peer.goto('/');await ready(peer);
    const manager=page.getByRole('dialog',{name:'Manage Sessions',exact:true});
    await page.locator('.session-manage-trigger').click();
    const reset=manager.getByRole('button',{name:'Reset Project',exact:true});
    await reset.click();
    await manager.getByText(/No backup will be kept/).waitFor();
    await screenshot(page,folder,'project-reset.png');
    await manager.getByRole('button',{name:'Cancel',exact:true}).click();
    assert.equal((await state(page)).session,original.session);
    await reset.click();
    await page.setViewportSize({width:390,height:844});
    const confirm=manager.getByRole('button',{name:'Reset permanently',exact:true});
    await confirm.scrollIntoViewIfNeeded();
    assert.ok(await manager.evaluate(el=>el.scrollWidth<=el.clientWidth));
    await screenshot(page,folder,'project-reset-mobile.png');
    await Promise.all([
      page.waitForEvent('framenavigated',frame=>frame===page.mainFrame()),
      peer.waitForEvent('framenavigated',frame=>frame===peer.mainFrame()),
      confirm.click(),
    ]);
    for(const tab of [page,peer]) {
      await tab.locator('#new-session:enabled').waitFor({state:'attached'});
      assert.equal(await tab.locator('.recent-session').count(),0);
      assert.equal(await tab.locator('.chat-entry').count(),0);
    }
    assert.deepEqual((await state(page)).sessions,[]);
    const [created]=await Promise.all([
      peer.waitForResponse(r=>new URL(r.url()).pathname==='/api/session'&&r.request().method()==='POST'),
      peer.locator('#new-session').click(),
    ]);
    assert.ok(created.ok(),await created.text());
    await ready(peer);
    const fresh=await state(peer);
    assert.notEqual(fresh.session,original.session);assert.equal(fresh.sessions.length,1);
  } finally {await peer.close();}
}

export async function missionSessionLifecycleChecks(workspace:Page,folder?:string) {
  const page=await workspace.context().newPage();
  const read=async():Promise<MissionSnapshot>=>await(await page.request.get('/api/missions')).json();
  const before=await read(),attempt=before.attempts.find(attempt=>{
    const worker=before.workers.find(worker=>worker.id===attempt.worker)!;
    const item=before.items.find(item=>item.id===attempt.item)!;
    return !worker.commander&&attempt.session!==worker.session&&attempt.session!==null&&worker.sessionStates[attempt.session]==='active'
      &&attempt.report!==null&&before.missions.find(mission=>mission.id===item.mission)!.state==='completed';
  });
  assert.ok(attempt?.session,'completed offline missions supply a historical child Session');
  const id=attempt.session,worker=before.workers.find(worker=>worker.id===attempt.worker)!;
  const report=before.reports.find(report=>report.id===attempt.report)!;
  const artifact=await page.request.get('/api/missions/artifact',{params:{report:report.id,index:0}});
  assert.ok(artifact.ok());const retained=await artifact.body();
  const manager=page.getByRole('dialog',{name:'Manage Sessions',exact:true});
  const row=manager.locator(`.session-manager-row[data-session="${id}"][data-group="${worker.id}"]`);
  try {
    await page.goto('/missions/sessions?'+new URLSearchParams({worker:worker.id,session:id}));
    await page.getByRole('navigation',{name:'Command workspace views'}).getByRole('button',{name:'Manage Sessions',exact:true}).click();
    await row.waitFor();
    assert.match(await row.locator('xpath=parent::section').getByRole('heading').innerText(),/Child of .* · /,'the manager retains the main/child relationship');
    await lifecycle(page,'/api/missions/session/lifecycle','archive',()=>row.getByRole('button',{name:'Archive',exact:true}).click());
    await manager.getByRole('status').filter({hasText:'Session archived.'}).waitFor();
    assert.equal((await read()).workers.find(value=>value.id===worker.id)!.sessionStates[id],'archived');
    await manager.getByRole('button',{name:'Archived',exact:true}).click();await row.waitFor();
    await screenshot(page,folder,'mission-archived-child.png');
    await page.setViewportSize({width:390,height:844});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await row.getByRole('button',{name:'Restore',exact:true}).scrollIntoViewIfNeeded();
    const bounds=(await manager.boundingBox())!;
    assert.ok(bounds.x>=0&&bounds.x+bounds.width<=390);
    await screenshot(page,folder,'mission-archived-child-mobile.png');
    await lifecycle(page,'/api/missions/session/lifecycle','restore',()=>row.getByRole('button',{name:'Restore',exact:true}).click());
    await manager.getByRole('status').filter({hasText:'Session restored.'}).waitFor();
    const restored=(await read()).workers.find(value=>value.id===worker.id)!;
    assert.equal(restored.sessionStates[id],'active');assert.equal(restored.session,worker.session);
    assert.equal(restored.connected,worker.connected,'restoring a historical child does not reopen its runtime');
    await manager.getByRole('button',{name:'Active',exact:true}).click();
    await row.getByRole('button',{name:'Delete permanently',exact:true}).click();
    await manager.getByRole('textbox',{name:'Type the Session ID to confirm',exact:true}).fill(id);
    await lifecycle(page,'/api/missions/session/lifecycle','delete',()=>manager.getByRole('button',{name:'Delete permanently',exact:true}).click());
    await manager.getByRole('status').filter({hasText:'Session permanently deleted.'}).waitFor();
    const after=await read();
    assert.equal(after.workers.find(value=>value.id===worker.id)!.sessionStates[id],'deleted');
    assert.deepEqual(after.reports,before.reports,'independent task reports remain unchanged after deleting their conversation');
    const kept=await page.request.get('/api/missions/artifact',{params:{report:report.id,index:0}});
    assert.ok(kept.ok());assert.deepEqual(await kept.body(),retained);
    const transcript=await page.request.get('/api/missions/inspect',{params:{worker:worker.id,session:id}});
    assert.equal(transcript.status(),410);
    await manager.getByRole('button',{name:'Close',exact:true}).click();
    await page.goto('/missions/conversation?'+new URLSearchParams({worker:worker.id,session:id}));
    await page.getByText('This Session’s conversation was permanently deleted. Independent task reports remain in Results.',{exact:true}).waitFor();
    assert.equal(await page.locator('.mission-transcript .chat-entry').count(),0);
  } finally {await page.close();}
}
