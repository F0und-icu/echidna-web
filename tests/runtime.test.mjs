import assert from 'node:assert/strict';
import {EventEmitter, once} from 'node:events';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import multipart from '@fastify/multipart';
import Fastify from 'fastify';
import {Archive} from '../dist/server/storage/archive.js';
import {Runtime} from '../dist/server/cli/runtime.js';
import {historyFromExport} from '../dist/server/cli/session-history.js';
import {uploadLimit,withImage} from '../dist/server/http/image-upload.js';

const config = 'active_agent_profile="one"\n[agent_profiles.one]\nprimary="p"\n[providers.p]\nmodel="fixture-model"\ncapability_mapping="fixture"\nchatgpt_subscription={}\n[capability_mappings.fixture]\nversion=1\ntext_input=true\n';
const preamble = [
  'const emit = (type, data) => console.log(JSON.stringify({v:1, type, ...data}));',
  'const read = require("node:readline").createInterface({input:process.stdin});',
  'emit("session", {session_id:"fixture", disposition:"started"});',
  'emit("input", {mode:"task"});',
].join('\n');

function fake(t, onLine, program, source=config) {
  const dir = mkdtempSync(join(tmpdir(), 'echidna-runtime-'));
  const binary = join(dir, 'fixture-cli'), file = join(dir, 'config.toml');
  const archive = new Archive(join(dir, 'view.sqlite'));
  const notice = new EventEmitter();
  const script = program ?? [preamble, 'read.on("line", line => {',
    'require("node:fs").appendFileSync("received", line + "\\n");',
    'if (line === "/agent") emit("message", {text:JSON.stringify({session_id:"fixture",agent_id:"writer",memory:"project",source:{kind:"builtin",template:"technical_writing"},research_enabled:false})});',
    'else {' + onLine + '}', 'emit("input", {mode:"task"});', '});'].join('\n');
  writeFileSync(binary, '#!' + process.execPath + '\n' + script, {mode:0o700});
  writeFileSync(file, source);
  const runtime = new Runtime(binary, dir, file, archive, () => notice.emit('change'));
  t.after(async () => {
    await runtime.close();
    archive.close();
    rmSync(dir, {recursive:true, force:true});
  });
  return {runtime, archive, directory:dir, received:() => readFileSync(join(dir, 'received'), 'utf8').trim().split('\n'),
    wait: async (predicate = () => runtime.ready) => {
      const signal = AbortSignal.timeout(10000);
      while (!predicate()) await once(notice, 'change', {signal});
    }};
}

const rejected={session_id:'fixture',phase:'stopped',report:{stage:'delivery',needed:786957,delivery:786957,
  budget:{context_window_tokens:1048576,reserved_output_tokens:131072,reserved_tool_loop_tokens:131072,pressure_bps:8000,target_bps:5000},
  components:{tool_schema_tokens:15371,instructions:2000,memory:21,summary:400,input:1200,history:756000,
    turn_updates:6000,project_facts:0,required_fragments:765621,images:2,opaque_items:1,secret:'must never cross into the view'}}};

test('capacity events stay local to the live Session, retain exact deficits and exclude unrecognized content',async t=>{
  const {runtime,wait}=fake(t,[
    'if(line==="reject")emit("context_capacity",'+JSON.stringify(rejected)+');',
    'else emit("context_capacity",{session_id:"fixture",phase:line,report:null});',
  ].join('\n'));
  await runtime.switch(null);
  assert.equal(runtime.state().autoCompact,true);
  assert.equal(runtime.state().capacity,undefined);
  await runtime.send('reject');
  await wait();
  const {capacity}=runtime.state();
  assert.equal(capacity.phase,'stopped');
  assert.equal(capacity.report.needed-capacity.report.limit,525);
  assert.equal(capacity.report.components.tools,15371);
  assert.ok(!JSON.stringify(capacity).includes('must never'));
  for(const phase of ['compacting','deferred']){
    await runtime.send(phase);
    await wait();
    assert.deepEqual(runtime.overview().capacity,{phase,report:capacity.report});
  }
  await runtime.close();
  assert.equal(runtime.state().capacity,undefined);
});

