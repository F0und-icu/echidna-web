import assert from 'node:assert/strict';
import {EventEmitter,once} from 'node:events';
import {mkdtemp,readFile,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {Archive} from '../dist/server/storage/archive.js';
import {Workbench} from '../dist/server/workbench.js';
import {application} from '../dist/server/http/routes.js';
import {startDemo,demoEvents} from '../dist/server/demo/project.js';

const config=`schema_version=1
active_agent_profile="one"
[agent_profiles.one]
primary="p"
vision_mode="disabled"
generation=1
[providers.p]
model="fixture-model"
base_url="http://127.0.0.1:9"
binding="http_sse"
wire_api="responses"
generation=1
capability_mapping="fixture"
chatgpt_subscription={}
[capability_mappings.fixture]
version=1
context_window=272000
text_input=true
image_input=false
streaming=true
tool_call=true
structured_output=false
incremental_input=false
usage_reporting=true
`;

async function fixture(t,role='chat') {
  const root=await mkdtemp(join(tmpdir(),'echidna-agent-reload-')),binary=join(root,'fixture-cli'),configuration=join(root,'config.toml');
  await writeFile(configuration,config);
  await writeFile(join(root,'persona.md'),'old persona');
  for(const name of ['agent','reject','digest-mismatch','digest-missing','source-mismatch'])await writeFile(join(root,name+'.toml'),'fixture manifest');
  await writeFile(binary,`#!${process.execPath}
const fs=require('node:fs');
if(process.argv.includes('doctor')){
  fs.writeFileSync('doctor.pid',String(process.pid));
  process.on('SIGUSR1',()=>process.exit(0));setInterval(()=>{},1000);
}else{
const read=require('node:readline').createInterface({input:process.stdin});
const emit=(type,data)=>console.log(JSON.stringify({v:1,type,...data}));
const prompt=()=>emit('input',{mode:'task',active_processes:fs.existsSync('held')});
let session='fixture',paste=false,pendingReload,digest='fixture-digest',source={kind:'builtin',template:'technical_writing'};
emit('session',{session_id:session});prompt();
process.on('SIGUSR1',()=>{if(pendingReload){const finish=pendingReload;pendingReload=null;finish();}else{emit('turn',{state:'completed'});prompt();}});
process.on('SIGUSR2',()=>{emit('turn',{state:'stopped'});prompt();});
process.on('SIGINT',()=>{emit('turn',{state:'cancelled'});prompt();});
process.on('SIGWINCH',()=>{session='other';emit('session',{session_id:session});prompt();});
process.on('SIGURG',()=>prompt());
read.on('line',line=>{
  fs.appendFileSync('received',line+'\\n');
  if(line==='/paste'){paste=true;emit('input',{mode:'paste'});return;}
  if(paste&&line!=='/end')return;
  if(paste){paste=false;emit('sample',{role:'primary',request_id:1,state:'started'});return;}
  if(line==='/agent')emit('message',{text:JSON.stringify({session_id:session,agent_id:'writer',definition_digest:digest,memory:'project',source,research_enabled:false})});
  else if(line==='/context'){pendingReload=()=>{emit('message',{text:'Context inspected.'});prompt();};emit('message',{text:'Context inspection started.'});return;}
  else if(line.startsWith('/agent reload')) {
    if(line.endsWith('disconnect.toml')){process.exit(7);return;}
    if(line.endsWith('reject.toml')&&!fs.existsSync('fixed'))emit('message',{text:'Agent reload rejected: Agent identity differs.'});
    else if(line.endsWith('unknown.toml'))emit('message',{text:'Unrecognized reload response.'});
    else if(line.endsWith('slow.toml')){
      pendingReload=()=>{emit('message',{text:'Agent reload rejected: delayed fixture rejection.'});prompt();};return;
    }
    else {
      const path=line.slice('/agent reload '.length);
      if(line.startsWith('/agent reload '))source={kind:'local',manifest_path:fs.realpathSync(fs.statSync(path).isDirectory()?require('node:path').join(path,'agent.toml'):path)};
      digest=line.endsWith('digest-missing.toml')?undefined:line.endsWith('digest-mismatch.toml')?'different-digest':'fixture-digest';
      if(line.endsWith('source-mismatch.toml'))source={kind:'builtin',template:'technical_writing'};
      fs.writeFileSync('applied',fs.readFileSync('persona.md'));
      emit('message',{text:'Agent \`writer\` reloaded at definition \`fixture-digest\`; ProviderSession rebuilt. No model request or Tool execution was started. Enter a new instruction.'});
    }
  } else if(line==='/resume'){emit('turn',{state:'completed'});}
  else {emit('sample',{role:'primary',request_id:1,state:'started'});return;}
  prompt();
});
}
`,{mode:0o700});
  const archive=new Archive(join(root,'display','view.sqlite')),notice=new EventEmitter();
  // The protocol fixture has no durable transcript; the real CLI case below uses HistoryCache.
  const history={sessions:new Set(),binaryVersion:()=>'fixture-cli',read:async()=>[],forget(){}};
  const workbench=new Workbench(binary,root,configuration,archive,true,()=>notice.emit('change'),history,undefined,role);
  const app=application(workbench),base=await app.listen({host:'127.0.0.1',port:0});
  t.after(async()=>{await app.close();await workbench.runtime.close();archive.close();await rm(root,{recursive:true,force:true});});
  const wait=async(predicate)=>{const signal=AbortSignal.timeout(10000);while(!predicate())await once(notice,'change',{signal});};
  const post=async(body)=>{
    const response=await fetch(base+'/api/agent/reload',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(1500)});
    return {code:response.status,body:await response.json()};
  };
  const status=async(session='fixture')=>(await fetch(base+'/api/agent/reload?session='+encodeURIComponent(session))).json();
  const received=async()=>(await readFile(join(root,'received'),'utf8')).split('\n');
  const blockedDoctor=async()=>{
    const saved=await workbench.settings('fixture');
    const saving=workbench.settings('fixture',{revision:saved.revision,changes:[{path:['runtime','context_budget','pressure_bps'],value:8100}]});
    const deadline=Date.now()+5000;
    let pid;
    while(!pid){
      try{pid=Number(await readFile(join(root,'doctor.pid'),'utf8'));}
      catch(error){if(error.code!=='ENOENT')throw error;if(Date.now()>deadline)throw new Error('Doctor fixture did not start.');await new Promise(resolve=>setTimeout(resolve,10));}
    }
    const release=()=>process.kill(pid,'SIGUSR1');
    t.after(()=>{try{release();}catch(error){if(error.code!=='ESRCH')throw error;}});
    return {saving,release};
  };
  await workbench.switch(null);
  return {root,workbench,wait,post,status,received,base,blockedDoctor};
}

