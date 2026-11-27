import assert from 'node:assert/strict';
import {dirname,join} from 'node:path';
import type {Page} from 'playwright-core';
import type {ComposerSettings} from '../../shared/composer.js';
import type {SessionSettingsDoc} from '../../shared/settings.js';
import {ready,resourceFixture,state,screenshot} from './support.ts';

export async function catalogChecks(workspace:Page,folder?:string) {
  const original=await state(workspace),page=await workspace.context().newPage();
  const resources=await resourceFixture(page);
  let fail=false;
  const models=[{slug:'fixture-text',display_name:'Current fixture',default_reasoning_level:'medium',input_modalities:['text','image'],
    supported_reasoning_levels:[{effort:'low',description:'Fast'},{effort:'medium',description:'Balanced'}]},
    {slug:'catalog-image',display_name:'Advertised image model',default_reasoning_level:'high',input_modalities:['text','image'],context_window:500000,
      supported_reasoning_levels:[{effort:'high',description:'Careful'},{effort:'xhigh',description:'Deep'}]}];
  try {
    assert.ok((await page.request.post('/api/session',{data:{id:null}})).ok());
    const session=(await state(page)).session!;
    await page.route('**/api/composer?*',async route=>{
      const response=await route.fetch(),doc:ComposerSettings=await response.json();
      doc.providers.find(p=>p.id===doc.provider)!.catalog=true;
      await route.fulfill({json:doc});
    });
    await page.route('**/api/models?*',async route=>{
      const url=new URL(route.request().url());
      assert.equal(url.searchParams.get('session'),session);assert.equal(url.searchParams.get('provider'),'primary');
      await route.fulfill(fail?{status:400,json:{error:'Offline catalog unavailable.'}}:{json:models});
    });
    await page.goto('/');await ready(page);
    const composer=page.locator('.composer'),input=composer.getByRole('textbox',{name:'Message Echidna'});
    const text=composer.getByRole('button',{name:'Text model',exact:true}),vision=composer.getByRole('button',{name:'Vision model',exact:true});
    const picker=page.getByRole('dialog',{name:'Text model',exact:true}),lens=page.getByRole('dialog',{name:'Vision model',exact:true});
    await input.fill('Preserve this catalog selection draft.');
    await text.click();
    await picker.getByRole('button',{name:'catalog-image',exact:true}).waitFor();
    assert.equal(await picker.getByRole('button',{name:'Custom model ID…',exact:true}).count(),0);
    assert.equal(await picker.getByRole('button',{name:'Ultra',exact:true}).count(),0);
    async function save(action:()=>Promise<void>) {
      const [response]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname==='/api/composer'&&r.request().method()==='PUT'),action()]);
      assert.ok(response.ok(),await response.text());await picker.waitFor({state:'hidden'});await ready(page);
      return response.request().postDataJSON();
    }
    assert.equal((await save(()=>picker.getByRole('button',{name:'catalog-image',exact:true}).click())).effort,null,'model selection preserves the operator’s provider-default effort');
    await text.click();
    await picker.getByRole('button',{name:'Provider default',exact:true,pressed:true}).waitFor();
    assert.equal((await save(()=>picker.getByRole('button',{name:'High',exact:true}).click())).effort,'high');
    await text.click();
    await picker.getByRole('button',{name:'High',exact:true,pressed:true}).waitFor();
    assert.equal(await picker.getByRole('button',{name:'Low',exact:true}).count(),0);
    // An explicit click on the current catalog entry still reaches native capability import.
    const same=await save(()=>picker.getByRole('button',{name:'catalog-image',exact:true,pressed:true}).click());
    assert.equal(same.model,'catalog-image');assert.equal(same.effort,'high');
    await vision.click();
    await lens.getByRole('button',{name:'High',exact:true,pressed:true}).waitFor();
    assert.equal(await lens.getByRole('button',{name:'Low',exact:true}).count(),0);
    await page.keyboard.press('Escape');
    fail=true;await text.click();
    await picker.getByRole('status').filter({hasText:'Offline catalog unavailable.'}).waitFor();
    assert.equal(await picker.getByRole('button',{name:'catalog-image',exact:true}).count(),0,'directory failure stays visible');
    await page.keyboard.press('Escape');fail=false;
    await page.setViewportSize({width:390,height:844});
    await page.getByRole('button',{name:'Expand Conversation',exact:true}).click();
    await text.click();await picker.getByRole('button',{name:'catalog-image',exact:true}).waitFor();
    const bounds=(await picker.boundingBox())!;
    assert.ok(bounds.x>=0&&bounds.x+bounds.width<=390&&bounds.y>=0&&bounds.y+bounds.height<=844);
    assert.equal(await input.inputValue(),'Preserve this catalog selection draft.');
    await screenshot(page,folder,'composer-catalog.png');
    await page.keyboard.press('Escape');
    models.push(...Array.from({length:16},(_,i)=>({...models[1],slug:'catalog-extra-'+i})));
    await page.setViewportSize({width:390,height:600});
    await text.tap();await picker.getByRole('button',{name:'catalog-extra-15',exact:true}).waitFor();
    const controls=(await composer.locator('.composer-options').boundingBox())!,menu=(await picker.boundingBox())!;
    assert.ok(menu.y+menu.height<=controls.y||menu.y>=controls.y+controls.height,'long catalogs scroll outside the model controls');
    assert.ok(await picker.evaluate(element=>element.scrollHeight>element.clientHeight),'a long catalog uses its own scroll region');
    await vision.tap();await lens.getByRole('button',{name:'High',exact:true,pressed:true}).waitFor();
    await text.tap();await picker.getByRole('button',{name:'catalog-image',exact:true,pressed:true}).waitFor();
    await screenshot(page,folder,'composer-catalog-short-mobile.png');
    await page.keyboard.press('Escape');await page.setViewportSize({width:1672,height:941});
    const settings:SessionSettingsDoc=await (await page.request.get('/api/settings',{params:{session,scope:'resources'}})).json();
    const prefix=['providers','primary'];
    const configured=await page.request.put('/api/settings',{data:{session,scope:'resources',revision:settings.revision,changes:[
      {path:[...prefix,'api_key'],value:null},{path:[...prefix,'base_url'],value:'https://chatgpt.com/backend-api/codex'},
      {path:[...prefix,'codex_subscription','account'],value:'catalog-fixture'},
      {path:[...prefix,'codex_subscription','auth_store'],value:join(dirname(settings.path),'catalog-fixture-auth')},
    ]}});
    assert.ok(configured.ok(),await configured.text());
    await page.goto('/configuration');
    const version=page.getByRole('textbox',{name:'Catalog client version',exact:true});
    await version.waitFor();await version.fill('0.144.1');
    const [saved]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname==='/api/settings'&&r.request().method()==='PUT'),
      page.getByRole('button',{name:'Save changes',exact:true}).click()]);
    assert.ok(saved.ok(),await saved.text());
    const doc:SessionSettingsDoc=await saved.json();
    assert.equal(doc.groups.flatMap(group=>group.fields).find(field=>field.path.join('.')==='providers.primary.codex_subscription.catalog_client_version')!.value,'0.144.1');
  } finally {
    await page.close();
    await resources.restore();
    assert.ok((await workspace.request.post('/api/session',{data:{id:original.session}})).ok());
  }
}
