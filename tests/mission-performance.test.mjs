import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';
import {Archive} from '../dist/server/storage/archive.js';
import {MissionControl} from '../dist/server/mission/controller.js';
import {Workbench} from '../dist/server/workbench.js';

async function until(predicate){for(let i=0;i<200;i++){if(predicate())return;await delay(10);}throw Error('Fixture did not reach its boundary.');}
async function promptly(promise){return Promise.race([promise,delay(1000).then(()=>{throw Error('Read waited behind native restore.');})]);}
function fixture(t) {
  const project=realpathSync(mkdtempSync(join(tmpdir(),'echidna-mission-read-'))),native=join(project,'.echidna');
  mkdirSync(join(native,'sessions','fixture'),{recursive:true});writeFileSync(join(native,'project.toml'),'fixture');
  writeFileSync(join(native,'research.jsonl'),'');writeFileSync(join(native,'sessions','fixture','events.jsonl'),'');
  const binary=join(project,'cli'),config=join(project,'settings.toml');
  writeFileSync(config,`active_agent_profile="one"
[agent_profiles.one]
primary="p"
vision_mode="disabled"
[providers.p]
model="fixture"
capability_mapping="m"
[capability_mappings.m]
text_input=true
streaming=true
tool_call=true
`);
  writeFileSync(binary,'#!'+process.execPath+'\n'+`
const fs=require('node:fs'),args=process.argv.slice(2),emit=(type,data)=>console.log(JSON.stringify({v:1,type,...data}));
async function unblock(name){while(fs.existsSync(name))await new Promise(resolve=>setTimeout(resolve,5));}
async function main(){
 if(args.includes('list')){console.log(JSON.stringify({sessions:[{session_id:'fixture'}]}));return;}
 if(args.includes('export')){fs.appendFileSync('exports','x');console.log(JSON.stringify({session_id:'fixture',transcript:[{kind:'text',role:'user',text:'Saved history'}]}));return;}
 fs.writeFileSync('restoring','');await unblock('blocked');
 const reader=require('node:readline').createInterface({input:process.stdin});
 emit('session',{session_id:'fixture'});emit('input',{mode:'task'});
 reader.on('line',async line=>{
   if(line==='/agent'){await unblock('binding');emit('message',{text:JSON.stringify({session_id:'fixture',agent_id:'commander',memory:'agent',source:{kind:'builtin',template:'technical_writing'},research_enabled:false})});}
   emit('input',{mode:'task'});
 });
}
main();`,{mode:0o700});
  const archive=new Archive(join(project,'display','display.sqlite3')),bench=new Workbench(binary,project,config,archive);
  const control=new MissionControl(bench,'http://127.0.0.1:1');
  control.store.update('fixture','Fixture worker',{},data=>data.workers.push({id:'commander',name:'Commander',purpose:'Fixture',
    commander:true,project,config,definition:join(project,'agent.toml'),session:'fixture',sessions:['fixture'],created:'fixture'}));
  const workerArchive=new Archive(join(project,'display','command','workers','commander','display','display.sqlite3'));
  workerArchive.session('fixture');workerArchive.close();
  const clear=name=>rmSync(join(project,name),{force:true});
  t.after(async()=>{clear('blocked');clear('binding');try{await control.close();await bench.runtime.close();}finally{archive.close();rmSync(project,{recursive:true,force:true});}});
  return {project,control,bench,mark:name=>writeFileSync(join(project,name),''),clear,
    open:()=>control.command({operation_id:randomUUID(),action:'worker.open',worker:'commander'})};
}

test('board reads remain available through blocked native restore and configuration binding', {timeout:10000},async t=>{
  const f=fixture(t);
  assert.equal((await f.control.inspect('commander')).messages[0].text,'Saved history');
  f.mark('blocked');f.mark('binding');const opening=f.open();
  try {
    await until(()=>existsSync(join(f.project,'restoring')));
    const during=await promptly(f.control.snapshot()),worker=during.workers[0];
    assert.equal(worker.session,'fixture');assert.equal(worker.settings.session,'fixture');assert.equal(worker.ready,false);
    f.clear('blocked');
    await until(()=>f.control.connections.get('commander').runtime.session==='fixture');
    const binding=await promptly(f.control.snapshot());assert.equal(binding.workers[0].settings,null);
    assert.equal(binding.workers[0].ready,false,'an observed Session is not proof of native input readiness');
  } finally {f.clear('blocked');f.clear('binding');await opening;}
  assert.equal(readFileSync(join(f.project,'exports'),'utf8'),'x','opening shares the existing historical display export');
  const connection=f.control.connections.get('commander');
  let release;const blocked=new Promise(resolve=>{release=resolve;});
  const mutation=connection.workbench.exclusive(()=>blocked);
  try {
    await delay(0);
    const settings=await promptly(connection.workbench.composer('fixture'));
    const after=await promptly(f.control.snapshot());assert.equal(settings.session,'fixture');
    assert.equal(after.workers[0].settings.session,'fixture');assert.equal(after.workers[0].ready,true);
  } finally {release();await mutation;}
  const revision=f.control.store.revision,reading=f.control.snapshot();
  f.control.store.update('fixture','Later worker name',{},data=>{data.workers[0].name='New name';});
  const captured=await reading;assert.equal(captured.revision,revision);assert.equal(captured.workers[0].name,'Commander');
  assert.ok(captured.events.every(event=>event.sequence<=revision),'snapshot events and state use the same captured revision');
  assert.equal((await f.control.inspect('commander')).messages[0].text,'Saved history');
});

