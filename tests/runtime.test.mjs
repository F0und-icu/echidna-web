import assert from 'node:assert/strict';
import {EventEmitter, once} from 'node:events';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {Archive} from '../dist/server/storage/archive.js';
import {Runtime} from '../dist/server/cli/runtime.js';
import {historyFromExport} from '../dist/server/cli/session-history.js';

const config = 'active_agent_profile="one"\n[agent_profiles.one]\nprimary="p"\n[providers.p]\nchatgpt_subscription={}\n';
const preamble = [
  'const emit = (type, data) => console.log(JSON.stringify({v:1, type, ...data}));',
  'const read = require("node:readline").createInterface({input:process.stdin});',
  'emit("session", {session_id:"fixture", disposition:"started"});',
  'emit("input", {mode:"task"});',
].join('\n');

function fake(t, onLine, program) {
  const dir = mkdtempSync(join(tmpdir(), 'echidna-runtime-'));
  const binary = join(dir, 'fixture-cli'), file = join(dir, 'config.toml');
  const archive = new Archive(join(dir, 'view.sqlite'));
  const notice = new EventEmitter();
  const script = program ?? [preamble, 'read.on("line", line => {',
    'require("node:fs").appendFileSync("received", line + "\\n");',
    'if (line === "/agent") emit("message", {text:JSON.stringify({session_id:"fixture",agent_id:"writer",memory:"project"})});',
    'else {' + onLine + '}', 'emit("input", {mode:"task"});', '});'].join('\n');
  writeFileSync(binary, '#!' + process.execPath + '\n' + script, {mode:0o700});
  writeFileSync(file, config);
  const runtime = new Runtime(binary, dir, file, archive, () => notice.emit('change'));
  t.after(async () => {
    await runtime.close();
    archive.close();
    rmSync(dir, {recursive:true, force:true});
  });
  return {runtime, archive, received:() => readFileSync(join(dir, 'received'), 'utf8').trim().split('\n'),
    wait: async (predicate = () => runtime.ready) => {
      const signal = AbortSignal.timeout(10000);
      while (!predicate()) await once(notice, 'change', {signal});
    }};
}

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
