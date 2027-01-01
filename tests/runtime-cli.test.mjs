import assert from 'node:assert/strict';
import {EventEmitter, once} from 'node:events';
import {appendFileSync, cpSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {parse} from 'smol-toml';
import {Archive} from '../dist/server/storage/archive.js';
import {jsonCommand} from '../dist/server/cli/process.js';
import {demoEvents, NOTES, startDemo} from '../dist/server/demo/project.js';
import {Memory} from '../dist/server/storage/memory.js';
import {Runtime} from '../dist/server/cli/runtime.js';
import {Workbench} from '../dist/server/workbench.js';

const binary = process.env.ECHIDNA_BIN;
const options = {skip:binary ? false : 'Set ECHIDNA_BIN to a JSONL-capable Echidna executable.'};

async function fixture(t, events) {
  const demo = await startDemo(binary, {events});
  const root = mkdtempSync(join(tmpdir(), 'echidna-cli-'));
  const archive = new Archive(join(root, 'view.sqlite'));
  const notice = new EventEmitter();
  const runtime = new Runtime(binary, demo.project, demo.config, archive, () => notice.emit('change'));
  t.after(async () => {
    await runtime.close();
    archive.close();
    await demo.close();
    rmSync(root, {recursive:true, force:true});
  });
  return {demo, runtime, archive, wait: async (predicate = () => runtime.ready) => {
    const signal = AbortSignal.timeout(30000);
    while (!predicate()) await once(notice, 'change', {signal});
  }};
}

test('native capacity follows accepted inputs, compaction and driver changes without replay',options,async t=>{
  let main=0,handoffs=0;
  const {runtime,wait}=await fixture(t,(wire,n)=>{
    if(wire.instructions?.includes('continuation handoff'))handoffs++;
    if(!wire.tools?.length)return demoEvents(wire,n);
    main++;
    return [{type:'response.output_text.delta',delta:'A verified observation from the offline fixture. '.repeat(800)},
      {type:'response.completed',response:{id:'fixture-'+n,usage:{input_tokens:50,output_tokens:20}}}];
  });
  await runtime.switch(null);
  assert.equal(runtime.state().autoCompact,true);
  await runtime.send('Summarize these observations.');
  await wait();
  const before=runtime.state().capacity;
  const timings=runtime.state().timings;
  assert.ok(timings?.length);
  assert.equal(before.phase,'settled');
  assert.ok(before.report.needed>8000);
  await runtime.send('/compact');
  await wait();
  const after=runtime.state().capacity;
  assert.equal(after.phase,'compacted');
  assert.ok(after.report.needed<before.report.needed);
  assert.equal(handoffs,1);
  assert.equal(main,1);
  await runtime.send('/context');
  await wait();
  assert.equal(runtime.state().capacity.phase,'refreshed');
  assert.deepEqual(runtime.state().timings,timings);
  const {path,text}=runtime.configuration.read();
  writeFileSync(path,text+'\n[runtime]\nauto_compact = false\n');
  await runtime.reloadModels(runtime.session,runtime.configuration.read().revision);
  assert.equal(runtime.state().capacity,undefined);
  assert.equal(runtime.state().autoCompact,false);
  await runtime.send('/context');
  await wait();
  assert.equal(runtime.state().capacity.report.window,272000);
  // The configured window can change without changing the model name.
  writeFileSync(path,text.replace('context_window = 272000','context_window = 1048576'));
  await runtime.reloadModels(runtime.session,runtime.configuration.read().revision);
  assert.equal(runtime.state().capacity,undefined);
  await runtime.send('/context');
  await wait();
  assert.equal(runtime.state().capacity.report.window,1048576);
  await runtime.switch(null);
  assert.equal(runtime.state().capacity,undefined);
  assert.equal(main,1);
});

test('a stopped Chat can inspect, resume, compact and use the summary in its next task',options,async t=>{
  let requests=0,main=0,handoffs=0;
  const {runtime,wait,demo}=await fixture(t,(wire,n)=>{
    requests++;
    if(wire.instructions?.includes('continuation handoff'))handoffs++;
    if(!wire.tools?.length)return demoEvents(wire,n);
    const delta=++main===1?'Checked prior findings. '.repeat(36000):'Continued from the handoff.';
    return [{type:'response.output_text.delta',delta},
      {type:'response.completed',response:{id:'handoff-'+n,usage:{input_tokens:8,output_tokens:2}}}];
  });
  appendFileSync(demo.config,'\n[runtime]\nauto_compact = false\n');
  await runtime.switch(null);
  async function send(text){
    await runtime.send(text);
    await wait();
    return runtime.state();
  }
  await send('Examine the offline fixture.');
  const stop=await send('Finish this inspection.');
  assert.equal(stop.recovery,'resume');
  assert.equal(stop.capacity.phase,'stopped');
  assert.equal(stop.capacity.report.stage,'required');
  assert.ok(stop.capacity.report.needed>stop.capacity.report.limit);
  const before=requests;
  assert.deepEqual((await send('/context')).capacity,stop.capacity);
  assert.equal((await send('/resume')).recovery,'context');
  assert.equal((await send('/context')).capacity.phase,'refreshed');
  assert.equal(requests,before);
  const compacted=await send('/compact');
  assert.equal(compacted.capacity.phase,'compacted');
  assert.equal(compacted.recovery,undefined);
  const next=await send('Verify the handoff.');
  assert.equal(next.recovery,undefined);
  assert.ok(next.messages.some(m=>m.role==='assistant'&&m.text.includes('Continued from the handoff.')));
  assert.equal(main,2);
  assert.equal(handoffs,1);
});

test('real CLI handles multiline input, correlated usage, independent sessions and durable resume', options, async t => {
  const {runtime, archive, wait} = await fixture(t);
  await runtime.discover();
  assert.equal(runtime.state().connected, false);
  await runtime.switch(null);
  const id = runtime.session;
  assert.deepEqual([runtime.agentId, runtime.effectiveScope], ['field-notes-editor', 'project']);
  assert.equal(runtime.agentSource.kind,'local');
  assert.ok(runtime.agentSource.manifest_path.endsWith('/agent.toml'));
  assert.equal(runtime.researchEnabled,false);
  await assert.rejects(runtime.send('Notes\n/end\n/exit'), /framed/);
  const text = 'Please summarize.\r\nUse the field notes.\n/exit';
  await runtime.send(text);
  await assert.rejects(runtime.switch(null), /processing/);
  await wait();
  const {messages, requests, usage} = runtime.state();
  assert.deepEqual(messages.filter(m => m.role === 'assistant').map(m => m.text), [NOTES]);
  assert.deepEqual(messages.filter(m => m.role === 'tool').map(m => [m.name, m.stage, m.state]),
    [['read_file', 'started', 'started'], ['read_file', 'recorded', 'succeeded']]);
  assert.equal(requests.length, 3);
  for (const req of requests) {
    const detail = archive.request(id, req.id);
    assert.equal(detail.method,null);
    assert.equal(detail.capture.phase,'prepared_for_send');
    assert.equal(JSON.parse(detail.body).model, 'fixture-text');
    assert.equal('authorization' in detail.headers, false);
  }
  const responses=requests.flatMap(row=>archive.request(id,row.id).responses);
  assert.ok(responses.some(event=>event.kind==='tool_call'&&event.call.name==='read_file'));
  assert.ok(responses.some(event=>event.kind==='text_delta'&&event.text===NOTES));
  assert.deepEqual(usage.map(u=>u.cached_input_tokens),[320,820,1110]);
  assert.deepEqual(usage.map(u=>u.request_id),requests.map(r=>r.id));
  assert.equal(requests[0].role,'task selection');
  assert.equal(usage[0].role,'primary');
  const models = archive.dailyUsage(2, 'UTC').models;
  assert.deepEqual(models.map(row => [row.model, row.days.reduce((n,d) => n + d.requests,0),
    row.days.reduce((n,d) => n + d.reports,0)]), [['fixture-text',3,3]]);
  await assert.rejects(runtime.switch('unknown-session-id'), /Unknown session/);
  assert.equal(runtime.ready, true);
  await runtime.switch(null);
  assert.notEqual(runtime.session, id);
  assert.deepEqual(runtime.state().requests, []);
  await runtime.switch(id);
  await runtime.discover();
  assert.equal(runtime.state().sessions.length, 2);
  const user = runtime.state().messages.find(m => m.role === 'user');
  assert.equal(user.text, text.replace('\r\n','\n'));
  assert.equal(user.time, null);
  assert.equal(user.restored,true);
  assert.equal(messages.find(m=>m.role==='user').restored,undefined);
  assert.deepEqual(runtime.state().requests, requests);
  await runtime.send('/exit');
  await wait(() => !runtime.active);
  assert.equal(runtime.state().connected, false);
});

test('CLI-created and pre-Web sessions retain the native definition and receive their own settings', options, async t => {
  const {demo,runtime,wait} = await fixture(t);
  const other = join(demo.project,'other');
  cpSync(join(demo.root,'writer'),other,{recursive:true});
  await runtime.switch(null);
  const first = runtime.session, firstDoc = runtime.configuration.read();
  await runtime.send('/agent use ./other');
  await wait();
  const second = runtime.session, secondDoc = runtime.configuration.read();
  assert.notEqual(second,first);
  assert.notEqual(secondDoc.path,firstDoc.path);
  assert.equal(parse(secondDoc.text).agent_definition, join(runtime.project,'other','agent.toml'));
  await runtime.switch(first);
  assert.equal(runtime.configuration.read().revision,firstDoc.revision);
  await runtime.close();

  // Another Web archive has never seen this native session and can only inherit the startup
  // model settings. The CLI still knows the exact Agent that was attached to the session.
  const unseen = new Archive(join(demo.root,'unseen','view.sqlite'));
  const workbench = new Workbench(binary,demo.project,demo.config,unseen,true);
  const fresh = workbench.runtime;
  try {
    await fresh.discover();
    await fresh.switch(second);
    const recovered = parse(fresh.configuration.read().text);
    assert.equal(recovered.agent_definition,join(runtime.project,'other','agent.toml'));
    assert.equal(recovered.providers.primary.model,'fixture-text');
    const source=fresh.agentSource;
    for(const model of ['fixture-alternate','fixture-text']) {
      const {revision,resourcesRevision}=await workbench.composer(second);
      const saved=await workbench.composer(second,{revision,resourcesRevision,provider:'primary',model,effort:null});
      assert.equal(saved.update.status,'applied');
      assert.equal(saved.applied.current.model,model);
      assert.deepEqual(fresh.agentSource,source);
      assert.equal(parse(fresh.configuration.read().text).agent_definition,recovered.agent_definition);
      assert.equal(fresh.session,second);
      assert.deepEqual(fresh.state().requests,[]);
    }
    const doc=fresh.configuration.read();
    writeFileSync(doc.path,doc.text.replace(recovered.agent_definition,join(runtime.project,'different','agent.toml')));
    await assert.rejects(fresh.reloadModels(second,fresh.configuration.read().revision),/Agent/);
    assert.equal(fresh.appliedRevision,doc.revision);
  } finally { await fresh.close(); unseen.close(); }
});

test('real CLI resume with a limited context keeps recovery commands available', options, async t => {
  const {runtime, wait} = await fixture(t);
  await runtime.switch(null);
  const {path, text:config} = runtime.configuration.read();
  const id = runtime.session;
  await runtime.send('Read the field notes. ' + 'draft '.repeat(2500));
  await wait();
  const requests = runtime.state().requests;
  await runtime.close();
  writeFileSync(path, config.replace('context_window = 272000', 'context_window = 1024'));
  await runtime.switch(id);
  assert.deepEqual([runtime.agentId,runtime.effectiveScope], [null,null]);
  assert.ok(runtime.state().messages.some(m => m.text.includes('use /context, /compact or /exit')));
  const memory = new Memory(runtime.project, 524288);
  const view = memory.read('project', runtime.agentId, runtime.effectiveScope);
  assert.equal(view.writable, false);
  assert.throws(() => memory.write('project', runtime.agentId, runtime.effectiveScope, 'edited', view.revision), /current scope/);
  for (const [command, expected] of [['/context','[current refreshed candidate]'], ['/compact','Compaction could not find a smaller admissible Context']]) {
    await runtime.send(command);
    await wait();
    assert.ok(runtime.state().messages.some(m => m.text.includes(expected)));
    assert.equal(runtime.effectiveScope, null);
  }
  assert.deepEqual(runtime.state().requests, requests);
  await runtime.close();
  writeFileSync(path, config);
  await runtime.switch(id);
  assert.deepEqual([runtime.agentId,runtime.effectiveScope], ['field-notes-editor','project']);
});

test('failed native resume leaves that session editable until an explicit retry', options, async t => {
  const {demo,runtime,archive} = await fixture(t);
  const workbench = new Workbench(binary,demo.project,demo.config,archive,true);
  try {
    await workbench.switch(null);
    const id = workbench.runtime.session;
    const before = await workbench.settings(id);
    await workbench.runtime.close();
    await runtime.discover();
    await runtime.switch(id); // Only a competing driver for this same Session prevents a resume.
    await assert.rejects(workbench.switch(id),/already has an active driver/i);
    assert.equal(workbench.runtime.active,false);
    assert.equal(workbench.state().session,id);
    const failed = await workbench.settings(id);
    assert.equal(failed.revision,before.revision);
    assert.equal(failed.pendingReopen,false);assert.equal(failed.update.status,'saved');assert.equal(failed.applied,null);
    const saved = await workbench.settings(id,{revision:failed.revision,changes:[
      {path:['runtime','auto_compact'],value:true},
    ]});
    assert.equal(saved.update.status,'saved');assert.equal(saved.applied,null);
    await runtime.close();
    await workbench.switch(id,true);
    const reopened = await workbench.settings(id);
    assert.equal(reopened.revision,saved.revision);
    assert.equal(reopened.pendingReopen,false);
    assert.equal(parse(workbench.runtime.configuration.read().text).runtime.auto_compact,true);
    assert.deepEqual(workbench.state().requests,[]);
  } finally { await workbench.runtime.close(); }
});

test('real CLI request-limit stop and explicit resume refresh the active memory binding', options, async t => {
  const {demo, runtime, wait} = await fixture(t);
  appendFileSync(demo.config, '\n[runtime]\nmodel_request_limit_per_turn = 2\n');
  await runtime.switch(null);
  await runtime.send('Read the field notes.');
  await wait();
  assert.ok(runtime.state().messages.some(m => m.state === 'stopped'));
  assert.equal(runtime.lastTurn,'stopped');
  const requests = runtime.state().requests;
  await runtime.send('  /context');
  await wait();
  assert.equal(runtime.lastTurn,'stopped','read-only commands preserve the explicit-resume boundary');
  await runtime.send('/agent reload');
  await wait();
  assert.deepEqual([runtime.agentId, runtime.effectiveScope], [null,null]);
  assert.ok(runtime.state().messages.some(m => m.text.includes('use /resume first')));
  await runtime.send('/resume');
  await wait();
  assert.deepEqual([runtime.agentId, runtime.effectiveScope], ['field-notes-editor','project']);
  assert.deepEqual(runtime.state().requests, requests);
});

test('closing the real CLI drains an in-flight turn through durable export', options, async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const {demo, runtime} = await fixture(t, async (wire, n) => {
    if (n === 1) { entered.resolve(); await release.promise; }
    return demoEvents(wire, n);
  });
  await runtime.switch(null);
  const id = runtime.session;
  await runtime.send('Summarize the field notes.');
  const signal = AbortSignal.timeout(25000);
  try {
    await Promise.race([entered.promise, once(signal,'abort').then(() => { throw new Error('fixture request did not start'); })]);
    const closing = runtime.close();
    assert.equal(runtime.ready, false);
    assert.equal(runtime.active, true);
    release.resolve();
    await closing;
  } finally { release.resolve(); }
  assert.equal(runtime.state().connected, false);
  const history = await jsonCommand(binary, demo.project, demo.config, ['session','export','--format','json',id]);
  assert.deepEqual(history.transcript.filter(m => m.role === 'assistant').map(m => m.text), [NOTES]);
  assert.equal(history.execution_receipts.length, 1);
  assert.equal(runtime.state().usage.length, 3);
});

