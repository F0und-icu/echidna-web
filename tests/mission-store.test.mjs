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

test('model operation inspection reads the original ledger without opening a workspace or replaying a write',async t=>{
  const root=await mkdtemp(join(tmpdir(),'echidna-model-operation-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const read=id=>MissionStore.modelOperation(root,id);
  assert.equal(read('one').status,'not_recorded');
  const store=new MissionStore(join(root,'command','missions.sqlite3'));
  try {
    const request=JSON.stringify({action:'model.apply'});
    store.begin('one',request);
    assert.equal(read('one').status,'unconfirmed');
    const result={status:'applied',revision:'first'};
    store.finish('one',result);
    assert.deepEqual(read('one'),{operation_id:'one',status:'completed',result});
    store.begin('two',request);
    store.fail('two','Saved settings could not be confirmed.');
    assert.equal(read('two').error,'Saved settings could not be confirmed.');
    store.begin('other',JSON.stringify({action:'worker.settings'}));
    assert.equal(read('other').status,'not_recorded');
  } finally {store.close();}
  assert.equal(read('one').result.revision,'first');
  assert.equal(read('two').status,'recorded_error');
});

test('commander change pages isolate missions and resume after the last delivered fact',async t=>{
  const root=await mkdtemp(join(tmpdir(),'echidna-graph-changes-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const read=(mission,after)=>MissionStore.graphChanges(root,mission,after);
  const store=new MissionStore(join(root,'command','missions.sqlite3'));
  try {
    store.update('fixture','Two missions',{},data=>data.missions.push({id:'one'},{id:'two'}));
    for(let i=0;i<60;i++)store.update('review','Long private explanation',{mission:i%2?'one':'two',
      changes:[{kind:'accepted',item:String(i),report:'report-'+i}]},()=>{});
    store.update('housekeeping','No graph change',{},()=>{});
    const first=read('one',0),second=read('one',first.cursor);
    assert.equal(first.more,true);assert.equal(second.more,false);
    assert.equal(first.changes.length,25);assert.equal(second.changes.length,5);
    assert.deepEqual([...first.changes,...second.changes].map(row=>row.item),Array.from({length:30},(_,i)=>String(i*2+1)));
    assert.doesNotMatch(JSON.stringify(first),/Long private explanation/);
    assert.deepEqual(read('one',second.cursor).changes,[]);
    store.update('task.publish','Published two graph tasks',{changes:[
      {kind:'unlocked',item:'a'},{kind:'unlocked',item:'b'}
    ]},data=>data.items.push({id:'a',mission:'one'},{id:'b',mission:'two'}));
    assert.deepEqual(read('one',second.cursor).changes,[{kind:'unlocked',item:'a'}]);
    assert.deepEqual(read('two',second.cursor).changes,[{kind:'unlocked',item:'b'}]);
    assert.throws(()=>read('one',store.revision+1),/ahead/);
    assert.throws(()=>read('other',0),/Unknown mission/);
  } finally {store.close();}
  assert.equal(read('one',0).changes.length,25);
});
