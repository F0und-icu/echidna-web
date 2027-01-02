import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,readdir,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {MissionControl} from '../dist/server/mission/controller.js';
import {attemptPlan} from '../dist/server/mission/planning.js';
import {evidence,verifyReport} from '../dist/server/mission/reports.js';

async function fixture(t) {
  const directory=await realpath(await mkdtemp(join(tmpdir(),'echidna-mission-inbox-')));
  const open=()=>new MissionControl({archive:{directory},events:{changed(){}},runtime:{project:directory}},'http://127.0.0.1:1');
  let control=open();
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
  return {control,deliveries,seed,idle,command,directory,restart:async()=>{await control.close();control=open();return control;}};
}

const message=(id,worker,kind,text,state='queued')=>({id,worker,kind,text,state,created:'2026-11-30T00:00:00Z'});

async function acceptedIdea(t) {
  const f=await fixture(t);
  f.idle('child');
  f.control.store.update('fixture.idea','Compare two causes',{},data=>{
    data.workers.push({...data.workers.find(w=>w.id==='child'),id:'peer',session:'peer-session',sessions:['peer-session']});
    data.missions.push({id:'m',goal:'Restore the missing rows',state:'active',acceptance:['Rows visible'],commander:'commander',parallelism:2});
    for(const id of ['rows','sort']) {
      const worker=id==='rows'?'child':'peer';
      data.items.push({id,mission:'m',state:'awaiting_report',title:id,objective:'Check '+id,acceptance:['Checked'],
        ...(id==='rows'?{question:'Were rows lost on import?'}:{}),worker,dependencies:[],resources:[],inputs:[],dispatched:true,blocker:null});
      data.attempts.push({id:'a-'+id,item:id,session:worker+'-session',worker,state:'awaiting_report',inputStarted:true,ended:new Date().toISOString()});
    }
  });
  const submit=(id,summary)=>f.command({action:'report.submit',attempt:'a-'+id,summary,artifacts:[],limitations:[],
    checks:[{criterion:'Checked',result:'passed',evidence:['session:'+(id==='rows'?'child':'peer')+'-session']}]});
  const rows=await submit('rows','[excluded] All rows were imported.'),sort=await submit('sort','Sorting preserved the row IDs.');
  const accept=report=>f.command({action:'report.review',report:report.id,decision:'accepted',review:'Checked the recorded IDs.'});
  const read=()=>f.control.store.read();
  const pending=()=>read().inbox.filter(row=>row.plan&&row.state==='queued');
  const advance=(reports,body)=>f.command({action:'task.advance',mission:'m',actor:'commander',reports,reason:'Next check',...body});
  const follow={title:'Filter',question:'Does filtering hide the row?',workers:['child'],objective:'Compare before and after.',acceptance:['Checked'],inputs:[],resources:[]};
  const finish=reports=>f.command({action:'mission.finish',mission:'m',report:'Verified the rows.',verification:[{criterion:'Rows visible',reports}]});
  return {...f,read,pending,advance,follow,accept,rows,sort,finish};
}

test('accepted leaves ask once for a decision, merge adjacent findings and preserve sent input',async t=>{
  const f=await acceptedIdea(t);
  const result=await f.accept(f.rows);
  assert.equal(result.decision,'accepted');
  assert.equal(result.next.report,f.rows.id);
  assert.match(result.next.instruction,/task_advance.*mission_finish/);
  await f.accept(f.sort);
  assert.deepEqual(f.pending().map(r=>r.plan),[[f.rows.id,f.sort.id]]);
  assert.ok(!f.pending()[0].text.includes(f.read().missions[0].goal),'a reminder only expands when sent');
  f.idle('commander');
  await f.control.pump();
  const notice=JSON.parse(f.deliveries[0].text.split('\n')[1]);
  assert.equal(notice.goal,f.read().missions[0].goal);
  assert.deepEqual(notice.findings.map(r=>r.report),[f.rows.id,f.sort.id]);
  assert.equal(notice.findings[0].conclusion,'excluded');
  assert.ok(!('summary' in notice.findings[0]),'the follow-up references the reviewed report without repeating its contents');
  assert.deepEqual(notice.criteria,['Rows visible']);
  const sent=f.read().inbox.find(r=>r.plan);
  f.idle('commander');await f.control.pump();
  assert.equal(f.deliveries.length,1,'no model polling for a missed choice');
  f.control.connections.get('child').runtime.ready=false;
  await f.advance([f.rows.id,f.sort.id],{tasks:[f.follow]});
  assert.deepEqual(f.read().inbox.find(r=>r.plan),sent);
});

