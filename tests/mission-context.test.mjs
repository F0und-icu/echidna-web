import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {parse,stringify} from 'smol-toml';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import test from 'node:test';
import {Archive} from '../dist/server/storage/archive.js';
import {startDemo,demoEvents} from '../dist/server/demo/project.js';
import {application} from '../dist/server/http/routes.js';
import {Workbench} from '../dist/server/workbench.js';
import {MissionControl} from '../dist/server/mission/controller.js';

const binary=process.env.ECHIDNA_BIN;
test('task context uses applied model facts and preparation failures precede the input checkpoint',{
  skip:!binary&&'Set ECHIDNA_BIN for native configuration verification',timeout:60000,
},async t=>{
  const demo=await startDemo(binary),archive=new Archive(join(demo.root,'model-context','display.sqlite3'));
  const bench=new Workbench(binary,demo.project,demo.config,archive,true);
  t.after(async()=>{try{await bench.runtime.close();}finally{archive.close();await demo.close();}});
  await bench.switch(null);
  const session=bench.runtime.session,applied=bench.runtime.appliedRevision,file=bench.runtime.configuration;
  const saved=parse(file.read().text);saved.providers.primary.model='saved-not-applied';
  await writeFile(file.info().path,stringify(saved));
  let checkpoint=0,sent;
  bench.runtime.send=async text=>{sent=text;};
  const read=bench.sharedResources.read.bind(bench.sharedResources);
  bench.sharedResources.read=()=>{throw new Error('resource read unavailable');};
  await assert.rejects(bench.send(session,'A new task',undefined,async()=>{checkpoint++;}),/resource read unavailable/);
  assert.equal(checkpoint,0);assert.equal(sent,undefined);
  await bench.send(session,'  /context',undefined,async()=>{checkpoint++;});
  assert.equal(checkpoint,1);assert.equal(sent,'  /context','native commands bypass host context reads unchanged');
  bench.sharedResources.read=read;
  await bench.send(session,'A new task',undefined,async()=>{checkpoint++;});
  const context=JSON.parse(sent.slice(sent.lastIndexOf('\n')+1));
  assert.equal(context.revision,applied);
  assert.deepEqual(context.current.text,{provider:'primary',model:'fixture-text',effort:null});
  assert.equal(checkpoint,2);
  assert.notEqual(file.read().revision,applied,'pending saved settings remain unapplied');
});
test('map configuration targets its commander and historical bills never open a Session',{
  skip:!binary&&'Set ECHIDNA_BIN for native configuration verification',timeout:120000,
},async t=>{
  const demo=await startDemo(binary,{events:(wire,n)=>wire.tools?.length?
    [{type:'response.output_text.delta',delta:'Observed the scoped assignment.'},{type:'response.completed',response:{id:'context-'+n,usage:{input_tokens:300,output_tokens:12}}}]:demoEvents(wire,n)});
  let archive,bench,app,origin;
  async function start(){archive=new Archive(join(demo.root,'map-context','display.sqlite3'));bench=new Workbench(binary,demo.project,demo.config,archive,true);await bench.runtime.discover();app=application(bench);origin=await app.listen({host:'127.0.0.1',port:0});}
  async function stop(){try{await app.close();await bench.runtime.close();}finally{archive.close();}}
  await start();t.after(async()=>{try{await stop();}finally{await demo.close();}});
  async function call(path,body,method='GET',expected=200){const response=await fetch(origin+path,{method,headers:body?{'content-type':'application/json'}:undefined,body:body?JSON.stringify(body):undefined});const result=await response.json();assert.equal(response.status,expected,JSON.stringify(result));return result;}
  const command=body=>call('/api/missions/command',{operation_id:randomUUID(),...body},'POST');
  const board=()=>call('/api/missions');
  async function until(predicate){for(let i=0;i<500;i++){const current=await board();if(predicate(current))return current;await wait(30);}throw Error('Mission did not reach the expected boundary.');}
  await call('/api/session',{id:null},'POST');
  const overview=(await call('/api/state')).session;
  const before=await call('/api/settings?session='+overview),bytes=await readFile(before.path,'utf8');
  await command({action:'mission.create',title:'Scoped configuration',goal:'Observe the assignment.',acceptance:['Observation recorded']});
  let current=await until(state=>state.workers.find(worker=>worker.commander)?.ready);
  const main=current.workers.find(worker=>worker.commander),query='?worker=commander&session='+main.session;
  const settings=await call('/api/missions/configuration/settings'+query);
  assert.equal(settings.session,main.session);assert.notEqual(settings.path,before.path);
  const next=await call('/api/missions/configuration/settings'+query,{session:main.session,revision:settings.revision,changes:[{path:['runtime','model_request_limit_per_turn'],value:17}]},'PUT');
  assert.equal(next.pendingReopen,true);
  assert.equal(await readFile(before.path,'utf8'),bytes,'the Overview configuration is unchanged');
  await call('/api/missions/configuration/settings'+query,{session:overview,revision:next.revision,changes:[]},'PUT',409);
  await call('/api/missions/configuration/session'+query,{id:main.session,reopen:true,revision:settings.revision},'POST',409);
  await call('/api/missions/configuration/session'+query,{id:main.session,reopen:true,revision:next.revision},'POST');
  assert.equal((await call('/api/missions/configuration/settings'+query)).pendingReopen,false);
  const guidance=await call('/api/missions/configuration/guidance'+query);
  assert.match(guidance.name,/commander/i);
  await command({action:'worker.create',actor:'commander',id:'reader',name:'Reader',purpose:'Read a bounded input.',persona:'Be concise and evidence-based.',methods:'Read the input and report the observation.'});
  await command({action:'worker.open',actor:'commander',worker:'reader'});
  current=await until(state=>state.workers.find(worker=>worker.id==='reader')?.ready);
  const child=current.workers.find(worker=>worker.id==='reader'),childQuery='?worker=reader&session='+child.session;
  const childSettings=await call('/api/missions/configuration/settings'+childQuery);
  await call('/api/missions/configuration/settings'+childQuery,{session:child.session,revision:childSettings.revision,changes:[]},'PUT',409);
  await call('/api/missions/configuration/subscription/logout'+childQuery,{session:child.session,provider:'primary',revision:childSettings.revision},'POST',409);
  await command({action:'worker.send',actor:'commander',worker:'reader',text:'Read this bounded input and report that it was observed.'});
  await until(state=>state.workers.find(worker=>worker.id==='reader')?.ready);
  const bill=await call('/api/missions/billing'+childQuery);
  assert.equal(bill.statement.session,child.session);assert.ok(bill.statement.usage.length>0);assert.equal(bill.tasks.session,child.session);
  await call('/api/missions/billing?worker=commander&session='+child.session,undefined,'GET',400);
  await command({action:'worker.open',actor:'commander',worker:'reader',new_session:true});
  assert.deepEqual(await call('/api/missions/billing'+childQuery),bill,'history has its own bill after rotation');
  await call('/api/missions/configuration/settings'+childQuery,undefined,'GET',409);
  await command({action:'worker.send',worker:'commander',text:'/exit'});
  await until(state=>!state.workers.find(worker=>worker.commander).connected);
  const disconnected=await call('/api/missions/inspect?worker=commander&session='+main.session);
  assert.equal(disconnected.connected,false,'the retained runtime view remains inspectable after disconnection');
  assert.ok(disconnected.messages.some(message=>message.role==='user'&&message.text==='/exit'),'volatile terminal input is not replaced by an incomplete durable export');
  await stop();await start();
  assert.deepEqual(await call('/api/missions/billing'+childQuery),bill,'read-only archive billing survives coordinator restart');
  assert.ok((await board()).workers.every(worker=>!worker.connected),'billing does not open any native Session');
});

