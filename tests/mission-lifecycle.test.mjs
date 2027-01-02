import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';
import {parse,stringify} from 'smol-toml';
import {Archive} from '../dist/server/storage/archive.js';
import {startDemo,demoEvents} from '../dist/server/demo/project.js';
import {ModelReloadRejected} from '../dist/server/cli/runtime.js';
import {Workbench} from '../dist/server/workbench.js';
import {MissionControl} from '../dist/server/mission/controller.js';

const binary=process.env.ECHIDNA_BIN;
const options={skip:!binary&&'Set ECHIDNA_BIN for offline native lifecycle verification',timeout:120000};
const response=number=>[{type:'response.output_text.delta',delta:'The isolated lifecycle fixture completed.'},
  {type:'response.completed',response:{id:'lifecycle-'+number,usage:{input_tokens:300,output_tokens:12}}}];

async function fixture(t,primary=async number=>response(number),configure=async()=>{}) {
  let requests=0;
  const demo=await startDemo(binary,{events:(wire,number)=>{
    requests++;
    return wire.tools?.length?primary(number,wire):demoEvents(wire,number);
  }});
  await configure(demo);
  let archive,bench,control;
  const start=async()=>{
    archive=new Archive(join(demo.root,'lifecycle','display.sqlite3'));
    bench=new Workbench(binary,demo.project,demo.config,archive,true);
    control=new MissionControl(bench,'http://127.0.0.1:1');
    // Provision a real commander identity without starting a mission or sampling a model.
    if(!control.store.read().workers.some(worker=>worker.commander))await control.createWorker({
      id:'commander',name:'Fixture commander',purpose:'Own isolated lifecycle checks.',rsi:false,
    },true);
  };
  const stop=async()=>{try{await control.close();await bench.runtime.close();}finally{archive.close();}};
  await start();t.after(async()=>{try{await stop();}finally{await demo.close();}});
  const command=input=>control.command({operation_id:randomUUID(),...input});
  const worker=id=>command({action:'worker.create',actor:'commander',id,name:id,purpose:'Exercise bounded child lifecycle.',
    persona:'Preserve verified facts and follow the assigned scope.',methods:'Inspect inputs, verify the result, then report.'});
  const open=id=>command({action:'worker.open',actor:'commander',worker:id});
  const until=async predicate=>{
    for(let i=0;i<600;i++){
      if(predicate())return;
      await delay(25);
    }
    throw new Error('The offline lifecycle fixture did not reach its expected boundary.');
  };
  const idle=id=>until(()=>control.connections.get(id)?.runtime.ready);
  return {demo,command,worker,open,until,idle,get control(){return control;},get requests(){return requests;},
    restart:async()=>{await stop();await start();}};
}

const rejectStatus=status=>error=>error.statusCode===status;
const dialogue=messages=>messages.filter(row=>row.role==='user'||row.role==='assistant').map(({role,text})=>({role,text}));
const closeInput=worker=>({action:'worker.close',actor:'commander',worker,reason:'No further work needs this child connection.'});
const lifecycle=(action,worker,session)=>({action:'session.'+action,actor:'commander',worker,session,
  reason:'The checked child conversation is no longer needed.',...(action==='delete'?{confirm:session}:{})});

