import assert from 'node:assert/strict';
import {readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';
import {Archive} from '../dist/server/storage/archive.js';
import {CHECK_TASK, CORE, IMAGE_ANSWER, startDemo} from '../dist/server/demo/project.js';
import {application} from '../dist/server/http/routes.js';
import {Workbench} from '../dist/server/workbench.js';

const binary = process.env.ECHIDNA_BIN;
const options = {skip:!binary && 'Set ECHIDNA_BIN to exercise the real CLI', timeout:60_000};
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMwmdYEAAJOAU0NILKpAAAAAElFTkSuQmCC','base64');

async function fixture(t) {
  const demo = await startDemo(binary);
  const archive = new Archive(join(demo.root, 'cache', 'display.sqlite3'));
  const workbench = new Workbench(binary, demo.project, demo.config, archive, true);
  const app = application(workbench);
  t.after(async () => {
    await app.close();
    await workbench.runtime.close();
    archive.close();
    await demo.close();
  });
  await workbench.runtime.discover();
  const base = await app.listen({host:'127.0.0.1',port:0});
  const get = (path, init) => fetch(base + path, init);
  const send = (path, body, method = 'POST', headers = {}) => get(path, {
    method, headers:{'content-type':'application/json', ...headers}, body:JSON.stringify(body)
  });
  const state = async () => (await get('/api/state')).json();
  const wait = async () => {
    for (let i = 0; i < 900; i++) {
      const latest = await state();
      if (latest.ready) return latest;
      await delay(50);
    }
    throw new Error('CLI did not return to the task input.');
  };
  const open = async (id = null) => {
    const res = await send('/api/session', {id});
    assert.equal(res.status, 200, await res.text());
    return (await state()).session;
  };
  const upload = (session, text, image = png, origin = true) => {
    const form = new FormData();
    form.append('session',session);
    form.append('text',text);
    form.append('image',new Blob([image], {type:'image/png'}),'现场笔记.png');
    return get('/api/message',{method:'POST',headers:origin ? {Origin:base} : {}, body:form});
  };
  return {base,get,send,state,wait,open,upload,demo};
}

test('loopback HTTP boundary, static modules, session validation and revision events', options, async t => {
  const {base,get,send,state,open} = await fixture(t);
  assert.equal((await state()).session,null);
  assert.match(await (await get('/')).text(), /assets\/client\.js/);
  assert.match((await get('/assets/client.js')).headers.get('content-type'), /javascript/);
  assert.equal((await get('/server/main.ts')).status,404);
  assert.equal((await get('/api/request?id=unknown')).status,404);
  assert.equal((await get('/api/request?id=unknown&id=second')).status,404);
  assert.equal((await get('/api/session',{method:'POST',body:'id=null'})).status,415);
  for (const headers of [{'origin':'https://example.org'}, {'sec-fetch-site':'cross-site'}]) {
    assert.equal((await send('/api/session',{id:null},'POST',headers)).status,403);
  }
  // Native fetch may normalize Host, so send the rebinding request on a real socket.
  const {get:rawGet} = await import('node:http');
  const code = await new Promise((done, fail) => rawGet(base + '/api/state',{headers:{host:'other.example'}}, res => {
    res.resume(); done(res.statusCode);
  }).on('error',fail));
  assert.equal(code,403);
  assert.equal((await send('/api/session',{id:'../absent'})).status,400);
  const response = await get('/api/events');
  assert.match(response.headers.get('content-type'),/text\/event-stream/);
  assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  const reader = response.body.getReader();
  try {
    const read = async () => new TextDecoder().decode((await reader.read()).value);
    assert.match(await read(),/event: change\ndata: \d+/);
    await open();
    assert.match(await read(),/event: change\ndata: \d+/);
  } finally { await reader.cancel(); }
});

test('uploaded image is confirmed by the CLI and arrives byte-for-byte alongside the multiline prompt', options, async t => {
  const {get,state,wait,open,upload} = await fixture(t);
  const id = await open(), text = 'Inspect the picture.\nThen read the field notes.';
  assert.equal((await upload(id,text,png,false)).status,403);
  assert.equal((await upload('stale',text)).status,409);
  assert.equal((await upload(id,'/resume')).status,400);
  const bad = await upload(id,text,Buffer.from('not a PNG'));
  assert.equal(bad.status,409);
  assert.match((await bad.json()).error,/Image rejected/);
  assert.equal((await state()).requests.length,0);
  const sent = await upload(id,text);
  assert.equal(sent.status,200, await sent.text());
  const settled = await wait();
  const user = settled.messages.find(m => m.role === 'user');
  assert.deepEqual([user.text, user.image_name], [text, '现场笔记.png']);
  assert.ok(settled.messages.some(m => m.role === 'assistant' && m.text === IMAGE_ANSWER));
  const urls = [];
  for (const request of settled.requests) {
    const detail = await (await get('/api/request?id='+request.id)).json();
    for (const item of JSON.parse(detail.body).input) for (const p of item.content ?? []) {
      if (p.type === 'input_image') urls.push(p.image_url);
    }
  }
  assert.ok(urls.includes('data:image/png;base64,' + png.toString('base64')));
});

test('disabled vision and oversized upload fields leave the task unsent', options, async t => {
  const {demo,state,open,upload} = await fixture(t);
  const config = (await readFile(demo.config,'utf8')).replace('image_input = true','image_input = false')
    .replace('vision_mode = "primary_direct"','vision_mode = "disabled"');
  await writeFile(demo.config,config);
  const id = await open();
  assert.equal((await upload(id,'x'.repeat(32 * 1024 * 1024))).status,400);
  assert.equal((await upload(id,'Inspect.',Buffer.alloc(32 * 1024 * 1024 + 1))).status,400);
  const reply = await upload(id,'Inspect.');
  assert.equal(reply.status,409);
  assert.match((await reply.json()).error,/Image rejected/);
  const latest = await state();
  assert.ok(latest.ready);
  assert.equal(latest.requests.length,0);
  assert.ok(!latest.messages.some(m => m.role === 'user'));
});

test('memory revision survives a session switch and the CLI includes the edit in a physical request', options, async t => {
  const {get,send,state,open,wait} = await fixture(t);
  const session = await open(), note = 'Mark the revision PONDER-732.';
  const memory = await (await get('/api/memory?scope=project')).json();
  assert.equal(memory.text,CORE);
  const edit = {session,scope:'project',text:memory.text + '\n' + note,revision:memory.revision};
  assert.equal((await send('/api/memory',edit,'PUT')).status,200);
  assert.equal((await send('/api/memory',edit,'PUT')).status,409);
  assert.equal((await send('/api/message',{session:'old',text:'Do not send.'})).status,409);
  assert.equal((await send('/api/message',{session,text:'Read the notes.'})).status,200);
  const latest = await wait();
  assert.equal(latest.usage.length,3);
  assert.equal(latest.requests.length,3);
  const details = await Promise.all(latest.requests.map(async row => {
    assert.equal(row.body,undefined);
    const detail = await (await get('/api/request?id='+row.id)).json();
    assert.equal(detail.headers.authorization,undefined);
    assert.equal(detail.path,'/v1/responses');
    return detail;
  }));
  assert.ok(details.some(d => d.body.includes(note)));
  assert.ok(latest.messages.some(m => m.role === 'assistant' && m.text.includes('Friday')));
  await open();
  assert.equal((await get('/api/request?id='+details[0].id)).status,404);
  await open(session);
  assert.deepEqual((await state()).usage,latest.usage);
  for (const detail of details) assert.deepEqual(await (await get('/api/request?id='+detail.id)).json(),detail);
});

test('retained child output is scoped to the active session and the actual command', options, async t => {
  const {get,send,wait,open} = await fixture(t);
  const session = await open();
  assert.equal((await send('/api/message',{session,text:CHECK_TASK})).status,200);
  const row = (await wait()).messages.find(m => m.name === 'run_commands');
  const output = (params = {}) => get('/api/command-output?' + new URLSearchParams({session,call:row.call_id,...params}));
  assert.deepEqual((await (await output()).json()).children, [0,1].map(index => ({index,exit_code:0,state:'succeeded'})));
  const streams = (await (await output({child:'1'})).json()).streams;
  assert.deepEqual(Object.fromEntries(streams.map(s => [s.stream,s.text])),{stdout:'',stderr:'Review reminder\n'});
  for (const [query,code] of [[{child:'2'},404],[{child:'../1'},400],[{call:'unknown'},404]]) assert.equal((await output(query)).status,code);
  await open();
  assert.equal((await output()).status,409);
});
