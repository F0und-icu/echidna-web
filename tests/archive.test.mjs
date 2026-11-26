import assert from 'node:assert/strict';
import {chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {Archive} from '../dist/server/storage/archive.js';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'echidna-web-archive-test-'));
  const path = join(dir, 'project-display', 'cache.sqlite3');
  const ctx = {dir, path, db:new Archive(path)};
  t.after(async () => {
    try { ctx.db.close(); }
    finally { await rm(dir, {recursive:true, force:true}); }
  });
  return ctx;
}
const request = {phase:'prepared_for_send',model:'one',delivery:'full',truncated:false,omitted:['tool_definitions'],
  content:{instructions:'Keep the original prompt.',input:[{role:'user',content:[{type:'input_text',text:'Read 蛇.'}]}],text:null,previous_response_id:null}};
const counts = {input_tokens:23, output_tokens:4};

test('recents sort by last use and keep the first title, truncated by Unicode characters', async t => {
  const {db} = await fixture(t);
  db.session('first');
  db.session('second');
  assert.deepEqual(db.recents().map(r => r.title), ['second', 'first']);
  db.title('first', '  Summarize \n  notes  ' + '🐍'.repeat(60));
  const [{title,id}] = db.recents();
  assert.equal(id, 'first');
  assert.equal([...title].length, 52);
  assert.ok(title.startsWith('Summarize notes 🐍') && title.endsWith('…'));
  db.title('first', 'never replace title');
  db.session('second');
  assert.deepEqual(db.recents().map(r => r.title), ['second', title]);
});

test('native prepared requests and ordered response observations survive reopening', async t => {
  const ctx = await fixture(t);
  let db = ctx.db;
  db.session('alpha');
  const first = db.addRequest('alpha', 'task selection', 'started', 'time-1');
  const second = db.addRequest('alpha', 'primary', 'started', 'time-2');
  assert.notEqual(first, second);
  assert.deepEqual(db.request('alpha', first).headers, {});
  assert.equal(db.request('alpha', first).body, null);
  db.observeRequest('alpha', second, request, 'run-1', 3);
  const responses=[{kind:'text_delta',text:'Observed '},{kind:'text_delta',text:'the input.'},
    {kind:'tool_call',call:{call_id:'call-1',name:'read',arguments:{path:'notes.md'}}}];
  for(const response of responses)db.observeResponse('alpha',second,response);
  assert.throws(()=>db.observeRequest('alpha',second,request,'run-1',3),/already captured/);
  db.sample('alpha', second, 'completed');
  db.close();
  db = ctx.db = new Archive(ctx.path);
  assert.equal((await stat(dirname(ctx.path))).mode & 0o777, 0o700);
  assert.equal((await stat(ctx.path)).mode & 0o777, 0o600);
  const rows = db.requests('alpha');
  assert.deepEqual(rows.map(r => [r.id,r.detail_revision]), [[first,0],[second,4]]);
  assert.ok(rows.every(row => !('body' in row) && !('headers' in row)));
  assert.deepEqual(db.request('alpha', second), {id:second, role:'primary', state:'completed', time:'time-2',
    detail_revision:4,method:null,path:null,headers:{},body:JSON.stringify({model:request.model,...request.content}),
    capture:{phase:request.phase,model:request.model,delivery:request.delivery,truncated:false,omitted:request.omitted,run_id:'run-1',request_id:3},responses});
});

test('requests, updates and usage foreign keys are isolated by session', async t => {
  const {db} = await fixture(t);
  db.session('alpha');
  db.session('beta');
  const id = db.addRequest('alpha', 'primary', 'started', 't');
  assert.equal(db.request('beta', id), null);
  assert.throws(() => db.observeRequest('beta', id, request,'run',1), /Unknown/);
  assert.throws(() => db.observeResponse('beta',id,{kind:'text_delta',text:'foreign'}), /FOREIGN KEY/);
  assert.throws(() => db.sample('beta', id, 'rejected'), /Unknown request/);
  assert.throws(() => db.usage('beta', 'a', id, 't', 'primary', counts), /FOREIGN KEY/);
  assert.deepEqual(db.usages('beta'), []);
  const original = db.request('alpha', id);
  assert.equal(original.body, null);
  assert.equal(original.state, 'started');
  assert.deepEqual(original.responses,[]);
  db.observeRequest('alpha',id,request,'run',1);
  db.observeResponse('alpha',id,{kind:'text_delta',text:'correct session'});
  assert.equal(db.request('alpha',id).responses.length,1,'failed transaction was rolled back');
});