test('busy reload POST returns queued, deduplicates, then applies once after normal completion without another sample',async t=>{
  const {root,workbench,wait,post,status,received,base}=await fixture(t),runtime=workbench.runtime;
  const guide=await workbench.operatingGuide('fixture');
  assert.ok(guide.text.includes(base+'/api/agent/reload'));
  await workbench.send('fixture','Improve the method.');
  await wait(()=>runtime.state().requests.length===1);
  await writeFile(join(root,'persona.md'),'new persona');
  assert.deepEqual((await post({session:'fixture'})).body.status,'queued');
  assert.equal((await post({session:'fixture'})).body.status,'queued');
  assert.equal((await post({session:'fixture',manifest:'/another/agent.toml'})).code,409);
  assert.equal((await received()).filter(line=>line.startsWith('/agent reload')).length,0);
  runtime.child.kill('SIGUSR1');
  await wait(()=>workbench.state().agentReload?.status==='applied');
  assert.equal(await readFile(join(root,'applied'),'utf8'),'new persona');
  assert.equal(runtime.session,'fixture');assert.equal(runtime.ready,true);
  assert.equal(runtime.state().requests.length,1);
  assert.equal((await status()).status,'applied');
  assert.equal((await received()).filter(line=>line==='/agent reload').length,1);
  await workbench.send('fixture','Another explicit task.');
  await wait(()=>runtime.state().requests.length===2);
  assert.equal((await post({session:'fixture'})).body.status,'queued');
  runtime.child.kill('SIGUSR1');
  await wait(()=>workbench.state().agentReload?.status==='applied');
  assert.equal((await received()).filter(line=>line==='/agent reload').length,2);
});

