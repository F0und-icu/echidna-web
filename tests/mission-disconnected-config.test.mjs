import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';
import {parse,stringify} from 'smol-toml';
import {Archive} from '../dist/server/storage/archive.js';
import {startDemo,demoEvents} from '../dist/server/demo/project.js';
import {Workbench} from '../dist/server/workbench.js';
import {MissionControl} from '../dist/server/mission/controller.js';
import {readCapabilities} from '../dist/server/http/capabilities.js';

const binary=process.env.ECHIDNA_BIN;
const selected=doc=>doc.current;
const effort=bytes=>{const config=parse(bytes);return config.capability_mappings[config.providers[config.agent_profiles[config.active_agent_profile].primary].capability_mapping].reasoning_effort;};

test('disconnected worker edits its current saved Session and resumed dispatch uses that exact selection',{
  skip:!binary&&'Set ECHIDNA_BIN for native configuration verification',timeout:120000,
},async t=>{
  let requests=0;
  const demo=await startDemo(binary,{events:(wire,n)=>{requests++;return wire.tools?.length?
    [{type:'response.output_text.delta',delta:'Observed the isolated test assignment.'},
      {type:'response.completed',response:{id:'disconnected-'+n,usage:{input_tokens:300,output_tokens:12}}}]:demoEvents(wire,n);}});
  let archive,bench,control;
  const start=()=>{archive=new Archive(join(demo.root,'disconnected','display.sqlite3'));bench=new Workbench(binary,demo.project,demo.config,archive,true);control=new MissionControl(bench,'http://127.0.0.1:1');};
  const stop=async()=>{try{await control.close();await bench.runtime.close();}finally{archive.close();}};
  start();t.after(async()=>{try{await stop();}finally{await demo.close();}});
  const command=body=>control.command({operation_id:randomUUID(),...body});
  async function until(predicate){for(let i=0;i<500;i++){const board=await control.snapshot();if(predicate(board))return board;await delay(20);}throw Error('Mission did not reach the expected boundary.');}
  const mission=await command({action:'mission.create',title:'Saved configuration',goal:'Observe the saved model choice.',acceptance:['Saved choice used']});
  await until(board=>board.workers.find(worker=>worker.id==='commander').ready);
  await command({action:'worker.create',actor:'commander',id:'reader',name:'Reader',purpose:'Observe one test assignment.',persona:'Use only the assigned scope.',methods:'Read the assignment and report the observation.'});
  const initial=await command({action:'worker.settings',worker:'reader'});
  await command({action:'worker.configure',actor:'commander',worker:'reader',selection:{revision:initial.revision,resourcesRevision:initial.resourcesRevision,
    provider:initial.provider,model:selected(initial).model,effort:'high'}});
  const older=await command({action:'worker.open',actor:'commander',worker:'reader'});
  const olderBench=await control.configurationWorkbench('reader',older.session,false);
  const historical=olderBench.runtime.configuration.read();
  const current=await command({action:'worker.open',actor:'commander',worker:'reader',new_session:true});
  const currentBench=await control.configurationWorkbench('reader',current.session,false);
  const currentDocument=currentBench.runtime.configuration.read();
  assert.notEqual(older.session,current.session);assert.equal(effort(currentDocument.text),'high');
  await stop();start();
  const beforeRequests=requests;
  const resources=parse(await readFile(demo.config,'utf8'));
  resources.providers['shared-new']={...resources.providers.primary};
  await writeFile(demo.config,stringify(resources));
  const disconnected=await command({action:'worker.settings',worker:'reader'});
  assert.equal(disconnected.session,current.session);assert.equal(disconnected.revision,currentDocument.revision);
  assert.equal(selected(disconnected).effort,'high');
  assert.ok(disconnected.providers.some(provider=>provider.id==='shared-new'),'existing disconnected workers see new shared connections');
  const selection={revision:disconnected.revision,resourcesRevision:disconnected.resourcesRevision,provider:'shared-new',model:selected(disconnected).model,effort:'low'};
  await assert.rejects(command({action:'worker.configure',worker:'reader',selection}),/commander manages child Sessions/);
  const target=()=>control.capabilityTarget('reader',current.session);
  const before=target();
  assert.equal(before.revision,currentDocument.revision);
  const saved=await command({action:'worker.configure',actor:'commander',worker:'reader',selection});
  assert.equal(target().config,before.config);
  assert.equal(target().revision,saved.revision);
  assert.equal(control.capabilityTarget('reader',older.session).revision,historical.revision);
  // Supply the exact two observations on opposite sides of the save, without timing the CLI.
  const observations=[before,target()];
  await assert.rejects(readCapabilities({},()=>observations.shift()),{statusCode:409});
  assert.equal(saved.provider,'shared-new');
  assert.equal(selected(saved).effort,'low');assert.notEqual(saved.revision,disconnected.revision);
  await assert.rejects(command({action:'worker.configure',actor:'commander',worker:'reader',selection}),/Settings changed/);
  assert.equal(selected(await command({action:'worker.settings',worker:'reader'})).effort,'low');
  assert.equal(requests,beforeRequests,'reading and editing a disconnected worker sends no model request');
  assert.equal(control.connections.size,0,'configuration does not create or restore a native Session');
  assert.equal(await readFile(historical.path,'utf8'),historical.text,'unrelated historical Session configuration is unchanged');
  assert.equal(effort(await readFile(currentDocument.path,'utf8')),'low');
  assert.equal(effort(await readFile(current.config,'utf8')),'low','new Session defaults follow the selection');
  const item=await command({action:'task.create',mission:mission.id,worker:'reader',title:'Read choice',objective:'Observe this test assignment.',
    acceptance:['Assignment observed'],inputs:[],dependencies:[],resources:[]});
  await command({action:'task.dispatch',item:item.id});
  assert.equal(control.store.read().attempts.length,0,'restart keeps dispatch paused until explicit resume');
  await command({action:'mission.resume',mission:mission.id});
  const completed=await until(board=>board.items.find(row=>row.id===item.id).state==='awaiting_report');
  const attempt=completed.attempts.find(row=>row.item===item.id);
  assert.equal(attempt.session,current.session);assert.equal(attempt.effort,'low');assert.equal(attempt.configRevision,saved.revision);
  assert.equal(effort(await readFile(attempt.configPath,'utf8')),'low');
  assert.equal(selected(completed.workers.find(row=>row.id==='reader').settings).effort,'low');
  assert.equal(await readFile(historical.path,'utf8'),historical.text);
  await command({action:'task.resolve',item:item.id,outcome:'cancelled',reason:'Offline regression complete.'});
  const next=await command({action:'worker.open',actor:'commander',worker:'reader',new_session:true});
  assert.notEqual(next.session,current.session);
  assert.equal(selected(await command({action:'worker.settings',worker:'reader'})).effort,'low');
});
