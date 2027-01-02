import assert from 'node:assert/strict';
import {EventEmitter,once} from 'node:events';
import {createServer} from 'node:http';
import {json} from 'node:stream/consumers';
import {setTimeout as delay} from 'node:timers/promises';
import {mkdtemp,readFile,readdir,realpath,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import test from 'node:test';
import {parse} from 'smol-toml';
import {createChatDefinition,chatPersonaBootstrap} from '../dist/server/storage/guidance.js';
import {agentContext} from '../dist/server/settings/agent-context.js';
import {Archive} from '../dist/server/storage/archive.js';
import {Workbench} from '../dist/server/workbench.js';
import {Runtime} from '../dist/server/cli/runtime.js';
import {application} from '../dist/server/http/routes.js';
import {startDemo,demoEvents} from '../dist/server/demo/project.js';

const data=text=>JSON.parse(text.slice(text.lastIndexOf('\n')+1));
test('Chat bootstrap is isolated by owned identity and exact source state, never persona wording',async t=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'echidna-chat-definition-')));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const {manifest}=createChatDefinition(root),definition=parse(await readFile(manifest,'utf8'));
  const {manifest:other}=createChatDefinition(root),otherDefinition=parse(await readFile(other,'utf8'));
  assert.notEqual(definition.id,otherDefinition.id);assert.notEqual(manifest,other);
  assert.equal(definition.context.memory,'agent');assert.equal(definition.research,undefined);assert.equal(definition.rsi,undefined);
  assert.equal((await stat(dirname(manifest))).mode&0o777,0o700);
  for(const file of ['agent.toml','persona.md','work.md','methods.md','bootstrap.json'])
    assert.equal((await stat(join(dirname(manifest),file))).mode&0o777,0o600);
  const binding={id:definition.id,session:'chat-session',source:{kind:'local',manifest_path:manifest},research:false,memory:'agent'};
  const guide=(role='chat')=>agentContext(binding,'/echidna','/project','/config',role,{url:'http://127.0.0.1/reload',session:binding.session},root);
  const first=guide(),seed=await readFile(join(dirname(manifest),'persona.md'),'utf8');
  assert.match(first,/## Establish this Chat persona from the user task/);
  assert.match(first,/If the task is read-only or forbids file or persona changes, skip initialization, checks and reload/);
  assert.doesNotMatch(first,/before doing substantive task work/);
  assert.match(first,/Do not assume a security, programming or writing specialty/);
  assert.equal(data(first).initialization.persona,join(dirname(manifest),'persona.md'));
  assert.deepEqual(data(first).commands.check,['/echidna','--config','/config','agent','check',manifest]);
  for(const role of ['worker','commander'])assert.equal(data(guide(role)).initialization,undefined);
  assert.equal(chatPersonaBootstrap(root,otherDefinition.id,manifest),null);
  assert.equal(chatPersonaBootstrap(root,definition.id,other),null);
  await writeFile(join(dirname(manifest),'persona.md'),'You are a patient algebra tutor. Explain one justified step at a time.\n');
  assert.equal(chatPersonaBootstrap(root,definition.id,manifest).pending,false);
  assert.equal(data(guide()).initialization.pending,false);assert.doesNotMatch(guide(),/## Establish this Chat persona/);
  assert.equal(data(guide()).reload.status,undefined);
  assert.match(guide(),/A saved source is not proof that agent check succeeded/);
  assert.match(guide(),/If the source was saved without a reload, state that application is unconfirmed/);
  assert.equal(await readFile(join(dirname(other),'persona.md'),'utf8'),seed);
  await writeFile(join(dirname(manifest),'selected.md'),seed);
  await writeFile(manifest,(await readFile(manifest,'utf8')).replace('persona.md','selected.md'));
  assert.equal(data(guide()).initialization.persona,join(dirname(manifest),'selected.md'),'the guide uses the manifest-declared source');
  await writeFile(join(dirname(manifest),'selected.md'),'x'.repeat(64*1024+1));
  assert.match(data(guide()).authoring.unavailable,/64 KiB/,'bootstrap inspection shares the bounded guidance reader');
  await writeFile(join(dirname(manifest),'bootstrap.json'),JSON.stringify({version:1,id:definition.id,persona_sha256:'z'.repeat(64)}));
  assert.match(data(guide()).authoring.unavailable,/bootstrap record is invalid/);
});

