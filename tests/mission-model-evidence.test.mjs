import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,realpath,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {jsonCommand} from '../dist/server/cli/process.js';
import {startDemo} from '../dist/server/demo/project.js';
import {checkTaskModel,selectModels,taskRequirements} from '../dist/server/mission/model-selection.js';
import {composerSettings} from '../dist/server/settings/composer.js';
import {ConfigurationFile} from '../dist/server/storage/configuration.js';

const binary=process.env.ECHIDNA_BIN;

test('model requirements separate reading a screenshot from manipulating the file',()=>{
  assert.deepEqual(taskRequirements({},['item.JPEG']),{input_modality:'image'});
  assert.deepEqual(taskRequirements({input_modality:'text',min_context:272000},['logo.png']),{input_modality:'text',min_context:272000});
  assert.throws(()=>taskRequirements({min_context:0},[]),/positive/);
  assert.throws(()=>taskRequirements({input_modality:'other'},[]),/text or image/);
});

test('a disconnected subscription stops discovery and a queued assignment without any login or inference',
  {skip:!binary&&'Set ECHIDNA_BIN for native subscription status'},async t=>{
  const source=await startDemo(binary),child=await startDemo(binary);
  t.after(async()=>{await child.close();await source.close();});
  const empty=join(await realpath(source.root),'no-account');
  const config=(await readFile(source.config,'utf8')).replace(/base_url = .+/,'base_url = "https://chatgpt.com/backend-api/codex"')
    .replace('api_key = "local-offline-demo"','codex_subscription = {account="test",auth_store='+JSON.stringify(empty)+'}');
  await writeFile(source.config,config);
  await writeFile(child.config,config);
  const resources=new ConfigurationFile(source.config,binary,source.project);
  const ctx={binary,source:source.project,project:child.project,resources,file:new ConfigurationFile(child.config,binary,child.project)};
  const settings=await composerSettings(ctx.file,'',ctx.file.read().revision,undefined,undefined,resources);
  const {result,choice}=await selectModels(ctx,settings,'model.preflight',{worker:'reader',input:'text'});
  assert.equal(result.status,'blocked');
  assert.equal(choice.login,'disconnected');
  assert.equal(choice.catalog,'unavailable');
  assert.deepEqual(choice.blockers,['disconnected']);
  settings.applied={...settings};
  settings.update.status='applied';
  await assert.rejects(checkTaskModel(ctx,settings,{input_modality:'text'},{path:child.config,bytes:Buffer.from(config)}),/subscription is disconnected/);
});

test('recommendations match verified conditions, separate same-name channels and do not probe inference',
  {skip:!binary&&'Set ECHIDNA_BIN for native evidence verification'},async t=>{
  let inferences=0;
  const events=()=>{inferences++;throw Error('No inference is needed to rank models.');};
  const models=[{id:'fixture-text',context_window:272000,input_modalities:['text','image'],effort:{supported_levels:['low','high']}}];
  const source=await startDemo(binary,{events,models}),child=await startDemo(binary,{events});
  t.after(async()=>{await child.close();await source.close();});
  const config=await readFile(source.config,'utf8');
  const other=config.slice(config.indexOf('[providers.primary]'),config.indexOf('[capability_mappings.fixture]'))
    .replace('providers.primary','providers.alternate').replace('local-offline-demo','distinct-key');
  await writeFile(source.config,config+'\n'+other);
  const resources=new ConfigurationFile(source.config,binary,source.project);
  const ctx={binary,source:source.project,project:child.project,resources,file:new ConfigurationFile(child.config,binary,child.project)};
  const settings=await composerSettings(ctx.file,'',ctx.file.read().revision,undefined,undefined,resources);
  const rank=async options=>(await selectModels(ctx,settings,'model.recommend',{worker:'reader',input:'text',...options})).result;
  const snapshot=await jsonCommand(binary,source.project,source.config,['capabilities']);
  const channel=name=>snapshot.subjects.find(row=>row.kind==='model'&&row.data.provider===name);
  const primary=channel('primary'),alternate=channel('alternate'),time=Date.now();
  const file='field-notes.md',revision=createHash('sha256').update(await readFile(join(source.project,file))).digest('hex');
  const at=seconds=>new Date(time+seconds*1000).toISOString();
  const receipt=(event_id,claim)=>({event_id,source_ref:'private/notes',observed_at:at(-25),claim});
  const attribution={model:alternate.subject_id,revision:'fixture/reader@v1',config_id:alternate.data.config_id};
  const evidence=[
    {...receipt('expired',{kind:'permission',model:alternate.subject_id,allowed:false}),valid_until:at(-5)},
    {...receipt('identity',{kind:'binding',model:alternate.subject_id,identity:{vendor:'fixture',canonical_id:'reader',version:'v1'}}),observed_at:at(-40)},
    receipt('primary-ok',{kind:'service',model:primary.subject_id,outcome:'success',latency_ms:10}),
    receipt('alternate-ok',{kind:'service',model:alternate.subject_id,outcome:'success',latency_ms:40})];
  for(let i=0;i<5;i++)evidence.push(receipt('delivery-'+i,{kind:'sample',sample_id:'item-'+i,activity:'notes',document:'doc',revision,
    attribution,condition:i===4?'other':'original',rule_version:'r1',basis:i===3?'model_output':'independent_check',schema_valid:true,correct:i===3?null:i!==2}));
  const feed={schema_version:1,scope_id:snapshot.scope,documents:[{id:'doc',name:'Private note',path:file}],evidence,
    activities:[{id:'notes',name:'Date',document:'doc',field:'date',modality:'text',condition:'original',output:'Date',acceptance:'Exact date',rule_version:'r1'}]};
  const path=join(source.project,'.echidna/capabilities/sources.json');
  await writeFile(path,JSON.stringify(feed));
  const first=await rank({activity:'activity:notes'});
  assert.equal(first.candidates[0].provider,'alternate');
  assert.deepEqual(first.candidates[0].quality,{correct:2,checked:3,outputs:4});
  assert.equal(first.candidates[0].authorization,null);
  assert.equal(first.candidates[1].quality,null);
  assert.doesNotMatch(JSON.stringify(first),/private\/notes|Private note|distinct-key|field-notes|delivery-/);
  assert.equal((await rank({})).candidates[0].provider,'primary');
  for(const request of [{input:'image'},{effort:'high'}])
    assert.ok((await rank({...request,activity:'notes'})).candidates.every(c=>!c.quality));
  evidence.push({...receipt('blocked',{kind:'permission',model:alternate.subject_id,allowed:false}),observed_at:at(-1),valid_until:at(600)});
  await writeFile(path,JSON.stringify(feed));
  const changed=await rank({activity:'notes'});
  assert.equal(changed.candidates[0].provider,'primary');
  assert.deepEqual(changed.candidates[1].blockers,['authorization_denied']);
  await writeFile(path,'{');
  await assert.rejects(rank({}),error=>error.statusCode===409&&/Capabilities/.test(error.message));
  assert.equal(inferences,0);
});