test('map snapshot remains readable during Session rotation with matching worker and settings identities',{
  skip:!binary&&'Set ECHIDNA_BIN for native configuration verification',timeout:60000,
},async t=>{
  const demo=await startDemo(binary);
  const archive=new Archive(join(demo.root,'map-rotation','display.sqlite3'));
  const bench=new Workbench(binary,demo.project,demo.config,archive,true);
  const control=new MissionControl(bench,'http://127.0.0.1:1');
  let release;
  t.after(async()=>{release?.();try{await control.close();await bench.runtime.close();}finally{archive.close();await demo.close();}});
  const command=body=>control.command({operation_id:randomUUID(),...body});
  await command({action:'worker.create',actor:'commander',id:'rotating',name:'Rotating',purpose:'Keep an idle Session.',persona:'Be precise.',methods:'Wait for the assigned input.'});
  const original=await command({action:'worker.open',actor:'commander',worker:'rotating'});
  const target=await control.configurationWorkbench(original.id,original.session,false);
  let entered;
  const started=new Promise(resolve=>{entered=resolve;}),blocked=new Promise(resolve=>{release=resolve;});
  const originalSwitch=target.runtime.switch.bind(target.runtime);
  target.runtime.switch=async(...args)=>{entered();await blocked;return originalSwitch(...args);};
  const rotation=command({action:'worker.open',actor:'commander',worker:original.id,new_session:true});
  await started;
  const before=await control.snapshot();
  const previous=before.workers.find(row=>row.id===original.id);
  assert.equal(previous.session,original.session);
  assert.equal(previous.settings.session,original.session);
  release();
  const rotated=await rotation,snapshot=await control.snapshot();
  const worker=snapshot.workers.find(row=>row.id===original.id);
  assert.notEqual(rotated.session,original.session);
  assert.equal(worker.session,rotated.session);
  assert.equal(worker.settings.session,rotated.session);
  assert.equal(worker.ready,true);
  assert.ok(worker.sessions.includes(original.session),'rotation retains the historical Session');
});

