import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,readdir,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {MissionControl} from '../dist/server/mission/controller.js';

async function fixture(t) {
  const directory=await realpath(await mkdtemp(join(tmpdir(),'echidna-mission-inbox-')));
  const control=new MissionControl({archive:{directory},events:{changed(){}},runtime:{project:directory}},'http://127.0.0.1:1');
  const deliveries=[];
  control.store.update('fixture.identities','Seed identities for deterministic input boundaries',{},data=>{
    for(const id of ['commander','child'])data.workers.push({id,name:id,purpose:'Inbox ordering fixture',commander:id==='commander',
      project:directory,config:join(directory,'unused-config.toml'),definition:join(directory,'unused-agent.toml'),
      session:id+'-session',sessions:[id+'-session'],created:'2026-11-30T00:00:00Z'});
  });
  for(const id of ['commander','child']){
    const runtime={session:id+'-session',active:true,ready:false,lastTurn:'completed',beginShutdown(){},async close(){this.active=false;}};
    // The real pump/store own ordering and delivery state; this boundary fixture models one input per idle turn.
    const workbench={events:{close(){}},async send(session,text,_image,beforeInput){
      assert.equal(runtime.ready,true);assert.equal(session,runtime.session);
      runtime.ready=false;
      await beforeInput();
      deliveries.push({worker:id,text});
    }};
    control.connections.set(id,{runtime,workbench,archive:{close(){}}});
  }
  t.after(async()=>{try{await control.close();}finally{await rm(directory,{recursive:true,force:true});}});
  const seed=messages=>control.store.update('fixture.inbox','Append input observations in durable arrival order',{},data=>data.inbox.push(...messages));
  const idle=(...ids)=>{for(const id of ids)control.connections.get(id).runtime.ready=true;};
  const command=input=>control.command({operation_id:randomUUID(),...input});
  return {control,deliveries,seed,idle,command,directory};
}

const message=(id,worker,kind,text,state='queued')=>({id,worker,kind,text,state,created:'2026-11-30T00:00:00Z'});

async function runningChild(t) {
  const f=await fixture(t),runtime=f.control.connections.get('child').runtime;
  runtime.state=()=>({usage:[]});
  f.control.store.update('fixture.running','Child received the assignment',{},data=>{
    data.missions.push({id:'mission',state:'active',commander:'commander',parallelism:1});
    data.items.push({id:'item',mission:'mission',worker:'child',title:'Task',objective:'Verify',acceptance:['Checked'],state:'running'});
    data.attempts.push({id:'attempt',item:'item',worker:'child',session:runtime.session,state:'running',inputStarted:true,
      ended:null,baselineAudits:[],configurations:[],report:null});
  });
  const artifact=join(f.directory,'evidence.txt');await writeFile(artifact,'checked');
  const submit=()=>f.command({action:'report.submit',actor:'child',attempt:'attempt',summary:'Done',artifacts:[artifact],
    limitations:[],checks:[{criterion:'Checked',result:'passed',evidence:[artifact]}]});
  return {...f,runtime,submit};
}

test('a disconnect during evidence capture keeps the unknown attempt and discards uncommitted snapshots',async t=>{
  const f=await runningChild(t);
  const submission=f.submit();
  await Promise.resolve(); // Start the queued command and reach the first asynchronous evidence read.
  f.runtime.active=false;f.control.observed('child');
  await assert.rejects(submission,/not awaiting a report/);
  const data=f.control.store.read();
  assert.equal(data.attempts[0].state,'unknown');assert.equal(data.items[0].state,'unknown');
  assert.equal(data.reports.length,0);assert.ok(!data.inbox.some(row=>row.reviews));
  assert.deepEqual(await readdir(join(f.control.root,'report-artifacts')),[]);
});

for(const outcome of ['submit','resolve'])test('a late '+outcome+' retires only the matching missing-report notice',async t=>{
  const f=await runningChild(t);
  f.idle('child');f.control.observed('child');
  const notice=f.control.store.read().inbox[0];
  assert.match(notice.text,/awaiting_report/);
  const other={...notice,id:'other',awaitingReport:'unrelated'};
  f.seed([other]);
  const report=outcome==='submit'?await f.submit():null;
  if(!report)await f.command({action:'task.resolve',item:'item',outcome:'failed',reason:'Verified the missing output.'});
  const inbox=f.control.store.read().inbox;
  assert.equal(inbox[0].state,'cancelled');assert.deepEqual(inbox[1],other);
  assert.deepEqual(inbox.filter(row=>row.reviews).map(row=>row.reviews),report?[[report.id]]:[]);
});

