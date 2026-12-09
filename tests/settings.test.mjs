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

test('hosted image quality saves only explicit enum values and does not invent a default',async t=>{
  const {file}=fixture(t,'[agent_profiles.fixture.media]\nhosted_image_model="picture"\n[capability_mappings.fixture]\nhosted_image_generation=true\n');
  const path=['agent_profiles','fixture','media','hosted_image_quality'];
  let document=readSettings(file);const initial=field(document,path);
  assert.equal(initial.configured,false);assert.equal(initial.defaultValue,undefined);
  assert.deepEqual(initial.options,['low','medium','high','auto']);
  for(const quality of initial.options){
    document=await saveSettings(file,document.revision,[change(path,quality)]);
    assert.equal(field(document,path).value,quality);assert.equal(parse(file.read().text).agent_profiles.fixture.media.hosted_image_quality,quality);
  }
  for(const invalid of ['ultra','',1,true]){
    const before=file.read();await assert.rejects(saveSettings(file,before.revision,[change(path,invalid)]),/Invalid value for Hosted image quality/);
    assert.deepEqual(file.read(),before,'invalid quality does not alter the configuration');
  }
});

test('hosted model selection retains configured quality and disabling removes only hosted fields',async t=>{
  const {file}=fixture(t,'[agent_profiles.fixture.media]\nhosted_image_model="picture-one"\nhosted_image_quality="low"\nimage_provider="fixture"\n[capability_mappings.fixture]\nhosted_image_generation=true\nimage_generation=true\n');
  const edit=async model=>{
    const current=await composerSettings(file,'session',file.read().revision);
    return composerSettings(file,'session',current.revision,{role:'hosted_image',model,revision:current.revision,resourcesRevision:current.resourcesRevision});
  };
  await edit('picture-two');
  assert.deepEqual({...parse(file.read().text).agent_profiles.fixture.media},{hosted_image_model:'picture-two',hosted_image_quality:'low',image_provider:'fixture'});
  await edit(null);
  assert.deepEqual({...parse(file.read().text).agent_profiles.fixture.media},{image_provider:'fixture'},'Native requires a model whenever hosted quality is present');
  await edit('picture-three');
  assert.deepEqual({...parse(file.read().text).agent_profiles.fixture.media},{hosted_image_model:'picture-three',image_provider:'fixture'},'re-enabling does not invent quality');
});

test('explicit Hosted adoption copies only the shared declaration and preserves each Session model and mapping',async t=>{
  const local='[providers.fixture]\nmodel="session-text"\napi_key="local-fixture"\n'+
    '[providers.other]\nmodel="other-text"\ncapability_mapping="fixture"\n'+
    '[capability_mappings.fixture]\ncontext_window=272000\nreasoning_effort="high"\n';
  const {file}=fixture(t,local),{file:otherSession}=fixture(t,local),{file:resources}=fixture(t,
    '[providers.fixture]\nmodel="shared-text"\napi_key="shared-fixture"\n'+
    '[capability_mappings.fixture]\ncontext_window=1050000\nreasoning_effort="low"\nhosted_image_generation=true\n');
  const original=file.read(),originalConfig=parse(original.text),shared=resources.read(),otherBefore=otherSession.read();
  const current=await composerSettings(file,'one',original.revision,undefined,undefined,resources);
  assert.equal(current.media.hosted_image.availability,'shared');
  const edit={role:'hosted_image',model:'picture',revision:current.revision,resourcesRevision:current.resourcesRevision};
  await assert.rejects(composerSettings(file,'one',current.revision,edit,undefined,resources),/does not declare/);
  await assert.rejects(composerSettings(file,'one',current.revision,{...edit,useSharedCapabilities:true,resourcesRevision:'stale'},undefined,resources),/Shared resources changed/);
  assert.deepEqual(file.read(),original);
  const result=await composerSettings(file,'one',current.revision,{...edit,useSharedCapabilities:true},undefined,resources);
  const saved=file.read(),config=parse(saved.text),provider=config.providers.fixture,mapping=config.capability_mappings[provider.capability_mapping];
  assert.equal(result.media.hosted_image.availability,'ready');assert.equal(result.media.hosted_image.model,'picture');
  assert.equal(provider.model,'session-text');assert.equal(provider.api_key,'local-fixture');
  assert.deepEqual({...mapping},{...originalConfig.capability_mappings.fixture,version:2,hosted_image_generation:true});
  assert.deepEqual(config.capability_mappings.fixture,originalConfig.capability_mappings.fixture);
  assert.deepEqual(config.providers.other,originalConfig.providers.other);
  assert.deepEqual(resources.read(),shared);assert.deepEqual(otherSession.read(),otherBefore);
  const repeated=await composerSettings(file,'one',result.revision,{...edit,revision:result.revision,useSharedCapabilities:true},undefined,resources);
  assert.equal(repeated.revision,result.revision);assert.deepEqual(file.read(),saved);
});

