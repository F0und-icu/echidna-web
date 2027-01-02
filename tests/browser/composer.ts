import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {parse,stringify,type TomlTable} from 'smol-toml';
import type {Locator, Page} from 'playwright-core';
import type {ComposerSettings} from '../../shared/composer.js';
import type {SessionSettingsDoc} from '../../shared/settings.js';
import type {RequestDetail} from '../../shared/workbench.js';
import {ready, resourceFixture, screenshot, state, stateEndpoint} from './support.ts';

export async function composerChecks(workspace: Page, folder?: string) {
  const original = await state(workspace);
  assert.ok(original.demo && original.session);
  const page = await workspace.context().newPage();
  const resources=await resourceFixture(page);
  const activate = async (id: string | null) => {
    const response = await page.request.post('/api/session', {data:{id}});
    assert.ok(response.ok());
  };
  try {
    await activate(null);
    const session = (await state(page)).session;
    assert.ok(session && session !== original.session);
    // Add one shared image-capable connection; selection remains local to this disposable Session.
    const settings: SessionSettingsDoc = await (await page.request.get('/api/settings', {params:{session,scope:'resources'}})).json();
    const provider = ['providers','browser-lens'];
    const fields = settings.groups.find(group => group.id === 'providers')!.fields
      .filter(field => field.path[1] === 'primary' && field.value !== undefined)
      .map(field => ({path:[...provider,...field.path.slice(2)], value:field.path[2] === 'model' ? 'fixture-vision' : field.value}));
    const seeded = await page.request.put('/api/settings', {data:{session, scope:'resources', revision:settings.revision, changes:[
      {path:provider, value:{}}, ...fields, {path:[...provider,'api_key'], value:'local-offline-demo'},
    ]}});
    assert.ok(seeded.ok(), await seeded.text());
    assert.equal((await seeded.json()).pendingReopen,false);
    await page.goto('/');
    await ready(page);
    const composer = page.locator('.composer'), message = composer.getByRole('textbox', {name:'Message Echidna'});
    const modelButton = composer.getByRole('button', {name:'Text model', exact:true});
    const visionButton = composer.getByRole('button', {name:'Vision model', exact:true});
    const modelPicker = page.getByRole('dialog', {name:'Text model', exact:true});
    const visionPicker = page.getByRole('dialog', {name:'Vision model', exact:true});
    const textProvider = (doc: ComposerSettings) => doc.current;
    const lensProvider = (doc: ComposerSettings) => doc.vision.current!;
    const defaultModel = modelPicker.getByRole('button', {name:/^fixture-text(?: · primary)?$/, pressed:true});
    let writes = 0;
    page.on('request', r => { if (r.method() === 'PUT' && new URL(r.url()).pathname === '/api/composer') writes++; });
    async function commit(picker: Locator, action: () => Promise<void>) {
      const before = writes;
      const [response] = await Promise.all([
        page.waitForResponse(r => new URL(r.url()).pathname === '/api/composer' && r.request().method() === 'PUT'),
        action(),
      ]);
      assert.ok(response.ok(), await response.text());
      const saved: ComposerSettings = await response.json();
      assert.equal(saved.session, session);
      assert.equal(typeof response.request().postDataJSON().resourcesRevision,'string');
      await picker.waitFor({state:'hidden'});
      await ready(page);
      assert.equal(writes, before + 1);
      return saved;
    }
    const draft = 'Summarize the field notes using the selected model.';
    const modelId = 'fixture-alternate';
    await message.fill(draft);
    const png = await page.screenshot({clip:{x:0,y:0,width:1,height:1}});
    await composer.locator('input[type=file]').setInputFiles({name:'field-note.png', mimeType:'image/png', buffer:png});
    await modelButton.press('Enter');
    await defaultModel.waitFor();
    assert.equal(await modelPicker.locator('legend').count(), 0);
    assert.equal(await modelPicker.getByRole('button', {name:'Custom model ID…', exact:true}).count(), 1);
    await modelPicker.getByRole('heading', {name:'Reasoning effort',exact:true}).waitFor();
    assert.equal(await modelPicker.getByRole('button', {name:/^(Apply|Cancel)$/}).count(), 0);
    const preset = modelPicker.getByRole('button', {name:/^fixture-vision(?: · browser-lens)?$/});
    const selected = await commit(modelPicker, () => preset.click());
    assert.equal(selected.provider, 'browser-lens');
    await modelButton.click();
    const textPreset = modelPicker.getByRole('button', {name:/^fixture-text(?: · primary)?$/});
    assert.equal((await commit(modelPicker, () => textPreset.press('Enter'))).provider, 'primary');
    await visionButton.click();
    const lens = visionPicker.getByRole('button', {name:'fixture-vision', exact:true});
    await lens.waitFor();
    assert.equal(await visionPicker.getByRole('button', {name:/^(Apply|Cancel)$/}).count(), 0);
    await screenshot(page, folder, 'composer-vision.png');
    const dedicated = await commit(visionPicker, () => lens.click());
    assert.equal(dedicated.vision.mode, 'secondary_tool');
    assert.equal(dedicated.vision.provider, 'browser-lens');
    assert.equal(dedicated.provider, 'primary');
    await visionButton.click();
    await visionPicker.getByText('Dedicated vision model · fixture-vision',{exact:true}).waitFor();
    const lensEffort = await commit(visionPicker, () => visionPicker.getByRole('button',{name:'Low',exact:true}).click());
    assert.equal(lensProvider(lensEffort).effort, 'low');
    assert.equal(textProvider(lensEffort).effort, null);

    await modelButton.click();
    const beforeDraft = writes;
    await message.click();
    await modelPicker.waitFor({state:'hidden'});
    assert.equal(writes, beforeDraft,'closing the model catalog does not save a selection');
    await modelButton.click();
    await defaultModel.waitFor();
    const alternate=modelPicker.getByRole('button',{name:/^fixture-alternate(?: · primary)?$/});
    if (folder) {
      await modelPicker.evaluate(async el => { await Promise.allSettled(el.getAnimations({subtree:true}).map(animation => animation.finished)); });
      await screenshot(page, folder, 'composer-model.png');
    }
    const changedModel = await commit(modelPicker, () => alternate.press('Enter'));
    assert.equal(textProvider(changedModel).model, modelId);
    assert.equal(textProvider(changedModel).effort, null);
    assert.equal(changedModel.vision.provider, 'browser-lens');
    await modelButton.click();
    await modelPicker.getByRole('button', {name:'Provider default',pressed:true,exact:true}).waitFor();
    const high = modelPicker.getByRole('button', {name:'High',exact:true});
    if (folder) {
      await modelPicker.evaluate(async el => { await Promise.allSettled(el.getAnimations({subtree:true}).map(animation => animation.finished)); });
      await screenshot(page, folder, 'composer-effort.png');
    }
    await page.route('**/api/composer', route => route.fulfill({status:400, json:{error:'Fixture rejected this change.'}}), {times:1});
    await high.click();
    await modelPicker.getByRole('status').filter({hasText:'Fixture rejected this change.'}).waitFor();
    await modelPicker.getByRole('button', {name:'Provider default',pressed:true,exact:true}).waitFor();
    const changedEffort = await commit(modelPicker, () => high.press('Space'));
    assert.equal(textProvider(changedEffort).model, modelId, 'an effort edit retains the selected text model');
    assert.equal(textProvider(changedEffort).effort, 'high');
    assert.equal(lensProvider(changedEffort).effort, 'low');
    assert.equal(await message.inputValue(), draft);
    const idle = await state(page);
    await page.route(stateEndpoint, route => route.fulfill({json:{...idle,ready:false,revision:idle.revision + 1}}));
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.locator('#connection-label').filter({hasText:'Processing'}).waitFor();
    assert.ok(await modelButton.isEnabled());
    assert.ok(await visionButton.isEnabled());
    await modelButton.click();
    await modelPicker.getByRole('heading', {name:'Reasoning effort',exact:true}).waitFor();
    await page.keyboard.press('Escape');
    await page.unroute(stateEndpoint);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await ready(page);
    const imageDraft = composer.locator('.image-draft');
    assert.ok(await imageDraft.isVisible());
    assert.equal(await imageDraft.locator('span').innerText(), 'field-note.png');
    assert.deepEqual(await imageDraft.locator('img').evaluate(async (thumbnail: HTMLImageElement) => {
      const image = new Image();
      image.src = thumbnail.src;
      await image.decode();
      return [image.naturalWidth, image.naturalHeight];
    }), [1, 1]);
    await imageDraft.getByRole('button', {name:'Remove image'}).click();

    await composer.getByRole('button', {name:'Send message'}).click();
    await page.locator('.chat-entry.assistant').filter({hasText:'The next review is on Friday.'}).waitFor();
    await ready(page);
    const after = await state(page);
    assert.equal(after.session, session);
    let mainRequests = 0;
    for (const {id} of after.requests) {
      const response = await page.request.get('/api/request', {params:{id}});
      assert.ok(response.ok());
      const detail: RequestDetail = await response.json();
      const captured: {model:string;instructions:string} = JSON.parse(detail.body!);
      if (captured.instructions.startsWith('Select the task relationship')) continue;
      mainRequests++;
      assert.equal(captured.model, modelId);
      assert.equal(detail.capture?.model, modelId);
      assert.equal(detail.capture?.phase,'prepared_for_send');
    }
    assert.ok(mainRequests > 0, 'captured primary model input from the reopened CLI session');
    assert.deepEqual(after.composer,{model:modelId,effort:'high'},'the reopened Session reports the applied model and reasoning effort; the readable capture omits wire reasoning settings');

    await visionButton.click();
    const direct = await commit(visionPicker, () => visionPicker.getByRole('button', {name:'Use text model'}).click());
    assert.equal(direct.vision.route, 'primary_direct');
    await visionButton.click();
    await visionPicker.getByText('Shared with the text model · ' + modelId, {exact:true}).waitFor();
    await visionPicker.getByRole('button', {name:'High',pressed:true,exact:true}).waitFor();
    await page.keyboard.press('Escape');

    await activate(original.session);
    await page.waitForFunction(id => document.querySelector('#session-label')!.textContent === id, original.session);
    await page.setViewportSize({width:390,height:844});
    await page.getByRole('button', {name:'Expand Conversation', exact:true}).tap();
    const optionBounds=()=>composer.locator('.composer-row button:visible').evaluateAll(buttons=>buttons.map(button=>{
      const {left,right,top,bottom}=button.getBoundingClientRect();
      return {left,right,top,bottom};
    }));
    const initial=await optionBounds();
    assert.ok(initial.every((rect,i)=>rect.right-rect.left>=28&&rect.bottom-rect.top>=28&&
      (i===0||rect.left-initial[i-1].right>=3)),'mobile actions are individually reachable on one row');
    await visionButton.tap();
    await visionPicker.getByRole('button', {name:'Use text model',pressed:true}).waitFor();
    assert.deepEqual(await optionBounds(),initial,'opening vision keeps every action in place');
    const bounds = await visionPicker.boundingBox();
    assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 390 && bounds.y >= 0 && bounds.y + bounds.height <= 844);
    await screenshot(page,folder,'composer-mobile-switch.png');
    const controls=await composer.locator('.composer-options').boundingBox();
    assert.ok(controls&&(bounds.y+bounds.height<=controls.y||bounds.y>=controls.y+controls.height),JSON.stringify({bounds,controls}));
    await modelButton.tap();
    await defaultModel.waitFor();
    assert.deepEqual(await optionBounds(),initial,'switching pickers keeps the same touch targets');
    assert.deepEqual((await state(page)).composer,original.composer,'another Session keeps its current model and effort after shared selection changes');
    assert.equal(await visionButton.getAttribute('aria-expanded'), 'false');
    assert.equal(await modelButton.getAttribute('aria-expanded'), 'true');
    await page.keyboard.press('Escape');
    await modelPicker.waitFor({state:'hidden'});
    await page.locator('[data-panel=conversation]').getByRole('button', {name:'Restore overview'}).waitFor();

    // Hold the reply after the real offline CLI confirmed the edit. A late
    // completion must not steal the next Chat's focus, draft or model label.
    await page.setViewportSize({width:1440,height:900});
    const visit=async(id:string)=>{
      await page.locator(`.recent-session[data-id="${id}"]`).click();
      await page.waitForFunction(expected=>document.querySelector('#session-label')!.textContent===expected,id);
      await ready(page);
    };
    await visit(session);
    await modelButton.click();
    let release!:()=>void,received!:()=>void;
    const hold=new Promise<void>(resolve=>{release=resolve;});
    const acknowledged=new Promise<void>(resolve=>{received=resolve;});
    await page.route('**/api/composer',async route=>{
      const response=await route.fetch();received();await hold;
      await route.fulfill({response});
    },{times:1});
    const reply=page.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/api/composer'));
    try {
      await modelPicker.getByRole('button',{name:'Low',exact:true}).click();
      await acknowledged;
      assert.ok(await message.isEnabled());
      await message.fill('Draft during model change');
      assert.ok(await composer.getByRole('button',{name:'Send message'}).isDisabled());
      await visit(original.session);
      await message.fill('Other Chat draft');
      assert.ok(await composer.getByRole('button',{name:'Send message'}).isEnabled());
    } finally {release();}
    const confirmed=await reply;
    assert.ok(confirmed.ok(),await confirmed.text());
    assert.equal((await confirmed.json()).applied.current.effort,'low');
    await page.waitForFunction(()=>document.activeElement===document.querySelector('#message-text'));
    assert.equal(await message.inputValue(),'Other Chat draft');
    assert.equal(await modelButton.locator('.composer-option-label').innerText(),original.composer!.model);
    await visit(session);
    assert.equal(await message.inputValue(),'Draft during model change');
    assert.equal(await modelButton.locator('.composer-option-label').innerText(),modelId);
    assert.equal(await modelButton.locator('.composer-option-detail').innerText(),'Low');
    assert.ok(await composer.getByRole('button',{name:'Send message'}).isEnabled());
  } finally {
    await page.close();
    await resources.restore();
    if ((await state(workspace)).session !== original.session) {
      const response = await workspace.request.post('/api/session', {data:{id:original.session}});
      assert.ok(response.ok());
    }
  }
  await sharedVisionSelectionChecks(workspace);
}

