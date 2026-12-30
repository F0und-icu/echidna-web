import assert from 'node:assert/strict';
import {appendFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';
import {HistoryCache} from '../dist/server/cli/history-cache.js';
import {Archive} from '../dist/server/storage/archive.js';

async function until(predicate) {for(let i=0;i<200;i++){if(predicate())return;await delay(10);}throw Error('Fixture did not reach its boundary.');}
function fixture(t,legacy=false) {
  const project=realpathSync(mkdtempSync(join(tmpdir(),'echidna-history-'))),control=join(project,legacy?'.cyber-agent':'.echidna');
  mkdirSync(control);writeFileSync(join(control,'project.toml'),'fixture');writeFileSync(join(control,'research.jsonl'),'');
  const add=id=>{const dir=join(control,'sessions',id);mkdirSync(dir,{recursive:true});writeFileSync(join(dir,'events.jsonl'),'initial\n');};
  for(const id of ['one','two','three','four','five','six','seven','eight','nine'])add(id);
  const binary=join(project,'cli'),config=join(project,'config.toml');writeFileSync(config,'');
  writeFileSync(binary,'#!'+process.execPath+'\n'+`
const fs=require('node:fs');
const session=process.argv.at(-1);
fs.appendFileSync('exports',session+'\\n');
async function main(){
  while(fs.existsSync('blocked'))await new Promise(resolve=>setTimeout(resolve,5));
  if(fs.existsSync('fail')){console.error('export fixture failure');process.exitCode=1;return;}
  console.log(JSON.stringify({session_id:fs.existsSync('wrong')?'wrong':session,
    transcript:[{kind:'text',role:'user',text:session}]}));
}
main();`,{mode:0o700});
  t.after(()=>rmSync(project,{recursive:true,force:true}));
  return {project,control,config,cache:new HistoryCache(binary,project),
    count:()=>existsSync(join(project,'exports'))?readFileSync(join(project,'exports'),'utf8').trim().split('\n').length:0,
    mark:name=>writeFileSync(join(project,name),''),clear:name=>rmSync(join(project,name)),
    append:id=>appendFileSync(join(control,'sessions',id,'events.jsonl'),'next\n')};
}

test('historical projections coalesce same-version exports, isolate callers, and invalidate both source streams',async t=>{
  const f=fixture(t);f.mark('blocked');
  const first=f.cache.read('one',f.config),second=f.cache.read('one',f.config);
  await until(()=>f.count()===1);f.clear('blocked');
  const [a,b]=await Promise.all([first,second]);assert.deepEqual(a,b);assert.notEqual(a,b);
  a[0].text='Live mutation';a.push({role:'system',text:'Live append'});
  assert.equal((await f.cache.read('one',f.config))[0].text,'one');assert.equal(f.count(),1);
  f.append('one');await f.cache.read('one',f.config);assert.equal(f.count(),2);
  appendFileSync(join(f.control,'research.jsonl'),'research\n');await f.cache.read('one',f.config);assert.equal(f.count(),3);
  const file=join(f.control,'sessions','one','events.jsonl');writeFileSync(file+'.next',readFileSync(file));renameSync(file+'.next',file);
  await f.cache.read('one',f.config);assert.equal(f.count(),4,'same-size replacement changes file identity');
  assert.equal((await f.cache.read('two',f.config))[0].text,'two');assert.equal(f.count(),5);
});

test('exports changed in flight are not cached; failures stay visible and only the next read tries again',async t=>{
  const f=fixture(t,true);f.mark('blocked');
  const pending=f.cache.read('one',f.config);await until(()=>f.count()===1);f.append('one');f.clear('blocked');
  await pending;await f.cache.read('one',f.config);assert.equal(f.count(),2);
  f.append('one');f.mark('fail');await assert.rejects(f.cache.read('one',f.config),/export fixture failure/);
  assert.equal(f.count(),3);f.clear('fail');await f.cache.read('one',f.config);assert.equal(f.count(),4);
  f.append('one');f.mark('wrong');await assert.rejects(f.cache.read('one',f.config),/different session/);f.clear('wrong');
  await f.cache.read('one',f.config);assert.equal(f.count(),6);
});

test('cache retains at most eight Session projections and validates source paths even on a hit',async t=>{
  const f=fixture(t);
  for(const id of ['one','two','three','four','five','six','seven','eight'])await f.cache.read(id,f.config);
  await f.cache.read('one',f.config);await f.cache.read('nine',f.config);await f.cache.read('two',f.config);
  assert.equal(f.count(),10,'the least recently viewed projection was evicted');
  const events=join(f.control,'sessions','two','events.jsonl');renameSync(events,events+'.real');symlinkSync(events+'.real',events);
  await assert.rejects(f.cache.read('two',f.config),/real directories and regular files/);
  assert.equal(f.count(),10,'invalid paths never invoke the CLI or reuse a projection');
});

test('persisted transcript survives cache recreation without unrelated directory invalidation',async t=>{
  const f=fixture(t),path=join(f.project,'display','display.sqlite3');
  let archive=new Archive(path);
  const cache=()=>new HistoryCache(join(f.project,'cli'),f.project,read=>read(archive));
  try {
    const first=cache();await first.read('one',f.config);assert.equal(f.count(),1);
    archive.close();archive=new Archive(path);
    const second=cache();
    mkdirSync(join(f.control,'unrelated-index'));
    assert.equal((await second.read('one',f.config))[0].text,'one');
    assert.equal(f.count(),1,'a cache/database reopen and unrelated control entry need no export');
    const view=await second.view('one',f.config);
    assert.equal((await second.view('one',f.config)).messages,view.messages,'HTTP readers reuse the immutable projection');
    const mutable=await second.read('one',f.config);mutable[0].text='A private live edit';
    assert.equal(view.messages[0].text,'one');
    f.append('one');await cache().read('one',f.config);assert.equal(f.count(),2);
    appendFileSync(join(f.project,'cli'),'\n');await cache().read('one',f.config);assert.equal(f.count(),3,'a changed native exporter invalidates the old projection');
    second.forget('one');await cache().read('one',f.config);assert.equal(f.count(),4);
    archive.purgeSession('one');
    await assert.rejects(cache().read('one',f.config),/permanently deleted/);
  } finally {archive.close();}
});

test('native restored transcripts are cached only across an unchanged observed source boundary',async t=>{
  const f=fixture(t),archive=new Archive(join(f.project,'display','display.sqlite3'));
  const cache=()=>new HistoryCache(join(f.project,'cli'),f.project,read=>read(archive));
  try {
    const current=cache(),version=current.sourceVersion('one');
    assert.equal(current.preview('one'),null);
    const transcript=[{kind:'text',role:'assistant',text:'Restored native result'}];
    current.remember('one',version,transcript);
    assert.equal(cache().preview('one')[0].text,'Restored native result');
    assert.equal((await cache().read('one',f.config))[0].text,'Restored native result');assert.equal(f.count(),0);
    f.append('one');current.remember('one',version,transcript);
    assert.equal(current.preview('one'),null);
    assert.equal(f.count(),0,'a missing or stale preview never launches session export');
    assert.equal((await cache().read('one',f.config))[0].text,'one');assert.equal(f.count(),1);
  } finally {archive.close();}
});
