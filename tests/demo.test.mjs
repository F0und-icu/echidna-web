import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {access, readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {text} from 'node:stream/consumers';
import test from 'node:test';
import {parse} from 'smol-toml';
import {CORE, NOTES, CHECK_TASK, CHECK_ANSWER, CHECK_SUMMARY, IMAGE_ANSWER, demoEvents, startDemo} from '../dist/server/demo/project.js';

test('offline provider uses actual candidate references and public sample results', () => {
  const candidates = {input:{ref:'input-a'}, context:[{ref:'context-a'}], tasks:[]};
  const selector = () => demoEvents({input:[{content:[{text:'TASK_CONTEXT_CANDIDATES_V1\n' + JSON.stringify(candidates)}]}]}, 1);
  assert.deepEqual(JSON.parse(selector()[0].delta), {relation:'new', focus:{kind:'new_from_input',input_ref:'input-a'},
    related_task_refs:[], required_context_refs:['context-a'], unresolved_references:[]});
  candidates.tasks.push({ref:'task-a'});
  assert.deepEqual(JSON.parse(selector()[0].delta).focus, {kind:'existing',task_ref:'task-a'});
  const primary = item => demoEvents({tools:[{}], input:[item]}, 2);
  assert.equal(primary({role:'user', content:[{type:'input_image'}]})[0].delta, IMAGE_ANSWER);
  const [summary, command] = primary({role:'user', content:[{text:CHECK_TASK}]});
  assert.equal(summary.text, CHECK_SUMMARY);
  const batch = JSON.parse(command.item.arguments);
  assert.equal(batch.mode, 'serial');
  assert.equal(batch.commands.length, 2);
  assert.equal(batch.commands[1].argv[0], process.execPath);
  const result = {status:'succeeded', output:{commands:[{status:'succeeded'}, {status:'succeeded'}]}};
  const complete = () => primary({type:'function_call_output', call_id:command.item.call_id, output:JSON.stringify(result)});
  assert.equal(complete()[0].delta, CHECK_ANSWER);
  result.output.commands[1].status = 'failed';
  assert.throws(complete, /did not both complete/);
});

test('real CLI drives the offline provider across repeated turns, new sessions and resume', async t => {
  const binary = process.env.ECHIDNA_BIN || 'echidna';
  let demo;
  try {
    demo = await startDemo(binary);
  } catch (error) {
    if (!process.env.ECHIDNA_BIN && error.code === 'ENOENT') {
      t.skip('Set ECHIDNA_BIN to a JSONL-capable Echidna executable.');
      return;
    }
    throw error;
  }
  t.after(demo.close);
  const {project, config} = demo;
  assert.equal(await readFile(join(project, '.echidna/memory/core.md'), 'utf8'), CORE);
  const url = parse(await readFile(config, 'utf8')).providers.primary.base_url;
  assert.equal((await fetch(url + '/wrong', {method:'POST'})).status, 404);
  assert.equal((await fetch(url + '/responses', {method:'POST',body:'{}'})).status, 400);
  async function chat(lines, ...args) {
    const child = spawn(binary, ['--config', config, 'chat', '--output-format', 'jsonl', ...args], {
      cwd:project, env:{...process.env, NO_PROXY:'127.0.0.1', no_proxy:'127.0.0.1'}, timeout:45000,
    });
    const completed = once(child, 'close');
    child.stdin.end([...lines, '/exit', ''].join('\n'));
    const [[status], stderr, stdout] = await Promise.all([completed, text(child.stderr), text(child.stdout)]);
    assert.equal(status, 0, stderr + stdout.slice(-1600));
    const frames = stdout.trim().split('\n').map(line => JSON.parse(line));
    const values = (kind, map) => frames.filter(e => e.type === kind).map(map);
    assert.deepEqual(values('turn', e => e.state), lines.map(() => 'completed'));
    assert.deepEqual(values('assistant_delta', e => e.text), lines.map(() => NOTES));
    const tools = frames.filter(e => e.type === 'tool' && e.stage === 'recorded');
    assert.equal(tools.length, lines.length);
    assert.ok(tools.every(e => e.name === 'read_file' && e.status === 'succeeded' && e.text.includes(NOTES)));
    assert.deepEqual(values('usage', e => e.usage.cached_input_tokens), lines.flatMap(() => [320,820,1110]));
    return frames.find(e => e.type === 'session');
  }
  const first = await chat(['Summarize the field notes.', 'Confirm the review date.']);
  const second = await chat(['Read the field notes.']);
  assert.notEqual(first.session_id, second.session_id);
  const restored = await chat(['Read the notes again.'], '--resume', first.session_id);
  assert.equal(restored.disposition, 'resumed');
  assert.equal(restored.session_id, first.session_id);
  await demo.close();
  await assert.rejects(access(project), {code:'ENOENT'});
});
