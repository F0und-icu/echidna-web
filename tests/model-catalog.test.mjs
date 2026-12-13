import assert from 'node:assert/strict';
import {readFile,readdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import test from 'node:test';
import {parse,stringify} from 'smol-toml';
import {providerModels} from '../dist/server/cli/model-catalog.js';
import {startDemo} from '../dist/server/demo/project.js';
import {composerSettings} from '../dist/server/settings/composer.js';
import {saveSettings} from '../dist/server/settings/index.js';
import {ConfigurationFile} from '../dist/server/storage/configuration.js';

const binary=process.env.ECHIDNA_BIN;
const options={skip:!binary&&'Set ECHIDNA_BIN for native configuration validation'};
const catalog=[{slug:'catalog-vision',display_name:'Catalog vision',default_reasoning_level:'medium',
  supported_reasoning_levels:[{effort:'low',description:'Fast'},{effort:'medium',description:'Balanced'}],
  context_window:500000,max_context_window:872000,input_modalities:['text','image'],supports_reasoning_summary_parameter:false}];

test('catalog selection uses the native CLI on private staged config and preserves source paths and unrelated mappings',options,async t=>{
  const demo=await startDemo(binary);t.after(()=>demo.close());
  const cli=join(demo.root,'catalog-cli'),mode=join(demo.root,'catalog-mode'),notice=join(demo.root,'catalog-call.json');
  const before=(await readFile(demo.config,'utf8')).replace('api_key = "local-offline-demo"',
    'codex_subscription = {account="fixture",auth_store="'+join(demo.root,'auth')+'",catalog_client_version="0.144.0"}')
    .replace(/base_url = .+/, 'base_url = "https://chatgpt.com/backend-api/codex"').replace('model = "fixture-text"','model = "catalog-vision"');
  await writeFile(demo.config,before);
  await writeFile(mode,'valid');
  // Substitute only the auth CLI boundary. Native doctor still validates every saved configuration.
  await writeFile(cli,`#!${process.execPath}
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,statSync} from 'node:fs';
import {parse,stringify} from ${JSON.stringify(import.meta.resolve('smol-toml'))};
const args=process.argv.slice(2),[flag,path,auth,action,providerFlag,provider]=args;
if(auth!=='auth'){process.stdout.write(execFileSync(${JSON.stringify(binary)},args));process.exit(0);}
const config=parse(readFileSync(path,'utf8')),mode=readFileSync(${JSON.stringify(mode)},'utf8');
writeFileSync(${JSON.stringify(notice)},JSON.stringify({args,mode:statSync(path).mode&511,definition:config.agent_definition,version:config.providers[provider].codex_subscription.catalog_client_version}));
const models=${JSON.stringify(catalog)};
if(mode==='error'){console.error('private-token-sentinel');process.exit(1);}
if(action==='models'){console.log(JSON.stringify(mode==='malformed'?[{slug:12}]:models));process.exit(0);}
if(action!=='select-model'||!args.includes('--apply-capabilities'))process.exit(2);
const selected=models.find(model=>model.slug===args[args.indexOf('--model')+1]);
const effort=args.includes('--reasoning-effort')?args[args.indexOf('--reasoning-effort')+1]:null;
if(!selected||(effort!==null&&!selected.supported_reasoning_levels.some(level=>level.effort===effort)))process.exit(3);
const entry=config.providers[provider],mapping={...config.capability_mappings[entry.capability_mapping]};
entry.model=selected.slug;entry.generation++;entry.capability_mapping=provider+'-selection-'+entry.generation;
mapping.version++;mapping.context_window=selected.context_window;mapping.image_input=true;mapping.text_input=true;
if(effort===null)delete mapping.reasoning_effort;else mapping.reasoning_effort=effort;
config.capability_mappings[entry.capability_mapping]=mapping;
entry.codex_subscription.supports_reasoning_summary_parameter=selected.supports_reasoning_summary_parameter;
writeFileSync(path,stringify(config));console.log(JSON.stringify({provider,model:selected.slug,reasoning_effort:effort}));
`,{mode:0o700});
  const file=new ConfigurationFile(demo.config,cli,demo.project),runtime={binary:cli,project:demo.project};
  assert.deepEqual(JSON.parse(JSON.stringify(await providerModels(runtime,file,'primary'))),catalog);
  const read=JSON.parse(await readFile(notice,'utf8'));
  assert.equal(read.mode,0o600);assert.equal(read.definition,join(demo.root,'writer'));assert.equal(read.version,'0.144.0');
  assert.equal(await readFile(demo.config,'utf8'),before,'reading the directory does not change configuration');
  const {revision}=file.read(),initial=await composerSettings(file,'session',revision);
  assert.equal(initial.providers[0].catalog,true);
  const imported=await composerSettings(file,'session',revision,{revision,resourcesRevision:revision,provider:'primary',model:'catalog-vision',effort:null},runtime);
  const importedConfig=parse(file.read().text),importedProvider=importedConfig.providers.primary;
  assert.equal(importedConfig.capability_mappings[importedProvider.capability_mapping].context_window,500000,
    'selecting the same catalog model imports its current advertised capabilities');
  const next=await composerSettings(file,'session',imported.revision,{revision:imported.revision,resourcesRevision:imported.resourcesRevision,provider:'primary',model:'catalog-vision',effort:'low'},runtime);
  assert.equal(next.pendingReopen,true);
  const selected=parse(await readFile(demo.config,'utf8')),original=parse(before),entry=selected.providers.primary;
  assert.equal(selected.agent_definition,'./writer','temporary rebasing never changes source-relative paths');
  assert.equal(entry.model,'catalog-vision');assert.equal(entry.codex_subscription.supports_reasoning_summary_parameter,false);
  assert.equal(selected.capability_mappings[entry.capability_mapping].context_window,500000);
  assert.equal(selected.capability_mappings[entry.capability_mapping].reasoning_effort,'low');
  assert.deepEqual(selected.capability_mappings.fixture,original.capability_mappings.fixture);
  assert.equal((await readdir(demo.root)).some(name=>name.startsWith('.model-catalog-')),false,'private staging is removed');
  const saved=file.read();
  await assert.rejects(composerSettings(file,'session',saved.revision,{revision:saved.revision,resourcesRevision:saved.revision,provider:'primary',model:'catalog-vision',effort:'ultra'},runtime),/could not select/);
  assert.equal(file.read().text,saved.text,'a rejected selection leaves the source untouched');
  await assert.rejects(composerSettings(file,'session',saved.revision,{revision,resourcesRevision:saved.revision,provider:'primary',model:'catalog-vision',effort:'medium'},runtime),/Settings changed/);
  const edited=await saveSettings(file,saved.revision,[
    {path:['providers','primary','model'],value:'catalog-vision'},
    {path:['runtime','auto_compact'],value:true},
  ],runtime);
  const editedConfig=parse(file.read().text),editedProvider=editedConfig.providers.primary;
  assert.notEqual(editedProvider.capability_mapping,entry.capability_mapping,'the full editor imports the selected catalog capabilities');
  assert.equal(editedConfig.capability_mappings[editedProvider.capability_mapping].reasoning_effort,'low');
  assert.equal(editedConfig.runtime.auto_compact,true,'unrelated drafts save in the same configuration revision');
  assert.equal(editedConfig.agent_definition,'./writer');
  assert.deepEqual(editedConfig.capability_mappings[entry.capability_mapping],selected.capability_mappings[entry.capability_mapping]);
  await assert.rejects(saveSettings(file,saved.revision,[{path:['providers','primary','model'],value:'catalog-vision'}],runtime),/Configuration changed/);
  await writeFile(mode,'malformed');await assert.rejects(providerModels(runtime,file,'primary'),/invalid model catalog/);
  await writeFile(mode,'error');
  await assert.rejects(providerModels(runtime,file,'primary'),error=>/could not load/.test(error.message)&&!error.message.includes('private-token-sentinel'));
  const preserved=file.read().text;
  await assert.rejects(saveSettings(file,edited.revision,[{path:['providers','primary','model'],value:'catalog-vision'}],runtime),
    error=>/could not select/.test(error.message)&&!error.message.includes('private-token-sentinel'));
  assert.equal(file.read().text,preserved,'failed native capability imports preserve the saved configuration');
  assert.equal((await readdir(demo.root)).some(name=>name.startsWith('.model-catalog-')),false);
});

test('API-key catalogs enforce advertised efforts, import actual metadata and preserve ID-only mappings and other Sessions',options,async t=>{
  const models=[{id:'fixture-text',context_window:1048576,input_modalities:['text','image'],
    effort:{supported_levels:['low','high','max'],default_level:'high'}},{id:'id-only'}];
  const demo=await startDemo(binary,{models});t.after(()=>demo.close());
  const source=await readFile(demo.config,'utf8'),sessionPath=join(demo.root,'session-a.toml'),other=join(demo.root,'session-b.toml');
  await writeFile(sessionPath,source);await writeFile(other,source);
  const file=new ConfigurationFile(sessionPath,binary,demo.project),resources=new ConfigurationFile(demo.config,binary,demo.project);
  const runtime={binary,project:demo.project};
  const catalog=await providerModels(runtime,resources,'primary');
  assert.deepEqual(catalog[0].supported_reasoning_levels.map(level=>level.effort),['low','high','max']);
  assert.equal(catalog[0].default_reasoning_level,'high');assert.equal(catalog[0].context_window,1048576);
  assert.equal(catalog[1].supported_reasoning_levels,undefined,'an ID-only catalog advertises no fabricated efforts');
  let current=await composerSettings(file,'session-a',file.read().revision,undefined,runtime,resources);
  assert.equal(current.providers[0].catalog,true);
  const select=(model,effort)=>composerSettings(file,'session-a',current.revision,
    {revision:current.revision,resourcesRevision:current.resourcesRevision,provider:'primary',model,effort},runtime,resources);
  const available=models.splice(0);
  current=await select('fixture-text','high');
  current=await select('id-only',null);
  current=await select('fixture-text','high');
  models.push(...available);
  const rich=parse(file.read().text),mapping=rich.capability_mappings[rich.providers.primary.capability_mapping];
  assert.equal(mapping.context_window,1048576);assert.equal(mapping.image_input,true);assert.equal(mapping.reasoning_effort,'high');
  assert.equal(rich.providers.primary.codex_subscription,undefined,'API-key selection never invents a subscription variant');
  assert.deepEqual(rich.capability_mappings.fixture,parse(source).capability_mappings.fixture);
  models[0].context_window=500000;
  await providerModels(runtime,resources,'primary',{refresh:true});
  current=await select('fixture-text','high');
  const refreshed=parse(file.read().text);
  assert.equal(refreshed.capability_mappings[refreshed.providers.primary.capability_mapping].context_window,500000);
  const before=file.read();
  await assert.rejects(select('fixture-text','medium'),/could not select/);
  assert.deepEqual(file.read(),before,'an unsupported advertised effort never publishes');
  await assert.rejects(select('unknown-model','high'),/could not select/);assert.deepEqual(file.read(),before);
  // Preserve explicit shared capability values when the model directory cannot establish replacements.
  const explicit=parse(resources.read().text);explicit.capability_mappings.fixture.context_window=333333;
  await writeFile(demo.config,stringify(explicit));
  current=await composerSettings(file,'session-a',current.revision,undefined,runtime,resources);
  current=await select('id-only',null);
  const saved=parse(file.read().text),idOnly=saved.capability_mappings[saved.providers.primary.capability_mapping];
  assert.equal(idOnly.context_window,333333);assert.equal(idOnly.image_input,true);assert.equal(idOnly.tool_call,true);
  assert.equal(idOnly.reasoning_effort,undefined);
  assert.deepEqual(saved.capability_mappings[rich.providers.primary.capability_mapping],mapping);
  assert.equal(await readFile(other,'utf8'),source,'another Session is untouched');
  assert.deepEqual(parse(await readFile(demo.config,'utf8')),explicit,'selection never publishes into shared resources');
  const preserved=file.read();models.splice(0);
  await assert.rejects(providerModels(runtime,resources,'primary'),/could not load/);
  await assert.rejects(select('id-only',null),/could not select/);assert.deepEqual(file.read(),preserved);
  assert.equal((await readdir(demo.root)).some(name=>name.startsWith('.model-catalog-')),false);
});
