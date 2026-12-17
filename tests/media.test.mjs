import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,realpath,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import multipart from '@fastify/multipart';
import Fastify from 'fastify';
import {MediaFiles} from '../dist/server/storage/media.js';
import {serveMedia} from '../dist/server/http/media.js';
import {Archive} from '../dist/server/storage/archive.js';
import {TurnDisplay} from '../dist/server/cli/turn-display.js';
import {historyFromExport} from '../dist/server/cli/session-history.js';
import {applyMediaSelection,mediaSettings} from '../dist/server/settings/media.js';
import {composerEdit} from '../dist/server/settings/composer.js';
import {uploadLimit,withImage} from '../dist/server/http/image-upload.js';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMwmdYEAAJOAU0NILKpAAAAAElFTkSuQmCC','base64');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const ref={artifact_id:'fixture-image',media_type:'image/png',size_bytes:png.length,blob_id:hash(png),name:'Picture.png'};
async function directory(t){const root=await realpath(await mkdtemp(join(tmpdir(),'echidna-media-test-')));t.after(()=>rm(root,{recursive:true,force:true}));return root;}

test('multipart admission uses the 25 MiB audio and 32 MiB image byte limits before native submission',async t=>{
  const app=Fastify();t.after(()=>app.close());let submitted=0;
  app.register(multipart,{throwFileSizeLimit:false,limits:{fileSize:uploadLimit,fieldSize:uploadLimit}});
  app.post('/api/message',async request=>{await withImage(request,async({image})=>{submitted++;assert.equal((await readFile(image.path)).length,image.kind==='audio'?25*1024*1024:uploadLimit);});return {ok:true};});
  for(const [kind,limit] of [['audio',25*1024*1024],['image',uploadLimit]]){
    for(const excess of [0,1]){
      const form=new FormData();form.append('session','fixture');form.append('text','Inspect this fixture.');
      form.append(kind,new Blob([Buffer.alloc(limit+excess)],{type:kind==='audio'?'audio/wav':'image/png'}),'fixture.'+(kind==='audio'?'wav':'png'));
      const request=new Request('http://localhost/api/message',{method:'POST',body:form});
      const before=submitted,response=await app.inject({method:'POST',url:'/api/message',headers:Object.fromEntries(request.headers),payload:Buffer.from(await request.arrayBuffer())});
      assert.equal(response.statusCode,excess?400:200,response.body);
      assert.equal(submitted,before+(excess?0:1));
      if(excess)assert.match(response.json().message,new RegExp(kind==='audio'?'25 MiB':'32 MiB'));
    }
  }
});

test('project media snapshots are content-addressed, track replacements and reject escaped paths',async t=>{
  const root=await directory(t),store=new MediaFiles();t.after(()=>store.close());
  await writeFile(join(root,'picture.png'),png);
  const read=source=>store.read('',root,'','session',source),first=await read('picture.png');
  assert.equal(first.hash,hash(png));assert.equal(first.type,'image/png');assert.deepEqual(await readFile(first.path),png);
  assert.equal((await read(join(root,'picture.png'))).path,first.path);
  await assert.rejects(read('../outside.png'),/inside this project/);
  await symlink(join(root,'picture.png'),join(root,'link.png'));await assert.rejects(read('link.png'),/real directories|ELOOP/);
  await writeFile(join(root,'not-image.png'),'password=private');await assert.rejects(read('not-image.png'),/supported image or audio/);
  const changed=Buffer.concat([png,Buffer.from('metadata')]);await writeFile(join(root,'picture.png'),changed);
  assert.notEqual((await read('picture.png')).hash,first.hash);assert.deepEqual(await readFile(first.path),png,'cached former bytes remain immutable');
});

