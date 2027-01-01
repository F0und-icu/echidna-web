import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {once} from 'node:events';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {json} from 'node:stream/consumers';
import type {Locator, Page} from 'playwright-core';
import {parse} from 'smol-toml';
import type {McpServer, SessionSettingsDoc} from '../../shared/settings.js';
import {resourceFixture, screenshot, state, stateEndpoint} from './support.ts';

const setting = (page: Page, ...path: string[]) => page.locator(`[data-setting='${JSON.stringify(path)}']`);
const primary = (page: Page, field: string) => setting(page, 'providers', 'primary', field).locator('input');
const status = (page: Page) => page.locator('#config-status');
const selectCategory = (page: Page, id: string) => page.locator('[data-category=' + id + ']').click();
const pick = (group: Locator, value: string) => group.locator('input[type=radio][value="' + value + '"]').check();
const projectServer:McpServer={name:'notes-local',scope:'project',applied:{version:1,enabled:true,endpoint:{transport:'stdio',protocol:'2025-11-25'}}};
const inventoryEndpoint=(url:URL)=>url.pathname==='/api/mcp/servers';

async function save(page: Page, code = 200) {
  const [response] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === '/api/settings' && r.request().method() === 'PUT'),
    page.getByRole('button', {name:'Save changes'}).click(),
  ]);
  assert.equal(response.status(), code);
  if (code === 200) await page.locator('#config-status.editor-saved').waitFor();
  return response;
}

