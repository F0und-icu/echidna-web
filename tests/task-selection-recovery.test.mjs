import assert from 'node:assert/strict';
import {EventEmitter,once} from 'node:events';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import test from 'node:test';
import {parse,stringify} from 'smol-toml';
import {Archive} from '../dist/server/storage/archive.js';
import {startDemo,demoEvents} from '../dist/server/demo/project.js';
import {jsonCommand} from '../dist/server/cli/process.js';
import {Runtime} from '../dist/server/cli/runtime.js';

const binary=process.env.ECHIDNA_BIN;

for(const incremental of [false,true])test(`native selector recovery preserves the conversation without replay (incremental capability ${incremental})`,{
  skip:!binary&&'Set ECHIDNA_BIN for native task-selection recovery',timeout:60000,
},async t=>{
  const previous='Record the original fixture observation.',current='Continue from the original fixture observation.';
  const answer='Original observation recorded.',continued='Continued with the original observation.';
  const toolId='selection-recovery-observation',wires=[],responses=[];
  let recovering=false,rejected=0,marker;
  const demo=await startDemo(binary,{events:(wire,n)=>{
    wires.push(wire);
    const events=[];
    if(!wire.tools?.length) {
      const valid=demoEvents(wire,n).find(event=>event.type==='response.output_text.delta').delta;
      let delta=valid;
      if(recovering) {
        assert.ok(rejected<3,'the selector must not exceed the initial sample plus two corrections');
        const invalid={...JSON.parse(valid),required_context_refs:['fixture-missing-candidate']};
        delta=rejected++===0?'{bad':JSON.stringify(invalid);
      }
      events.push({type:'response.output_text.delta',delta});
    } else if(!recovering&&!wire.input.some(item=>item.type==='function_call_output'&&item.call_id===toolId)) {
      const script=`require('node:fs').appendFileSync(${JSON.stringify(marker)},${JSON.stringify('executed\n')});process.stdout.write('original-tool-observation');`;
      events.push({type:'response.output_item.done',item:{type:'function_call',call_id:toolId,name:'run_commands',
        arguments:JSON.stringify({mode:'serial',commands:[{argv:[process.execPath,'-e',script]}]})}});
    } else events.push({type:'response.output_text.delta',delta:recovering?continued:answer});
    events.push({type:'response.completed',response:{id:'selection-recovery-'+n,
      usage:{input_tokens:100+n,output_tokens:20+n,input_tokens_details:{cached_tokens:7}}}});
    responses.push(events);
    return events;
  }});
  const config=parse(await readFile(demo.config,'utf8'));
  config.capability_mappings.fixture.incremental_input=incremental;
  await writeFile(demo.config,stringify(config));
  marker=join(demo.project,'execution-count.txt');
  const archive=new Archive(join(demo.root,'recovery-display','display.sqlite3')),changed=new EventEmitter();
  const runtime=new Runtime(binary,demo.project,demo.config,archive,()=>changed.emit('change'));
  t.after(async()=>{try{await runtime.close();}finally{archive.close();await demo.close();}});
  async function ready(){
    const signal=AbortSignal.timeout(30000);
    while(runtime.active&&!runtime.ready)await once(changed,'change',{signal});
    assert.ok(runtime.state().connected,'selector failure must not disconnect the CLI');
    assert.equal(runtime.ready,true);assert.equal(runtime.lastTurn,'completed');
  }
  await runtime.switch(null);
  const session=runtime.session,pid=runtime.child.pid;
  await runtime.send(previous);await ready();
  assert.equal(wires.length,3,'seed turn has one selector, one tool call and one answer');
  assert.equal(await readFile(marker,'utf8'),'executed\n');
  const baseline=structuredClone(runtime.state().messages);

  recovering=true;
  await runtime.send(current);await ready();
  const state=runtime.state();
  assert.equal(rejected,3);assert.equal(wires.length,7);
  assert.equal(runtime.session,session);assert.equal(runtime.child.pid,pid);
  assert.deepEqual(state.messages.slice(0,baseline.length),baseline,'recovery retains the original visible conversation');
  assert.deepEqual(state.messages.filter(row=>row.role==='user').map(row=>row.text),[previous,current]);
  assert.deepEqual(state.messages.filter(row=>row.role==='assistant').map(row=>row.text),[answer,continued]);
  assert.equal(await readFile(marker,'utf8'),'executed\n','the completed tool must not execute again');
  assert.equal(state.messages.filter(row=>row.role==='tool'&&row.stage==='started').length,1);
  assert.equal(state.messages.filter(row=>row.state==='error'||row.state==='stopped'||row.state==='cancelled').length,0);
  const notices=state.messages.filter(row=>row.role==='system'&&row.text.startsWith('[task selection] '));
  assert.equal(notices.length,3);
  assert.ok(notices.every(row=>row.state===null||row.state==='diagnostic'),'existing message/diagnostic events carry the visible notices');
  assert.ok(notices.slice(0,2).every(row=>row.text.includes('retrying')));
  assert.match(notices[2].text,/continuing with previous conversation/);

  const main=wires.at(-1),input=JSON.stringify(main.input);
  assert.ok(main.tools.length>0,'after bounded corrections the main task executes');
  assert.equal(input.split(current).length-1,1,'the main request contains the current input exactly once');

  const roles=['task selection','primary','primary','task selection','task selection','task selection','primary'];
  assert.deepEqual(state.requests.map(row=>row.role),roles);
  assert.ok(state.requests.every(row=>row.state==='completed'),'completed streams remain distinct from rejected selector decisions');
  const details=state.requests.map(row=>archive.request(session,row.id));
  assert.equal(new Set(details.map(row=>row.capture.run_id)).size,1);
  assert.equal(new Set(details.map(row=>row.capture.request_id)).size,7);
  details.forEach((detail,index)=>{
    assert.deepEqual(JSON.parse(detail.body).input,wires[index].input);
    assert.equal(detail.responses.filter(event=>event.kind==='text_delta').map(event=>event.text).join(''),
      responses[index].filter(event=>event.type==='response.output_text.delta').map(event=>event.delta).join(''));
  });
  // Usage identifies the configured model role; sample presentation identifies task selection.
  assert.deepEqual(state.usage.map(row=>[row.role,row.input_tokens,row.output_tokens,row.cached_input_tokens]),
    roles.map((_,index)=>['primary',101+index,21+index,7]));
  assert.equal(new Set(state.usage.map(row=>row.audit_id)).size,7,'each completed physical sample is billed once');

  const events=(await readFile(join(demo.project,'.echidna','sessions',session,'events.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
  const audit=events.find(event=>event.event_type==='session.request_audit_recorded'&&event.event_id===state.usage.at(-1).audit_id);
  assert.ok(audit,'the final primary usage identifies its durable request audit');
  const components=audit.payload.full_logical_components.filter(component=>component.identity.kind==='content_item')
    .sort((a,b)=>a.identity.index-b.identity.index);
  const logical=await Promise.all(components.map(async component=>JSON.parse(await readFile(
    join(demo.project,'.echidna','artifacts','blobs','sha256',component.blob_id),'utf8'))));
  const complete=JSON.stringify(logical);
  for(const text of [previous,answer,'original-tool-observation'])assert.ok(complete.includes(text),text);
  assert.equal(complete.split(current).length-1,1,'the full logical input retains the current input exactly once');
  assert.equal(logical.filter(item=>item.kind==='tool_call'&&item.call.call_id===toolId).length,1);
  assert.equal(logical.filter(item=>item.kind==='tool_result'&&item.result.call_id===toolId).length,1);
  assert.ok(!complete.includes('fixture-missing-candidate'),'rejected selector proposals never become main context');
  assert.equal(audit.payload.delivery.mode,details.at(-1).capture.delivery);
  assert.equal(audit.payload.delivery.mode,incremental?'incremental':'full','this fixed same-workset fixture exercises both delivery modes');
  if(audit.payload.delivery.mode==='incremental') {
    assert.equal(main.previous_response_id,responses[2].at(-1).response.id,'continuation points to the completed seed primary answer');
    assert.ok(!responses.slice(3,6).some(rows=>rows.at(-1).response.id===main.previous_response_id));
  } else {
    assert.equal(audit.payload.delivery.mode,'full');
    assert.ok(!main.previous_response_id);
    for(const text of [previous,answer,'original-tool-observation'])assert.ok(input.includes(text),text);
    assert.equal(main.input.filter(item=>item.type==='function_call'&&item.call_id===toolId).length,1);
    assert.equal(main.input.filter(item=>item.type==='function_call_output'&&item.call_id===toolId).length,1);
  }
  const verified=await jsonCommand(binary,demo.project,runtime.configuration.info().path,['session','show',session]);
  assert.equal(verified.status,'ok');assert.equal(verified.requests,7);

  const exported=await jsonCommand(binary,demo.project,runtime.configuration.info().path,['session','export','--format','json',session]);
  assert.deepEqual(exported.transcript.filter(row=>row.kind==='text'&&row.role==='user').map(row=>row.text),[previous,current]);
  assert.deepEqual(exported.transcript.filter(row=>row.kind==='text'&&row.role==='assistant').map(row=>row.text),[answer,continued]);
  assert.equal(exported.transcript.filter(row=>row.kind==='tool_call').length,1);
  assert.equal(exported.transcript.filter(row=>row.kind==='tool_result').length,1);
  assert.equal(wires.length,7,'read-only verification never samples or retries work');
  t.diagnostic(JSON.stringify({incremental_capability:incremental,delivery:audit.payload.delivery.mode,
    previous_response_id:main.previous_response_id??null,requests:wires.length,notices:notices.map(row=>row.text)}));
});
