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
  async function until(predicate){const signal=AbortSignal.timeout(30000);while(!predicate())await once(notice,'change',{signal});}
  const ready=()=>until(()=>workbench.runtime.ready);
  const calls=async()=> (await readFile(log,'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
  await workbench.switch(null);
  return {demo,workbench,ready,calls,until};
}

test('dedicated media toggles persist once and receive actual Native acknowledgements without restarting or sampling',options,async t=>{
  const roles=['image','speech','transcription'];
  const {workbench,calls}=await fixture(t,demoEvents,async demo=>{
    const config=parse(await readFile(demo.config,'utf8'));
    config.capability_mappings.media={...config.capability_mappings.fixture,text_input:false,image_input:false,streaming:false,
      tool_call:false,structured_output:false,image_generation:true,speech_generation:true,audio_transcription:true};
    config.agent_profiles.default.media=Object.fromEntries(roles.flatMap(role=>[
      [role+'_provider','primary'],[role+'_model','fixture-'+role],[role+'_capability_mapping','media']]));
    await writeFile(demo.config,stringify(config));
  });
  const runtime=workbench.runtime,session=runtime.session,acknowledgements=[],record=runtime.record.bind(runtime);
  runtime.record=(row,...args)=>{if(row.type==='model_reload')acknowledgements.push(row);return record(row,...args);};
  const expected={hosted_image_model:null,hosted_image_quality:null,...Object.fromEntries(roles.flatMap(role=>[
    [role+'_provider','primary'],[role+'_model','fixture-'+role],[role+'_capability_mapping','media']]))};
  for(const role of roles){
    for(const enabled of [false,true]){
      const current=await workbench.composer(session),before=acknowledgements.length;
      const edit={role,provider:enabled?'primary':null,...(enabled?{model:'fixture-'+role,capability_mapping:'media'}:{}),
        revision:current.revision,resourcesRevision:current.resourcesRevision};
      const saved=await workbench.composer(session,edit);
      assert.equal(saved.update.status,'applied');assert.equal(saved.pendingReopen,false);
      assert.equal(acknowledgements.length,before+1);
      for(const field of ['provider','model','capability_mapping'])expected[role+'_'+field]=enabled?
        field==='provider'?'primary':field==='model'?'fixture-'+role:'media':null;
      assert.equal(acknowledgements.at(-1).status,'applied');assert.deepEqual(acknowledgements.at(-1).media,expected);
      assert.equal(runtime.session,session);assert.equal(runtime.ready,true);assert.equal(runtime.state().requests.length,0);
    }
    const current=await workbench.composer(session),before=runtime.configuration.read(),count=acknowledgements.length;
    const repeated=await workbench.composer(session,{role,...current.media[role],revision:current.revision,resourcesRevision:current.resourcesRevision});
    assert.equal(repeated.revision,current.revision);assert.deepEqual(runtime.configuration.read(),before);
    assert.equal(acknowledgements.length,count,'an identical selection sends no Native reload');
  }
  assert.equal((await calls()).filter(args=>args[2]==='chat').length,1);
});

test('Hosted shared capability adoption receives Native acknowledgement without changing text selection or sampling',options,async t=>{
  const {demo,workbench,calls}=await fixture(t),runtime=workbench.runtime,session=runtime.session;
  const original=runtime.configuration.read(),before=runtime.state(),shared=parse(await readFile(demo.config,'utf8'));
  shared.capability_mappings.fixture.hosted_image_generation=true;
  shared.capability_mappings.fixture.context_window=1050000;
  shared.providers.primary.model='different-shared-text';
  const sharedText=stringify(shared);await writeFile(demo.config,sharedText);
  const acknowledgements=[],record=runtime.record.bind(runtime);
  runtime.record=(row,...args)=>{if(row.type==='model_reload')acknowledgements.push(row);return record(row,...args);};
  const current=await workbench.composer(session);
  assert.equal(current.media.hosted_image.availability,'shared');
  const selected=await workbench.composer(session,{role:'hosted_image',model:'fixture-picture',useSharedCapabilities:true,
    revision:current.revision,resourcesRevision:current.resourcesRevision});
  assert.equal(selected.update.status,'applied');assert.equal(selected.media.hosted_image.availability,'ready');
  assert.equal(acknowledgements.length,1);assert.equal(acknowledgements[0].media.hosted_image_model,'fixture-picture');
  assert.deepEqual(runtime.state().composer,before.composer);assert.deepEqual(runtime.state().messages,before.messages);
  assert.equal(runtime.state().requests.length,0);assert.equal(runtime.session,session);
  const config=parse(runtime.configuration.read().text),previous=parse(original.text),mapping=config.capability_mappings[config.providers.primary.capability_mapping];
  assert.deepEqual({...mapping},{...previous.capability_mappings.fixture,version:2,hosted_image_generation:true});
  assert.equal(await readFile(demo.config,'utf8'),sharedText);
  const repeated=await workbench.composer(session,{role:'hosted_image',model:'fixture-picture',useSharedCapabilities:true,
    revision:selected.revision,resourcesRevision:selected.resourcesRevision});
  assert.equal(repeated.revision,selected.revision);assert.equal(acknowledgements.length,1);
  assert.equal((await calls()).filter(args=>args[2]==='chat').length,1);
  assert.equal((await calls()).filter(args=>args[2]==='auth'&&args[3]==='select-model').length,0);
});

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
  const config=parse(current.text);config.runtime={...config.runtime,context_budget:{pressure_bps:8100}};
  await writeFile(current.path,stringify(config));
  const saved=runtime.configuration.read();
  await assert.rejects(runtime.reloadModels(session,saved.revision),/model|configuration|runtime/i);
  assert.equal(runtime.ready,true);assert.equal(runtime.appliedRevision,applied);
  assert.deepEqual(runtime.state().composer,before);
  assert.equal((await workbench.composer(session)).pendingReopen,true);
  await assert.rejects(runtime.send('/model reload '+current.path),/model picker/);
});