test('usage upserts preserve audit identity, role, missing attribution and optional zero counters', async t => {
  const {db} = await fixture(t);
  db.session('alpha');
  db.session('beta');
  const id = db.addRequest('alpha','primary','started','t1');
  db.usage('alpha','a',null,'t1','primary',counts);
  db.usage('alpha','b',null,'t2','vision',{...counts,reasoning_output_tokens:0});
  db.usage('alpha','a',id,'t1','primary',{...counts,cached_input_tokens:3});
  db.usage('beta','a',null,'t3','primary',counts);
  assert.deepEqual(db.usages('alpha'), [
    {audit_id:'a',request_id:id,time:'t1',role:'primary',...counts,cached_input_tokens:3},
    {audit_id:'b',request_id:null,time:'t2',role:'vision',...counts,reasoning_output_tokens:0}]);
  assert.deepEqual(db.usages('beta'), [{audit_id:'a',request_id:null,time:'t3',role:'primary',...counts}]);
});

test('daily usage separates physical requests and audit reports across models, sessions and DST', async t => {
  const {db,path} = await fixture(t);
  db.session('alpha');
  db.session('beta');
  function post(session, time, body) {
    const id = db.addRequest(session, 'primary', 'captured', time);
    // A previous release's stored physical request remains part of historical billing.
    const legacy=new DatabaseSync(path);
    try {legacy.prepare("UPDATE requests SET method='POST',body=?,model=? WHERE session=? AND id=?").run(body,
      body.startsWith('{')?JSON.parse(body).model:null,session,id);}finally{legacy.close();}
    return id;
  }
  const first = '2026-03-07T05:00:00Z', sunday = '2026-03-08T01:45:00-05:00', monday = '2026-03-09T04:00:00Z';
  post('alpha', '2026-03-07T04:59:59Z', '{"model":"outside"}');
  const id = post('alpha', first, '{"model":"one"}');
  const prepared=db.addRequest('beta','primary','started',sunday);
  db.observeRequest('beta',prepared,request,'run',9);
  post('beta', '2026-03-09T03:59:59.999999Z', '{"model":"two"}');
  post('alpha', monday, 'incomplete {');
  post('beta', '2026-03-10T03:56:00Z', '{"model":"future"}');
  db.addRequest('alpha', 'vision', 'started', monday);
  db.usage('alpha','same',id,first,'primary',{input_tokens:99,output_tokens:9});
  db.usage('alpha','same',null,first,'primary',{...counts,cached_input_tokens:0,reasoning_output_tokens:2});
  db.usage('beta','same',null,sunday,'primary',{...counts,cached_input_tokens:0,reasoning_output_tokens:5},'one');
  db.usage('beta','more',null,sunday,'primary',{...counts,reasoning_output_tokens:0},'one');
  db.usage('alpha','new-model',null,monday,'primary',counts,'two');
  db.usage('alpha','subscription',null,monday,'vision',counts,'subscription');
  db.usage('beta','unmapped',null,monday,'vision',counts);

  const result = db.dailyUsage(3,'America/New_York',new Date('2026-03-10T03:55:00Z'));
  assert.deepEqual(result.dates, ['2026-03-07','2026-03-08','2026-03-09']);
  const rows = new Map(result.models.map(row => [row.model,row.days]));
  assert.deepEqual([...rows.keys()].sort(), [null,'one','subscription','two'].sort());
  const day = (requests, reports, input_tokens = 0, output_tokens = 0, cached_input_tokens = null, reasoning_output_tokens = null) =>
    ({requests,reports,input_tokens,output_tokens,cached_input_tokens,reasoning_output_tokens});
  assert.deepEqual(rows.get('one'), [day(1,1,23,4,0,2),day(1,2,46,8,null,5),day(0,0)]);
  assert.deepEqual(rows.get('two'), [day(0,0),day(1,0),day(0,1,23,4)]);
  assert.deepEqual(rows.get(null)[2], day(1,1,23,4));
  assert.deepEqual(rows.get('subscription')[2], day(0,1,23,4));
  const tokyo = db.dailyUsage(1,'Asia/Tokyo',new Date('2026-03-09T04:10:00Z'));
  assert.deepEqual(tokyo.dates,['2026-03-09']);
  assert.equal(tokyo.models.find(row => row.model === 'two').days[0].requests,1);
});

