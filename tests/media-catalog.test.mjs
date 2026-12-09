import assert from 'node:assert/strict';
import test from 'node:test';
import {readModelCatalogs} from '../public/assets/conversation/model-options.js';

const provider=id=>({id,model:'text-default',effort:null,catalog:true});
const document=()=>({provider:'primary',providers:[provider('primary')],vision:{providers:[]},media:{
  providers:[provider('media'),provider('primary'),provider('__proto__'),{...provider('retained'),retained:true},{id:'manual',model:'manual',effort:null}],
  hosted_image:{model:null,available:true,availability:'ready'},
}});

test('media catalogs reuse eligible connections once and retain unclassified model IDs',async()=>{
  for(const role of ['image','speech','transcription']) {
    const calls=[],doc=document(),models=[{slug:'opaque-model',display_name:'An opaque candidate',input_modalities:['text']}];
    const result=await readModelCatalogs(doc,role,async id=>{calls.push(id);return models;});
    assert.deepEqual(calls,['media','primary','__proto__']);
    assert.deepEqual(result.catalogs.__proto__,models);
    assert.equal(result.pending.size,0);
  }
});

test('automatic text images never request a separate primary catalog',async()=>{
  for(const availability of ['ready','shared','undeclared','api_required']) {
    const doc=document(),calls=[];doc.media.providers=[provider('media')];doc.media.hosted_image.availability=availability;
    await readModelCatalogs(doc,'image',async id=>{calls.push(id);return [];});
    assert.deepEqual(calls,['media']);
  }
});

test('media catalogs report partial errors and publish other connections before a slow one',async()=>{
  const doc=document();let release;const pending=new Promise(resolve=>{release=resolve;}),updates=[];
  const result=readModelCatalogs(doc,'image',async id=>{
    if(id==='primary')throw new Error('Offline catalog failed');
    if(id==='__proto__')await pending;
    return [{slug:id,display_name:id}];
  },state=>updates.push({pending:[...state.pending],catalogs:{...state.catalogs},errors:{...state.errors}}));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(updates.at(-1).errors.primary,'Offline catalog failed');
  assert.ok(updates.at(-1).catalogs.media);assert.deepEqual(updates.at(-1).pending,['__proto__']);
  release();const complete=await result;assert.equal(complete.pending.size,0);assert.equal(Object.hasOwn(complete.catalogs,'primary'),false);
});
