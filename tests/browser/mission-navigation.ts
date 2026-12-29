import assert from 'node:assert/strict';
import type {Page} from 'playwright-core';
import type {MissionSnapshot,WorkerView} from '../../shared/mission.js';
import type {SessionSettingsDoc} from '../../shared/settings.js';
import type {ComposerSettings} from '../../shared/composer.js';
import {resourceFixture,screenshot,state as workspaceState} from './support.ts';

const sections=['requests','capabilities','terminal','configuration','instructions','memory','billing'] as const;
type Section=typeof sections[number];

export async function missionNavigationChecks(page:Page,screenshots?:string) {
  const snapshot:MissionSnapshot=await(await page.request.get('/api/missions')).json();
  const commander=snapshot.workers.find(worker=>worker.commander)!;
  const child=snapshot.workers.find(worker=>!worker.commander&&worker.sessions.length>1)!;
  assert.ok(commander?.session&&child?.session,'missionChecks supplies a main Session and a rotated child');
  const previous=child.sessions.find(session=>session!==child.session)!,mission=snapshot.missions.at(-1)!;
  const overview=(await workspaceState(page)).session!;
  const readOverview=async()=>await(await page.request.get('/api/settings',{params:{session:overview}})).json() as SessionSettingsDoc;
  const readCommander=async()=>await(await page.request.get('/api/missions/configuration/settings',
    {params:{worker:commander.id,session:commander.session!}})).json() as SessionSettingsDoc;
  const overviewBefore=await readOverview(),commanderBefore=await readCommander();
  const nav=page.locator('#mission-navigation'),reader=page.locator('.mission-reader-page');
  const identities=page.getByRole('navigation',{name:'Session identities',exact:true});
  const identity=(worker:WorkerView)=>identities.locator(`button[data-worker="${worker.id}"]`);
  const sessionPicker=page.locator('.mission-context-bar').getByRole('button',{name:'Session history',exact:true});
  const tree=(worker:WorkerView,session:string)=>page.locator(`.mission-tree-item[data-worker="${worker.id}"][data-session="${session}"]`);

  async function ready(section:Section,worker:WorkerView,session:string,drawerClosed=false) {
    // Mobile navigation closes the drawer. Its selection survives the exit animation.
    await nav.locator(`[data-mission-view=${section}][aria-current=page]`).waitFor({state:drawerClosed?'attached':'visible'});
    await identities.locator(`button[data-worker="${worker.id}"][aria-pressed=true]`).waitFor();
    await page.locator(`.mission-context-bar [aria-label="Session history"][data-worker="${worker.id}"][data-session="${session}"]`).waitFor();
    if(section==='requests')await page.locator('.mission-requests-identity').filter({hasText:session}).waitFor();
    else if(section==='capabilities')await page.locator('.mission-capabilities .cap-profile').waitFor();
    else if(section==='terminal')await page.locator('.mission-terminal .term-source').filter({hasText:session}).waitFor();
    else {
      await reader.locator('h2').first().filter({hasText:worker.name}).waitFor();
      if(section==='configuration')await reader.locator(worker.commander&&session===worker.session?'.config-sheet .config-section h2':'.mission-configuration-content').waitFor();
      else if(section==='instructions')await reader.locator('.mission-source-content').waitFor();
      else if(section==='memory')await reader.locator('.mission-memory-content').waitFor();
      else await reader.locator(`.receipt-session[title="${session}"]`).waitFor();
    }
    assert.equal(new URL(page.url()).pathname,'/missions/'+section);
    assert.equal(new URL(page.url()).searchParams.get('worker'),worker.id);
    assert.equal(await nav.locator('[aria-current=page]').count(),1,'only the selected Command subpage is current');
    assert.equal(await page.locator('.workspace-nav > a[data-view=missions]').getAttribute('aria-current'),'page');
    assert.equal(await page.locator('#overview-link').getAttribute('aria-current'),null);
    assert.equal(await sessionPicker.getAttribute('data-worker'),worker.id);assert.equal(await sessionPicker.getAttribute('data-session'),session);
    assert.equal(await page.locator('.mission-context-bar select').count(),0,'Session navigation uses visible identity buttons and the icon tree');
    assert.equal(await page.locator('.mission-dialog[open]').count(),0,'Command subpages do not open a modal reader');
    assert.equal((await workspaceState(page)).session,overview,'Command navigation never switches the Overview Session');
  }
  async function navigate(section:Section,worker:WorkerView,session:string) {
    await nav.locator(`[data-mission-view=${section}]`).click();await ready(section,worker,session);
  }

  await page.goto('/missions/requests?'+new URLSearchParams({worker:child.id,session:previous,mission:mission.id}));
  await ready('requests',child,previous);
  for(const section of sections)assert.equal(await nav.locator(`[data-mission-view=${section}] .icon`).count(),1);
  // A coalesced conversation read must not reclaim the picker from the next Session.
  let release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  await page.route('**/api/missions/inspect?*',async route=>{
    const response=await route.fetch();await gate;await route.fulfill({response});
  },{times:1});
  const reading=page.waitForRequest('**/api/missions/inspect?*');
  await nav.locator('[data-mission-view=conversation]').click();await reading;
  await page.evaluate(()=>document.dispatchEvent(new Event('workspace-page-change')));
  await navigate('capabilities',child,previous);
  await tree(commander,commander.session).click();await ready('capabilities',commander,commander.session);
  const late=page.waitForResponse('**/api/missions/inspect?*');
  release();await(await late).finished();
  await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  assert.equal(await sessionPicker.getAttribute('data-session'),commander.session);
  await tree(child,previous).click();await ready('capabilities',child,previous);
  const profiles=page.locator('.mission-capabilities');
  const read=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/missions/capabilities'&&new URL(r.url()).searchParams.has('subject'));
  await profiles.getByRole('button',{name:'Evidence',exact:true}).click();
  const detail=await read;
  assert.ok(detail.ok());
  assert.equal((await detail.json()).command_resource.session_id,previous);
  await screenshot(page,screenshots,'mission-capabilities.png');
  await profiles.getByRole('button',{name:'Receipts',exact:true}).click();
  await ready('terminal',child,previous);
  const output=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/missions/output'&&new URL(r.url()).searchParams.get('preview')==='1');
  await page.locator('.mission-terminal .term-preview summary').first().click();
  const response=await output;
  assert.ok(response.ok());
  assert.equal(new URL(response.url()).searchParams.get('session'),previous);
  assert.equal(new URL(response.url()).searchParams.get('worker'),child.id);
  await tree(commander,commander.session).click();await ready('terminal',commander,commander.session);
  await tree(child,previous).click();await ready('terminal',child,previous);
  assert.equal(await page.locator('.mission-terminal .xterm').count(),0,'history never controls a PTY');
  await screenshot(page,screenshots,'mission-terminal.png');
  const monitor=page.locator('.mission-terminal');
  await monitor.getByRole('button',{name:'Agent terminals',exact:true}).click();
  await monitor.locator('.term-head').filter({hasText:previous}).waitFor();
  assert.equal(await monitor.locator('.term-card').count(),0);
  await screenshot(page,screenshots,'mission-agent-terminals.png');
  await tree(commander,commander.session).click();
  await monitor.locator('.term-head').filter({hasText:commander.session}).waitFor();
  assert.equal(await monitor.locator('.term-head').filter({hasText:previous}).count(),0);
  await tree(child,previous).click();
  await monitor.locator('.term-head').filter({hasText:previous}).waitFor();
  await monitor.getByRole('button',{name:'View command history',exact:true}).click();
  await ready('terminal',child,previous);
  await navigate('configuration',child,previous);
  assert.match(await reader.locator('.mission-source-caption').innerText(),/not a historical Session snapshot/);
  assert.equal(await reader.locator('input,textarea,select,form').count(),0);
  assert.equal(await reader.getByRole('button',{name:'Full configuration',exact:true}).count(),0);
  await navigate('instructions',child,previous);
  assert.equal(await reader.getByRole('button',{name:'Edit source',exact:true}).count(),0);
  assert.equal(await reader.locator('input,textarea,form').count(),0);
  await reader.getByRole('button',{name:'Methods',exact:true}).click();
  await reader.getByRole('button',{name:'methods.md',exact:true}).click();
  await reader.locator('.mission-source-path').filter({hasText:'methods.md'}).waitFor();
  await navigate('memory',child,previous);
  assert.match(await reader.locator('.mission-memory-caption').innerText(),/Read only/);
  assert.equal(await reader.locator('input,textarea,form').count(),0);
  await navigate('billing',child,previous);
  const historicalURL=page.url();
  await sessionPicker.click();
  await page.locator(`#mission-session-picker button[data-worker="${child.id}"][data-session="${child.session}"]`).click();
  await ready('billing',child,child.session!);
  assert.equal(new URL(page.url()).searchParams.get('session'),child.session);
  await page.goBack();await ready('billing',child,previous);
  assert.equal(page.url(),historicalURL,'Back restores the exact child Session and subpage');
  await page.reload();await ready('billing',child,previous);
  assert.equal(page.url(),historicalURL,'a deep-link reload retains the historical Session');
  assert.equal(await tree(child,previous).getAttribute('aria-current'),'page');
  await page.getByRole('button',{name:'Open configuration for '+child.name,exact:true}).click();
  await ready('configuration',child,previous);
  await page.getByRole('button',{name:'Open billing for '+child.name,exact:true}).click();
  await ready('billing',child,previous);
  await screenshot(page,screenshots,'mission-navigation-billing.png');

  await navigate('instructions',child,previous);
  await tree(commander,commander.session!).click();await ready('instructions',commander,commander.session!);
  await reader.getByRole('button',{name:'Edit source',exact:true}).click();
  const edit=page.locator('.mission-dialog');await edit.getByRole('textbox',{name:'Instruction source',exact:true}).waitFor();
  assert.ok(await edit.getByRole('button',{name:'Save source',exact:true}).isEnabled());
  const source=edit.getByRole('textbox',{name:'Instruction source',exact:true});
  await source.fill(await source.inputValue()+'\nKeep navigation independent of a source save.\n');
  let releaseSave!:()=>void,saveEntered!:()=>void;
  const blocked=new Promise<void>(resolve=>{releaseSave=resolve;}),entered=new Promise<void>(resolve=>{saveEntered=resolve;});
  await page.route('**/api/missions/command',async route=>{
    assert.equal(route.request().postDataJSON().action,'worker.guidance');
    const response=await route.fetch();saveEntered();await blocked;await route.fulfill({response});
  },{times:1});
  try {
    await edit.getByRole('button',{name:'Save source',exact:true}).click();await entered;
    await edit.getByRole('button',{name:'Close',exact:true}).click();
    await tree(child,previous).click();await ready('instructions',child,previous);
    await navigate('memory',child,previous);
    const saved=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/missions/command');
    const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/missions');
    releaseSave();await(await saved).finished();await(await refreshed).finished();
    await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    await ready('memory',child,previous);
    assert.equal(await reader.locator('.mission-source-content').count(),0,'a late main instruction save cannot replace the selected child memory page');
  } finally {releaseSave();}
  await identity(commander).click();await ready('memory',commander,commander.session!);
  await navigate('configuration',commander,commander.session!);
  await reader.locator('[data-category=runtime]').click();
  const limit=reader.getByLabel('Model requests per turn',{exact:true}),original=await limit.inputValue(),draft=original==='31'?'32':'31';
  await limit.fill(draft);
  await navigate('billing',commander,commander.session!);
  await tree(child,previous).click();await ready('billing',child,previous);
  await navigate('configuration',child,previous);
  assert.equal(await reader.getByRole('button',{name:'Save changes',exact:true}).count(),0,'child configuration remains read only after visiting the main editor');
  await identity(commander).click();await ready('configuration',commander,commander.session!);
  assert.equal(await limit.inputValue(),draft,'the main configuration draft survives subpage and child Session navigation');
  assert.equal(await reader.getByRole('button',{name:'Save changes',exact:true}).isEnabled(),true);
  await screenshot(page,screenshots,'mission-navigation-configuration.png');

  await page.locator('#overview-link').click();
  assert.ok(await nav.isHidden());assert.equal(await page.locator('#overview-link').getAttribute('aria-current'),'page');
  await page.locator('a[data-view=configuration]').click();
  await page.locator('#configuration-page .config-filebar').filter({hasText:overview}).waitFor();
  assert.equal(new URL(page.url()).pathname,'/configuration');
  assert.equal((await readOverview()).revision,overviewBefore.revision);
  assert.equal((await readCommander()).revision,commanderBefore.revision,'draft navigation never writes main Session configuration');
  await page.getByRole('link',{name:'Command map',exact:true}).click();
  await nav.waitFor({state:'visible'});
  await navigate('configuration',commander,commander.session!);
  assert.equal(await limit.inputValue(),draft,'the main draft survives an Overview visit');
  await reader.getByRole('button',{name:'Reload from disk',exact:true}).click();
  await reader.getByRole('button',{name:'Discard edits',exact:true}).click();
  // Save is also disabled while the replacement document is still loading.
  await reader.getByRole('button',{name:'Reload from disk',exact:true,disabled:false}).waitFor();
  await reader.getByRole('button',{name:'Save changes',exact:true,disabled:true}).waitFor();
  assert.equal(await limit.inputValue(),original);
  await reopenNavigationCheck(page,commander,child,previous,mission.id);
  await sharedModelsNavigationCheck(page,commander,child,overview);

  const viewport=page.viewportSize()!;await page.setViewportSize({width:390,height:844});
  try {
    for(const section of sections){
      await page.getByRole('button',{name:'Open sidebar',exact:true}).click();
      // The drawer is visible before its slide-in reaches the viewport.
      await page.locator('.sidebar').evaluate(panel=>Promise.all(panel.getAnimations().map(animation=>animation.finished)));
      const link=nav.locator(`[data-mission-view=${section}]`);await link.scrollIntoViewIfNeeded();
      const box=(await link.boundingBox())!;assert.ok(box.x>=0&&box.x+box.width<=390,'the mobile Command subpage link is reachable');
      await link.click();
      if(section==='terminal'){
        // After the reload, direct navigation opens the Agent view. The
        // Receipts shortcut above is the route that selects history itself.
        await monitor.getByRole('button',{name:'Agent terminals',exact:true,pressed:true}).waitFor();
        await monitor.locator('.term-head').filter({hasText:commander.session!}).waitFor();
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        await monitor.getByRole('button',{name:'Command history',exact:true}).click();
      }
      await ready(section,commander,commander.session!,true);
      await nav.waitFor({state:'hidden'});
      assert.equal(await page.getByRole('button',{name:'Open sidebar',exact:true}).getAttribute('aria-expanded'),'false');
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'the Command subpage fits the mobile viewport');
    }
    await screenshot(page,screenshots,'mission-navigation-mobile.png');
  } finally {await page.setViewportSize(viewport);}
  await page.locator('#overview-link').click();
}