for(const [start,stop,key] of [['start_job','stop_job','job_id'],['start_pty','stop_pty','pty_session_id']])
test('child lifecycle preserves a real running '+start+' until its native stop completes',options,async t=>{
  let phase='start',step=0,handle;
  const f=await fixture(t,async(number,wire)=>{
    if(step++===0)return [{type:'response.output_item.done',item:{type:'function_call',call_id:'process-'+phase,
      name:phase==='start'?start:stop,arguments:JSON.stringify(phase==='start'
        ?{argv:['/bin/sh','-c',"printf 'started\\n' >> process-count.txt; sleep 60"]}:{[key]:handle})}},response(number)[1]];
    const result=JSON.parse(wire.input.findLast(item=>item.type==='function_call_output'&&item.call_id==='process-'+phase).output);
    assert.equal(result.status,'succeeded');
    if(phase==='start')handle=result.output[key];
    return response(number);
  });
  const worker=await f.worker('process-owner'),manifest=parse(await readFile(worker.definition,'utf8'));
  manifest.tools[start]=manifest.tools[stop]='direct';await writeFile(worker.definition,stringify(manifest));
  const older=await f.open(worker.id),current=await f.command({action:'worker.open',actor:'commander',worker:worker.id,new_session:true});
  const connection=f.control.connections.get(worker.id),native=connection.runtime.child;
  await f.command({action:'worker.send',actor:'commander',worker:worker.id,text:'Start the bounded background process once.'});
  await f.until(()=>handle&&connection.runtime.ready&&connection.runtime.lastTurn==='completed');
  const events=join(worker.project,'.echidna/sessions',current.session,'events.jsonl'),before=await readFile(events),requests=f.requests;
  if(start==='start_pty'){
    const live=await f.control.terminals(worker.id,current.session,{after:0});
    assert.deepEqual(live.terminals.map(row=>[row.id,row.program,row.source,row.state]),[[handle,'/bin/sh','runtime','running']]);
    assert.deepEqual((await f.control.terminals(worker.id,older.session,{after:0})).terminals,[]);
    await assert.rejects(f.control.terminals('commander',current.session,{after:0}),/does not belong/);
    assert.equal(f.requests,requests);
  }
  for(const input of [{action:'worker.open',actor:'commander',worker:worker.id,new_session:true},
    closeInput(worker.id),lifecycle('archive',worker.id,current.session),lifecycle('delete',worker.id,older.session)]){
    await assert.rejects(f.command(input),/Jobs\/PTYs/);
    assert.equal(connection.runtime.child,native);assert.equal(connection.runtime.active,true);assert.equal(connection.runtime.ready,true);
    assert.deepEqual(await readFile(events),before);assert.equal(f.requests,requests,'release guards send no model request');
  }
  await f.command(lifecycle('archive',worker.id,older.session));
  assert.equal(connection.runtime.child,native,'historical archive does not close the live process owner');
  phase='stop';step=0;
  await f.command({action:'worker.send',actor:'commander',worker:worker.id,text:'Stop the existing background handle and confirm completion.'});
  await f.until(()=>step===2&&connection.runtime.ready&&connection.runtime.lastTurn==='completed');
  await f.command(closeInput(worker.id));assert.equal(native.exitCode,0);
  if(start==='start_pty'){
    const history=await f.control.terminals(worker.id,current.session,{after:0});
    assert.deepEqual(history.terminals.map(row=>[row.id,row.source,row.state]),[[handle,'history','cancelled']]);
    assert.equal(history.terminals[0].exitCode,null);
    assert.equal(f.control.connections.has(worker.id),false);
  }
  assert.equal(await readFile(join(worker.project,'process-count.txt'),'utf8'),'started\n','the actual process started exactly once');
});

test('a generated map worker discovers PTYs and reports output and exit between turns',options,async t=>{
  let step=0,handle;
  const f=await fixture(t,async(number,wire)=>{
    const call=(name,args)=>[{type:'response.output_item.done',item:{type:'function_call',call_id:'pty-'+name,
      name,arguments:JSON.stringify(args)}},response(number)[1]];
    if(step++===0)return call('tool_search',{query:'pty'});
    if(step===2){
      for(const name of ['start_pty','list_ptys','input_pty','poll_pty','resize_pty','stop_pty'])
        assert.ok(wire.tools.some(tool=>tool.name===name),name);
      const {ptyEvidenceArgv}=JSON.parse(await readFile(join(worker.project,'command-context.json'),'utf8'));
      return call('start_pty',{argv:[...ptyEvidenceArgv,join(worker.project,'monitor.log'),'/bin/sh','-c',
        'printf "initial"; while [ ! -f finish ]; do sleep .1; done; printf " final"; exit 7']});
    }
    const result=JSON.parse(wire.input.findLast(item=>item.type==='function_call_output').output);
    assert.equal(result.status,'succeeded');
    handle=result.output.pty_session_id;
    return response(number);
  });
  const worker=await f.worker('monitor'),{session}=await f.open(worker.id);
  const {runtime}=f.control.connections.get(worker.id);
  await f.command({action:'worker.send',actor:'commander',worker:worker.id,text:'Inspect a long running program.'});
  await f.until(()=>handle&&runtime.ready&&runtime.lastTurn==='completed');
  assert.equal(runtime.activeProcesses,true);
  const read=()=>f.control.terminals(worker.id,session,{after:0});
  const before=f.requests;
  await f.until(()=>runtime.terminals.get(handle)?.entry.bytes===7);
  assert.equal(Buffer.from((await read()).preview.data,'base64').toString(),'initial');
  await writeFile(join(worker.project,'finish'),'yes');
  await f.until(()=>!runtime.activeProcesses);
  const ended=await read();
  assert.deepEqual(ended.terminals.map(t=>[t.id,t.state,t.exitCode]),[[handle,'failed',7]]);
  assert.equal(Buffer.from(ended.preview.data,'base64').toString(),'initial final');
  assert.equal(f.requests,before);
  await f.command(closeInput(worker.id));
  assert.match(await readFile(join(worker.project,'monitor.log'),'utf8'),/initial final/);
  // The final frame was volatile. No subsequent poll or stop recorded an exit.
  const history=await read();
  assert.equal(history.terminals[0].state,'unconfirmed');
  assert.equal(history.preview.data,'');
});

