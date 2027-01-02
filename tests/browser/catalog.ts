import assert from 'node:assert/strict';
import {dirname,join} from 'node:path';
import type {Page} from 'playwright-core';
import type {ComposerSettings} from '../../shared/composer.js';
import type {SessionSettingsDoc} from '../../shared/settings.js';
import {ready,resourceFixture,state,screenshot} from './support.ts';

export async function catalogChecks(workspace:Page,folder?:string) {
  const original=await state(workspace),page=await workspace.context().newPage();
  const longProvider='team-inference-service-southeast-production';
  const resources=await resourceFixture(page);
  let fail=false,companion=false,companionWorks=false,idOnly=false,manual=false,legacyEffort:string|undefined;
  let companionWait:Promise<void>|undefined;const refreshed:string[]=[];
  const models=[{slug:'fixture-text',display_name:'Current fixture',default_reasoning_level:'high',input_modalities:['text','image'],
    supported_reasoning_levels:[{effort:'low',description:'Fast'},{effort:'high',description:'Careful'},{effort:'max',description:'Maximum'}]},
    {slug:'catalog-image',display_name:'Advertised image model',default_reasoning_level:'high',input_modalities:['text','image'],context_window:500000,
      supported_reasoning_levels:[{effort:'high',description:'Careful'},{effort:'xhigh',description:'Deep'}]}];
  try {
    assert.ok((await page.request.post('/api/session',{data:{id:null}})).ok());
    const session=(await state(page)).session!;
    await page.route('**/api/composer?*',async route=>{
      const response=await route.fetch(),doc:ComposerSettings=await response.json();
      const primary=doc.providers.find(p=>p.id===doc.provider)!;
      if(manual)delete primary.catalog;else primary.catalog=true;
      if(legacyEffort!==undefined)doc.current.effort=legacyEffort;
      if(companion)doc.providers.push({id:'__proto__',model:'catalog-image',effort:null,catalog:true},
        {id:longProvider,model:'vendor/enterprise-chat-v4-reasoning-preview',effort:null,manual:true});
      await route.fulfill({json:doc});
    });
    await page.route('**/api/models?*',async route=>{
      const url=new URL(route.request().url());
      assert.equal(url.searchParams.get('session'),session);
      const provider=url.searchParams.get('provider');
      if(url.searchParams.get('refresh')==='true')refreshed.push(provider!);
      if(provider==='__proto__'){
        await companionWait;
        await route.fulfill(companionWorks?{json:[{slug:'companion-only',display_name:'Companion model'},models[1]]}:{status:400,json:{error:'Offline companion catalog unavailable.'}});
      }
      else {
        assert.equal(provider,'primary');
        await route.fulfill(fail?{status:400,json:{error:'Offline catalog unavailable.'}}:{json:idOnly?models.map(({slug,display_name})=>({slug,display_name})):models});
      }
    });
    await page.goto('/');await ready(page);
    const composer=page.locator('.composer'),input=composer.getByRole('textbox',{name:'Message Echidna'});
    const text=composer.getByRole('button',{name:'Text model',exact:true}),vision=composer.getByRole('button',{name:'Vision model',exact:true});
    const picker=page.getByRole('dialog',{name:'Text model',exact:true}),lens=page.getByRole('dialog',{name:'Vision model',exact:true});
    await input.fill('Preserve this catalog selection draft.');
    await text.click();
    await picker.getByRole('button',{name:'catalog-image',exact:true}).waitFor();
    assert.equal(await picker.getByRole('button',{name:'Custom model ID…',exact:true}).count(),1);
    assert.equal(await picker.getByRole('button',{name:'Ultra',exact:true}).count(),0);
    const search=picker.getByRole('searchbox',{name:'Search models'});
    const imageChoice=await picker.getByRole('button',{name:'catalog-image',exact:true}).elementHandle();
    await search.fill('advertised image');
    assert.ok(await imageChoice.evaluate(row=>row.isConnected),'matching model cards survive a query change');
    assert.deepEqual(await picker.locator('.picker-models button').evaluateAll(rows=>rows.map(row=>row.getAttribute('aria-label'))),['catalog-image']);
    await search.press('ArrowDown');
    assert.ok(await picker.getByRole('button',{name:'catalog-image'}).evaluate(button=>document.activeElement===button));
    await search.fill('');
    const effortButtons=()=>picker.getByRole('group',{name:'Reasoning effort',exact:true}).getByRole('button');
    assert.deepEqual(await effortButtons().allTextContents(),['Provider default','Low','High','Max'],'API-key catalogs advertise their exact reasoning levels');
    async function save(action:()=>Promise<void>) {
      const [response]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname==='/api/composer'&&r.request().method()==='PUT'),action()]);
      assert.ok(response.ok(),await response.text());await picker.waitFor({state:'hidden'});await ready(page);
      return response.request().postDataJSON();
    }
    await page.keyboard.press('Escape');
    companion=companionWorks=true;
    let releaseCompanion!:()=>void;
    companionWait=new Promise<void>(resolve=>{releaseCompanion=resolve;});
    try {
      await text.click();
      await picker.getByRole('button',{name:'catalog-image · primary',exact:true}).waitFor();
      await picker.getByRole('status').filter({hasText:'__proto__ · Reading models…'}).waitFor();
      const high=picker.getByRole('button',{name:'High',exact:true});
      assert.ok(await high.isEnabled(),'a slow connection does not block a loaded model or its reasoning levels');
      const providers=picker.getByRole('combobox',{name:'Filter by connection'});
      await picker.evaluate(dialog=>Promise.all(dialog.getAnimations().map(animation=>animation.finished)));
      const toolbar=(await providers.boundingBox())!;
      await search.fill('companion');
      await high.focus();releaseCompanion();
      await picker.getByRole('button',{name:'companion-only · __proto__',exact:true}).waitFor();
      assert.ok(await high.evaluate(button=>button===document.activeElement),'later connections preserve keyboard focus');
      assert.equal(await search.inputValue(),'companion','the pending directory retains the active query');
      assert.equal(await picker.locator('.picker-models .picker-choice').count(),1);
      assert.ok(Math.abs((await providers.boundingBox())!.y-toolbar.y)<1,'a late catalog preserves the filtered toolbar position');
      await search.fill('catalog-image');
      assert.deepEqual(await picker.locator('.picker-models button').evaluateAll(rows=>rows.map(row=>row.getAttribute('aria-label'))),
        ['catalog-image · primary','catalog-image · __proto__'],'the current connection wins over a matching preset on another connection');
      await search.fill('');
      const customPicker=await providers.evaluate(()=>CSS.supports('appearance','base-select'));
      const compactLabel=()=>providers.evaluate((el:HTMLSelectElement)=>{
        const trigger=el.getBoundingClientRect(),range=new Range();
        range.selectNodeContents(el.querySelector('selectedcontent')!);
        const text=range.getBoundingClientRect(),arrow=getComputedStyle(el,'::picker-icon');
        const start=text.left-trigger.left,end=trigger.right-text.right-parseFloat(getComputedStyle(el).columnGap)
          -parseFloat(arrow.width)-parseFloat(arrow.borderRightWidth);
        return text.width>0&&start>0&&start<1.6*parseFloat(getComputedStyle(el).fontSize)&&Math.abs(start-end)<1;
      });
      if(customPicker) {
        assert.ok(await compactLabel(),'the label and chevron share even, compact insets');
        await providers.click();
        assert.ok(await providers.evaluate((el:HTMLSelectElement)=>{
          const trigger=el.getBoundingClientRect();
          return [...el.options].every(option=>{
            const row=option.getBoundingClientRect(),range=new Range();
            range.selectNodeContents(option);
            const text=range.getBoundingClientRect();
            return row.left>=0&&row.right<=innerWidth&&text.width>0&&text.height<=row.height&&
              Math.abs(text.left+text.width/2-trigger.left-trigger.width/2)<1;
          });
        }),'connection labels stay centered under the trigger, including the selected option');
        await screenshot(page,folder,'composer-provider-menu.png');
        await page.keyboard.press('Escape');
        assert.ok(await picker.isVisible(),'Escape closes just the connection menu');
      }
      await providers.selectOption('__proto__');
      if(customPicker)assert.ok(await compactLabel(),'a short connection does not reserve space for a longer label');
      assert.equal(await picker.locator('.picker-models button').count(),2);
      assert.ok(Math.abs((await providers.boundingBox())!.y-toolbar.y)<1,'narrowing results keeps the toolbar still');
      await providers.selectOption(longProvider);
      assert.equal(await providers.getAttribute('title'),longProvider);
      assert.ok(await providers.evaluate(el=>el.scrollHeight<=el.clientHeight+1&&el.scrollWidth<=el.clientWidth+1),
        'a long connection name stays inside the closed picker');
      await providers.selectOption('');
      fail=true;
      await picker.getByRole('button',{name:'Refresh models',exact:true}).click();
      await picker.getByRole('status').filter({hasText:'primary · Offline catalog unavailable.'}).waitFor();
      assert.equal(await picker.getByRole('button',{name:'catalog-image · primary',exact:true}).count(),0,'failed refresh never displays stale catalog success');
      assert.ok(refreshed.includes('primary')&&refreshed.includes('__proto__'));
      fail=false;
      await picker.getByRole('button',{name:'Refresh models',exact:true}).click();
      await picker.getByRole('button',{name:'catalog-image · primary',exact:true}).waitFor();
      assert.equal(await input.inputValue(),'Preserve this catalog selection draft.');
      await page.keyboard.press('Escape');manual=true;
      companionWait=new Promise<void>(resolve=>{releaseCompanion=resolve;});
      await text.click();await picker.getByRole('button',{name:'Custom model ID…',exact:true}).click();
      const custom=picker.getByRole('textbox',{name:'Model ID',exact:true});await custom.fill('unfinished-custom-model');
      await custom.evaluate(input=>(input as HTMLInputElement).setSelectionRange(4,10));
      releaseCompanion();await picker.getByRole('button',{name:'companion-only · __proto__',exact:true}).waitFor();
      assert.equal(await custom.inputValue(),'unfinished-custom-model');
      assert.ok(await custom.evaluate(input=>input===document.activeElement));
      assert.deepEqual(await custom.evaluate(input=>[(input as HTMLInputElement).selectionStart,(input as HTMLInputElement).selectionEnd]),[4,10]);
      await page.keyboard.press('Escape');
    } finally {releaseCompanion();companionWait=undefined;companion=companionWorks=manual=false;fail=false;}
    for(const [value,label] of [['medium','Medium'],['xhigh','Extra high']]) {
      legacyEffort=value;await text.click();
      const saved=picker.getByRole('button',{name:label,exact:true,pressed:true});
      await saved.waitFor();assert.ok(await saved.isDisabled(),'an unsupported saved effort remains visible but cannot be selected');
      await picker.getByText('Saved effort '+label+' is not advertised for this model. Choose a supported level or provider default.',{exact:true}).waitFor();
      assert.deepEqual(await picker.getByRole('group',{name:'Reasoning effort',exact:true}).getByRole('button',{disabled:false}).allTextContents(),['Provider default','Low','High','Max']);
      assert.ok(await picker.getByRole('button',{name:'Low',exact:true}).isEnabled());
      legacyEffort=undefined;
      assert.equal((await save(()=>picker.getByRole('button',{name:'Provider default',exact:true}).click())).effort,null);
    }
    await text.click();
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
    companion=true;await text.click();
    await picker.getByRole('status').filter({hasText:'__proto__ · Offline companion catalog unavailable.'}).waitFor();
    await picker.getByRole('button',{name:'catalog-image · primary',exact:true}).waitFor();
    assert.ok(await picker.getByRole('button',{name:'High',exact:true}).isEnabled());
    assert.equal((await save(()=>picker.getByRole('button',{name:'High',exact:true}).click())).effort,'high','a failed connection does not disable a healthy provider');
    companionWorks=true;await text.click();
    await picker.getByRole('button',{name:'companion-only · __proto__',exact:true}).waitFor();
    assert.ok(await picker.getByRole('button',{name:'companion-only · __proto__',exact:true}).isEnabled(),'prototype-like provider IDs retain successful catalogs');
    assert.equal(await picker.getByRole('status').filter({hasText:'Offline companion catalog unavailable.'}).count(),0);
    await page.setViewportSize({width:375,height:667});
    await picker.locator('.picker-add-id').click();
    const results=picker.locator('.picker-models'),effort=picker.getByRole('group',{name:'Reasoning effort'});
    const rows=(await results.boundingBox())!;
    assert.ok(rows.y+rows.height<=(await effort.boundingBox())!.y,'the manual ID form keeps results above reasoning controls');
    assert.ok(await results.locator('.picker-choice').evaluateAll(cards=>cards.every(card=>
      card.scrollWidth<=card.clientWidth+1&&card.scrollHeight<=card.clientHeight+1)),
      'each card contains its wrapped model name and metadata on mobile');
    assert.ok(await results.locator('.picker-window').first().evaluate(badge=>
      badge.clientHeight<2*parseFloat(getComputedStyle(badge).lineHeight)),'a context size and its unit stay together');
    await effort.scrollIntoViewIfNeeded();
    assert.ok(await effort.evaluate(el=>{
      const box=el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(box.left+box.width/2,box.top+box.height/2));
    }),'reasoning controls remain reachable on short screens');
    await page.setViewportSize({width:1672,height:941});
    await page.keyboard.press('Escape');companion=false;idOnly=true;await text.click();
    await picker.getByText('This model does not advertise reasoning levels. Only the provider default can be selected here.',{exact:true}).waitFor();
    assert.deepEqual(await effortButtons().allTextContents(),['Provider default','High'],'ID-only catalogs do not invent effort choices');
    assert.ok(await picker.getByRole('button',{name:'High',exact:true,pressed:true}).isDisabled());
    assert.ok(await picker.getByRole('button',{name:'Provider default',exact:true}).isEnabled());
    await screenshot(page,folder,'composer-catalog-id-only.png');
    assert.equal((await save(()=>picker.getByRole('button',{name:'Provider default',exact:true}).click())).effort,null);
    await text.click();await picker.getByRole('button',{name:'Provider default',exact:true,pressed:true}).waitFor();
    assert.deepEqual(await effortButtons().allTextContents(),['Provider default']);
    await page.keyboard.press('Escape');idOnly=false;
    await text.click();await save(()=>picker.getByRole('button',{name:'High',exact:true}).click());
    fail=true;await text.click();
    await picker.getByRole('status').filter({hasText:'Offline catalog unavailable.'}).waitFor();
    assert.equal(await picker.getByRole('button',{name:'catalog-image',exact:true}).count(),0,'directory failure stays visible');
    assert.equal(await effortButtons().count(),0,'a failed current catalog cannot present selectable reasoning levels');
    await picker.getByRole('button',{name:'Custom model ID…',exact:true}).click();
    await picker.getByRole('textbox',{name:'Model ID',exact:true}).fill('workspace/non-catalog');
    const manualEdit=await save(()=>picker.getByRole('button',{name:'Use ID'}).click());
    assert.equal(manualEdit.manual,true);
    assert.equal((await state(page)).composer!.model,'workspace/non-catalog');
    fail=false;
    await text.click();await save(()=>picker.getByRole('button',{name:'catalog-image',exact:true}).click());
    await text.click();await save(()=>picker.getByRole('button',{name:'High',exact:true}).click());
    await page.setViewportSize({width:390,height:844});
    await page.getByRole('button',{name:'Expand Conversation',exact:true}).click();
    await text.click();await picker.getByRole('button',{name:'catalog-image',exact:true}).waitFor();
    const bounds=(await picker.boundingBox())!;
    assert.ok(bounds.x>=0&&bounds.x+bounds.width<=390&&bounds.y>=0&&bounds.y+bounds.height<=844);
    assert.equal(await input.inputValue(),'Preserve this catalog selection draft.');
    await screenshot(page,folder,'composer-catalog.png');
    await page.keyboard.press('Escape');
    models.push(...Array.from({length:64},(_,i)=>({...models[1],slug:'catalog-extra-'+i})));
    await page.setViewportSize({width:390,height:600});
    await text.tap();await picker.getByRole('button',{name:'catalog-extra-15',exact:true}).waitFor();
    const controls=(await composer.locator('.composer-options').boundingBox())!,menu=(await picker.boundingBox())!;
    assert.ok(menu.y+menu.height<=controls.y||menu.y>=controls.y+controls.height,'long catalogs scroll outside the model controls');
    assert.ok(await picker.locator('.picker-models').evaluate(element=>element.scrollHeight>element.clientHeight),'a long catalog uses its own scroll region');
    assert.equal(await picker.locator('.picker-match-count').textContent(),String(models.length));
    assert.equal(await picker.locator('.picker-models .picker-choice').count(),48);
    await search.press('ArrowDown');
    for(const [key,expected] of [['ArrowRight','fixture-text'],['ArrowDown','catalog-extra-1'],
      ['ArrowLeft','catalog-extra-0'],['ArrowUp','catalog-image']]) {
      await page.keyboard.press(key);
      assert.equal(await page.evaluate(()=>document.activeElement!.getAttribute('aria-label')),expected);
    }
    await picker.locator('.picker-more').click();
    await picker.getByRole('button',{name:'catalog-extra-63',exact:true}).waitFor();
    await search.fill('extra-63');
    assert.equal(await picker.locator('.picker-match-count').textContent(),'1');
    await search.fill('');
    const effortBounds=(await picker.getByRole('group',{name:'Reasoning effort'}).boundingBox())!;
    assert.ok(effortBounds.y+effortBounds.height<=menu.y+menu.height,'reasoning stays visible on short screens');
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