test('real CLI preserves public summaries, child status, argv and streams across resume', options, async t => {
  const argv = [['sh','-c','printf one'], ['sh','-c','printf two >&2; exit 3']];
  const {runtime, wait} = await fixture(t, (wire, n) => {
    const events = demoEvents(wire, n);
    const call = events.find(e => e.item?.type === 'function_call');
    if (call) {
      Object.assign(call.item, {call_id:'fixture-batch', name:'run_commands', arguments:JSON.stringify({mode:'serial', commands:argv.map(argv => ({argv}))})});
      events.unshift({type:'response.reasoning_summary_text.delta', item_id:'fixture-batch-reasoning-'+n, output_index:0, summary_index:0, delta:'Checking two commands.'});
    }
    return events;
  });
  await runtime.switch(null);
  const id = runtime.session;
  await runtime.send('Inspect the two fixture commands.');
  await wait();
  const live = runtime.state().messages;
  assert.deepEqual(live.filter(m => m.role === 'summary').map(m => m.text), ['Checking two commands.']);
  const samples = live.filter(m => m.kind === 'sample');
  assert.deepEqual(samples.map(m => m.state), ['completed','completed','completed']);
  assert.ok(samples.every(m => m.finished_at));
  assert.deepEqual(live.filter(m => m.stage === 'checkpointed').map(m => [m.call_id,m.index,m.count,m.state]),
    [['fixture-batch',0,2,'succeeded'],['fixture-batch',1,2,'failed']]);
  assert.equal(runtime.commandName('fixture-batch'), 'run_commands');
  await runtime.switch(null);
  await runtime.switch(id);
  const history = runtime.state().messages.filter(m => m.role === 'tool');
  assert.deepEqual(history.map(m => m.stage), ['requested','child_result','child_result','recorded']);
  const restored = history.slice(1,3);
  assert.deepEqual(restored.map(m => m.argv), argv);
  assert.deepEqual(restored.map(m => [m.state,m.result.exit_code,m.result.stdout,m.result.stderr]), [['succeeded',0,'one',''], ['failed',3,'','two']]);
  assert.equal(history[3].state, 'succeeded');
  assert.ok(JSON.parse(history[3].text).partial_failure);
});