test('a late offline Session export cannot repopulate a closed command workspace',options,async t=>{
  const f=await fixture(t),worker=await f.worker('offline'),opened=await f.open(worker.id);
  await f.command(closeInput(worker.id));
  f.control.history(worker).forget(opened.session);
  const pending=f.control.inspect(worker.id,opened.session);
  await Promise.all([f.restart(),assert.rejects(pending,rejectStatus(409))]);
  assert.equal((await f.control.inspect(worker.id,opened.session)).session,opened.session);
});

async function sessionPair(f) {
  const worker=await f.worker('guarded'),older=await f.open(worker.id);
  const current=await f.command({action:'worker.open',actor:'commander',worker:worker.id,new_session:true});
  return {worker,older:older.session,session:current.session,target:f.control.connections.get(worker.id).workbench};
}

async function assertBlockedRelease(f,{worker,older,session,target}) {
  const runtime=target.runtime,process=runtime.child,requests=f.requests,events=join(worker.project,'.echidna/sessions',session,'events.jsonl');
  const bytes=await readFile(events),release=runtime.release.bind(runtime);
  let handshakes=0;
  runtime.release=(...args)=>{handshakes++;return release(...args);};
  try {
    for(const input of [closeInput(worker.id),lifecycle('archive',worker.id,session),lifecycle('delete',worker.id,older)]){
      await assert.rejects(f.command(input),rejectStatus(409));
      assert.equal(runtime.child,process);assert.equal(runtime.active,true);assert.equal(runtime.session,session);
      assert.deepEqual(await readFile(events),bytes,'a refused release preserves the current native history');
    }
    assert.equal(handshakes,0,'Web state guards reject before requesting native release');
    await f.command(lifecycle('archive',worker.id,older));
    assert.equal(runtime.child,process);assert.equal(runtime.active,true,'archiving unrelated history does not release the current process');
    await f.command(lifecycle('restore',worker.id,older));
    assert.equal(f.control.store.read().workers.find(row=>row.id===worker.id).session,session);
    assert.equal(handshakes,0);assert.equal(f.requests,requests,'rejected lifecycle actions never sample a model');
  } finally {runtime.release=release;}
}

