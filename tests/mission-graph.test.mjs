import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdir,readFile,realpath,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';
import {Archive} from '../dist/server/storage/archive.js';
import {startDemo,demoEvents} from '../dist/server/demo/project.js';
import {application} from '../dist/server/http/routes.js';
import {Workbench} from '../dist/server/workbench.js';
import {withoutModelContext} from '../dist/server/settings/model-context.js';
import {jsonCommand} from '../dist/server/cli/process.js';

const binary=process.env.ECHIDNA_BIN;
const options={skip:!binary&&'Set ECHIDNA_BIN for native task graph verification',timeout:120000};
const answer=(number,text)=>[{type:'response.output_text.delta',delta:text},{type:'response.completed',response:{id:'graph-'+number,
  usage:{input_tokens:400,output_tokens:30,input_tokens_details:{cached_tokens:100}}}}];
const script=(wake,body)=>`const fs=require('node:fs'),cp=require('node:child_process'),path=require('node:path');
const c=JSON.parse(fs.readFileSync('command-context.json','utf8')),wake=${JSON.stringify(wake)};
function command(b){const file=path.resolve('graph-command.json');fs.writeFileSync(file,JSON.stringify({operation_id:require('node:crypto').randomUUID(),...b}));
return JSON.parse(cp.execFileSync(c.argv[0],[...c.argv.slice(1),'command','--file',file],{encoding:'utf8'}));}
${body}`;
const workScript=()=>`
const graph=JSON.parse(cp.execFileSync(c.argv[0],[...c.argv.slice(1),'graph','--mission',wake.mission],{encoding:'utf8'}));
if(!graph.items.some(item=>item.id===wake.item))throw Error('Task missing from shared graph');
const claim=command({action:'task.claim',mission:wake.mission,item:wake.item});
if(!claim.claimed)throw Error('Expected a runnable graph claim');
const artifact=path.resolve(claim.task.id+'.md');fs.writeFileSync(artifact,'# Verified graph result\\n'+claim.task.title);
fs.writeFileSync('last-claim.json',JSON.stringify(claim));
console.log(command({action:'report.submit',attempt:claim.attempt,summary:'Verified the claimed graph task.',artifacts:[artifact],limitations:[],
checks:claim.task.acceptance.map(criterion=>({criterion,result:'passed',evidence:[artifact]}))}));`;

async function fixture(t,{body=workScript(),holdAfterReport=false,holdBeforeClaim=false,omit=false,failWake=false,parallelism=2,limits,drive,observeSelection,models,config}={}) {
  let release,held=false;
  const heldTurn=new Promise(resolve=>{release=resolve;});
  const workbenches=new Set(),send=Workbench.prototype.send;
  Workbench.prototype.send=function(id,text,...rest){
    workbenches.add(this);
    if(failWake&&text.startsWith('[Echidna graph wake')){failWake=false;return Promise.reject(new Error('Injected graph wake preparation failure'));}
    return send.call(this,id,text,...rest);
  };
  t.after(()=>{Workbench.prototype.send=send;});
  const events=async(wire,n)=>{
    if(!wire.tools?.length){await observeSelection?.(wire);return demoEvents(wire,n);}
    if(drive)return drive(wire,n);
    const latest=wire.input.findLast(item=>item.type==='function_call_output'||item.role==='user'&&item.content?.some(part=>/Echidna (?:mission|graph)|\[Echidna host/.test(part.text??'')));
    if(latest?.type==='function_call_output') {
      if(latest.call_id?.startsWith('graph-claim-')&&(typeof holdAfterReport==='function'?holdAfterReport(latest):holdAfterReport)){held=true;await heldTurn;}
      return answer(n,'Graph turn completed.');
    }
    const marker='[Echidna graph wake; not a new operator instruction]\n';
    const text=withoutModelContext(latest?.content?.find(part=>part.text?.includes(marker))?.text??'');
    if(!text.includes(marker)||omit)return answer(n,'Waiting for work.');
    if(holdBeforeClaim){held=true;await heldTurn;}
    const wake=JSON.parse(text.slice(text.indexOf(marker)+marker.length));
    return [{type:'response.output_item.done',item:{type:'function_call',call_id:'graph-claim-'+n,name:'run_command',
      arguments:JSON.stringify({argv:[process.execPath,'-e',script(wake,body)]})}},answer(n,'')[1]];
  };
  const demo=await startDemo(binary,{events,models});let archive,bench,app,origin;
  if(config)await writeFile(demo.config,config(await readFile(demo.config,'utf8')));
  const start=async()=>{archive=new Archive(join(demo.root,'graph-test','display.sqlite3'));bench=new Workbench(binary,demo.project,demo.config,archive,true);
    await bench.runtime.discover();app=application(bench);origin=await app.listen({host:'127.0.0.1',port:0});};
  const stop=async()=>{try{await app.close();await bench.runtime.close();}finally{archive.close();}};
  await start();t.after(async()=>{release();try{await stop();}finally{await demo.close();}});
  const get=async path=>{const response=await fetch(origin+path);assert.equal(response.status,200,await response.clone().text());return response.json();};
  const command=async(body,status=200)=>{const response=await fetch(origin+'/api/missions/command',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({operation_id:randomUUID(),...body})});const result=await response.json();assert.equal(response.status,status,JSON.stringify(result));return result;};
  const board=()=>get('/api/missions');
  const until=async predicate=>{for(let i=0;i<900;i++){const state=await board();if(predicate(state))return state;await delay(30);}
    const state=await board();throw Error('Graph did not settle: '+JSON.stringify({items:state.items,attempts:state.attempts,reports:state.reports,events:state.events}));};
  const mission=await command({action:'mission.create',title:'Shared task graph',goal:'Verify claimed tasks.',acceptance:['Graph tasks verified'],parallelism,limits});
  await until(state=>state.workers.find(worker=>worker.commander)?.ready);
  const worker=async id=>command({action:'worker.create',actor:'commander',id,name:id,purpose:'Verify graph work.',persona:'Be precise.',methods:'Claim, check, report and end.'});
  const task=(workers,extra={})=>command({action:'task.create',actor:'commander',mission:mission.id,workers,title:'Graph task',objective:'Produce the requested result.',
    acceptance:['Result checked'],inputs:[],dependencies:[],resources:[],...extra});
  const accept=report=>command({action:'report.review',actor:'commander',report:report.id,decision:'accepted',review:'Read the result and verified every criterion.'});
  return {demo,mission,worker,task,command,board,get,until,accept,release,isHeld:()=>held,restart:async(crash=false)=>{
    const stopped=stop();
    if(crash){await delay(0);for(const target of workbenches)target.runtime.child?.kill('SIGKILL');}
    await stopped;await start();
  }};
}

test('native commander verifies and enables a real child image route before publishing a screenshot',options,async t=>{
  const calls=[],outputs=[],errors=[];
  const drive=(wire,n)=>{
    const latest=wire.input.findLast(item=>item.type==='function_call_output'||item.role==='user');
    const call=(name,args)=>{
      calls.push(name);
      if(!wire.tools.some(tool=>tool.name===name))errors.push('Missing '+name);
      return [{type:'response.output_item.done',item:{type:'function_call',call_id:name+'-'+n,name,arguments:JSON.stringify(args)}},answer(n,'')[1]];
    };
    const args={worker:'reader',input:'image'};
    if(latest.type==='function_call_output'){
      const result=JSON.parse(latest.output);
      if(result.status!=='succeeded'){errors.push(result);return answer(n,'Check failure.');}
      const {revision,resourcesRevision}=result.output;
      outputs.push(result.output);
      if(latest.call_id.startsWith('model_preflight-'))return call('model_recommend',args);
      if(latest.call_id.startsWith('model_recommend-'))return call('model_apply',{...args,revision,resourcesRevision});
      if(latest.call_id.startsWith('task_claim-'))return call('report_submit',{attempt:result.output.attempt,summary:'Read panel',artifacts:[],limitations:[],
        checks:[{criterion:'Result checked',result:'passed',evidence:['session:'+result.output.session]}]});
      return answer(n,'Done.');
    }
    if(latest.content.some(p=>p.text?.includes('Prepare the reader')))return call('model_preflight',args);
    if(latest.content.some(p=>p.text?.includes('[Echidna graph wake')))return call('task_claim',{});
    return answer(n,'Ready.');
  };
  const f=await fixture(t,{drive,config:text=>text.replace('primary_direct','disabled')});
  const reader=await f.worker('reader'),task=await f.task(['reader'],{inputs:['panel.PNG']});
  assert.equal(task.input_modality,'image');
  const publish={action:'task.publish',items:[task.id]};
  assert.match((await f.command(publish,409)).error,/disabled.*model_apply/);
  assert.equal((await f.board()).inbox.some(m=>m.graph),false);
  await f.command({action:'worker.send',worker:'commander',text:'Prepare the reader.'});
  await f.until(s=>errors.length||calls.length&&s.workers.find(w=>w.commander).ready);
  assert.deepEqual(errors,[]);
  assert.deepEqual(calls,['model_preflight','model_recommend','model_apply']);
  assert.deepEqual(outputs.map(row=>row.status),['change_required','change_required','applied']);
  assert.equal(outputs[0].current.route,'disabled');
  assert.equal(outputs[2].current.route,'primary_direct');
  assert.equal(outputs[2].current.applied,true);
  assert.doesNotMatch(JSON.stringify(outputs),/local-offline-demo|\.toml|source_ref/);
  assert.match(await readFile(reader.config,'utf8'),/vision_mode = "primary_direct"/);
  await f.command(publish);
  const board=await f.until(s=>errors.length||s.reports.length);
  assert.deepEqual(errors,[]);
  assert.equal(board.attempts[0].vision,outputs[2].current.model);
  assert.equal(board.workers.find(w=>w.commander).settings.vision.route,'disabled');
});

