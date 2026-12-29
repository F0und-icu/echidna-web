import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {appendFileSync, chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync,
  renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import koffi from 'koffi';
import {CommandOutput} from '../dist/server/storage/command-output.js';
import {TaskLedger} from '../dist/server/storage/task-usage.js';
import {BadRequest, Conflict} from '../dist/server/errors.js';
import {Memory} from '../dist/server/storage/memory.js';

function project(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'echidna-storage-')));
  t.after(() => rmSync(root, {force:true, recursive:true}));
  const control = join(root, '.echidna');
  mkdirSync(control);
  writeFileSync(join(control, 'project.toml'), 'project_id = "fixture"\n');
  return {root, control, memory:new Memory(root, 128)};
}

test('creating missing and empty memory preserves revision identity, exact bytes and existing mode', t => {
  const {root, control, memory} = project(t);
  const latest = () => memory.read('project', 'fixture', 'project');
  const first = latest();
  assert.ok(first.writable && first.available && !first.present);
  assert.ok(!existsSync(join(control, 'memory')));
  assert.equal(first.revision, createHash('sha256').update(join(root, 'memory') + '\0-').digest('hex'));
  const empty = memory.write('project', 'fixture', 'project', '', first.revision);
  assert.ok(empty.present);
  assert.notEqual(empty.revision, first.revision);
  const path = join(control, 'memory/core.md');
  chmodSync(path, 0o640);
  const text = '\ufeff## Notes\r\n原样保存\r\n';
  const saved = memory.write('project', 'fixture', 'project', text, empty.revision);
  assert.deepEqual(saved, latest());
  assert.equal(saved.text, text);
  assert.equal(saved.revision, createHash('sha256').update(join(root, 'memory') + '\0+' + text).digest('hex'));
  assert.equal(statSync(path).mode & 0o777, 0o640);
  assert.deepEqual(readFileSync(path), Buffer.from(text));
  assert.deepEqual(memory.write('project', 'fixture', 'project', text, saved.revision), saved);
});

test('task attribution requires exact source evidence and completes a partial adoption on the next read', async t => {
  const {root,control} = project(t), session = 'test-session';
  const folder = join(control,'sessions',session), path = join(folder,'events.jsonl');
  mkdirSync(folder,{recursive:true});
  const ledger = new TaskLedger(root,session);
  const audits = ['selector','main','rejected-selector','unrecorded','other-input'];
  const rows = [
    {event_type:'session.task_selection_usage_recorded',payload:{request_audit_event_id:'selector',capture_event_id:'capture'}},
    {event_type:'session.task_selection_usage_recorded',payload:{request_audit_event_id:'rejected-selector',capture_event_id:'other'}},
    {event_type:'session.request_audit_recorded',event_id:'unrecorded',payload:{full_context_delivery_map:{content_items:[
      {provenance:{freshness:{producer_version:'task-progress:1'},references:{source_event_refs:['boundary']}}}]}}},
    {event_type:'session.request_audit_recorded',event_id:'other-input',payload:{full_context_delivery_map:{content_items:[
      {provenance:{freshness:{producer_version:'task-input-time:1'},references:{source_event_refs:['boundary','unrelated']}}}]}}},
    {event_type:'session.task_context_selected',payload:{capture_event_id:'capture',input_boundary_event_id:'boundary',input_ref:'input',
      task_revisions:[{task_id:'focus',goal:'Field notes'},{task_id:'another-objective',goal:'Later goal'}]}},
  ].map(row => JSON.stringify(row));
  writeFileSync(path, rows.join('\n'));
  assert.deepEqual((await ledger.read(audits)).tasks,[]);
  appendFileSync(path,'\n' + JSON.stringify({event_type:'session.request_audit_recorded',event_id:'main',
    payload:{full_context_delivery_map:{content_items:[{provenance:{freshness:{producer_version:'task-input-time:1'},
      references:{source_event_refs:['boundary','input']}}}]}}}) + '\n');
  const expected = {session,tasks:[{id:'focus',title:'Field notes',audit_ids:['selector','main']}]};
  assert.deepEqual(await Promise.all([ledger.read(audits),ledger.read(audits)]),[expected,expected]);
});