test('rejects malformed native capacity counts and observations for a different Session',async t=>{
  const {contextCapacity}=await import('../dist/server/cli/protocol.js');
  assert.throws(()=>contextCapacity({...rejected,report:{...rejected.report,needed:-1}}),/CLI count/);
  assert.throws(()=>contextCapacity({...rejected,report:{...rejected.report,needed:786432}}),/Context rejection/);
  const {runtime,wait}=fake(t,'emit("context_capacity",{session_id:"different",phase:"compacting"});');
  await runtime.switch(null);
  await runtime.send('inspect');
  await wait(()=>!runtime.active);
  assert.equal(runtime.state().capacity,undefined);
  assert.match(JSON.stringify(runtime.state().messages),/estimate belongs to another Session/);
});

test('paste refusal never submits its body, and unavailable capture records only sample metadata', async t => {
  const {runtime, archive, received, wait} = fake(t, [
    'if (line === "/paste") emit("message", {text:"Paste is unavailable during recovery."});',
    'if (line === "fixture") {',
    'emit("sample",{role:"primary",request_id:3,state:"started"});',
    'emit("assistant_delta",{text:"Before the tool"});',
    'emit("sample",{role:"primary",request_id:3,state:"completed"});',
    'emit("sample",{role:"primary",request_id:4,state:"started"});',
    'emit("assistant_delta",{text:"X".repeat(100000)});',
    'emit("sample",{role:"primary",request_id:4,state:"rejected"});',
    'emit("model_log",{text:"PRIVATE"});',
    'emit("sample",{role:"task selection",request_id:619,state:"started"});',
    'emit("turn",{state:"stopped"});', '}',
  ].join('\n'));
  await runtime.switch(null);
  await assert.rejects(runtime.send('first\n/exit'), /paste mode/);
  assert.deepEqual(received(), ['/agent', '/paste']);
  await runtime.send('fixture');
  await wait();
  const {messages, requests} = runtime.state();
  assert.equal(requests.length, 3);
  const row = archive.request('fixture', requests[1].id);
  assert.equal(row.state, 'rejected');
  assert.equal(row.body, null);
  const [previous, draft] = messages.filter(m => m.role === 'assistant');
  assert.equal(previous.state, 'sample completed');
  assert.deepEqual([draft.text.length, draft.state], [100000, 'rejected']);
  assert.ok(!JSON.stringify(messages).includes('PRIVATE'));
  const unknown = messages.find(m => m.request_id === 619);
  assert.equal(unknown.state, 'unknown');
  assert.equal(unknown.finished_at, undefined);
  assert.equal(archive.request('fixture',requests[2].id).state,'unknown');
});

test('a pipe burst preserves ordered fragments, interleaved requests and the valid prefix before malformed JSON',async t=>{
  const {runtime,archive,wait}=fake(t,[
    'const rows=[];const output=(type,data)=>rows.push(JSON.stringify({v:1,type,...data}));',
    'const a={role:"primary",request_id:1},b={role:"vision",request_id:2};',
    'for(const req of [a,b])output("sample",{...req,state:"started"});',
    'for(let i=0;i<80;i++){',
    'output("model_response",{...a,kind:"text_delta",text:"句"+i});',
    'output("assistant_delta",{text:"句"+i});',
    'if(i===11)output("model_response",{...b,kind:"text_delta",text:"Image"});',
    'output("model_log",{text:"log"});}',
    'process.stdout.write(rows.join("\\n")+"\\n{broken\\n");',
  ].join('\n'));
  const batches=[],save=archive.observeResponses.bind(archive);
  archive.observeResponses=(session,id,events)=>{batches.push(events.length);save(session,id,events);};
  await runtime.switch(null);await runtime.send('Read');
  await wait(()=>!runtime.active&&runtime.state().requests[0]?.state==='unknown');
  const state=runtime.state(),[primary,vision]=state.requests.map(row=>archive.request('fixture',row.id));
  const expected=Array.from({length:80},(_,i)=>'句'+i);
  assert.deepEqual(primary.responses.map(event=>event.text),expected);
  assert.equal(primary.detail_revision,80);
  assert.equal(state.messages.find(row=>row.role==='assistant').text,expected.join(''));
  assert.deepEqual(vision.responses,[{kind:'text_delta',text:'Image'}]);
  assert.ok(batches.some(count=>count>1));
  assert.ok(state.messages.some(row=>row.state==='error'&&row.text.includes('Cannot read Echidna display')));
});