test('a queued model applies once at normal completion without another input or model request',options,async t=>{
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  let requests=0;
  const {workbench,ready,calls,until}=await fixture(t,async(wire,n)=>{requests++;if(n===1){entered.resolve();await release.promise;}return demoEvents(wire,n);});
  const runtime=workbench.runtime,session=runtime.session;
  t.after(()=>release.resolve());
  await workbench.send(session,'Read the field notes.');await entered.promise;
  const before=runtime.state().composer,settings=await workbench.composer(session);
  try {
    const queued=await workbench.composer(session,{revision:settings.revision,resourcesRevision:settings.resourcesRevision,provider:settings.provider,model:'fixture-alternate',effort:'high'});
    assert.equal(queued.queued,true);assert.equal(queued.update.status,'queued');assert.deepEqual(queued.applied.current,before);
    assert.deepEqual(runtime.state().composer,before);
  } finally {release.resolve();}
  await until(()=>workbench.state().configurationUpdate.status==='applied');
  assert.equal(requests,3,'only the original task samples; configuration application does not sample');
  assert.deepEqual(runtime.state().composer,{model:'fixture-alternate',effort:'high'});
  await workbench.send(session,'Continue with the selected model.');await ready();
  assert.deepEqual(runtime.state().composer,{model:'fixture-alternate',effort:'high'});
  assert.equal((await calls()).filter(args=>args[2]==='chat').length,1);
});

test('context selection changes at the next turn without restarting, dropping a draft or sampling on save',options,async t=>{
  const entered=Promise.withResolvers(),release=Promise.withResolvers(),requests=[];
  const {workbench,ready,calls,until}=await fixture(t,async(wire,n)=>{
    requests.push(wire.tools?.length?'primary':'select');
    if(n===1){entered.resolve();await release.promise;}
    return demoEvents(wire,n);
  });
  t.after(()=>release.resolve());
  const {session}=workbench.runtime;
  const toggle=value=>workbench.settings(session,{revision:workbench.state().configurationUpdate.revision,
    changes:[{path:['runtime','task_selection'],value}]});
  assert.equal(workbench.state().taskSelection,true);
  await assert.rejects(workbench.send(session,'/paste --task-selection'),/cannot be framed/);
  assert.deepEqual(requests,[]);
  await workbench.send(session,'Read notes.');await entered.promise;
  try {
    const saved=await toggle(false);
    assert.equal(saved.update.status,'queued');assert.equal(saved.update.taskSelection,false);
    assert.equal(workbench.state().taskSelection,true);
  } finally {release.resolve();}
  await until(()=>workbench.state().configurationUpdate.status==='applied');
  assert.equal(workbench.state().taskSelection,false);
  await workbench.send(session,'Read the next note.');await ready();
  assert.deepEqual(requests,['select','primary','primary','primary','primary']);
  assert.equal((await toggle(true)).applied.runtime.task_selection,true);
  await workbench.send(session,'Read the last note.');await ready();
  assert.deepEqual(requests.slice(5),['select','primary','primary']);
  assert.equal((await calls()).filter(args=>args[2]==='chat').length,1);
});

