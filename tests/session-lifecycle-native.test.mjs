import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,readFile,rename,writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {promisify} from 'node:util';
import test from 'node:test';
import {Archive} from '../dist/server/storage/archive.js';
import {Workbench} from '../dist/server/workbench.js';
import {MissionControl} from '../dist/server/mission/controller.js';
import {startDemo,demoEvents} from '../dist/server/demo/project.js';
import {sessionLifecycleInput} from '../dist/server/storage/session-lifecycle.js';
import {nativeSessionDeletion} from '../dist/server/cli/session-delete.js';

const binary=process.env.ECHIDNA_BIN,options={skip:!binary&&'Set ECHIDNA_BIN for native lifecycle verification',timeout:120000};
const reply=(wire,n)=>wire.tools?.length?[{type:'response.output_text.delta',delta:'Observed the bounded input.'},
  {type:'response.completed',response:{id:'lifecycle-'+n,usage:{input_tokens:300,output_tokens:10}}}]:demoEvents(wire,n);
async function until(read,predicate){for(let n=0;n<700;n++){const state=await read();if(predicate(state))return state;await wait(20);}throw Error('Lifecycle fixture did not reach its input boundary.');}

test('native leases protect the target; restore stays offline and historical deletion keeps the current Chat connected',options,async t=>{
  let enter,release,blockedOnce=false,memoryRead=false;
  const entered=new Promise(resolve=>{enter=resolve;}),blocked=new Promise(resolve=>{release=resolve;});
  const demo=await startDemo(binary,{async events(wire,n){
    if(!blockedOnce){blockedOnce=true;enter();await blocked;}
    if(wire.tools?.length&&!memoryRead) {
      memoryRead=true;
      return [{type:'response.output_item.done',item:{type:'function_call',call_id:'retained-memory',name:'memory_read',
        arguments:JSON.stringify({path:'core.md',event_id:'retained-memory-import'})}},reply(wire,n).at(-1)];
    }
    return reply(wire,n);
  }});
  const archive=new Archive(join(demo.root,'lifecycle','display.sqlite3')),bench=new Workbench(binary,demo.project,demo.config,archive,true);
  t.after(async()=>{release();try{await bench.runtime.close();}finally{archive.close();await demo.close();}});
  await bench.newChat();const first=bench.runtime.session;
  await assert.rejects(nativeSessionDeletion(binary,bench.runtime.project,first),error=>error.statusCode===409&&error.message.includes('[active_session]'));
  const memory=join(demo.project,'.echidna','memory','agents',bench.runtime.agentId,'core.md');
  await mkdir(dirname(memory),{recursive:true});await writeFile(memory,'# Retained knowledge\nUnrelated typed Memory history.\n');
  await bench.send(first,'Observe one bounded input.');await entered;
  await assert.rejects(bench.manageSession(sessionLifecycleInput({id:first,action:'archive'})),/running Session/);
  release();await until(()=>bench.state(),state=>state.ready);
  assert.ok(archive.requests(first).length>0);
  const providerBefore=await readFile(demo.config,'utf8');
  await bench.manageSession(sessionLifecycleInput({id:first,action:'archive'}));
  assert.equal(bench.runtime.session,null);assert.equal(bench.runtime.active,false);assert.equal(archive.status(first),'archived');
  await assert.rejects(bench.switch(first),/Restore this archived/);
  await bench.manageSession(sessionLifecycleInput({id:first,action:'restore'}));
  assert.equal(bench.runtime.active,false);assert.equal(bench.runtime.session,null);
  await bench.switch(first);
  const research=join(demo.project,'.echidna','research.jsonl'),researchBefore=await readFile(research);
  assert.ok(researchBefore.length>0,'the task imported real typed Memory history');
  await bench.newChat();const second=bench.runtime.session;
  await bench.send(second,'Keep the other Session.');await until(()=>bench.state(),state=>state.ready);
  await bench.manageSession(sessionLifecycleInput({id:first,action:'delete',confirm:first}));
  assert.equal(bench.runtime.session,second);assert.equal(bench.runtime.ready,true);
  assert.ok(bench.state().messages.some(message=>message.text.includes('Keep the other Session.')));
  assert.equal(bench.state().sessions.find(session=>session.id===first).status,'deleted');
  assert.equal(existsSync(join(demo.project,'.echidna','sessions',first)),false);
  assert.equal(existsSync(join(demo.project,'.echidna','sessions',second,'events.jsonl')),true);
  await assert.rejects(bench.switch(first),error=>error.statusCode===410);
  assert.equal(await readFile(demo.config,'utf8'),providerBefore);
  assert.deepEqual(await readFile(research),researchBefore,'unrelated typed history remains byte-identical');
  assert.equal(await readFile(memory,'utf8'),'# Retained knowledge\nUnrelated typed Memory history.\n');
  await bench.runtime.discover();assert.equal(bench.state().sessions.find(session=>session.id===first).status,'deleted');
});

