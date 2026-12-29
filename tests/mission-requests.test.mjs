import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import test from 'node:test';
import {Archive} from '../dist/server/storage/archive.js';
import {startDemo,demoEvents} from '../dist/server/demo/project.js';
import {application} from '../dist/server/http/routes.js';
import {Workbench} from '../dist/server/workbench.js';
import {MissionControl} from '../dist/server/mission/controller.js';

const binary=process.env.ECHIDNA_BIN;
const native={skip:!binary&&'Set ECHIDNA_BIN for offline native request verification',timeout:120000};
const responseEvents=(wire,n)=>wire.tools?.length?
  [{type:'response.output_text.delta',delta:'Observed the request fixture.'},{type:'response.completed',response:{id:'request-'+n,usage:{input_tokens:300,output_tokens:12}}}]:demoEvents(wire,n);

test('mission requests preserve captured prompts and sent input across Session rotation and coordinator restart',native,async t=>{
  const demo=await startDemo(binary,{events:responseEvents});
  let archive,bench,app,origin;
  async function start(){archive=new Archive(join(demo.root,'request-view','display.sqlite3'));bench=new Workbench(binary,demo.project,demo.config,archive,true);await bench.runtime.discover();app=application(bench);origin=await app.listen({host:'127.0.0.1',port:0});}
  async function stop(){try{await app.close();await bench.runtime.close();}finally{archive.close();}}
  await start();t.after(async()=>{try{await stop();}finally{await demo.close();}});
  async function call(path,body,expected=200){const response=await fetch(origin+path,{method:body?'POST':'GET',headers:body?{'content-type':'application/json'}:undefined,body:body?JSON.stringify(body):undefined});const result=await response.json();assert.equal(response.status,expected,JSON.stringify(result));return result;}
  const command=body=>call('/api/missions/command',{operation_id:randomUUID(),...body});
  async function until(read,predicate){for(let i=0;i<500;i++){const value=await read();if(predicate(value))return value;await wait(30);}throw Error('The request fixture did not reach the expected boundary.');}
  await command({action:'mission.create',title:'Scoped requests',goal:'Observe a request.',acceptance:['Request recorded']});
  await until(()=>call('/api/missions'),state=>state.workers.find(worker=>worker.commander)?.ready);
  await command({action:'worker.create',actor:'commander',id:'reader',name:'Reader',purpose:'Read the input.',persona:'Be precise.',methods:'Read and report.'});
  const child=await command({action:'worker.open',actor:'commander',worker:'reader'});
  const query=new URLSearchParams({worker:child.id,session:child.session}),list='/api/missions/requests?'+query;
  await command({action:'worker.send',actor:'commander',worker:child.id,text:'Record the request body marker REQUEST_VIEW_FIXTURE.'});
  const observed=await until(()=>call(list),value=>value.requests.some(row=>row.role==='primary'&&row.state==='completed'));
  assert.equal(observed.worker,child.id);assert.equal(observed.session,child.session);
  assert.ok(observed.requests.length>0);assert.ok(!('usage' in observed));assert.ok(!('messages' in observed));
  const details=await Promise.all(observed.requests.map(row=>call('/api/missions/request?'+query+'&id='+row.id)));
  assert.ok(details.some(row=>row.body.includes('REQUEST_VIEW_FIXTURE')));
  assert.ok(details.every(row=>row.method===null&&row.capture.phase==='prepared_for_send'&&!Object.keys(row.headers).includes('authorization')));
  assert.ok(details.some(row=>row.responses.some(event=>event.kind==='text_delta'&&event.text==='Observed the request fixture.')));
  assert.ok(details.every(row=>!JSON.stringify(row.headers).includes('local-offline-demo')));
  await call('/api/missions/requests?worker=commander&session='+child.session,undefined,400);
  await call('/api/missions/request?worker=commander&session='+child.session+'&id='+observed.requests[0].id,undefined,400);
  await call('/api/missions/request?'+query+'&id=missing-request',undefined,404);
  await until(()=>call('/api/missions'),state=>state.workers.find(worker=>worker.id===child.id)?.ready);
  const profile='/api/missions/capabilities?',history='/api/missions/command-receipts?';
  for(const route of [profile,history]){
    await call(route+'worker=commander&session='+child.session,undefined,400);
    await call(route+'worker=reader',undefined,400);
  }
  await call(profile+query+'&project=other',undefined,400);
  const snapshot=await call(profile+query);
  assert.equal(snapshot.command_resource.session_id,child.session);
  assert.notEqual(snapshot.scope,(await call('/api/capabilities')).scope);
  const active=snapshot.subjects.find(s=>s.kind==='model'&&s.data.service.attempts>0);
  assert.ok(active);
  const evidence=await call(profile+query+'&subject='+encodeURIComponent(active.subject_id));
  assert.deepEqual(evidence.subjects,[active]);
  assert.ok(Array.isArray(evidence.evidence));
  const receipts=await call(history+query);
  assert.equal(receipts.session,child.session);
  assert.deepEqual(receipts.scope,snapshot.operator_scope);
  assert.deepEqual(await call(history+query+'&check=1'),receipts.scope);
  const rotated=await command({action:'worker.open',actor:'commander',worker:child.id,new_session:true});
  assert.notEqual(rotated.session,child.session);
  await call('/api/missions/request?worker='+child.id+'&session='+rotated.session+'&id='+observed.requests[0].id,undefined,404);
  const historical=await call(list);
  assert.deepEqual(historical.requests,observed.requests);
  await stop();await start();
  const reopened=await call(profile+query);
  assert.equal(reopened.command_resource.session_id,child.session);
  assert.deepEqual(reopened.operator_scope,receipts.scope);
  assert.deepEqual(await call(history+query),receipts);
  const newer=await call(profile+new URLSearchParams({worker:child.id,session:rotated.session}));
  assert.notEqual(newer.operator_scope.sessionIdentity,receipts.scope.sessionIdentity);
  assert.deepEqual(await call(list),historical,'historical requests and sent input survive coordinator restart');
  assert.deepEqual(await call('/api/missions/request?'+query+'&id='+details[0].id),details[0]);
  assert.ok((await call('/api/missions')).workers.every(worker=>!worker.connected),'request reads never start native Sessions');
});