test('task.advance publishes one atomic fork from accepted evidence, including an ordinary report',async t=>{
  const f=await acceptedIdea(t),reports=[f.rows.id,f.sort.id],tasks=[f.follow,{...f.follow,workers:undefined,worker:'child',title:'Check blank keys'}];
  await f.accept(f.rows);
  await assert.rejects(f.advance(reports,{tasks}),/accepted report/);
  await f.accept(f.sort);
  for(const bad of [[],[f.rows.id,f.rows.id]])await assert.rejects(f.advance(bad,{tasks}),/distinct/);
  await assert.rejects(f.advance(reports,{actor:'child',tasks}),/commander/);
  await assert.rejects(f.advance(reports,{tasks:[]}),/at least one/);
  await assert.rejects(f.advance(reports,{reason:' ',tasks}),/reason/);
  await assert.rejects(f.advance(reports,{tasks:[f.follow,{...f.follow,acceptance:[]}]}),/criteria/);
  await assert.rejects(f.advance(reports,{tasks:[{...f.follow,dependencies:[]}]}),/dependencies/);
  await assert.rejects(f.advance(reports,{tasks,stop:'excluded'}),/either/);
  assert.equal(f.read().items.length,2);
  assert.equal(f.pending().length,1);
  f.control.connections.get('child').runtime.ready=false;
  const input={tasks,operation_id:randomUUID()},result=await f.advance(reports,input);
  assert.equal(result.published.length,2);
  assert.deepEqual(await f.advance(reports,input),result);
  const next=f.read().items.slice(2);
  assert.deepEqual(next.map(task=>task.id),result.published);
  for(const task of next){
    assert.equal(task.dispatched,true);
    assert.deepEqual(task.dependencies,['rows','sort']);
    assert.deepEqual(task.decisions[0].reports,reports);
    assert.equal(task.decisions[0].reason,'Next check');
    assert.equal(f.control.taskReason(task,f.read()),null);
  }
  assert.equal(f.pending().length,0);
  assert.ok(!f.read().inbox.find(row=>row.plan).text.includes(f.read().missions[0].goal),'an immediate decision keeps the brief out of cancelled history');
  await assert.rejects(f.advance([f.rows.id],{stop:'excluded'}),/downstream/);
  assert.equal(f.read().attempts.length,2);
});

test('branch decisions retire only the matching planning reminder and blocked evidence cannot close the goal',async t=>{
  const f=await acceptedIdea(t);
  await f.accept(f.rows);await f.accept(f.sort);
  await assert.rejects(f.finish([f.sort.id]),/exploration/);
  await f.advance([f.rows.id],{stop:'excluded',reason:'The import retained the row.'});
  assert.deepEqual(f.pending().map(r=>r.plan),[[f.sort.id]]);
  await f.advance([f.sort.id],{stop:'blocked',reason:'Need a sample.',reopen_condition:'The sample becomes available.'});
  assert.equal(f.pending().length,0);
  await assert.rejects(f.finish([f.sort.id]),/blocked/);
  await assert.rejects(f.advance([f.sort.id],{stop:'resolved',reason:'A new sample became available.'}),/branch is closed/);
  await assert.rejects(f.finish([f.rows.id]),/excluded/);
  await f.command({action:'mission.finish',mission:'m',report:'The missing sample prevented verification.',
    verification:[],unmet_criteria:['Rows visible']});
  const graph=f.control.graph('m');
  assert.deepEqual(graph.paths,[]);
  assert.deepEqual(f.read().missions[0].unmet_criteria,['Rows visible']);
  assert.equal(graph.tasks.some(r=>r.needsPlan),false);
  await assert.rejects(f.advance([f.sort.id],{tasks:[f.follow]}),/complete/);
});

test('accepting a refutation closes unstarted descendants and preserves the versioned subject record',async t=>{
  const f=await acceptedIdea(t);
  f.control.store.update('fixture.proposition','A versioned claim with two dependent drafts',{},data=>{
    const item=data.items.find(i=>i.id==='rows');
    Object.assign(item,{subjects:['pv:importer@2'],proposition:{statement:item.question,version:'2',boundary:'CSV input',check:'Checked'}});
    for(const attempt of data.attempts)attempt.usage=[];
    for(const [id,parent] of [['next','rows'],['last','next']])
      data.items.push({...item,id,state:'queued',dependencies:[parent],dispatched:false,question:undefined,proposition:undefined});
  });
  await f.accept(f.rows);
  assert.deepEqual(f.read().items.slice(-2).map(i=>[i.state,i.closedBy]),[['cancelled','rows'],['cancelled','next']]);
  const {entries}=await f.command({action:'knowledge.search',mission:'m',actor:'commander',query:'pv:importer@2'});
  assert.equal(entries[0].conclusion,'excluded');
  assert.equal(entries[0].version,'2');
  assert.equal(entries[0].criterion,'Checked');
  await f.accept(f.sort);
  await assert.rejects(f.finish([f.sort.id]),/independent review/);
});

test('independent work can start before a report without reusing, accepting or cancelling the first idea',async t=>{
  const f=await acceptedIdea(t);
  await f.command({action:'mission.pause',mission:'m'});
  await assert.rejects(f.advance([],{tasks:[f.follow]}),/nonempty report IDs/);
  await assert.rejects(f.advance([],{reframe:true,stop:'resolved'}),/independent tasks/);
  const {published}=await f.advance([],{reframe:true,tasks:[f.follow]});
  const state=f.read(),route=state.items.find(i=>i.id===published[0]);
  assert.deepEqual(route.dependencies,[]);assert.deepEqual(route.reframe.reports,[]);
  assert.equal(state.items[0].state,'review');assert.equal(state.reports[0].decision,'pending');
  assert.equal(state.missions[0].goal,'Restore the missing rows');
  assert.deepEqual(state.missions[0].acceptance,['Rows visible']);
  await assert.rejects(f.finish([f.rows.id]),/accepted or explicitly cancelled/);
});