test('an earlier child follow-up in the same delivery pass supersedes the missing-report notice',async t=>{
  const f=await runningChild(t);
  f.runtime.appliedConfiguration={bytes:Buffer.from('active_agent_profile="current"\n[agent_profiles.current]\n')};
  f.runtime.appliedRevision='current';
  f.runtime.state=()=>({usage:[],composer:{model:'fixture',effort:'high'},vision:{model:null,route:'disabled'}});
  f.idle('child','commander');f.control.observed('child');
  f.seed([message('followup','child','operator','Finish the evidence.')]);
  await Promise.resolve();await f.control.serial;
  assert.deepEqual(f.deliveries,[{worker:'child',text:'Finish the evidence.'}]);
  const data=f.control.store.read();
  assert.equal(data.attempts[0].state,'running');assert.equal(data.inbox[0].state,'cancelled');
});

test('settled reports share a wake, retain evidence and drop only decisions made before delivery',async t=>{
  const f=await fixture(t);
  const artifact=join(f.directory,'evidence.txt');await writeFile(artifact,'first');
  const extra=join(f.directory,'uncited.txt');await writeFile(extra,'additional material');
  f.control.store.update('fixture.review','Completed children await reports',{},data=>{
    data.missions.push({id:'mission',state:'active',commander:'commander',parallelism:3});
    for(const id of ['a','b','c','d']) {
      data.workers.push({id,sessions:[id+'-session'],session:id+'-session'});
      data.items.push({id,mission:'mission',worker:id,title:id,objective:'Verify '+id,acceptance:['Checked'],state:'awaiting_report'});
      data.attempts.push({id,item:id,session:id+'-session',worker:id,state:'awaiting_report',inputStarted:true,ended:new Date().toISOString()});
    }
  });
  const submit=id=>f.command({action:'report.submit',attempt:id,actor:id,summary:'Reviewed '+id,
    artifacts:id==='a'?[artifact,extra]:[],limitations:[],checks:[{criterion:'Checked',result:'passed',evidence:[id==='a'?artifact:'session:'+id+'-session']}]});
  const decide=(id,decision='accepted')=>f.command({action:'report.review',report:id,decision,review:'Compared with the actual evidence.'});
  const a=await submit('a'),b=await submit('b'),c=await submit('c'),d=await submit('d');
  const pending=()=>f.control.store.read().inbox.filter(row=>row.state==='queued'&&row.reviews);
  assert.deepEqual(pending().map(row=>row.reviews),[[a.id,b.id,c.id,d.id]]);
  await f.command({action:'task.resolve',item:'d',outcome:'cancelled',reason:'Operator cancelled this task.'});
  assert.deepEqual(pending().map(row=>row.reviews),[[a.id,b.id,c.id]]);
  const notice=JSON.parse(pending()[0].text.split('\n')[1]);
  assert.equal(notice.reports[0].artifactCount,2);
  assert.deepEqual(notice.reports[0].artifacts,[{path:artifact,hash:a.artifacts[0].hash,bytes:5}]);
  await writeFile(extra,'changed');
  await assert.rejects(decide(a.id),/artifact changed/);
  assert.deepEqual(pending()[0].reviews,[a.id,b.id,c.id]);
  await decide(a.id,'returned');
  assert.deepEqual(pending()[0].reviews,[b.id,c.id]);
  f.seed([message('operator','commander','operator','A real question')]);
  f.idle('commander');await f.control.pump();
  assert.equal(f.deliveries[0].text,'A real question');
  f.idle('commander');await f.control.pump();
  const sent=f.control.store.read().inbox[0];
  assert.equal(sent.state,'sent');
  assert.deepEqual(JSON.parse(f.deliveries[1].text.split('\n')[1]).reports.map(row=>row.report),[b.id,c.id]);
  await decide(b.id);await decide(c.id);
  assert.deepEqual(f.control.store.read().inbox[0],sent,'a delivered notice remains the original audit record');
  assert.equal(pending().length,0);
});