test('timing follows the current input, retaining only the last occurrence of a repeated step',async t=>{
  const {runtime,wait}=fake(t,[
    'if(line==="First"){',
    'for(const [phase,stage_ms,turn_ms] of [["context_refresh",3,3],["primary_request_ready",20,23],["first_assistant_text",12,35],["primary_request_ready",19,54],["primary_turn_settled",10,64]])',
    'emit("timing",{phase,stage_ms,turn_ms});}',
    'emit("turn",{state:"completed"});',
  ].join('\n'));
  await runtime.switch(null);
  await runtime.record({v:1,type:'timing',phase:'resume_discovery',stage_ms:1,turn_ms:1},'fixture');
  assert.equal(runtime.state().timings,undefined);
  await runtime.send('First');await wait();
  assert.deepEqual(runtime.conversation(null).timings.map(t=>t.turn_ms),[3,35,54,64]);
  assert.deepEqual(runtime.state().timings,runtime.conversation(null).timings);
  await runtime.send('Second');await wait();
  assert.equal(runtime.state().timings,undefined);
});

test('child exit marks active request outcomes unknown while preserving observed response prefixes',async t=>{
  const {runtime,archive,wait}=fake(t,[
    'emit("sample",{role:"primary",request_id:12,state:"started"});',
    'emit("model_request",{role:"primary",request_id:12,phase:"prepared_for_send",model:"fixture-model",delivery:"full",truncated:false,omitted:[],content:{instructions:"Fixture",input:[],text:null,previous_response_id:null}});',
    'emit("model_response",{role:"primary",request_id:12,kind:"text_delta",text:"Observed prefix."});',
    'process.exitCode=7;read.close();process.stdin.destroy();return;',
  ].join('\n'));
  await runtime.switch(null);await runtime.send('fixture');
  await wait(()=>!runtime.active&&runtime.state().requests[0]?.state==='unknown');
  const state=runtime.state(),detail=archive.request('fixture',state.requests[0].id);
  assert.equal(detail.state,'unknown');assert.equal(detail.capture.request_id,12);
  assert.deepEqual(detail.responses,[{kind:'text_delta',text:'Observed prefix.'}]);assert.equal(detail.detail_revision,2);
  assert.ok(state.messages.some(row=>row.text==='Echidna exited with status 7.'));
  assert.equal(state.messages.find(row=>row.request_id===12).state,'unknown');
});

test('API and subscription observations retain native request identity, partial responses and public summary parts', async t => {
  for(const provider of ['chatgpt_subscription={}','api_key="fake-fixture-key"']){
    const observation={phase:'prepared_for_send',model:'fixture-model',delivery:'full',truncated:false,omitted:['tool_definitions'],
      content:{instructions:'Instructions and Core Memory.',input:[{role:'user',content:[{type:'input_text',text:'Actual encoded input.'}]}],text:null,previous_response_id:null}};
    const {runtime,archive,wait}=fake(t,[
      'for(const [role,id,state] of [["primary",1,"completed"],["vision",2,"rejected"],["compaction",3,"interrupted"],["task selection",4,"completed"]]){',
      'emit("sample",{role,request_id:id,state:"started"});',
      'emit("model_request",{role,request_id:id,...'+JSON.stringify(observation)+'});',
      'emit("model_response",{role,request_id:id,kind:"text_delta",text:"Partial "+role});',
      'if(role==="primary"){',
      'emit("model_response",{role,request_id:id,kind:"reasoning_delta",text:"Private reasoning"});',
      'emit("model_response",{role,request_id:id,kind:"reasoning_item",text:"Private reasoning",matches_deltas:true});',
      'emit("model_response",{role,request_id:id,kind:"reasoning_summary",text:"Public ",starts_part:true});',
      'emit("model_response",{role,request_id:id,kind:"reasoning_summary",text:"summary.",starts_part:false});',
      'emit("model_response",{role,request_id:id,kind:"reasoning_summary",text:"Second part.",starts_part:true});',
      'emit("model_response",{role,request_id:id,kind:"tool_call",call:{call_id:"call-1",name:"read_file",arguments:{path:"notes"}}});',
      'emit("assistant_delta",{text:"Visible answer."});}',
      'emit("sample",{role,request_id:id,state});}',
    ].join('\n'),undefined,config.replace('chatgpt_subscription={}',provider));
    await runtime.switch(null);await runtime.send('fixture');await wait();
    const first=runtime.state().requests.map(row=>archive.request('fixture',row.id));
    assert.deepEqual(first.map(row=>[row.role,row.state,row.capture.request_id]),
      [['primary','completed',1],['vision','rejected',2],['compaction','interrupted',3],['task selection','completed',4]]);
    assert.equal(new Set(first.map(row=>row.capture.run_id)).size,1);
    assert.ok(first.every(row=>row.body.includes('Actual encoded input.')&&row.method===null));
    assert.deepEqual(first[0].responses.map(event=>event.kind),['text_delta','reasoning_delta','reasoning_item','reasoning_summary','reasoning_summary','reasoning_summary','tool_call']);
    assert.equal(first[0].detail_revision,8);
    assert.deepEqual(runtime.state().messages.filter(row=>row.role==='summary').map(row=>row.text),['Public summary.','Second part.']);
    assert.deepEqual(runtime.state().messages.filter(row=>row.role==='assistant').map(row=>row.text),['Visible answer.']);
    assert.deepEqual(runtime.state().messages.filter(row=>row.role==='reasoning').map(row=>row.text),['Private reasoning']);
    await runtime.switch(null);await runtime.send('fixture');await wait();
    const later=runtime.state().requests.slice(4).map(row=>archive.request('fixture',row.id));
    assert.equal(later.length,4);assert.notEqual(later[0].capture.run_id,first[0].capture.run_id);
    assert.notEqual(later[0].id,first[0].id);assert.equal(later[0].capture.request_id,first[0].capture.request_id);
  }
});