export async function configurationChecks(workspace: Page, folder?: string) {
  const page = await workspace.context().newPage(), rival = await workspace.context().newPage();
  const resources=await resourceFixture(page);
  try {
    const reads: string[] = [];
    page.on('request', r => {
      const url=new URL(r.url()),path=url.pathname;
      if (r.method() === 'GET' && ['/api/settings','/api/config','/api/config/info'].includes(path)) reads.push(path+'?scope='+url.searchParams.get('scope'));
    });
    await page.goto('/', {waitUntil:'domcontentloaded'});
    await page.locator('#connection-status[data-state=connected]').waitFor();
    assert.deepEqual(reads, []);
    const message = page.locator('#message-text'), chatDraft = 'Keep this unsent conversation draft.';
    await message.fill(chatDraft);
    const current = await state(page);
    assert.ok(current.demo && current.session);
    const [response] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).searchParams.get('session') === current.session && new URL(r.url()).pathname === '/api/settings'),
      page.getByRole('link', {name:'Configuration'}).click(),
    ]);
    const doc: SessionSettingsDoc = await response.json();
    assert.equal(doc.session, current.session);
    assert.equal(doc.scope,'resources');
    await page.locator('.config-filebar').filter({hasText:doc.session}).waitFor();
    assert.equal((await page.locator('.config-filebar').innerText()).includes(doc.path), false);
    assert.doesNotMatch(await page.locator('#config-session-title').innerText(),/\[Echidna Web model/,'host guidance is not part of the Session title');
    const disk = async () => parse(await readFile(doc.path, 'utf8')) as unknown as {
      providers:{primary:{api_key?:string; credential_ref?:string; model:string}};
      agent_profiles:Record<string,{vision_mode:string}>; capability_mappings:Record<string,{reasoning_effort?:string}>;
      runtime?:{auto_compact?:boolean;task_selection_reasoning_effort?:string;compaction_reasoning_effort?:string};
    };
    const initial = await disk(), original = initial.providers.primary;
    const sessionDoc:SessionSettingsDoc=await(await page.request.get('/api/settings',{params:{session:current.session,scope:'session'}})).json();
    const sessionDisk=async()=>parse(await readFile(sessionDoc.path,'utf8')) as unknown as Awaited<ReturnType<typeof disk>>;
    assert.equal(original.api_key, 'local-offline-demo', 'browser checks use the offline fixture');
    assert.equal(JSON.stringify(doc).includes(original.api_key), false);
    assert.equal(new URL(page.url()).pathname, '/configuration');
    assert.deepEqual(reads, ['/api/settings?scope=resources']);
    await primary(page, 'model').waitFor();
    await screenshot(page, folder, 'configuration-desktop.png');
    await page.getByRole('button',{name:'Browse models'}).click();
    await page.getByRole('combobox',{name:'Available models'}).selectOption('fixture-alternate');
    assert.equal(await primary(page,'model').inputValue(),'fixture-alternate');
    assert.equal((await disk()).providers.primary.model,original.model,'model browsing only edits the draft');
    await primary(page,'model').fill(original.model);
    const base=primary(page,'base_url'),savedBase=await base.inputValue();
    await base.fill('https://example.invalid/v1');
    assert.ok(await page.getByRole('combobox',{name:'Available models'}).isHidden());
    await page.getByText('Save connection changes to browse models.').waitFor();
    await base.fill(savedBase);
    await page.getByRole('button',{name:'Browse models'}).waitFor();
    const modes = page.getByRole('radiogroup', {name:'Credential source'});
    await modes.getByRole('radio', {name:'Inline API key', checked:true}).press('ArrowRight');
    await modes.getByRole('radio', {name:'Environment variable',checked:true}).waitFor();
    assert.equal(await modes.locator('input:focus').inputValue(), 'credential_ref');
    await modes.locator('input:focus').press('ArrowLeft');
    await modes.getByRole('radio', {name:'Inline API key',checked:true}).waitFor();
    await screenshot(page, folder, 'configuration-credential-menu.png');
    const secret = primary(page, 'api_key');
    assert.equal(await secret.getAttribute('type'), 'password');
    assert.equal(await secret.inputValue(), '');
    await primary(page, 'model').fill('browser-model');
    await secret.fill('fixture-replacement-key');
    await page.getByText('Save connection changes to browse models.').waitFor();
    assert.equal(await page.locator('[data-category=profiles]').count(), 0, 'profiles remain in the configuration file');
    await selectCategory(page, 'rsi');
    await page.getByText('Source:', {exact:false}).waitFor();
    const rsi = page.locator('#config-fields .config-row').filter({has:page.getByText('Active improvement',{exact:true})});
    assert.equal(await rsi.locator('strong').innerText(), 'Disabled');
    assert.ok(await page.locator('#config-actions').isHidden());
    await page.getByRole('link', {name:'Billing'}).click();
    await page.goBack();
    await selectCategory(page, 'providers');
    assert.equal(await primary(page, 'model').inputValue(), 'browser-model');
    assert.ok(await secret.inputValue() === 'fixture-replacement-key');
    await page.goBack();
    await message.waitFor();
    assert.equal(await message.inputValue(), chatDraft);
    await page.goForward();
    await primary(page, 'model').waitFor();
    assert.equal(reads.filter(path=>path==='/api/settings?scope=resources').length,1,'returning to an unsaved shared draft does not fetch over it');
    assert.ok(reads.some(path=>path==='/api/settings?scope=session'));

    // A second tab changes the active CLI session while the first has an unsubmitted credential.
    const start = await rival.request.post('/api/session', {data:{id:null}});
    assert.ok(start.ok());
    const second = (await state(page)).session;
    assert.ok(second && second !== doc.session);
    await page.locator('.config-filebar').filter({hasText:second}).waitFor();
    await primary(page, 'model').waitFor();
    assert.equal(await primary(page, 'model').inputValue(), original.model);
    assert.equal(await secret.inputValue(), '');
    const scoped = await page.request.get('/api/settings', {params:{session:second}});
    const secondDoc: SessionSettingsDoc = await scoped.json();
    assert.equal(secondDoc.session, second);
    assert.notEqual(secondDoc.path, doc.path);
    await selectCategory(page, 'runtime');
    await pick(setting(page, 'runtime', 'auto_compact'), 'false');
    const secondSaved: SessionSettingsDoc = await (await save(page)).json();
    assert.equal(secondSaved.update.status,'applied');
    assert.equal(secondSaved.applied!.runtime.auto_compact,false);
    assert.equal(secondSaved.pendingReopen,false,'Runtime changes apply without reopening the Session');
    assert.equal((await disk()).runtime?.auto_compact, initial.runtime?.auto_compact);
    await selectCategory(page,'context');
    await setting(page,'runtime','context_budget','compaction_reference_items').locator('input').fill('65');
    const contextSaved:SessionSettingsDoc=await(await save(page)).json();
    assert.equal(contextSaved.update.status,'pending_reopen','context budget changes retain their explicit reopen boundary');
    await selectCategory(page, 'providers');
    await primary(page, 'model').fill('second-session-draft');
    assert.ok(await page.locator('#config-apply').isHidden(),'shared resources do not offer Session reopen');
    await selectCategory(page,'runtime');
    const [reopen] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === '/api/session' && r.request().method() === 'POST'),
      page.getByRole('button', {name:'Reopen to apply'}).click(),
    ]);
    assert.ok(reopen.ok());
    assert.deepEqual(reopen.request().postDataJSON(), {id:second, reopen:true, revision:contextSaved.revision});
    await page.locator('#config-apply').waitFor({state:'hidden'});
    await selectCategory(page,'providers');
    await status(page).filter({hasText:'unsaved change'}).waitFor();
    assert.equal(await primary(page, 'model').inputValue(), 'second-session-draft');
    await primary(page, 'model').fill(original.model);
    assert.ok((await rival.request.post('/api/session', {data:{id:doc.session}})).ok());
    await page.locator('.config-filebar').filter({hasText:doc.session}).waitFor();
    assert.equal(await primary(page, 'model').inputValue(), 'browser-model');
    assert.equal(await secret.inputValue(), 'fixture-replacement-key');
    const saved = await save(page);
    assert.equal((await saved.text()).includes('fixture-replacement-key'), false);
    assert.equal(await secret.inputValue(), '');
    assert.deepEqual((await disk()).providers.primary.model, 'browser-model');
    assert.ok((await disk()).providers.primary.api_key === 'fixture-replacement-key');
    assert.equal((await saved.json()).pendingReopen,false);
    assert.deepEqual((await state(page)).composer,current.composer,'saving shared presets leaves the running Session selection unchanged');
    assert.equal((await sessionDisk()).providers.primary.model,original.model,'the Session snapshot is not overwritten by a shared edit');
    const sharedAgain:SessionSettingsDoc=await(await rival.request.get('/api/settings',{params:{session:current.session,scope:'resources'}})).json();
    assert.equal(sharedAgain.path,doc.path);

    // A rejected edit leaves the candidate on screen and the file unchanged.
    await primary(page, 'model').fill('');
    const rejected = await save(page, 400);
    const {error} = await rejected.json();
    await status(page).filter({hasText:error}).waitFor();
    assert.equal(await primary(page, 'model').inputValue(), '');
    assert.equal((await disk()).providers.primary.model, 'browser-model');
    await primary(page, 'model').fill('reviewed-model');

    await rival.setViewportSize({width:390,height:844});
    await rival.goto('/configuration');
    await primary(rival, 'model').waitFor();
    assert.equal(await primary(rival, 'api_key').inputValue(), '');
    assert.ok(await rival.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    for (const control of [primary(rival, 'model'), rival.locator('#config-save'), rival.locator('#config-category')]) {
      const box = await control.boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= 390);
    }
    await screenshot(rival, folder, 'configuration-mobile.png');
    await rival.locator('[data-category=providers]').press('ArrowRight');
    await rival.locator('[data-category=capabilities][aria-current=true]').waitFor();
    const item = await rival.locator('[data-category=capabilities]').boundingBox();
    assert.ok(item && item.x >= 0 && item.x + item.width <= 390 && item.y >= 0 && item.y + item.height <= 844);
    await pick(setting(rival,'capability_mappings','fixture','reasoning_effort'),'low');
    await primary(page, 'model').focus();
    const focused = await primary(page, 'model').elementHandle();
    const [refresh] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === '/api/state'), save(rival),
    ]);
    await refresh.finished();
    assert.equal(await focused!.evaluate(field => field.isConnected && document.activeElement === field), true);
    assert.equal(await primary(page, 'model').inputValue(), 'reviewed-model');
    assert.equal((await disk()).capability_mappings.fixture.reasoning_effort,'low');

    await save(page, 409);
    await status(page).filter({hasText:/changed on disk/i}).waitFor();
    assert.equal(await primary(page, 'model').inputValue(), 'reviewed-model');
    await page.locator('#config-reload').click();
    await page.locator('#config-cancel').click();
    assert.equal(await primary(page, 'model').inputValue(), 'reviewed-model');
    await page.locator('#config-reload').click();
    await page.locator('#config-rebase').click();
    await status(page).filter({hasText:/review your edits/i}).waitFor();
    assert.equal(await primary(page, 'model').inputValue(), 'reviewed-model');
    await save(page);
    assert.equal((await disk()).capability_mappings.fixture.reasoning_effort,'low');
    assert.equal((await disk()).providers.primary.model, 'reviewed-model');

    // Change credential source with one save, then restore the original fixture values.
    await pick(modes,'credential_ref');
    await primary(page, 'credential_ref').fill('CYBER_AGENT_BROWSER_API_KEY');
    await save(page);
    assert.equal((await disk()).providers.primary.api_key, undefined);
    assert.equal((await disk()).providers.primary.credential_ref, 'CYBER_AGENT_BROWSER_API_KEY');
    await pick(modes,'api_key');
    await secret.fill(original.api_key);
    await primary(page, 'model').fill(original.model);
    await save(page);
    await selectCategory(page, 'runtime');
    const compact = setting(page, 'runtime', 'auto_compact');
    await pick(compact,'false');
    await save(page);
    assert.equal((await sessionDisk()).runtime?.auto_compact, false);

    await pick(compact,'');
    await save(page);
    const final = await disk();
    assert.equal((await sessionDisk()).runtime?.auto_compact, undefined);
    assert.deepEqual(final.providers.primary, original);
    assert.deepEqual(final.agent_profiles, initial.agent_profiles);
    const selectionEffort = setting(page, 'runtime', 'task_selection_reasoning_effort');
    const compactEffort = setting(page, 'runtime', 'compaction_reasoning_effort');
    const mappingEffort = setting(page, 'capability_mappings', 'fixture', 'reasoning_effort');
    await pick(selectionEffort, 'low');
    await pick(compactEffort, 'xhigh');
    await save(page);
    await selectCategory(page, 'capabilities');
    await pick(mappingEffort, 'custom');
    await mappingEffort.getByRole('textbox').fill('provider-specific');
    await save(page);
    const efforts = await disk();
    assert.equal((await sessionDisk()).runtime?.task_selection_reasoning_effort, 'low');
    assert.equal((await sessionDisk()).runtime?.compaction_reasoning_effort, 'xhigh');
    assert.equal(efforts.capability_mappings.fixture.reasoning_effort, 'provider-specific');
    assert.equal(await mappingEffort.getByRole('textbox').inputValue(), 'provider-specific');
    assert.ok(await mappingEffort.getByRole('radio', {name:'Custom'}).isChecked());
    await pick(mappingEffort, '');
    await save(page);
    await selectCategory(page, 'runtime');
    await pick(selectionEffort, '');
    await pick(compactEffort, '');
    await save(page);
    const reset = await disk();
    assert.equal((await sessionDisk()).runtime?.task_selection_reasoning_effort, undefined);
    assert.equal((await sessionDisk()).runtime?.compaction_reasoning_effort, undefined);
    assert.equal(reset.capability_mappings.fixture.reasoning_effort, undefined);
    await providerCreationChecks(page);
    await mcpDialogChecks(page, sessionDoc.path,folder);
    const unbound = await workspace.context().newPage();
    try {
      await unbound.route(stateEndpoint, route => route.fulfill({json:{...current, session:null, connected:false, ready:false}}));
      await unbound.route(inventoryEndpoint,route=>route.fulfill({json:{session:'none',version:1,servers:[projectServer]}}));
      const reads: string[] = [];
      unbound.on('request', request => { if (new URL(request.url()).pathname === '/api/settings') reads.push(request.url()); });
      await unbound.goto('/configuration');
      await unbound.getByRole('heading', {name:'No active session'}).waitFor();
      await unbound.locator('.mcp-server').filter({hasText:'notes-local'}).getByText('Applied',{exact:true}).waitFor();
      assert.equal(await unbound.locator('.mcp-badge[data-state=ready]').count(),0);
      await unbound.locator('#connection-label').filter({hasText:'Disconnected'}).waitFor();
      assert.deepEqual(reads, []);
      assert.equal(await unbound.locator('#config-save').count(), 0);
    } finally { await unbound.close(); }
  } finally {
    await rival.close();
    await page.close();
    await resources.restore();
  }
}