test('all Runtime hot settings are acknowledged and zero really removes the finite request limit',options,async t=>{
  let requests=0;
  const {workbench,ready,calls}=await fixture(t,(wire,n)=>{requests++;return demoEvents(wire,n);});
  const runtime=workbench.runtime,session=runtime.session;
  const change=async values=>workbench.settings(session,{revision:runtime.configuration.read().revision,
    changes:Object.entries(values).map(([key,value])=>({path:['runtime',key],value}))});
  const limited=await change({model_request_limit_per_turn:1,auto_compact:true,compaction_reasoning_effort:'high',task_selection_reasoning_effort:'low'});
  assert.equal(limited.update.status,'applied');assert.equal(limited.pendingReopen,false);
  assert.deepEqual(limited.applied.runtime,{model_request_limit_per_turn:1,auto_compact:true,task_selection:true,compaction_reasoning_effort:'high',task_selection_reasoning_effort:'low'});
  const unlimited=await change({model_request_limit_per_turn:0});
  assert.equal(unlimited.applied.runtime.model_request_limit_per_turn,0);assert.equal(requests,0);
  await workbench.send(session,'Read the field notes.');await ready();
  assert.equal(runtime.lastTurn,'completed');assert.equal(requests,3);
  assert.equal((await calls()).filter(args=>args[2]==='chat').length,1);
});

test('a stopped Turn rejects model and Runtime edits before either file is saved',options,async t=>{
  const {workbench,ready}=await fixture(t,demoEvents,async demo=>{
    const config=parse(await readFile(demo.config,'utf8'));config.runtime={model_request_limit_per_turn:2};await writeFile(demo.config,stringify(config));
  });
  const runtime=workbench.runtime,session=runtime.session;
  await workbench.send(session,'Read the field notes.');await ready();assert.equal(runtime.lastTurn,'stopped');
  const before=runtime.configuration.read(),settings=await workbench.composer(session),requests=runtime.state().requests.length;
  await assert.rejects(workbench.composer(session,{revision:settings.revision,resourcesRevision:settings.resourcesRevision,
    provider:settings.provider,model:'fixture-alternate',effort:'high'}),/did not complete normally/);
  await assert.rejects(workbench.settings(session,{revision:before.revision,changes:[{path:['runtime','model_request_limit_per_turn'],value:0}]}),/did not complete normally/);
  assert.deepEqual(runtime.configuration.read(),before);assert.equal(runtime.state().requests.length,requests);
  assert.deepEqual(runtime.state().composer,{model:'fixture-text',effort:null});
  const resource=await workbench.settings(session,{revision:workbench.sharedResources.read().revision,
    changes:[{path:['providers','primary','api_key'],value:'updated-offline-fixture-key'}]},'resources');
  assert.equal(resource.resourcesSaved,true);assert.equal(resource.update.status,'rejected');
  assert.match(resource.update.message,/Shared resources were saved/);
  assert.deepEqual(runtime.configuration.read(),before,'the shared library save does not refresh the stopped Session');
  const reopen=await workbench.settings(session,{revision:before.revision,changes:[{path:['runtime','context_budget','pressure_bps'],value:8100}]});
  assert.equal(reopen.update.status,'pending_reopen');assert.equal(reopen.pendingReopen,true);
  assert.equal(runtime.lastTurn,'stopped');assert.equal(runtime.state().requests.length,requests,'unsupported settings still require explicit reopen and never recover the Turn automatically');
});