test('shared directories and symlink destinations are rejected without changing the target', async t => {
  const ctx = await fixture(t);
  const shared = join(ctx.dir,'shared');
  await mkdir(shared);
  await chmod(shared,0o755);
  assert.throws(() => new Archive(join(shared,'cache.sqlite3')), /private/);
  assert.equal((await stat(shared)).mode & 0o777,0o755);
  const external = join(ctx.dir,'outside'), link = join(dirname(ctx.path),'other');
  await writeFile(external,'preserve');
  await symlink(external,link);
  assert.throws(() => new Archive(link), {code:'ELOOP'});
  assert.equal(await readFile(external,'utf8'),'preserve');
});

test('opens a database populated with the previous Python release schema and keeps existing rows', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'echidna-web-legacy-archive-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const path = join(dir,'cache.sqlite3');
  const old = new DatabaseSync(path);
  try {
    old.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, updated TEXT NOT NULL);
      CREATE TABLE requests (
        session TEXT NOT NULL REFERENCES sessions(id), id TEXT NOT NULL,
        role TEXT NOT NULL, state TEXT NOT NULL, time TEXT NOT NULL,
        detail_revision INTEGER NOT NULL DEFAULT 0,
        method TEXT, path TEXT, headers TEXT NOT NULL DEFAULT '{}', body TEXT,
        PRIMARY KEY (session, id));
      CREATE TABLE usages (
        session TEXT NOT NULL REFERENCES sessions(id), audit_id TEXT NOT NULL, request_id TEXT,
        time TEXT NOT NULL, role TEXT NOT NULL, counts TEXT NOT NULL,
        PRIMARY KEY (session, audit_id),
        FOREIGN KEY (session, request_id) REFERENCES requests(session, id));
      INSERT INTO sessions VALUES ('legacy', 'Existing title', '2026-10-23T07:03:01.884527+00:00');
      INSERT INTO requests VALUES ('legacy','old-request','primary','completed','2026-10-23T07:03:01.884527+00:00',1,
        'POST','/v1/responses','{"accept":"application/json"}','{ "model": "old" }');
      INSERT INTO usages VALUES ('legacy','audit-1','old-request','2026-10-23T07:04:00Z','primary','{"input_tokens":12,"output_tokens":0}');
      INSERT INTO usages VALUES ('legacy','audit-2',NULL,'2026-10-23T07:05:00Z','primary','{"input_tokens":5,"output_tokens":2}');`);
  } finally { old.close(); }
  const historical=new Archive(path,true);
  try {
    const row=historical.request('legacy','old-request');
    assert.equal(row.body,'{ "model": "old" }');assert.equal(row.path,'/v1/responses');
    assert.deepEqual(row.headers,{accept:'application/json'});assert.equal(row.capture,null);assert.deepEqual(row.responses,[]);
  } finally {historical.close();}
  const db = new Archive(path);
  try {
    assert.equal(db.recents()[0].title, 'Existing title');
    assert.equal(db.request('legacy','old-request').body, '{ "model": "old" }');
    assert.equal(db.request('legacy','old-request').capture,null);
    assert.deepEqual(db.request('legacy','old-request').responses,[]);
    assert.equal(db.usages('legacy').length,2);
    const oldDays = db.dailyUsage(1,'UTC',new Date('2026-10-23T08:00:00Z')).models;
    assert.deepEqual(oldDays.map(row => [row.model,row.days[0].requests,row.days[0].reports,row.days[0].input_tokens]),
      [['old',1,1,12],[null,0,1,5]]);
    db.session('current');
    assert.deepEqual(db.recents().map(r => r.id), ['current','legacy']);
    const id = db.addRequest('legacy','vision','started','t2');
    assert.deepEqual(db.requests('legacy').map(r => r.id), ['old-request',id]);
  } finally { db.close(); }
});