async function providerCreationChecks(page:Page) {
  await selectCategory(page,'providers');
  const endpoint=await primary(page,'base_url').inputValue();
  const {session,composer}=await state(page);
  const resources=async():Promise<SessionSettingsDoc>=>{
    const response=await page.request.get('/api/settings',{params:{session:session!,scope:'resources'}});
    assert.ok(response.ok(),await response.text());return response.json();
  };
  const mappings=(doc:SessionSettingsDoc)=>[...new Set(doc.groups.find(group=>group.id==='capabilities')!.fields.map(field=>field.path[1]))].sort();
  const mappingValues=(doc:SessionSettingsDoc,id:string)=>Object.fromEntries(doc.groups.find(group=>group.id==='capabilities')!.fields
    .filter(field=>field.path[1]===id&&field.configured).map(field=>[field.path[2],field.value]));
  const defaults={version:1,context_window:1048576,text_input:true,image_input:false,streaming:true,tool_call:true,
    structured_output:false,incremental_input:false,usage_reporting:true};
  await page.getByRole('button',{name:'Add provider',exact:true}).click();
  await page.getByRole('textbox',{name:'New provider name',exact:true}).fill('browser-created');
  await page.getByRole('button',{name:'Add',exact:true}).click();
  const field=(name:string)=>setting(page,'providers','browser-created',name);
  assert.ok(await field('capability_mapping').getByRole('radio',{name:'New text defaults',exact:true}).isChecked());
  await field('model').getByRole('textbox').fill('fixture-created');
  await field('base_url').getByRole('textbox').fill(endpoint);
  await field('api_key').locator('input').fill('private-browser-sentinel');
  const accepted=await save(page),saved:SessionSettingsDoc=await accepted.json();
  const fields=saved.groups.find(group=>group.id==='providers')!.fields.filter(field=>field.path[1]==='browser-created');
  for(const [name,value] of [['binding','http_sse'],['wire_api','responses'],['generation',1]])
    assert.equal(fields.find(field=>field.path[2]===name)!.value,value);
  const createdMapping=fields.find(field=>field.path[2]==='capability_mapping')!.value;
  assert.equal(createdMapping,'browser-created-default');
  assert.deepEqual(mappingValues(saved,createdMapping as string),defaults,'default provider creation saves its own complete text mapping');
  assert.doesNotMatch(await accepted.text(),/private-browser-sentinel/);
  assert.equal(await field('api_key').locator('input').inputValue(),'','saved keys stay write-only');
  await page.getByRole('button',{name:'Remove provider',exact:true}).click();
  await page.getByRole('button',{name:'Remove provider',exact:true}).click();
  await save(page);

  await selectCategory(page,'capabilities');
  await page.getByRole('button',{name:'Add mapping',exact:true}).click();
  await page.getByRole('textbox',{name:'New mapping name',exact:true}).fill('browser-explicit-mapping');
  await page.getByRole('button',{name:'Add',exact:true}).click();
  for(const [name,value] of Object.entries(defaults)) {
    const control=setting(page,'capability_mappings','browser-explicit-mapping',name);
    if(typeof value==='boolean')assert.ok(await control.getByRole('radio',{name:value?'Enabled':'Disabled',exact:true}).isChecked());
    else assert.equal(await control.locator('input').inputValue(),String(value));
  }
  const added:SessionSettingsDoc=await(await save(page)).json();
  assert.deepEqual(mappingValues(added,'browser-explicit-mapping'),defaults,'Add mapping uses the same declared defaults');
  await selectCategory(page,'providers');
  await page.getByRole('button',{name:'Add provider',exact:true}).click();
  await page.getByRole('textbox',{name:'New provider name',exact:true}).fill('browser-explicit');
  await page.getByRole('button',{name:'Add',exact:true}).click();
  const explicit=(name:string)=>setting(page,'providers','browser-explicit',name);
  await explicit('model').getByRole('textbox').fill('fixture-explicit');
  await explicit('base_url').getByRole('textbox').fill(endpoint);
  await explicit('api_key').locator('input').fill('private-explicit-sentinel');
  await explicit('capability_mapping').getByRole('radio',{name:'browser-explicit-mapping',exact:true}).check();
  const selected=await save(page),selectedDoc:SessionSettingsDoc=await selected.json();
  assert.equal(selectedDoc.groups.find(group=>group.id==='providers')!.fields.find(field=>field.path.join('.')==='providers.browser-explicit.capability_mapping')!.value,'browser-explicit-mapping');
  assert.deepEqual(mappings(selectedDoc),mappings(added),'an explicit mapping selection does not create a second default mapping');
  assert.deepEqual(mappingValues(selectedDoc,'browser-explicit-mapping'),defaults);
  assert.doesNotMatch(await selected.text(),/private-explicit-sentinel/);
  await page.getByRole('button',{name:'Remove provider',exact:true}).click();
  await page.getByRole('button',{name:'Remove provider',exact:true}).click();
  await save(page);

  const beforeCancel=await resources();
  await page.getByRole('button',{name:'Add provider',exact:true}).click();
  await page.getByRole('combobox',{name:'Connection preset'}).selectOption({label:'OpenRouter'});
  const newName=page.getByRole('textbox',{name:'New provider name',exact:true});
  assert.equal(await newName.inputValue(),'openrouter');
  await newName.fill('browser-canceled');
  await page.getByRole('button',{name:'Add',exact:true}).click();
  const draftField=(id:string)=>setting(page,'providers','browser-canceled',id);
  assert.ok(await draftField('wire_api').getByRole('radio',{name:'Chat Completions'}).isChecked());
  assert.equal(await draftField('base_url').locator('input').inputValue(),'https://openrouter.ai/api/v1');
  assert.equal(await draftField('api_key').locator('input').inputValue(),'');
  await draftField('base_url').locator('input').fill(endpoint+'/responses');
  await page.getByRole('button',{name:'Use base URL'}).click();
  assert.equal(await draftField('base_url').locator('input').inputValue(),endpoint);
  assert.ok(await draftField('wire_api').getByRole('radio',{name:'Responses'}).isChecked());
  await draftField('api_key').locator('input').fill('private-canceled-sentinel');
  await page.getByRole('button',{name:'Remove provider',exact:true}).click();
  await page.getByRole('button',{name:'Remove provider',exact:true}).click();
  assert.ok(await page.getByRole('button',{name:'Save changes',exact:true}).isDisabled());
  const afterCancel=await resources();
  assert.equal(afterCancel.revision,beforeCancel.revision,'canceling an unsaved provider does not write configuration');
  assert.deepEqual(mappings(afterCancel),mappings(beforeCancel),'canceling an unsaved provider does not create an orphan mapping');
  assert.ok(!afterCancel.groups.find(group=>group.id==='providers')!.fields.some(field=>field.path[1]==='browser-canceled'));
  assert.doesNotMatch(JSON.stringify(afterCancel),/private-canceled-sentinel/);
  assert.deepEqual((await state(page)).composer,composer,'editing shared defaults leaves the current Session selection unchanged');
}