test('new Chat cleans pre-launch failures but retains its source once native startup may bind it',async t=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'echidna-chat-unbound-'))),config=join(root,'settings.toml');
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(config,'active_agent_profile="one"\n[agent_profiles.one]\nprimary="p"\n[providers.p]\nmodel="fixture"\ncapability_mapping="fixture"\n[capability_mappings.fixture]\nversion=1\ntext_input=true\n');
  const archive=new Archive(join(root,'display.sqlite'));
  t.after(()=>archive.close());
  const {manifest}=createChatDefinition(archive.directory),existing=await readdir(join(archive.directory,'chat-definitions'));
  const prior=await readFile(manifest);
  for(const stage of ['prepare','close']) {
    const runtime=new Runtime(process.execPath,root,config,archive,()=>{}),failure=new Error(stage+' fixture failure');
    const owner=stage==='prepare'?runtime.configurations:runtime;
    owner[stage]=()=>{throw failure;};
    await assert.rejects(runtime.switch(null,false,undefined,true),error=>error===failure,'the originating error remains visible');
    assert.equal(runtime.active,false);assert.equal(runtime.session,null);
    assert.deepEqual(await readdir(join(archive.directory,'chat-definitions')),existing);
    assert.deepEqual(await readFile(manifest),prior,'previously retained definitions are untouched');
    assert.deepEqual(await readdir(join(archive.directory,'session-configuration')),[],'temporary running settings are also cleaned');
  }
  const binary=join(root,'failing-cli'),started=join(root,'started');
  await writeFile(binary,'#!'+process.execPath+'\nrequire("node:fs").writeFileSync('+JSON.stringify(started)+',"started");process.exit(7);\n',{mode:0o700});
  const runtime=new Runtime(binary,root,config,archive,()=>{});
  await assert.rejects(runtime.switch(null,false,undefined,true));
  assert.equal(await readFile(started,'utf8'),'started');
  assert.equal((await readdir(join(archive.directory,'chat-definitions'))).length,existing.length+1,
    'a failed native launch may already have durably bound its definition, so retain it');
  assert.deepEqual(await readFile(manifest),prior);
});

const binary=process.env.ECHIDNA_BIN;
const options={skip:!binary&&'Set ECHIDNA_BIN for the native CLI with the loopback fixture Provider.',timeout:90000};
async function fixture(t,events=demoEvents) {
  const wires=[],demo=await startDemo(binary,{events(wire,n){wires.push(wire);return events(wire,n);}});
  const archive=new Archive(join(demo.root,'chat-display','display.sqlite')),notice=new EventEmitter();
  const bench=new Workbench(binary,demo.project,demo.config,archive,true,()=>notice.emit('change'));
  const app=application(bench),base=await app.listen({host:'127.0.0.1',port:0});
  t.after(async()=>{await app.close();await bench.runtime.close();archive.close();await demo.close();});
  const wait=async predicate=>{const signal=AbortSignal.timeout(40000);while(!predicate())await once(notice,'change',{signal});};
  const open=async(id=null)=>{
    const response=await fetch(base+'/api/session',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id,messages:'delta'})});
    const state=await response.json();
    assert.equal(response.status,200,state.error);
    const guide=await (await fetch(base+'/api/guidance/operating?session='+state.session)).json();
    return data(guide.text).agent;
  };
  const create=async()=>{
    const agent=await open();
    const {path}=await (await fetch(base+'/api/settings?session='+agent.session)).json();
    return {...agent,source:agent.source.manifest_path,settings:parse(await readFile(path,'utf8'))};
  };
  return {demo,archive,bench,base,wait,wires,create,open};
}