test('model selection checks channel restrictions, modality, window, effort and stale settings before edits',options,async t=>{
  const models=['fixture-text','limited','healthy','denied','text-only','unknown'].map(id=>id==='unknown'?{id}:
    {id,context_window:272000,effort:{supported_levels:['low','high']},input_modalities:id==='text-only'?['text']:['text','image']});
  let release,held=false;
  const paused=new Promise(resolve=>{release=resolve;});
  const f=await fixture(t,{models,drive:async(wire,n)=>{
    if(wire.input.at(-1).content?.some(p=>p.text?.includes('Check options'))){held=true;await paused;}
    return answer(n,'Ready.');
  },config:text=>text.replace('primary_direct','disabled')+'\n'+text.slice(text.indexOf('[providers.primary]'),text.indexOf('[capability_mappings.fixture]'))
    .replace('[providers.primary]','[providers.camera]').replace('local-offline-demo','camera-credential')});
  const reader=await f.worker('reader'),worker=reader.id;
  await f.command({action:'worker.models',worker,provider:'primary'});
  const snapshot=await jsonCommand(binary,reader.project,reader.config,['capabilities']);
  const model=name=>snapshot.subjects.find(m=>m.kind==='model'&&m.display_name===name).subject_id;
  const claims=[{kind:'permission',model:model('denied'),allowed:false},{kind:'service',model:model('limited'),outcome:'rate_limited'},
    {kind:'service',model:model('healthy'),outcome:'success'}];
  const now=Date.now(),evidence=claims.map((claim,i)=>({event_id:'check-'+i,source_ref:'test/private',claim,
    observed_at:new Date(now-5000).toISOString(),valid_until:new Date(now+600000).toISOString()}));
  await writeFile(join(reader.project,'.echidna/capabilities/sources.json'),JSON.stringify({schema_version:1,scope_id:snapshot.scope,documents:[],activities:[],evidence}));
  const base={actor:'commander',worker,input:'image'};
  await f.command({...base,action:'model.preflight'},409);
  const before=await readFile(reader.config,'utf8');
  try {
    await f.command({action:'worker.send',worker:'commander',text:'Check options.'});
    const state=await f.until(()=>held);
    const native_session=state.workers.find(w=>w.commander).session;
    const check=(action,args={},code)=>f.command({...base,native_session,action,...args},code);
    await check('model.apply',{worker:'commander'},409);
    await check('model.apply',{native_session:'stale'},409);
    const {candidates,revision,resourcesRevision}=await check('model.recommend');
    assert.equal(candidates[0].model,'healthy');
    assert.equal(candidates[0].service,'recent_success');
    for(const [args,reason] of [[{model:'limited',effort:'low'},'rate_limited'],[{model:'denied'},'authorization_denied'],
      [{model:'unknown'},'image_input_unverified'],[{model:'text-only'},'image_input_missing'],[{model:'not-listed'},'model_not_listed'],
      [{effort:'max'},'unsupported_effort'],[{min_context:272001},'insufficient_context']]){
      const blocked=await check('model.preflight',args);
      assert.equal(blocked.status,'blocked');
      assert.deepEqual(blocked.candidates[0].blockers,[reason]);
      assert.match((await check('model.apply',args,409)).error,new RegExp(reason));
    }
    assert.equal(await readFile(reader.config,'utf8'),before);
    const applied=await check('model.apply',{model:'healthy',effort:'high',revision,resourcesRevision});
    assert.equal(applied.current.model,'healthy');
    assert.equal(applied.current.effort,'high');
    assert.equal(applied.current.route,'primary_direct');
    await check('model.apply',{revision,resourcesRevision},409);
    assert.equal((await check('model.preflight')).status,'ready');
    models.find(m=>m.id==='healthy').context_window=500000;
    await f.command({action:'worker.models',worker,provider:'primary',refresh:true});
    const bigger={min_context:400000};
    const expand=await check('model.preflight',bigger);
    assert.equal(expand.status,'change_required');
    assert.equal(expand.current.context_window,272000);
    assert.equal((await check('model.apply',bigger)).current.context_window,500000);
    assert.equal((await check('model.preflight',bigger)).status,'ready');
    const separate=await check('model.apply',{model:'text-only',vision_provider:'camera'});
    assert.equal(separate.current.route,'secondary_tool');
    assert.equal(separate.current.vision_provider,'camera');
    assert.equal(separate.current.vision_model,'fixture-text');
    assert.equal(separate.vision_check.declared_image,true);
    assert.equal(separate.vision_check.provider,'camera');
    const savedEvents=async()=>(await f.board()).events.filter(e=>e.kind==='worker.configured'&&e.worker===worker).length;
    const beforeRepeat=await savedEvents();
    const next=await check('model.apply',{input:'text'});
    assert.deepEqual(next.current,separate.current);
    assert.equal(next.revision,separate.revision);
    assert.equal(await savedEvents(),beforeRepeat,'confirming an unchanged selection does not record another save');
    assert.match((await check('model.preflight',{provider:'camera',input:'text'},400)).error,/distinct/);
  } finally {release();}
});

test('model check cancels unsent graph and direct assignments when a queued image route changes',options,async t=>{
  const f=await fixture(t);
  await f.command({action:'mission.pause',mission:f.mission.id});
  await f.worker('pool');await f.worker('direct');
  const pooled=await f.task(['pool'],{inputs:['image.jpg']});
  const direct=await f.task(undefined,{worker:'direct',input_modality:'image'});
  await f.command({action:'task.publish',items:[pooled.id]});
  await f.command({action:'task.dispatch',item:direct.id});
  for(const worker of ['pool','direct']){
    const {revision,resourcesRevision}=await f.command({action:'worker.settings',worker});
    await f.command({action:'worker.configure',actor:'commander',worker,selection:{role:'vision',mode:'disabled',provider:null,revision,resourcesRevision}});
  }
  await f.command({action:'mission.resume',mission:f.mission.id});
  const board=await f.until(s=>s.items.every(task=>task.blocker?.includes('model_apply')));
  const wake=board.inbox.find(message=>message.graph?.item===pooled.id);
  assert.equal(wake.state,'cancelled');
  assert.equal(wake.graph.outcome,'unclaimed');
  assert.deepEqual(board.attempts.map(a=>[a.worker,a.state,a.inputStarted]),[['direct','failed',false]]);
  assert.ok(board.attempts[0].ended);
  assert.equal(board.events.some(e=>e.kind.endsWith('.unknown')),false);
});

test('model check uses the newest complete catalog for queued input, window and reasoning effort',options,async t=>{
  const models=[{id:'fixture-text',input_modalities:['text','image'],context_window:500000,effort:{supported_levels:['low','high']}}];
  const f=await fixture(t,{models,config:text=>text.replace('context_window = 272000','context_window = 272000\nreasoning_effort = "high"')});
  await f.command({action:'mission.pause',mission:f.mission.id});
  for(const worker of ['missing','smaller','effort']){
    await f.worker(worker);
    const refresh=()=>f.command({action:'worker.models',worker,provider:'primary',refresh:true});
    const task=await f.task([worker],{inputs:['panel.png'],min_context:272000});
    await refresh();
    await f.command({action:'task.publish',items:[task.id]});
    if(worker==='missing')models[0].id='another-model';
    if(worker==='smaller')models[0].context_window=200000;
    if(worker==='effort')models[0].effort.supported_levels=['low'];
    await refresh();
    models[0].id='fixture-text';
    models[0].context_window=500000;
  }
  await f.command({action:'mission.resume',mission:f.mission.id});
  const board=await f.until(s=>s.items.every(i=>i.blocker)||s.attempts.length);
  assert.equal(board.attempts.length,0);
  assert.match(board.items[0].blocker,/model_not_listed/);
  assert.match(board.items[1].blocker,/insufficient context/);
  assert.match(board.items[2].blocker,/unsupported_effort/);
});

test('selection belongs to a commander instruction and rejects invalid or misattributed overrides',options,async t=>{
  const f=await fixture(t);
  await f.worker('reader');
  const task={workers:['reader'],title:'Inspect data',objective:'Check counts',inputs:[],resources:[],acceptance:['Checked']};
  const launch={action:'task.launch',mission:f.mission.id};
  await f.command({...launch,tasks:[{...task,actor:'commander',task_selection:true}]},409);
  await f.command({...launch,actor:'commander',tasks:[{...task,task_selection:'true'}]},400);
  await f.command({action:'worker.send',actor:'reader',worker:'commander',text:'Check data',task_selection:true},409);
  await f.command({action:'worker.send',actor:'commander',worker:'reader',text:'/context',task_selection:true},409);
  assert.equal((await f.board()).items.length,0);
});

test('selected wake shows the actual selector before ownership and retains only its own cost',options,async t=>{
  const hold=Promise.withResolvers();
  const f=await fixture(t,{parallelism:1,observeSelection:()=>hold.promise,
    config:text=>text+'\n[runtime]\ntask_selection_reasoning_effort = "low"\n'});
  await f.worker('reader');
  const first=await f.task(['reader'],{task_selection:true});
  const next=await f.task(['reader'],{dependencies:[first.id],task_selection:false});
  try {
    await f.command({action:'task.publish',actor:'commander',items:[first.id,next.id]});
    const waiting=await f.until(s=>s.graph.tasks[0].selectingWorker==='reader');
    assert.equal(waiting.attempts.length,0);
    assert.equal(waiting.graph.tasks[1].selectingWorker,undefined);
  } finally {hold.resolve();}
  const result=await f.until(s=>s.reports.length===1&&s.attempts[0].ended);
  assert.equal(result.graph.tasks[0].selectingWorker,undefined);
  const {wakeMs,selection}=result.attempts[0].claimTiming;
  assert.equal(selection.requests,1);assert.equal(selection.effort,'low');
  assert.ok(wakeMs>=selection.ms&&selection.ms>=0);
  await f.accept(result.reports[0]);
  const board=await f.until(s=>s.reports.length===2&&s.attempts[1].ended);
  assert.equal(board.attempts[1].claimTiming.selection,undefined);
  await f.restart();
  assert.deepEqual((await f.board()).attempts[0].claimTiming,result.attempts[0].claimTiming);
});

