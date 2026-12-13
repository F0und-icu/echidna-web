import assert from 'node:assert/strict';
import type {Page} from 'playwright-core';
import type {ComposerSettings} from '../../shared/composer.js';
import type {MissionSnapshot} from '../../shared/mission.js';
import type {SessionSettingsDoc} from '../../shared/settings.js';
import {state,stateEndpoint} from './support.ts';

// Presentation-only fixtures: backend/CLI tests establish actual application.
export async function configurationStatusChecks(workspace:Page) {
  const original=await state(workspace);
  const selection:ComposerSettings=await(await workspace.request.get('/api/composer',{params:{session:original.session!}})).json();
  assert.ok(selection.applied);
  const saved:ComposerSettings={...selection,revision:'pending-presentation-revision',current:{model:'saved-but-not-active',effort:null},
    queued:true,pendingReopen:false,update:{revision:'pending-presentation-revision',status:'queued',message:'Waiting for the current task to complete.'}};
  const page=await workspace.context().newPage(),errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  let revision=original.revision+1;
  await page.route(stateEndpoint,route=>route.fulfill({json:{...original,revision,queuedComposer:saved,configurationUpdate:saved.update}}));
  await page.route('**/api/composer?**',route=>route.fulfill({json:saved}));
  try {
    await page.goto('/');
    const controls=page.locator('.composer-options').first(),text=controls.getByRole('button',{name:'Text model',exact:true});
    await controls.locator('.composer-configuration-status').filter({hasText:'Update queued'}).waitFor();
    assert.ok((await text.innerText()).includes(selection.applied.current.model));
    assert.ok(!(await text.innerText()).includes(saved.current.model),'saved model is never mislabeled as the running model');
    await text.click();
    const picker=page.getByRole('dialog',{name:'Text model',exact:true});
    await picker.getByText('Selected · saved-but-not-active · Provider default',{exact:true}).waitFor();
    await picker.locator('.picker-note').filter({hasText:'Active · '+selection.applied.current.model}).waitFor();
    await page.keyboard.press('Escape');
    saved.queued=false;saved.pendingReopen=true;
    saved.update={...saved.update,status:'rejected',message:'The task stopped before this configuration could be applied.'};revision++;
    await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    await controls.locator('.composer-configuration-status').filter({hasText:'Not applied'}).waitFor();
    assert.ok((await text.innerText()).includes(selection.applied.current.model));

    // An OAuth callback reloads shared settings instead of returning a resource-save response.
    const resources:SessionSettingsDoc=await(await page.request.get('/api/settings',
      {params:{session:original.session!,scope:'resources'}})).json();
    await page.route('**/api/settings?**',route=>route.fulfill({json:{...resources,resourcesSaved:false,update:saved.update}}));
    await page.goto('/configuration?section=providers');
    const status=page.locator('#config-status'),rejected=saved.update;
    await status.filter({hasText:'Current Session · '+rejected.message}).waitFor();
    assert.ok(await status.evaluate(element=>element.classList.contains('config-error')));
    saved.update={...saved.update,status:'applied',message:'Configuration applied to this Session.'};revision++;
    await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    await status.filter({hasText:'Current Session · Configuration applied to this Session.'}).waitFor();
    assert.ok(!await status.evaluate(element=>element.classList.contains('config-error')));
    saved.update=rejected;revision++;

    const snapshot:MissionSnapshot=await(await workspace.request.get('/api/missions')).json();
    const main=snapshot.workers.find(worker=>worker.commander)!,child=snapshot.workers.find(worker=>!worker.commander&&worker.session)!;
    main.settings={...saved,session:main.session!};child.settings={...saved,session:child.session!};
    await page.route('**/api/missions',route=>route.fulfill({json:snapshot}));
    await page.route('**/api/missions/composer?*',route=>{
      const request=route.request(),id=new URL(request.url()).searchParams.get('worker');
      assert.equal(request.method(),'GET','status presentation never mutates the worker');
      return route.fulfill({json:snapshot.workers.find(worker=>worker.id===id)!.settings});
    });
    await page.goto('/missions/conversation?'+new URLSearchParams({worker:main.id,session:main.session!}));
    const mainControls=page.locator('.mission-model-controls');
    await mainControls.locator('.composer-configuration-status').filter({hasText:'Not applied'}).waitFor();
    assert.ok((await mainControls.locator('[data-role=text]').innerText()).includes(selection.applied.current.model));
    await page.goto('/missions/configuration?'+new URLSearchParams({worker:child.id,session:child.session!}));
    const reader=page.locator('.mission-reader-page .mission-configuration-content');
    await reader.getByText(saved.update.message,{exact:true}).waitFor();
    assert.match(await reader.innerText(),/Active text model/);
    assert.match(await reader.innerText(),/Saved text model\s+saved-but-not-active/);
    assert.equal(await reader.locator('input,textarea,select,form').count(),0,'child configuration stays read only');

    child.settings={...child.settings!,current:selection.current,applied:selection.applied,pendingReopen:false,
      update:{revision:selection.revision,status:'applied',message:'Configuration applied to this Session.'}};
    snapshot.revision++;
    const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/missions');
    await page.evaluate(()=>document.dispatchEvent(new Event('workspace-page-change')));await refreshed;
    await reader.getByText('Configuration applied to this Session.',{exact:true}).waitFor();
    assert.ok(!(await reader.innerText()).includes('saved-but-not-active'),'an open child reader refreshes when application finishes');
    assert.deepEqual(errors,[]);
  } finally {await page.close();}
}
