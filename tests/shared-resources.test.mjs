import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {parse,stringify} from 'smol-toml';
import {ConfigurationFile} from '../dist/server/storage/configuration.js';
import {composerEdit,composerSettings,refreshSelectedConnections} from '../dist/server/settings/composer.js';
import {saveSettings} from '../dist/server/settings/index.js';

const source={active_agent_profile:'one',agent_profiles:{one:{primary:'p',vision:'v',vision_mode:'secondary_tool',generation:1}},
  providers:{p:{model:'preset',generation:1,binding:'http_sse',wire_api:'responses',capability_mapping:'m',base_url:'https://first.invalid',api_key:'secret-sentinel'},
    v:{model:'vision',generation:1,binding:'http_sse',wire_api:'responses',capability_mapping:'m',base_url:'https://vision.invalid',api_key:'secret-sentinel'}},
  capability_mappings:{m:{version:1,context_window:100000,text_input:true,streaming:true,tool_call:true,image_input:true,structured_output:true,
    incremental_input:false,usage_reporting:true,reasoning_effort:'medium'}}};
async function fixture(t) {
  const root=await mkdtemp(join(tmpdir(),'echidna-shared-resources-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const sharedPath=join(root,'shared.toml'),sessionPath=join(root,'session.toml'),catalogPath=join(root,'catalog.json'),binary=join(root,'catalog-cli.mjs');
  await writeFile(sharedPath,stringify(source));await writeFile(sessionPath,stringify(source));
  await writeFile(catalogPath,JSON.stringify(['preset','vision','session-choice','new-preset','chosen','different'].map(slug=>({slug,display_name:slug,
    context_window:100000,input_modalities:['text','image'],supported_reasoning_levels:['low','medium','high'].map(effort=>({effort,description:''}))}))));
  // Exercise the CLI boundary without credentials or network; real native catalog semantics
  // are covered separately by model-catalog.test.mjs.
  await writeFile(binary,`#!${process.execPath}
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {parse,stringify} from ${JSON.stringify(import.meta.resolve('smol-toml'))};
const args=process.argv.slice(2),[flag,path,auth,action,providerFlag,provider]=args;
assert.equal(flag,'--config');assert.equal(auth,'auth');assert.equal(providerFlag,'--provider');
const models=JSON.parse(readFileSync(${JSON.stringify(catalogPath)},'utf8'));
if(action==='models'){console.log(JSON.stringify(models));process.exit(0);}
assert.equal(action,'select-model');assert.ok(args.includes('--apply-available-capabilities'));
const model=models.find(model=>model.slug===args[args.indexOf('--model')+1]);assert.ok(model);
const effort=args.includes('--reasoning-effort')?args[args.indexOf('--reasoning-effort')+1]:null;
assert.ok(effort===null||model.supported_reasoning_levels.some(level=>level.effort===effort));
const config=parse(readFileSync(path,'utf8')),entry=config.providers[provider],mapping={...config.capability_mappings[entry.capability_mapping]};
do{entry.generation++;entry.capability_mapping=provider+'-selection-'+entry.generation;}while(Object.hasOwn(config.capability_mappings,entry.capability_mapping));
entry.model=model.slug;mapping.version++;mapping.context_window=model.context_window;
if(effort===null)delete mapping.reasoning_effort;else mapping.reasoning_effort=effort;
config.capability_mappings[entry.capability_mapping]=mapping;
writeFileSync(path,stringify(config));console.log(JSON.stringify({provider,model:model.slug}));
`,{mode:0o700});
  const native={binary,project:root};
  const resources=new ConfigurationFile(sharedPath,'/usr/bin/true',root),file=new ConfigurationFile(sessionPath,'/usr/bin/true',root);
  const read=()=>composerSettings(file,'session',file.read().revision,undefined,undefined,resources);
  const select=async(edit,document)=>{
    document??=await read();
    return composerSettings(file,'session',document.revision,
      {revision:document.revision,resourcesRevision:document.resourcesRevision,provider:document.provider,
        model:document.current.model,effort:document.current.effort,...edit},native,resources);
  };
  return {root,resources,file,native,read,select,
    async catalog(edit){const models=JSON.parse(await readFile(catalogPath,'utf8'));edit(models);await writeFile(catalogPath,JSON.stringify(models));},
    async shared(edit){const config=parse(resources.read().text);edit(config);await writeFile(sharedPath,stringify(config));}};
}

test('shared choices remain available while Session selections and other mappings stay isolated',async t=>{
  const f=await fixture(t),sharedBefore=f.resources.read();
  const selected=await f.select({model:'session-choice',effort:'high'});
  assert.deepEqual(selected.current,{model:'session-choice',effort:'high'});
  assert.deepEqual(selected.providers.find(p=>p.id==='p'),{id:'p',model:'preset',effort:'medium',catalog:true,manual:true});
  assert.deepEqual(selected.vision.current,{model:'vision',effort:'medium'});
  assert.deepEqual(f.resources.read(),sharedBefore);
  const session=parse(f.file.read().text);
  assert.equal(session.providers.v.capability_mapping,'m');assert.deepEqual(session.capability_mappings.m,parse(sharedBefore.text).capability_mappings.m);
  await f.shared(config=>{config.providers.new={...config.providers.p,model:'new-preset'};});
  const choices=await f.read();
  assert.ok(choices.providers.some(p=>p.id==='new'));
  assert.deepEqual(choices.current,selected.current);assert.equal(choices.pendingReopen,false);
  assert.equal(parse(f.file.read().text).providers.new,undefined,'reading does not synchronize Session files');
  const imported=await f.select({provider:'new',model:'new-preset',effort:'low'},choices);
  assert.deepEqual(imported.current,{model:'new-preset',effort:'low'});
  assert.equal(parse(f.file.read().text).providers.new.base_url,'https://first.invalid');
  assert.doesNotMatch(JSON.stringify(imported),/secret-sentinel|first\.invalid/);
});

test('catalog reselection refreshes advertised capabilities and imports a changed shared connection',async t=>{
  const f=await fixture(t),initial=await f.read();
  const refreshed=await f.select({},initial);assert.equal(refreshed.revision,initial.revision);assert.equal(refreshed.pendingReopen,false);
  await f.select({model:'chosen',effort:'high'});
  const selected=await f.read(),before=f.file.read();
  await f.catalog(models=>{models.find(model=>model.slug==='chosen').context_window=180000;});
  assert.notEqual((await f.select({},selected)).revision,selected.revision);
  const current=parse(f.file.read().text);
  assert.equal(current.capability_mappings[current.providers.p.capability_mapping].context_window,180000);
  assert.equal(parse(f.resources.read().text).capability_mappings.m.context_window,100000);
  await f.shared(config=>{config.providers.p.base_url='https://updated.invalid';});
  await f.select({});
  const after=parse(f.file.read().text),old=parse(before.text);
  assert.equal(after.providers.p.base_url,'https://updated.invalid');assert.equal(after.providers.p.model,'chosen');
  assert.equal(after.capability_mappings[after.providers.p.capability_mapping].reasoning_effort,'high');
  assert.ok(after.providers.p.generation>old.providers.p.generation);
  assert.deepEqual(after.providers.v,old.providers.v);
});

test('imported provider mappings skip Session name collisions without changing existing vision capabilities',async t=>{
  const f=await fixture(t);
  await f.shared(config=>{config.providers.q={...config.providers.p};});
  const session=parse(f.file.read().text);
  session.providers.v.capability_mapping='q-selection-2';
  session.capability_mappings['q-selection-2']={...session.capability_mappings.m,reasoning_effort:'high'};
  await writeFile(f.file.info().path,stringify(session));
  await f.select({provider:'q',effort:'low'});
  const saved=parse(f.file.read().text);
  assert.equal(saved.providers.q.capability_mapping,'q-selection-4');
  assert.equal(saved.providers.q.generation,4);
  assert.equal(saved.capability_mappings['q-selection-3'],undefined,'the intermediate import mapping is not retained');
  assert.deepEqual(saved.providers.v,session.providers.v);
  assert.deepEqual({...saved.capability_mappings['q-selection-2']},session.capability_mappings['q-selection-2']);
});

test('selection checks both revisions and rejects a shared change after doctor before publishing',async t=>{
  const f=await fixture(t),initial=await f.read();
  assert.throws(()=>composerEdit({revision:initial.revision,provider:'p',model:'preset',effort:null}),/shared resources revision/);
  await f.shared(config=>{config.providers.p.base_url='https://changed.invalid';});
  const before=f.file.read();
  await assert.rejects(f.select({model:'different'},initial),/Shared resources changed/);assert.deepEqual(f.file.read(),before);
  const current=await f.read();
  const doctor=join(f.root,'doctor');
  await writeFile(doctor,'#!'+process.execPath+'\n'+
    `require('node:fs').appendFileSync(${JSON.stringify(f.resources.info().path)},'\\n# changed while validating\\n');\n`,{mode:0o700});
  const guarded=new ConfigurationFile(f.file.info().path,doctor,f.root);
  await assert.rejects(composerSettings(guarded,'session',current.revision,{...current,provider:'p',model:'different',effort:null},f.native,f.resources),/Shared resources changed/);
  assert.deepEqual(f.file.read(),before,'the candidate does not publish after the shared source changes');
  await assert.rejects(f.select({model:'different',revision:'stale'}),/Settings changed/);
});

test('removed shared providers remain truthful Session selections without becoming available choices',async t=>{
  const f=await fixture(t);
  await f.shared(config=>{delete config.providers.p;});
  const current=await f.read();assert.deepEqual(current.current,{model:'preset',effort:'medium'});
  assert.deepEqual(current.providers.find(p=>p.id==='p'),{id:'p',model:'preset',effort:'medium',retained:true});
  await assert.rejects(f.select({},current),/retained only/);
});

test('resource and Session settings reject writes to the other scope before doctor',async t=>{
  const f=await fixture(t),document=f.resources.read();
  await assert.rejects(saveSettings(f.resources,document.revision,[{path:['runtime','auto_compact'],value:true}],undefined,'resources'),/Session settings/);
  await assert.rejects(saveSettings(f.file,f.file.read().revision,[{path:['providers','p','model'],value:'wrong'}],undefined,'session'),/Shared resources/);
  const saved=await saveSettings(f.resources,document.revision,[{path:['providers','p','base_url'],value:'https://shared.invalid'}],undefined,'resources');
  assert.notEqual(saved.revision,document.revision);assert.equal(parse(f.file.read().text).providers.p.base_url,'https://first.invalid');
});

test('connection refresh retains selected models and their capabilities and guards its final save',async t=>{
  const f=await fixture(t);await f.select({model:'chosen',effort:'high'});
  const before=parse(f.file.read().text);
  await f.shared(config=>{
    config.providers.p.base_url='https://changed.invalid';config.providers.p.api_key='changed-fixture-secret';
    config.providers.p.model='new-preset';config.capability_mappings.m.reasoning_effort='low';
    config.providers.v.base_url='https://changed-vision.invalid';
  });
  let checks=0;
  const refreshed=await refreshSelectedConnections(f.file,f.resources,()=>{checks++;});
  assert.equal(refreshed.changed,true);assert.equal(checks,1);
  const after=parse(f.file.read().text);
  assert.equal(after.providers.p.base_url,'https://changed.invalid');assert.equal(after.providers.p.model,'chosen');
  assert.equal(after.providers.p.capability_mapping,before.providers.p.capability_mapping);
  assert.equal(after.providers.v.base_url,'https://changed-vision.invalid');assert.equal(after.providers.v.model,'vision');
  assert.deepEqual(after.capability_mappings,before.capability_mappings);
  assert.equal((await refreshSelectedConnections(f.file,f.resources,()=>{checks++;})).changed,false);
  assert.equal(checks,1,'unchanged connections do not publish another revision');
  await f.shared(config=>{config.providers.p.base_url='https://blocked.invalid';});
  const committed=f.file.read();
  await assert.rejects(refreshSelectedConnections(f.file,f.resources,()=>{throw new Error('Turn stopped before commit');}),/Turn stopped/);
  assert.deepEqual(f.file.read(),committed);
});