async function sharedModelsNavigationCheck(page:Page,commander:WorkerView,child:WorkerView,overview:string) {
  const resources=await resourceFixture(page);
  const readWorker=async(worker:string):Promise<ComposerSettings>=>{
    const response=await page.request.post('/api/missions/command',{data:{operation_id:crypto.randomUUID(),action:'worker.settings',worker}});
    assert.ok(response.ok(),await response.text());return response.json();
  };
  const commanderBefore=await readWorker(commander.id),childBefore=await readWorker(child.id),chatBefore=(await workspaceState(page)).composer;
  const reader=page.locator('.mission-reader-page');
  try {
    await page.locator('#mission-navigation [data-mission-view=configuration]').click();
    await reader.locator('[data-category=providers]').click();
    await reader.getByText('Shared models & connections',{exact:true}).waitFor();
    const model=reader.getByRole('textbox',{name:'Model',exact:true});
    await model.fill('shared-map-preset');
    const [saved]=await Promise.all([
      page.waitForResponse(r=>new URL(r.url()).pathname==='/api/missions/configuration/settings'&&r.request().method()==='PUT'),
      reader.getByRole('button',{name:'Save changes',exact:true}).click(),
    ]);
    assert.ok(saved.ok(),await saved.text());
    const shared:SessionSettingsDoc=await saved.json();
    assert.equal(shared.scope,'resources');assert.equal(shared.pendingReopen,false);
    assert.equal(shared.path,resources.doc.path,'Chat and Command Map edit the same shared configuration');
    const chat:SessionSettingsDoc=await(await page.request.get('/api/settings',{params:{session:overview,scope:'resources'}})).json();
    assert.equal(chat.revision,shared.revision);
    assert.equal(chat.groups.find(group=>group.id==='providers')!.fields.find(field=>field.path.join('.')==='providers.primary.model')!.value,'shared-map-preset');
    const main=await readWorker(commander.id),worker=await readWorker(child.id);
    assert.equal(main.providers.find(provider=>provider.id==='primary')!.model,'shared-map-preset');
    assert.equal(worker.providers.find(provider=>provider.id==='primary')!.model,'shared-map-preset','existing child discovers the shared preset without configuration copies');
    assert.deepEqual(main.current,commanderBefore.current);assert.deepEqual(worker.current,childBefore.current);
    assert.deepEqual((await workspaceState(page)).composer,chatBefore);
    assert.ok(await reader.getByRole('button',{name:'Reopen to apply',exact:true}).isHidden());
  } finally {
    await resources.restore();
    await reader.getByRole('button',{name:'Reload from disk',exact:true}).click();
  }
}

