import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {parse} from 'smol-toml';
import {patch} from '@decimalturn/toml-patch';
import {startDemo} from '../dist/server/demo/project.js';
import {BadRequest, Conflict} from '../dist/server/errors.js';
import {readSettings, saveSettings} from '../dist/server/settings/index.js';
import {composerSettings} from '../dist/server/settings/composer.js';
import {ConfigurationFile} from '../dist/server/storage/configuration.js';

const providerDefaults={model:'fixture',base_url:'https://example.invalid',binding:'http_sse',wire_api:'responses',generation:1,capability_mapping:'fixture'};
const mappingDefaults={version:1,context_window:100000,text_input:true,image_input:false,streaming:true,tool_call:true,
  structured_output:true,incremental_input:false,usage_reporting:true};
function fixture(t, text) {
  const dir = mkdtempSync(join(tmpdir(), 'echidna-settings-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const path = join(dir, 'provider.toml');
  const config=parse(text.replace(/^\ufeff/,''),{integersAsBigInt:'asNeeded'});
  config.capability_mappings??={fixture:{}};
  for(const [name,value] of Object.entries(config.capability_mappings))config.capability_mappings[name]={...mappingDefaults,...value};
  config.providers??={fixture:{}};
  for(const [name,value] of Object.entries(config.providers))config.providers[name]={...providerDefaults,capability_mapping:Object.keys(config.capability_mappings)[0],...value};
  config.agent_profiles??={fixture:{}};
  for(const [name,value] of Object.entries(config.agent_profiles))config.agent_profiles[name]={primary:Object.keys(config.providers)[0],vision_mode:'disabled',generation:1,...value};
  config.active_agent_profile??=Object.keys(config.agent_profiles)[0];
  for(const server of Object.values(config.mcp_servers??{}))server.protocol_version??='2026-07-28';
  writeFileSync(path, patch(text,config));
  return {path, file:new ConfigurationFile(path, '/usr/bin/true', dir)};
}
function field(doc, path) {
  const result = doc.groups.flatMap(group => group.fields).find(item =>
    JSON.stringify(item.path) === JSON.stringify(path));
  assert.ok(result, 'expected setting ' + JSON.stringify(path));
  return result;
}

test('composer choices respect primary capabilities and native integer limits before saving', async t => {
  const document = ['active_agent_profile="active"','[agent_profiles.active]','primary="p"','vision_mode="primary_direct"','generation=1',
    '[providers.p]','model="one"','capability_mapping="m"','generation=1',
    '[providers.text_only]','model="two"','capability_mapping="t"','generation=1',
    '[capability_mappings.t]','version=1','text_input=true','streaming=true','tool_call=true','image_input=false',
    '[capability_mappings.m]','version=1','text_input=true','streaming=true','tool_call=true','image_input=true'].join('\n');
  for (const text of [document.replace('capability_mapping="m"\ngeneration=1','capability_mapping="m"\ngeneration=9223372036854775807'),
    document.replace('[capability_mappings.m]\nversion=1','[capability_mappings.m]\nversion=65535')]) {
    const {file,path} = fixture(t,text), {revision,text:before} = file.read();
    const choices = await composerSettings(file,'session',revision);
    assert.deepEqual(choices.providers,[{id:'p',model:'one',effort:null}]);
    await assert.rejects(composerSettings(file,'session',revision,{revision,resourcesRevision:revision,provider:'p',model:'three',effort:null}), /cannot be advanced/);
    assert.equal(readFileSync(path,'utf8'),before);
  }
});

test('auto selects the configured secondary and image providers need not declare JSON mode', async t => {
  const doc = ['active_agent_profile="one"', '[agent_profiles.one]', 'primary="p"', 'vision="v"', 'vision_mode="auto"', 'generation=1',
    '[providers.p]', 'model="text"', 'generation=1', 'capability_mapping="text"',
    '[providers.v]', 'model="image"', 'generation=1', 'capability_mapping="image"',
    '[providers.partial]', 'model="partial"', 'generation=1', 'capability_mapping="partial"',
    '[capability_mappings.text]', 'version=1','text_input=true','streaming=true','tool_call=true','image_input=false',
    '[capability_mappings.image]', 'version=1','text_input=true','streaming=true','tool_call=false','image_input=true','structured_output=true',
    '[capability_mappings.partial]', 'version=1','text_input=true','streaming=true','image_input=true','structured_output=false'].join('\n');
  const {file} = fixture(t,doc), {revision} = file.read();
  const initial = await composerSettings(file,'session',revision);
  assert.deepEqual(initial.vision,{mode:'auto',route:'secondary_tool',model:'image',primaryImage:false,
    provider:'v',current:{model:'image',effort:null},providers:[{id:'v',model:'image',effort:null},{id:'partial',model:'partial',effort:null}]});
  const edit = {role:'vision',revision,resourcesRevision:revision,mode:'auto',provider:null};
  await assert.rejects(composerSettings(file,'session',revision,{...edit,mode:'primary_direct'}),/does not declare image input/);
  const clear = await composerSettings(file,'session',revision,edit);
  assert.deepEqual(clear.vision,{...initial.vision,route:'unavailable',provider:null,model:null,current:null});
  const stored = parse(file.read().text).agent_profiles.one;
  assert.equal(stored.generation,2);
  assert.equal(stored.vision,undefined);
  const selected=await composerSettings(file,'session',clear.revision,{...edit,revision:clear.revision,resourcesRevision:clear.resourcesRevision,mode:'secondary_tool',provider:'partial'});
  assert.equal(selected.vision.route,'secondary_tool');
  assert.equal(selected.vision.provider,'partial');
  const configured=parse(file.read().text);
  assert.equal(configured.capability_mappings[configured.providers.partial.capability_mapping].structured_output,false,
    'selecting a vision provider never invents JSON-mode support');
});
const change = (path, value) => ({path, value});

test('projects absent overrides, nested subscriptions and every context budget; never serializes inline keys, args or env values', async t => {
  const text = [
    '# fixture', 'schema_version = 1', 'active_agent_profile = "one"',
    '[providers."a.b"]', "model  =  'before' # keep this", 'api_key = "old-key-sentinel"',
    '[providers.subscription]', 'chatgpt_subscription = { account = "personal", auth_store = "/private/store" }',
    '[mcp_servers.local]', 'args = ["--token", "argv-sentinel"]',
    'env = { "odd.name" = "env-sentinel", KEEP = "retained-sentinel" }',
    '[agent_profiles.one]', 'generation = 9007199254740993', 'primary = "a.b"',
    '[future]', 'data = """', '[providers.fake]', 'multiline value', '"""', '',
  ].join('\r\n');
  const {file, path} = fixture(t, '\ufeff' + text);
  const before=readFileSync(path,'utf8');
  const initial = readSettings(file);
  const model = ['providers', 'a.b', 'model'], key = ['providers', 'a.b', 'api_key'];
  const args = ['mcp_servers', 'local', 'args'], env = ['mcp_servers', 'local', 'env'];
  assert.equal(initial.groups.find(g => g.id === 'context').fields.length, 18);
  assert.equal(field(initial, ['runtime', 'context_budget', 'pressure_bps']).defaultValue, 8000);
  assert.equal(field(initial, ['runtime', 'task_selection_reasoning_effort']).configured, false);
  assert.equal(field(initial, ['providers', 'subscription', 'chatgpt_subscription', 'auth_store']).value, '/private/store');
  assert.equal(field(initial, ['agent_profiles', 'one', 'generation']).value, '9007199254740993');
  assert.deepEqual(field(initial, env).keys, ['KEEP', 'odd.name']);
  for (const p of [key, args, env]) {
    assert.equal(field(initial, p).configured, true);
    assert.ok(!Object.hasOwn(field(initial, p), 'value'));
  }
  assert.doesNotMatch(JSON.stringify(initial), /sentinel|multiline value/);
  const updated = await saveSettings(file, initial.revision, [change(model, 'after')]);
  assert.doesNotMatch(JSON.stringify(updated), /sentinel|multiline value/);
  assert.equal(field(updated, model).value, 'after');
  assert.equal(readFileSync(path, 'utf8').replace(/"after"|'after'/, "'before'"), before);
  const rotated = await saveSettings(file, updated.revision, [
    change(key, 'rotated-sentinel'), change(env, {'odd.name':null, EXTRA:'new-sentinel'}), change(args, ['arg-sentinel']),
    change(['runtime', 'auto_compact'], false), change(['runtime', 'context_budget', 'max_content_bytes'], 8192),
  ]);
  assert.doesNotMatch(JSON.stringify(rotated), /sentinel/);
  assert.deepEqual(field(rotated, env).keys, ['EXTRA', 'KEEP']);
  assert.equal(field(rotated, ['runtime', 'auto_compact']).value, false);
  const disk = parse(file.read().text.slice(1), {integersAsBigInt:'asNeeded'});
  assert.equal(disk.providers['a.b'].api_key, 'rotated-sentinel');
  assert.deepEqual({...disk.mcp_servers.local.env}, {KEEP:'retained-sentinel', EXTRA:'new-sentinel'});
  assert.deepEqual(disk.mcp_servers.local.args, ['arg-sentinel']);
  assert.equal(disk.agent_profiles.one.generation, 9007199254740993n);
});

test('edits and removes credentials atomically for dotted and inline TOML layouts', async t => {
  const {file} = fixture(t, [
    'providers."model.with.dots".codex_subscription = { account = "a", auth_store = "/p" }',
    'providers."model.with.dots".model = "keep"', '',
  ].join('\n'));
  const provider = ['providers', 'model.with.dots'];
  const saved = await saveSettings(file, readSettings(file).revision, [
    change([...provider, 'codex_subscription', 'account'], null),
    change([...provider, 'codex_subscription', 'auth_store'], null),
    change([...provider, 'api_key'], 'secret-sentinel'),
    change(['prompts', 'project_file'], './项目.md'),
  ]);
  assert.doesNotMatch(JSON.stringify(saved), /secret-sentinel/);
  const disk = parse(file.read().text);
  assert.equal(disk.providers['model.with.dots'].model,'keep');
  assert.equal(disk.providers['model.with.dots'].api_key,'secret-sentinel');
  assert.equal(disk.providers['model.with.dots'].codex_subscription,undefined);
  assert.equal(disk.prompts.project_file, './项目.md');
});

test('adds and removes named entities together with referenced fields in one save', async t => {
  const {file} = fixture(t, 'active_agent_profile = "before"\n[agent_profiles.before]\ngeneration = 1\n');
  const doc = readSettings(file);
  const group = doc.groups.find(g => g.id === 'mcp');
  assert.equal(group.fields.length, 0);
  assert.ok(group.template.find(item => item.path[0] === 'env'));
  const resp = await saveSettings(file, doc.revision, [
    change(['active_agent_profile'], 'new'), change(['agent_profiles', 'new', 'primary'], 'api'),
    change(['agent_profiles', 'before'], null), change(['agent_profiles', 'new'], {}),
    change(['agent_profiles','new','vision_mode'],'disabled'),change(['agent_profiles','new','generation'],1),
    change(['providers', 'api', 'capability_mapping'], 'text'), change(['providers', 'api'], {}),
    change(['capability_mappings', 'text'], {}), change(['capability_mappings', 'text', 'context_window'], 2048),
    ...Object.entries(providerDefaults).filter(([key])=>key!=='capability_mapping').map(([key,value])=>change(['providers','api',key],value)),
    ...Object.entries(mappingDefaults).filter(([key])=>key!=='context_window').map(([key,value])=>change(['capability_mappings','text',key],value)),
    change(['mcp_servers', 'local'], {}), change(['mcp_servers', 'local', 'env'], JSON.parse('{"__proto__":"literal-sentinel"}')),
    change(['mcp_servers','local','protocol_version'],'2026-07-28'),
  ]);
  assert.equal(field(resp, ['active_agent_profile']).value, 'new');
  assert.deepEqual(field(resp, ['mcp_servers', 'local', 'env']).keys, ['__proto__']);
  assert.doesNotMatch(JSON.stringify(resp), /literal-sentinel/);
  const disk = parse(file.read().text);
  assert.equal(disk.agent_profiles.new.primary, 'api');
  assert.ok(!Object.hasOwn(disk.agent_profiles, 'before'));
  assert.equal(disk.mcp_servers.local.env.__proto__, 'literal-sentinel');
});

test('new providers save with independent text defaults without rewriting existing selections', async t => {
  const {file}=fixture(t,'[providers.existing]\nmodel="existing-model"\n');
  const before=parse(file.read().text),changes=[];
  for(const id of ['deepseek','another'])changes.push(
    change(['providers',id],{}),change(['providers',id,'model'],'new-model'),
    change(['providers',id,'base_url'],'https://example.invalid'),change(['providers',id,'api_key'],'default-test-secret'));
  const saved=await saveSettings(file,file.read().revision,changes,undefined,'resources'),disk=parse(file.read().text);
  assert.deepEqual(disk.providers.existing,before.providers.existing);
  assert.deepEqual(disk.agent_profiles,before.agent_profiles);
  assert.equal(disk.active_agent_profile,before.active_agent_profile);
  for(const id of ['deepseek','another']) {
    assert.equal(disk.providers[id].binding,'http_sse');assert.equal(disk.providers[id].wire_api,'responses');
    assert.equal(disk.providers[id].generation,1);
    assert.equal(disk.providers[id].capability_mapping,id+'-default');
    assert.deepEqual({...disk.capability_mappings[id+'-default']},{version:1,context_window:1048576,
      text_input:true,image_input:false,streaming:true,tool_call:true,structured_output:false,incremental_input:false,usage_reporting:true});
  }
  assert.deepEqual(disk.capability_mappings.fixture,before.capability_mappings.fixture);
  assert.doesNotMatch(JSON.stringify(saved),/default-test-secret/);
});

test('mapping defaults preserve explicit values and never overwrite a colliding or selected mapping', async t => {
  const {file}=fixture(t,'[providers.existing]\nmodel="existing-model"\n[capability_mappings.api-default]\ncontext_window=272000\n');
  const before=parse(file.read().text);
  await saveSettings(file,file.read().revision,[
    change(['providers','api'],{}),change(['providers','api','model'],'new-model'),change(['providers','api','base_url'],'https://example.invalid'),
    change(['providers','explicit'],{}),change(['providers','explicit','model'],'explicit-model'),change(['providers','explicit','base_url'],'https://example.invalid'),
    change(['providers','explicit','capability_mapping'],'custom'),change(['capability_mappings','custom'],{}),
    change(['capability_mappings','custom','context_window'],524288),change(['capability_mappings','custom','image_input'],true),
  ],undefined,'resources');
  const disk=parse(file.read().text);
  assert.deepEqual(disk.capability_mappings['api-default'],before.capability_mappings['api-default']);
  assert.equal(disk.providers.api.capability_mapping,'api-default-2');
  assert.equal(disk.providers.explicit.capability_mapping,'custom');
  assert.equal(disk.capability_mappings['explicit-default'],undefined);
  assert.equal(disk.capability_mappings.custom.context_window,524288);
  assert.equal(disk.capability_mappings.custom.image_input,true);
  assert.equal(disk.capability_mappings.custom.version,1);assert.equal(disk.capability_mappings.custom.tool_call,true);
  const current=file.read();
  await assert.rejects(saveSettings(file,current.revision,[change(['providers','explicit','capability_mapping'],'missing')]),/Invalid value for Capability mapping/);
  assert.equal(file.read().text,current.text);
});

test('rejects stale, unknown or incorrectly typed edits without writing, leaking values or traversing arbitrary keys', async t => {
  const {file} = fixture(t, '[providers.a]\nmodel = "one"\n');
  const doc = readSettings(file), before = file.read();
  const path = ['providers', 'a', 'model'];
  const invalid = [
    [change(path, {bad:'secret-sentinel'})], [change(path, null)], [change(['other', 'model'], 'secret-sentinel')],
    [change(['providers', '__proto__', 'model'], 'poison')], [change(['providers', 'a'], {})],
    [change(['providers', 'b'], {model:'injected'})], [change(path, 'a'), change(path, 'b')],
    [change(['runtime', 'auto_compact'], 'false')], [change(['runtime', 'model_request_limit_per_turn'], -1)],
    [change(['active_agent_profile'], 'unknown')],
  ];
  for (const bad of invalid) {
    await assert.rejects(saveSettings(file, doc.revision, bad), e =>
      e instanceof BadRequest && !e.message.includes('secret-sentinel'));
  }
  await assert.rejects(saveSettings(file, 'old-revision', [change(path, 'noop')]), Conflict);
  assert.deepEqual(file.read(), before);
});

test('saves a form change through the real offline doctor and preserves the last valid file on native rejection',
  {skip:process.env.ECHIDNA_BIN ? false : 'Set ECHIDNA_BIN to run the native CLI contract.'}, async t => {
    const demo = await startDemo(process.env.ECHIDNA_BIN);
    t.after(() => demo.close());
    const file = new ConfigurationFile(demo.config, process.env.ECHIDNA_BIN, demo.project);
    const doc = readSettings(file);
    const cloned = [];
    for (const [groupId, newId] of [['providers', 'second'], ['profiles', 'secondary'], ['capabilities', 'expanded']]) {
      const group = doc.groups.find(item => item.id === groupId);
      cloned.push(change([group.collection, newId], {}));
      for (const f of group.fields.filter(item => item.path[0] === group.collection && item.configured)) {
        const name = f.path.at(-1);
        const value = name === 'api_key' ? 'new-key-sentinel' : name === 'primary' ? 'second'
          : name === 'capability_mapping' ? 'expanded' : f.value;
        cloned.push(change([group.collection, newId, name], value));
      }
    }
    const saved = await saveSettings(file, doc.revision, [
      ...cloned, change(['active_agent_profile'], 'secondary'),
      change(['runtime', 'context_budget', 'summary_bps'], 225),
      change(['mcp_servers', 'new-http'], {}), change(['mcp_servers', 'new-http', 'url'], 'https://example.invalid/mcp'),
      change(['mcp_servers', 'new-http', 'protocol_version'], '2026-07-28'),
    ]);
    assert.equal(field(saved, ['active_agent_profile']).value, 'secondary');
    assert.doesNotMatch(JSON.stringify(saved), /new-key-sentinel|local-offline-demo/);
    assert.equal(field(saved, ['runtime', 'context_budget', 'summary_bps']).value, 225);
    const before = file.read();
    await assert.rejects(saveSettings(file, saved.revision, [change(['mcp_servers', 'new-http', 'command'], 'secret-sentinel')]),
      e => e instanceof BadRequest && /doctor/.test(e.message) && !e.message.includes('secret-sentinel'));
    assert.deepEqual(file.read(), before);
  });