test('advancing requires a current same-mission finding and a synchronized assignee',async t=>{
  const f=await acceptedIdea(t);
  await f.accept(f.rows);await f.accept(f.sort);
  f.control.store.update('fixture.history','Prior mission and a superseded attempt',{},data=>{
    data.missions.unshift({id:'prior',state:'completed',verification:[{criterion:'Earlier proof',reports:['prior-r']}]});
    data.items.unshift({...data.items[0],mission:'prior',id:'prior-item'});
    for(const [id,item] of [['prior','prior-item'],['stale','rows']]){
      data.attempts.unshift({id,item,state:'accepted',report:id+'-r'});
      data.reports.unshift({id:id+'-r',attempt:id,decision:'accepted',artifacts:[]});
    }
    data.workers.find(w=>w.id==='child').defaultsSyncSession='child-session';
  });
  const tasks=[f.follow,{...f.follow,workers:undefined,worker:'child'}];
  for(const id of ['prior-r','stale-r'])await assert.rejects(f.advance([id],{tasks}),/current accepted/);
  await assert.rejects(f.advance([f.rows.id],{tasks}),/synchronized/);
  assert.equal(f.read().items.length,3,'an invalid assignee blocks the complete fork');
  assert.deepEqual(f.pending()[0].plan,[f.rows.id,f.sort.id]);
  assert.deepEqual(f.control.graph('m').paths,[]);
  assert.deepEqual(f.control.graph('prior').paths,[{mission:'prior',criterion:'Earlier proof',ends:['prior-item'],items:['prior-item']}]);
  await assert.rejects(f.command({action:'mission.finish',mission:'m',actor:'child',report:'Done.',
    verification:[{criterion:'Rows visible',reports:[f.rows.id,f.sort.id]}]}),/commander/);
});

test('only cancellation of the last published route reopens its parent, and a draft can take it over',async t=>{
  const f=await acceptedIdea(t);
  await f.command({action:'mission.pause',mission:'m'});
  await f.accept(f.rows);await f.accept(f.sort);
  const {published}=await f.advance([f.rows.id],{tasks:[f.follow,{...f.follow,title:'Other route'}]});
  const draft=await f.command({action:'task.create',mission:'m',...f.follow,dependencies:['rows']});
  const cancel=item=>f.command({action:'task.resolve',item,outcome:'cancelled',reason:'Superseded.'});
  const next=()=>f.control.graph('m').tasks.find(r=>r.item==='rows').needsPlan;
  await cancel(published[0]);
  assert.equal(next(),undefined);
  assert.deepEqual(f.pending()[0].plan,[f.sort.id]);
  await cancel(published[1]);
  assert.equal(next(),true);
  assert.deepEqual(f.pending()[0].plan,[f.sort.id,f.rows.id]);
  await f.command({action:'task.publish',items:[draft.id],decision:{reports:[f.rows.id],reason:'Use a narrower input.'}});
  assert.equal(next(),undefined);
  assert.deepEqual(f.pending()[0].plan,[f.sort.id]);
  await f.command({action:'task.block',item:draft.id,reason:'The new sample needs a different comparison.'});
  assert.equal(next(),true);
  assert.deepEqual(f.pending()[0].plan,[f.sort.id,f.rows.id]);
  await cancel(draft.id);
  assert.deepEqual(f.pending()[0].plan,[f.sort.id,f.rows.id],'cancelling a held draft does not repeat the planning input');
  f.idle('commander');await f.control.pump();
  assert.deepEqual(f.deliveries,[],'paused missions send neither planning nor worker inputs');
  const control=await f.restart();
  assert.equal(control.store.read().missions[0].state,'paused');
  assert.deepEqual(control.store.read().inbox.filter(r=>r.plan&&r.state==='queued').map(r=>r.plan),[[f.sort.id,f.rows.id]]);
});

test('a new review precedes planning, and uncertain planning inputs never change or replay',async t=>{
  const f=await acceptedIdea(t);
  await f.accept(f.rows);
  f.idle('commander');await f.control.queue(()=>f.control.pump());
  assert.equal(JSON.parse(f.deliveries[0].text.split('\n')[1]).reports[0].report,f.sort.id);
  await f.accept(f.sort);
  const bench=f.control.connections.get('commander').workbench,send=bench.send;
  bench.send=async(...args)=>{await send(...args);throw Error('Delivery confirmation lost');};
  f.idle('commander');await f.control.pump();
  const unknown=f.read().inbox.find(r=>r.plan);
  assert.equal(unknown.state,'unknown');
  f.idle('commander');await f.control.pump();
  await assert.rejects(f.finish([f.rows.id,f.sort.id]),/excluded finding cannot verify the goal/);
  await f.advance([f.rows.id],{stop:'excluded'});
  await f.finish([f.sort.id]);
  assert.deepEqual(f.read().inbox.find(r=>r.plan),unknown);
  assert.equal(f.deliveries.length,2);
});

async function runningChild(t) {
  const f=await fixture(t),runtime=f.control.connections.get('child').runtime;
  // This pump fixture has no CLI. Require the original task at the check
  // boundary. The native graph suite exercises both approval and refusal.
  f.control.checkExecution=async(worker,connection,item)=>{
    assert.equal(worker.id,'child');assert.equal(connection.runtime,runtime);assert.equal(item.id,'item');
  };
  runtime.state=()=>({usage:[]});
  f.control.store.update('fixture.running','Child received the assignment',{},data=>{
    data.missions.push({id:'mission',state:'active',commander:'commander',parallelism:1});
    data.items.push({id:'item',mission:'mission',worker:'child',title:'Task',objective:'Verify',acceptance:['Checked'],state:'running',
      inputs:[],resources:['scratch'],dependencies:[],dispatched:true,blocker:null});
    data.attempts.push({id:'attempt',item:'item',worker:'child',session:runtime.session,state:'running',inputStarted:true,
      ended:null,baselineAudits:[],configurations:[],report:null});
  });
  const artifact=join(f.directory,'evidence.txt');await writeFile(artifact,'checked');
  const submit=()=>f.command({action:'report.submit',actor:'child',attempt:'attempt',summary:'Done',artifacts:[artifact],
    limitations:[],checks:[{criterion:'Checked',result:'passed',evidence:[artifact]}]});
  return {...f,runtime,submit};
}