test('Agent reload waits for live processes without blocking the next ordinary turn',async t=>{
  const {root,workbench,wait,post,status,received}=await fixture(t),runtime=workbench.runtime;
  await workbench.send('fixture','Start a long-lived interpreter.');
  await wait(()=>runtime.state().requests.length===1);
  await writeFile(join(root,'held'),'');
  assert.equal((await post({session:'fixture'})).body.status,'queued');
  runtime.child.kill('SIGUSR1');
  await wait(()=>runtime.ready&&runtime.activeProcesses);
  assert.equal(workbench.chatStatus(),'jobs');
  assert.match((await status()).message,/keep working/);
  assert.equal((await post({session:'fixture'})).body.status,'queued');
  await workbench.send('fixture','Use the same interpreter and finish.');
  await wait(()=>runtime.state().requests.length===2);
  assert.ok(!(await received()).includes('/agent reload'));
  await rm(join(root,'held'));
  runtime.child.kill('SIGUSR1');
  await wait(()=>workbench.state().agentReload?.status==='applied');
  assert.equal((await received()).filter(line=>line==='/agent reload').length,1);
  assert.equal(workbench.chatStatus(),'done');
});

test('a duplicate POST returns applying without waiting for the native acknowledgement',async t=>{
  const {workbench,post,wait,received}=await fixture(t);
  const request={session:'fixture',manifest:'/fixture/slow.toml'};
  assert.equal((await post(request)).body.status,'queued');
  await wait(()=>workbench.state().agentReload?.status==='applying');
  assert.equal((await post(request)).body.status,'applying');
  workbench.runtime.child.kill('SIGUSR1');
  await wait(()=>workbench.state().agentReload?.status==='rejected');
  assert.equal((await received()).filter(line=>line.includes('/agent reload')).length,1);
});

test('a slow read-only command can queue reload and apply on input without requiring a model Turn',async t=>{
  const {workbench,post,wait,received}=await fixture(t),runtime=workbench.runtime;
  await runtime.send('/context');
  await wait(()=>runtime.state().messages.some(row=>row.text==='Context inspection started.'));
  assert.equal(runtime.lastTurn,null);
  assert.equal((await post({session:'fixture'})).body.status,'queued');
  runtime.child.kill('SIGUSR1');
  await wait(()=>workbench.state().agentReload?.status==='applied');
  assert.equal(runtime.state().requests.length,0);
  assert.deepEqual((await received()).filter(line=>line.startsWith('/agent reload')),['/agent reload']);
});

test('first reload registration does not wait for blocked doctor and application does not pass it',async t=>{
  const {workbench,post,wait,received,blockedDoctor}=await fixture(t),runtime=workbench.runtime;
  await workbench.send('fixture','Current model task.');
  await wait(()=>runtime.state().requests.length===1);
  const {saving,release}=await blockedDoctor();
  try {
    assert.equal((await post({session:'fixture'})).body.status,'queued');
    assert.equal((await post({session:'wrong'})).code,409);
    runtime.child.kill('SIGUSR1');
    await wait(()=>runtime.ready);
    assert.equal(workbench.state().agentReload.status,'queued');
    assert.equal((await received()).some(line=>line.startsWith('/agent reload')),false);
  } finally {release();await saving;}
  await wait(()=>workbench.state().agentReload?.status==='applied');
  assert.equal(runtime.state().requests.length,1);
});

test('a Session replacement already waiting behind doctor cancels reload before it acquires control',async t=>{
  const {workbench,post,wait,received,blockedDoctor}=await fixture(t),runtime=workbench.runtime;
  await runtime.send('busy');await wait(()=>runtime.state().requests.length===1);
  const {saving,release}=await blockedDoctor();
  let switching;
  try {
    assert.equal((await post({session:'fixture'})).body.status,'queued');
    switching=workbench.switch(null);
    runtime.child.kill('SIGUSR1');await wait(()=>runtime.ready);
  } finally {release();await saving;}
  await switching;
  await wait(()=>workbench.state().agentReload?.status==='cancelled');
  assert.equal((await received()).some(line=>line.startsWith('/agent reload')),false);
  await post({session:'fixture'});
  await wait(()=>workbench.state().agentReload?.status==='applied');
});

