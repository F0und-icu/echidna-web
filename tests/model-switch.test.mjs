import assert from 'node:assert/strict';
import {EventEmitter,once} from 'node:events';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import test from 'node:test';
import {parse,stringify} from 'smol-toml';
import {Archive} from '../dist/server/storage/archive.js';
import {startDemo,demoEvents} from '../dist/server/demo/project.js';
import {Workbench} from '../dist/server/workbench.js';

const binary=process.env.ECHIDNA_BIN;
const options={skip:!binary&&'Set ECHIDNA_BIN for native hot model switching',timeout:120000};

async function fixture(t,events=demoEvents,configure=async()=>{}) {
  const demo=await startDemo(binary,{events});
  await configure(demo);
  const log=join(demo.root,'cli-calls.jsonl'),wrapper=join(demo.root,'observed-cli');
  await writeFile(log,'');
  await writeFile(wrapper,`#!${process.execPath}
import {execFileSync} from 'node:child_process';
import {appendFileSync} from 'node:fs';
const args=process.argv.slice(2);
appendFileSync(${JSON.stringify(log)},JSON.stringify(args)+'\\n');
execFileSync(${JSON.stringify(binary)},args,{stdio:'inherit'});
`,{mode:0o700});
  const archive=new Archive(join(demo.root,'display','display.sqlite3')),notice=new EventEmitter();
  const workbench=new Workbench(wrapper,demo.project,demo.config,archive,true,()=>notice.emit('change'));
  t.after(async()=>{try{await workbench.runtime.close();}finally{archive.close();await demo.close();}});
  async function ready(){const signal=AbortSignal.timeout(30000);while(!workbench.runtime.ready)await once(notice,'change',{signal});}
  const calls=async()=> (await readFile(log,'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
  await workbench.switch(null);
  return {demo,workbench,ready,calls};
}

test('model and effort switches keep the process, conversation and Session while the next request uses the new selection',options,async t=>{
  const {demo,workbench,ready,calls}=await fixture(t),runtime=workbench.runtime,session=runtime.session;
  await workbench.send(session,'Summarize the field notes.');await ready();
  const messages=structuredClone(runtime.state().messages),requests=runtime.state().requests.length,bindings=[runtime.agentId,runtime.effectiveScope];
  for(const [model,effort] of [['fixture-alternate','high'],['fixture-alternate','low'],['fixture-text',null]]) {
    const settings=await workbench.composer(session),start=performance.now();
    const saved=await workbench.composer(session,{revision:settings.revision,resourcesRevision:settings.resourcesRevision,provider:settings.provider,model,effort});
    t.diagnostic(JSON.stringify({model,effort,switch_ms:Math.round(performance.now()-start)}));
    assert.equal(saved.pendingReopen,false);assert.equal(saved.queued,false);
    assert.equal(runtime.ready,true);assert.equal(runtime.session,session);
    assert.deepEqual(runtime.state().composer,{model,effort});
    assert.deepEqual([runtime.agentId,runtime.effectiveScope],bindings);
    assert.deepEqual(runtime.state().messages,messages,'model controls do not clear or duplicate conversation messages');
    assert.equal(runtime.state().requests.length,requests,'selection sends no model sample');
  }
  const commands=await calls();
  assert.equal(commands.filter(args=>args[2]==='chat').length,1,'model selection never restarts Chat');
  assert.equal(commands.filter(args=>args[2]==='session'&&args[3]==='export').length,0,'model selection never exports history');
  assert.equal(commands.filter(args=>args[2]==='auth'&&args[3]==='models').length,0,'selection does not make a redundant catalog preflight');
  assert.equal(commands.filter(args=>args[2]==='auth'&&args[3]==='select-model').length,3);
  const settings=await workbench.composer(session);
  const unchanged=await workbench.composer(session,{revision:settings.revision,resourcesRevision:settings.resourcesRevision,
    provider:settings.provider,...settings.current});
  assert.equal(unchanged.revision,settings.revision,'reselecting identical catalog capabilities does not manufacture a new configuration generation');
  await workbench.composer(session,{revision:settings.revision,resourcesRevision:settings.resourcesRevision,provider:settings.provider,model:'fixture-alternate',effort:'high'});
  await workbench.send(session,'Confirm the field notes again.');await ready();
  const added=runtime.state().requests.slice(requests);
  assert.ok(added.length>0);
  for(const request of added)assert.equal(workbench.archive.request(session,request.id).capture.model,'fixture-alternate');
  const usage=workbench.archive.dailyUsage(2,'UTC');
  assert.ok(usage.models.some(row=>row.model==='fixture-alternate'),'usage follows the applied model after an in-process switch');
  await runtime.send('/agent use '+join(demo.root,'writer'));await ready();
  assert.notEqual(runtime.session,session);
  assert.deepEqual(runtime.state().composer,{model:'fixture-alternate',effort:'high'},'a later Agent Session uses the latest applied configuration');
});

test('a rejected model update retains the running selection and a visible pending configuration',options,async t=>{
  const {workbench}=await fixture(t),runtime=workbench.runtime,session=runtime.session;
  const current=runtime.configuration.read(),applied=runtime.appliedRevision,before=runtime.state().composer;
  const config=parse(current.text);config.runtime={...config.runtime,auto_compact:true};
  await writeFile(current.path,stringify(config));
  const saved=runtime.configuration.read();
  await assert.rejects(runtime.reloadModels(session,saved.revision),/model|configuration|runtime/i);
  assert.equal(runtime.ready,true);assert.equal(runtime.appliedRevision,applied);
  assert.deepEqual(runtime.state().composer,before);
  assert.equal((await workbench.composer(session)).pendingReopen,true);
  await assert.rejects(runtime.send('/model reload '+current.path),/model picker/);
});

test('a model selected during an active task waits for the next input boundary',options,async t=>{
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  const {workbench,ready,calls}=await fixture(t,async(wire,n)=>{if(n===1){entered.resolve();await release.promise;}return demoEvents(wire,n);});
  const runtime=workbench.runtime,session=runtime.session;
  t.after(()=>release.resolve());
  await workbench.send(session,'Read the field notes.');await entered.promise;
  const before=runtime.state().composer,settings=await workbench.composer(session);
  try {
    const queued=await workbench.composer(session,{revision:settings.revision,resourcesRevision:settings.resourcesRevision,provider:settings.provider,model:'fixture-alternate',effort:'high'});
    assert.equal(queued.queued,true);assert.deepEqual(runtime.state().composer,before);
  } finally {release.resolve();}
  await ready();
  await workbench.send(session,'Continue with the selected model.');await ready();
  assert.deepEqual(runtime.state().composer,{model:'fixture-alternate',effort:'high'});
  assert.equal((await calls()).filter(args=>args[2]==='chat').length,1);
});

test('updated shared image capabilities are selectable and imported without enabling unsupported JSON mode',options,async t=>{
  const observed=[];
  const {demo,workbench,ready,calls}=await fixture(t,(wire,n)=>{observed.push(wire);return demoEvents(wire,n);},async demo=>{
    const config=parse(await readFile(demo.config,'utf8'));
    config.agent_profiles.default.vision_mode='auto';
    config.capability_mappings.fixture.image_input=false;
    config.providers.lens={...config.providers.primary,model:'fixture-vision',capability_mapping:'lens'};
    config.capability_mappings.lens={...config.capability_mappings.fixture,structured_output:false};
    await writeFile(demo.config,stringify(config));
  });
  const runtime=workbench.runtime,session=runtime.session;
  assert.deepEqual((await workbench.composer(session)).vision.providers,[]);
  const shared=parse(await readFile(demo.config,'utf8'));
  shared.capability_mappings.lens.image_input=true;
  await writeFile(demo.config,stringify(shared));
  const choices=await workbench.composer(session);
  assert.ok(choices.vision.providers.some(provider=>provider.id==='lens'));
  assert.equal(choices.vision.route,'unavailable','Automatic does not silently select another connection');
  const saved=await workbench.composer(session,{role:'vision',revision:choices.revision,resourcesRevision:choices.resourcesRevision,
    mode:'secondary_tool',provider:'lens',model:'fixture-vision',effort:null});
  assert.equal(saved.vision.route,'secondary_tool');assert.equal(saved.vision.provider,'lens');
  const applied=parse(runtime.configuration.read().text),mapping=applied.capability_mappings[applied.providers.lens.capability_mapping];
  assert.equal(mapping.image_input,true);assert.equal(mapping.structured_output,false);
  const image=join(demo.project,'pixel.png');
  await writeFile(image,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMwmdYEAAJOAU0NILKpAAAAAElFTkSuQmCC','base64'));
  await workbench.send(session,'Inspect the attached fixture.',{path:image,name:'pixel.png'});await ready();
  const vision=observed.find(wire=>wire.model==='fixture-vision');
  assert.ok(vision,'the dedicated image model actually receives the image');
  assert.equal(vision.text?.format,undefined,'no undeclared JSON mode is added to the request');
  assert.ok(vision.input.some(item=>item.content?.some(part=>part.type==='input_image')));
  assert.equal((await calls()).filter(args=>args[2]==='chat').length,1);
});