test('unknown, cross-role and terminal native observations fail instead of attaching to another sample',async t=>{
  const {runtime,archive}=fake(t,'');await runtime.switch(null);
  const record=row=>runtime.record({v:1,...row},'fixture');
  await record({type:'sample',role:'primary',request_id:9,state:'started'});
  for(const [role,request_id] of [['vision',9],['primary',10]])await assert.rejects(record({type:'model_response',role,request_id,kind:'text_delta',text:'Wrong request.'}),/matching active sample/);
  await record({type:'sample',role:'primary',request_id:9,state:'completed'});
  await assert.rejects(record({type:'model_response',role:'primary',request_id:9,kind:'text_delta',text:'Too late.'}),/matching active sample/);
  const row=archive.request('fixture',runtime.state().requests[0].id);
  assert.deepEqual(row.responses,[]);assert.equal(row.detail_revision,0);
});

test('first observable output counts a tool separately from text and keeps a transport failure on the interrupted attempt',async t=>{
  const {runtime,archive}=fake(t,'');await runtime.switch(null);
  const record=row=>runtime.record({v:1,role:'primary',...row},'fixture');
  runtime.turnCost={requests:0,deltas:0,firstDeltaMs:0};
  for(const request_id of [1,2]){
    await record({type:'sample',request_id,state:'started'});
    await record({type:'model_request',request_id,phase:'prepared_for_send',model:'fixture-model',delivery:'full',truncated:false,
      omitted:[],content:{instructions:'Read once.',input:[],text:null,previous_response_id:null}});
    if(request_id===1){
      await record({type:'model_response',request_id,kind:'response_error',category:'transport_error',text:'phase=send_or_headers'});
      await record({type:'sample',request_id,state:'interrupted'});
    }else{
      await record({type:'model_response',request_id,kind:'response_status',status:200});
      assert.equal(runtime.turnCost.firstOutput,undefined);
      await record({type:'model_response',request_id,kind:'tool_call',call:{name:'read_file',call_id:'a',arguments:{}}});
      await record({type:'model_response',request_id,kind:'reasoning_summary',starts_part:true,text:'Progress'});
      await record({type:'sample',request_id,state:'completed'});
    }
  }
  const failed=runtime.state().requests.find(r=>r.state==='interrupted');
  assert.equal(archive.request('fixture',failed.id).responses[0].category,'transport_error');
  assert.equal(runtime.turnCost.firstOutput.count,1);
  assert.equal(runtime.turnCost.deltas,0);
  assert.equal(runtime.turnCost.requests,2);
});