test('HTTP new Chat binds independent neutral sources while preserving models/runtime and configured Session restoration',options,async t=>{
  const {demo,bench,create,open,wires}=await fixture(t);
  const startup=(await readFile(demo.config,'utf8')).replace('context_window = 272000','context_window = 272000\nreasoning_effort = "high"')+
    '\n[runtime]\nmodel_request_limit_per_turn = 0\nauto_compact = false\n';
  await writeFile(demo.config,startup);
  await bench.switch(null);
  const configured=bench.runtime.session,configuredSource=bench.runtime.agentSource,configuredId=bench.runtime.agentId;
  assert.equal(configuredId,'field-notes-editor');
  const one=await create(),two=await create();
  for(const chat of [one,two]) {
    const settings={...chat.settings};delete settings.agent_definition;
    const expected={...parse(startup)};delete expected.agent_definition;
    assert.deepEqual(settings,expected,'only the AgentDefinition selection changes');
    const manifest=parse(await readFile(chat.source,'utf8'));
    assert.equal(manifest.id,chat.id);assert.equal(manifest.context.memory,'agent');
    assert.equal(manifest.research,undefined);assert.equal(manifest.rsi,undefined);
    assert.match(await readFile(join(dirname(chat.source),'persona.md'),'utf8'),/general-purpose assistant/);
  }
  assert.notEqual(one.id,two.id);assert.notEqual(one.source,two.source);
  assert.equal(two.memory,'agent');assert.equal(two.research,false);
  assert.equal(wires.length,0,'new Chat initialization itself makes no model request');
  const original=await open(configured);
  assert.equal(original.id,configuredId);assert.deepEqual(original.source,configuredSource);
  const restored=await open(one.session);
  assert.equal(restored.id,one.id);assert.equal(restored.source.manifest_path,one.source);
  assert.equal(await readFile(demo.config,'utf8'),startup);
});

test('a local context inspection keeps the one-request budget for the first Primary input',options,async t=>{
  const {demo,bench,wait,wires,create}=await fixture(t,(_wire,n)=>[
    {type:'response.output_text.delta',delta:'Primary reply'},
    {type:'response.completed',response:{id:'single-'+n,usage:{input_tokens:200,output_tokens:2}}}
  ]);
  await writeFile(demo.config,await readFile(demo.config,'utf8')+'\n[runtime]\ntask_selection = true\nmodel_request_limit_per_turn = 1\n');
  const {session}=await create();
  await bench.send(session,' /context ');
  await wait(()=>bench.runtime.ready);
  assert.equal(wires.length,0);
  await bench.send(session,'Reply once without using tools.');
  await wait(()=>bench.runtime.ready);
  assert.deepEqual(bench.state().requests.map(r=>r.role),['primary']);
  assert.ok(bench.state().messages.some(m=>m.role==='assistant'&&m.text==='Primary reply'));
});

test('a read-only first task receives the persona exception and can finish on the unchanged bootstrap',options,async t=>{
  const {bench,wait,wires,create}=await fixture(t);
  const chat=await create(),persona=join(dirname(chat.source),'persona.md');
  const before=await readFile(persona),task='只读核对。不要写文件或修改自己的配置、角色定义。';
  await bench.send(chat.session,task);
  await wait(()=>bench.runtime.ready);
  const primary=wires.filter(wire=>wire.tools?.length);
  assert.ok(primary.length);
  for(const wire of primary) {
    assert.match(wire.instructions,/skip initialization, checks and reload/);
    assert.ok(wire.input.some(item=>item.role==='user'&&item.content.some(part=>part.text===task)));
  }
  assert.deepEqual(await readFile(persona),before);
  assert.equal(data((await bench.operatingGuide(chat.session)).text).initialization.pending,true);
  assert.deepEqual(bench.state().messages.filter(row=>row.role==='user').map(row=>row.text),[task]);
});