for(const scenario of ['external Native deletion','legacy staged deletion'])
test('a restarted workbench completes its own remaining Web cleanup after '+scenario,options,async t=>{
  const demo=await startDemo(binary,{events:reply}),database=join(demo.root,'external-delete','display.sqlite3');
  let archive=new Archive(database),bench=new Workbench(binary,demo.project,demo.config,archive,true);
  t.after(async()=>{try{await bench.runtime.close();}finally{archive.close();await demo.close();}});
  await bench.switch(null);const session=bench.runtime.session;
  await bench.send(session,'Retain only this Web-owned record.');await until(()=>bench.state(),state=>state.ready);
  await bench.runtime.close();
  if(scenario==='external Native deletion') {
    const {stdout}=await promisify(execFile)(binary,['session','delete',session],{cwd:demo.project});
    assert.equal(JSON.parse(stdout).status,'deleted');
  } else {
    archive.setStatus(session,'deleting');
    const stage=join(demo.project,'.echidna','.web-session-delete-'+createHash('sha256').update(session).digest('hex'));
    await mkdir(stage);await rename(join(demo.project,'.echidna','sessions',session),join(stage,'session'));
  }
  archive.close();
  archive=new Archive(database);bench=new Workbench(binary,demo.project,demo.config,archive,true);await bench.runtime.discover();
  assert.equal(bench.state().sessions.find(row=>row.id===session).status,scenario==='external Native deletion'?'active':'deleting');
  await assert.rejects(bench.manageSession(sessionLifecycleInput({id:'unknown-session',action:'delete',confirm:'unknown-session'})),/Unknown Session/);
  await bench.manageSession(sessionLifecycleInput({id:session,action:'delete',confirm:session}));
  assert.equal(archive.status(session),'deleted');
});