async function waitingChild(t,receipt) {
  const f=await runningChild(t);
  if(receipt) {
    f.runtime.overview=()=>({activity:'Resuming work',activityTime:new Date().toISOString()});
    f.runtime.lastToolResult=receipt;
    f.control.store.update('fixture.checkpoint','Work returned before blocking',{},data=>{
      Object.assign(data.attempts[0],{started:'2026-01-01T00:00:00Z',checkpoint:{due:new Date(Date.now()+60000).toISOString()}});
    });
  }
  f.runtime.appliedConfiguration={bytes:Buffer.from('active_agent_profile="current"\n[agent_profiles.current]\n')};
  f.runtime.appliedRevision='current';
  f.runtime.state=()=>({usage:[],composer:{model:'fixture',effort:'high'},vision:{model:null,route:'disabled'}});
  await f.command({action:'task.block',actor:'child',item:'item',reason:'Need a temporary directory.'});
  f.idle('child');f.control.observed('child');
  await Promise.resolve();await f.control.serial;
  const notice=f.control.store.read().inbox;
  assert.equal(notice.length,1);assert.equal(notice[0].awaitingReport,'attempt');assert.match(notice[0].text,/temporary directory/);
  const reply=(extra={})=>f.command({action:'worker.send',actor:'commander',worker:'child',attempt:'attempt',text:'Use scratch.',...extra});
  const drain=async()=>{await Promise.resolve();await f.control.serial;};
  return {...f,reply,drain};
}

for(const busy of ['running','reserved'])for(const explicit of [true,false])test(
  'same-attempt reply respects a '+busy+' slot with '+(explicit?'explicit':'ordinary')+' worker.send',async t=>{
    const f=await waitingChild(t);
    f.control.store.update('fixture.slot','Another worker took the free slot',{},data=>{
      data.workers.push({id:'peer',session:'peer-s'});
      data.items.push({id:'other',worker:'peer',dependencies:[],inputs:[],resources:['other'],state:busy==='running'?'running':'queued',
        mission:'mission',dispatched:true,eligibleWorkers:['peer']});
      if(busy==='running')data.attempts.push({id:'peer-a',item:'other',worker:'peer',session:'peer-s',state:'running',ended:null});
      else data.inbox.push({...message('wake','peer','host','claim','sent'),graph:{mission:'mission',item:'other'}});
    });
    const reply=await f.reply(explicit?{}:{attempt:undefined});await f.drain();
    const pending=f.control.store.read();
    assert.equal(pending.inbox.find(m=>m.id===reply.id).state,'queued');
    assert.equal(pending.items[0].state,'awaiting_report');assert.ok(pending.items[0].blocker);assert.equal(f.deliveries.length,0);
    f.control.store.update('fixture.release','The other turn settled',{},data=>{
      data.items[1].state='accepted';
      if(busy==='running')Object.assign(data.attempts[1],{state:'accepted',ended:new Date().toISOString()});
      else data.inbox.find(row=>row.id==='wake').graph.outcome='unclaimed';
    });
    await f.control.pump();
    const after=f.control.store.read();
    assert.equal(after.attempts[0].id,'attempt');assert.equal(after.items[0].blocker,null);
    assert.equal(after.attempts.filter(a=>a.state==='running').length,1);
    assert.equal(after.attempts[0].configurations.length,1);assert.equal(f.deliveries.length,1);
    assert.equal(after.inbox.find(m=>m.awaitingReport).state,'cancelled');
  });

for(const cause of ['report','resolution','new Session','new waiting turn'])test('undelivered reply cannot cross '+cause,async t=>{
  const f=await waitingChild(t);f.runtime.ready=false;
  await assert.rejects(f.reply({attempt:'earlier'}),/exact waiting attempt/);
  const reply=await f.reply();await f.drain();
  if(cause==='report')await f.submit();
  else if(cause==='resolution') {
    f.idle('child');await f.command({action:'task.resolve',item:'item',outcome:'cancelled',reason:'Inspected effects.'});
  } else f.control.store.update('fixture.changed',cause,{},data=>{
    if(cause==='new Session')data.workers[1].session='another';
    else data.attempts[0].configurations.push({revision:'new turn'});
  });
  await f.drain();f.idle('child');await f.control.pump();
  const message=f.control.store.read().inbox.find(m=>m.id===reply.id);
  assert.equal(message.state,'cancelled');assert.match(message.cancelReason,/waiting turn/);
  assert.equal(f.deliveries.length,0);
});

test('unconfirmed continuation keeps the blocker and cannot replay on another pump',async t=>{
  const f=await waitingChild(t);
  const bench=f.control.connections.get('child').workbench,send=bench.send;
  bench.send=async(...args)=>{await send(...args);throw Error('Disconnected after write');};
  const reply=await f.reply();await f.drain();f.idle('child');await f.control.pump();
  const data=f.control.store.read();
  assert.equal(data.inbox.find(m=>m.id===reply.id).state,'unknown');
  assert.equal(data.attempts[0].state,'unknown');assert.ok(data.items[0].blocker);assert.equal(f.deliveries.length,1);
  await assert.rejects(f.reply(),/waiting attempt/);
  await f.command({action:'task.resolve',item:'item',outcome:'failed',reason:'Inspected the child.'});
  assert.equal(f.control.store.read().inbox.find(m=>m.id===reply.id).continuation.resolution,'Inspected the child.');
});

test('interruption between continuation delivery and confirmation preserves uncertainty across restart',async t=>{
  const f=await waitingChild(t);
  f.runtime.ready=false;
  const reply=await f.reply();await f.drain();
  f.control.store.update('message.sending','Stopped before confirming the write',{},data=>{
    data.inbox.find(row=>row.id===reply.id).state='unknown';
  });
  const reopened=await f.restart();
  const data=reopened.store.read();
  assert.equal(data.missions[0].state,'paused');
  assert.equal(data.attempts[0].state,'unknown');
  assert.equal(data.inbox.find(row=>row.awaitingReport).state,'cancelled');
  assert.equal(data.inbox.find(row=>row.id===reply.id).state,'unknown');
  assert.equal(data.inbox.some(row=>row.state==='queued'),false);
});