test('native sample observations retain their last state without inventing a sent prompt',native,async t=>{
  const demo=await startDemo(binary),archive=new Archive(join(demo.root,'sample-view','display.sqlite3'));
  const bench=new Workbench(binary,demo.project,demo.config,archive,true),control=new MissionControl(bench,'http://127.0.0.1:1');
  t.after(async()=>{try{await control.close();await bench.runtime.close();}finally{archive.close();await demo.close();}});
  const command=body=>control.command({operation_id:randomUUID(),...body});
  await command({action:'worker.create',actor:'commander',id:'sample-reader',name:'Sample reader',purpose:'Observe samples.',persona:'Be precise.',methods:'Wait for input.'});
  const worker=await command({action:'worker.open',actor:'commander',worker:'sample-reader'});
  const target=await control.configurationWorkbench(worker.id,worker.session,false),runtime=target.runtime;
  const record=row=>runtime.record({v:1,...row},worker.session);
  await record({type:'sample',role:'primary',request_id:1,state:'started'});
  await record({type:'sample',role:'primary',request_id:1,state:'completed'});
  await record({type:'sample',role:'vision',request_id:2,state:'started'});
  control.inspect=async()=>{throw new Error('Sample-only requests must not inspect or export conversation history.');};
  const observed=await control.requests(worker.id,worker.session);
  assert.ok(!('messages' in observed),'request reads do not depend on conversation export');
  assert.deepEqual(observed.requests.map(row=>[row.role,row.state]),[['primary','completed'],['vision','started']]);
  for(const row of observed.requests){const detail=control.request(worker.id,worker.session,row.id);assert.equal(detail.body,null);assert.equal(detail.method,null);assert.deepEqual(detail.headers,{});}
  await record({type:'model_request',role:'vision',request_id:2,phase:'prepared_for_send',model:'fixture-vision',delivery:'full',
    content:{instructions:'Captured directly.',input:[{role:'user',content:[{type:'input_text',text:'Read the image.'}]}],text:null,previous_response_id:null},
    omitted:['tool_definitions','image_payload'],truncated:false});
  await record({type:'model_response',role:'vision',request_id:2,kind:'text_delta',text:'An observed response.'});
  const updated=control.requests(worker.id,worker.session),detail=control.request(worker.id,worker.session,updated.requests[1].id);
  assert.equal(detail.capture.model,'fixture-vision');assert.deepEqual(detail.responses,[{kind:'text_delta',text:'An observed response.'}]);
});