test('native artifact reads coalesce, verify bytes and isolate Session references',async t=>{
  const root=await directory(t),binary=join(root,'native'),store=new MediaFiles();t.after(()=>store.close());
  await writeFile(binary,'#!'+process.execPath+'\n'+`
const fs=require('node:fs'),args=process.argv.slice(2);fs.appendFileSync('calls',args.join(' ')+'\\n');
if(args.includes('wrong-session')){console.error('Artifact is not in this Session.');process.exit(1);}
const ref=${JSON.stringify(ref)};const at=args.indexOf('--output');
if(at>=0){fs.writeFileSync(args[at+1],Buffer.from(${JSON.stringify(png.toString('base64'))},'base64'),{flag:'wx'});if(args.includes('bad-bytes'))fs.appendFileSync(args[at+1],'changed');}
console.log(JSON.stringify(ref));`,{mode:0o700});
  const read=session=>store.read(binary,root,'unused',session,'artifact:'+ref.artifact_id);
  const [one,two]=await Promise.all([read('one'),read('one')]);assert.equal(one.path,two.path);
  assert.equal((await readFile(join(root,'calls'),'utf8')).trim().split('\n').length,1,'one native export returns the reference and bytes');
  await assert.rejects(read('wrong-session'),/not in this Session/);
  await read('one');assert.equal((await readFile(join(root,'calls'),'utf8')).trim().split('\n').length,2);
  await assert.rejects(read('bad-bytes'),/do not match the Artifact/);
});

test('media HTTP serves full, conditional and byte range responses with immutable hash identity',async t=>{
  const root=await directory(t),path=join(root,'audio.wav');await writeFile(path,Buffer.from('0123456789'));
  const app=Fastify();t.after(()=>app.close());const file={path,bytes:10,type:'audio/wav',hash:hash(Buffer.from('0123456789')),name:'sample.wav'};
  app.get('/audio',(request,reply)=>serveMedia(request,reply,file,true));
  const all=await app.inject('/audio');assert.equal(all.statusCode,200);assert.equal(all.body,'0123456789');assert.match(all.headers['cache-control'],/immutable/);
  assert.equal((await app.inject({url:'/audio',headers:{'if-none-match':all.headers.etag}})).statusCode,304);
  for(const [range,body,content] of [['bytes=2-5','2345','bytes 2-5/10'],['bytes=-3','789','bytes 7-9/10'],['bytes=8-','89','bytes 8-9/10']]){
    const reply=await app.inject({url:'/audio',headers:{range}});assert.equal(reply.statusCode,206);assert.equal(reply.body,body);assert.equal(reply.headers['content-range'],content);
  }
  for(const range of ['bytes=20-','bytes=8-2','bytes=-0','bytes=0-1,4-5'])assert.equal((await app.inject({url:'/audio',headers:{range}})).statusCode,416);
  assert.equal((await app.inject({url:'/audio',headers:{range:'bytes=0-1','if-range':'"old"'}})).body,'0123456789');
});

test('live and restored media preserve references without binary payloads or duplicate cards',()=>{
  const display=new TurnDisplay();display.user('Look at this.','Picture.png');display.media('user',ref,null);
  display.tool('generate_image','call','started',null,'{}');display.result({role:'tool',name:'generate_image',call_id:'call',stage:'recorded',state:'succeeded',time:null,text:'{}',media:[ref]});display.media('tool',ref,'call');
  assert.equal(display.messages.at(-1).media.length,1);
  const restored=historyFromExport({transcript:[{kind:'text',role:'user',text:'Look at this.'},{kind:'image_artifact',role:'user',artifact_id:ref.artifact_id},
    {kind:'audio_artifact',role:'user',artifact_id:'audio-one'},
    {kind:'tool_result',result:{tool_name:'generate_image',call_id:'call',status:'succeeded',output:{media:[ref]}}}]});
  assert.equal(restored[0].image_artifact,ref.artifact_id);assert.equal(restored[0].audio_artifact,'audio-one');assert.deepEqual(restored.at(-1).media,[ref]);
  assert.ok(!JSON.stringify(display.messages).includes(png.toString('base64')));
});