test('map input waits for configuration reopen and records the applied bytes before a saved edit is reopened',{
  skip:!binary&&'Set ECHIDNA_BIN for native configuration verification',timeout:120000,
},async t=>{
  const demo=await startDemo(binary,{events:(wire,n)=>wire.tools?.length?
    [{type:'response.output_text.delta',delta:'Observed the scoped assignment.'},{type:'response.completed',response:{id:'queue-'+n,usage:{input_tokens:300,output_tokens:12}}}]:demoEvents(wire,n)});
  const archive=new Archive(join(demo.root,'map-queue','display.sqlite3'));
  const bench=new Workbench(binary,demo.project,demo.config,archive,true);
  const control=new MissionControl(bench,'http://127.0.0.1:1');
  let release;
  t.after(async()=>{release?.();try{await control.close();await bench.runtime.close();}finally{archive.close();await demo.close();}});
  const command=body=>control.command({operation_id:randomUUID(),...body});
  async function until(predicate){for(let i=0;i<500;i++){if(predicate())return;await wait(30);}throw Error('Mission did not reach the expected boundary.');}
  const mission=await command({action:'mission.create',title:'Configuration ordering',goal:'Observe a bounded assignment.',acceptance:['Observation recorded']});
  await command({action:'worker.create',actor:'commander',id:'recorder',name:'Recorder',purpose:'Record a bounded input.',persona:'Be precise.',methods:'Read the input and report the observation.'});
  const worker=await command({action:'worker.open',actor:'commander',worker:'recorder'});
  const target=await control.configurationWorkbench(worker.id,worker.session,false);
  await until(()=>target.runtime.ready);
  const initial=await target.settings(worker.session),original=await readFile(initial.path,'utf8');
  const saved=await target.settings(worker.session,{revision:initial.revision,changes:[{path:['runtime','model_request_limit_per_turn'],value:17}]});
  const replacement=await target.settings(worker.session,{revision:saved.revision,changes:[{path:['runtime','model_request_limit_per_turn'],value:18}]});
  await assert.rejects(target.switch(worker.session,true,saved.revision),/saved settings changed before the session could reopen/);
  assert.equal(target.runtime.appliedRevision,initial.revision,'a stale expected revision never replaces the running configuration');
  const item=await command({action:'task.create',mission:mission.id,worker:worker.id,title:'Observe configuration',objective:'Record the supplied input.',acceptance:['Observation recorded'],inputs:[],dependencies:[],resources:[]});
  await command({action:'task.dispatch',item:item.id});
  await until(()=>control.store.read().items.find(row=>row.id===item.id).state==='awaiting_report');
  let attempt=control.store.read().attempts.find(row=>row.item===item.id);
  assert.equal(attempt.configRevision,initial.revision);
  assert.equal(await readFile(attempt.configPath,'utf8'),original,'saved-only edits are not recorded as applied');

  let entered,reopening=true;
  const started=new Promise(resolve=>{entered=resolve;}),blocked=new Promise(resolve=>{release=resolve;});
  const originalSwitch=target.runtime.switch.bind(target.runtime),originalSend=target.runtime.send.bind(target.runtime);
  target.runtime.switch=async(...args)=>{entered();await blocked;const result=await originalSwitch(...args);reopening=false;return result;};
  target.runtime.send=(...args)=>{assert.equal(reopening,false,'Mission input shares the configuration control queue');return originalSend(...args);};
  const reopen=target.switch(worker.session,true,replacement.revision);
  await started;
  const message=await command({action:'worker.send',actor:'commander',worker:worker.id,text:'Continue the bounded assignment after applying the saved configuration.'});
  await wait(0);release();await reopen;
  await until(()=>control.store.read().inbox.find(row=>row.id===message.id).state==='sent'&&target.runtime.ready);
  attempt=control.store.read().attempts.find(row=>row.item===item.id);
  assert.equal(attempt.configurations.length,2);
  assert.equal(attempt.configRevision,replacement.revision);
  assert.equal(await readFile(attempt.configPath,'utf8'),await readFile(replacement.path,'utf8'));
  assert.equal(control.store.events(0).some(event=>event.kind==='message.unknown'),false);
});