test('accepted evidence grows the next graph level through the native commander and survives restart',options,async t=>{
  const observations=[],prompts=[],errors=[],selections=[];
  let initialMission;
  const steps=[
    ['Inspect input','Were the rows lost?','[excluded] Source and import both contain 3 rows.'],
    ['Isolate filter','Is the filter dropping blank values?','[supported] Filter shows 2 of 3 rows.'],
    ['Correct filter','','Blank keys now remain visible.'],
    ['Verify result',undefined,'Fresh comparison shows all 3 rows.'],
  ];
  const drive=(wire,n)=>{
    const latest=wire.input.findLast(item=>item.type==='function_call_output'||item.role==='user'&&item.content?.some(p=>/Echidna (?:mission|graph)|\[Echidna host/.test(p.text??'')));
    const call=(name,args)=>[{type:'response.output_item.done',item:{type:'function_call',call_id:name+'-'+n,name,arguments:JSON.stringify(args)}},answer(n,'')[1]];
    const advance=(mission,report,index)=>{
      const body=index===steps.length?{action:'mission.finish',mission,report:'Verified all rows.',verification:[{criterion:'Graph tasks verified',reports:[report]}]}:
        {action:'task.advance',mission,reports:[report],reason:steps[index-1][2],tasks:[{workers:['reader'],title:steps[index][0],question:steps[index][1],task_selection:index===2,
          objective:'Compare row counts.',inputs:[],resources:[],acceptance:['Result checked']}]};
      const {action,...args}=body;
      return call(action==='mission.finish'?'mission_finish':'task_advance',args);
    };
    if(latest?.type==='function_call_output'){
      const result=JSON.parse(latest.output);
      if(result.status!=='succeeded'){errors.push(result);return answer(n,'Inspect failure.');}
      if(latest.call_id.startsWith('mission_finish-'))errors.push('A confirmed final report caused another model request.');
      if(latest.call_id.startsWith('worker_create-'))return call('model_apply',{worker:result.output.id,input:'text'});
      if(latest.call_id.startsWith('model_apply-')){
        if(result.output.status!=='applied')errors.push('Unverified model.');
        return call('task_launch',{mission:initialMission,tasks:[{workers:['reader'],title:steps[0][0],question:steps[0][1],task_selection:false,
          objective:'Compare row counts.',inputs:[],resources:[],acceptance:['Result checked']}]});
      }
      if(latest.call_id.startsWith('task_claim-')){
        const claim=result.output,step=steps[observations.length];
        observations.push(claim.task);
        return call('report_submit',{attempt:claim.attempt,summary:step[2],artifacts:[],limitations:[],
          checks:[{criterion:'Result checked',result:'passed',evidence:['session:'+claim.session]}]});
      }
      if(latest.call_id.startsWith('report_review-')){
        const {next}=result.output;
        if(!next){errors.push('Missing decision in native review result');return answer(n,'Missing decision.');}
        // Intentionally end one turn without making a decision. Further levels
        // should use the same review turn and retire the queued reminder.
        return observations.length===1?answer(n,'Reviewed.'):advance(next.mission,next.report,observations.length);
      }
      return answer(n,'Recorded.');
    }
    const source=withoutModelContext(latest.content.find(p=>p.text.includes('Echidna ')).text);
    const data=JSON.parse(source.slice(source.indexOf('\n')+1));
    if(source.startsWith('[Echidna graph wake'))return call('task_claim',{});
    if(data.reports)return call('report_review',{report:data.reports[0].report,decision:'accepted',review:'Verified the observed row counts.'});
    if(data.findings){prompts.push(data);return advance(data.mission,data.findings[0].report,observations.length);}
    initialMission=data.mission.id;
    return call('worker_create',{id:'reader',name:'Reader',purpose:'Check counts.',persona:'Be precise.',methods:'Compare each row.'});
  };
  const f=await fixture(t,{drive,parallelism:1,observeSelection:wire=>selections.push(wire)});
  // Each level includes a separate execution and review. Check progress at
  // those boundaries within the test's existing end-to-end deadline.
  for(const [title] of steps) {
    await f.until(s=>errors.length||s.items.some(item=>item.title===title&&item.state==='accepted'));
    assert.deepEqual(errors,[]);
  }
  const board=await f.until(s=>errors.length||s.missions[0].state==='completed'&&s.workers.find(w=>w.commander).ready);
  assert.deepEqual(errors,[]);
  assert.equal(selections.length,1);
  assert.ok(JSON.stringify(selections[0].input).includes('Correct filter'),'The selector can match the instruction before claiming it.');
  assert.deepEqual(observations.map(task=>task.task_selection),[false,false,true,false]);
  assert.deepEqual(observations.map(task=>task.question),[steps[0][1],steps[1][1],undefined,undefined]);
  assert.deepEqual(board.attempts.map(a=>a.configurations[0].task_selection),[false,false,true,false]);
  assert.equal(board.missions[0].report,'Verified all rows.');
  assert.equal(board.missions[0].reportSession,board.workers.find(w=>w.commander).session);
  const summaryPath='/api/missions/inspect?summary=1&worker=reader&session='+board.attempts[0].session;
  const summary=await f.get(summaryPath);
  assert.equal(summary.connected,false);assert.ok(summary.usage.records>0);
  assert.ok(!('messages' in summary));
  assert.equal(prompts.length,1);
  assert.equal(prompts[0].findings[0].report,board.reports[0].id);
  assert.deepEqual(observations.map(task=>task.title),steps.map(row=>row[0]));
  assert.deepEqual(board.inbox.filter(row=>row.plan).map(row=>row.state),['sent','cancelled','cancelled','cancelled']);
  assert.equal(board.attempts.length,4);
  assert.equal(new Set(board.attempts.map(row=>row.session)).size,4);
  const ids=board.items.map(task=>task.id);
  for(const [i,task] of board.items.entries()){
    assert.deepEqual(task.dependencies,i?[ids[i-1]]:[]);
    if(i)assert.deepEqual(task.decisions[0].reports,[board.reports[i-1].id]);
  }
  assert.deepEqual(board.graph.paths,[{mission:f.mission.id,criterion:'Graph tasks verified',ends:[ids.at(-1)],items:ids}]);
  await f.restart();
  const historical=await f.get(summaryPath);
  assert.equal(historical.connected,false);
  assert.deepEqual(historical.usage,summary.usage);
  const old=await f.get(summaryPath.replace('summary=1&',''));
  assert.equal(old.connected,false);
  assert.equal(old.usage.length,historical.usage.records);
  const saved=await f.get('/api/missions/graph?mission='+f.mission.id);
  assert.deepEqual(saved.paths,board.graph.paths);
  assert.equal(saved.claims.length,4);
});

test('native graph tools claim on the first request, submit and review across a return and a dependency',options,async t=>{
  const actions=[],corrections=[],notices=[],errors=[];
  const drive=(wire,n)=>{
    const tools=wire.tools.map(tool=>tool.name);
    const latest=wire.input.findLast(item=>item.type==='function_call_output'||item.role==='user'&&item.content?.some(part=>/Echidna (?:mission|graph)|\[Echidna host/.test(part.text??'')));
    const call=(name,args)=>{
      const tool=wire.tools.find(tool=>tool.name===name);
      assert.ok(tool,name+' missing from actual model tools');
      assert.ok(!Object.hasOwn(tool.parameters.properties,'execution'),name+' is single-use');
      actions.push(name);
      return [{type:'response.output_item.done',item:{type:'function_call',call_id:name+'-'+n,name,arguments:JSON.stringify(args)}},answer(n,'')[1]];
    };
    if(latest?.type==='function_call_output') {
      const result=JSON.parse(latest.output);
      if(result.status!=='succeeded')errors.push(result);
      if(latest.call_id.startsWith('report_submit-'))errors.push('sampled again after confirmed report');
      if(latest.call_id.startsWith('task_claim-')&&result.status==='succeeded'){
        const claim=result.output;
        corrections.push(claim.correction);
        return call('report_submit',{attempt:claim.attempt,summary:'Checked '+claim.task.title,artifacts:[],limitations:['Offline fixture'],
          checks:claim.task.acceptance.map(criterion=>({criterion,result:'passed',evidence:['session:'+claim.session]}))});
      }
      return answer(n,'Completed.');
    }
    const source=withoutModelContext(latest.content.find(part=>part.text.includes('Echidna ')).text);
    const data=JSON.parse(source.slice(source.indexOf('\n')+1));
    if(source.startsWith('[Echidna graph wake')) {
      assert.ok(!tools.includes('report_review'));
      assert.match(data.instruction,/task_claim/);
      return call('task_claim',{});
    }
    assert.ok(!tools.includes('task_claim')&&!tools.includes('report_submit'));
    if(data.reports){
      const [notice]=data.reports;
      notices.push(notice);
      return call('report_review',{report:notice.report,decision:notices.length===1?'returned':'accepted',
        review:notices.length===1?'Repeat with the corrected input.':'Verified fixture Session evidence.'});
    }
    return answer(n,'Ready.');
  };
  const f=await fixture(t,{drive});
  await f.worker('native');
  const first=await f.task(['native']),second=await f.task(['native'],{dependencies:[first.id],title:'Dependent'});
  await f.command({action:'task.publish',items:[first.id,second.id]});
  let board=await f.until(s=>s.items[0].state==='failed'||errors.length);
  assert.deepEqual(errors,[]);
  assert.equal(board.items[1].state,'queued');
  assert.equal(board.attempts.length,1);
  await f.command({action:'task.publish',items:[first.id]});
  board=await f.until(s=>s.items[1].state==='accepted'||errors.length);
  assert.deepEqual(errors,[]);
  assert.deepEqual(actions,Array(3).fill(['task_claim','report_submit','report_review']).flat());
  assert.deepEqual(corrections,[undefined,'Repeat with the corrected input.',undefined]);
  assert.deepEqual(board.reports.map(r=>r.decision),['returned','accepted','accepted']);
  assert.equal(new Set(board.attempts.map(a=>a.session)).size,3);
  assert.equal(new Set(board.inbox.filter(m=>m.graph).map(m=>JSON.parse(m.text.split('\n').slice(1).join('\n')).wake)).size,3);
  for(const [i,notice] of notices.entries()){
    const report=board.reports[i];
    assert.equal(notice.report,report.id);assert.equal(notice.summary,report.summary);
    assert.deepEqual(notice.checks,report.checks);assert.deepEqual(notice.limitations,report.limitations);
    assert.equal(notice.session,board.attempts[i].session);assert.ok(board.attempts[i].ended);
  }
});

test('review keeps a live PTY with its owner until settlement and starts the next task in a fresh Session',options,async t=>{
  let handle,claim;
  const seen=[],errors=[],selections=[];
  const drive=(wire,n)=>{
    const latest=wire.input.findLast(item=>item.type==='function_call_output'||item.role==='user');
    const call=(name,args)=>[{type:'response.output_item.done',item:{type:'function_call',call_id:name+'-'+n,
      name,arguments:JSON.stringify(args)}},answer(n,'')[1]];
    if(latest.type!=='function_call_output'){
      if(latest.content.some(part=>part.text?.includes('[Echidna graph wake')))return call('task_claim',{});
      if(latest.content.some(part=>part.text?.includes('Settle the calculator')))return call('tool_search',{query:'pty'});
      return answer(n,'Ready.');
    }
    const result=JSON.parse(latest.output),output=result.output;
    if(result.status!=='succeeded'){errors.push(result);return answer(n,'Failed.');}
    const submit=summary=>call('report_submit',{attempt:claim.attempt,summary,artifacts:[],limitations:[],
      checks:[{criterion:'Result checked',result:'passed',evidence:['session:'+claim.session]}]});
    const name=latest.call_id.split('-')[0];
    switch(name){
      case 'task_claim':claim=output;return handle?submit('Final file checked.'):call('tool_search',{query:'pty'});
      case 'tool_search':return handle?call('list_ptys',{}):call('start_pty',{argv:['/bin/sh','-c','stty -echo; value=37; read extra; echo "sum=$((value+extra))"; read end']});
      case 'start_pty':handle=output.pty_session_id;seen.push([handle,output.pid]);return submit('Calculator started.');
      case 'list_ptys':seen.push(...output.terminals.map(t=>[t.pty_session_id,t.pid]));return call('input_pty',{pty_session_id:handle,input:'5\n'});
      case 'input_pty':return call('poll_pty',{pty_session_id:handle,wait_ms:2000});
      case 'poll_pty':
        if(!output.output.data.includes('sum=42'))errors.push(output);
        return call('stop_pty',{pty_session_id:handle});
      case 'stop_pty':return answer(n,'Settled calculator.');
      default:throw Error('Unexpected tool '+name);
    }
  };
  const f=await fixture(t,{drive,observeSelection:wire=>selections.push(wire)});
  await f.worker('calculator');
  const a=await f.task(['calculator'],{task_selection:true}),b=await f.task(['calculator'],{dependencies:[a.id]});
  await f.command({action:'task.publish',items:[a.id,b.id]});
  for(const i of [0,1]){
    const board=await f.until(s=>errors.length||s.reports[i]&&s.attempts[i].ended);
    assert.deepEqual(errors,[]);
    if(i===0) {
      await f.command({action:'worker.send',worker:'calculator',actor:'commander',text:'/agent reload'});
      assert.equal((await f.board()).inbox.find(row=>row.text==='/agent reload').state,'queued');
    }
    await f.accept(board.reports[i]);
    if(i===0) {
      const pending=await f.board();
      assert.equal(pending.attempts.length,1);
      assert.equal(pending.workers.find(w=>w.id==='calculator').session,claim.session);
      await f.command({action:'worker.send',worker:'calculator',actor:'commander',text:'Settle the calculator in its owning Session.'});
    }
  }
  const board=await f.until(s=>s.inbox.some(row=>row.text==='/agent reload'&&row.state==='sent')&&s.workers.find(w=>w.id==='calculator').session===null);
  const inspection=await f.get('/api/missions/inspect?worker=calculator&session='+board.attempts[0].session);
  assert.ok(inspection.messages.some(m=>m.role==='tool'&&m.name==='stop_pty'));
  assert.deepEqual(board.reports.map(r=>r.summary),['Calculator started.','Final file checked.']);
  assert.equal(selections.length,1);
  assert.deepEqual(board.attempts.map(a=>a.configurations[0].task_selection),[true,false]);
  const [first,second]=board.attempts;
  assert.notEqual(first.configRevision,second.configRevision);
  assert.deepEqual(await readFile(first.configPath),await readFile(second.configPath));
  assert.notEqual(board.attempts[0].session,board.attempts[1].session);
  assert.ok(seen[0][1]>0);
  assert.deepEqual(seen,[seen[0],seen[0]]);
});

test('an idle worker delivers a deferred reload when its last PTY exits without another message',options,async t=>{
  const drive=(wire,n)=>{
    const latest=wire.input.findLast(item=>item.type==='function_call_output'||item.role==='user');
    const call=(name,args)=>[{type:'response.output_item.done',item:{type:'function_call',call_id:name+'-'+n,
      name,arguments:JSON.stringify(args)}},answer(n,'')[1]];
    if(latest.type==='function_call_output') {
      assert.equal(JSON.parse(latest.output).status,'succeeded',latest.output);
      if(latest.call_id.startsWith('tool_search-'))return call('start_pty',{argv:['sh','-c','while [ ! -f done ]; do sleep .05; done']});
      return answer(n,'Waiting for the file.');
    }
    return latest.content.some(p=>p.text?.includes('Watch for the file'))?call('tool_search',{query:'pty'}):answer(n,'Ready.');
  };
  const f=await fixture(t,{drive}),worker=await f.worker('watcher');
  const send=text=>f.command({action:'worker.send',actor:'commander',worker:worker.id,text});
  const sent=await send('Watch for the file.');
  const ready=s=>s.workers.find(w=>w.id===worker.id).ready;
  await f.until(s=>ready(s)&&s.inbox.find(row=>row.id===sent.id).state==='sent');
  const pending=await send('/agent reload');
  const state=s=>s.inbox.find(row=>row.id===pending.id).state;
  assert.equal(state(await f.board()),'queued');
  await writeFile(join(worker.project,'done'),'');
  await f.until(s=>ready(s)&&state(s)==='sent');
  const view=await f.get('/api/missions/inspect?worker=watcher');
  assert.ok(view.messages.some(m=>m.text?.includes('Agent `watcher` reloaded at definition')));
});

test('a blocked native exploration continues once with its original claim and excludes a hypothesis',options,async t=>{
  const actions=[],views=[],suffix='CORE-END-命令地图';
  let claim;
  const drive=(wire,n)=>{
    const call=(name,args)=>{
      actions.push(name);
      return [{type:'response.output_item.done',item:{type:'function_call',call_id:name+'-'+n,name,arguments:JSON.stringify(args)}},answer(n,'')[1]];
    };
    const latest=wire.input.findLast(item=>item.type==='function_call_output'||item.role==='user'&&item.content?.some(part=>part.text?.includes('[Echidna ')));
    if(latest?.type==='function_call_output'){
      const result=JSON.parse(latest.output);
      assert.equal(result.status,'succeeded',latest.output);
      if(latest.call_id.startsWith('task_claim-')){
        claim=result.output;
        assert.equal(claim.task.question,'Is the input missing?');
        return call('run_command',{argv:[process.execPath,'-e',script({},`console.log(command({action:'task.block',item:'${claim.task.id}',reason:'Which temporary directory can I use?'}));`)]});
      }
      if(latest.call_id.startsWith('run_command-'))return answer(n,'The source is intact. Waiting for a scratch directory.');
      assert.fail('No additional sampling after a standalone report.');
    }
    const body=JSON.stringify(latest);
    if(body?.includes('[Echidna graph wake'))return call('task_claim',{});
    if(body?.includes('[Echidna continuation')){
      assert.ok(body.includes(claim.attempt));
      return call('report_submit',{attempt:claim.attempt,summary:'[excluded] Original input contains the row.',artifacts:[],limitations:[],
        checks:[{criterion:'Result checked',result:'passed',evidence:['session:'+claim.session]}]});
    }
    return answer(n,'Waiting for a decision.');
  };
  const f=await fixture(t,{drive,parallelism:1,config:text=>text+'\n[runtime]\ntask_selection = true\n',observeSelection:wire=>{
    const input=wire.input.flatMap(row=>row.content??[]).find(part=>part.text?.startsWith('TASK_CONTEXT_CANDIDATES_V1\n'));
    if(input)views.push(JSON.parse(input.text.split('\n')[1]));
  }});
  const worker=await f.worker('explorer'),dir=join(worker.project,'.echidna','memory','agents',worker.id);
  await mkdir(dir,{recursive:true});
  await writeFile(join(dir,'core.md'),'# Prior observations\n'+'x'.repeat(1550)+suffix);
  const task=await f.task(['explorer'],{task_selection:true,question:'Is the input missing?',input_modality:'image',checkpoint_seconds:90,resources:[join(f.demo.project,'scratch')]});
  const draft=await f.task(['explorer'],{dependencies:[task.id]});
  await f.command({action:'task.publish',items:[task.id]});
  const waiting=await f.until(s=>s.items[0].state==='awaiting_report');
  assert.equal(waiting.items[0].blocker,'Which temporary directory can I use?');
  assert.equal(waiting.attempts[0].checkpoint.receipt?.name,'run_command');
  assert.equal(waiting.reports.length,0);
  assert.equal(waiting.inbox.filter(m=>m.awaitingReport===claim.attempt).length,1);
  await f.command({action:'mission.pause',mission:f.mission.id});
  const vision=async mode=>{
    const {revision,resourcesRevision}=await f.command({action:'worker.settings',worker:'explorer'});
    await f.command({action:'worker.configure',actor:'commander',worker:'explorer',selection:{role:'vision',mode,provider:null,revision,resourcesRevision}});
  };
  await vision('disabled');
  const unsent=await f.command({action:'worker.send',actor:'commander',worker:'explorer',attempt:claim.attempt,text:'Check the image again.'});
  await f.command({action:'mission.resume',mission:f.mission.id});
  const stillWaiting=await f.until(s=>s.inbox.find(m=>m.id===unsent.id).state!=='queued'&&s.inbox.find(m=>m.id===unsent.id).state!=='unknown');
  assert.match(stillWaiting.inbox.find(m=>m.id===unsent.id).cancelReason,/not sent.*disabled/);
  assert.equal(stillWaiting.attempts[0].state,'awaiting_report');
  assert.equal(stillWaiting.attempts[0].configurations.length,1);
  assert.equal(stillWaiting.items[0].blocker,waiting.items[0].blocker);
  await f.command({action:'mission.pause',mission:f.mission.id});
  await vision('primary_direct');
  const reply=await f.command({action:'worker.send',actor:'commander',worker:'explorer',attempt:claim.attempt,task_selection:true,text:'Use the assigned scratch directory.'});
  await f.restart();
  const paused=await f.board();
  assert.equal(paused.inbox.find(row=>row.id===reply.id).state,'queued');
  assert.equal(paused.attempts[0].state,'awaiting_report');
  assert.deepEqual(paused.attempts[0].checkpoint,waiting.attempts[0].checkpoint);
  await f.command({action:'mission.resume',mission:f.mission.id});
  const review=await f.until(s=>s.attempts[0].ended&&s.items[0].state==='review');
  assert.equal(review.attempts.length,1);assert.equal(review.attempts[0].id,claim.attempt);
  assert.equal(review.attempts[0].session,claim.session);
  assert.equal(review.inbox.find(row=>row.id===reply.id).state,'sent');
  assert.equal(review.attempts[0].configurations.length,2);assert.equal(review.items[0].blocker,null);
  assert.deepEqual(review.attempts[0].configurations.map(row=>row.task_selection),[true,true]);
  assert.deepEqual(actions,['task_claim','run_command','report_submit']);
  assert.equal(views.length,2,'the commander does not inherit the Chat setting');
  const selected=views.filter(view=>view.context.some(unit=>unit.core_range));
  assert.equal(selected.length,2,'one selector each for the claim and continuation');
  assert.ok(selected.every(view=>view.context.find(unit=>unit.core_range).excerpt.endsWith(suffix)));
  assert.equal(review.reports[0].conclusion,'excluded');
  await f.accept(review.reports[0]);
  const ready=await f.board();
  assert.equal(ready.items[1].dispatched,false);
  assert.deepEqual(ready.graph.tasks[1].waitingDecision,[task.id]);
  await f.command({action:'task.publish',items:[draft.id]},409);
  await f.command({action:'task.resolve',item:draft.id,outcome:'cancelled',reason:'The input hypothesis was disproved.'});
  assert.equal((await f.board()).attempts.length,1);
});

test('an accepted probe releases only the chosen route and a changed input prevents acceptance',options,async t=>{
  const f=await fixture(t),worker=await f.worker('probe');
  const question=await f.task(['probe'],{question:'Is the sample intact?'}),path=join(worker.project,question.id+'.md');
  const chosen=await f.task(['probe'],{title:'Check the sample',inputs:[path],dependencies:[question.id]});
  const other=await f.task(['probe'],{title:'Replace missing sample',dependencies:[question.id]});
  await f.command({action:'task.publish',items:[question.id]});
  const settled=await f.until(s=>s.attempts[0]?.ended);
  const report=settled.reports[0],decision={reports:[report.id],reason:'The sample exists. Verify it directly.'};
  const release={action:'task.publish',items:[chosen.id],decision};
  await f.command(release,409);
  await f.accept(report);
  const held=await f.board();
  assert.equal(held.inbox.filter(m=>m.graph).length,1);
  assert.deepEqual(held.graph.tasks[1].waitingDecision,[question.id]);
  await f.command(release);
  const checked=await f.until(s=>s.attempts[1]?.ended);
  assert.deepEqual(checked.attempts.map(a=>a.item),[question.id,chosen.id]);
  assert.deepEqual(checked.items[1].decisions[0].reports,decision.reports);
  assert.deepEqual(checked.attempts[1].sources,[{report:report.id,path,hash:report.artifacts[0].hash}]);
  await writeFile(path,'Replaced by later work');
  await f.command({action:'report.review',report:checked.reports[1].id,decision:'accepted',review:'Earlier bytes only.'},409);
  await f.command({action:'task.resolve',item:other.id,outcome:'cancelled',reason:'Unneeded branch.'});
  const final=await f.board();
  assert.equal(final.reports[0].decision,'accepted');assert.equal(final.reports[1].decision,'pending');
  assert.equal(final.items[2].state,'cancelled');
});

test('native children claim a published DAG, retain wake usage and wait for report review before dependency release',options,async t=>{
  const f=await fixture(t,{holdAfterReport:true});await f.worker('alpha');await f.worker('beta');
  const first=await f.task(['alpha','beta']),dependent=await f.task(['alpha','beta'],{dependencies:[first.id],title:'Dependent verification'});
  assert.equal(first.worker,null);assert.deepEqual(first.eligibleWorkers,['alpha','beta']);
  await f.command({action:'task.dispatch',item:first.id},409);
  await f.command({action:'task.publish',actor:'alpha',items:[first.id,dependent.id]},409);
  await f.command({action:'task.publish',actor:'commander',items:[first.id,dependent.id]});
  let board=await f.until(state=>state.reports.length===1&&f.isHeld());
  const attempt=board.attempts[0],report=board.reports[0],owner=board.workers.find(worker=>worker.id===attempt.worker);
  assert.equal(attempt.ended,null);assert.equal(attempt.inputStarted,true);
  assert.equal(attempt.model,'fixture-text');assert.equal(attempt.configurations.length,1);
  assert.ok(attempt.usage.some(row=>row.input_tokens===400),'the request that emitted the claim tool belongs to its attempt');
  assert.equal(board.items.find(item=>item.id===dependent.id).state,'queued');
  assert.equal(board.inbox.filter(message=>message.graph).length,1,'the unaccepted dependency does not wake another child');
  const changes=()=>f.get('/api/missions/graph-changes?mission='+f.mission.id+'&after=0');
  assert.deepEqual((await changes()).changes.filter(change=>change.kind==='unlocked').map(change=>change.item),[first.id]);
  await f.command({action:'report.review',report:report.id,decision:'accepted',review:'Too early'},409);
  await f.command({action:'task.claim',actor:attempt.worker,mission:f.mission.id,item:first.id},409);
  f.release();await f.until(state=>state.attempts[0].ended!==null);await f.accept(report);
  board=await f.until(state=>state.reports.length===2&&state.attempts[1].ended!==null);
  assert.notEqual(board.attempts[1].session,owner.session);
  assert.equal(board.workers.find(w=>w.id===owner.id).sessionStates[owner.session],'archived');
  assert.equal(board.attempts[1].worker,attempt.worker);assert.ok(board.attempts[1].usage.length>0);
  assert.equal(board.inbox.filter(message=>message.graph?.outcome==='claimed').length,2);
  await f.accept(board.reports[1]);
  assert.deepEqual((await changes()).changes.filter(change=>change.kind==='unlocked').map(change=>change.item),[first.id,dependent.id]);
  const graph=await f.get('/api/missions/graph?mission='+f.mission.id);
  assert.equal(graph.items.length,2);assert.equal(graph.claims.length,2);assert.equal(graph.reports.length,2);
  assert.ok(graph.items.every(item=>item.state==='accepted'));
});

test('concurrent claims in one wake create one attempt and operation replay returns the original claim',options,async t=>{
  const body=`(async()=>{
const operation_id=require('node:crypto').randomUUID();
const request={operation_id,action:'task.claim',mission:wake.mission,item:wake.item,actor:c.worker};
const post=body=>fetch(c.origin+'/api/missions/command',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
const requests=[request,{...request,operation_id:require('node:crypto').randomUUID()}];
const replies=await Promise.all(requests.map(post));
const rows=await Promise.all(replies.map(async reply=>({status:reply.status,body:await reply.json()})));
const successful=rows.find(row=>row.status===200);if(!successful||rows.filter(row=>row.status===200).length!==1)throw Error(JSON.stringify(rows));
const replay=await post(requests[rows.findIndex(row=>row.status===200)]);
if(replay.status!==200||JSON.stringify(await replay.json())!==JSON.stringify(successful.body))throw Error('Claim replay changed its outcome');
fs.writeFileSync('claim-race.json',JSON.stringify(rows));
const claim=successful.body,artifact=path.resolve('race.md');fs.writeFileSync(artifact,'Exactly one task claim.');
console.log(command({action:'report.submit',attempt:claim.attempt,summary:'One concurrent claim succeeded.',artifacts:[artifact],limitations:[],checks:[{criterion:'Result checked',result:'passed',evidence:[artifact]}]}));
})().catch(error=>{console.error(error);process.exitCode=1;});`;
  const f=await fixture(t,{body});const worker=await f.worker('race');const task=await f.task(['race']);
  await f.command({action:'task.publish',items:[task.id]});const board=await f.until(state=>state.reports.length===1&&state.attempts[0].ended!==null);
  assert.equal(board.attempts.length,1);const rows=JSON.parse(await readFile(join(worker.project,'claim-race.json'),'utf8'));
  assert.deepEqual(rows.map(row=>row.status).sort(),[200,409]);
});

test('resource overlap and mission parallelism bound wakes without worker polling',options,async t=>{
  const f=await fixture(t);await f.worker('alpha');await f.worker('beta');await f.worker('gamma');
  const first=await f.task(['alpha'],{resources:[join(f.demo.project,'shared')]}),second=await f.task(['beta'],{resources:[join(f.demo.project,'shared','child')]}),third=await f.task(['gamma']);
  await f.command({action:'task.publish',items:[first.id,second.id,third.id]});
  let board=await f.until(state=>state.reports.length===2&&state.attempts.every(attempt=>attempt.ended!==null));
  assert.equal(board.attempts.length,2);assert.equal(board.items.find(item=>item.id===second.id).worker,null);
  assert.match(board.graph.tasks.find(row=>row.item===second.id).reason,/exclusive resources/);
  const firstAttempt=board.attempts.find(attempt=>attempt.item===first.id);await f.accept(board.reports.find(report=>report.attempt===firstAttempt.id));
  board=await f.until(state=>state.reports.length===3);assert.equal(board.attempts.length,3);
});

test('a child ending without a claim leaves a visible blocker and never repeatedly wakes itself',options,async t=>{
  const f=await fixture(t,{omit:true});await f.worker('idle');const item=await f.task(['idle']);
  await f.command({action:'task.publish',items:[item.id]});
  let board=await f.until(state=>state.items[0].blocker!==null);
  assert.match(board.items[0].blocker,/before claiming/);assert.equal(board.attempts.length,0);
  assert.equal(board.inbox.filter(message=>message.graph).length,1);assert.equal(board.inbox.find(message=>message.graph).graph.outcome,'unclaimed');
  await f.command({action:'worker.send',actor:'commander',worker:'idle',text:'Inspect without claiming.'});
  await f.until(state=>state.workers.find(worker=>worker.id==='idle').ready);
  board=await f.board();assert.equal(board.inbox.filter(message=>message.graph).length,1);
  await f.command({action:'task.claim',actor:'idle',mission:f.mission.id,item:item.id},409);
  await f.command({action:'task.publish',items:[item.id]});
  board=await f.until(state=>state.inbox.filter(message=>message.graph?.outcome==='unclaimed').length===2);
  assert.equal(board.attempts.length,0,'republish is explicit, and no fabricated execution attempt is created');
});

test('paused and reopened graphs require explicit resume and never dispatch automatically on restart',options,async t=>{
  const f=await fixture(t);await f.worker('restart');const task=await f.task(['restart']);
  await f.command({action:'mission.pause',mission:f.mission.id});await f.command({action:'task.publish',items:[task.id]});
  let board=await f.board();assert.equal(board.attempts.length,0);assert.equal(board.inbox.filter(message=>message.graph).length,0);
  await f.restart();board=await f.board();assert.equal(board.missions[0].state,'paused');assert.equal(board.attempts.length,0);
  await f.command({action:'mission.resume',mission:f.mission.id});board=await f.until(state=>state.reports.length===1&&state.attempts[0].ended!==null);
  assert.equal(board.attempts.length,1);
  await f.restart();board=await f.board();assert.equal(board.missions[0].state,'paused');assert.equal(board.attempts.length,1);
  assert.equal(board.attempts[0].state,'review','a completed review attempt does not become an uncertain replay');
});

test('pause during an active wake rejects work without looping and publication waits for that turn to end',options,async t=>{
  const f=await fixture(t,{holdBeforeClaim:true});await f.worker('paused');const task=await f.task(['paused']);
  await f.command({action:'task.publish',items:[task.id]});await f.until(()=>f.isHeld());
  const active=await f.board(),wake=active.inbox.find(row=>row.graph).id;
  const native={action:'task.claim',actor:'paused',wake,native_session:active.workers.find(row=>row.id==='paused').session};
  await f.command({...native,native_session:'old-session'},409);
  await f.command({...native,wake:randomUUID()},409);
  assert.equal((await f.board()).attempts.length,0);
  await f.command({action:'worker.close',actor:'commander',worker:'paused',reason:'Still belongs to the graph'},409);
  await f.command({action:'task.resolve',actor:'paused',item:task.id,outcome:'cancelled',reason:'Foreign authority'},409);
  await f.command({action:'task.resolve',actor:'commander',item:task.id,outcome:'cancelled',reason:'Active wake'},409);
  await f.command({action:'mission.pause',mission:f.mission.id});
  const claim=await f.command(native);
  assert.equal(claim.claimed,false);assert.match(claim.reason,/paused/);
  await f.command(native,409);
  await f.command({action:'task.publish',items:[task.id]},409);
  f.release();const board=await f.until(state=>state.workers.find(worker=>worker.id==='paused').ready);
  assert.equal(board.attempts.length,0);assert.equal(board.inbox.filter(message=>message.graph).length,1);
});

test('configuration persistence failure never publishes a partial graph claim',options,async t=>{
  const f=await fixture(t,{holdBeforeClaim:true}),worker=await f.worker('broken-config'),item=await f.task([worker.id]);
  await f.command({action:'task.publish',items:[item.id]});
  const active=await f.until(()=>f.isHeld());
  await writeFile(join(worker.project,'..','attempt-configurations'),'directory blocked by fixture',{flag:'wx'});
  const reply=await f.command({action:'task.claim',actor:worker.id,native_session:active.workers.find(w=>w.id===worker.id).session,
    wake:active.inbox.find(row=>row.graph).id},409);
  assert.match(reply.error,/capture the claim configuration/);
  const snapshot=await f.board();
  assert.equal(snapshot.items[0].worker,null);assert.equal(snapshot.attempts.length,0);
  assert.equal(snapshot.inbox.find(row=>row.graph).graph.outcome,'unclaimed');
  assert.match(snapshot.items[0].blocker,/claim configuration/);
  assert.ok(!snapshot.events.some(row=>row.kind==='task.claimed'));
  f.release();
});

test('restart before claim records an interrupted wake and requires inspection instead of replay',options,async t=>{
  const f=await fixture(t,{holdBeforeClaim:true});await f.worker('interrupted');const task=await f.task(['interrupted']);
  await f.command({action:'task.publish',items:[task.id]});await f.until(()=>f.isHeld());
  await f.restart(true);f.release();let board=await f.board();
  assert.equal(board.missions[0].state,'paused');assert.equal(board.attempts.length,0);
  assert.match(board.items[0].blocker,/restarted before the child claimed/);
  assert.equal(board.inbox.find(message=>message.graph).graph.outcome,'interrupted');
  await f.command({action:'mission.resume',mission:f.mission.id});board=await f.board();
  assert.equal(board.inbox.filter(message=>message.graph).length,1);assert.equal(board.attempts.length,0);
});

test('restart after claim preserves unknown ownership and submitted evidence without automatic redispatch',options,async t=>{
  const f=await fixture(t,{holdAfterReport:true});await f.worker('claimed');const task=await f.task(['claimed']);
  await f.command({action:'task.publish',items:[task.id]});await f.until(state=>state.reports.length===1&&f.isHeld());
  await f.restart(true);f.release();const board=await f.board();
  assert.equal(board.attempts.length,1);assert.equal(board.attempts[0].state,'unknown');assert.equal(board.items[0].state,'unknown');
  assert.equal(board.reports.length,1);assert.equal(board.reports[0].decision,'pending');
  await f.command({action:'task.publish',items:[task.id]},409);
  await f.command({action:'report.review',report:board.reports[0].id,decision:'accepted',review:'Unconfirmed turn'},409);
});

test('uncertain wake delivery requires explicit inspected resolution before the worker can be reused',options,async t=>{
  const f=await fixture(t,{failWake:true});await f.worker('recoverable');const task=await f.task(['recoverable']);
  await f.command({action:'task.publish',items:[task.id]});let board=await f.until(state=>state.items[0].blocker!==null);
  const message=board.inbox.find(row=>row.graph);assert.equal(message.state,'unknown');assert.equal(message.graph.outcome,'unclaimed');
  await f.command({action:'message.cancel',actor:'commander',message:message.id,reason:'Cannot discard uncertainty'},409);
  await f.command({action:'message.resolve',actor:'recoverable',message:message.id,reason:'Not the main Session'},409);
  await f.command({action:'task.publish',items:[task.id]},409);board=await f.board();assert.equal(board.inbox.filter(row=>row.graph).length,1);
  await f.command({action:'message.resolve',actor:'commander',message:message.id,reason:'Inspected native Session: preparation failed before any graph work.'});
  await f.command({action:'task.publish',items:[task.id]});board=await f.until(state=>state.reports.length===1&&state.attempts[0].ended!==null);
  const original=board.inbox.find(row=>row.id===message.id);assert.equal(original.state,'unknown');assert.match(original.graph.resolution,/Inspected native Session/);
  assert.equal(board.attempts.length,1);assert.equal(board.inbox.filter(row=>row.graph).length,2);
});

test('report submission retains a parallelism slot until the native turn actually ends',options,async t=>{
  const f=await fixture(t,{parallelism:1,holdAfterReport:true});await f.worker('first');await f.worker('second');
  const first=await f.task(['first']),second=await f.task(['second']);await f.command({action:'task.publish',items:[first.id,second.id]});
  let board=await f.until(state=>state.reports.length===1&&f.isHeld());assert.equal(board.attempts[0].ended,null);
  assert.equal(board.inbox.filter(message=>message.graph).length,1,'a submitted report still owns its active native slot');
  assert.match(board.graph.tasks.find(row=>row.item===second.id).reason,/parallelism/);
  f.release();board=await f.until(state=>state.reports.length===2&&state.attempts[1].ended!==null);
  assert.equal(board.attempts.length,2);assert.equal(board.reports[0].decision,'pending','independent work needs capacity, not unrelated report acceptance');
});

test('a returned pooled task can move to an idle child while its previous owner works elsewhere',options,async t=>{
  let unrelatedId;
  const f=await fixture(t,{holdAfterReport:result=>unrelatedId!==undefined&&result.output.includes(unrelatedId)});
  await f.worker('previous');await f.worker('available');
  const returned=await f.task(['previous','available']);await f.command({action:'task.publish',items:[returned.id]});
  let board=await f.until(state=>state.reports.length===1&&state.attempts[0].ended!==null);
  const original=board.attempts[0];assert.equal(original.worker,'previous');
  await f.command({action:'report.review',actor:'commander',report:board.reports[0].id,decision:'returned',review:'An independent child must add the missing verification.'});
  const unrelated=await f.task(['previous'],{title:'Unrelated verification'});unrelatedId=unrelated.id;
  await f.command({action:'task.publish',items:[unrelated.id]});
  board=await f.until(state=>state.reports.length===2&&f.isHeld());
  assert.equal(board.attempts.find(attempt=>attempt.item===unrelated.id).ended,null);
  assert.equal(board.workers.find(worker=>worker.id==='previous').ready,false);
  await f.command({action:'task.publish',items:[returned.id]});
  board=await f.until(state=>state.attempts.some(attempt=>attempt.item===returned.id&&attempt.worker==='available'&&attempt.ended!==null));
  const attempts=board.attempts.filter(attempt=>attempt.item===returned.id);
  assert.equal(attempts.length,2);assert.equal(attempts[0].id,original.id);assert.equal(attempts[0].state,'failed');
  assert.equal(attempts[1].worker,'available');assert.equal(attempts[1].state,'review');
  assert.equal(board.attempts.find(attempt=>attempt.item===unrelated.id).ended,null,'the unrelated native turn remains active');
  f.release();await f.until(state=>state.attempts.every(attempt=>attempt.ended!==null));
});

test('a native reframe starts a new root without changing the contract or silently closing the old question',options,async t=>{
  const limits='Read only the supplied row counts. Do not change the files.',claims=[],errors=[];
  const follow={workers:['reader'],title:'Reconcile unique IDs',objective:'Check if duplicate exports explain the discrepancy.',
    subjects:['export.id'],inputs:[],resources:[],acceptance:['IDs checked']};
  let mission,report;
  const reason='The import is complete. Reconsider how the export is counted.';
  const drive=(wire,n)=>{
    const latest=wire.input.findLast(item=>item.type==='function_call_output'||item.role==='user'&&
      item.content.some(row=>/Echidna (?:mission|graph)|\[Echidna host|Reconsider the approach\.|Exclude the import theory\./.test(row.text??'')));
    const call=(name,args)=>[{type:'response.output_item.done',item:{type:'function_call',call_id:name+'-'+n,
      name,arguments:JSON.stringify(args)}},answer(n,'')[1]];
    if(latest.type==='function_call_output') {
      const result=JSON.parse(latest.output);
      if(result.status!=='succeeded'){errors.push(result);return answer(n,'Error.');}
      if(latest.call_id.startsWith('task_claim-')) {
        const claim=result.output;claims.push(claim);
        return call('report_submit',{attempt:claim.attempt,summary:claim.task.question?'[excluded] Import verified.':'IDs verified.',
          checks:[{criterion:claim.task.acceptance[0],result:'passed',evidence:['session:'+claim.session]}],artifacts:[],limitations:[]});
      }
      return answer(n,'Recorded.');
    }
    if(!JSON.stringify(wire).includes(limits)||!JSON.stringify(wire).includes('Original mission contract.'))
      errors.push('The host lost the active mission contract.');
    if(latest.content.some(row=>row.text?.includes('[Echidna graph wake')))return call('task_claim',{});
    if(latest.content.some(row=>row.text?.includes('Reconsider the approach.')))
      return call('task_advance',{mission,reframe:true,reason,reports:[report],tasks:[follow]});
    if(latest.content.some(row=>row.text?.includes('Exclude the import theory.')))
      return call('task_advance',{mission,reason,reports:[report],stop:'excluded'});
    return answer(n,'Ready.');
  };
  const f=await fixture(t,{drive,limits,parallelism:1});mission=f.mission.id;
  await f.worker('reader');
  const original=await f.task(['reader'],{question:'Did import drop any records?'});
  await f.command({action:'task.publish',items:[original.id]});
  const ready=async count=>{
    const state=await f.until(s=>errors.length||s.reports.length===count&&s.attempts.at(-1).ended&&s.workers.every(w=>w.ready));
    assert.deepEqual(errors,[]);return state.reports.at(-1);
  };
  const old=await ready(1);report=old.id;
  const change={action:'task.advance',mission,actor:'commander',reason,reports:[report],tasks:[follow],reframe:true};
  assert.match((await f.command(change,409)).error,/accepted reports/);
  await f.accept(old);
  await f.command({action:'worker.send',worker:'commander',text:'Reconsider the approach.'});
  const replacement=await ready(2);
  assert.deepEqual(claims.map(c=>c.missionContract),Array(2).fill({goal:f.mission.goal,limits,criteria:f.mission.acceptance}));
  const root=claims[1].task;
  assert.deepEqual(root.dependencies,[]);assert.deepEqual(root.reframe.reports,[report]);
  assert.equal(root.reframe.reason,reason);assert.deepEqual(root.subjects,follow.subjects);
  await f.accept(replacement);
  const finish=(criterion,status)=>f.command({action:'mission.finish',mission,report:'Verified unique IDs.',
    verification:[{criterion,reports:[replacement.id]}]},status);
  assert.match((await finish('IDs checked',400)).error,/mission criterion/);
  assert.match((await finish(f.mission.acceptance[0],409)).error,/remaining exploration/);
  await f.command({action:'worker.send',worker:'commander',text:'Exclude the import theory.'});
  await f.until(s=>errors.length||s.items[0].stop&&s.workers.find(w=>w.commander).ready);
  assert.deepEqual(errors,[]);
  await finish(f.mission.acceptance[0],200);
  await f.restart();
  const board=await f.board();
  assert.deepEqual(board.graph.paths[0].items,[root.id]);
  assert.equal(board.items[0].stop.kind,'excluded');assert.deepEqual(board.items[1].reframe,root.reframe);
  assert.equal(board.missions[0].limits,limits);
});

test('reviewed project knowledge crosses workers using a single selection and a scoped context read',options,async t=>{
  const received=[],selections=[],observations=[],errors=[];
  let path,claim;
  const drive=(wire,n)=>{
    const item=wire.input.findLast(item=>item.type==='function_call_output'||item.role==='user'&&item.content?.some(part=>part.text?.includes('Echidna graph wake')));
    const call=(name,args)=>[{type:'response.output_item.done',item:{type:'function_call',call_id:name+'-'+n,
      name,arguments:JSON.stringify(args)}},answer(n,'')[1]];
    if(!item)return answer(n,'Ready.');
    if(item.type!=='function_call_output') {
      received.push(JSON.stringify(wire.input));return call('task_claim',{});
    }
    const result=JSON.parse(item.output);
    if(result.status!=='succeeded'){errors.push(result);return answer(n,'Failed.');}
    const submit=(summary,files,knowledge)=>call('report_submit',{attempt:claim.attempt,summary,artifacts:files,limitations:[],knowledge,
      checks:[{criterion:'Result checked',result:'passed',evidence:files.length?files:['session:'+claim.session]}]});
    if(item.call_id.startsWith('task_claim-')) {
      claim=result.output;
      if(claim.task.title==='Producer')return submit('Tested the SDK',[path],[
        {kind:'fact',subject:'ClientOptions.timeout',version:'2.0',statement:'SDK timeout uses milliseconds.',criterion:'Result checked'},
        {kind:'hypothesis',subject:'ClientOptions.timeout',statement:'Older files may need conversion.',criterion:'Result checked'}]);
      const id=received.at(-1).match(/knowledge:E-[0-9a-f]{24}/)?.[0];
      if(!id){errors.push('missing source reference');return answer(n,'Failed.');}
      return call('context_read',{operation:'read',reference:id,max_bytes:1024});
    }
    if(item.call_id.startsWith('context_read-')) {
      observations.push(result.output);return submit('Checked retained documentation.',[]);
    }
    throw new Error('Unexpected call '+item.call_id);
  };
  const f=await fixture(t,{drive,observeSelection:wire=>selections.push(wire)});
  path=join(await realpath(f.demo.project),'spec.txt');await writeFile(path,'Original reference: SDK value 5027.\n');
  await f.worker('writer');await f.worker('reader');
  const subjects=['ClientOptions.timeout'];
  const first=await f.task(['writer'],{title:'Producer',subjects});
  const next=await f.task(['reader'],{title:'Reader',subjects,task_selection:true,dependencies:[first.id]});
  await f.command({action:'task.publish',items:[first.id,next.id]});
  const initial=await f.until(s=>errors.length||s.reports.length&&s.attempts[0].ended);
  assert.deepEqual(errors,[]);
  const graph=()=>f.get('/api/knowledge?task='+next.id);
  const submitted=await graph();
  assert.equal(submitted.nodes.length,3);
  assert.ok(submitted.nodes.every(node=>node.status==='pending'));
  assert.ok(!JSON.stringify(submitted).includes(f.demo.root));
  assert.equal(selections.length,0);
  await f.accept(initial.reports[0]);
  const final=await f.until(s=>errors.length||s.reports.length===2&&s.attempts[1].ended);
  assert.deepEqual(errors,[]);
  assert.equal(selections.length,1);
  assert.match(JSON.stringify(selections[0].input),/SDK timeout uses milliseconds/);
  assert.doesNotMatch(JSON.stringify(selections[0].input),/SDK value 5027/);
  assert.match(received[1],/shared_knowledge/);assert.doesNotMatch(received[1],/SDK value 5027/);
  assert.equal(observations[0].entries[0].scope,'knowledge');
  assert.match(observations[0].entries[0].text,/SDK value 5027/);
  assert.equal(claim.missionContract.goal,f.mission.goal);assert.deepEqual(claim.missionContract.criteria,f.mission.acceptance);
  await f.accept(final.reports[1]);
  const accepted=await graph();
  assert.doesNotMatch(JSON.stringify([accepted,await f.board(),await f.get('/api/missions/graph?mission='+f.mission.id)]),/indexTerms/);
  assert.equal(accepted.nodes.find(n=>n.kind==='fact').status,'verified');
  assert.equal(accepted.nodes.find(n=>n.kind==='hypothesis').status,'unverified');
  assert.ok(accepted.related.some(row=>row.reasons.some(reason=>reason.includes('Shared subject'))));
  assert.ok(accepted.cost.requests>=5&&accepted.cost.input>0&&accepted.cost.output>0);
  assert.equal(accepted.cost.selected,2);
  await f.restart();
  assert.deepEqual((await graph()).nodes,accepted.nodes);
});

test('a new mission starts clean and a native commander can cite one reviewed project finding for the same worker',options,async t=>{
  let path,next,ref;
  const errors=[],claims=[],requests=[];
  const drive=(wire,n)=>{
    const latest=wire.input.findLast(item=>item.type==='function_call_output'||item.role==='user'&&
      item.content.some(part=>/Echidna (?:mission|graph)|\[Echidna host|Check the prior SDK/.test(part.text??'')));
    const call=(name,args)=>[{type:'response.output_item.done',item:{type:'function_call',name,call_id:name+'-'+n,
      arguments:JSON.stringify(args)}},answer(n,'')[1]];
    if(claims.length&&next!==undefined)requests.push(JSON.stringify(wire.input));
    if(latest?.type!=='function_call_output') {
      if(latest?.content.some(p=>p.text?.includes('[Echidna graph wake')))return call('task_claim',{});
      if(latest?.content.some(p=>p.text?.includes('Check the prior SDK')))return call('knowledge_search',{mission:next,query:'TimeUnitFact'});
      return answer(n,'Ready.');
    }
    const result=JSON.parse(latest.output);
    if(result.status!=='succeeded'){errors.push(result);return answer(n,'Failed.');}
    const output=result.output;
    if(latest.call_id.startsWith('knowledge_search-')) {
      ref=output.entries.find(row=>row.kind==='fact')?.id;
      if(!ref){errors.push('Missing project fact');return answer(n,'Missing fact.');}
      return call('task_launch',{mission:next,tasks:[{workers:['reader'],title:'Check units',objective:'Confirm the documented unit.',
        context_mode:'shared',knowledge_refs:[ref],inputs:[],resources:[],acceptance:['Result checked']}]});
    }
    if(!latest.call_id.startsWith('task_claim-'))return answer(n,'Published.');
    claims.push(output);
    const first=claims.length===1,criterion='Result checked';
    return call('report_submit',{attempt:output.attempt,summary:first?'PrivateSummaryToken':'Compared units.',
      checks:[{criterion,result:'passed',evidence:first?[path]:['session:'+output.session]}],artifacts:first?[path]:[],limitations:[],
      knowledge:first?[{kind:'fact',subject:'SDK',statement:'TimeUnitFact uses seconds.',criterion},
        {kind:'hypothesis',subject:'SDK',statement:'PrivateInterpretationToken',criterion}]:[]});
  };
  const f=await fixture(t,{drive,limits:'FirstMissionLimitToken'});
  path=join(await realpath(f.demo.project),'SDK.md');await writeFile(path,'Timeout unit is seconds.');
  await f.worker('reader');
  const task=await f.task(['reader']);await f.command({action:'task.publish',items:[task.id]});
  const settled=async count=>{
    const state=await f.until(s=>errors.length||s.reports.length===count&&s.attempts.at(-1).ended&&s.workers.every(w=>w.ready));
    assert.deepEqual(errors,[]);return state.reports.at(-1);
  };
  const report=await settled(1);await f.accept(report);
  await f.command({action:'mission.finish',mission:f.mission.id,report:'First mission complete.',
    verification:[{criterion:f.mission.acceptance[0],reports:[report.id]}]});
  await f.until(s=>s.workers.find(w=>w.commander).ready);
  next=(await f.command({action:'mission.create',title:'Check SDK',goal:'Compare the documented unit.',limits:'SecondMissionLimitToken',
    acceptance:['Compare units']})).id;
  await f.until(s=>s.workers.find(w=>w.commander).ready);
  await f.command({action:'worker.send',worker:'commander',text:'Check the prior SDK.'});
  await settled(2);
  assert.notEqual(claims[0].session,claims[1].session);
  assert.deepEqual(claims[1].task.knowledge_refs,[ref]);
  assert.equal(claims[1].missionContract.limits,'SecondMissionLimitToken');
  assert.doesNotMatch(requests.join(''),/PrivateSummaryToken|PrivateInterpretationToken|FirstMissionLimitToken/);
  assert.doesNotMatch(requests[0],/TimeUnitFact/);
  assert.match(requests.find(row=>row.includes('[Echidna graph wake')),/TimeUnitFact/);
  const view=await f.get('/api/knowledge?view=reasoning&mission='+next);
  assert.deepEqual(view.tasks.map(t=>t.knowledge_refs),[[ref]]);
  assert.doesNotMatch(JSON.stringify(view.nodes),/PrivateSummaryToken|PrivateInterpretationToken|TimeUnitFact/);
});

test('a reused identity gets fresh independent and evidence-only Sessions without inheriting earlier answers',options,async t=>{
  const limits='Read-only verification. No network access.',subject='SDK.options';
  const claims=[],waves=[],selectors=[],errors=[];
  let path,original,claim;
  const drive=(wire,n)=>{
    if(!wire.tools.some(tool=>tool.name==='task_claim'))return answer(n,'Ready.');
    const latest=wire.input.findLast(item=>item.type==='function_call_output'||item.role==='user'&&
      item.content.some(row=>row.text?.includes('Echidna graph wake')));
    const call=(name,args)=>[{type:'response.output_item.done',item:{type:'function_call',call_id:name+'-'+n,
      name,arguments:JSON.stringify(args)}},answer(n,'')[1]];
    if(latest?.type!=='function_call_output') {
      waves.push([JSON.stringify(wire.input)]);return call('task_claim',{});
    }
    waves.at(-1).push(JSON.stringify(wire.input));
    const result=JSON.parse(latest.output);
    if(result.status!=='succeeded'){errors.push(result);return answer(n,'Unexpected error.');}
    const submit=(summary,files=[],knowledge=[])=>call('report_submit',{attempt:claim.attempt,summary,artifacts:files,limitations:[],knowledge,
      checks:[{criterion:'Result checked',result:'passed',evidence:files.length?files:['session:'+claim.session]}]});
    if(latest.call_id.startsWith('task_claim-')) {
      claim=result.output;claims.push(claim);
      if(claim.task.context_mode==='shared')return submit('PreviousReportMarker',[path],[
        {kind:'fact',subject,statement:'PreviousConclusionMarker',criterion:'Result checked'}]);
      if(claim.task.context_mode==='evidence_only')return call('context_read',{operation:'read',reference:'knowledge:'+original,max_bytes:512});
      return submit('Fresh conclusion.');
    }
    if(latest.call_id.startsWith('context_read-')) {
      if(!result.output.entries[0]?.text.includes('RawInputMarker'))errors.push('No retained original');
      return submit('Checked the original.');
    }
    throw new Error('Unexpected call '+latest.call_id);
  };
  const f=await fixture(t,{drive,limits,observeSelection:wire=>selectors.push(JSON.stringify(wire.input))});
  path=join(await realpath(f.demo.project),'units.txt');await writeFile(path,'RawInputMarker 1250');
  await f.worker('reader');
  const seed=await f.task(['reader'],{title:'PreviousTitleMarker',subjects:[subject]});
  await f.command({action:'task.publish',items:[seed.id]});
  const accept=async count=>{
    const state=await f.until(s=>errors.length||s.events.some(e=>e.kind==='graph.wake.failed')||
      s.reports.length===count&&s.attempts.at(-1).ended&&s.workers.every(w=>w.ready));
    assert.deepEqual(errors,[]);assert.equal(state.reports.length,count,state.events.at(-1).text);
    await f.accept(state.reports.at(-1));return state.reports.at(-1).id;
  };
  const report=await accept(1);
  original=(await f.get('/api/knowledge')).nodes.find(node=>node.kind==='evidence').id;
  await f.command({action:'lesson.record',actor:'commander',worker:'reader',report,lesson:'PreviousMemoryMarker',
    applies_to:subject,counterexample:'Check a different input.'});
  for(const context_mode of ['independent','evidence_only']) {
    await f.command({action:'task.advance',actor:'commander',mission:f.mission.id,reports:[report],reason:'PreviousReasonMarker',reframe:true,
      tasks:[{workers:['reader'],title:'Review units',objective:'Check units from supplied data.',inputs:[],resources:[],acceptance:['Result checked'],
        context_mode,subjects:[subject],task_selection:context_mode==='independent',knowledge_refs:context_mode==='independent'?[]:[original]}]});
    await accept(context_mode==='independent'?2:3);
  }
  assert.deepEqual(claims.map(c=>c.task.context_mode),['shared','independent','evidence_only']);
  assert.equal(new Set(claims.map(c=>c.session)).size,3);
  assert.equal(selectors.length,1);
  assert.doesNotMatch(JSON.stringify([selectors,waves.slice(1),claims.slice(1)]),/Previous(?:Report|Conclusion|Memory|Reason|Title)Marker/);
  assert.doesNotMatch(waves[1].join(''),/RawInputMarker|knowledge:E-[0-9a-f]{24}/);
  assert.match(waves[2][0],new RegExp('knowledge:'+original));assert.match(waves[2].at(-1),/RawInputMarker/);
  for(const c of claims)assert.deepEqual(c.missionContract,{goal:f.mission.goal,limits,criteria:f.mission.acceptance});
  const board=await f.board();
  assert.equal(board.items.at(-1).reframe.reason,'PreviousReasonMarker');
  await f.restart();
  const saved=(await f.board()).workers.find(w=>w.id==='reader');
  assert.equal(saved.sessionScopes[claims[2].session].isolation,'evidence_only');
  assert.deepEqual(saved.sessions,claims.map(c=>c.session));
});