test('agent namespaces, read-only scopes, and external edits', t => {
  const {control, memory} = project(t);
  const first = memory.read('agent', 'one', 'agent');
  assert.throws(() => memory.write('agent', 'two', 'agent', 'stale draft', first.revision), Conflict);
  assert.ok(!existsSync(join(control, 'memory')));
  const saved = memory.write('agent', 'one', 'agent', 'first', first.revision);
  assert.match(memory.read('agent', 'one', 'project').reason, /read-only/);
  assert.throws(() => memory.write('agent', 'one', 'project', 'forbidden', saved.revision), BadRequest);
  assert.equal(memory.read('project', 'one', null).available, false);
  assert.equal(memory.read('agent', null, 'project').available, false);
  for (const id of ['..', '../peer', 'A', '.hidden', 'x'.repeat(65)]) {
    assert.throws(() => memory.read('agent', id, 'agent'), BadRequest);
  }
  writeFileSync(join(control, 'memory/agents/one/core.md'), 'external');
  assert.throws(() => memory.write('agent', 'one', 'agent', 'overwritten', saved.revision), Conflict);
  assert.equal(memory.read('agent', 'one', 'agent').text, 'external');
});

test('memory interoperates with an exclusive flock on the CLI writer.lock', t => {
  const {control, memory} = project(t);
  const first = memory.read('project', null, 'project');
  const fd = openSync(join(control, 'writer.lock'), 'a');
  try {
    const flock = koffi.load(null).func('int flock(int, int)');
    assert.equal(flock(fd, 2), 0);
    assert.throws(() => memory.write('project', null, 'project', 'first', first.revision), /writer is busy/);
  } finally {
    closeSync(fd);
  }
  assert.equal(memory.write('project', null, 'project', 'first', first.revision).text, 'first');
});

test('concurrent independent writers publish once for a common absent-file revision', async t => {
  const {root, control, memory} = project(t);
  const revision = memory.read('project', null, 'project').revision;
  const source = `
    import {Memory} from 'echidna-module';
    process.once('message', ({root,revision,text}) => {
      try { new Memory(root,128).write('project',null,'project',text,revision); }
      catch (error) { if (error.statusCode !== 409) throw error; process.exitCode=9; }
      process.disconnect();
    });
    process.send('ready');
  `.replace('echidna-module', new URL('../dist/server/storage/memory.js', import.meta.url).href);
  const children = ['a', 'b'].map(() => spawn(process.execPath, ['--input-type=module', '-e', source],
    {stdio:['ignore', 'ignore', 'inherit', 'ipc']}));
  t.after(() => { for (const child of children) if (child.exitCode === null) child.kill(); });
  const exits = children.map(child => once(child, 'exit'));
  await Promise.all(children.map(child => once(child, 'message')));
  children.forEach((child, i) => child.send({root,revision,text:String(i)}));
  const codes = (await Promise.all(exits)).map(([code]) => code);
  assert.deepEqual([...codes].sort(), [0, 9]);
  assert.equal(readFileSync(join(control, 'memory/core.md'), 'utf8'), String(codes.indexOf(0)));
});

test('control discovery accepts a legacy project and rejects ambiguity, missing project metadata and links', t => {
  const {root, control, memory} = project(t);
  const legacy = join(root, '.cyber-agent');
  renameSync(control, legacy);
  const doc = memory.read('project', null, 'project');
  memory.write('project', null, 'project', 'legacy', doc.revision);
  assert.equal(readFileSync(join(legacy, 'memory/core.md'), 'utf8'), 'legacy');
  mkdirSync(control);
  assert.throws(() => memory.read('project', null, 'project'), /one control/);
  rmSync(control, {recursive:true});
  unlinkSync(join(legacy, 'project.toml'));
  assert.throws(() => memory.read('project', null, 'project'), /project.toml/);
});

test('symlinks, FIFO files, invalid UTF-8 and byte limits cannot redirect or replace a Core file', t => {
  const {root, control, memory} = project(t);
  const outside = join(root, 'external/core.md'), dir = join(control, 'memory'), core = join(dir, 'core.md');
  mkdirSync(join(root, 'external'));
  writeFileSync(outside, 'outside');
  symlinkSync(join(root, 'external'), dir);
  assert.throws(() => memory.read('project', null, 'project'), BadRequest);
  unlinkSync(dir);
  mkdirSync(dir);
  symlinkSync(outside, core);
  assert.throws(() => memory.read('project', null, 'project'), BadRequest);
  unlinkSync(core);
  const first = memory.read('project', null, 'project');
  symlinkSync(outside, join(control, 'writer.lock'));
  assert.throws(() => memory.write('project', null, 'project', 'wrong', first.revision), BadRequest);
  assert.equal(readFileSync(outside, 'utf8'), 'outside');
  const mkfifo = koffi.load(null).func('int mkfifo(const char *, unsigned int)');
  assert.equal(mkfifo(core, 0o600), 0);
  assert.throws(() => memory.read('project', null, 'project'), /regular file/);
  unlinkSync(core);
  assert.throws(() => memory.write('project', null, 'project', '蛇'.repeat(43), first.revision), /128 UTF-8/);
  writeFileSync(core, Buffer.alloc(129));
  assert.throws(() => memory.read('project', null, 'project'), /128 UTF-8/);
  writeFileSync(core, Buffer.from([0xff]));
  assert.throws(() => memory.read('project', null, 'project'), /UTF-8/);
});