test('reload registered during a Turn precedes the next input already waiting behind doctor',async t=>{
  const {root,workbench,post,wait,received,blockedDoctor}=await fixture(t),runtime=workbench.runtime;
  await runtime.send('busy');await wait(()=>runtime.state().requests.length===1);
  await writeFile(join(root,'persona.md'),'updated before the next task');
  const {saving,release}=await blockedDoctor();
  let next;
  try {
    assert.equal((await post({session:'fixture'})).body.status,'queued');
    next=workbench.send('fixture','The next model task must use the new binding.');
    runtime.child.kill('SIGUSR1');await wait(()=>runtime.ready);
    assert.equal(workbench.state().agentReload.status,'queued');
    assert.equal(runtime.state().requests.length,1);
  } finally {release();await saving;}
  await next;
  await wait(()=>runtime.state().requests.length===2);
  const lines=await received();
  assert.ok(lines.indexOf('/agent reload')>lines.indexOf('busy'));
  assert.ok(lines.indexOf('/agent reload')<lines.indexOf('/paste'),'reload precedes the next ordinary input');
  assert.equal(lines.filter(line=>line==='/agent reload').length,1);
  assert.equal(await readFile(join(root,'applied'),'utf8'),'updated before the next task');
  assert.equal(workbench.state().agentReload.status,'applied');
  assert.equal(runtime.state().requests.length,2,'only the current and next tasks sampled');
  runtime.child.kill('SIGUSR1');await wait(()=>runtime.ready);
});

test('a queued task is not sent when its reload flush is rejected or cannot be confirmed',async t=>{
  for(const [name,status,reason] of [['reject','rejected',/was rejected:.*identity differs/],
    ['digest-mismatch','failed',/could not be confirmed:.*digest/]]) {
    const {root,workbench,post,wait,received,blockedDoctor}=await fixture(t),runtime=workbench.runtime;
    await runtime.send('busy');await wait(()=>runtime.state().requests.length===1);
    const {saving,release}=await blockedDoctor();
    let rejected;
    try {
      assert.equal((await post({session:'fixture',manifest:join(root,name+'.toml')})).body.status,'queued');
      rejected=assert.rejects(workbench.send('fixture','Do not send this queued task.'),error=>{
        assert.equal(error.statusCode,409);assert.match(error.message,reason);return true;
      });
      runtime.child.kill('SIGUSR1');await wait(()=>runtime.ready);
    } finally {release();await saving;}
    await rejected;
    assert.equal(workbench.state().agentReload.status,status);
    assert.equal(runtime.state().requests.length,1,'failed flush adds no task sample');
    assert.equal((await received()).some(line=>line.includes('Do not send this queued task.')),false);
    if(status==='failed') {
      await wait(()=>!runtime.active);
      await assert.rejects(workbench.send('fixture','Still disconnected.'),/not ready/);
      await workbench.switch('fixture'); // Explicitly reconnect this Session; never an automatic retry.
    } else assert.equal(runtime.agentId,'writer');
    await assert.rejects(workbench.send('fixture','A later task must remain blocked.'),error=>{
      assert.equal(error.statusCode,409);assert.match(error.message,reason);return true;
    });
    assert.equal(runtime.state().requests.length,1,'a later ordinary task cannot bypass the retained failed update');
    assert.equal((await received()).filter(line=>line.startsWith('/agent reload')).length,1,'failure does not retry reload');
    await writeFile(join(root,'fixed'),'corrected source');
    await post({session:'fixture',manifest:join(root,status==='failed'?'agent.toml':name+'.toml')});
    await wait(()=>workbench.state().agentReload?.status==='applied');
    await workbench.send('fixture','An explicit task after repair may continue.');
    await wait(()=>runtime.state().requests.length===2);
    assert.equal((await received()).filter(line=>line.startsWith('/agent reload')).length,2,'only the explicit repair reissues reload');
    runtime.child.kill('SIGUSR1');await wait(()=>runtime.ready);
  }
});