export async function sharedVisionSelectionChecks(workspace:Page) {
  const original=await state(workspace),resources=await resourceFixture(workspace),page=await workspace.context().newPage();
  try {
    const config=parse(await readFile(resources.doc.path,'utf8')),providers=config.providers as TomlTable,mappings=config.capability_mappings as TomlTable;
    const primary=providers.primary as TomlTable,mapping=mappings[String(primary.capability_mapping)] as TomlTable;
    const profile=(config.agent_profiles as TomlTable).default as TomlTable;
    mapping.image_input=false;profile.vision_mode='auto';delete profile.vision;
    providers['shared-image']={...primary,model:'fixture-vision',capability_mapping:'shared-image'};
    const imageMapping:TomlTable={...mapping,structured_output:false};mappings['shared-image']=imageMapping;
    await writeFile(resources.doc.path,stringify(config));
    const opened=await page.request.post('/api/session',{data:{id:null}});assert.ok(opened.ok(),await opened.text());
    const session=(await state(page)).session!;
    imageMapping.image_input=true;
    await writeFile(resources.doc.path,stringify(config));
    const sessionSettings:SessionSettingsDoc=await(await page.request.get('/api/settings',{params:{session}})).json();
    const before=parse(await readFile(sessionSettings.path,'utf8'));
    assert.equal(((before.capability_mappings as TomlTable)['shared-image'] as TomlTable).image_input,false,'the existing Session retains its older mapping');
    await page.goto('/');await ready(page);
    const composer=page.locator('.composer'),input=composer.getByRole('textbox',{name:'Message Echidna'});
    await input.fill('Keep this task draft while selecting shared vision.');
    await composer.getByRole('button',{name:'Vision model',exact:true}).click();
    const picker=page.getByRole('dialog',{name:'Vision model',exact:true});
    await picker.getByText('Choose a dedicated vision model below.',{exact:true}).waitFor();
    const model=picker.getByRole('button',{name:'fixture-vision',exact:true});await model.waitFor();
    assert.ok(await model.isEnabled(),'an image provider without JSON-mode support remains selectable');
    const [saved]=await Promise.all([page.waitForResponse(response=>new URL(response.url()).pathname==='/api/composer'&&response.request().method()==='PUT'),model.click()]);
    assert.ok(saved.ok(),await saved.text());
    const selection:ComposerSettings=await saved.json();
    assert.equal(selection.session,session);assert.equal(selection.vision.provider,'shared-image');assert.equal(selection.vision.route,'secondary_tool');
    await picker.waitFor({state:'hidden'});await ready(page);
    const after=parse(await readFile(sessionSettings.path,'utf8'));
    const applied=(after.capability_mappings as TomlTable)[String(((after.providers as TomlTable)['shared-image'] as TomlTable).capability_mapping)] as TomlTable;
    assert.equal(applied.image_input,true);assert.equal(applied.structured_output,false,'selection never invents JSON-mode support');
    assert.equal(await input.inputValue(),'Keep this task draft while selecting shared vision.');
    assert.equal((await state(page)).requests.length,0,'model selection does not submit a task');
  } finally {
    await page.close();await resources.restore();
    const restored=await workspace.request.post('/api/session',{data:{id:original.session}});assert.ok(restored.ok(),await restored.text());
  }
}