function commandFixture(t) {
  const {root, control} = project(t);
  writeFileSync(join(control,'project.toml'),'project_id = "fixture"\ncanonical_root = '+JSON.stringify(root)+'\n');
  const blobs = join(control, 'artifacts/blobs/sha256');
  const session = 'chat-synthetic', events = join(control, 'sessions', session, 'events.jsonl');
  mkdirSync(join(control, 'sessions', session), {recursive:true});
  mkdirSync(blobs, {recursive:true});
  writeFileSync(events, '');
  function capture(data, stream, child, omitted = 0) {
    const bytes = Buffer.from(data), hash = createHash('sha256').update(bytes).digest('hex');
    writeFileSync(join(blobs, hash), bytes);
    return {stream, child_index:child, blob_id:hash, retained_bytes:bytes.length, observed_bytes:bytes.length+omitted, complete:!omitted};
  }
  return {control, blobs, events, session, capture, outputs:new CommandOutput(root)};
}

test('separate stdout and stderr, partial event line, concurrent reads, and session isolation', async t => {
  const {control, events, session, capture, outputs} = commandFixture(t);
  const first = capture([104, 101, 108, 108, 111, 255], 'stdout', 0, 100);
  const checkpoint = (index, status, code, cap) => JSON.stringify({event_type:'tool.subcommand_checkpointed', payload:{
    tool_name:'run_commands', call_id:'batch', index, status, result:{exit_code:code}, output_captures:[cap]}});
  appendFileSync(events, JSON.stringify({event_type:'session.fixture', payload:'x'.repeat(132000)}) + '\n');
  appendFileSync(events, checkpoint(0, 'failed', 3, first) + '\n' + checkpoint(1, 'succeeded', 0, capture('', 'stderr', 1)));
  const [child, pending] = await Promise.all([outputs.read(session, 'batch', 0), outputs.read(session, 'batch', 1)]);
  assert.deepEqual(child, {exit_code:3, streams:[{stream:'stdout', text:'hello\ufffd', retained_bytes:6, observed_bytes:106, complete:false}]});
  assert.equal(pending, null);
  appendFileSync(events, '\n');
  assert.deepEqual(await outputs.read(session, 'batch', 1), {exit_code:0, streams:[{stream:'stderr', text:'', retained_bytes:0, observed_bytes:0, complete:true}]});
  assert.deepEqual(await outputs.read(session, 'batch', null, true), {children:[
    {index:0, state:'failed', exit_code:3}, {index:1, state:'succeeded', exit_code:0}]});
  assert.equal(await outputs.read(session, 'batch', null), null);
  // A recreated Session path no longer owns the previous event cursor.
  renameSync(events,events+'.old');
  writeFileSync(events,'');
  assert.equal(await outputs.read(session, 'batch', 0), null);
  mkdirSync(join(control, 'sessions/other'));
  writeFileSync(join(control, 'sessions/other/events.jsonl'), '');
  assert.equal(await outputs.read('other', 'batch', 0), null);
  await assert.rejects(outputs.read('../other', 'batch', 0), BadRequest);
});

test('output/reuse use receipt-bound blob bytes, detect edits and reject links or supplied blob IDs', async t => {
  const {blobs, events, session, capture, outputs} = commandFixture(t);
  const cap = capture('sample\n', 'stdout', null);
  const result = {tool_name:'run_command', call_id:'single', status:'succeeded', output:{exit_code:0, output_captures:[cap]}};
  appendFileSync(events, JSON.stringify({event_type:'tool.execution_outcome_recorded', payload:{receipt:{output_captures:[cap]}, result}})+'\n');
  appendFileSync(events, JSON.stringify({event_type:'tool.execution_result_reused', payload:{result:{...result,call_id:'second'}}})+'\n');
  assert.deepEqual(await outputs.read(session, 'single', null), await outputs.read(session, 'second', null));
  assert.equal((await outputs.read(session, 'single', null)).streams[0].text, 'sample\n');
  assert.equal(await outputs.read(session, cap.blob_id, null), null);
  const blob = join(blobs, cap.blob_id);
  writeFileSync(blob, 'edited\n');
  await assert.rejects(outputs.read(session, 'single', null), /match its receipt/);
  unlinkSync(blob);
  symlinkSync(events, blob);
  await assert.rejects(outputs.read(session, 'single', null), BadRequest);
});