test('media selection shares connection credentials while keeping primary model and explicit capabilities independent',()=>{
  const config={providers:{shared:{model:'text-model',capability_mapping:'text',api_key:'fake'}},capability_mappings:{text:{version:1,text_input:true},pictures:{version:1,image_generation:true}},agent_profiles:{main:{primary:'shared',vision_mode:'disabled'}}};
  const profile=config.agent_profiles.main,library=structuredClone(config);
  const edit=composerEdit({role:'image',provider:'shared',model:'picture-model',capability_mapping:'pictures',revision:'one',resourcesRevision:'one'});
  assert.equal(applyMediaSelection(config,profile,library,edit),true);assert.equal(config.providers.shared.model,'text-model');
  assert.deepEqual(mediaSettings(config,profile).image,{provider:'shared',model:'picture-model',capability_mapping:'pictures'});
  assert.throws(()=>applyMediaSelection(config,profile,library,{...edit,capability_mapping:'text'}),/explicit capability/);
  assert.equal(applyMediaSelection(config,profile,library,{role:'image',provider:null}),true);assert.equal(profile.media,undefined);
});

test('media choices expose catalog availability and distinguish local, shared and unsupported Hosted declarations',()=>{
  const config={providers:{api:{wire_api:'responses',model:'text',capability_mapping:'text',api_key:'fake'},
    subscription:{model:'sub',capability_mapping:'sub',codex_subscription:{account:'fixture'}}},
    capability_mappings:{text:{image_input:true},sub:{hosted_image_generation:true}},agent_profiles:{main:{primary:'api'}}};
  const profile=config.agent_profiles.main,library=structuredClone(config);
  const read=()=>mediaSettings(config,profile,library);
  assert.equal(read().hosted_image.availability,'undeclared','image input is not generation');
  assert.deepEqual(read().providers,[{id:'api',model:'text',effort:null,catalog:true,default_mappings:{image:null,speech:null,transcription:null}}]);
  assert.equal(read().image_route,'unavailable');
  library.capability_mappings.text.hosted_image_generation=true;
  assert.deepEqual(read().hosted_image,{model:null,available:false,availability:'shared'});
  assert.equal(read().image_route,'unavailable','a different shared text model declaration is not current capability');
  config.capability_mappings.text.hosted_image_generation=true;
  assert.equal(read().hosted_image.availability,'ready');assert.equal(read().hosted_image.available,true);
  assert.equal(read().image_route,'text_model','a separate hosted image model is not required');
  config.providers.api.wire_api='chat_completions';
  assert.equal(read().hosted_image.available,false);
  assert.equal(read().providers[0].id,'api','Chat credentials still support dedicated media endpoints');
  profile.primary='subscription';
  assert.equal(read().hosted_image.availability,'api_required');assert.equal(read().hosted_image.available,false);
  assert.equal(read().image_route,'unavailable');
  assert.throws(()=>applyMediaSelection(config,profile,library,{role:'hosted_image',model:'picture'}),/does not declare/);
  const edit={role:'hosted_image',model:'picture',revision:'local',resourcesRevision:'shared',useSharedCapabilities:true};
  assert.deepEqual(composerEdit(edit),edit);
  assert.throws(()=>composerEdit({...edit,useSharedCapabilities:'true'}),/shared capability/);
  assert.throws(()=>composerEdit({...edit,model:null}),/only be selected while enabling/);
});