test('hosted image observations survive rejected samples without creating Tool calls or durable media',async t=>{
  const {runtime,archive}=fake(t,'');await runtime.switch(null);
  const record=row=>runtime.record({v:1,...row},'fixture');
  await record({type:'sample',role:'primary',request_id:71,state:'started'});
  const hosted_image_tool={type:'image_generation',model:'actual-image-model',quality:'low'};
  await record({type:'model_request',role:'primary',request_id:71,phase:'prepared_for_send',model:'fixture-model',delivery:'full',truncated:false,
    omitted:['image_payload'],content:{instructions:'Draw once.',input:[{type:'image_generation_call',id:'prior-image',status:'completed',omitted:'image_payload'}],
      text:null,previous_response_id:null,hosted_image_tool}});
  const observation={kind:'hosted_image',item_id:'actual-image',media_type:'image/png',size_bytes:817,state:'observed'};
  await record({type:'model_response',role:'primary',request_id:71,...observation});
  await record({type:'sample',role:'primary',request_id:71,state:'rejected'});
  const state=runtime.state(),detail=archive.request('fixture',state.requests[0].id);
  assert.deepEqual(JSON.parse(detail.body).hosted_image_tool,hosted_image_tool);assert.deepEqual(detail.responses,[observation]);
  assert.equal(detail.state,'rejected');assert.ok(state.messages.every(row=>row.role!=='tool'&&!row.media?.length));
  assert.deepEqual(archive.mediaUsage('fixture'),[],'hosted observations are not dedicated media operations');
});

test('provider plaintext reasoning streams without duplicating completed items or crossing samples',async t=>{
  const {runtime,archive}=fake(t,'');await runtime.switch(null);
  const record=row=>runtime.record({v:1,...row},'fixture');
  const response=(request_id,event)=>record({type:'model_response',role:'primary',request_id,...event});
  await record({type:'sample',role:'primary',request_id:1,state:'started'});
  await response(1,{kind:'reasoning_delta',text:'**First'});
  await response(1,{kind:'reasoning_delta',text:' item**'});
  assert.deepEqual(runtime.state().messages.filter(row=>row.role==='reasoning').map(row=>row.text),['**First item**']);
  await response(1,{kind:'reasoning_item',text:'**First item**',matches_deltas:true});
  await response(1,{kind:'reasoning_delta',text:'Second item'});
  await response(1,{kind:'reasoning_item',text:'Second item',matches_deltas:true});
  await response(1,{kind:'reasoning_item',text:'Complete-only item',matches_deltas:false});
  await record({type:'sample',role:'primary',request_id:1,state:'completed'});
  await record({type:'sample',role:'primary',request_id:2,state:'started'});
  await response(2,{kind:'reasoning_delta',text:'Partial next sample'});
  await response(2,{kind:'reasoning_summary',text:'Public interlude',starts_part:true});
  await response(2,{kind:'reasoning_delta',text:'Reasoning after summary'});
  await record({type:'assistant_delta',text:'Visible interlude'});
  await response(2,{kind:'reasoning_summary',text:'Summary after answer',starts_part:false});
  await response(2,{kind:'reasoning_delta',text:'Reasoning after answer'});
  await record({type:'assistant_delta',text:'Answer after reasoning'});
  await record({type:'sample',role:'primary',request_id:2,state:'interrupted'});
  assert.deepEqual(runtime.state().messages.filter(row=>row.role==='reasoning').map(row=>row.text),
    ['**First item**','Second item','Complete-only item','Partial next sample','Reasoning after summary','Reasoning after answer']);
  assert.deepEqual(runtime.state().messages.filter(row=>['reasoning','summary','assistant'].includes(row.role)).slice(-7).map(row=>row.text),
    ['Partial next sample','Public interlude','Reasoning after summary','Visible interlude','Summary after answer','Reasoning after answer','Answer after reasoning']);
  assert.deepEqual(runtime.state().messages.filter(row=>row.role==='assistant').map(row=>row.state),['interrupted','interrupted']);
  const rows=runtime.state().requests.map(row=>archive.request('fixture',row.id));
  assert.equal(rows[0].responses.length,6);assert.equal(rows[1].responses.length,5);
  await runtime.switch(null);
  assert.deepEqual(runtime.state().messages.filter(row=>row.role==='reasoning'),[],'reasoning is display-only, not native History');
});