test('commander closes an idle child process and its caches, then resumes the same preserved Session',options,async t=>{
  const f=await fixture(t),worker=await f.worker('reader');
  const opened=await f.open(worker.id),session=opened.session;
  const connection=f.control.connections.get(worker.id),process=connection.runtime.child;
  const memory=join(worker.project,'.echidna/memory/agents',worker.id,'core.md');
  await mkdir(dirname(memory),{recursive:true});await writeFile(memory,'# Retained experience\n\nA checked lesson.\n');
  await f.command({action:'worker.send',actor:'commander',worker:worker.id,text:'Complete one offline lifecycle observation.'});
  await f.until(()=>f.requests>0&&connection.runtime.ready&&connection.runtime.lastTurn==='completed');
  await f.control.billing(worker.id,session);
  await f.control.output(worker.id,session,'no-such-tool',null,false);
  assert.ok(f.control.histories.has(worker.id));assert.ok(f.control.outputs.has(worker.id));
  assert.ok(f.control.ledgers.has(JSON.stringify([worker.id,session])));
  const events=join(worker.project,'.echidna/sessions',session,'events.jsonl');
  const savedConfig=connection.runtime.configuration.info().path;
  const preserved=await Promise.all([events,savedConfig,worker.config,worker.definition,join(dirname(worker.definition),'persona.md'),memory]
    .map(async path=>({path,bytes:await readFile(path)})));
  const beforeRequests=f.requests,beforeMessages=dialogue((await f.control.inspect(worker.id)).messages);
  const input={...closeInput(worker.id),operation_id:randomUUID()};
  const result=await f.command(input);
  assert.deepEqual(await f.command(input),result,'replaying an operation ID only returns the confirmed close result');
  assert.equal(process.exitCode,0,'the real native child exited before close returned');
  assert.equal(connection.runtime.active,false);
  assert.throws(()=>connection.archive.requests(session),/not open|closed/i);
  assert.equal(f.control.connections.has(worker.id),false);
  assert.equal(f.control.histories.has(worker.id),false);
  assert.equal(f.control.outputs.has(worker.id),false);
  assert.equal(f.control.ledgers.has(JSON.stringify([worker.id,session])),false);
  for(const entry of preserved)assert.deepEqual(await readFile(entry.path),entry.bytes,entry.path+' survived close');
  const state=(await f.control.snapshot()).workers.find(row=>row.id===worker.id);
  assert.equal(state.session,session);assert.equal(state.connected,false);assert.equal(state.sessionStates[session],'active');
  assert.deepEqual(dialogue((await f.control.inspect(worker.id)).messages),beforeMessages,'durable dialogue remains readable while disconnected');
  assert.equal(f.requests,beforeRequests,'closing and reading a child do not sample a model');
  const resumed=await f.open(worker.id);
  assert.equal(resumed.session,session);assert.equal(f.requests,beforeRequests,'reopening resumes without replaying the task');
  assert.deepEqual(dialogue((await f.control.inspect(worker.id)).messages),beforeMessages);
  assert.notEqual(f.control.connections.get(worker.id).runtime.child.pid,process.pid);
  const later=await readFile(events);
  assert.deepEqual(later.subarray(0,preserved[0].bytes.length),preserved[0].bytes,'Resume preserves the complete original event prefix');
  assert.match(later.subarray(preserved[0].bytes.length).toString(),/session\.resumed/);
});

test('child reclamation requires commander ownership, exact Session ownership and an explicit reason',options,async t=>{
  const f=await fixture(t),worker=await f.worker('reader'),peer=await f.worker('peer');
  const opened=await f.open(worker.id),other=await f.open(peer.id);
  for(const actor of [undefined,worker.id,peer.id])for(const action of ['worker.close','session.archive','session.restore','session.delete']){
    await assert.rejects(f.command({action,actor,worker:worker.id,session:opened.session,confirm:opened.session,reason:'Unauthorized fixture action.'}),rejectStatus(409));
  }
  for(const action of ['worker.close','session.archive','session.restore','session.delete']){
    await assert.rejects(f.command({action,actor:'commander',worker:'commander',session:opened.session,confirm:opened.session,reason:'Do not reclaim the caller.'}),rejectStatus(409));
    await assert.rejects(f.command({action,actor:'commander',worker:worker.id,session:opened.session,confirm:opened.session,reason:' '}),rejectStatus(400));
  }
  for(const action of ['archive','restore','delete'])await assert.rejects(f.command(lifecycle(action,worker.id,other.session)),rejectStatus(400));
  await assert.rejects(f.command({...lifecycle('delete',worker.id,opened.session),confirm:other.session}),rejectStatus(400));
  assert.equal(f.control.connections.get(worker.id).runtime.session,opened.session);
  assert.equal(f.control.connections.get(peer.id).runtime.session,other.session);
  assert.equal(f.requests,0,'invalid lifecycle commands never create a model request');
});