test('Codex subscription images use only the current declaration and yield to dedicated images',()=>{
  const config={providers:{main:{wire_api:'responses',model:'selected',capability_mapping:'current',codex_subscription:{account:'fixture'}},
    api:{wire_api:'responses',model:'other',capability_mapping:'pictures',api_key:'fake'}},
    capability_mappings:{current:{image_input:true,hosted_image_generation:true},pictures:{image_edit:true}},
    agent_profiles:{main:{primary:'main',vision_mode:'disabled'}}};
  const profile=config.agent_profiles.main,library=structuredClone(config);
  const read=()=>mediaSettings(config,profile,library);
  assert.equal(read().image_route,'codex');
  assert.deepEqual(read().image_capabilities,{generation:true,editing:true});
  assert.deepEqual(read().providers.map(row=>row.id),['api']);
  assert.throws(()=>applyMediaSelection(config,profile,library,{role:'image',provider:'main',model:'other'}),/API provider/);
  assert.throws(()=>applyMediaSelection(config,profile,library,{role:'hosted_image',model:'override'}),/API-key/);
  applyMediaSelection(config,profile,library,{role:'image',provider:'api',model:'edit-model'});
  assert.equal(read().image_route,'dedicated');
  assert.deepEqual(read().image_capabilities,{generation:false,editing:true});
  applyMediaSelection(config,profile,library,{role:'image',provider:null});
  assert.equal(read().image_route,'codex');
  assert.equal(profile.vision_mode,'disabled');
  config.capability_mappings.current.image_input=false;
  assert.deepEqual(read().image_capabilities,{generation:true,editing:false});
  config.capability_mappings.current.hosted_image_generation=false;
  assert.equal(read().image_route,'unavailable');
  assert.equal(read().hosted_image.availability,'shared');
  config.providers.main.chatgpt_subscription=config.providers.main.codex_subscription;
  delete config.providers.main.codex_subscription;
  config.capability_mappings.current.hosted_image_generation=true;
  assert.equal(read().image_route,'unavailable');
});

test('dedicated image choices reuse compatible mappings, take priority, and reset to the text model without an old override',()=>{
  const config={providers:{api:{wire_api:'responses',model:'text-model',api_key:'fake',capability_mapping:'text'}},
    capability_mappings:{text:{hosted_image_generation:true},pictures:{image_generation:true,image_edit:true}},
    agent_profiles:{main:{primary:'api',media:{hosted_image_model:'mistaken-text-model',hosted_image_quality:'high'}}}};
  const profile=config.agent_profiles.main,library=structuredClone(config);
  assert.equal(mediaSettings(config,profile,library).providers[0].default_mappings.image,'pictures');
  const before=structuredClone(config);
  assert.throws(()=>applyMediaSelection(config,profile,library,{role:'image',provider:'api'}),/Choose a model/);
  assert.deepEqual(config,before,'never use the connection text model as the image model');
  applyMediaSelection(config,profile,library,{role:'image',provider:'api',model:'gpt-image-2.5-flare'});
  const thirdParty=mediaSettings(config,profile,library);
  assert.equal(thirdParty.image_route,'dedicated');assert.equal(thirdParty.image.capability_mapping,'pictures');
  assert.deepEqual(thirdParty.image_capabilities,{generation:true,editing:true});
  assert.equal(thirdParty.hosted_image.model,null);assert.equal(profile.media.hosted_image_quality,undefined);
  assert.equal(config.providers.api.model,'text-model');
  config.capability_mappings.pictures.image_generation=false;
  const editOnly=mediaSettings(config,profile,library);
  assert.equal(editOnly.image_route,'dedicated','an edit-only provider never falls back to Hosted');
  assert.deepEqual(editOnly.image_capabilities,{generation:false,editing:true},'uses the current local mapping rather than the shared copy');
  applyMediaSelection(config,profile,library,{role:'image',provider:null});
  assert.equal(mediaSettings(config,profile,library).image_route,'text_model');assert.equal(profile.media,undefined);
  config.capability_mappings.text.hosted_image_generation=false;
  assert.equal(mediaSettings(config,profile,library).image_route,'unavailable');
});

test('media defaults prefer the connection mapping and leave ambiguous mapping choices explicit',()=>{
  const config={providers:{api:{wire_api:'responses',model:'text',api_key:'fake',capability_mapping:'text'}},
    capability_mappings:{text:{},one:{image_generation:true},two:{image_generation:true}},agent_profiles:{main:{primary:'api'}}};
  const profile=config.agent_profiles.main;
  assert.equal(mediaSettings(config,profile).providers[0].default_mappings.image,null);
  assert.throws(()=>applyMediaSelection(config,profile,config,{role:'image',provider:'api',model:'picture'}),/Advanced/);
  config.capability_mappings.text.image_generation=true;
  assert.equal(mediaSettings(config,profile).providers[0].default_mappings.image,'text');
});