test('a queued update is rejected when its Turn stops and same-session navigation does not recover it',options,async t=>{
  const entered=Promise.withResolvers(),release=Promise.withResolvers();t.after(()=>release.resolve());
  let requests=0,reloads=0;
  const {workbench,until,calls}=await fixture(t,async(wire,n)=>{requests++;if(n===1){entered.resolve();await release.promise;}return demoEvents(wire,n);},async demo=>{
    const config=parse(await readFile(demo.config,'utf8'));config.runtime={model_request_limit_per_turn:2};await writeFile(demo.config,stringify(config));
  });
  const runtime=workbench.runtime,session=runtime.session,reload=runtime.reloadModels.bind(runtime);
  runtime.reloadModels=(...args)=>{reloads++;return reload(...args);};
  await workbench.send(session,'Read the field notes.');await entered.promise;
  const settings=await workbench.composer(session);
  await workbench.composer(session,{revision:settings.revision,resourcesRevision:settings.resourcesRevision,provider:settings.provider,model:'fixture-alternate',effort:'high'});
  release.resolve();await until(()=>runtime.ready&&workbench.state().configurationUpdate.status==='rejected');
  assert.equal(runtime.lastTurn,'stopped');assert.equal(reloads,0);assert.equal(requests,2);
  assert.equal((await workbench.composer(session)).current.model,'fixture-alternate');
  assert.equal((await workbench.composer(session)).applied.current.model,'fixture-text');
  await workbench.switch(session);
  assert.equal(workbench.state().configurationUpdate.status,'rejected');assert.equal(requests,2);
  await assert.rejects(workbench.send(session,'Do not send this task.'),/not applied/);
  assert.equal((await calls()).filter(args=>args[2]==='chat').length,1);
});

test('context recovery saves the next model for explicit reopen without a rejected live reload',options,async t=>{
  let requests=0;
  const {workbench,ready}=await fixture(t,(wire,n)=>{
    requests++;
    if(!wire.tools?.length)return demoEvents(wire,n);
    return [{type:'response.failed',response:{id:'capacity',error:{code:'context_length_exceeded',message:'Context full.'}}}];
  });
  const runtime=workbench.runtime,session=runtime.session;
  await workbench.send(session,'Review the notes.');await ready();
  assert.equal(runtime.recovery,'resume');
  await workbench.send(session,'/resume');await ready();
  assert.equal(runtime.recovery,'context');
  const settings=await workbench.composer(session);
  const saved=await workbench.composer(session,{revision:settings.revision,resourcesRevision:settings.resourcesRevision,
    provider:settings.provider,model:'fixture-alternate',effort:'high'});
  assert.equal(saved.update.status,'pending_reopen');
  assert.equal(saved.applied.current.model,'fixture-text');
  await workbench.switch(session,true,saved.revision);
  assert.equal(runtime.state().composer.model,'fixture-alternate');
  assert.equal(requests,2,'reopening does not replay the stopped task');
});

test('an external edit invalidates a queued revision without silently applying or retrying it',options,async t=>{
  const entered=Promise.withResolvers(),release=Promise.withResolvers();t.after(()=>release.resolve());
  const {workbench,until}=await fixture(t,async(wire,n)=>{if(n===1){entered.resolve();await release.promise;}return demoEvents(wire,n);});
  const runtime=workbench.runtime,session=runtime.session;
  await workbench.send(session,'Read the field notes.');await entered.promise;
  const settings=await workbench.composer(session);
  const queued=await workbench.composer(session,{revision:settings.revision,resourcesRevision:settings.resourcesRevision,provider:settings.provider,model:'fixture-alternate',effort:'high'});
  const saved=runtime.configuration.read();await writeFile(saved.path,saved.text+'\n# external edit\n');
  release.resolve();await until(()=>workbench.state().configurationUpdate.message.includes('Previous update:')&&runtime.ready);
  const current=await workbench.composer(session);
  assert.notEqual(current.update.revision,queued.revision);assert.equal(current.update.revision,runtime.configuration.read().revision);
  assert.equal(current.pendingReopen,true);assert.match(current.update.message,/Previous update:.*changed/);
  assert.equal(current.applied.current.model,'fixture-text');assert.equal(runtime.lastTurn,'completed');
  await assert.rejects(workbench.send(session,'Do not send this task.'),/not applied/);
  const failed=runtime.configuration.read();await writeFile(failed.path,failed.text+'\n# edited after failure\n');
  const updated=await workbench.composer(session);
  assert.equal(updated.update.status,'pending_reopen');assert.equal(updated.pendingReopen,true);
  assert.equal(updated.update.revision,runtime.configuration.read().revision);assert.match(updated.update.message,/Previous update:/);
});