async function reopenNavigationCheck(workspace:Page,commander:WorkerView,child:WorkerView,session:string,mission:string) {
  const page=await workspace.context().newPage();
  let release!:()=>void,entered!:()=>void,reopened=false;
  const pending=new Promise<void>(resolve=>{release=resolve;}),received=new Promise<void>(resolve=>{entered=resolve;});
  try {
    // Substitute only the disconnected observation and the delayed open reply; do not stop the real fixture process.
    await page.route('**/api/missions',async route=>{
      const response=await route.fetch(),snapshot:MissionSnapshot=await response.json();
      if(!reopened)Object.assign(snapshot.workers.find(worker=>worker.id===commander.id)!,{connected:false,ready:false});
      await route.fulfill({json:snapshot});
    });
    await page.route('**/api/missions/command',async route=>{
      if(route.request().postDataJSON().action!=='worker.open'){await route.continue();return;}
      entered();await pending;await route.fulfill({json:commander});
    });
    await page.goto('/missions/configuration?'+new URLSearchParams({worker:commander.id,session:commander.session!,mission}));
    const reader=page.locator('.mission-reader-page');
    await reader.getByRole('button',{name:'Reopen Session to configure',exact:true}).click();await received;
    await page.locator(`.mission-tree-item[data-worker="${child.id}"][data-session="${session}"]`).click();
    await reader.locator('h2').first().filter({hasText:child.name}).waitFor();
    await page.locator('#mission-navigation [data-mission-view=memory]').click();
    await reader.locator('.mission-memory-content').waitFor();
    const response=page.waitForResponse(result=>new URL(result.url()).pathname==='/api/missions/command');
    const refreshed=page.waitForResponse(result=>new URL(result.url()).pathname==='/api/missions');
    reopened=true;release();await(await response).finished();await(await refreshed).finished();
    await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    assert.equal(new URL(page.url()).pathname,'/missions/memory');
    assert.match(await reader.locator('h2').first().innerText(),new RegExp(child.name));
    assert.ok(await reader.locator('.mission-memory-content').isVisible());
    assert.equal(await reader.locator('.config-sheet').count(),0,'a late Session reopen cannot replace the selected child memory page');
    assert.equal(await page.locator('.mission-dialog[open]').count(),0,'a late Session reopen cannot open a detached modal');
  } finally {release();await page.close();}
}