test('a decision before delivery retires its exact review notice without touching unrelated messages',async t=>{
  const f=await fixture(t);
  f.control.store.update('fixture.review','One completed report',{},data=>{
    data.missions.push({id:'mission',state:'active',commander:'commander'});
    data.items.push({id:'item',mission:'mission',state:'review'});
    data.attempts.push({id:'attempt',worker:'child',item:'item',state:'review',ended:new Date().toISOString()});
    data.reports.push({id:'r',attempt:'attempt',decision:'pending',checks:[],artifacts:[]});
  });
  const rows=[{...message('notice','commander','host','Review r'),reviews:['r']},message('agent','commander','agent','Review r'),
    message('user','commander','operator','Review r'),message('host','commander','host','Review r')];
  f.seed(rows);f.idle('child');
  await f.command({action:'report.review',report:'r',decision:'returned',review:'Please complete the missing check.'});
  const inbox=f.control.store.read().inbox;
  assert.deepEqual(inbox,[{...rows[0],state:'cancelled'},...rows.slice(1)]);
});

test('only the managing commander can request compaction for a blocked child',async t=>{
  const f=await fixture(t);
  for(const {runtime} of f.control.connections.values())runtime.recovery='context';
  await f.command({action:'worker.send',worker:'commander',actor:'child',text:'/compact'});
  await f.command({action:'worker.send',worker:'child',actor:'commander',text:'/compact'});
  f.idle('commander','child');await f.control.pump();
  assert.deepEqual(f.deliveries,[{worker:'child',text:'/compact'}]);
  const [note]=f.control.store.read().inbox;
  assert.match(note.text,/agent message from child/);
  assert.equal(note.state,'queued');
});

test('a context recovery prompt holds queued work until explicit compaction finishes',async t=>{
  const f=await fixture(t);
  const runtime=f.control.connections.get('commander').runtime;
  runtime.recovery='context';runtime.lastTurn=null;
  f.seed([message('draft','commander','operator','Keep this task.'),
    message('inspect','commander','operator','/context'),message('compact','commander','operator','/compact')]);
  for(let i=0;i<3;i++){f.idle('commander');await f.control.pump();}
  assert.deepEqual(f.deliveries.map(row=>row.text),['/context','/compact']);
  assert.equal(f.control.store.read().inbox[0].state,'queued');
  runtime.recovery=undefined;
  await f.control.pump();
  assert.deepEqual(f.deliveries.map(row=>row.text),['/context','/compact','Keep this task.']);
});

test('queued audio retains its filename extension and bytes until the commander input boundary',async t=>{
  const f=await fixture(t),source=join(f.directory,'upload.WAV'),bytes=Buffer.from('RIFF\0\0\0\0WAVEfmt fixture');
  await writeFile(source,bytes);
  await f.control.sendAttachment('commander','commander-session','Transcribe this fixture.',{path:source,name:'录音.WAV',kind:'audio'});
  const queued=f.control.store.read().inbox.at(-1);
  assert.equal(queued.state,'queued');assert.equal(queued.attachment.kind,'audio');assert.match(queued.attachment.path,/\.WAV$/);
  assert.notEqual(queued.attachment.path,source);await rm(source);
  assert.deepEqual(await readFile(queued.attachment.path),bytes,'the queue owns bytes independently of the HTTP temporary file');
  const connection=f.control.connections.get('commander');
  connection.workbench.send=async(session,text,attachment,beforeInput)=>{
    assert.equal(session,'commander-session');assert.equal(text,'Transcribe this fixture.');
    assert.match(attachment.path,/\.WAV$/);assert.deepEqual(await readFile(attachment.path),bytes);
    await beforeInput();connection.runtime.ready=false;
  };
  f.idle('commander');await f.control.pump();
  assert.equal(f.control.store.read().inbox.at(-1).state,'sent');
  await assert.rejects(readFile(queued.attachment.path),{code:'ENOENT'});
});

