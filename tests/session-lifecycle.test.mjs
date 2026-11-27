import assert from 'node:assert/strict';
import {cp,mkdtemp,mkdir,readFile,realpath,rename,rm,symlink,writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {Archive} from '../dist/server/storage/archive.js';
import {SessionConfigurations} from '../dist/server/storage/session-configurations.js';
import {deleteSession,sessionLifecycleInput} from '../dist/server/storage/session-lifecycle.js';
import {directoryChildren,ProjectFiles} from '../dist/server/storage/project-files.js';

async function fixture(t) {
  const root=await realpath(await mkdtemp(join(tmpdir(),'echidna-session-lifecycle-'))),control=join(root,'.echidna');
  await mkdir(join(control,'sessions','one'),{recursive:true});await mkdir(join(control,'sessions','two'));
  await writeFile(join(control,'project.toml'),'fixture');await writeFile(join(control,'research.jsonl'),'');
  await writeFile(join(control,'sessions','one','events.jsonl'),'one\n');await writeFile(join(control,'sessions','two','events.jsonl'),'two\n');
  const startup=join(root,'provider.toml');await writeFile(startup,'startup');await writeFile(join(root,'result.txt'),'retained');
  const archive=new Archive(join(root,'display','display.sqlite3'));
  const configurations=new SessionConfigurations(archive.directory,startup,'/usr/bin/true',root);
  const snapshot=configurations.bind('one',{bytes:Buffer.from('private Session config'),origin:root,archived:false});
  archive.session('one');archive.title('one','Private conversation title');
  const request=archive.addRequest('one','primary','completed','2026-11-27T00:00:00Z');
  archive.usage('one','audit',request,'2026-11-27T00:00:00Z','primary',{input_tokens:1,output_tokens:1});
  t.after(()=>{archive.close();return rm(root,{recursive:true,force:true});});
  return {root,control,archive,configurations,snapshot,remove:()=>deleteSession(root,'one',archive,configurations)};
}

test('permanent deletion removes only the confirmed Session facts and private projections',async t=>{
  const f=await fixture(t);
  assert.throws(()=>sessionLifecycleInput({id:'one',action:'delete',confirm:'two'}),/exact Session ID/);
  assert.throws(()=>sessionLifecycleInput({id:'../one',action:'delete',confirm:'../one'}),/valid Session ID/);
  const files=new ProjectFiles();
  try {const dir=files.directory(join(f.control,'sessions'));assert.deepEqual(directoryChildren(dir).sort(),['one','two']);assert.deepEqual(directoryChildren(dir).sort(),['one','two']);}
  finally {files.close();}
  f.remove();
  assert.equal(existsSync(join(f.control,'sessions','one')),false);
  assert.equal(existsSync(f.snapshot.info().path),false);
  assert.equal(f.archive.status('one'),'deleted');assert.throws(()=>f.archive.requests('one'),error=>error.statusCode===410);
  assert.equal(f.archive.recents().find(row=>row.id==='one').title,'one');
  assert.equal(await readFile(join(f.control,'sessions','two','events.jsonl'),'utf8'),'two\n');
  assert.equal(await readFile(join(f.root,'provider.toml'),'utf8'),'startup');
  assert.equal(await readFile(join(f.root,'result.txt'),'utf8'),'retained');
  assert.equal(f.archive.dailyUsage(1,'UTC',new Date('2026-11-27T12:00:00Z')).models.length,0);
});

test('native leases, unexpected directory content and symlink streams block deletion before mutation',async t=>{
  const f=await fixture(t);
  for(const lock of ['lockRuntime','lockWriter']) {
    const holder=new ProjectFiles();
    try {holder[lock](holder.control(f.root));assert.throws(f.remove,/owns this project|writer is busy/);}
    finally {holder.close();}
    assert.equal(f.archive.status('one'),'active');assert.equal(existsSync(f.snapshot.info().path),true);
  }
  const extra=join(f.control,'sessions','one','unknown');await writeFile(extra,'untouched');
  assert.throws(f.remove,/unexpected contents/);assert.equal(await readFile(extra,'utf8'),'untouched');await rm(extra);
  const events=join(f.control,'sessions','one','events.jsonl');await rm(events);await symlink(join(f.root,'result.txt'),events);
  assert.throws(f.remove,/real directories and regular files/);assert.equal(await readFile(join(f.root,'result.txt'),'utf8'),'retained');
  assert.equal(f.archive.status('one'),'active');
});

test('a failed final projection purge stays hidden and explicit retry finishes the exact deletion',async t=>{
  const f=await fixture(t),purge=f.archive.purgeSession.bind(f.archive);
  f.archive.purgeSession=()=>{throw new Error('injected archive failure');};
  assert.throws(f.remove,/injected archive failure/);
  assert.equal(f.archive.status('one'),'deleting');assert.equal(existsSync(join(f.control,'sessions','one')),false);
  assert.throws(()=>f.archive.requests('one'),error=>error.statusCode===410);
  f.archive.purgeSession=purge;f.remove();assert.equal(f.archive.status('one'),'deleted');
});

test('an ancestor symlink cannot redirect private Session configuration deletion',async t=>{
  const f=await fixture(t),display=f.archive.directory,original=join(f.root,'original-display'),unrelated=join(f.root,'unrelated-display');
  await rename(display,original);await cp(original,unrelated,{recursive:true});
  const external=f.snapshot.info().path.replace(display,unrelated);await writeFile(external,'unrelated configuration');
  await symlink(unrelated,display);
  assert.throws(f.remove,/real directories and regular files/);
  assert.equal(await readFile(external,'utf8'),'unrelated configuration');
  assert.equal(await readFile(f.snapshot.info().path.replace(display,original),'utf8'),'private Session config');
  assert.equal(await readFile(join(f.control,'sessions','one','events.jsonl'),'utf8'),'one\n');
  assert.equal(f.archive.status('one'),'active');
});

test('Session configuration roots capture startup aliases before later no-follow deletion',async t=>{
  for(const base of new Set([tmpdir(),'/tmp'])) {
    const root=await mkdtemp(join(base,'echidna-configuration-alias-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const configurations=new SessionConfigurations(join(root,'display'),join(root,'startup.toml'),'/usr/bin/true',root);
    const snapshot=configurations.bind('one',{bytes:Buffer.from('fixture'),origin:root,archived:false});
    assert.equal(snapshot.info().path,await realpath(snapshot.info().path));
    const files=new ProjectFiles();
    try {configurations.prepareRemoval('one',files,false)();}
    finally {files.close();}
    assert.equal(existsSync(snapshot.info().path),false);
  }
});

test('nonempty Research history needs native reference validation before permanent deletion',async t=>{
  const f=await fixture(t);await writeFile(join(f.control,'research.jsonl'),'typed Research history\n');
  assert.throws(f.remove,/native reference validation/);assert.equal(f.archive.status('one'),'active');
  assert.equal(await readFile(join(f.control,'sessions','one','events.jsonl'),'utf8'),'one\n');
});

test('Agent evolution records require native provenance validation even with an empty Research stream',async t=>{
  const f=await fixture(t);await mkdir(join(f.control,'evolution'));await writeFile(join(f.control,'evolution','published-script.json'),'typed Session provenance');
  assert.throws(f.remove,/native provenance validation/);assert.equal(f.archive.status('one'),'active');
  assert.equal(await readFile(join(f.control,'sessions','one','events.jsonl'),'utf8'),'one\n');
});