test('an asynchronous idle rejection remains visible and blocks later tasks until explicit repair and reload',async t=>{
  const {root,workbench,post,wait,received,base}=await fixture(t),runtime=workbench.runtime;
  await post({session:'fixture',manifest:join(root,'reject.toml')});
  await wait(()=>workbench.state().agentReload?.status==='rejected');
  for(const text of ['Do not continue with the retained binding.','The second attempt must also be unsent.'])
    await assert.rejects(workbench.send('fixture',text),/was rejected:.*identity differs/);
  assert.equal(runtime.state().requests.length,0);
  assert.equal((await received()).some(line=>line.includes('retained binding')||line.includes('second attempt')),false);
  const guide=await workbench.operatingGuide('fixture');
  const navigation=JSON.parse(guide.text.slice(guide.text.lastIndexOf('\n')+1));
  assert.equal(navigation.reload.status,'rejected');assert.match(navigation.reload.message,/identity differs/);
  assert.equal(runtime.agentId,'writer');
  assert.equal((await received()).filter(line=>line.startsWith('/agent reload')).length,1);
  await workbench.send('fixture','/resume');await wait(()=>runtime.ready);
  await writeFile(join(root,'fixed'),'corrected source');
  for(const text of ['/agent reload '+join(root,'reject.toml'),'/agent reload']) {
    const response=await fetch(base+'/api/message',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({session:'fixture',text})});
    assert.equal(response.status,200,await response.text());
    await wait(()=>workbench.state().agentReload?.status==='applied');
  }
  const next=await fetch(base+'/api/message',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({session:'fixture',text:'Continue after explicit repair.'})});
  assert.equal(next.status,200,await next.text());
  await wait(()=>runtime.state().requests.length===1);
  assert.equal((await received()).filter(line=>line.startsWith('/agent reload')).length,3);
  runtime.child.kill('SIGUSR1');await wait(()=>runtime.ready);
});

test('Mission raw reload and beforeInput retain their delivery ordering after an older failed update',async t=>{
  const {root,workbench,post,wait,received}=await fixture(t,'worker'),runtime=workbench.runtime;
  await post({session:'fixture',manifest:join(root,'reject.toml')});
  await wait(()=>workbench.state().agentReload?.status==='rejected');
  await writeFile(join(root,'fixed'),'corrected source');
  const command='/agent reload '+join(root,'reject.toml');let controls=0,tasks=0;
  await workbench.send('fixture',command,undefined,async()=>{
    assert.equal((await received()).filter(line=>line===command).length,1,'beforeInput runs before the explicit native repair write');controls++;
  });
  await wait(()=>runtime.ready);
  assert.equal(controls,1);assert.equal((await received()).filter(line=>line===command).length,2);
  assert.equal(workbench.state().agentReload.status,'rejected','raw Mission controls do not claim a tracked API acknowledgement');
  await workbench.send('fixture','Mission explicit task.',undefined,async()=>{
    assert.ok(!(await received()).some(line=>line.includes('Mission explicit task.')));tasks++;
  });
  await wait(()=>runtime.state().requests.length===1);assert.equal(tasks,1);
  runtime.child.kill('SIGUSR1');await wait(()=>runtime.ready);
});

test('HTTP multiline text is not reinterpreted as the reload control',async t=>{
  const {workbench,base,wait,received}=await fixture(t),runtime=workbench.runtime;
  const response=await fetch(base+'/api/message',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({session:'fixture',text:'/agent reload\n'})});
  assert.equal(response.status,200,await response.text());
  await wait(()=>runtime.state().requests.length===1);
  assert.equal(workbench.state().agentReload,null);
  assert.ok((await received()).includes('/paste'),'multiline input retains the native paste path');
  runtime.child.kill('SIGUSR1');await wait(()=>runtime.ready);
});

test('task input without a terminal Turn observation never applies a queued reload',async t=>{
  const {workbench,post,wait,received}=await fixture(t),runtime=workbench.runtime;
  await runtime.send('busy');await wait(()=>runtime.state().requests.length===1);
  await post({session:'fixture'});
  runtime.child.kill('SIGURG');
  await wait(()=>workbench.state().agentReload?.status==='cancelled');
  assert.equal((await received()).some(line=>line.startsWith('/agent reload')),false);
});

test('native reload confirmation must match the following binding digest and selected source',async t=>{
  for(const name of ['digest-mismatch','digest-missing','source-mismatch']) {
    const {root,workbench,post,wait}=await fixture(t);
    await post({session:'fixture',manifest:join(root,name+'.toml')});
    await wait(()=>workbench.state().agentReload?.status==='failed');
    assert.match(workbench.state().agentReload.message,/digest|source/);
    assert.equal(workbench.runtime.state().requests.length,0);
  }
});