test('close refuses a running child and queued or unresolved coordination work',options,async t=>{
  let release;const held=new Promise(resolve=>{release=resolve;});
  const f=await fixture(t,async number=>{await held;return response(number);});
  const worker=await f.worker('busy');await f.open(worker.id);
  const connection=f.control.connections.get(worker.id);
  try {
    await f.command({action:'worker.send',actor:'commander',worker:worker.id,text:'Hold this isolated request until released.'});
    await f.until(()=>f.requests>0&&!connection.runtime.ready);
    await assert.rejects(f.command(closeInput(worker.id)),rejectStatus(409));
    assert.equal(connection.runtime.active,true);
  } finally {release();}
  await f.idle(worker.id);
  const baseline=f.control.store.read();
  const task={id:'fixture-task',mission:'fixture-mission',worker:worker.id,title:'Fixture pending task',objective:'No runtime execution.',
    inputs:[],acceptance:['Fixture boundary'],dependencies:[],resources:[],state:'queued',dispatched:true,blocker:null,created:new Date().toISOString()};
  const mission={id:task.mission,title:'Fixture mission',goal:'Exercise a retained scheduling boundary.',acceptance:['Fixture boundary'],
    state:'paused',commander:'commander',parallelism:1,created:task.created,report:null,verification:[]};
  const attempt={id:'fixture-attempt',item:task.id,worker:worker.id,session:connection.runtime.session,state:'unknown',
    started:task.created,ended:null,inputStarted:true,configRevision:null,configPath:null,configurations:[],model:null,effort:null,
    vision:null,visionEffort:null,baselineAudits:[],usage:[],error:'Synthetic unknown-effect fixture',report:null};
  const cases=[
    {name:'dispatched queued task',items:[task],missions:[mission]},
    {name:'unknown attempt',items:[{...task,state:'unknown'}],missions:[mission],attempts:[attempt]},
    {name:'unreviewed report',items:[{...task,state:'review'}],missions:[mission],attempts:[{...attempt,state:'review',ended:task.created,report:'fixture-report'}]},
    {name:'queued input',inbox:[{id:'fixture-queued',worker:worker.id,text:'Retain this queued instruction.',kind:'agent',state:'queued',created:task.created}],missions:[mission],items:[{...task,state:'accepted',dispatched:false}]},
    {name:'unknown input',inbox:[{id:'fixture-unknown',worker:worker.id,text:'Delivery outcome is unknown.',kind:'agent',state:'unknown',created:task.created}]},
  ];
  for(const entry of cases){
    // Only coordinator facts are injected; the native child remains real, idle and unchanged.
    f.control.store.update('fixture.blocker',entry.name,{worker:worker.id},data=>{
      for(const key of ['missions','items','attempts','inbox'])data[key]=entry[key]??baseline[key];
    });
    const before=f.control.store.read();
    await assert.rejects(f.command(closeInput(worker.id)),rejectStatus(409),entry.name);
    assert.deepEqual(f.control.store.read(),before,entry.name+' was not cancelled or hidden');
    assert.equal(connection.runtime.active,true);
  }
  f.control.store.update('fixture.clear','Restore fixture baseline',{worker:worker.id},data=>{
    for(const key of ['missions','items','attempts','inbox'])data[key]=baseline[key];
  });
  await f.command(closeInput(worker.id));assert.equal(connection.runtime.active,false);
});

test('commander cancels only exact queued child messages and cancellation survives reopen and restart',options,async t=>{
  const f=await fixture(t),worker=await f.worker('queued'),peer=await f.worker('peer');
  const opened=await f.open(worker.id);await f.command(closeInput(worker.id));
  const created=new Date().toISOString(),message={id:randomUUID(),worker:worker.id,text:'Obsolete queued task; never send it.',kind:'agent',state:'queued',created};
  const other={...message,id:randomUUID(),worker:peer.id,text:'Keep this unrelated message.'};
  f.control.store.update('fixture.messages','Seed disconnected queued input without delivering it',{worker:worker.id},data=>data.inbox.push(message,other));
  for(const actor of [undefined,worker.id,peer.id])await assert.rejects(f.command({action:'message.cancel',actor,message:message.id,reason:'Unauthorized cancellation.'}),rejectStatus(409));
  await assert.rejects(f.command({action:'message.cancel',actor:'commander',message:message.id,reason:''}),rejectStatus(400));
  await assert.rejects(f.command(closeInput(worker.id)),rejectStatus(409));
  const reason='The accepted result made this queued follow-up unnecessary.';
  const input={action:'message.cancel',actor:'commander',message:message.id,reason,operation_id:randomUUID()};
  const result=await f.command(input);assert.deepEqual(await f.command(input),result);
  const row=f.control.store.read().inbox.find(entry=>entry.id===message.id);
  assert.equal(row.state,'cancelled');assert.equal(row.text,message.text);assert.equal(row.worker,message.worker);
  assert.equal(f.control.store.read().inbox.find(entry=>entry.id===other.id).state,'queued');
  assert.ok(f.control.store.events().some(event=>event.kind==='message.cancelled'&&event.text.includes(reason)),'the explicit reason remains in coordinator audit');
  for(const state of ['sent','unknown']){
    const record={...message,id:randomUUID(),state};
    f.control.store.update('fixture.delivery','Seed a non-cancellable delivery observation',{worker:worker.id},data=>data.inbox.push(record));
    await assert.rejects(f.command({action:'message.cancel',actor:'commander',message:record.id,reason:'Do not erase an observed delivery.'}),rejectStatus(409));
    assert.deepEqual(f.control.store.read().inbox.find(entry=>entry.id===record.id),record);
  }
  // The unknown-delivery fixture is retained on the peer so reopening this child is not a recovery operation.
  f.control.store.update('fixture.ownership','Move synthetic unknown input to the disconnected peer',{},data=>{
    for(const row of data.inbox)if(row.state==='unknown')row.worker=peer.id;
  });
  await f.restart();
  assert.equal(f.control.store.read().inbox.find(entry=>entry.id===message.id).state,'cancelled');
  const before=f.requests,resumed=await f.open(worker.id);
  assert.equal(resumed.session,opened.session);
  await delay(75);
  assert.equal(f.requests,before,'a cancelled queued input is not submitted after restart');
  assert.equal(f.control.store.read().inbox.find(entry=>entry.id===other.id).state,'queued');
});