test('one explicit checkpoint distinguishes a quiet tool, a claim and a recorded work result',async t=>{
  const f=await runningChild(t);
  f.runtime.overview=()=>({activity:'Tool is running',activityTime:new Date().toISOString()});
  f.control.store.update('fixture.checkpoint','An explicit checkpoint is due',{},data=>{
    const attempt=data.attempts[0];attempt.started='2026-01-01T00:00:00Z';attempt.checkpoint={due:'2026-01-02T00:00:00Z'};
    data.missions[0].state='paused';
  });
  f.control.checkpoints();assert.equal(f.control.store.read().inbox.length,0);
  f.runtime.lastToolResult={name:'task_claim',time:new Date().toISOString()};
  f.control.store.update('fixture.resume','Resume',{},data=>data.missions[0].state='active');
  f.control.checkpoints();f.control.checkpoints();
  const first=f.control.store.read();
  assert.equal(first.inbox.length,1);assert.match(first.inbox[0].text,/Tool is running/);
  assert.equal(first.attempts[0].state,'running');assert.ok(first.attempts[0].checkpoint.notified);
  f.runtime.lastToolResult={name:'run_command',status:'succeeded',call:'one',time:new Date().toISOString()};
  f.idle('commander');await f.control.pump();
  assert.equal(f.deliveries.length,0);assert.equal(f.control.store.read().inbox[0].state,'cancelled');
  const reopened=await f.restart();
  assert.deepEqual(reopened.store.read().attempts[0].checkpoint.receipt,f.runtime.lastToolResult);
});

test('a result before a checkpoint avoids queuing a reminder',async t=>{
  const f=await runningChild(t);
  f.runtime.lastToolResult={name:'run_command',status:'succeeded',call:'first',time:new Date().toISOString()};
  f.control.store.update('fixture.checkpoint','Result available by the deadline',{},data=>{
    Object.assign(data.attempts[0],{started:'2026-01-01T00:00:00Z',checkpoint:{due:'2026-01-03T00:00:00Z'}});
  });
  f.control.checkpoints();
  const after=f.control.store.read();
  assert.deepEqual(after.attempts[0].checkpoint.receipt,f.runtime.lastToolResult);
  assert.equal(after.inbox.length,0);assert.equal(after.attempts[0].state,'running');
});

test('a completed tool before a blocker satisfies the checkpoint across continuation and restart',async t=>{
  const result={name:'run_command',status:'succeeded',call:'check',time:new Date().toISOString()};
  const f=await waitingChild(t,result);
  f.runtime.lastToolResult=undefined;
  await f.reply();await f.drain();
  f.control.store.update('fixture.due','Checkpoint after resumption',{},data=>data.attempts[0].checkpoint.due='2026-01-02T00:00:00Z');
  f.control.checkpoints();
  const data=f.control.store.read();
  assert.equal(data.attempts[0].state,'running');
  assert.equal(data.inbox.some(row=>row.checkpoint),false);
  const reopened=await f.restart();
  assert.deepEqual(reopened.store.read().attempts[0].checkpoint.receipt,result);
});

test('a disconnect after report storage wakes an idle commander once and leaves the attempt unconfirmed',async t=>{
  const f=await runningChild(t);
  const report=await f.submit();
  // Disconnect at the first serialized boundary after the report pump.
  await Promise.resolve();await f.control.serial;
  f.idle('commander');
  f.runtime.active=false;f.control.observed('child');
  await Promise.resolve();await f.control.serial;
  const data=f.control.store.read();
  assert.equal(f.deliveries.length,1);
  assert.equal(f.deliveries[0].worker,'commander');
  assert.match(f.deliveries[0].text,/Execution is unknown/);
  assert.equal(data.inbox[0].state,'sent');
  assert.equal(data.attempts[0].state,'unknown');
  assert.equal(data.attempts[0].report,report.id);
  assert.equal(data.reports[0].decision,'pending');
  f.idle('commander');f.control.observed('commander');
  await Promise.resolve();await f.control.serial;
  assert.equal(f.deliveries.length,1);
  assert.equal(f.control.store.read().attempts.length,1);
});

for(const graph of [true,false])for(const first of [true,false])test(
  (graph?'graph wake':'direct assignment')+' notifies once when disconnect comes '+(first?'before':'after')+' send rejection',async t=>{
  const f=await fixture(t),child=f.control.connections.get('child');
  f.control.store.update('fixture.queued','One published task',{},data=>{
    data.missions.push({id:'m',state:'active',commander:'commander',parallelism:1,goal:'Verify',acceptance:['Checked']});
    data.items.push({id:'item',mission:'m',state:'queued',title:'Task',objective:'Verify',acceptance:['Checked'],
      worker:graph?null:'child',...(graph?{eligibleWorkers:['child']}:{}),inputs:[],resources:[],dependencies:[],dispatched:true,blocker:null});
  });
  f.control.openTask=async()=>child;
  f.control.checkExecution=async()=>{};
  f.control.captureConfiguration=async()=>{};
  child.runtime.state=()=>({usage:[],messages:[]});
  const disconnect=()=>{child.runtime.active=false;f.control.observed('child');};
  child.workbench.send=async(_session,_text,_image,beforeInput)=>{
    await beforeInput();
    child.runtime.ready=false;
    if(first)disconnect();
    throw Error('Paste was not confirmed.');
  };
  f.idle('commander','child');f.control.schedule();
  await Promise.resolve();await f.control.serial;
  if(!first)disconnect();
  const data=f.control.store.read();
  assert.equal(data.inbox.filter(row=>row.worker==='commander').length,1);
  assert.equal(f.deliveries.length,1);
  assert.equal(data.attempts.length,graph?0:1);
  if(graph){
    assert.equal(data.inbox[0].graph.outcome,'unclaimed');
    assert.equal(data.inbox[0].state,'unknown');
    assert.ok(data.items[0].blocker);
  }else assert.equal(data.attempts[0].state,'unknown');
  const events=f.control.store.events();
  assert.equal(events.filter(e=>e.kind===(graph?'graph.unclaimed':'attempt.unknown')).length,1);
  assert.ok(events.some(e=>e.text.includes('Paste was not confirmed.')));
  f.idle('commander');f.control.observed('commander');
  await Promise.resolve();await f.control.serial;
  assert.equal(f.deliveries.length,1);
});