test('media observations retain failures and real usage; restored results do not invent token records',async t=>{
  const root=await directory(t),archive=new Archive(join(root,'private','display.sqlite3'));t.after(()=>archive.close());archive.session('one');
  archive.mediaOperation('one','call','generate_speech','started',{endpoint:'https://example.invalid/audio/speech',model:'voice',request:{input:'Hello'}},'2026-12-04T00:00:00Z');
  archive.mediaOperation('one','call','generate_speech','unknown',{error:'Connection ended after sending.'},'2026-12-04T00:00:01Z');
  assert.equal(archive.request('one','media:call').operation.phase,'unknown');assert.equal(archive.usages('one').length,0);
  archive.mediaOperation('one','failed','generate_image','started',{endpoint:'https://example.invalid/images',model:'image',request:{prompt:'fixture'}},'2026-12-04T00:00:02Z');
  archive.mediaOperation('one','failed','generate_image','failed',{error:'Invalid image bytes.',request_id:'actual-id',response:{usage:{output_tokens:9}}},'2026-12-04T00:00:03Z');
  const failed=archive.request('one','media:failed').operation;assert.equal(failed.phase,'failed');assert.equal(failed.request_id,'actual-id');assert.deepEqual(failed.response.usage,{output_tokens:9});
  const transcript=[{kind:'tool_result',result:{tool_name:'generate_image',call_id:'image-call',status:'succeeded',output:{request:{operation:'generate_image',model:'picture'},response:{usage:{input_tokens:12,output_tokens:34}},media:[ref]}}}];
  archive.restoreMedia('one',transcript);archive.restoreMedia('one',transcript);
  assert.equal(archive.mediaUsage('one').length,3);assert.deepEqual(archive.request('one','media:image-call').operation.response.usage,{input_tokens:12,output_tokens:34});
  assert.deepEqual(archive.usages('one'),[],'dedicated usage is not a fabricated model audit');
});

test('durable results repair incomplete operation caches without fabricating completion from a failed response',async t=>{
  const root=await directory(t),archive=new Archive(join(root,'private','display.sqlite3'));t.after(()=>archive.close());archive.session('one');
  const time='2026-12-04T01:02:03Z';
  for(const call of ['interrupted','failed'])archive.mediaOperation('one',call,'generate_image','started',{endpoint:'https://example.invalid/images',model:'picture',request:{prompt:'fixture'}},time);
  archive.mediaOperation('one','interrupted','generate_image','unknown',{error:'Connection closed before observing completion.'},time);
  const result=(call,status)=>({kind:'tool_result',result:{tool_name:'generate_image',call_id:call,status,output:{request:{operation:'generate_image',model:'picture'},response:{usage:{output_tokens:12}}}}});
  archive.restoreMedia('one',[result('interrupted','succeeded'),result('failed','failed')]);
  const recovered=archive.request('one','media:interrupted');assert.equal(recovered.state,'completed');assert.equal(recovered.time,time);
  assert.equal(recovered.operation.error,'Connection closed before observing completion.','the original observation remains available');
  assert.equal(recovered.operation.request_id,null,'no request ID was invented');
  assert.equal(recovered.operation.request.endpoint,'https://example.invalid/images','actual started fields survive the durable projection');
  const failed=archive.request('one','media:failed');assert.equal(failed.state,'failed');assert.deepEqual(failed.operation.response.usage,{output_tokens:12});
  const revisions=archive.requests('one').map(row=>row.detail_revision);archive.restoreMedia('one',[result('interrupted','succeeded'),result('failed','failed')]);
  assert.deepEqual(archive.requests('one').map(row=>row.detail_revision),revisions,'settled projections do not rewrite on every read');
});