test('completed Mission Session deletion preserves accepted artifacts and identity while rejecting escaped configuration paths',options,async t=>{
  const demo=await startDemo(binary,{events:reply}),database=join(demo.root,'mission-lifecycle','display.sqlite3');
  let archive=new Archive(database),bench=new Workbench(binary,demo.project,demo.config,archive,true),control=new MissionControl(bench,'http://127.0.0.1:1');
  t.after(async()=>{try{await control.close();await bench.runtime.close();}finally{archive.close();await demo.close();}});
  const command=body=>control.command({operation_id:randomUUID(),...body});
  const mission=await command({action:'mission.create',title:'Lifecycle',goal:'Observe one artifact.',acceptance:['Artifact accepted']});
  await until(()=>control.snapshot(),board=>board.workers.find(worker=>worker.id==='commander')?.ready);
  const worker=await command({action:'worker.create',actor:'commander',id:'reader',name:'Reader',purpose:'Observe one result.',persona:'Be precise.',methods:'Observe and report evidence.'});
  const item=await command({action:'task.create',mission:mission.id,worker:worker.id,title:'Observe',objective:'Observe the bounded assignment.',acceptance:['Result recorded'],inputs:[],dependencies:[],resources:[]});
  await command({action:'task.dispatch',item:item.id});
  const board=await until(()=>control.snapshot(),state=>state.items.find(row=>row.id===item.id).state==='awaiting_report');
  const attempt=board.attempts.find(row=>row.item===item.id),session=attempt.session,configPath=attempt.configPath;
  await assert.rejects(control.manageSession(worker.id,sessionLifecycleInput({id:session,action:'archive'})),/unfinished mission/);
  const artifact=join(worker.project,'result.txt');await writeFile(artifact,'Retained accepted artifact.');
  const report=await command({action:'report.submit',attempt:attempt.id,summary:'Observed the artifact.',artifacts:[artifact],limitations:[],checks:[{criterion:'Result recorded',result:'passed',evidence:[artifact]}]});
  await command({action:'report.review',report:report.id,decision:'accepted',review:'Read the retained result.'});
  await command({action:'mission.finish',mission:mission.id,report:'Accepted the artifact.',verification:[{criterion:'Artifact accepted',reports:[report.id]}]});
  const before=control.store.read().reports;
  await control.manageSession(worker.id,sessionLifecycleInput({id:session,action:'archive'}));
  assert.equal(control.store.read().workers.find(row=>row.id===worker.id).session,null);
  assert.ok((await control.inspect(worker.id,session)).messages.length);
  await control.manageSession(worker.id,sessionLifecycleInput({id:session,action:'restore'}));
  assert.equal(control.store.read().workers.find(row=>row.id===worker.id).session,session);
  assert.equal(control.connections.has(worker.id),false,'archival releases the connection and restoring visibility does not start a runtime');
  const reopened=await command({action:'worker.open',actor:'commander',worker:worker.id,new_session:false});
  assert.equal(reopened.session,session,'opening the restored current Session preserves its native ID');
  assert.equal(control.connections.get(worker.id).runtime.session,session);
  const outside=join(demo.root,'outside.toml');await writeFile(outside,'untouched');
  control.store.update('fixture','Inject escaped recorded path',{},data=>{data.attempts.find(row=>row.id===attempt.id).configPath=outside;});
  await assert.rejects(control.manageSession(worker.id,sessionLifecycleInput({id:session,action:'delete',confirm:session})),/does not belong to this worker/);
  assert.equal(await readFile(outside,'utf8'),'untouched');assert.equal(existsSync(join(worker.project,'.echidna','sessions',session,'events.jsonl')),true);
  control.store.update('fixture','Restore owned recorded path',{},data=>{data.attempts.find(row=>row.id===attempt.id).configPath=configPath;});
  const childArchive=control.connections.get(worker.id).archive;
  childArchive.purgeSession=()=>{throw new Error('injected final archive failure');};
  await assert.rejects(control.manageSession(worker.id,sessionLifecycleInput({id:session,action:'delete',confirm:session})),/injected final archive failure/);
  const incomplete=(await control.snapshot()).workers.find(row=>row.id===worker.id);
  assert.equal(incomplete.sessionStates[session],'deleting');assert.equal(incomplete.settings,null);
  await assert.rejects(command({action:'worker.open',actor:'commander',worker:worker.id,new_session:true}),error=>error.statusCode===410);
  await control.close();await bench.runtime.close();archive.close();
  archive=new Archive(database);bench=new Workbench(binary,demo.project,demo.config,archive,true);control=new MissionControl(bench,'http://127.0.0.1:1');
  assert.equal((await control.snapshot()).workers.find(row=>row.id===worker.id).sessionStates[session],'deleting');
  await control.manageSession(worker.id,sessionLifecycleInput({id:session,action:'delete',confirm:session}));
  const after=control.store.read(),saved=after.attempts.find(row=>row.id===attempt.id);
  assert.deepEqual(after.reports,before);assert.equal(saved.session,session);assert.equal(saved.model,attempt.model);
  assert.equal(saved.configPath,null);assert.deepEqual(saved.configurations,[]);assert.deepEqual(saved.usage,[]);
  assert.equal(existsSync(configPath),false);assert.equal(await readFile(artifact,'utf8'),'Retained accepted artifact.');
  assert.equal((await control.artifact(report.id,0)).bytes.toString(),'Retained accepted artifact.');
  await assert.rejects(control.inspect(worker.id,session),error=>error.statusCode===410);
  assert.equal((await control.snapshot()).workers.find(row=>row.id===worker.id).sessionStates[session],'deleted');
});