test('HTTP 401 and partial rejected samples retain typed status, error bodies and original outcomes',async t=>{
  const body='{"error":{"message":"Unauthorized","code":"token_expired"}}';
  const cases=[{id:1,status:401,state:'interrupted',category:'http_error',text:body},
    {id:2,status:200,state:'rejected',category:'protocol_rejected',text:'Conflicting completed item'}];
  const {runtime,archive,wait}=fake(t,[
    'for(const item of '+JSON.stringify(cases)+'){',
    'const role="primary",request_id=item.id;',
    'emit("sample",{role,request_id,state:"started"});',
    'emit("model_request",{role,request_id,phase:"prepared_for_send",model:"fixture-model",delivery:"full",truncated:false,omitted:[],content:{instructions:"Fixture",input:[],text:null,previous_response_id:null}});',
    'emit("model_response",{role,request_id,kind:"response_status",status:item.status});',
    'if(item.id===2)emit("model_response",{role,request_id,kind:"text_delta",text:"Observed prefix."});',
    'emit("model_response",{role,request_id,kind:"response_error",category:item.category,text:item.text});',
    'emit("sample",{role,request_id,state:item.state});}',
  ].join('\n'));
  await runtime.switch(null);await runtime.send('fixture');await wait();
  const details=runtime.state().requests.map(row=>archive.request('fixture',row.id));
  assert.deepEqual(details.map(row=>row.state),['interrupted','rejected']);
  assert.deepEqual(details[0].responses,[{kind:'response_status',status:401},{kind:'response_error',category:'http_error',text:body}]);
  assert.deepEqual(details[1].responses,[{kind:'response_status',status:200},{kind:'text_delta',text:'Observed prefix.'},
    {kind:'response_error',category:'protocol_rejected',text:'Conflicting completed item'}]);
  assert.deepEqual(details.map(row=>row.detail_revision),[3,4]);
});

test('uncertain image acknowledgement and refused image paste discard the pending image before another turn', async t => {
  for (const [reply, prompt, failure] of [
    ['Unknown image status.', 'Do not send this.', /did not confirm/],
    ['Queued image ' + String.fromCharCode(96) + 'fixture for the session and the next Turn.', 'Do not send\nthis either.', /did not accept paste/],
  ]) {
    const {runtime, received} = fake(t, 'if (line.startsWith("/image ")) emit("message", {text:' + JSON.stringify(reply) +
      '}); if (line === "/paste") emit("message", {text:"Paste was rejected."});');
    await runtime.switch(null);
    await assert.rejects(runtime.send(prompt, {path:'/tmp/upload', name:'file.png'}), failure);
    assert.equal(runtime.active, false);
    await assert.rejects(runtime.send('Another turn'), /not ready/);
    assert.ok(!received().join().includes('Do not send'));
  }
});

test('rejected image keeps the session available without recording a message', async t => {
  const {runtime, received} = fake(t, 'emit("message",{text:"Image rejected: unsupported format"});');
  await runtime.switch(null);
  await assert.rejects(runtime.send('View this.', {path:'/tmp/upload', name:'file.gif'}), /Image rejected/);
  assert.ok(runtime.ready);
  assert.deepEqual(received(), ['/agent', '/image /tmp/upload']);
  assert.equal(runtime.state().messages.filter(m => m.role === 'user').length, 0);
});

