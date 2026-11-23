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
const wire = {method:'POST', path:'/api/v1/responses', headers:{}, body:'{}'};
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

test('raw physical request bytes, safe visible headers and detail revisions survive reopening', async t => {
  const ctx = await fixture(t);
  let db = ctx.db;
  db.session('alpha');
  const first = db.addRequest('alpha', 'task selection', 'started', 'time-1');
  const second = db.addRequest('alpha', 'primary', 'started', 'time-2');
  assert.notEqual(first, second);
  assert.deepEqual(db.request('alpha', first).headers, {});
  assert.equal(db.request('alpha', first).body, null);
  const body = '{   "input" : "蛇\\n' + 'é'.repeat(600000) + '", "s": "\\u0000" }\r\n';
  db.capture('alpha', second, {...wire, body, headers:{'Content-Type':'application/json', Authorization:'Bearer NEVER_CACHE'}});
  db.sample('alpha', second, 'completed');
  db.close();
  db = ctx.db = new Archive(ctx.path);
  assert.equal((await stat(dirname(ctx.path))).mode & 0o777, 0o700);
  assert.equal((await stat(ctx.path)).mode & 0o777, 0o600);
  const rows = db.requests('alpha');
  assert.deepEqual(rows.map(r => [r.id,r.detail_revision]), [[first,0],[second,1]]);
  assert.ok(rows.every(row => !('body' in row) && !('headers' in row)));
  assert.deepEqual(db.request('alpha', second), {id:second, role:'primary', state:'completed', time:'time-2',
    detail_revision:1, method:'POST', path:wire.path, headers:{'content-type':'application/json'}, body});
  assert.equal((await readFile(ctx.path)).includes('NEVER_CACHE'), false);
  db.capture('alpha', second, {...wire,body:''});
  assert.equal(db.request('alpha', second).body, '');
  assert.equal(db.request('alpha', second).detail_revision, 2);
});

test('requests, updates and usage foreign keys are isolated by session', async t => {
  const {db} = await fixture(t);
  db.session('alpha');
  db.session('beta');
  const id = db.addRequest('alpha', 'primary', 'started', 't');
  assert.equal(db.request('beta', id), null);
  assert.throws(() => db.capture('beta', id, wire), /Unknown request/);
  assert.throws(() => db.sample('beta', id, 'rejected'), /Unknown request/);
  assert.throws(() => db.usage('beta', 'a', id, 't', 'primary', counts), /FOREIGN KEY/);
  assert.deepEqual(db.usages('beta'), []);
  const original = db.request('alpha', id);
  assert.equal(original.body, null);
  assert.equal(original.state, 'started');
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
      INSERT INTO requests VALUES ('legacy','old-request','primary','completed','t1',1,
        'POST','/v1/responses','{"accept":"application/json"}','{ "input": "old" }');
      INSERT INTO usages VALUES ('legacy','audit-1','old-request','t1','primary','{"input_tokens":12,"output_tokens":0}');`);
  } finally { old.close(); }
  const db = new Archive(path);
  try {
    assert.equal(db.recents()[0].title, 'Existing title');
    assert.equal(db.request('legacy','old-request').body, '{ "input": "old" }');
    assert.deepEqual(db.usages('legacy'), [{audit_id:'audit-1',request_id:'old-request',time:'t1',
      role:'primary',input_tokens:12,output_tokens:0}]);
    db.session('current');
    assert.deepEqual(db.recents().map(r => r.id), ['current','legacy']);
    const id = db.addRequest('legacy','vision','started','t2');
    assert.deepEqual(db.requests('legacy').map(r => r.id), ['old-request',id]);
  } finally { db.close(); }
});