test('Hosted shared adoption rejects absent declarations and subscription connections without saving',async t=>{
  for(const provider of ['api_key="fixture"','codex_subscription={account="fixture"}']){
    const {file}=fixture(t,'[providers.fixture]\n'+provider+'\n'),{file:resources}=fixture(t,
      '[providers.fixture]\napi_key="shared"\n[capability_mappings.fixture]\nhosted_image_generation='+!provider.startsWith('api_key')+'\n');
    const before=file.read(),current=await composerSettings(file,'one',before.revision,undefined,undefined,resources);
    assert.ok(['undeclared','api_required'].includes(current.media.hosted_image.availability));
    await assert.rejects(composerSettings(file,'one',current.revision,{role:'hosted_image',model:'picture',useSharedCapabilities:true,
      revision:current.revision,resourcesRevision:current.resourcesRevision},undefined,resources),/does not declare/);
    assert.deepEqual(file.read(),before);
  }
});

test('dedicated media disable and restore preserve parsed TOML tables and identical choices do not save again',async t=>{
  const roles=['image','speech','transcription'];
  const {file}=fixture(t,'# retain media fixture comment\n[capability_mappings.fixture]\n[capability_mappings.media]\nimage_generation=true\nspeech_generation=true\naudio_transcription=true\n[agent_profiles.fixture.media]\n'+
    roles.map(role=>`${role}_provider="fixture"\n${role}_model="fixture-${role}"\n${role}_capability_mapping="media"\n`).join(''));
  const baseline=parse(file.read().text);
  const edit=async selection=>{
    const current=await composerSettings(file,'session',file.read().revision);
    return composerSettings(file,'session',current.revision,{revision:current.revision,resourcesRevision:current.resourcesRevision,...selection});
  };
  for(const role of roles){
    await edit({role,provider:null});
    const disabled=parse(file.read().text).agent_profiles.fixture.media;
    assert.equal(disabled[role+'_provider'],undefined);
    for(const other of roles.filter(value=>value!==role))assert.equal(disabled[other+'_model'],'fixture-'+other);
    const selection={role,provider:'fixture',model:'fixture-'+role,capability_mapping:'media'};
    await edit(selection);
    const restored=file.read(),parsed=parse(restored.text);
    assert.deepEqual(parsed.agent_profiles.fixture.media,baseline.agent_profiles.fixture.media);
    assert.deepEqual(parsed.providers,baseline.providers);assert.deepEqual(parsed.capability_mappings,baseline.capability_mappings);
    assert.match(restored.text,/# retain media fixture comment/);
    const repeated=await edit(selection);assert.equal(repeated.revision,restored.revision);
    assert.deepEqual(file.read(),restored,'an identical media selection does not advance generation or rewrite TOML');
  }
});

test('dedicated media imports a new shared API connection without changing its TOML table types or source',async t=>{
  const {file}=fixture(t,'# keep Session settings\n'),{file:resources}=fixture(t,
    '[providers.remote]\nmodel="remote-text"\ncapability_mapping="remote"\napi_key="offline-fixture-key"\n'+
    '[capability_mappings.remote]\nimage_generation=true\n[capability_mappings.pictures]\nimage_generation=true\n');
  const before=file.read(),shared=resources.read(),original=parse(before.text),library=parse(shared.text);
  const current=await composerSettings(file,'session',before.revision,undefined,undefined,resources);
  await composerSettings(file,'session',current.revision,{role:'image',provider:'remote',model:'fixture-picture',capability_mapping:'pictures',
    revision:current.revision,resourcesRevision:current.resourcesRevision},undefined,resources);
  const saved=parse(file.read().text);
  assert.deepEqual(saved.providers.remote,library.providers.remote);
  assert.deepEqual(saved.capability_mappings.remote,library.capability_mappings.remote);
  assert.deepEqual(saved.capability_mappings.pictures,library.capability_mappings.pictures);
  assert.deepEqual(saved.providers.fixture,original.providers.fixture);assert.equal(saved.agent_profiles.fixture.primary,'fixture');
  assert.deepEqual(resources.read(),shared,'the shared connection library is not rewritten by a Session media selection');
});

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