test('commander archives, restores and deletes only the selected child conversation, preserving identity and reports',options,async t=>{
  const f=await fixture(t),worker=await f.worker('retained');
  const older=await f.open(worker.id);
  const current=await f.command({action:'worker.open',actor:'commander',worker:worker.id,new_session:true});
  const connection=f.control.connections.get(worker.id),session=current.session;
  const memory=join(worker.project,'.echidna/memory/agents',worker.id,'core.md');
  await mkdir(dirname(memory),{recursive:true});await writeFile(memory,'# Retained identity lesson\n');
  const artifact=join(worker.project,'retained-result.txt');await writeFile(artifact,'Independent completed report artifact.');
  const created=new Date().toISOString();
  const report={id:'retained-report',attempt:'retained-attempt',summary:'Synthetic independent report retention fixture.',checks:[],artifacts:[],limitations:[],submitted:created,decision:'accepted',review:'Retention fixture, not model acceptance.'};
  f.control.store.update('fixture.retained-report','Seed independent completed report and task records',{worker:worker.id},data=>{
    data.missions.push({id:'finished-mission',title:'Completed fixture',goal:'Check retention only.',acceptance:[],state:'completed',commander:'commander',parallelism:1,created,report:'Retained summary',verification:[]});
    data.items.push({id:'finished-item',mission:'finished-mission',worker:worker.id,title:'Retained task',objective:'Preserve the independent record.',inputs:[],acceptance:[],dependencies:[],resources:[],state:'accepted',dispatched:true,blocker:null,created});
    data.attempts.push({id:report.attempt,item:'finished-item',worker:worker.id,session,state:'accepted',started:created,ended:created,inputStarted:true,
      configRevision:null,configPath:null,configurations:[],model:null,effort:null,vision:null,visionEffort:null,baselineAudits:[],usage:[],error:null,report:report.id});
    data.reports.push(report);
  });
  const preserve=[worker.definition,join(dirname(worker.definition),'persona.md'),worker.config,memory,artifact,
    join(worker.project,'.echidna/sessions',older.session,'events.jsonl')];
  const bytes=await Promise.all(preserve.map(path=>readFile(path)));
  const selectedEvents=join(worker.project,'.echidna/sessions',session,'events.jsonl');
  const original=await readFile(selectedEvents),beforeRequests=f.requests;
  const currentProcess=connection.runtime.child;
  await f.command(lifecycle('archive',worker.id,older.session));
  assert.equal(connection.runtime.child,currentProcess,'archiving history does not close the unrelated current process');
  assert.equal(connection.runtime.active,true);
  assert.equal(f.control.store.read().workers.find(row=>row.id===worker.id).session,session);
  await f.command(lifecycle('restore',worker.id,older.session));
  assert.equal(f.control.store.read().workers.find(row=>row.id===worker.id).session,session,'restoring history does not switch the current Session');
  f.control.store.update('fixture.unfinished','Retain an unfinished mission before lifecycle changes',{},data=>{
    data.missions.find(row=>row.id==='finished-mission').state='paused';
  });
  for(const action of ['archive','delete'])await assert.rejects(f.command(lifecycle(action,worker.id,session)),rejectStatus(409));
  f.control.store.update('fixture.completed','Restore the completed mission fixture',{},data=>{
    data.missions.find(row=>row.id==='finished-mission').state='completed';
    data.inbox.push({id:'unknown-delivery',worker:worker.id,text:'Unconfirmed fixture delivery.',kind:'agent',state:'unknown',created});
  });
  for(const action of ['archive','delete'])await assert.rejects(f.command(lifecycle(action,worker.id,session)),rejectStatus(409));
  assert.deepEqual(await readFile(selectedEvents),original,'lifecycle rejection preserves the existing event stream');
  f.control.store.update('fixture.clear','Remove only the injected unknown-delivery fixture',{},data=>{
    data.inbox=data.inbox.filter(row=>row.id!=='unknown-delivery');
  });
  const archived=await f.command(lifecycle('archive',worker.id,session));assert.equal(archived.status,'archived');
  assert.equal(connection.runtime.active,false);assert.deepEqual(await readFile(selectedEvents),original);
  let view=(await f.control.snapshot()).workers.find(row=>row.id===worker.id);
  assert.equal(view.session,null);assert.equal(view.sessionStates[session],'archived');
  const restored=await f.command(lifecycle('restore',worker.id,session));assert.equal(restored.status,'active');
  view=(await f.control.snapshot()).workers.find(row=>row.id===worker.id);
  assert.equal(view.session,session);assert.equal(view.connected,false);
  assert.equal((await f.open(worker.id)).session,session);
  const input={...lifecycle('delete',worker.id,session),operation_id:randomUUID()};
  const deleted=await f.command(input);assert.equal(deleted.status,'deleted');
  assert.deepEqual(await f.command(input),deleted,'a repeated deletion operation returns the original result');
  assert.equal(existsSync(selectedEvents),false);
  await assert.rejects(f.control.inspect(worker.id,session),rejectStatus(410));
  for(let index=0;index<preserve.length;index++)assert.deepEqual(await readFile(preserve[index]),bytes[index],preserve[index]+' survives conversation deletion');
  assert.deepEqual(f.control.store.read().reports.find(row=>row.id===report.id),report);
  view=(await f.control.snapshot()).workers.find(row=>row.id===worker.id);
  assert.equal(view.session,null);assert.equal(view.sessionStates[session],'deleted');
  assert.equal(view.sessionStates[older.session],'active');assert.equal(view.definition,worker.definition);
  assert.equal(f.requests,beforeRequests,'archive, restore, reopen and deletion make no provider request');
});

