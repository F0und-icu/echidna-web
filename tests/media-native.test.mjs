import assert from 'node:assert/strict';
import {EventEmitter,once} from 'node:events';
import {readFile,realpath,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {json} from 'node:stream/consumers';
import test from 'node:test';
import {parse,stringify} from 'smol-toml';
import {jsonCommand} from '../dist/server/cli/process.js';
import {startDemo,demoEvents} from '../dist/server/demo/project.js';
import {application} from '../dist/server/http/routes.js';
import {Archive} from '../dist/server/storage/archive.js';
import {Workbench} from '../dist/server/workbench.js';

const binary=process.env.ECHIDNA_BIN;
const options={skip:!binary&&'Set ECHIDNA_BIN for durable Native media recovery',timeout:60000};
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMwmdYEAAJOAU0NILKpAAAAAElFTkSuQmCC','base64');

test('an offline Codex Session applies dedicated images and restores the built-in route without changing vision',options,async t=>{
  const demo=await startDemo(binary);
  let archive,app;
  t.after(async()=>{try{await app?.close();}finally{archive?.close();await demo.close();}});
  const config=parse(await readFile(demo.config,'utf8'));
  const {api_key,...primary}=config.providers.primary;
  config.providers.codex={...primary,base_url:'https://chatgpt.com/backend-api/codex',capability_mapping:'subscription',
    codex_subscription:{account:'fixture',auth_store:join(await realpath(demo.root),'unused-store')}};
  config.capability_mappings.subscription={...config.capability_mappings.fixture,hosted_image_generation:true,structured_output:false};
  config.capability_mappings.fixture.image_edit=true;
  config.agent_profiles.default.primary='codex';
  config.agent_profiles.default.vision_mode='disabled';
  await writeFile(demo.config,stringify(config));
  archive=new Archive(join(demo.root,'live','display.sqlite3'));
  const bench=new Workbench(binary,demo.project,demo.config,archive,true);
  app=application(bench);
  const base=await app.listen({host:'127.0.0.1',port:0});
  await bench.switch(null);
  const session=bench.runtime.session;
  async function read(route) {
    const state=await fetch(base+'/api/state?messages=delta').then(r=>r.json());
    const doc=await fetch(base+'/api/composer?session='+session).then(r=>r.json());
    assert.equal(state.session,session);assert.equal(state.ready,true);
    assert.equal(state.media.image_route,route);assert.equal(doc.media.image_route,route);
    assert.equal(doc.provider,'codex');assert.equal(doc.vision.route,'disabled');
    assert.deepEqual(doc.media.image_capabilities,{generation:route==='codex',editing:true});
    return doc;
  }
  async function select({revision,resourcesRevision},choice){
    const response=await fetch(base+'/api/composer',{method:'PUT',headers:{'content-type':'application/json'},
      body:JSON.stringify({session,role:'image',revision,resourcesRevision,...choice})});
    const result=await response.json();assert.equal(response.status,200,result.error);
    assert.equal(result.update.status,'applied');
  }
  await select(await read('codex'),{provider:'primary',model:'picture',capability_mapping:'fixture'});
  await select(await read('dedicated'),{provider:null});
  await read('codex');
  assert.deepEqual(bench.state().requests,[]);
});

test('actual Native Session exports restore successful and failed media operations into a fresh cache',options,async t=>{
  const requests=[];
  let demo,live,bench,restored,interrupted;
  const media=createServer(async(req,res)=>{
    assert.equal(req.url,'/v1/images/generations');assert.equal(req.method,'POST');
    const request=await json(req);requests.push(request);
    const failed=request.prompt==='failed',bytes=failed?Buffer.from('not an image'):png;
    res.writeHead(200,{'Content-Type':'application/json','x-request-id':failed?'image-failed':'image-completed'}).end(JSON.stringify({
      created:1,output_format:'png',usage:{input_tokens:7,output_tokens:failed?3:11},
      data:[{b64_json:bytes.toString('base64'),revised_prompt:request.prompt}],
    }));
  });
  t.after(async()=>{
    try{await bench?.runtime.close();await bench?.mediaFiles.close();}
    finally{interrupted?.close();restored?.close();live?.close();await demo?.close();await new Promise(resolve=>{media.close(resolve);media.closeAllConnections();});}
  });
  media.listen(0,'127.0.0.1');await once(media,'listening');
  let operation='completed';
  demo=await startDemo(binary,{events(wire,n){
    if(!wire.tools?.length)return demoEvents(wire,n);
    const completed=wire.input.some(item=>item.type==='function_call_output'&&item.call_id==='media-'+operation);
    const event=completed?{type:'response.output_text.delta',delta:'The local media fixture finished.'}:
      {type:'response.output_item.done',item:{type:'function_call',call_id:'media-'+operation,name:'generate_image',
        arguments:JSON.stringify({prompt:operation,n:1,size:'1024x1024',quality:'low',output_format:'png'})}};
    return [event,{type:'response.completed',response:{id:'media-response-'+n,usage:{input_tokens:20,output_tokens:10}}}];
  }});
  const config=parse(await readFile(demo.config,'utf8'));
  delete config.agent_definition;
  config.providers.media={binding:'http_sse',wire_api:'responses',base_url:`http://127.0.0.1:${media.address().port}/v1`,
    model:'fixture-image',api_key:'offline-media-fixture',capability_mapping:'pictures',generation:1};
  config.capability_mappings.pictures={version:1,text_input:false,image_input:false,streaming:false,tool_call:false,
    structured_output:false,incremental_input:false,usage_reporting:true,context_window:272000,image_generation:true};
  config.agent_profiles.default.media={image_provider:'media'};
  await writeFile(demo.config,stringify(config));
  live=new Archive(join(demo.root,'live','display.sqlite3'));const notice=new EventEmitter();
  bench=new Workbench(binary,demo.project,demo.config,live,true,()=>notice.emit('change'));
  const ready=async()=>{
    const signal=AbortSignal.timeout(30000);
    while(!bench.runtime.ready){
      const state=bench.runtime.state();assert.equal(state.connected,true,JSON.stringify(state.messages));
      await once(notice,'change',{signal});
    }
  };
  await bench.switch(null);const session=bench.runtime.session;
  for(operation of ['completed','failed']){
    await bench.send(session,'Produce the '+operation+' media fixture.');await ready();
    assert.equal(bench.runtime.lastTurn,'completed');
  }
  const exported=await jsonCommand(binary,demo.project,bench.runtime.configuration.read().path,['session','export','--format','json',session]);
  assert.equal(exported.session_id,session);
  const results=exported.transcript.filter(item=>item.kind==='tool_result'&&item.result.tool_name==='generate_image').map(item=>item.result);
  assert.equal(results.length,2);assert.equal(requests.length,2);
  assert.deepEqual(results.map(result=>result.status),['succeeded','failed']);
  const image=results[0].output.media[0];
  const file=await bench.mediaFiles.read(binary,demo.project,demo.config,session,'artifact:'+image.artifact_id);
  assert.equal(file.hash,image.blob_id);
  assert.deepEqual(await readFile(file.path),png);
  restored=new Archive(join(demo.root,'restored','display.sqlite3'));
  restored.session(session);restored.restoreMedia(session,exported.transcript);
  assert.equal(restored.requests(session).length,2,'both actual durable ToolResults rebuild their Requests records');
  for(const [index,result] of results.entries()){
    const phase=index?'failed':'completed',detail=restored.request(session,'media:'+result.call_id);
    assert.equal(detail.state,phase);assert.equal(detail.operation.phase,phase);
    assert.deepEqual(result.output.request,{operation:'generate_image',endpoint:`http://127.0.0.1:${media.address().port}/v1/images/generations`,
      model:'fixture-image',request:requests[index]},'the durable wrapper describes the actual received request');
    assert.deepEqual(detail.operation.request,result.output.request);
    assert.deepEqual(detail.operation.response,result.output.response);
    assert.equal(detail.operation.request_id,'image-'+phase);
    assert.deepEqual(detail.operation.request,live.request(session,'media:'+result.call_id).operation.request,'live and restored request captures share one Native contract');
    assert.equal(detail.operation.response.usage.output_tokens,index?3:11);
    if(index){assert.match(detail.operation.error,/image/i);assert.equal(result.output.media,undefined);}
    else assert.equal(result.output.media.length,1);
  }
  assert.deepEqual(restored.usages(session),[],'restoring dedicated operation usage does not fabricate model audits');
  assert.ok(!JSON.stringify(exported.transcript).includes(png.toString('base64')),'durable transcript contains no image payload');
  const revisions=restored.requests(session).map(row=>row.detail_revision);
  restored.restoreMedia(session,exported.transcript);assert.deepEqual(restored.requests(session).map(row=>row.detail_revision),revisions);
  // Model a lost terminal display capture; the request and durable outcomes still come from the real CLI.
  interrupted=new Archive(join(demo.root,'interrupted','display.sqlite3'));interrupted.session(session);
  for(const result of results){
    interrupted.mediaOperation(session,result.call_id,'generate_image','started',result.output.request,'');
    interrupted.mediaOperation(session,result.call_id,'generate_image','unknown',{error:'Terminal display capture was lost.'},'');
  }
  interrupted.restoreMedia(session,exported.transcript);
  for(const [index,result] of results.entries()){
    const detail=interrupted.request(session,'media:'+result.call_id);
    assert.equal(detail.operation.phase,index?'failed':'completed','a real durable terminal result repairs the interrupted display cache');
    assert.deepEqual(detail.operation.response,result.output.response);
    assert.equal(detail.operation.request_id,result.output.request_id);
    if(index)assert.equal(detail.operation.error,result.output.error);
  }
  const settled=interrupted.requests(session).map(row=>row.detail_revision);
  interrupted.restoreMedia(session,exported.transcript);assert.deepEqual(interrupted.requests(session).map(row=>row.detail_revision),settled);
});