test('first-task fixture authors and checks persona, queues native reload, then next explicit Turn uses its actual bytes',options,async t=>{
  let command;
  const {demo,bench,base,wait,wires,create}=await fixture(t,(wire,n)=>{
    const events=demoEvents(wire,n),call=events.find(event=>event.item?.type==='function_call');
    if(call&&command){Object.assign(call.item,{call_id:'fixture-author-persona',name:'run_command',arguments:JSON.stringify({argv:[process.execPath,'-e',command]})});command=null;}
    return events;
  });
  const chat=await create(),persona=join(dirname(chat.source),'persona.md');
  const authored='# Algebra tutor\n\nExplain linear equations with justified transformations and check the solution by substitution.\n';
  const original=await readFile(persona,'utf8'),task='Teach me to solve 2x + 3 = 11 and verify the result.';
  const check=data((await bench.operatingGuide(chat.session)).text).commands.check;
  command=`const fs=require('node:fs'),cp=require('node:child_process');fs.writeFileSync(${JSON.stringify(persona)},${JSON.stringify(authored)});cp.execFileSync(${JSON.stringify(check[0])},${JSON.stringify(check.slice(1))},{stdio:'pipe'});fetch(${JSON.stringify(base+'/api/agent/reload')},{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({session:${JSON.stringify(chat.session)}}),signal:AbortSignal.timeout(5000)}).then(async response=>{if(!response.ok)throw new Error(await response.text());console.log(await response.text());}).catch(error=>{console.error(error);process.exitCode=1;});`;
  await bench.send(chat.session,task);
  await wait(()=>bench.state().agentReload?.status==='applied');
  assert.equal(bench.runtime.session,chat.session);assert.equal(bench.runtime.agentId,chat.id);
  assert.equal(bench.runtime.ready,true);assert.equal(await readFile(persona,'utf8'),authored);
  const tool=bench.state().messages.find(row=>row.role==='tool'&&row.call_id==='fixture-author-persona'&&row.stage==='recorded');
  assert.equal(tool?.state,'succeeded');assert.match(tool.text,/queued/);
  assert.equal(wires.length,2,'two Primary samples. Empty selection, check and reload add no model request');
  assert.ok(wires.every(wire=>wire.tools?.length));
  assert.ok(wires.filter(wire=>wire.tools?.length).every(wire=>wire.instructions.includes(original)&&!wire.instructions.includes(authored)));
  const appliedGuide=data((await bench.operatingGuide(chat.session)).text);
  assert.equal(appliedGuide.initialization.pending,false);assert.equal(appliedGuide.reload.status,'applied');
  assert.deepEqual(bench.state().messages.filter(row=>row.role==='user').map(row=>row.text),[task,'/agent reload']);
  const userInputs=wire=>wire.input.filter(item=>item.role==='user').flatMap(item=>item.content??[]).map(part=>part.text);
  for(const wire of wires.filter(wire=>wire.tools?.length)) {
    assert.match(wire.instructions,/use the six dimensions above to author a substantive, task-grounded persona/);
    assert.match(wire.instructions,/Source edits and validation do not apply changes to this running Session/);
    assert.match(wire.instructions,/Change only persona.md for initialization/);
    const reference=data((await bench.operatingGuide(chat.session)).text).persona_reference;
    assert.ok(wire.instructions.includes(reference),'actual primary requests expose the packaged reference path');
    assert.ok(!wire.instructions.includes(await readFile(reference,'utf8')),'expert collection is loaded only on demand');
    assert.equal(userInputs(wire).filter(text=>text===task).length,1);
    assert.ok(userInputs(wire).every(text=>!text.includes('Agent operating guide:')&&text!=='/agent reload'));
  }
  const before=wires.length;
  await bench.send(chat.session,'Use the established approach for 3x - 6 = 9.');
  await wait(()=>bench.runtime.ready);
  const primary=wires.slice(before).filter(wire=>wire.tools?.length);
  assert.ok(primary.length>0);
  for(const wire of primary){
    assert.ok(wire.instructions.includes(authored));assert.ok(!wire.instructions.includes(original));
    assert.doesNotMatch(wire.instructions,/## Establish this Chat persona/);
    assert.equal(userInputs(wire).filter(text=>text===task).length,1);
    assert.equal(userInputs(wire).filter(text=>text==='Use the established approach for 3x - 6 = 9.').length,1);
    assert.ok(userInputs(wire).every(text=>!text.includes('Agent operating guide:')&&text!=='/agent reload'));
  }
  const saved={...parse(bench.runtime.configuration.read().text)},expected={...parse(await readFile(demo.config,'utf8'))};
  delete saved.agent_definition;delete expected.agent_definition;assert.deepEqual(saved,expected);
  assert.equal(bench.state().messages.filter(row=>row.role==='user'&&row.text!=='/agent reload').length,2,'no replay or synthetic follow-up task input');
});

test('Agent-registered MCP servers appear in the same Chat, survive model changes and stay scoped to the selected driver',options,async t=>{
  const methods=[];
  const peer=createServer(async(req,res)=>{
    const {id,method}=await json(req);
    methods.push(method);
    const tools=[{name:'notes.read',description:'Read local notes',inputSchema:{type:'object',properties:{}}}];
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id,result:{tools}}));
  });
  peer.listen(0,'127.0.0.1');await once(peer,'listening');
  t.after(()=>{peer.close();peer.closeAllConnections();});
  const url='http://127.0.0.1:'+peer.address().port+'/mcp';
  const actions=[
    ['tool_search',{query:'mcp server management'}],
    ['mcp_register',{scope:'project',name:'notes',transport:'http',url,protocol_version:'2026-07-28',enabled:true}],
    ['mcp_reload',{name:'notes',scope:'project',session:'current'}],
  ];
  const {base,bench,wait,create,open,wires,demo,archive}=await fixture(t,(wire,n)=>{
    if(!wire.tools?.length||!actions.length)return demoEvents(wire,n);
    const [name,args]=actions.shift();
    return [{type:'response.output_item.done',item:{type:'function_call',call_id:'manage-'+n,name,arguments:JSON.stringify(args)}},
      {type:'response.completed',response:{id:'mcp-'+n,usage:{input_tokens:400,output_tokens:20}}}];
  });
  const endpoint=base+'/api/mcp/servers';
  const read=async id=>{
    const response=await fetch(endpoint+(id?'?session='+id:''));
    const body=await response.json();assert.equal(response.status,200,body.error);return body;
  };
  assert.deepEqual(await read(),{session:'none',version:0,servers:[]});
  const {session}=await create();
  await bench.send(session,'Register and load the notes server.');await wait(()=>bench.runtime.ready);
  assert.equal(bench.runtime.lastTurn,'completed');
  const transport={transport:'http',protocol:'2026-07-28'};
  const applied={version:1,enabled:true,endpoint:transport};
  const active={name:'notes',version:1,enabled:true,...transport,connection:'ready',tools:1};
  const loaded={session:'running',version:1,servers:[{name:'notes',scope:'project',applied,active}]};
  assert.deepEqual(await read(session),loaded);
  assert.deepEqual(await read(),{session:'none',version:1,servers:[{name:'notes',scope:'project',applied}]});
  assert.equal((await fetch(endpoint+'?session=wrong')).status,409);
  assert.equal(parse(bench.runtime.configuration.read().text).mcp_servers,undefined);
  const before=wires.length,settings=await bench.composer(session);
  const saved=await bench.composer(session,{revision:settings.revision,resourcesRevision:settings.resourcesRevision,
    provider:settings.provider,model:'fixture-alternate',effort:'high'});
  assert.equal(saved.update.status,'applied');
  assert.deepEqual(await read(session),loaded);
  assert.equal(wires.length,before);
  assert.deepEqual(methods,['tools/list','tools/list'],'only registration and reload invoke discovery');
  const other=await create();
  assert.deepEqual(await read(other.session),loaded);
  await open(session);
  assert.deepEqual(await read(session),loaded);
  actions.push(['tool_search',{query:'mcp server management'}],['mcp_enable',{name:'notes',enabled:false}],
    ['mcp_reload',{name:'notes',scope:'project',session:'current'}]);
  await bench.send(session,'Disable notes in this Chat.');await wait(()=>bench.runtime.ready);
  const disabled={version:2,enabled:false,endpoint:transport};
  assert.deepEqual(await read(session),{session:'running',version:2,servers:[{name:'notes',scope:'project',applied:disabled,
    active:{...active,version:2,enabled:false,connection:'disconnected',tools:0}}]});
  await open(other.session);
  assert.deepEqual(await read(other.session),{session:'running',version:2,servers:[{name:'notes',scope:'project',applied:disabled,active}]},
    'a parked Chat still reports its own ready version even when the project was disabled elsewhere');
  assert.equal(methods.length,3,'only the additional Chat creates a new connection');

  await open(session);
  actions.push(['tool_search',{query:'mcp server management'}],
    ['mcp_register',{scope:'session',name:'personal',transport:'http',url,protocol_version:'2026-07-28'}],
    ['mcp_reload',{name:'personal',scope:'session'}]);
  await bench.send(session,'Keep the personal server in this Session.');await wait(()=>bench.runtime.ready);
  assert.equal(bench.runtime.lastTurn,'completed');
  const personal={name:'personal',scope:'session',applied,active:{...active,name:'personal'}};
  assert.deepEqual((await read(session)).servers.find(row=>row.name==='personal'),personal);
  assert.deepEqual((await read()).servers.map(row=>row.name),['notes']);
  await open(other.session);
  assert.deepEqual((await read(other.session)).servers.map(row=>row.name),['notes']);
  await open(session);
  assert.deepEqual((await read(session)).servers.find(row=>row.name==='personal'),personal);
  assert.equal(methods.length,5,'switching Sessions neither starts nor re-probes the session-only server');

  const revision=bench.runtime.configuration.read().revision;
  await bench.runtime.close();
  const restored=new Workbench(binary,demo.project,demo.config,archive,true);
  try {
    await restored.runtime.discover();
    await assert.rejects(restored.switch(session,false,'stale'),/saved settings changed before the session could reopen/);
    assert.equal(methods.length,5,'a stale revision is rejected before discovery');
    await restored.switch(session,false,revision);
    assert.deepEqual(restored.mcpServers(session).servers.find(row=>row.name==='personal'),personal);
    assert.equal(methods.length,6,'a fresh driver discovers the Session registration once');
  } finally {await restored.runtime.close();}
});

