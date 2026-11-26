import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {MissionStore} from '../dist/server/mission/store.js';

test('one coordinator owns a store; unconfirmed operation IDs survive reopening',async t=>{
  const root=await mkdtemp(join(tmpdir(),'echidna-mission-store-')),path=join(root,'mission.sqlite3');
  t.after(()=>rm(root,{recursive:true,force:true}));
  const store=new MissionStore(path);
  assert.throws(()=>new MissionStore(path),/Another command workspace/);
  assert.deepEqual(store.begin('dispatch','same command'),{reused:false});
  store.close();
  const reopened=new MissionStore(path);
  try {
    assert.throws(()=>reopened.begin('dispatch','same command'),/unconfirmed outcome/);
    assert.throws(()=>reopened.begin('dispatch','different command'),/another command/);
    reopened.finish('dispatch',{attempt:'recorded'});
    assert.deepEqual(reopened.begin('dispatch','same command'),{reused:true,result:{attempt:'recorded'}});
  } finally {reopened.close();}
});

test('bounded event pages preserve ordering and mission-filtered cursor coverage',async t=>{
  const root=await mkdtemp(join(tmpdir(),'echidna-mission-events-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const store=new MissionStore(join(root,'mission.sqlite3'));
  try {
    for(let i=0;i<240;i++)store.update('observed',String(i),{mission:i%2?'one':'two'},()=>{});
    const first=store.events(0,'one'),second=store.events(first.at(-1).sequence,'one');
    assert.equal(first.length,100);assert.equal(second.length,20);
    assert.deepEqual([...first,...second].map(e=>Number(e.text)),Array.from({length:120},(_,i)=>i*2+1));
    assert.equal(store.revision,240);
  } finally {store.close();}
});