test('shared connection saves refresh only the selected Session and retain its chosen model and mapping',options,async t=>{
  let firstRequests=0,secondRequests=0;
  const {workbench,ready}=await fixture(t,(wire,n)=>{firstRequests++;return demoEvents(wire,n);});
  const second=await startDemo(binary,{events:(wire,n)=>{secondRequests++;return demoEvents(wire,n);}});t.after(()=>second.close());
  const runtime=workbench.runtime,old=runtime.configuration.read();await workbench.switch(null);
  const session=runtime.session,choices=await workbench.composer(session);
  await workbench.composer(session,{revision:choices.revision,resourcesRevision:choices.resourcesRevision,provider:choices.provider,model:'fixture-alternate',effort:'high'});
  const before=parse(runtime.configuration.read().text),shared=workbench.sharedResources.read(),other=parse(await readFile(second.config,'utf8'));
  const saved=await workbench.settings(session,{revision:shared.revision,changes:[
    {path:['providers','primary','base_url'],value:other.providers.primary.base_url},
    {path:['providers','primary','api_key'],value:'new-offline-fixture-key'},
  ]},'resources');
  assert.equal(saved.resourcesSaved,true);assert.equal(saved.update.status,'applied');
  const after=parse(runtime.configuration.read().text);
  assert.equal(after.providers.primary.model,'fixture-alternate');assert.equal(after.providers.primary.capability_mapping,before.providers.primary.capability_mapping);
  assert.deepEqual(after.capability_mappings,before.capability_mappings);
  assert.equal(await readFile(old.path,'utf8'),old.text,'another Session is not refreshed');
  assert.equal(firstRequests+secondRequests,0,'connection refresh does not sample');
  await workbench.send(session,'Read the field notes.');await ready();assert.equal(firstRequests,0);assert.equal(secondRequests,3);
});

test('MCP settings start discovery and remove the active connection through the same process hot update',options,async t=>{
  const {demo,workbench,calls}=await fixture(t),runtime=workbench.runtime,session=runtime.session;
  const peer=join(demo.root,'mcp-peer.mjs'),log=join(demo.root,'mcp-peer.jsonl');
  await writeFile(peer,`import {appendFileSync} from 'node:fs';
import {createInterface} from 'node:readline';
for await (const line of createInterface({input:process.stdin})) {
  const {method,id}=JSON.parse(line);
  appendFileSync(${JSON.stringify(log)},JSON.stringify({method,pid:process.pid})+'\\n');
  if(id===undefined)continue;
  const result=method==='initialize'?{protocolVersion:'2025-11-25',capabilities:{tools:{}}}:{tools:[{name:'fixture.ping',description:'Return a fixture response.',inputSchema:{type:'object',properties:{}}}]};
  console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
}`);
  const added=await workbench.settings(session,{revision:runtime.configuration.read().revision,changes:[
    {path:['mcp_servers','fixture'],value:{}},
    {path:['mcp_servers','fixture','command'],value:process.execPath},
    {path:['mcp_servers','fixture','args'],value:[peer]},
    {path:['mcp_servers','fixture','protocol_version'],value:'2025-11-25'},
  ]});
  assert.equal(added.update.status,'applied');assert.equal(added.pendingReopen,false);
  assert.deepEqual(workbench.mcpServers(session).servers,[{name:'fixture',scope:'session',active:{
    name:'fixture',version:0,enabled:true,transport:'stdio',protocol:'2025-11-25',connection:'ready',tools:1,
  }}]);
  const observed=(await readFile(log,'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(observed.map(row=>row.method),['initialize','notifications/initialized','tools/list']);
  process.kill(observed[0].pid,0);
  const removed=await workbench.settings(session,{revision:added.revision,changes:[{path:['mcp_servers','fixture'],value:null}]});
  assert.equal(removed.update.status,'applied');assert.equal(runtime.session,session);assert.equal(runtime.state().requests.length,0);
  assert.deepEqual(workbench.mcpServers(session).servers,[]);
  assert.deepEqual((await readFile(log,'utf8')).trim().split('\n').map(JSON.parse),observed,'the removed server is not discovered again');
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