test('streaming deltas avoid coordinator scans while real turn boundaries finalize attempts', {timeout:10000},async t=>{
  const f=fixture(t);await f.open();await delay(0);
  const {runtime}=f.control.connections.get('commander');
  const original=f.control.store.read.bind(f.control.store);let reads=0;
  f.control.store.read=()=>{reads++;return original();};
  const before=f.bench.events.revision;
  for(let i=0;i<100;i++)await runtime.record({v:1,type:'assistant_delta',text:'x'},'fixture',runtime.running,runtime.appliedSnapshot);
  assert.equal(reads,0,'plain deltas must not SELECT and parse coordinator JSON');
  assert.equal(f.bench.events.revision,before+100,'all display changes still notify observers');
  f.control.store.update('fixture','Running attempt',{},data=>{
    data.missions.push({id:'mission',state:'paused',commander:'commander'});
    data.items.push({id:'task',mission:'mission',state:'running'});
    data.attempts.push({id:'attempt',item:'task',worker:'commander',session:'fixture',state:'running',inputStarted:true,
      ended:null,baselineAudits:[],report:null});
  });
  runtime.inputReady=false;f.control.observed('commander');reads=0;
  await runtime.record({v:1,type:'turn',state:'completed'},'fixture',runtime.running,runtime.appliedSnapshot);
  await runtime.record({v:1,type:'input',mode:'task'},'fixture',runtime.running,runtime.appliedSnapshot);
  assert.ok(reads>0);const attempt=original().attempts[0];assert.equal(attempt.state,'awaiting_report');assert.ok(attempt.ended);
  const cached=f.control.histories.get('commander');cached.read=()=>{throw Error('Active conversations must use runtime messages.');};
  const active=await f.control.inspect('commander');assert.ok(active.messages.some(message=>message.role==='assistant'&&message.text==='x'.repeat(100)));
});

test('board and sidebar reads do not materialize unrelated conversation or billing projections',{timeout:10000},async t=>{
  const f=fixture(t);await f.open();await delay(0);
  const {runtime,archive}=f.control.connections.get('commander');
  const original={state:runtime.state,requests:archive.requests,usages:archive.usages,read:f.control.store.read,settings:f.control.workerSettings};
  try {
  runtime.state=()=>{throw Error('A board read must not project a conversation.');};
  archive.requests=archive.usages=()=>{throw Error('No running attempt needs billing in this fixture.');};
  const board=await f.control.snapshot();assert.equal(board.workers[0].ready,true);
  f.control.store.read=()=>{throw Error('The sidebar must read only worker identities.');};
  f.control.workerSettings=()=>{throw Error('The sidebar must not read model configuration.');};
  const sidebar=f.control.sidebar();assert.equal(sidebar.workers[0].id,'commander');assert.equal(sidebar.workers[0].ready,true);
  assert.equal(sidebar.workers[0].settings,undefined);assert.equal(sidebar.workers[0].project,undefined);
  } finally {runtime.state=original.state;archive.requests=original.requests;archive.usages=original.usages;f.control.store.read=original.read;f.control.workerSettings=original.settings;}
});

test('saved conversation cursors reuse the verified display view and reset after a source change',{timeout:10000},async t=>{
  const f=fixture(t),first=await f.control.inspect('commander','fixture',null);
  assert.equal(first.messages[0].text,'Saved history');
  const cursor={id:first.conversation.id,after:first.conversation.stable};
  const repeated=await f.control.inspect('commander','fixture',cursor);
  assert.deepEqual(repeated.messages,[]);assert.equal(repeated.conversation.total,first.messages.length);
  assert.equal(readFileSync(join(f.project,'exports'),'utf8'),'x','unchanged saved history is exported once');
  writeFileSync(join(f.project,'.echidna','sessions','fixture','events.jsonl'),'\n');
  const changed=await f.control.inspect('commander','fixture',cursor);
  assert.equal(changed.conversation.start,0);assert.notEqual(changed.conversation.id,first.conversation.id);
  assert.deepEqual(changed.messages,first.messages);
  assert.equal(readFileSync(join(f.project,'exports'),'utf8'),'xx');
  await assert.rejects(f.control.inspect('commander','fixture',{id:changed.conversation.id,after:999}),error=>error.statusCode===400);
});