for(const state of ['stopped','cancelled'])test('native '+state+' state blocks automatic child release until explicit recovery',options,async t=>{
  const entered=Promise.withResolvers(),complete=Promise.withResolvers();
  const f=await fixture(t,async(number,wire)=>{
    if(state==='stopped')return demoEvents(wire,number);
    entered.resolve();await complete.promise;return response(number);
  },async demo=>{
    if(state==='stopped'){
      const config=parse(await readFile(demo.config,'utf8'));
      config.runtime={model_request_limit_per_turn:1};await writeFile(demo.config,stringify(config));
    }
  });
  const pair=await sessionPair(f),{runtime}=pair.target;
  try {
    await pair.target.send(pair.session,'Exercise one bounded native '+state+' lifecycle boundary.');
    if(state==='cancelled'){
      await entered.promise;
      assert.equal(runtime.child.kill('SIGINT'),true,'the real native process receives cancellation');
    }
    await f.until(()=>runtime.ready&&runtime.lastTurn===state);
    await assertBlockedRelease(f,pair);
    assert.equal(runtime.lastTurn,state,'refused cleanup cannot reset the stopped observation');
  } finally {complete.resolve();}
  const before=f.requests,process=runtime.child;
  await pair.target.send(pair.session,'/resume');await f.idle(pair.worker.id);
  assert.equal(runtime.child,process);assert.equal(runtime.session,pair.session);
  assert.equal(f.requests,before,'explicit recovery does not replay the previous input');
  if(state==='cancelled'){
    await assert.rejects(f.command(closeInput(pair.worker.id)),rejectStatus(409));
    assert.equal(runtime.child,process);assert.equal(runtime.active,true);assert.equal(f.requests,before,
      'a cancelled native boundary is not repaired by a no-op /resume');
    await pair.target.send(pair.session,'Complete this explicitly requested new turn after the cancelled fixture.');
    await f.until(()=>runtime.ready&&runtime.lastTurn==='completed');
    assert.ok(f.requests>before,'only the explicit new instruction starts model work');
  }
  await f.command(closeInput(pair.worker.id));assert.equal(process.exitCode,0);
});

