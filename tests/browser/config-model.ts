import assert from 'node:assert/strict';
import type {Page} from 'playwright-core';
import type {SessionSettingsDoc} from '../../shared/settings.js';
import {resourceFixture,screenshot,state} from './support.ts';

export async function configModelChecks(workspace:Page,folder?:string) {
  const original=await state(workspace),page=await workspace.context().newPage();
  const resources=await resourceFixture(page);
  const models=[{slug:'fixture-text',display_name:'Current fixture'},
    {slug:'catalog-config-test',display_name:'Configuration model',input_modalities:['text','image']},
    ...Array.from({length:12},(_,i)=>({slug:'third-party/model-for-a-long-deployment-name-'+i,display_name:'示例模型 '+i}))];
  let fail=false;
  function catalogSettings(doc:SessionSettingsDoc) {
    for(const field of doc.groups.find(group=>group.id==='providers')!.fields){
      if(field.path[1]!=='primary')continue;
      if(field.path[2]==='api_key')field.configured=false;
      if(field.path[2]==='codex_subscription'&&['account','auth_store'].includes(field.path[3])){
        field.configured=true;field.value='offline-catalog-fixture';
      }
    }
    return doc;
  }
  try {
    assert.ok((await page.request.post('/api/session',{data:{id:null}})).ok());
    const session=(await state(page)).session!;
    const read=async()=>await(await page.request.get('/api/settings',{params:{session,scope:'resources'}})).json() as SessionSettingsDoc;
    const before=await read();
    await page.route('**/api/settings?*',async route=>{
      const response=await route.fetch();await route.fulfill({json:catalogSettings(await response.json())});
    });
    await page.route('**/api/models?*',async route=>{
      const query=new URL(route.request().url()).searchParams;
      assert.equal(query.get('session'),session);assert.equal(query.get('provider'),'primary');
      await route.fulfill(fail?{status:400,json:{error:'Fixture catalog unavailable.'}}:{json:models});
    });
    await page.route('**/api/subscription?*',route=>route.fulfill({json:{account:'fixture',state:'connected'}}));
    await page.goto('/configuration');
    const editor=page.locator('#configuration-page'),model=editor.getByRole('combobox',{name:'Model',exact:true});
    await model.locator('option[value=catalog-config-test]').waitFor({state:'attached'});
    assert.equal(await editor.getByRole('textbox',{name:'Model',exact:true}).count(),0);
    const search=editor.getByRole('searchbox',{name:'Filter available models'});
    const initialHeight=(await model.boundingBox())!.height;
    await search.fill('示例模型 11');
    await search.press('Enter');
    assert.equal(await model.inputValue(),models.at(-1)!.slug);
    assert.equal(await search.inputValue(),'');
    assert.equal((await model.boundingBox())!.height,initialHeight,'a long model ID does not move the next field');
    assert.ok(await model.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'the model label leaves room for its arrow');
    assert.ok(await model.evaluate(el=>el.getBoundingClientRect().right<=el.parentElement!.getBoundingClientRect().right+1));
    await search.fill('unlisted model');
    await search.press('Enter');
    assert.equal(await model.inputValue(),models.at(-1)!.slug,'a miss leaves the draft intact');
    await search.fill('Configuration model');
    await search.press('Enter');
    assert.equal(await model.inputValue(),'catalog-config-test');
    assert.equal((await read()).revision,before.revision,'choosing a catalog model only changes the editor draft');
    await editor.getByRole('button',{name:'Runtime',exact:true}).click();
    await editor.getByLabel('Model requests per turn',{exact:true}).fill('19');
    await editor.getByRole('button',{name:'Providers',exact:true}).click();
    assert.equal(await model.inputValue(),'catalog-config-test');
    await screenshot(page,folder,'configuration-model-select.png');
    const [saved]=await Promise.all([
      page.waitForResponse(r=>new URL(r.url()).pathname==='/api/settings'&&r.request().method()==='PUT'),
      editor.getByRole('button',{name:'Save changes',exact:true}).click(),
    ]);
    assert.ok(saved.ok(),await saved.text());
    assert.deepEqual(saved.request().postDataJSON(),{session,scope:'resources',revision:before.revision,changes:[
      {path:['providers','primary','model'],value:'catalog-config-test'},
    ]});
    assert.equal((await saved.json()).pendingReopen,false,'shared edits do not reopen the selected Session');
    await editor.getByRole('button',{name:'Runtime',exact:true}).click();
    assert.equal(await editor.getByLabel('Model requests per turn',{exact:true}).inputValue(),'19','a resource save preserves the separate Session draft');
    const [sessionSaved]=await Promise.all([
      page.waitForResponse(r=>new URL(r.url()).pathname==='/api/settings'&&r.request().method()==='PUT'),
      editor.getByRole('button',{name:'Save changes',exact:true}).click(),
    ]);
    assert.ok(sessionSaved.ok(),await sessionSaved.text());
    assert.equal(sessionSaved.request().postDataJSON().scope,'session');
    assert.deepEqual(sessionSaved.request().postDataJSON().changes,[{path:['runtime','model_request_limit_per_turn'],value:19}]);
    await editor.getByRole('button',{name:'Providers',exact:true}).click();
    // The UI catalog boundary is synthetic; native capability imports are exercised by model-catalog.test.mjs.
    await editor.getByRole('button',{name:'Reload from disk',exact:true}).click();
    await model.locator('option[value=catalog-config-test]').waitFor({state:'attached'});
    await model.selectOption('fixture-text');fail=true;
    await editor.getByRole('button',{name:'Refresh models',exact:true}).click();
    await editor.getByText('Fixture catalog unavailable.',{exact:true}).waitFor();
    assert.equal(await model.inputValue(),'fixture-text','a catalog error retains the chosen model draft');
    assert.ok(await model.isDisabled());fail=false;
    await editor.getByRole('button',{name:'Refresh models',exact:true}).click();
    await model.selectOption('catalog-config-test');

    // The same component must retain the main Session identity in every scoped request.
    const scopedSession='fixture-commander-session';let scopedSaved=false;
    const scoped=catalogSettings({...await read(),session:scopedSession});
    await page.route('**/api/missions/configuration/**',async route=>{
      const request=route.request(),url=new URL(request.url());
      assert.equal(url.searchParams.get('worker'),'commander');assert.equal(url.searchParams.get('session'),scopedSession);
      if(url.pathname.endsWith('/models')){assert.equal(url.searchParams.get('provider'),'primary');await route.fulfill({json:models});return;}
      if(url.pathname.endsWith('/subscription')){await route.fulfill({json:{account:'fixture',state:'connected'}});return;}
      assert.ok(url.pathname.endsWith('/settings'));
      if(request.method()==='PUT'){
        assert.deepEqual(request.postDataJSON(),{session:scopedSession,scope:'resources',revision:scoped.revision,
          changes:[{path:['providers','primary','model'],value:'fixture-text'}]});
        scopedSaved=true;scoped.revision='scoped-saved-revision';
        scoped.groups.find(group=>group.id==='providers')!.fields.find(field=>field.path.join('.')==='providers.primary.model')!.value='fixture-text';
      }
      await route.fulfill({json:scoped});
    });
    await page.evaluate(async session=>{
      const modulePath='/assets/configuration/editor.js',module=await import(modulePath);
      const editor=module.createSessionConfiguration(session,{endpoint:(path:string)=>{
        const url=new URL(path,location.origin);url.pathname=url.pathname.replace('/api/','/api/missions/configuration/');
        url.searchParams.set('worker','commander');url.searchParams.set('session',session);return url.pathname+url.search;
      },onAuthorized:()=>{}});
      document.querySelector('#configuration-page')!.replaceChildren(editor.root);
      editor.describe('Main Session',true);editor.show();
    },scopedSession);
    await model.locator('option[value=fixture-text]').waitFor({state:'attached'});
    await model.selectOption('fixture-text');
    await editor.getByRole('button',{name:'Save changes',exact:true}).click();
    await editor.locator('.config-status').filter({hasText:/Shared.*saved|saved.*shared/i}).waitFor();
    assert.ok(scopedSaved);
    assert.equal((await read()).groups.find(group=>group.id==='providers')!.fields.find(field=>field.path.join('.')==='providers.primary.model')!.value,
      'catalog-config-test','synthetic scoped routing does not mutate the real shared fixture');
  } finally {
    await page.close({runBeforeUnload:false});
    await resources.restore();
    if(original.session)assert.ok((await workspace.request.post('/api/session',{data:{id:original.session}})).ok());
  }
}