test('a report can omit optional knowledge with null but invalid entries still fail before storage',async t=>{
  const f=await runningChild(t);
  const submit=knowledge=>f.command({action:'report.submit',actor:'child',attempt:'attempt',summary:'Checked',
    checks:[{criterion:'Checked',result:'passed',evidence:['session:child-session']}],artifacts:[],limitations:[],knowledge});
  await assert.rejects(submit([null]),/object/);
  assert.equal(f.control.store.read().reports.length,0);
  const report=await submit(null);
  assert.equal(report.decision,'pending');
  assert.ok(!('knowledge' in report));
});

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

test('publishing and explicit assignment need all and only accepted direct questions in the same mission',async t=>{
  const f=await fixture(t);
  f.control.store.update('fixture.plan','Two explanations and an independent precondition',{},data=>{
    for(const id of ['prior','current'])data.missions.push({id,commander:'commander',parallelism:1,state:id==='prior'?'completed':'paused'});
    for(const id of ['prior','a','b','normal','other']){
      data.items.push({id,mission:id==='prior'?'prior':'current',state:'accepted',worker:'child',dependencies:[],resources:[],
        ...(id==='normal'?{}:{question:'Is '+id+' the cause?'})});
      data.attempts.push({id:'at-'+id,item:id,state:'accepted',worker:'child',ended:'2026-01-02T00:00:00Z',report:'r-'+id});
      data.reports.push({id:'r-'+id,attempt:'at-'+id,decision:'accepted',artifacts:[]});
    }
  });
  const create=(overrides={})=>f.command({action:'task.create',mission:'current',workers:['child'],dependencies:['a','b','normal'],
    objective:'Apply the observed cause',title:'Implementation',inputs:[],resources:[],acceptance:['verified'],...overrides});
  const draft=await create(),assigned=await create({workers:undefined,worker:'child'}),ordinary=await create({dependencies:['normal']});
  const publish={action:'task.publish',items:[draft.id]},dispatch={action:'task.dispatch',item:assigned.id};
  const decision={reports:['r-b','r-a'],reason:'The independent checks excluded input loss. Fix the filter.'};
  await assert.rejects(create({question:'  '}),/question/);
  await assert.rejects(create({checkpoint_seconds:0}),/checkpoint/);
  await assert.rejects(create({dependencies:['prior']}),/same mission/);
  for(const command of [publish,dispatch]) {
    await assert.rejects(f.command(command),/route decision/);
    await assert.rejects(f.command({...command,decision:{...decision,reason:' '}}),/reason/);
    for(const reports of [['r-a'],['r-a','r-a'],['r-a','r-prior'],['r-a','r-other'],['r-normal','r-b'],['r-a','r-b','r-other']]) {
      await assert.rejects(f.command({...command,decision:{...decision,reports}}),/route decision/);
    }
  }
  await assert.rejects(f.command({...publish,items:[draft.id,ordinary.id],decision}),/separately/);
  const current=id=>f.control.store.read().items.find(item=>item.id===id);
  assert.equal(current(draft.id).dispatched,false);assert.equal(current(draft.id).decisions,undefined);
  const change=state=>f.control.store.update('fixture.result','Check the status at publication',{},data=>data.reports.find(r=>r.id==='r-b').decision=state);
  for(const state of ['pending','returned']){change(state);await assert.rejects(f.command({...publish,decision}),/route decision/);}
  change('accepted');
  await f.command({...publish,decision});await f.command({...dispatch,decision});
  await f.command({...publish,items:[ordinary.id]});
  assert.equal(current(ordinary.id).decisions,undefined);
  await f.command({action:'task.block',actor:'commander',item:draft.id,reason:'New evidence changed the route.'});
  await assert.rejects(f.command(publish),/route decision/);
  assert.equal(current(draft.id).dispatched,false);
  await f.command({...publish,decision:{...decision,reason:'Rechecked the fixed input.'}});
  assert.deepEqual(current(draft.id).decisions.map(d=>d.reason),[decision.reason,'Rechecked the fixed input.']);
  assert.equal(current(assigned.id).decisions[0].reason,decision.reason);
  f.control.store.update('fixture.unpause','Inspect admission without delivering',{},data=>data.missions[1].state='active');
  assert.equal(f.control.taskReason(current(draft.id),f.control.store.read()),null);
  change('returned');
  assert.match(f.control.taskReason(current(draft.id),f.control.store.read()),/route decision/);
  const next=await create({dependencies:[draft.id]});
  await f.command({action:'task.resolve',item:draft.id,outcome:'cancelled',reason:'Replaced.'});
  await f.command({...publish,items:[next.id]});
  assert.match(f.control.taskReason(current(next.id),f.control.store.read()),/dependency/);
  assert.equal(f.deliveries.length,0);
});

