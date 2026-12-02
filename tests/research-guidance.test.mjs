import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {readFile,realpath,rename,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';
import test from 'node:test';
import {parse,stringify} from 'smol-toml';
import {startDemo,demoEvents} from '../dist/server/demo/project.js';
import {application} from '../dist/server/http/routes.js';
import {Archive} from '../dist/server/storage/archive.js';
import {Workbench} from '../dist/server/workbench.js';

const binary=process.env.ECHIDNA_BIN;

test('enabled Research instructions reach physical requests and editable sources apply only after native reload',
  {skip:!binary&&'Set ECHIDNA_BIN to exercise native Research guidance',timeout:60_000},async t=>{
  const requests=[];let discovered=false;
  const demo=await startDemo(binary,{events(wire,number){
    requests.push(wire);
    if(!wire.tools?.length)return demoEvents(wire,number);
    if(!discovered) {
      discovered=true;
      return [
        {type:'response.output_item.done',item:{type:'function_call',call_id:'research-edit-discovery',name:'tool_search',arguments:JSON.stringify({query:'apply_patch'})}},
        {type:'response.completed',response:{id:'research-'+number,usage:{input_tokens:400,output_tokens:10}}},
      ];
    }
    return [
      {type:'response.output_text.delta',delta:'Offline Research guidance observed.'},
      {type:'response.completed',response:{id:'research-'+number,usage:{input_tokens:400,output_tokens:10}}},
    ];
  }});
  const definition=join(demo.root,'research-agent');
  await promisify(execFile)(binary,['agent','init',definition,'--from','builtin-research','--id','research-fixture'],{cwd:demo.project});
  const manifest=parse(await readFile(join(definition,'agent.toml'),'utf8'));
  const slots={persona:manifest.instructions.persona_file,source:manifest.research.domain_prompt_files.source,
    mapping:manifest.research.phase_prompt_files.mapping,web:manifest.research.domain_prompt_files.web,
    hypothesis:manifest.research.phase_prompt_files.hypothesis};
  for(const [slot,path] of Object.entries(slots)) {
    const file=join(definition,path);
    await writeFile(file,(await readFile(file,'utf8'))+'\n\nRESEARCH_GUIDANCE_'+slot.toUpperCase()+'_V1\n');
  }
  const config=parse(await readFile(demo.config,'utf8'));config.agent_definition=definition;
  await writeFile(demo.config,stringify(config));
  const archive=new Archive(join(demo.root,'cache/display.sqlite3'));
  const workbench=new Workbench(binary,demo.project,demo.config,archive,true),app=application(workbench);
  t.after(async()=>{try{await app.close();await workbench.runtime.close();archive.close();}finally{await demo.close();}});
  await workbench.runtime.discover();const origin=await app.listen({host:'127.0.0.1',port:0});
  const get=async path=>{
    const response=await fetch(origin+path),body=await response.json();assert.equal(response.status,200,JSON.stringify(body));return body;
  };
  const send=async(path,body,method='POST')=>{
    const response=await fetch(origin+path,{method,headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    const result=await response.json();assert.equal(response.status,200,JSON.stringify(result));return result;
  };
  const wait=async()=>{
    for(let i=0;i<600;i++){const state=await get('/api/state');if(state.ready)return state;await delay(50);}
    throw new Error('Research fixture did not return to the native input boundary.');
  };
  // Open this explicitly configured Research definition; HTTP new Chat is neutral.
  await workbench.switch(null);const {session}=await get('/api/state');
  assert.equal(workbench.runtime.researchEnabled,true);
  const requestCount=requests.length,operatingPath='/api/guidance/operating?session='+session;
  const operating=await get(operatingPath);
  assert.match(operating.text,/Agent navigation/);
  assert.equal(requests.length,requestCount,'viewing the operating guide does not sample the model');
  assert.equal((await fetch(origin+'/api/guidance/operating?session=stale')).status,409);
  const writeGuide=await fetch(origin+'/api/guidance/operating',{method:'PUT',headers:{'content-type':'application/json'},
    body:JSON.stringify({session,text:'Replace the platform guide',revision:'none'})});
  assert.equal(writeGuide.status,409,'the existing source-write path rejects the non-document identifier');
  assert.deepEqual(await get(operatingPath),operating,'platform guidance cannot be replaced through source editing');
  const nativeManifest=await realpath(join(definition,'agent.toml'));
  const navigation=wire=>{
    const guide=wire.instructions;
    assert.match(guide,/Agent operating guide:/,'the fixed Host instructions name the authoring files and reload method');
    const record=guide.split('\n').find(line=>line.startsWith('{"agent":'));
    assert.ok(record,'the operating guide includes its structured native binding');
    return {text:guide,...JSON.parse(record)};
  };
  const sample=async text=>{
    const before=requests.length;await send('/api/message',{session,text});await wait();
    const physical=requests.slice(before).filter(wire=>wire.tools?.length);
    assert.ok(physical.length,'a physical primary request was received by the loopback Provider');
    for(const wire of physical) {
      const inputs=wire.input.filter(item=>item.role==='user').flatMap(item=>item.content??[])
        .filter(item=>item.type==='input_text').map(item=>item.text);
      assert.ok(inputs.includes(text),'the original user task remains unchanged');
      assert.ok(inputs.every(value=>!value.includes('Agent operating guide:')),'fixed Host guidance stays out of user history');
    }
    return physical;
  };
  const initial=await sample('Inspect the configured Research guidance.');
  assert.ok(initial[0].tools.some(tool=>tool.name==='tool_search'));
  assert.ok(initial.slice(1).some(wire=>wire.tools.some(tool=>tool.name==='apply_patch')),
    'native tool_search exposes the deferred editing tool in the next physical request');
  for(const wire of initial) {
    for(const marker of ['PERSONA','SOURCE','MAPPING'])assert.ok(wire.instructions.includes('RESEARCH_GUIDANCE_'+marker+'_V1'));
    for(const marker of ['WEB','HYPOTHESIS'])assert.ok(!wire.instructions.includes('RESEARCH_GUIDANCE_'+marker+'_V1'));
    assert.ok(wire.tools.some(tool=>tool.name==='read_file'));
    const guide=navigation(wire);
    assert.ok(guide.text.includes(operating.text),'the read-only view uses the actual request guide owner');
    assert.equal(guide.agent.session,session);
    assert.deepEqual(guide.agent.source,{kind:'local',manifest_path:nativeManifest});
    for(const path of Object.values(slots))assert.ok(guide.text.includes(await realpath(join(definition,path))));
    assert.match(guide.text,/\/agent reload/);
  }
  const catalog=await get('/api/guidance?session='+session);
  assert.equal(catalog.builtin,false);
  const edited=[];
  for(const [group,path] of [['persona',slots.persona],['domains',slots.source],['phases',slots.mapping]]) {
    const entry=catalog.documents.find(doc=>doc.group===group&&doc.path===path);assert.ok(entry);
    const endpoint='/api/guidance/'+entry.id,doc=await get(endpoint+'?session='+session);
    const text=doc.text.replaceAll('_V1','_V2');
    const saved=await send(endpoint,{session,text,revision:doc.revision},'PUT');
    assert.equal(saved.text,text);assert.equal(await readFile(join(definition,path),'utf8'),text);edited.push(path);
  }
  assert.equal(edited.length,3);
  const savedOnly=await sample('Check the loaded instructions before applying source changes.');
  for(const wire of savedOnly)for(const marker of ['PERSONA','SOURCE','MAPPING']) {
    assert.ok(wire.instructions.includes('RESEARCH_GUIDANCE_'+marker+'_V1'));
    assert.ok(!wire.instructions.includes('RESEARCH_GUIDANCE_'+marker+'_V2'));
  }
  const beforeReload=requests.length;await send('/api/message',{session,text:'/agent reload'});
  const reloaded=await wait();assert.equal(reloaded.session,session);assert.equal(requests.length,beforeReload,'reload is a native control, not a model request');
  const applied=await sample('Inspect the newly applied Research guidance.');
  for(const wire of applied)for(const marker of ['PERSONA','SOURCE','MAPPING']) {
    assert.ok(wire.instructions.includes('RESEARCH_GUIDANCE_'+marker+'_V2'));
    assert.ok(!wire.instructions.includes('RESEARCH_GUIDANCE_'+marker+'_V1'));
  }
  await send('/api/message',{session,text:'/domain web'});await wait();
  await send('/api/message',{session,text:'/phase hypothesis'});await wait();
  const selected=await sample('Inspect the selected Web and Hypothesis guidance.');
  for(const wire of selected) {
    for(const marker of ['WEB','HYPOTHESIS'])assert.ok(wire.instructions.includes('RESEARCH_GUIDANCE_'+marker+'_V1'));
    for(const marker of ['SOURCE','MAPPING'])assert.ok(!wire.instructions.includes('RESEARCH_GUIDANCE_'+marker+'_V2'));
    assert.ok(wire.instructions.includes('RESEARCH_GUIDANCE_PERSONA_V2'));
  }
  await send('/api/message',{session,text:'/domain source'});await wait();
  await send('/api/message',{session,text:'/phase mapping'});await wait();
  const missingManifest=nativeManifest+'.temporarily-missing';
  await rename(nativeManifest,missingManifest);
  try {
    const unavailable=await get(operatingPath);
    assert.match(unavailable.text,/ENOENT/,'the guide remains available when its authoring source is missing');
    const retained=await sample('Continue using the durable Session instructions without editing source files.');
    assert.equal((await get('/api/state')).session,session);
    for(const wire of retained) {
      for(const marker of ['PERSONA','SOURCE','MAPPING'])assert.ok(wire.instructions.includes('RESEARCH_GUIDANCE_'+marker+'_V2'));
      const guide=navigation(wire);
      assert.equal(guide.agent.session,session);
      assert.deepEqual(guide.agent.source,{kind:'local',manifest_path:nativeManifest});
      assert.match(guide.authoring.unavailable,/ENOENT/);
      assert.equal(guide.authoring.documents,undefined,'missing source files are not presented as an empty successful catalog');
    }
  } finally {await rename(missingManifest,nativeManifest);}
});