test('explicit directory and symlink manifest paths use the native canonical source semantics',async t=>{
  const {root,workbench,post,wait}=await fixture(t);
  const link=join(root,'agent-link.toml');await symlink(join(root,'agent.toml'),link);
  for(const manifest of [root,link]) {
    assert.equal((await post({session:'fixture',manifest})).body.status,'queued');
    await wait(()=>workbench.state().agentReload?.status==='applied');
    assert.equal(workbench.runtime.agentSource.manifest_path,join(workbench.runtime.project,'agent.toml'));
  }
  assert.equal(workbench.runtime.state().requests.length,0);
});

test('idle native rejection retains the old binding and permits an explicit request after a source fix',async t=>{
  const {root,workbench,post,status,wait,received}=await fixture(t),runtime=workbench.runtime;
  const before=[runtime.agentId,runtime.agentSource,runtime.effectiveScope];
  const manifest=join(root,'reject.toml');
  assert.equal((await post({session:'fixture',manifest})).body.status,'queued');
  await wait(()=>workbench.state().agentReload?.status==='rejected');
  assert.deepEqual([runtime.agentId,runtime.agentSource,runtime.effectiveScope],before);
  assert.match((await status()).message,/identity differs/);
  assert.ok(runtime.state().messages.some(row=>row.text.includes('Agent reload rejected:')));
  assert.equal((await received()).filter(line=>line.includes('/agent reload')).length,1);
  await writeFile(join(root,'fixed'),'corrected source');
  assert.equal((await post({session:'fixture',manifest})).body.status,'queued');
  await wait(()=>workbench.state().agentReload?.status==='applied');
  assert.equal((await received()).filter(line=>line.includes('/agent reload')).length,2);
  assert.equal(runtime.state().requests.length,0);
});

for(const [name,signal] of [['cancellation','SIGINT'],['stop','SIGUSR2'],['native Session switch','SIGWINCH']]) {
  test('queued reload is cancelled after '+name,async t=>{
    const {workbench,post,status,wait,received}=await fixture(t),runtime=workbench.runtime;
    await runtime.send('busy');await wait(()=>runtime.state().requests.length===1);
    assert.equal((await post({session:'fixture'})).body.status,'queued');
    runtime.child.kill(signal);
    await wait(()=>workbench.state().agentReload?.status==='cancelled');
    assert.equal((await status()).status,'cancelled');
    assert.equal((await received()).filter(line=>line.startsWith('/agent reload')).length,0);
    if(signal!=='SIGWINCH') {
      await wait(()=>runtime.ready);
      await assert.rejects(workbench.send('fixture','A cancelled reload must remain visible.'),/reload was cancelled/);
      assert.equal((await post({session:'fixture'})).body.status,'cancelled','no automatic retry after recovery boundary');
      assert.equal((await received()).includes('/resume'),false);
    }
  });
}

test('disconnect and shutdown cancel pending reloads',async t=>{
  for(const close of [runtime=>runtime.close(),runtime=>{runtime.beginShutdown();return runtime.close();}]) {
    const {workbench,post,status,wait,received}=await fixture(t),runtime=workbench.runtime;
    await runtime.send('busy');await wait(()=>runtime.state().requests.length===1);
    await post({session:'fixture'});await close(runtime);
    assert.equal((await status()).status,'cancelled');
    assert.equal((await received()).filter(line=>line.startsWith('/agent reload')).length,0);
  }
});

test('unknown reload replies and a disconnect during application are failures, never applied',async t=>{
  for(const manifest of ['/fixture/unknown.toml','/fixture/disconnect.toml']) {
    const {workbench,post,wait,status}=await fixture(t);
    await post({session:'fixture',manifest});
    await wait(()=>workbench.state().agentReload?.status==='failed');
    assert.equal((await status()).status,'failed');
    assert.match((await status()).message,/confirm|display|status/);
  }
});

test('reload API rejects mismatched Sessions, command injection and extra commands',async t=>{
  const {post}=await fixture(t);
  assert.equal((await post({session:'other'})).code,409);
  for(const manifest of ['relative/agent.toml','/tmp/agent.toml\n/resume',' /tmp/agent.toml',null]) {
    assert.equal((await post({session:'fixture',manifest})).code,400);
  }
  assert.equal((await post({session:'fixture',text:'/resume'})).code,400);
});