async function mcpDialogChecks(page: Page, path: string,folder?:string) {
  const server = 'field-notes', arg = 'example-argument', secret = 'example-secret';
  const disk = async () => (parse(await readFile(path, 'utf8')).mcp_servers as Record<string,Record<string,unknown>> | undefined)?.[server];
  const service:McpServer={...projectServer,active:{name:'notes-local',version:1,enabled:true,
    transport:'stdio',protocol:'2025-11-25',connection:'ready',tools:2}};
  const local:McpServer={...projectServer,name:'chat-only',scope:'session',
    active:{...service.active!,name:'chat-only',tools:7}};
  const servers=[service,local];
  await page.route(inventoryEndpoint,route=>route.fulfill({json:{session:'running',version:2,servers}}));
  await selectCategory(page, 'mcp');
  const connections=page.locator('.mcp-group[data-scope=session]');
  const shared=page.locator('.mcp-group[data-scope=project]');
  const card=shared.locator('.mcp-server').filter({hasText:'notes-local'});
  await card.getByText('Ready',{exact:true}).waitFor();
  assert.equal(await card.getByText('2 tools',{exact:true}).count(),1);
  await connections.getByRole('heading',{name:'Session connections'}).waitFor();
  const sessionCard=connections.locator('.mcp-server').filter({hasText:'chat-only'});
  await sessionCard.getByText('This session',{exact:true}).waitFor();
  assert.equal(await sessionCard.getByText('7 tools',{exact:true}).count(),1);
  assert.equal(await sessionCard.getByText('Ready',{exact:true}).count(),1);
  assert.equal(await shared.getByText('chat-only').count(),0);
  assert.equal(await connections.getByText('notes-local').count(),0);
  await screenshot(page,folder,'mcp-status.png');
  servers[0]={...projectServer,name:local.name};
  const refresh=page.getByRole('button',{name:'Refresh MCP status'});
  await refresh.click();
  await shared.getByText('Overridden',{exact:true}).waitFor();
  assert.equal(await sessionCard.getByText('Ready',{exact:true}).count(),1);
  servers.shift();
  await refresh.click();
  await shared.waitFor({state:'hidden'});
  assert.equal(await connections.locator('.mcp-count').innerText(),'1');
  servers.unshift(service);
  await refresh.click();
  await card.getByText('Ready',{exact:true}).waitFor();
  const add = page.getByRole('button', {name:'Add server',exact:true});
  await add.click();
  const dialog = page.getByRole('dialog');
  const transport = dialog.getByRole('radiogroup', {name:'Transport'}), version = dialog.getByRole('radiogroup', {name:'Protocol version'});
  const input = (label: string) => dialog.getByRole('textbox', {name:label,exact:true});
  await input('Stdio command').fill('/usr/bin/true');
  for(const name of [service.name,local.name]) {
    await input('Server name').fill(name);
    await dialog.getByRole('button',{name:'Add server',exact:true}).click();
    assert.equal(await input('Server name').evaluate(el=>(el as HTMLInputElement).validationMessage),'This server name is already in use.');
  }
  await input('Server name').fill(server);
  await pick(transport,'http');
  await pick(version,'2026-07-28');
  const methods: string[] = [];
  const peer = createServer(async (req,res) => {
    const {method,id} = await json(req) as {method:string;id:string};
    methods.push(method);
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id,result:{tools:[]}}));
  });
  peer.listen(0,'127.0.0.1');
  await once(peer,'listening');
  try {
    await input('HTTP endpoint').fill('http://127.0.0.1:' + (peer.address() as AddressInfo).port + '/mcp');
    const [connection] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === '/api/mcp/test'),
      dialog.getByRole('button',{name:'Test connection'}).click(),
    ]);
    assert.ok(connection.ok(), await connection.text());
    await dialog.getByRole('status').filter({hasText:'Tool list received'}).waitFor();
    const posted = connection.request().postDataJSON();
    const blocked = await page.request.post('/api/mcp/test',{data:posted,headers:{origin:'https://unrelated.test'}});
    assert.equal(blocked.status(),403);
    const stale = await page.request.post('/api/mcp/test',{data:{...posted,session:'other-session'}});
    assert.equal(stale.status(),409);
    assert.deepEqual(methods, ['tools/list']);
    assert.equal(await disk(), undefined);
  } finally {
    const stopped = once(peer,'close');
    peer.close(); peer.closeAllConnections();
    await stopped;
  }
  await pick(transport,'stdio');
  await input('Stdio command').fill('/usr/bin/true');
  await dialog.getByRole('button', {name:'Add item',exact:true}).click();
  await dialog.getByLabel('Command arguments item 1', {exact:true}).fill(arg);
  await input('New environment variable name').fill('EXAMPLE');
  await dialog.getByRole('button', {name:'Add variable',exact:true}).click();
  await dialog.getByLabel('EXAMPLE', {exact:true}).fill(secret);
  await input('Working directory').fill('/tmp');
  await dialog.getByRole('button', {name:'Add server',exact:true}).click();
  assert.equal(await disk(), undefined);
  const manual=connections.locator('.mcp-server').filter({hasText:server});
  await manual.getByText('Unsaved',{exact:true}).waitFor();
  service.pending={version:2,enabled:false,endpoint:service.applied!.endpoint};
  await refresh.click();
  await card.getByText(/Pending v2.*Disabled/).waitFor();
  assert.equal(await sessionCard.locator('.mcp-note').count(),0);
  assert.equal(await manual.getByText('Unsaved',{exact:true}).count(),1);
  assert.equal(await card.getByText('Ready',{exact:true}).count(),1);
  assert.ok(await page.getByRole('button',{name:'Save changes'}).isEnabled(),'refresh keeps the unsaved Session connection');
  await save(page);
  assert.deepEqual((await disk())?.args, [arg]);
  await manual.getByText('Not loaded',{exact:true}).waitFor();
  assert.equal((await disk())?.protocol_version, '2025-11-25');
  const edit = page.getByRole('button', {name:'Edit server',exact:true});
  await edit.click();
  assert.equal(await input('Server name').getAttribute('readonly'), '');
  assert.ok(await dialog.getByLabel('EXAMPLE', {exact:true}).inputValue() === '');
  assert.equal(await dialog.getByLabel('Command arguments item 1', {exact:true}).count(), 0);
  await input('Request timeout (ms)').fill('2000');
  await input('Startup timeout (ms)').fill('4000');
  await dialog.getByRole('button', {name:'Keep changes'}).click();
  await save(page);
  assert.deepEqual((await disk())?.args, [arg]);
  assert.equal(((await disk())?.env as Record<string,string>).EXAMPLE, secret);
  await page.setViewportSize({width:390,height:844});
  await card.getByText(/Pending v2/).waitFor();
  assert.ok(await card.evaluate(el=>el.scrollWidth<=el.clientWidth));
  assert.ok(await connections.evaluate(el=>el.scrollWidth<=el.clientWidth));
  await screenshot(page,folder,'mcp-status-mobile.png');
  await page.unroute(inventoryEndpoint);
  await edit.click();
  for (const control of [dialog, dialog.getByRole('button', {name:'Keep changes'})]) {
    const bounds = await control.boundingBox();
    assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 390 && bounds.y >= 0 && bounds.y + bounds.height <= 844);
  }
  await pick(transport,'http');
  assert.equal(await input('Stdio command').count(), 0);
  assert.equal(await version.getByRole('radio').count(), 2);
  await input('HTTP endpoint').fill('https://example.invalid/mcp');
  await dialog.press('Escape');
  assert.equal((await disk())?.command, '/usr/bin/true');
  assert.ok(await page.getByRole('button', {name:'Save changes'}).isDisabled());
  await edit.click();
  await pick(transport,'http');
  await pick(version,'2026-07-28');
  await input('HTTP endpoint').fill('https://example.invalid/mcp');
  await input('Bearer credential reference').fill('CYBER_AGENT_MCP_EXAMPLE_API_KEY');
  await dialog.getByRole('button', {name:'Keep changes'}).click();
  await save(page);
  assert.deepEqual({...await disk()}, {url:'https://example.invalid/mcp', protocol_version:'2026-07-28',
    credential_ref:'CYBER_AGENT_MCP_EXAMPLE_API_KEY', timeout_ms:2000, startup_timeout_ms:4000});
  const remove = page.getByRole('button', {name:'Remove server',exact:true});
  await remove.click();
  await remove.click();
  await save(page);
  assert.equal(await disk(), undefined);
}