test('each target receives controls, then operator input, then other messages in stable FIFO order',async t=>{
  const f=await fixture(t);
  const records=[
    message('main-host-1','commander','host','main report one'),
    message('child-agent-1','child','agent','child follow-up one'),
    message('main-operator-1','commander','operator','main user instruction one'),
    message('child-operator-1','child','operator','child user instruction one'),
    message('main-control-1','commander','agent','/agent reload'),
    message('child-control-1','child','operator',' /context '),
    message('already-sent','commander','operator','This input was delivered earlier.','sent'),
    message('unknown','child','operator','The earlier delivery outcome is unknown.','unknown'),
    message('main-agent-2','commander','agent','main agent reply two'),
    message('child-host-2','child','host','child report two'),
    message('main-control-2','commander','operator','/resume'),
    message('child-control-2','child','agent','/agent reload'),
    message('main-operator-2','commander','operator','/resume is a topic, not this exact control'),
    message('child-operator-2','child','operator','child user instruction two'),
    message('cancelled','commander','host','Cancelled notification.','cancelled'),
  ];
  f.seed(records);
  const expected={commander:['/agent reload','/resume','main user instruction one','/resume is a topic, not this exact control','main report one','main agent reply two'],
    child:[' /context ','/agent reload','child user instruction one','child user instruction two','child follow-up one','child report two']};
  for(let boundary=0;boundary<6;boundary++){
    f.idle('commander','child');await f.control.pump();
    for(const [worker,texts] of Object.entries(expected))assert.deepEqual(f.deliveries.filter(row=>row.worker===worker).map(row=>row.text),texts.slice(0,boundary+1));
  }
  const after=f.control.store.read().inbox;
  assert.deepEqual(after.map(row=>row.id),records.map(row=>row.id),'priority changes delivery, not persisted arrival order');
  assert.deepEqual(after.map(({state,...row})=>row),records.map(({state,...row})=>row),'original text, source and time are unchanged');
  for(const record of records.filter(row=>row.state!=='queued'))assert.deepEqual(after.find(row=>row.id===record.id),record);
  assert.ok(after.filter(row=>records.find(original=>original.id===row.id).state==='queued').every(row=>row.state==='sent'));
});

test('new high-priority input waits for the next idle boundary and never replaces an already delivered message',async t=>{
  const f=await fixture(t);
  f.seed([message('old-notice','commander','host','Older ordinary notification.'),
    message('new-user','commander','operator','New user instruction.')]);
  await f.control.pump();
  assert.deepEqual(f.deliveries,[],'a busy Session is not interrupted by queued input');
  f.idle('commander');await f.control.pump();
  assert.deepEqual(f.deliveries,[{worker:'commander',text:'New user instruction.'}]);
  const delivered=f.control.store.read().inbox.find(row=>row.id==='new-user');
  f.seed([message('later-control','commander','agent','/context')]);
  await f.control.pump();
  assert.equal(f.deliveries.length,1,'a later control does not preempt an in-flight turn');
  assert.deepEqual(f.control.store.read().inbox.find(row=>row.id==='new-user'),delivered);
  f.idle('commander');await f.control.pump();
  assert.equal(f.deliveries.at(-1).text,'/context');
  f.idle('commander');await f.control.pump();
  assert.equal(f.deliveries.at(-1).text,'Older ordinary notification.');
  assert.deepEqual(f.control.store.read().inbox.find(row=>row.id==='new-user'),delivered);
});

test('commander may cancel its queued notifications but cannot cancel operator, sent or unknown messages',async t=>{
  const f=await fixture(t);
  const rows=[message('self-host','commander','host','Obsolete self notification.'),
    message('self-agent','commander','agent','Obsolete agent reply.'),
    message('child-agent','child','agent','Obsolete child follow-up.'),
    message('self-user','commander','operator','Retain the user instruction.'),
    message('child-user','child','operator','Retain the child user instruction.'),
    message('self-sent','commander','host','Already sent.','sent'),
    message('self-unknown','commander','agent','Unconfirmed delivery.','unknown')];
  f.seed(rows);
  const cancel=id=>({action:'message.cancel',actor:'commander',message:id,reason:'A verified outcome made this queued notification obsolete.'});
  for(const actor of [undefined,'child'])await assert.rejects(f.command({...cancel('self-host'),actor}),error=>error.statusCode===409);
  for(const id of ['self-host','self-agent','child-agent']){
    const input={...cancel(id),operation_id:randomUUID()},result=await f.command(input);
    assert.deepEqual(await f.command(input),result);
    const record=f.control.store.read().inbox.find(row=>row.id===id);
    assert.equal(record.state,'cancelled');assert.equal(record.text,rows.find(row=>row.id===id).text);
  }
  for(const id of ['self-user','child-user','self-sent','self-unknown']){
    await assert.rejects(f.command(cancel(id)),error=>error.statusCode===409);
    assert.deepEqual(f.control.store.read().inbox.find(row=>row.id===id),rows.find(row=>row.id===id));
  }
  assert.deepEqual(f.deliveries,[],'cancellation never opens or submits input to either Session');
  f.idle('commander','child');await f.control.pump();
  assert.deepEqual(f.deliveries,[{worker:'commander',text:'Retain the user instruction.'},{worker:'child',text:'Retain the child user instruction.'}]);
  assert.equal(f.control.store.events().filter(event=>event.kind==='message.cancelled').length,3);
});