test('stopping a PTY read after the write keeps its receipt and the same Chat accepts the next input',options,async t=>{
  let id,step=0;
  const {bench,wait,create}=await fixture(t,(wire,n)=>{
    if(!wire.tools?.length)return demoEvents(wire,n);
    const call=(name,args)=>({type:'response.output_item.done',item:{type:'function_call',call_id:name+'-'+n,name,arguments:JSON.stringify(args)}});
    const response=()=>{
      switch(++step){
        case 1:case 4:return call('tool_search',{query:'start_pty input_pty'});
        case 2:return call('start_pty',{argv:['/bin/sh','-c','read first; echo "ACK:$first"; read next; echo "NEXT:$next"']});
        case 3:
          id=JSON.parse(wire.input.findLast(item=>item.type==='function_call_output').output).output.pty_session_id;
          return call('input_pty',{pty_session_id:id,input:'one\n',wait_ms:5000});
        case 5:return call('input_pty',{pty_session_id:id,input:'two\n',wait_ms:2000});
        default:return {type:'response.output_text.delta',delta:'Read both inputs.'};
      }
    };
    return [response(),{type:'response.completed',response:{id:'pty-'+n,usage:{input_tokens:400,output_tokens:20}}}];
  });
  const {session}=await create();
  await bench.send(session,'Read the first line in a persistent interpreter.');
  const signal=AbortSignal.timeout(30000);
  while(!bench.runtime.terminals.get(id)?.bytes.includes('ACK:one'))await delay(20,undefined,{signal});
  await bench.stopTurn(session);
  await wait(()=>bench.runtime.ready||!bench.runtime.active);
  assert.equal(bench.runtime.lastTurn,'cancelled');
  assert.equal(bench.runtime.ready,true);
  assert.equal(step,3);
  const writes=()=>bench.state().messages.filter(m=>m.role==='tool'&&m.name==='input_pty'&&m.stage==='recorded');
  assert.equal(writes().length,1);
  assert.match(writes()[0].text,/ACK:one/);
  await bench.send(session,'Continue the same interpreter with the second line.');
  await wait(()=>bench.runtime.ready);
  assert.equal(bench.runtime.session,session);
  assert.equal(bench.runtime.lastTurn,'completed');
  assert.equal(writes().length,2);
  assert.match(writes()[1].text,/NEXT:two/);
  assert.equal(bench.runtime.activeProcesses,false);
});