test('multipart audio reaches the native command with its filename extension and original bytes',async t=>{
  const bytes=Buffer.from('RIFF\0\0\0\0WAVEfmt synthetic offline audio');
  const {runtime,directory,received,wait}=fake(t,[
    'if(line.startsWith("/audio ")){',
    'const path=line.slice(7),bytes=require("node:fs").readFileSync(path);',
    'require("node:fs").writeFileSync("audio-observation",JSON.stringify({path,bytes:bytes.toString("base64")}));',
    'emit("message",{text:"Queued audio `fixture-audio` for Session `fixture` and the next Turn."});}',
  ].join('\n'));
  await runtime.switch(null);
  const app=Fastify();t.after(()=>app.close());
  app.register(multipart,{throwFileSizeLimit:false,limits:{fileSize:uploadLimit,fieldSize:uploadLimit}});
  app.post('/api/message',async request=>{await withImage(request,data=>runtime.send(data.text,data.image));return {ok:true};});
  for(const name of ['录音.WAV','recording']){
    const form=new FormData();form.append('session','fixture');form.append('text','Transcribe this fixture.');
    form.append('audio',new Blob([bytes],{type:'audio/mpeg'}),name);
    const request=new Request('http://localhost/api/message',{method:'POST',body:form});
    const response=await app.inject({method:'POST',url:'/api/message',headers:Object.fromEntries(request.headers),payload:Buffer.from(await request.arrayBuffer())});
    assert.equal(response.statusCode,200,response.body);await wait();
    const observed=JSON.parse(readFileSync(join(directory,'audio-observation'),'utf8'));
    assert.equal(observed.path.split('/').at(-1),name==='recording'?'attachment':'attachment.WAV','MIME never invents or replaces the supplied extension');
    assert.equal(observed.bytes,bytes.toString('base64'));
    assert.ok(received().includes('/audio '+observed.path));
    assert.throws(()=>readFileSync(observed.path),{code:'ENOENT'},'temporary source is removed after the native acknowledgement');
  }
});

test('startup errors retain unterminated stderr and the CLI exit status', async t => {
  const {runtime} = fake(t, '', 'process.stderr.write("Incompatible CLI format"); process.exitCode = 7;');
  await assert.rejects(runtime.switch(null), /Incompatible CLI format/);
  assert.equal(runtime.ready, false);
  assert.equal(runtime.active, false);
  assert.ok(runtime.state().messages.some(m => m.text.includes('status 7')));
});

test('a queued session switch cannot start a new CLI after shutdown begins', async t => {
  const {runtime, wait, received} = fake(t, '', [
    'const fs = require("node:fs");',
    'if (fs.existsSync("received")) process.exit(8);',
    'fs.writeFileSync("received", "spawned\\n");',
    'console.log(JSON.stringify({v:1,type:"session",session_id:"fixture"}));',
    'process.stdin.resume();',
  ].join('\n'));
  const switching = runtime.switch(null);
  await wait(() => runtime.session === 'fixture');
  const queued = runtime.switch(null);
  const settled = Promise.allSettled([switching, queued]);
  runtime.beginShutdown();
  const results = await settled;
  assert.ok(results.every(r => r.status === 'rejected' && r.reason.message === 'The workspace is closing.'));
  assert.deepEqual(received(), ['spawned']);
  assert.equal(runtime.active, false);
});

test('unrecognized binding and truncated display are visible protocol failures', async t => {
  for (const record of [
    'emit("message", {text:"unexpected binding output"});',
    'process.stdout.write("{");',
  ]) {
    const {runtime} = fake(t, '', preamble + '\nread.once("line", () => {' + record + 'read.close();process.stdin.destroy();});');
    await assert.rejects(runtime.switch(null), /Cannot read Echidna display/);
    assert.equal(runtime.effectiveScope, null);
    assert.equal(runtime.ready, false);
  }
});

test('recovered transcript preserves image references and tool errors while excluding private continuation', () => {
  const messages = historyFromExport({transcript:[
    {kind:'text', role:'user', text:'Inspect this picture.'}, {kind:'image_artifact', role:'user', artifact_id:'image-1'},
    {kind:'tool_call', call:{call_id:'invalid-1', name:'run_commands', arguments:'invalid'}},
    {kind:'tool_result', result:{call_id:'invalid-1', tool_name:'run_commands', status:'failed', output:{error:'Expected an object'}}},
    {kind:'reasoning', text:'PRIVATE'}, {kind:'opaque_continuation', data:'PRIVATE'}, {kind:'unsupported', content_kind:'audio'},
  ]});
  assert.equal(messages.filter(m => m.role === 'user').length, 1);
  assert.deepEqual([messages[0].text, messages[0].image_artifact], ['Inspect this picture.', 'image-1']);
  assert.deepEqual(messages.slice(1,3).map(m => m.state), ['requested','failed']);
  assert.match(messages[2].text, /Expected an object/);
  assert.match(messages[3].text, /audio/);
  assert.ok(!JSON.stringify(messages).includes('PRIVATE'));
});