async function versionedWork(t) {
  const f=await fixture(t),path=join(f.directory,'result.txt');
  f.control.store.update('fixture.mission','Versioned work',{},data=>{
    data.missions.push({id:'m',state:'paused',commander:'commander',parallelism:1,acceptance:['Verified']});
  });
  async function record(id,dependencies=[]) {
    const producer=!dependencies.length;
    if(producer)await writeFile(path,id);
    const {hash}=await evidence(path);
    f.control.store.update('fixture.version',id,{},data=>{
      const item={id,mission:'m',title:id,dependencies,inputs:producer?[]:[path,'Read '+path],
        resources:producer?[path]:[],state:'accepted'};
      data.items.push(item);
      const plan=attemptPlan(data,item,new Date().toISOString());
      if(!producer)assert.equal(attemptPlan(data,{...item,resources:[f.directory]},new Date().toISOString()).sources,undefined);
      data.attempts.push({id,item:id,report:id,state:'accepted',...plan});
      data.reports.push({id,attempt:id,decision:'accepted',checks:[],artifacts:producer?[{path,hash}]:[]});
    });
    return hash;
  }
  const finish=reports=>f.command({action:'mission.finish',mission:'m',report:'Checked',verification:[{criterion:'Verified',reports}]});
  return {record,finish,path,read:()=>f.control.store.read()};
}

test('a cited artifact needs current evidence even without downstream consumers',async t=>{
  const {record,finish,path}=await versionedWork(t);
  await record('first');await writeFile(path,'changed');
  await assert.rejects(finish(['first']),/current artifact/);
  await record('replacement');
  await assert.rejects(finish(['first']),/current artifact/);
  await finish(['replacement']);
});

test('a replaced dependency needs the current producer and a cited recheck of each affected task',async t=>{
  const {record,finish,read}=await versionedWork(t);
  await record('original');
  await record('alpha',['original']);await record('beta',['original']);
  await record('new');
  await record('new-alpha',['new','alpha']);
  await assert.rejects(finish(['new','new-alpha']),/beta/);
  await record('new-beta',['beta','new']);
  await assert.rejects(finish(['new','new-alpha','beta']),/beta/);
  await assert.rejects(finish(['original','new-alpha','new-beta']),/current artifact/);
  await finish(['new','new-alpha','new-beta']);
  const data=read();
  assert.equal(data.missions[0].state,'completed');
  assert.equal(data.attempts[1].sources[0].hash,data.reports[0].artifacts[0].hash);
  assert.equal(data.reports[0].decision,'accepted');
});

test('the latest accepted direct producer wins for one path regardless of dependency order',async t=>{
  const {record,read,path,finish}=await versionedWork(t);
  await record('first');
  const hash=await record('latest');
  await record('a',['first','latest']);await record('b',['latest','first']);
  const data=read();
  for(const attempt of data.attempts.slice(2)) {
    assert.deepEqual(attempt.sources,[{report:'latest',path,hash}]);
    await verifyReport(data.reports.find(r=>r.id===attempt.report),attempt);
  }
  await finish(['latest','a','b']);
});