const binary=process.env.ECHIDNA_BIN;
test('native Tool edits its persona and queues its own reload; next Turn uses the new binding without a reload model request',
  {skip:!binary&&'Set ECHIDNA_BIN for a real CLI with the local fixture Provider.',timeout:60000},async t=>{
    const wires=[];
    let command;
    const demo=await startDemo(binary,{events(wire,n){
      wires.push(wire);
      const events=demoEvents(wire,n),call=events.find(event=>event.item?.type==='function_call');
      if(call&&command) {
        Object.assign(call.item,{call_id:'fixture-self-reload',name:'run_command',arguments:JSON.stringify({argv:[process.execPath,'-e',command]})});
        command=null;
      }
      return events;
    }});
    const manifest=join(demo.root,'writer','agent.toml'),persona=join(demo.root,'writer','persona.md');
    await writeFile(manifest,(await readFile(manifest,'utf8')).replace('run_commands = "direct"','run_commands = "direct"\nrun_command = "direct"'));
    const archive=new Archive(join(demo.root,'view','display.sqlite')),notice=new EventEmitter();
    const workbench=new Workbench(binary,demo.project,demo.config,archive,true,()=>notice.emit('change'));
    const app=application(workbench),base=await app.listen({host:'127.0.0.1',port:0});
    t.after(async()=>{await app.close();await workbench.runtime.close();archive.close();await demo.close();});
    const wait=async predicate=>{const signal=AbortSignal.timeout(30000);while(!predicate())await once(notice,'change',{signal});};
    await workbench.switch(null);
    const session=workbench.runtime.session,marker='Use the verified orchid checklist for every summary.';
    command=`const fs=require('node:fs');fs.appendFileSync(${JSON.stringify(persona)},'\\n'+${JSON.stringify(marker)}+'\\n');fetch(${JSON.stringify(base+'/api/agent/reload')},{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({session:${JSON.stringify(session)}}),signal:AbortSignal.timeout(5000)}).then(async response=>{if(!response.ok)throw new Error(await response.text());console.log(await response.text());}).catch(error=>{console.error(error);process.exitCode=1;});`;
    await workbench.send(session,'Improve the summary method from the supported fixture observation.');
    await wait(()=>workbench.state().agentReload?.status==='applied');
    assert.equal(workbench.runtime.session,session);assert.equal(workbench.runtime.ready,true);
    const tool=workbench.state().messages.find(row=>row.role==='tool'&&row.call_id==='fixture-self-reload'&&row.stage==='recorded');
    assert.ok(tool);assert.equal(tool.state,'succeeded');assert.match(tool.text,/queued/);
    assert.equal(wires.length,3,'one selector and two Primary samples; reload sends no Provider request');
    assert.ok(wires.slice(0,3).every(wire=>!wire.instructions?.includes(marker)),'current Turn keeps the old immutable instructions');
    const before=wires.length;
    await workbench.send(session,'Summarize again with the updated method.');
    await wait(()=>workbench.runtime.ready);
    assert.ok(wires.slice(before).some(wire=>wire.tools?.length&&wire.instructions?.includes(marker)),'next Turn receives the native reloaded persona');
    assert.equal(workbench.runtime.session,session);
    await writeFile(manifest,(await readFile(manifest,'utf8')).replace('id = "field-notes-editor"','id = "incompatible-editor"'));
    const requests=wires.length;
    await workbench.agentReload(session);
    await wait(()=>workbench.state().agentReload?.status==='rejected');
    assert.equal(workbench.runtime.agentId,'field-notes-editor');
    assert.equal(workbench.runtime.session,session);
    assert.match(workbench.state().agentReload.message,/changes id/);
    assert.equal(wires.length,requests,'native rejection starts no model request');
    await writeFile(manifest,(await readFile(manifest,'utf8')).replace('id = "incompatible-editor"','id = "field-notes-editor"'));
    assert.equal((await workbench.agentReload(session)).status,'queued');
    await wait(()=>workbench.state().agentReload?.status==='applied');
    assert.equal(workbench.runtime.session,session);
    assert.equal(wires.length,requests,'explicit reload after repair needs no model Turn');
  });
