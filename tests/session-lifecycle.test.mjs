import assert from 'node:assert/strict';
import {chmod,cp,mkdtemp,mkdir,readFile,realpath,rename,rm,symlink,writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {Archive} from '../dist/server/storage/archive.js';
import {SessionConfigurations} from '../dist/server/storage/session-configurations.js';
import {deleteSession,sessionLifecycleInput} from '../dist/server/storage/session-lifecycle.js';
import {directoryChildren,ProjectFiles} from '../dist/server/storage/project-files.js';

const result=(status='deleted',extra={})=>({command:'session delete',schema_version:1,session_id:'one',status,pending:false,blockers:[],...extra});
const blocker={kind:'memory_provenance',source:'memory:dependent',reference:'Session one'};
async function fixture(t) {
  const root=await realpath(await mkdtemp(join(tmpdir(),'echidna-session-lifecycle-'))),control=join(root,'.echidna');
  await mkdir(join(control,'sessions','one'),{recursive:true});await mkdir(join(control,'sessions','two'));
  await writeFile(join(control,'sessions','one','events.jsonl'),'one\n');await writeFile(join(control,'sessions','two','events.jsonl'),'two\n');
  const startup=join(root,'provider.toml');await writeFile(startup,'startup');await writeFile(join(root,'result.txt'),'retained');
  const binary=join(root,'native-fixture'),response=join(root,'response.json'),calls=join(root,'calls.jsonl');
  await writeFile(binary,'#!'+process.execPath+'\n'+`
    const fs=require('node:fs'),path=require('node:path');
    const root=process.cwd(),args=process.argv.slice(2);
    fs.appendFileSync(path.join(root,'calls.jsonl'),JSON.stringify(args)+'\\n');
    if(JSON.stringify(args)!==JSON.stringify(['session','delete','one']))throw Error('Unexpected CLI arguments');
    const reply=JSON.parse(fs.readFileSync(path.join(root,'response.json'),'utf8'));
    if(reply.remove)fs.rmSync(path.join(root,'.echidna','sessions','one'),{recursive:true,force:true});
    process.stdout.write(reply.stdout??JSON.stringify(reply.result));
    if(reply.stderr)process.stderr.write(reply.stderr);
    process.exitCode=reply.code;
  `);await chmod(binary,0o700);
  const native=async(record=result(),options={})=>writeFile(response,JSON.stringify({result:record,code:0,remove:false,...options}));
  await native(result(),{remove:true});
  const database=join(root,'display','display.sqlite3');
  let archive=new Archive(database),configurations=new SessionConfigurations(archive.directory,startup,binary,root);
  const snapshot=configurations.bind('one',{bytes:Buffer.from('private Session config'),origin:root,archived:false});
  archive.session('one');archive.title('one','Private conversation title');
  const request=archive.addRequest('one','primary','completed','2026-11-27T00:00:00Z');
  archive.usage('one','audit',request,'2026-11-27T00:00:00Z','primary',{input_tokens:1,output_tokens:1});
  t.after(()=>{archive.close();return rm(root,{recursive:true,force:true});});
  return {root,control,binary,snapshot,native,get archive(){return archive;},
    remove:()=>deleteSession(binary,root,'one',archive,configurations),
    calls:async()=>existsSync(calls)?(await readFile(calls,'utf8')).trim().split('\n').map(JSON.parse):[],
    restart(){archive.close();archive=new Archive(database);configurations=new SessionConfigurations(archive.directory,startup,binary,root);}};
}

test('permanent deletion delegates Native facts once and removes only confirmed private projections',async t=>{
  const f=await fixture(t);
  assert.throws(()=>sessionLifecycleInput({id:'one',action:'delete',confirm:'two'}),/exact Session ID/);
  assert.throws(()=>sessionLifecycleInput({id:'../one',action:'delete',confirm:'../one'}),/valid Session ID/);
  const files=new ProjectFiles();
  try {const dir=files.directory(join(f.control,'sessions'));assert.deepEqual(directoryChildren(dir).sort(),['one','two']);assert.deepEqual(directoryChildren(dir).sort(),['one','two']);}
  finally {files.close();}
  await f.remove();
  assert.deepEqual(await f.calls(),[['session','delete','one']]);
  assert.equal(existsSync(join(f.control,'sessions','one')),false);
  assert.equal(existsSync(f.snapshot.info().path),false);
  assert.equal(f.archive.status('one'),'deleted');assert.throws(()=>f.archive.requests('one'),error=>error.statusCode===410);
  assert.equal(f.archive.recents().find(row=>row.id==='one').title,'one');
  assert.equal(await readFile(join(f.control,'sessions','two','events.jsonl'),'utf8'),'two\n');
  assert.equal(await readFile(join(f.root,'provider.toml'),'utf8'),'startup');
  assert.equal(await readFile(join(f.root,'result.txt'),'utf8'),'retained');
  assert.equal(f.archive.dailyUsage(1,'UTC',new Date('2026-11-27T12:00:00Z')).models.length,0);
});

test('a typed non-pending Native blocker restores active or archived visibility and preserves Web data',async t=>{
  for(const previous of ['active','archived'])await t.test(previous,async t=>{
    const f=await fixture(t);f.archive.setStatus('one',previous);
    await f.native(result('blocked',{blockers:[blocker]}),{code:1});
    await assert.rejects(f.remove(),error=>error.statusCode===409&&error.message==='Session deletion blocked:\n[memory_provenance] memory:dependent: Session one');
    assert.equal(f.archive.status('one'),previous);assert.equal(existsSync(f.snapshot.info().path),true);
    assert.equal(f.archive.requests('one').length,1);assert.equal(existsSync(join(f.control,'sessions','one')),true);
    assert.deepEqual(await f.calls(),[['session','delete','one']]);
  });
});

test('a Native blocker from an existing deletion stage keeps deletion pending across restart',async t=>{
  const f=await fixture(t);await f.native(result('blocked',{pending:true,blockers:[blocker]}),{code:1});
  await assert.rejects(f.remove(),error=>error.statusCode===409);
  f.restart();assert.equal(f.archive.status('one'),'deleting');assert.equal(existsSync(f.snapshot.info().path),true);
  await f.native(result('deleted',{pending:true}),{remove:true});await f.remove();assert.equal(f.archive.status('one'),'deleted');
});

test('a failed Web purge remains unavailable across restart until an explicit already-absent retry',async t=>{
  const f=await fixture(t);f.archive.purgeSession=()=>{throw new Error('injected archive failure');};
  await assert.rejects(f.remove(),/injected archive failure/);
  assert.equal(f.archive.status('one'),'deleting');assert.equal(existsSync(join(f.control,'sessions','one')),false);
  f.restart();assert.equal(f.archive.status('one'),'deleting');
  assert.throws(()=>f.archive.requests('one'),error=>error.statusCode===410);
  await f.native(result('already_absent'));await f.remove();assert.equal(f.archive.status('one'),'deleted');
});

test('external Native removal still permits cleaning Web-owned data',async t=>{
  const f=await fixture(t);await rm(join(f.control,'sessions','one'),{recursive:true});await f.native(result('already_absent'));
  await f.remove();assert.equal(f.archive.status('one'),'deleted');assert.equal(existsSync(f.snapshot.info().path),false);
});

test('failure to start Native leaves an explicit retry without deleting any data',async t=>{
  const f=await fixture(t);await rename(f.binary,f.binary+'.saved');
  await assert.rejects(f.remove(),error=>error.code==='ENOENT');
  assert.equal(f.archive.status('one'),'deleting');assert.deepEqual(await f.calls(),[]);
  assert.equal(existsSync(f.snapshot.info().path),true);assert.equal(existsSync(join(f.control,'sessions','one')),true);
  f.restart();await rename(f.binary+'.saved',f.binary);await f.remove();assert.equal(f.archive.status('one'),'deleted');
});

test('malformed or failed Native responses never become successful deletion or restore active visibility',async t=>{
  const cases=[
    ['wrong Session',result('deleted',{session_id:'two'}),{},/invalid Session deletion response/],
    ['wrong schema',result('deleted',{schema_version:2}),{},/invalid Session deletion response/],
    ['missing pending',result('deleted',{pending:undefined}),{},/invalid Session deletion response/],
    ['bad blocker',result('blocked',{blockers:[{...blocker,reference:1}]}),{code:1},/Expected CLI text field/],
    ['blocked success exit',result('blocked',{blockers:[blocker]}),{},/inconsistent blocked/],
    ['empty blocked',result('blocked'),{code:1},/inconsistent blocked/],
    ['success with blockers',result('deleted',{blockers:[blocker]}),{},/did not confirm/],
    ['absent but staged',result('already_absent',{pending:true}),{},/did not confirm/],
    ['check result',result('eligible'),{},/did not confirm/],
    ['array status',result(['deleted']),{},/did not confirm/],
    ['malformed JSON',null,{stdout:'{',code:1},/JSON/],
    ['Native failure',null,{stdout:'',stderr:'native stream is corrupt',code:1},/native stream is corrupt/],
    ['failed success exit',result(),{stderr:'native staging failed',code:1},/native staging failed/]
  ];
  for(const [name,record,options,expected]of cases)await t.test(name,async t=>{
    const f=await fixture(t);await f.native(record,options);await assert.rejects(f.remove(),expected);
    assert.equal(f.archive.status('one'),'deleting');assert.equal(existsSync(f.snapshot.info().path),true);
    assert.equal(existsSync(join(f.control,'sessions','one')),true);
  });
});

test('an ancestor symlink cannot redirect Web configuration deletion or invoke Native',async t=>{
  const f=await fixture(t),display=f.archive.directory,original=join(f.root,'original-display'),unrelated=join(f.root,'unrelated-display');
  await rename(display,original);await cp(original,unrelated,{recursive:true});
  const external=f.snapshot.info().path.replace(display,unrelated);await writeFile(external,'unrelated configuration');
  await symlink(unrelated,display);
  await assert.rejects(f.remove(),/real directories and regular files/);
  assert.equal(await readFile(external,'utf8'),'unrelated configuration');
  assert.equal(await readFile(f.snapshot.info().path.replace(display,original),'utf8'),'private Session config');
  assert.equal(await readFile(join(f.control,'sessions','one','events.jsonl'),'utf8'),'one\n');
  assert.equal(f.archive.status('one'),'active');assert.deepEqual(await f.calls(),[]);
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