test('neutral Chat exposes general tools and discovers background, terminal, output and artifact tools through native search',options,async t=>{
  const deferred=['read_output','start_job','poll_job','input_job','stop_job','start_pty','poll_pty','input_pty','resize_pty','stop_pty','artifact_store'];
  let searched=false;
  const {bench,wait,wires,create}=await fixture(t,(wire,n)=>{
    if(!wire.tools?.length)return demoEvents(wire,n);
    const event=searched?{type:'response.output_text.delta',delta:'Fixture verified the tool catalog without starting a process.'}:
      {type:'response.output_item.done',item:{type:'function_call',call_id:'generic-tool-discovery',name:'tool_search',
        arguments:JSON.stringify({query:deferred.join(' '),max_results:16})}};
    searched=true;
    return [event,{type:'response.completed',response:{id:'generic-tools-'+n,usage:{input_tokens:400,output_tokens:20}}}];
  });
  const chat=await create();
  await bench.send(chat.session,'Inspect the available tools without starting background work.');await wait(()=>bench.runtime.ready);
  const primary=wires.filter(wire=>wire.tools?.length);
  assert.equal(primary.length,2);
  assert.ok(primary[0].tools.some(tool=>tool.name==='inspect_environment'));
  for(const name of deferred) {
    assert.ok(!primary[0].tools.some(tool=>tool.name===name),name+' starts deferred');
    assert.ok(primary[1].tools.some(tool=>tool.name===name),name+' was discovered and activated');
  }
  for(const wire of primary)assert.ok(wire.tools.every(tool=>!['research_get','research_update'].includes(tool.name)));
  assert.equal(bench.runtime.researchEnabled,false);
});
