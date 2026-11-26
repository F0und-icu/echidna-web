import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {once} from 'node:events';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {json} from 'node:stream/consumers';
import type {Locator, Page} from 'playwright-core';
import {parse} from 'smol-toml';
import type {SessionSettingsDoc} from '../../shared/settings.js';
import {screenshot, state} from './support.ts';

const setting = (page: Page, ...path: string[]) => page.locator(`[data-setting='${JSON.stringify(path)}']`);
const primary = (page: Page, field: string) => setting(page, 'providers', 'primary', field).locator('input');
const status = (page: Page) => page.locator('#config-status');
const selectCategory = (page: Page, id: string) => page.locator('[data-category=' + id + ']').click();
const pick = (group: Locator, value: string) => group.locator('input[type=radio][value="' + value + '"]').check();

async function save(page: Page, code = 200) {
  const [response] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === '/api/settings' && r.request().method() === 'PUT'),
    page.getByRole('button', {name:'Save changes'}).click(),
  ]);
  assert.equal(response.status(), code);
  if (code === 200) await status(page).filter({hasText:/saved/i}).waitFor();
  return response;
}

export async function configurationChecks(workspace: Page, folder?: string) {
  const page = await workspace.context().newPage(), rival = await workspace.context().newPage();
  try {
    const reads: string[] = [];
    page.on('request', r => {
      const path = new URL(r.url()).pathname;
      if (r.method() === 'GET' && ['/api/settings','/api/config','/api/config/info'].includes(path)) reads.push(path);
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
    await page.locator('.config-filebar').filter({hasText:doc.session}).waitFor();
    assert.equal((await page.locator('.config-filebar').innerText()).includes(doc.path), false);
    const disk = async () => parse(await readFile(doc.path, 'utf8')) as unknown as {
      providers:{primary:{api_key?:string; credential_ref?:string; model:string}};
      agent_profiles:Record<string,{vision_mode:string}>; capability_mappings:Record<string,{reasoning_effort?:string}>;
      runtime?:{auto_compact?:boolean;task_selection_reasoning_effort?:string;compaction_reasoning_effort?:string};
    };
    const initial = await disk(), original = initial.providers.primary;
    assert.equal(original.api_key, 'local-offline-demo', 'browser checks use the offline fixture');
    assert.equal(JSON.stringify(doc).includes(original.api_key), false);
    assert.equal(new URL(page.url()).pathname, '/configuration');
    assert.deepEqual(reads, ['/api/settings']);
    await primary(page, 'model').waitFor();
    await screenshot(page, folder, 'configuration-desktop.png');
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
    assert.deepEqual(reads, ['/api/settings']);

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
    await pick(setting(page, 'runtime', 'auto_compact'), 'true');
    const secondSaved: SessionSettingsDoc = await (await save(page)).json();
    assert.equal((await disk()).runtime?.auto_compact, initial.runtime?.auto_compact);
    await selectCategory(page, 'providers');
    await primary(page, 'model').fill('second-session-draft');
    const [reopen] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === '/api/session' && r.request().method() === 'POST'),
      page.getByRole('button', {name:'Reopen to apply'}).click(),
    ]);
    assert.ok(reopen.ok());
    assert.deepEqual(reopen.request().postDataJSON(), {id:second, reopen:true, revision:secondSaved.revision});
    await page.locator('#config-apply').waitFor({state:'hidden'});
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
    await selectCategory(rival, 'runtime');
    await pick(setting(rival, 'runtime', 'auto_compact'),'true');
    await primary(page, 'model').focus();
    const focused = await primary(page, 'model').elementHandle();
    const [refresh] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === '/api/state'), save(rival),
    ]);
    await refresh.finished();
    assert.equal(await focused!.evaluate(field => field.isConnected && document.activeElement === field), true);
    assert.equal(await primary(page, 'model').inputValue(), 'reviewed-model');
    assert.equal((await disk()).runtime?.auto_compact, true);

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
    assert.equal((await disk()).runtime?.auto_compact, true);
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
    await selectCategory(page, 'runtime');
    const compact = setting(page, 'runtime', 'auto_compact');
    await pick(compact,'true');
    await save(page);
    assert.equal((await disk()).runtime?.auto_compact, true);

    await pick(compact,'');
    await save(page);
    const final = await disk();
    assert.equal(final.runtime?.auto_compact, undefined);
    assert.deepEqual(final.providers.primary, original);
    assert.deepEqual(final.agent_profiles, initial.agent_profiles);
    const selectionEffort = setting(page, 'runtime', 'task_selection_reasoning_effort');
    const compactEffort = setting(page, 'runtime', 'compaction_reasoning_effort');
    const mappingEffort = setting(page, 'capability_mappings', 'fixture', 'reasoning_effort');
    await pick(selectionEffort, 'low');
    await pick(compactEffort, 'xhigh');
    await selectCategory(page, 'capabilities');
    await pick(mappingEffort, 'custom');
    await mappingEffort.getByRole('textbox').fill('provider-specific');
    await save(page);
    const efforts = await disk();
    assert.equal(efforts.runtime?.task_selection_reasoning_effort, 'low');
    assert.equal(efforts.runtime?.compaction_reasoning_effort, 'xhigh');
    assert.equal(efforts.capability_mappings.fixture.reasoning_effort, 'provider-specific');
    assert.equal(await mappingEffort.getByRole('textbox').inputValue(), 'provider-specific');
    assert.ok(await mappingEffort.getByRole('radio', {name:'Custom'}).isChecked());
    await pick(mappingEffort, '');
    await selectCategory(page, 'runtime');
    await pick(selectionEffort, '');
    await pick(compactEffort, '');
    await save(page);
    const reset = await disk();
    assert.equal(reset.runtime?.task_selection_reasoning_effort, undefined);
    assert.equal(reset.runtime?.compaction_reasoning_effort, undefined);
    assert.equal(reset.capability_mappings.fixture.reasoning_effort, undefined);
    await mcpDialogChecks(page, doc.path);
    const unbound = await workspace.context().newPage();
    try {
      await unbound.route('**/api/state', route => route.fulfill({json:{...current, session:null, connected:false, ready:false}}));
      const reads: string[] = [];
      unbound.on('request', request => { if (new URL(request.url()).pathname === '/api/settings') reads.push(request.url()); });
      await unbound.goto('/configuration');
      await unbound.getByRole('heading', {name:'No active session'}).waitFor();
      await unbound.locator('#connection-label').filter({hasText:'Disconnected'}).waitFor();
      assert.deepEqual(reads, []);
      assert.equal(await unbound.locator('#config-save').count(), 0);
    } finally { await unbound.close(); }
  } finally {
    await rival.close();
    await page.close();
  }
}

async function mcpDialogChecks(page: Page, path: string) {
  const server = 'field-notes', arg = 'example-argument', secret = 'example-secret';
  const disk = async () => (parse(await readFile(path, 'utf8')).mcp_servers as Record<string,Record<string,unknown>> | undefined)?.[server];
  await selectCategory(page, 'mcp');
  const add = page.getByRole('button', {name:'Add server',exact:true});
  await add.click();
  const dialog = page.getByRole('dialog');
  const transport = dialog.getByRole('radiogroup', {name:'Transport'}), version = dialog.getByRole('radiogroup', {name:'Protocol version'});
  const input = (label: string) => dialog.getByRole('textbox', {name:label,exact:true});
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
  await save(page);
  assert.deepEqual((await disk())?.args, [arg]);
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