for(const status of ['failed','rejected','pending_reopen'])test('unapplied '+status+' configuration cannot be discarded by child lifecycle actions',options,async t=>{
  const f=await fixture(t),pair=await sessionPair(f),{runtime}=pair.target;
  if(status==='pending_reopen'){
    const saved=runtime.configuration.read();
    const result=await pair.target.settings(pair.session,{revision:saved.revision,changes:[{path:['runtime','context_budget','pressure_bps'],value:8100}]});
    assert.equal(result.update.status,status);
  } else {
    const settings=await f.command({action:'worker.settings',worker:pair.worker.id}),reload=runtime.reloadModels.bind(runtime);
    // Inject a typed native rejection or failed acknowledgement while retaining the real running process.
    runtime.reloadModels=async()=>{throw status==='rejected'?new ModelReloadRejected('Injected native configuration rejection.'):
      new Error('Injected configuration acknowledgement failure.');};
    try {
      await assert.rejects(f.command({action:'worker.configure',actor:'commander',worker:pair.worker.id,selection:{
        revision:settings.revision,resourcesRevision:settings.resourcesRevision,provider:settings.provider,model:'fixture-alternate',effort:'high',
      }}),/not applied/);
    } finally {runtime.reloadModels=reload;}
    assert.equal((await f.command({action:'worker.settings',worker:pair.worker.id})).update.status,status);
  }
  const saved=runtime.configuration.read(),process=runtime.child,before=f.requests;
  await assertBlockedRelease(f,pair);
  assert.deepEqual(runtime.configuration.read(),saved,'cleanup does not discard the unapplied saved document');
  if(status==='pending_reopen'){
    await pair.target.switch(pair.session,true,saved.revision);
    assert.notEqual(runtime.child.pid,process.pid,'an explicitly requested reopen still applies non-hot settings');
  } else {
    const settings=await f.command({action:'worker.settings',worker:pair.worker.id});
    const repaired=await f.command({action:'worker.configure',actor:'commander',worker:pair.worker.id,selection:{
      revision:settings.revision,resourcesRevision:settings.resourcesRevision,provider:settings.provider,model:settings.current.model,effort:'low',
    }});
    assert.equal(repaired.update.status,'applied');assert.equal(runtime.child,process);
  }
  assert.equal(f.requests,before,'explicit configuration repair does not submit a task');
  await f.command(closeInput(pair.worker.id));
  assert.equal(f.control.connections.has(pair.worker.id),false);
});

for(const status of ['rejected','failed'])test('an unresolved '+status+' Agent reload blocks child release without hiding its result',options,async t=>{
  const f=await fixture(t),pair=await sessionPair(f),{runtime}=pair.target;
  const manifest=await readFile(pair.worker.definition,'utf8'),reload=runtime.reloadAgent.bind(runtime);
  if(status==='rejected')await writeFile(pair.worker.definition,manifest.replace('id = "guarded"','id = "incompatible-guarded"'));
  else runtime.reloadAgent=async()=>{throw new Error('Injected Agent reload acknowledgement failure.');};
  try {
    await pair.target.agentReload(pair.session);
    await f.until(()=>pair.target.state().agentReload?.status===status);
  } finally {
    runtime.reloadAgent=reload;
    if(status==='rejected')await writeFile(pair.worker.definition,manifest);
  }
  const outcome=pair.target.state().agentReload,process=runtime.child,before=f.requests;
  await assertBlockedRelease(f,pair);
  assert.deepEqual(pair.target.state().agentReload,outcome,'cleanup preserves the visible reload failure');
  await pair.target.agentReload(pair.session);
  await f.until(()=>pair.target.state().agentReload?.status==='applied');
  assert.equal(runtime.child,process);assert.equal(runtime.session,pair.session);assert.equal(f.requests,before);
  await f.command(closeInput(pair.worker.id));assert.equal(process.exitCode,0);
});