test('review order follows actual releases, then decisions and FIFO, without crossing operator input',async t=>{
  const f=await fixture(t);
  f.control.store.update('fixture.reviews','Only one report unblocks published work',{},data=>{
    data.missions.push({id:'m',state:'active',commander:'commander',parallelism:2});
    for(const id of ['later','probe','gate','last']) {
      data.items.push({id,mission:'m',dependencies:[],resources:[],state:'awaiting_report',acceptance:['Checked'],...(id==='probe'?{question:'Which layer?'}:{})});
      data.attempts.push({id,item:id,worker:'child',session:'child-session',state:'awaiting_report',inputStarted:true,ended:'2026-01-01T00:00:00Z'});
    }
    for(const [id,dependencies] of [['ready',['gate']],['wait',['later','last']],['choice',['probe']]]) {
      data.items.push({id,mission:'m',dependencies,resources:[],state:'queued',dispatched:id!=='choice',worker:'child'});
    }
  });
  for(const attempt of ['later','probe','gate','last'])await f.command({action:'report.submit',attempt,summary:'Checked '+attempt,
    artifacts:[],limitations:[],checks:[{criterion:'Checked',result:'passed',evidence:['session:child-session']}]});
  f.seed([message('question','commander','operator','User first')]);f.idle('commander');await f.control.pump();
  assert.equal(f.deliveries[0].text,'User first');
  f.idle('commander');await f.control.pump();
  const {reports}=JSON.parse(f.deliveries[1].text.split('\n')[1]);
  assert.deepEqual(reports.map(row=>row.item),['gate','probe','later','last']);
  assert.deepEqual(reports[0].unlocks,['ready']);assert.deepEqual(reports[1].choices,['choice']);
  assert.deepEqual(reports[2].unlocks,[]);assert.equal(f.control.store.read().reports.every(row=>row.decision==='pending'),true);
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
  assert.match(notice.instruction,/inspect --summary.*Only the owner.*task_advance.*mission_finish/);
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

test('review delivery reads only complete verified cited worker text and acceptance still requires unchanged files',async t=>{
  const f=await fixture(t);
  const root=join(f.directory,'outputs');await mkdir(root);
  const paths=['check.md','uncited.txt','big.csv','.private.txt','binary.txt','other.csv','more.csv','broken.md'].map(name=>join(root,name));
  paths.push(join(f.directory,'outside.txt'));
  const contents=['\uFEFFcount = 14','private','x'.repeat(4097),'hidden',Buffer.from([255]),'a'.repeat(4096),'b'.repeat(4096),'submitted','outside'];
  await Promise.all(paths.map((path,i)=>writeFile(path,contents[i])));
  f.control.store.update('fixture.report','Awaiting file verification',{},data=>{
    data.workers.find(w=>w.id==='child').project=root;
    data.missions.push({id:'m',state:'active',commander:'commander'});
    data.items.push({id:'i',mission:'m',worker:'child',acceptance:['Count'],state:'awaiting_report'});
    data.attempts.push({id:'a',worker:'child',item:'i',session:'child-session',inputStarted:true,state:'awaiting_report',ended:new Date().toISOString()});
  });
  const report=await f.command({action:'report.submit',attempt:'a',actor:'child',summary:'Summary',artifacts:paths,
    limitations:[],checks:[{criterion:'Count',result:'passed',evidence:paths.filter((_,i)=>i!==1)}]});
  await writeFile(paths[0],'changed');
  await writeFile(report.artifacts[7].snapshot,'corrupt');
  f.idle('child','commander');await f.control.queue(()=>f.control.pump());
  const notice=JSON.parse(f.deliveries[0].text.split('\n')[1]);
  assert.deepEqual(notice.reports[0].artifacts.flatMap(a=>a.submittedText?[a.submittedText]:[]),[contents[0],contents[5]]);
  const copy=notice.reports[0].artifacts[0];
  assert.equal(Buffer.byteLength(copy.submittedText),copy.bytes);
  assert.equal(createHash('sha256').update(copy.submittedText).digest('hex'),copy.hash);
  assert.ok(!f.control.store.read().inbox[0].text.includes('count = 14'),'the inbox holds references, not duplicate file contents');
  await assert.rejects(f.command({action:'report.review',report:report.id,decision:'accepted',review:'Verified'}),/artifact changed/);
  const broken=notice.reports[0].artifacts.find(a=>a.path===paths[7]);
  assert.match(broken.copyError,/does not match/);
  assert.equal(broken.submittedText,undefined);
  assert.equal(f.control.store.read().inbox[0].state,'sent');
  await writeFile(paths[0],contents[0]);
  await assert.rejects(f.command({action:'report.review',report:report.id,decision:'accepted',review:'Verified'}),/does not match/);
  await rm(report.artifacts[7].snapshot);
  await assert.rejects(f.command({action:'report.review',report:report.id,decision:'accepted',review:'Verified'}),/Missing evidence file/);
  assert.equal(f.control.store.read().reports[0].integrity,undefined);
  await f.command({action:'report.review',report:report.id,decision:'returned',review:'Resubmit broken.md'});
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

test('a commander image must be usable at the next input boundary before it enters the inbox',async t=>{
  const f=await fixture(t),path=join(f.directory,'draft.png');
  await writeFile(path,'sample');
  const attach=()=>f.control.sendAttachment('commander','commander-session','Read next.',{path,name:'draft.png',kind:'image'});
  const c=f.control.connections.get('commander');
  c.archive.assertReadable=id=>assert.equal(id,c.runtime.session);
  const doc={queued:true,vision:{route:'disabled'},applied:{vision:{route:'primary_direct'}}};
  c.workbench.composer=async()=>doc;
  await assert.rejects(attach(),/image input/i);
  doc.vision.route='unavailable';
  await assert.rejects(attach(),/image input/i);
  doc.queued=false;doc.pendingReopen=true;doc.applied.vision.route='disabled';doc.vision.route='primary_direct';
  await assert.rejects(attach(),/image input/i);
  assert.equal(f.control.store.read().inbox.length,0);
  assert.equal(await readFile(path,'utf8'),'sample');
  doc.queued=true;doc.pendingReopen=false;
  await attach();
  assert.equal(f.control.store.read().inbox.at(-1).state,'queued');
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

test('a pending start can be held by the operator and remains paused across restart',async t=>{
  const f=await fixture(t),runtime=f.control.connections.get('commander').runtime;
  runtime.turnInProgress=true;
  const create={action:'mission.create',title:'New table',goal:'Count rows',acceptance:['Count observed']};
  await assert.rejects(f.command({...create,actor:'commander',selection:{model:'other'}}),/operator manages the main Session/);
  const pending=await f.command({...create,actor:'commander'});
  assert.equal(pending.pendingStart.requested,false);
  await assert.rejects(f.command({action:'mission.resume',mission:pending.id,actor:'commander'}),/workbench/);
  const toggle=action=>f.command({action,mission:pending.id});
  await toggle('mission.resume');await toggle('mission.pause');
  assert.equal(f.control.store.read().missions[0].pendingStart.requested,false);
  await toggle('mission.resume');
  assert.equal(f.control.store.read().missions[0].pendingStart.requested,true);
  const reopened=await f.restart();
  const data=reopened.store.read();
  assert.equal(data.missions[0].id,pending.id);
  assert.equal(data.missions[0].pendingStart.requested,false);
  assert.equal(data.inbox.length,0);
});

test('losing the old connection holds the requested mission without sending an assignment',async t=>{
  const f=await fixture(t),runtime=f.control.connections.get('commander').runtime;
  runtime.turnInProgress=true;
  const pending=await f.command({action:'mission.create',title:'Next sample',goal:'Read the new sample',acceptance:['Sample read']});
  assert.equal(pending.pendingStart.requested,true);
  runtime.active=false;
  await f.control.pump();
  await f.control.pump();
  const data=f.control.store.read();
  assert.match(data.missions[0].pendingStart.error,/Inspect the previous Session/);
  assert.equal(data.missions[0].pendingStart.requested,false);
  assert.equal(data.inbox.length,0);
  assert.equal(f.control.store.events().filter(event=>event.kind==='mission.start_failed').length,1);
});
