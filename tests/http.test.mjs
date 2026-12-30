import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {chmod, cp, mkdir, readFile, realpath, stat, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {json} from 'node:stream/consumers';
import {dirname, join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';
import {Archive} from '../dist/server/storage/archive.js';
import {CHECK_TASK, CORE, demoEvents, IMAGE_ANSWER, startDemo} from '../dist/server/demo/project.js';
import {application} from '../dist/server/http/routes.js';
import {Workbench} from '../dist/server/workbench.js';
import {MODEL_CONTEXT_MARKER} from '../dist/server/settings/model-context.js';

const binary = process.env.ECHIDNA_BIN;
const options = {skip:!binary && 'Set ECHIDNA_BIN to exercise the real CLI', timeout:60_000};
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMwmdYEAAJOAU0NILKpAAAAAElFTkSuQmCC','base64');

async function fixture(t, demoOptions) {
  const wireRequests=[];
  const demo = await startDemo(binary,{models:['fixture-text','fixture-alt','edited-model','fixture-photo','photo-revised',
    'text-revised','next-text','next-vision','model-a','model-b','new-default-model'].map(id=>({id})),
    events(wire,number){wireRequests.push(wire);return (demoOptions?.events??demoEvents)(wire,number);}});
  let archive, workbench, app, base;
  async function start(config) {
    archive = new Archive(join(demo.root, 'cache', 'display.sqlite3'));
    workbench = new Workbench(binary, demo.project, config, archive, true);
    app = application(workbench);
    await workbench.runtime.discover();
    base = await app.listen({host:'127.0.0.1',port:0});
  }
  async function stop() {
    await app.close();
    await workbench.runtime.close();
    archive.close();
  }
  await start(demo.config);
  t.after(async () => { try { await stop(); } finally { await demo.close(); } });
  const get = (path, init) => fetch(base + path, init);
  const send = (path, body, method = 'POST', headers = {}) => get(path, {
    method, headers:{'content-type':'application/json', ...headers}, body:JSON.stringify(body)
  });
  const state = async () => (await get('/api/state')).json();
  const wait = async () => {
    for (let i = 0; i < 900; i++) {
      const latest = await state();
      if (latest.ready) return latest;
      await delay(50);
    }
    throw new Error('CLI did not return to the task input.');
  };
  const open = async (id = null) => {
    // These fixtures explicitly exercise a configured shared definition, like demo startup.
    if(id===null&&demoOptions?.configuredDefinition){
      // Seed configured history independently of whichever Chat currently owns the foreground.
      const seed=new Workbench(binary,demo.project,workbench.runtime.config,archive,true,undefined,workbench.runtime.history);
      try{await seed.switch(null);id=seed.runtime.session;}finally{await seed.runtime.close();}
    }
    const res = await send('/api/session', {id});
    assert.equal(res.status, 200, await res.text());
    return (await state()).session;
  };
  const upload = (session, text, image = png, origin = true) => {
    const form = new FormData();
    form.append('session',session);
    form.append('text',text);
    form.append('image',new Blob([image], {type:'image/png'}),'现场笔记.png');
    return get('/api/message',{method:'POST',headers:origin ? {Origin:base} : {}, body:form});
  };
  const restart = async config => { await stop(); await start(config); };
  return {base,get,send,state,wait,open,upload,demo,restart,wireRequests,workbench};
}

test('Chat Completions uses an explicit deployment ID, full messages, paired tools and image observations',options,async t=>{
  const {get,send,open,upload,wait,demo}=await fixture(t);
  const requests=[];
  const catalog=createServer(async(req,res)=>{
    if(req.url!=='/v1/chat/completions'){res.writeHead(404).end();return;}
    const wire=await json(req),messages=wire.messages;
    requests.push(wire);
    const last=messages.at(-1);
    let delta;
    if(!wire.tools){
      const input=messages.filter(item=>item.role==='user').map(item=>({content:[{text:item.content}]}));
      delta={content:demoEvents({input},requests.length)[0].delta};
    }else if(last.role==='tool')delta={content:'The notes are ready.'};
    else if(Array.isArray(last.content))delta={content:IMAGE_ANSWER};
    else delta={reasoning_content:'Check the draft.',tool_calls:[{index:0,id:'read-notes',type:'function',
      function:{name:'read_file',arguments:JSON.stringify({path:'field-notes.md'})}}]};
    const frame={object:'chat.completion.chunk',choices:[{index:0,delta,finish_reason:delta.tool_calls?'tool_calls':'stop'}],
      usage:{prompt_tokens:130,prompt_cache_hit_tokens:70,completion_tokens:15}};
    res.writeHead(200,{'content-type':'text/event-stream'}).end('data: '+JSON.stringify(frame)+'\n\ndata: [DONE]\n\n');
  });
  await new Promise(resolve=>catalog.listen(0,'127.0.0.1',resolve));
  t.after(()=>catalog.close());
  const session=await open();
  const shared=await(await get('/api/settings?scope=resources&session='+session)).json();
  const entry=['providers','custom'];
  const saved=await send('/api/settings',{session,scope:'resources',revision:shared.revision,changes:[
    {path:entry,value:{}},...Object.entries({wire_api:'chat_completions',base_url:'http://127.0.0.1:'+catalog.address().port+'/v1',
      model:'preset',api_key:'local-fixture-only',capability_mapping:'fixture'}).map(([field,value])=>({path:[...entry,field],value}))]},'PUT');
  assert.ok(saved.ok,await saved.text());
  const {revision,resourcesRevision,providers}=await(await get('/api/composer?session='+session)).json();
  assert.ok(providers.find(item=>item.id==='custom').manual);
  const edit={session,revision,resourcesRevision,provider:'custom',model:'team/field-editor-v2',effort:null};
  assert.equal((await send('/api/composer',edit,'PUT')).status,400,'unavailable catalogs do not authorize a different selection');
  const selected=await send('/api/composer',{...edit,manual:true},'PUT');
  assert.ok(selected.ok,await selected.text());
  assert.equal((await send('/api/message',{session,text:'Summarize the field notes.'})).status,200);
  const first=await wait();
  assert.equal(first.usage.length,2,JSON.stringify(first.messages.slice(-4)));
  assert.ok(first.requests.every(r=>r.role==='primary'));
  assert.ok(first.usage.every(u=>first.requests.some(r=>r.id===u.request_id)));
  assert.ok(first.usage.every(row=>row.cached_input_tokens===70&&row.output_tokens===15));
  assert.ok(first.messages.some(row=>row.text==='The notes are ready.'));
  const follow=requests.at(-1).messages;
  assert.equal(follow.at(-2).tool_calls[0].id,'read-notes');
  assert.equal(follow.at(-2).reasoning_content,'Check the draft.');
  assert.equal(follow.at(-1).tool_call_id,'read-notes');
  assert.equal(JSON.parse(follow.at(-1).content).status,'succeeded');
  assert.ok((await upload(session,'Describe this picture.')).ok);
  const second=await wait();
  assert.ok(second.messages.some(row=>row.text===IMAGE_ANSWER),JSON.stringify(second.messages.slice(-4)));
  assert.ok(requests.every(wire=>wire.model===edit.model&&wire.stream&&wire.stream_options.include_usage));
  assert.ok(JSON.stringify(requests.at(-1).messages).includes('data:image/png;base64,'));
  const bodies=await Promise.all(second.requests.map(async row=>JSON.parse((await(await get('/api/request?id='+row.id)).json()).body)));
  assert.ok(bodies.every(body=>Array.isArray(body.messages)&&!body.input));
  assert.ok(bodies.some(body=>JSON.stringify(body).includes('image_url')));
  assert.ok(!JSON.stringify(bodies).includes(png.toString('base64')));
  assert.equal((await(await get('/api/usage/tasks?session='+session)).json()).tasks[0].audit_ids.length,second.usage.length);
});

test('the model picker reuses only completed native catalogs for the requested role',options,async t=>{
  const {open,get,wireRequests}=await fixture(t);
  const session=await open(),menu='/api/composer?session='+session;
  assert.deepEqual((await (await get(menu+'&catalogs=text')).json()).catalogs,{});
  const models=await get('/api/models?session='+session+'&provider=primary');
  assert.equal(models.status,200);
  const listed=await models.json();
  assert.ok(listed.length);
  assert.deepEqual((await (await get(menu+'&catalogs=text')).json()).catalogs,{primary:listed});
  assert.deepEqual((await (await get(menu+'&catalogs=vision')).json()).catalogs,{primary:listed});
  assert.equal((await (await get(menu)).json()).catalogs,undefined);
  assert.equal((await get(menu+'&catalogs=unknown')).status,400);
  assert.equal(wireRequests.length,0);
});

test('returning Chats acknowledge the retained display in one response and evict only the oldest idle peer',options,async t=>{
  const {state,open,send,get,wait,wireRequests}=await fixture(t);
  const snapshot=async()=> (await get('/api/state?messages=delta')).json();
  const visit=async ({session,conversation},reports)=>{
    const res=await send('/api/session',{id:session,messages:'delta',cursor:conversation.id,after:String(conversation.stable),reports});
    const result=await res.json();
    assert.equal(res.status,200,result.error);
    assert.equal(result.session,session);assert.ok(result.connected&&result.ready);
    return result;
  };
  const a=await open();
  assert.ok((await send('/api/message',{session:a,text:'Check the notes.'})).ok);
  await wait();
  const first=await snapshot();
  assert.ok(first.conversation.stable>0);
  await open();const second=await snapshot();
  for(let i=0;i<6;i++)await open();
  const selected=(await state()).session;
  assert.equal((await send('/api/session',{id:a,messages:'delta',cursor:first.conversation.id,after:String(first.messages.length+1)})).status,400);
  assert.equal((await send('/api/session',{id:a,revision:'stale'})).status,409);
  assert.equal((await send('/api/session',{id:'not-in-session-history'})).status,400);
  assert.equal((await state()).session,selected,'a rejected switch leaves the foreground and idle peers alone');
  const again=await visit(first);
  assert.equal(again.conversation.id,first.conversation.id);
  assert.equal(again.conversation.start,first.messages.length);
  assert.deepEqual(again.messages,[]);
  assert.deepEqual(again.requests,first.requests);
  assert.ok(again.sessions.every(item=>!item.background),'ordinary idle visits do not produce completion badges');
  await open(selected);
  const retained=await visit(first,first.reportRevision);
  assert.ok(retained.reportsUnchanged);
  assert.ok(!('requests' in retained));
  assert.deepEqual(retained.messages,[]);
  await open();
  assert.equal((await visit(first)).conversation.id,first.conversation.id,'the recent Chat remains warm');
  assert.notEqual((await visit(second)).conversation.id,second.conversation.id,'the least recently used idle Chat resumed');
  const saved=await get('/api/session/preview?session='+second.session);
  assert.equal(saved.status,200);
  const preview=await saved.json();
  assert.equal(preview.session,second.session);
  assert.ok(Array.isArray(preview.messages),'native resume primed the versioned transcript cache');
  assert.equal((await get('/api/session/preview?session=not-in-session-history')).status,400);
  assert.equal(wireRequests.length,first.requests.length);
  assert.equal((await send('/api/session',{id:a,messages:'delta',cursor:'bad',after:'-1'})).status,400);
  assert.equal((await state()).session,second.session,'invalid input did not change the selection');
  assert.equal((await send('/api/session/lifecycle',{id:a,action:'archive'})).status,200);
  assert.equal((await get('/api/session/preview?session='+a)).status,400);
  assert.equal((await send('/api/session',{id:a})).status,409,'an archived peer cannot be reused');
});

test('a model save survives navigating away before the new configuration is published',options,async t=>{
  const {workbench,open,state,send,get,wireRequests}=await fixture(t);
  const session=await open(),file=workbench.runtime.configuration;
  const original=await (await get('/api/composer?session='+session)).json();
  const entered=Promise.withResolvers(),release=Promise.withResolvers(),save=file.save.bind(file);
  t.mock.method(file,'save',async(...args)=>{
    entered.resolve();
    await release.promise;
    return save(...args);
  });
  const pending=send('/api/composer',{session,revision:original.revision,resourcesRevision:original.resourcesRevision,
    role:'text',provider:'primary',model:'next-text',effort:null},'PUT');
  let next;
  try {
    await entered.promise;
    next=await open();
    assert.equal((await state()).sessions.find(row=>row.id===session).background,'running');
  } finally {release.resolve();}
  const response=await pending;
  assert.equal(response.status,200);
  assert.equal((await response.json()).update.status,'applied');
  const foreground=await state();
  assert.equal(foreground.session,next);
  assert.equal(foreground.composer.model,original.current.model);
  await open(session);
  assert.equal((await state()).composer.model,'next-text');
  assert.equal(wireRequests.length,0);
});

test('two running Chats switch without replay and keep separate messages, configuration and usage', options, async t => {
  const first=Promise.withResolvers(),second=Promise.withResolvers(),release=Promise.withResolvers();
  t.after(()=>release.resolve());
  const {state,send,open,get,wait,wireRequests}=await fixture(t,{async events(wire,index){
    if(index<=2){
      (index===1?first:second).resolve();
      await release.promise;
    }
    return demoEvents(wire,index);
  }});
  const idle=await open(),a=await open();
  assert.equal((await send('/api/message',{session:a,text:'Read the first draft.'})).status,200);
  await first.promise;
  const original=(await state()).requests[0].id;
  const settings=await (await get('/api/composer?session='+a)).json();
  const edit=await send('/api/composer',{session:a,revision:settings.revision,resourcesRevision:settings.resourcesRevision,
    role:'text',provider:'primary',model:'next-text',effort:null},'PUT');
  assert.equal(edit.status,200,await edit.text());
  const b=await open();
  assert.notEqual(a,b);
  assert.equal((await state()).sessions.find(row=>row.id===a).background,'running');
  assert.equal((await send('/api/session/lifecycle',{id:a,action:'archive'})).status,409);
  assert.equal((await send('/api/session/lifecycle',{id:a,action:'delete',confirm:a})).status,409);
  assert.equal((await send('/api/message',{session:a,text:'stale tab'})).status,409);
  assert.equal((await send('/api/session/stop',{session:a})).status,409);
  assert.equal((await send('/api/message',{session:b,text:'Read the second draft.'})).status,200);
  await second.promise;
  const busy=await state();
  const blocked=await send('/api/project/reset',{project:busy.project,confirm:'reset',token:busy.resetToken});
  assert.equal(blocked.status,409);
  const deleted=await send('/api/session/lifecycle',{id:idle,action:'delete',confirm:idle});
  assert.equal(deleted.status,200,await deleted.text());
  assert.equal((await state()).session,b);
  await open(a);
  const again=await state();
  assert.equal(again.ready,false);assert.equal(again.requests[0].id,original);
  assert.equal(again.queuedComposer.current.model,'next-text');
  assert.equal(again.sessions.find(row=>row.id===b).background,'running');
  assert.equal(again.messages.some(row=>row.text?.includes('second draft')),false);
  const backgroundReload=await send('/api/agent/reload',{session:b});
  assert.equal(backgroundReload.status,200,await backgroundReload.text());
  assert.equal((await(await get('/api/agent/reload?session='+b)).json()).status,'queued');
  assert.equal((await state()).agentReload,null,'native reload stays with its calling Session');
  await open(b);
  release.resolve();
  const bDone=await wait();
  assert.equal(bDone.session,b);assert.equal(bDone.composer.model,'fixture-text');
  assert.equal(bDone.usage.length,2);
  for(let i=0;i<150&&(await state()).sessions.find(row=>row.id===a).background==='running';i++)await delay(50);
  assert.equal((await state()).sessions.find(row=>row.id===a).background,'done');
  await open(a);
  const aDone=await wait();
  assert.equal(aDone.composer.model,'next-text');assert.equal(aDone.usage.length,2);
  assert.equal(aDone.requests.length,2);assert.equal(bDone.requests.length,2);
  for(const chat of [aDone,bDone])assert.deepEqual(chat.usage.map(u=>u.request_id).sort(),chat.requests.map(r=>r.id).sort());
  assert.ok(aDone.requests.every(request=>!bDone.requests.some(other=>other.id===request.id)));
  assert.equal(wireRequests.length,4);
});

test('switching back to a running Chat releases an idle peer with saved reopen-only settings',options,async t=>{
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  t.after(()=>release.resolve());
  const {get,open,send,state,wait}=await fixture(t,{async events(wire,index){
    if(index===1){entered.resolve();await release.promise;}
    return demoEvents(wire,index);
  }});
  const b=await open(),a=await open();
  assert.equal((await send('/api/message',{session:a,text:'Keep working.'})).status,200);
  await entered.promise;
  assert.equal(await open(b),b,'open a historical Chat while the other driver runs');
  const settings=async()=> (await get('/api/settings?session='+b)).json();
  const saved=await send('/api/settings',{session:b,revision:(await settings()).revision,
    changes:[{path:['runtime','context_budget','pressure_bps'],value:8100}]},'PUT');
  assert.equal((await saved.json()).pendingReopen,true);
  await open(a);
  assert.equal((await state()).sessions.find(row=>row.id===b).background,undefined);
  release.resolve();
  await wait();
  await open(b);
  assert.equal((await settings()).pendingReopen,false);
  assert.equal((await state()).requests.length,0);
});

test('a running job survives deletion of other Chats and still belongs to its original Session',options,async t=>{
  let handle;
  const outcomes=[];
  const {demo,open,send,state,wait,wireRequests}=await fixture(t,{configuredDefinition:true,events(wire,number){
    const events=demoEvents(wire,number);
    const call=events.find(event=>event.type==='response.output_item.done');
    if(call){
      const name=handle?'stop_job':'start_job';
      Object.assign(call.item,{name,call_id:name,arguments:JSON.stringify(handle?{job_id:handle}:{argv:['/bin/sleep','60']})});
    }else if(wire.tools?.length){
      const result=JSON.parse(wire.input.findLast(item=>item.type==='function_call_output').output);
      outcomes.push(result.status);
      if(!handle)handle=result.output.job_id;
    }
    return events;
  }});
  const manifest=join(demo.root,'writer','agent.toml');
  await writeFile(manifest,await readFile(manifest,'utf8')+'start_job = "direct"\nstop_job = "direct"\n');
  const session=await open();
  assert.equal((await send('/api/message',{session,text:'Start the background job.'})).status,200);
  await wait();
  assert.ok(handle);
  assert.equal((await send('/api/session',{id:null})).status,200);
  const other=await state();
  assert.notEqual(other.session,session);
  assert.equal(other.sessions.find(row=>row.id===session).background,'jobs');
  const reset=await send('/api/project/reset',{project:other.project,confirm:'reset',token:other.resetToken});
  assert.equal(reset.status,409);
  assert.match((await reset.json()).error,/Jobs\/PTYs/);
  assert.equal((await state()).session,other.session);
  const remove=id=>send('/api/session/lifecycle',{id,action:'delete',confirm:id});
  const blocked=await remove(session);
  assert.equal(blocked.status,409);
  assert.match((await blocked.json()).error,/Jobs\/PTYs/);
  assert.equal((await state()).sessions.find(row=>row.id===session).status,'active');
  const deleted=await remove(other.session);
  assert.equal(deleted.status,200,await deleted.text());
  const cleared=await state();
  assert.equal(cleared.session,null);
  assert.equal(cleared.sessions.find(row=>row.id===session).background,'jobs');
  assert.equal((await send('/api/session',{id:other.session})).status,410);
  const parked=await open();
  await open(session);
  const removed=await remove(parked);
  assert.equal(removed.status,200,await removed.text());
  assert.equal((await state()).session,session);
  assert.equal((await send('/api/session',{id:parked})).status,410);
  assert.equal((await send('/api/message',{session,text:'Stop that job.'})).status,200);
  await wait();
  assert.deepEqual(outcomes,['succeeded','succeeded']);
  assert.equal(wireRequests.length,6);
  await open();
  assert.equal((await state()).sessions.find(row=>row.id===session).background,undefined);
});

test('project reset clears Chat, Command Map, memory and usage across restart without changing working files or credentials',options,async t=>{
  const {demo,state,open,send,get,wait,restart,workbench,wireRequests}=await fixture(t);
  const root=workbench.archive.directory,credentials=join(root,'subscriptions','fixture');
  await mkdir(dirname(credentials));await writeFile(credentials,'keep');
  const config=await readFile(demo.config),notes=await readFile(join(demo.project,'field-notes.md'));
  const first=await open();
  assert.equal((await send('/api/message',{session:first,text:'Review these notes.'})).status,200);
  const before=await wait();
  assert.ok(before.requests.length&&before.usage.length);
  assert.equal((await send('/api/session/lifecycle',{id:first,action:'archive'})).status,200);
  const second=await open();
  const reset=(token=before.resetToken)=>send('/api/project/reset',{project:before.project,confirm:'reset',token});
  assert.equal((await send('/api/project/reset',{project:'another',confirm:'reset'})).status,400);
  assert.equal((await send('/api/project/reset',{project:before.project})).status,400);
  assert.equal((await send('/api/project/reset',{project:before.project,confirm:'reset'})).status,409);
  assert.equal((await reset(randomUUID())).status,409);
  const command=async body=>{
    const response=await send('/api/missions/command',{operation_id:randomUUID(),...body});
    const result=await response.json();assert.equal(response.status,200,JSON.stringify(result));return result;
  };
  const mission=await command({action:'mission.create',title:'Notes',goal:'Review the notes.',acceptance:['Review completed']});
  const board=async()=> (await get('/api/missions')).json();
  const blocked=await reset();
  assert.equal(blocked.status,409);assert.match((await blocked.json()).error,/Pause active missions/);
  assert.equal((await state()).session,second);
  await command({action:'mission.pause',mission:mission.id});
  for(let n=0;n<350&&!(await board()).workers[0].ready;n++)await delay(40);
  const worker=(await board()).workers[0];
  assert.ok(worker.ready);
  assert.equal((await (await get('/api/knowledge')).json()).missions[0].id,mission.id);
  const requests=wireRequests.length;
  const pair=await Promise.all([reset(),reset()]);
  assert.deepEqual(pair.map(r=>r.status).sort(),[200,409]);
  const response=pair.find(r=>r.status===200);
  assert.equal(response.status,200,await response.text());
  assert.equal(wireRequests.length,requests);
  const check=async()=>{
    const current=await state(),map=await board();
    assert.equal(current.session,null);assert.equal(current.connected,false);
    for(const key of ['sessions','messages','requests','usage'])assert.deepEqual(current[key],[]);
    for(const key of ['missions','workers','items','attempts','reports','inbox'])assert.deepEqual(map[key],[]);
    const knowledge=await (await get('/api/knowledge')).json();
    for(const key of ['missions','tasks','nodes','edges'])assert.deepEqual(knowledge[key],[]);
    assert.equal((await send('/api/session',{id:first})).status,400);
    assert.equal((await send('/api/session',{id:second})).status,400);
    assert.equal((await get('/api/request?id='+before.requests[0].id)).status,404);
    await assert.rejects(stat(worker.project),{code:'ENOENT'});
    await assert.rejects(stat(join(demo.project,'.echidna','memory','core.md')),{code:'ENOENT'});
    assert.deepEqual(await readFile(demo.config),config);
    assert.deepEqual(await readFile(join(demo.project,'field-notes.md')),notes);
    assert.equal(await readFile(credentials,'utf8'),'keep');
  };
  await check();
  const resetToken=(await state()).resetToken;
  assert.notEqual(resetToken,before.resetToken);
  assert.equal((await reset()).status,409);
  await restart(demo.config);await check();
  const fresh=await open();
  assert.equal((await reset(resetToken)).status,409);
  assert.equal((await state()).session,fresh);
  assert.equal((await send('/api/message',{session:fresh,text:'Review the notes again.'})).status,200);
  const after=await wait();
  assert.equal(after.sessions.length,1);assert.equal(after.session,fresh);assert.ok(after.usage.length);
});

test('a failed Web cleanup reports that native reset already ran and requires fresh confirmation',options,async t=>{
  const {demo,open,state,send,workbench}=await fixture(t);
  const id=await open();
  const reset=({project,resetToken})=>send('/api/project/reset',{project,confirm:'reset',token:resetToken});
  t.mock.method(workbench.archive,'clearProject',()=>{throw new Error('display busy');},{times:1});
  const before=await state(),failed=await reset(before);
  assert.equal(failed.status,500);
  assert.match((await failed.json()).error,/Native history was cleared.*display busy/);
  await assert.rejects(stat(join(demo.project,'.echidna','sessions',id)),{code:'ENOENT'});
  assert.equal((await reset(before)).status,409);
  const retry=await reset(await state());
  assert.equal(retry.status,200,await retry.text());
  assert.deepEqual((await state()).sessions,[]);
});

test('stop only interrupts the selected Chat and leaves its peer running',options,async t=>{
  const first=Promise.withResolvers(),second=Promise.withResolvers(),release=Promise.withResolvers();
  t.after(()=>release.resolve());
  const {open,state,send,wait,wireRequests}=await fixture(t,{async events(wire,index){
    if(index<=2){(index===1?first:second).resolve();await release.promise;}
    return demoEvents(wire,index);
  }});
  const a=await open();
  assert.equal((await send('/api/message',{session:a,text:'Keep working.'})).status,200);
  await first.promise;
  const b=await open();
  assert.equal((await send('/api/message',{session:b,text:'Stop this one.'})).status,200);
  await second.promise;
  assert.equal((await send('/api/session/stop',{session:b})).status,200);
  const stopped=await wait();
  assert.equal(stopped.requests[0].state,'interrupted');
  assert.equal(stopped.recovery,undefined,'native cancellation returns to the regular input prompt');
  assert.equal(stopped.sessions.find(row=>row.id===a).background,'running');
  assert.equal((await send('/api/session/stop',{session:b})).status,409);
  await open(a);
  assert.equal((await state()).sessions.find(row=>row.id===b).background,'cancelled');
  release.resolve();
  assert.equal((await wait()).usage.length,2);
  await open(b);
  assert.equal((await state()).usage.length,0);
  assert.equal(wireRequests.length,3,'switching never retries the cancelled task');
});

test('task bills follow native adoption, continue and return across turns and reopening', options, async t => {
  let selecting = 0;
  const {get,send,open,wait,state} = await fixture(t, {events(wire, number) {
    const events = demoEvents(wire, number);
    if (wire.tools?.length) return events;
    // Ask the fixture selector to continue, start a second task, then return to the first one.
    const candidate = wire.input.flatMap(item => item.content ?? []).find(part => part.text?.startsWith('TASK_CONTEXT_CANDIDATES_V1\n'));
    const catalog = JSON.parse(candidate.text.slice(candidate.text.indexOf('\n') + 1));
    const decision = JSON.parse(events[0].delta);
    selecting++;
    if (selecting === 2) Object.assign(decision, {relation:'new',focus:{kind:'new_from_input',input_ref:catalog.input.ref},
      related_task_refs:[], required_context_refs:[]});
    // Selector labels belong to this request. The bill keeps the durable ID.
    if (selecting === 3) Object.assign(decision, {relation:'return',focus:{kind:'existing',task_ref:catalog.tasks.find(t=>t.goal===first).ref},
      related_task_refs:[], required_context_refs:[]});
    events[0].delta = JSON.stringify(decision);
    return events;
  }});
  const session = await open();
  const bills = async () => {
    const res = await get('/api/usage/tasks?session=' + encodeURIComponent(session));
    assert.equal(res.status,200);
    return (await res.json()).tasks;
  };
  const first = 'Summarize the field notes.', second = 'Prepare the release calendar.';
  const audits = async text => {
    const before = (await state()).usage.length;
    assert.equal((await send('/api/message',{session,text})).status,200);
    const rows = (await wait()).usage.slice(before);
    assert.equal(rows.length,before===0?2:3);
    return rows.map(r => r.audit_id);
  };
  const a = [...await audits(first), ...await audits('Continue the field notes.')];
  const original=(await bills())[0].id;
  assert.equal((await state()).sessions.find(row=>row.id===session).title,first,'the Session title excludes host guidance');
  const b = await audits(second);
  assert.deepEqual((await bills()).map(t => [t.title,t.audit_ids]), [[first,a], [second,b]]);
  a.push(...await audits('Return to the field notes.'));
  const result = await bills();
  assert.deepEqual(result.map(t => [t.title,t.audit_ids]), [[second,b], [first,a]]);
  assert.equal(result[1].id,original);
  await open();
  assert.equal((await get('/api/usage/tasks?session=' + session)).status,409);
  await open(session);
  assert.deepEqual(await bills(),result);
  assert.equal((await state()).sessions.find(row=>row.id===session).title,first);
});

test('composer applies an isolated primary selection to the same real CLI session and rejects pending settings', options, async t => {
  const {get,send,state,open,wait,demo,wireRequests} = await fixture(t);
  const source = await readFile(demo.config,'utf8');
  const second = source.slice(source.indexOf('[providers.primary]'),source.indexOf('[capability_mappings.fixture]'))
    .replace('providers.primary','providers.alternate').replace('fixture-text','fixture-alt');
  const startup = source + '\n' + second;
  await writeFile(demo.config,startup);
  const session = await open();
  const read = async () => (await get('/api/composer?session=' + session)).json();
  const initial = await read();
  assert.deepEqual(initial.providers, [{id:'primary',model:'fixture-text',effort:null,catalog:true,manual:true},{id:'alternate',model:'fixture-alt',effort:null,catalog:true,manual:true}]);
  assert.equal(initial.pendingReopen,false);
  assert.equal((await send('/api/message',{session,text:'Summarize the field notes.'})).status,200);
  const firstRequests = new Set((await wait()).requests.map(row => row.id));
  const edit = {session,revision:initial.revision,resourcesRevision:initial.resourcesRevision,provider:'alternate',model:'edited-model',effort:'high'};
  assert.equal((await send('/api/composer',{...edit,session:'stale'},'PUT')).status,409);
  assert.equal((await send('/api/composer',{...edit,effort:'bad value'},'PUT')).status,400);
  const saved = await send('/api/composer',edit,'PUT');
  let selection = await saved.json();
  assert.equal(saved.status,200,JSON.stringify(selection));
  assert.equal(selection.session,session);
  assert.equal(selection.provider,'alternate');
  assert.equal(selection.pendingReopen,false);
  assert.deepEqual(selection.providers,initial.providers,'Session selection does not overwrite shared presets');
  assert.deepEqual(selection.current,{model:'edited-model',effort:'high'});
  assert.deepEqual((await state()).composer,{model:'edited-model',effort:'high'});
  assert.equal((await send('/api/composer',edit,'PUT')).status,409);
  const refresh = await send('/api/composer',{...edit,revision:selection.revision},'PUT');
  assert.equal(refresh.status,200);
  const refreshed=await refresh.json();
  assert.equal(refreshed.revision,selection.revision,'reselection still validates the catalog but unchanged capabilities do not create a new configuration generation');
  assert.deepEqual(refreshed.current,selection.current);assert.deepEqual(refreshed.providers,initial.providers);
  selection=refreshed;
  assert.equal((await send('/api/message',{session,text:'Summarize the field notes.'})).status,200);
  const after = await wait();
  const bodies = await Promise.all(after.requests.filter(row => !firstRequests.has(row.id)).map(async row => {
    const detail = await (await get('/api/request?id=' + row.id)).json();
    return JSON.parse(detail.body);
  }));
  assert.ok(bodies.length && bodies.every(wire => wire.model === 'edited-model'));
  assert.ok(wireRequests.some(wire => wire.model==='edited-model'&&wire.reasoning?.effort === 'high'));
  const daily = await (await get('/api/usage/daily')).json();
  const observed = Object.fromEntries(daily.models.map(row => [row.model, row.days.reduce((n,d) => n + d.requests,0)]));
  assert.deepEqual(observed, {'fixture-text':firstRequests.size, 'edited-model':bodies.length});
  const reset = await send('/api/composer',{...edit,revision:selection.revision,effort:null},'PUT');
  assert.equal(reset.status,200);
  assert.deepEqual((await state()).composer,{model:'edited-model',effort:null});
  const restored = await reset.json();
  const other = await send('/api/settings',{session,revision:restored.revision,
    changes:[{path:['runtime','context_budget','pressure_bps'],value:8100}]},'PUT');
  assert.equal(other.status,200);
  const pending = await read();
  assert.equal(pending.pendingReopen,true);
  assert.equal((await send('/api/composer',{...edit,revision:pending.revision},'PUT')).status,409);
  assert.equal(await readFile(demo.config,'utf8'),startup);
});

test('dedicated vision uses a separate physical model and keeps text selection independent on reopen', options, async t => {
  const {demo,get,send,open,state,upload,wait,wireRequests} = await fixture(t);
  const source = await readFile(demo.config,'utf8');
  const secondary = source.slice(source.indexOf('[providers.primary]'),source.indexOf('[capability_mappings.fixture]'))
    .replace('providers.primary','providers.photo').replace('fixture-text','fixture-photo');
  await writeFile(demo.config, source + '\n' + secondary);
  const session = await open();
  const settings = async () => (await get('/api/composer?session=' + session)).json();
  const initial = await settings();
  assert.deepEqual(initial.vision, {mode:'primary_direct',route:'primary_direct',model:'fixture-text',
    current:{model:'fixture-text',effort:null},primaryImage:true,provider:null,providers:[{id:'photo',model:'fixture-photo',effort:null,catalog:true,manual:true}]});
  const vision = {session,role:'vision',revision:initial.revision,resourcesRevision:initial.resourcesRevision,
    mode:'secondary_tool',provider:'photo',model:'photo-revised',effort:'high'};
  for (const patch of [{provider:null},{provider:'primary'},{mode:'guessed-route'},{role:'typo'},{effort:'bad value'},{effort:3}]) {
    assert.equal((await send('/api/composer',{...vision,...patch},'PUT')).status,400);
  }
  assert.equal((await settings()).revision,initial.revision);
  const response = await send('/api/composer',vision,'PUT');
  assert.equal(response.status,200,await response.text());
  const selected = await settings();
  assert.deepEqual(selected.providers,[{id:'primary',model:'fixture-text',effort:null,catalog:true,manual:true}]);
  assert.deepEqual(selected.vision.current,{model:'photo-revised',effort:'high'});
  assert.deepEqual((await state()).vision,{mode:'secondary_tool',route:'secondary_tool',model:'photo-revised'});
  const primary = await send('/api/composer',{session,role:'text',revision:selected.revision,resourcesRevision:selected.resourcesRevision,
    provider:'primary',model:'text-revised',effort:'medium'},'PUT');
  assert.equal(primary.status,200,await primary.text());
  const sent = await upload(session,'Read these field notes and the attached image.');
  assert.equal(sent.status,200, await sent.text());
  const done = await wait();
  assert.equal(done.session,session);
  assert.deepEqual(done.composer,{model:'text-revised',effort:'medium'});
  assert.deepEqual(done.vision,{mode:'secondary_tool',route:'secondary_tool',model:'photo-revised'});
  const imageRequests = [], textRequests = [];
  for (const row of done.requests) {
    const detail = await (await get('/api/request?id=' + row.id)).json(), wire = JSON.parse(detail.body);
    const images = wire.input.flatMap(item => item.content ?? []).filter(part => part.type === 'input_image');
    if (row.role === 'vision') {
      imageRequests.push(wire.model);
      assert.ok(detail.capture.omitted.includes('image_payload'));
      assert.ok(!detail.body.includes(png.toString('base64')));
    } else {
      textRequests.push(wire);
      assert.equal(images.length,0);
    }
  }
  assert.deepEqual(imageRequests,['photo-revised']);
  assert.ok(textRequests.length && textRequests.every(wire => wire.model === 'text-revised'));
  assert.ok(wireRequests.some(wire => wire.model==='text-revised'&&wire.tools?.length&&wire.reasoning?.effort==='medium'));
  const visionWires=wireRequests.filter(wire=>wire.model==='photo-revised');
  assert.equal(visionWires.length,1);assert.equal(visionWires[0].reasoning?.effort,'high');
  assert.deepEqual(visionWires[0].input.flatMap(item=>item.content??[]).filter(part=>part.type==='input_image').map(part=>part.image_url),
    ['data:image/png;base64,'+png.toString('base64')]);
  assert.ok(textRequests.some(wire => JSON.stringify(wire.input).includes(IMAGE_ANSWER)), 'text model received the vision observation');
  assert.ok(done.messages.some(row => row.role === 'assistant' && row.text.includes('The next review is on Friday.')));
  const beforeAuto=await settings();
  const auto = await send('/api/composer',{session,revision:beforeAuto.revision,resourcesRevision:beforeAuto.resourcesRevision,
    role:'vision',mode:'auto',provider:'photo'},'PUT');
  assert.equal(auto.status,200,await auto.text());
  assert.deepEqual((await state()).vision,{mode:'auto',route:'primary_direct',model:'text-revised'});
  const saved = await settings();
  assert.equal(saved.vision.provider,'photo');
  assert.deepEqual(saved.vision.current,{model:'text-revised',effort:'medium'});
  assert.deepEqual(saved.vision.providers,initial.vision.providers,'dedicated Session edits preserve the shared image preset');
  const reset = await send('/api/composer',{session,revision:saved.revision,resourcesRevision:saved.resourcesRevision,
    role:'vision',mode:'auto',provider:'photo',effort:null},'PUT');
  assert.equal(reset.status,200,await reset.text());
  const cleared=await settings();
  assert.deepEqual(cleared.vision.providers,initial.vision.providers);
  const dedicated=await send('/api/composer',{session,revision:cleared.revision,resourcesRevision:cleared.resourcesRevision,
    role:'vision',mode:'secondary_tool',provider:'photo'},'PUT');
  assert.equal(dedicated.status,200,await dedicated.text());
  assert.deepEqual((await settings()).vision.current,{model:'photo-revised',effort:null},'effort-only edits preserve the dedicated Session model');
  assert.deepEqual((await state()).composer,{model:'text-revised',effort:'medium'});
});

test('model and effort changes during a task wait for the next message and never replay the running task', options, async t => {
  let enter, release;
  const started = new Promise(resolve => { enter = resolve; });
  const blocked = new Promise(resolve => { release = resolve; });
  t.after(() => release());
  const {get,send,state,open,wait,upload,demo,wireRequests} = await fixture(t, {async events(wire, number) {
    if (number === 1) { enter(); await blocked; }
    return demoEvents(wire, number);
  }});
  const source = await readFile(demo.config,'utf8');
  const secondary = source.slice(source.indexOf('[providers.primary]'),source.indexOf('[capability_mappings.fixture]'))
    .replace('providers.primary','providers.photo').replace('fixture-text','fixture-photo');
  await writeFile(demo.config, source + '\n' + secondary);
  const session = await open(), read = async () => (await get('/api/composer?session=' + session)).json();
  const initial = await read();
  assert.equal((await send('/api/message',{session,text:'Summarize the field notes.'})).status,200);
  await started;
  assert.equal((await state()).ready,false);
  const update = async edit => {
    const current=await read();
    const response = await send('/api/composer',{session,revision:current.revision,resourcesRevision:current.resourcesRevision,...edit},'PUT');
    assert.equal(response.status,200,await response.text());
    const doc = await read();
    assert.equal(doc.queued,true);
    assert.equal(doc.pendingReopen,false);
    return doc;
  };
  await update({provider:'primary',model:'next-text',effort:'high'});
  const queued = await update({role:'vision',mode:'secondary_tool',provider:'photo',model:'next-vision',effort:'low'});
  assert.equal(queued.current.effort,'high');
  assert.deepEqual(queued.providers,initial.providers.filter(provider=>provider.id!=='photo'));
  assert.deepEqual((await state()).composer,{model:'fixture-text',effort:null});
  assert.equal((await state()).queuedComposer.revision,queued.revision);
  assert.equal((await send('/api/message',{session,text:'Do not send while busy.'})).status,409);
  release();
  const first = await wait();
  assert.equal(first.requests.length,2, 'the original tool call and reply each ran once with no empty selection');
  for (const row of first.requests) {
    const detail = await (await get('/api/request?id=' + row.id)).json();
    assert.equal(JSON.parse(detail.body).model,'fixture-text');
  }
  assert.equal((await upload(session,'Read these field notes and the attached image.')).status,200);
  const second = await wait();
  assert.equal(second.session,session);
  assert.equal(second.queuedComposer,null);
  assert.deepEqual(second.composer,{model:'next-text',effort:'high'});
  const requests = second.requests.filter(row => !first.requests.some(old => old.id === row.id));
  for (const row of requests) {
    const detail = await (await get('/api/request?id=' + row.id)).json(), wire = JSON.parse(detail.body);
    assert.equal(wire.model,row.role === 'vision' ? 'next-vision' : 'next-text');
  }
  const changedWires=wireRequests.filter(wire=>wire.model==='next-vision'||(wire.model==='next-text'&&wire.tools?.length));
  assert.ok(changedWires.length);for(const wire of changedWires)assert.equal(wire.reasoning.effort,wire.model==='next-vision'?'low':'high');
  assert.ok(requests.some(row => row.role === 'vision'));
  assert.notEqual((await read()).revision,initial.revision);
});

test('loopback HTTP boundary, static modules, session validation and revision events', options, async t => {
  const {base,get,send,state,open} = await fixture(t);
  assert.equal((await state()).session,null);
  const daily = await (await get('/api/usage/daily')).json();
  assert.equal(daily.time_zone, 'UTC');
  assert.equal(daily.dates.length, 7);
  assert.deepEqual(daily.models, []);
  assert.equal((await get('/api/usage/daily?days=0')).status, 400);
  assert.equal((await get('/api/usage/daily?time_zone=invalid')).status, 400);
  assert.match(await (await get('/')).text(), /assets\/client\.js/);
  for(const path of ['conversation','sessions','requests','configuration','instructions','memory','billing','experience']){
    const page=await get('/missions/'+path);
    assert.equal(page.status,200);
    assert.match(await page.text(),/src="\/assets\/client\.js"/,'nested Command pages use root-relative assets');
  }
  assert.match((await get('/assets/client.js')).headers.get('content-type'), /javascript/);
  assert.equal((await get('/server/main.ts')).status,404);
  assert.equal((await get('/api/request?id=unknown')).status,404);
  assert.equal((await get('/api/request?id=unknown&id=second')).status,404);
  assert.equal((await get('/api/session',{method:'POST',body:'id=null'})).status,415);
  for (const headers of [{'origin':'https://example.org'}, {'sec-fetch-site':'cross-site'}]) {
    assert.equal((await send('/api/session',{id:null},'POST',headers)).status,403);
  }
  // Native fetch may normalize Host, so send the rebinding request on a real socket.
  const {get:rawGet} = await import('node:http');
  const code = await new Promise((done, fail) => rawGet(base + '/api/state',{headers:{host:'other.example'}}, res => {
    res.resume(); done(res.statusCode);
  }).on('error',fail));
  assert.equal(code,403);
  assert.equal((await send('/api/session',{id:'../absent'})).status,400);
  const response = await get('/api/events');
  assert.match(response.headers.get('content-type'),/text\/event-stream/);
  assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  const reader = response.body.getReader();
  try {
    const read = async () => new TextDecoder().decode((await reader.read()).value);
    assert.match(await read(),/event: change\ndata: \d+/);
    await open();
    assert.match(await read(),/event: change\ndata: \d+/);
  } finally { await reader.cancel(); }
});

test('uploaded image is confirmed by the CLI and arrives byte-for-byte alongside the multiline prompt', options, async t => {
  const {get,state,wait,open,upload,wireRequests} = await fixture(t);
  const id = await open(), text = 'Inspect the picture.\nThen read the field notes.';
  assert.equal((await upload(id,text,png,false)).status,403);
  assert.equal((await upload('stale',text)).status,409);
  assert.equal((await upload(id,'/resume')).status,400);
  const bad = await upload(id,text,Buffer.from('not a PNG'));
  assert.equal(bad.status,409);
  assert.match((await bad.json()).error,/Image rejected/);
  assert.equal((await state()).requests.length,0);
  const sent = await upload(id,text);
  assert.equal(sent.status,200, await sent.text());
  const settled = await wait();
  const user = settled.messages.find(m => m.role === 'user');
  assert.deepEqual([user.text, user.image_name], [text, '现场笔记.png']);
  assert.ok(settled.messages.some(m => m.role === 'assistant' && m.text === IMAGE_ANSWER));
  let imageObserved=false;
  for (const request of settled.requests) {
    const detail = await (await get('/api/request?id='+request.id)).json();
    imageObserved ||= detail.capture.omitted.includes('image_payload');
    assert.ok(!detail.body.includes(png.toString('base64')),'observation omits image payload');
  }
  assert.ok(imageObserved);
  const urls=wireRequests.flatMap(wire=>wire.input.flatMap(item=>(item.content??[]).filter(part=>part.type==='input_image').map(part=>part.image_url)));
  assert.ok(urls.includes('data:image/png;base64,' + png.toString('base64')));
  const imageRequests=wireRequests.filter(wire=>wire.input.some(item=>(item.content??[]).some(part=>part.type==='input_image')));
  assert.ok(imageRequests.length);
  for(const request of imageRequests) {
    assert.ok(request.instructions.includes(MODEL_CONTEXT_MARKER),'the actual image request carries fixed Host guidance');
    assert.match(request.instructions,/Agent operating guide:/);
    const taskTexts=request.input.filter(item=>item.role==='user').flatMap(item=>item.content??[])
      .filter(part=>part.type==='input_text').map(part=>part.text);
    assert.ok(taskTexts.includes(text),'the physical task preserves the complete multiline user text unchanged');
    assert.ok(taskTexts.every(value=>!value.includes(MODEL_CONTEXT_MARKER)),'fixed Host guidance is not appended to user input');
  }
});

test('disabled vision and oversized upload fields leave the task unsent', options, async t => {
  const {demo,state,open,upload} = await fixture(t);
  const config = (await readFile(demo.config,'utf8')).replace('image_input = true','image_input = false')
    .replace('vision_mode = "primary_direct"','vision_mode = "disabled"');
  await writeFile(demo.config,config);
  const id = await open();
  assert.equal((await upload(id,'x'.repeat(32 * 1024 * 1024))).status,400);
  assert.equal((await upload(id,'Inspect.',Buffer.alloc(32 * 1024 * 1024 + 1))).status,400);
  const reply = await upload(id,'Inspect.');
  assert.equal(reply.status,409);
  assert.match((await reply.json()).error,/Image rejected/);
  const latest = await state();
  assert.ok(latest.ready);
  assert.equal(latest.requests.length,0);
  assert.ok(!latest.messages.some(m => m.role === 'user'));
});

test('memory HTTP reads list and select notes while PUT remains Core-only', options, async t => {
  const {get,send,open,demo}=await fixture(t);
  const read=async query=>{
    const response=await get('/api/memory?'+new URLSearchParams(query));
    assert.equal(response.status,200,await response.clone().text());return response.json();
  };
  const unavailable=await read({scope:'project',path:'notes/checks.md'});
  assert.equal(unavailable.path,'notes/checks.md');assert.deepEqual(unavailable.documents,[]);
  assert.equal(unavailable.available,false);
  assert.equal((await get('/api/memory?scope=project&path=notes%2F..%2Fcore.md')).status,400);
  const folder=join(demo.project,'.echidna/memory');await mkdir(join(folder,'notes'),{recursive:true});
  await writeFile(join(folder,'notes/checks.md'),'# Independent checks\n\nVerified fixture contents.');
  await writeFile(join(folder,'decisions.md'),'# Decisions\n\nKeep the source evidence.');
  const session=await open(),core=await read({scope:'project'});
  assert.equal(core.path,'core.md');assert.equal(core.text,CORE);
  assert.deepEqual(core.documents,['core.md','decisions.md','notes/checks.md']);
  const note=await read({scope:'project',path:'notes/checks.md'});
  assert.equal(note.text,'# Independent checks\n\nVerified fixture contents.');
  assert.equal(note.writable,false);assert.equal(note.identity,'project');
  const edit={session,scope:'project',path:'notes/checks.md',text:'wrong target',revision:core.revision};
  const rejected=await send('/api/memory',edit,'PUT');
  assert.equal(rejected.status,400);assert.match((await rejected.json()).error,/Only core.md/);
  assert.equal(await readFile(join(folder,'core.md'),'utf8'),CORE);
  assert.equal((await read({scope:'project',path:'notes/checks.md'})).revision,note.revision);
  await writeFile(join(folder,'notes/fresh.md'),'Fresh external note.');
  const missing=await read({scope:'project',path:'notes/missing.md'});
  assert.equal(missing.path,'notes/missing.md');assert.equal(missing.available,false);
  assert.deepEqual(missing.documents,['core.md','decisions.md','notes/checks.md','notes/fresh.md']);
});

test('memory revision survives a session switch and the CLI includes the edit in a physical request', options, async t => {
  const {get,send,state,open,wait} = await fixture(t,{configuredDefinition:true});
  const session = await open(), note = 'Mark the revision PONDER-732.';
  const memory = await (await get('/api/memory?scope=project')).json();
  assert.equal(memory.text,CORE);
  const edit = {session,scope:'project',text:memory.text + '\n' + note,revision:memory.revision};
  assert.equal((await send('/api/memory',edit,'PUT')).status,200);
  assert.equal((await send('/api/memory',edit,'PUT')).status,409);
  assert.equal((await send('/api/message',{session:'old',text:'Do not send.'})).status,409);
  assert.equal((await send('/api/message',{session,text:'Read the notes.'})).status,200);
  const latest = await wait();
  assert.equal(latest.usage.length,3);
  assert.equal(latest.requests.length,3);
  const daily = await (await get('/api/usage/daily?days=30&time_zone=Asia%2FShanghai')).json();
  assert.equal(daily.time_zone,'Asia/Shanghai');
  assert.equal(daily.dates.length,30);
  assert.deepEqual(daily.models.map(m => m.model), ['fixture-text']);
  const days = daily.models[0].days;
  assert.equal(days.reduce((n, d) => n + d.requests, 0),latest.requests.length);
  assert.equal(days.reduce((n, d) => n + d.reports, 0),latest.usage.length);
  for (const field of ['input_tokens','output_tokens']) {
    assert.equal(days.reduce((n, d) => n + d[field], 0),latest.usage.reduce((n, r) => n + r[field], 0));
  }
  const details = await Promise.all(latest.requests.map(async row => {
    assert.equal(row.body,undefined);
    const detail = await (await get('/api/request?id='+row.id)).json();
    assert.equal(detail.headers.authorization,undefined);
    assert.equal(detail.path,null);
    assert.equal(detail.capture.phase,'prepared_for_send');
    return detail;
  }));
  assert.ok(details.some(d => d.body.includes(note)));
  assert.ok(details.some(d=>d.body.includes('Agent operating guide:')&&d.body.includes('Slash commands are input to the existing Session')));
  assert.ok(details.some(d=>d.responses.some(event=>event.kind==='text_delta'&&event.text.includes('Friday'))));
  assert.ok(latest.messages.some(m => m.role === 'assistant' && m.text.includes('Friday')));
  await open();
  assert.equal((await get('/api/request?id='+details[0].id)).status,404);
  await open(session);
  assert.deepEqual((await state()).usage,latest.usage);
  for (const detail of details) assert.deepEqual(await (await get('/api/request?id='+detail.id)).json(),detail);
});

test('session settings survive switches and workbench restarts and isolate physical CLI requests', options, async t => {
  const {get,send,state,open,wait,demo,restart} = await fixture(t,{configuredDefinition:true});
  const startup = await readFile(demo.config);
  await cp(join(demo.root,'writer'), join(demo.root,'alternate'), {recursive:true});
  const json = async res => {
    const body = await res.json();
    assert.equal(res.status, 200, body.error);
    return body;
  };
  const settings = async id => json(await get('/api/settings?session=' + id));
  const save = async (doc, changes) => json(await send('/api/settings',
    {session:doc.session,revision:doc.revision,changes}, 'PUT'));
  const selectModel = async (session,model) => {
    const current=await json(await get('/api/composer?session='+session));
    return json(await send('/api/composer',{session,revision:current.revision,resourcesRevision:current.resourcesRevision,
      provider:current.provider,model,effort:current.current.effort},'PUT'));
  };
  const work = async id => {
    const catalog = await json(await get('/api/guidance?session=' + id));
    const path = '/api/guidance/' + catalog.documents.find(doc => doc.group === 'work').id;
    return json(await get(path + '?session=' + id));
  };
  async function verifyModel(session, expectedModel, expectedSource='writer') {
    const before = (await state()).requests.length;
    const sent = await send('/api/message', {session, text:'Review the notes.'});
    assert.equal(sent.status, 200, await sent.text());
    const settled = await wait();
    assert.equal(settled.session, session);
    const requests = await Promise.all(settled.requests.slice(before).map(async row => {
      const detail = await json(await get('/api/request?id=' + row.id));
      return {role:detail.role,...JSON.parse(detail.body)};
    }));
    const task = requests.filter(request => request.role==='primary');
    assert.ok(task.length, 'Expected a prepared primary request.');
    for(const request of task) {
      assert.ok(request.instructions.includes(MODEL_CONTEXT_MARKER),'the actual prepared request carries fixed Host guidance');
      assert.match(request.instructions,/Agent operating guide:/);
      const inputs=request.input.filter(item=>item.role==='user').flatMap(item=>item.content??[])
        .filter(item=>item.type==='input_text').map(item=>item.text);
      assert.ok(inputs.includes('Review the notes.'),'the current user task remains unchanged');
      assert.ok(inputs.every(text=>!text.includes(MODEL_CONTEXT_MARKER)),'fixed Host guidance stays out of user history');
      const records=request.instructions.split('\n').map(line=>{try{return JSON.parse(line);}catch{return null;}});
      const source=records.find(row=>row?.agent),context=records.find(row=>row?.current);
      assert.equal(source.agent.source.manifest_path,await realpath(join(demo.root,expectedSource,'agent.toml')),'native binding wins over a pending source configuration');
      assert.equal(context.current.text.model,expectedModel,'fixed Host context describes the applied model');
    }
    for (const request of requests) assert.equal(request.model, expectedModel);
    return task.map(request => request.instructions);
  }
  assert.equal((await get('/api/settings')).status,409);
  const a = await open(), initial = await settings(a);
  assert.equal(initial.session, a);
  assert.equal(initial.pendingReopen, false);
  assert.equal((await stat(initial.path)).mode & 0o777, 0o600);
  assert.equal((await stat(dirname(initial.path))).mode & 0o777, 0o700);
  assert.notEqual(initial.path, demo.config);
  const sharedWork = await work(a);
  assert.equal((await send('/api/settings',{session:a,revision:initial.revision,
    changes:[{path:['providers','primary','model'],value:'forbidden-session-resource-edit'}]},'PUT')).status,400);
  await selectModel(a,'model-a');
  const aSaved = await save(await settings(a), [{path:['agent_definition'],value:'./alternate'}]);
  assert.equal(aSaved.pendingReopen, true);
  const docA = await work(a), marker = 'Include the editorial review marker RAVEN-814.';
  const edit = {session:a, revision:docA.revision, text:marker};
  await json(await send('/api/guidance/' + docA.id, edit, 'PUT'));
  assert.equal(await readFile(join(demo.root,'alternate','work.md'),'utf8'), marker);
  await verifyModel(a, 'model-a');

  const b = await open(), second = await settings(b);
  assert.notEqual(second.path, initial.path);
  assert.deepEqual(await readFile(second.path), startup);
  const bWork = await work(b);
  assert.equal(bWork.id,sharedWork.id);
  assert.notEqual(bWork.revision,sharedWork.revision);
  assert.notEqual(bWork.text, marker);
  assert.equal((await get('/api/settings?session=' + a)).status,409);
  assert.equal((await get('/api/settings')).status,409);
  assert.equal((await send('/api/settings',{session:a,revision:aSaved.revision,changes:[{path:['runtime','auto_compact'],value:true}]},'PUT')).status,409);
  assert.equal((await send('/api/settings',{session:b,revision:aSaved.revision,changes:[{path:['runtime','auto_compact'],value:true}]},'PUT')).status,409);
  assert.equal((await send('/api/guidance/' + docA.id, edit, 'PUT')).status,409);
  assert.equal((await send('/api/guidance/' + bWork.id,
    {session:b,revision:sharedWork.revision,text:'Wrong editor.'}, 'PUT')).status,409);
  assert.equal((await send('/api/session',{id:a,reopen:true})).status,409);
  await verifyModel(b, 'fixture-text');
  await selectModel(b,'model-b');
  await save(await settings(b),[{path:['runtime','context_budget','pressure_bps'],value:8100}]);
  await json(await send('/api/session',{id:b,reopen:true}));
  assert.equal((await settings(b)).pendingReopen,false);
  await verifyModel(b,'model-b');
  assert.deepEqual(await readFile(demo.config),startup);

  await open(a);
  assert.equal((await settings(a)).revision,aSaved.revision);
  assert.equal((await settings(a)).pendingReopen,false);
  assert.ok((await verifyModel(a,'model-a')).every(instructions => !instructions.includes(marker)));
  // A different startup file on restart must not change an existing session's path base.
  const newDir = join(demo.root,'new-default'), newConfig = join(newDir,'provider.toml');
  await mkdir(newDir);
  await writeFile(newConfig, startup.toString().replace('./writer','../alternate').replace('fixture-text','new-default-model'));
  await restart(newConfig);
  await open(a);
  assert.equal((await work(a)).text,marker);
  assert.equal((await settings(a)).revision,aSaved.revision);
  await verifyModel(a,'model-a');
  await open(b);
  await verifyModel(b,'model-b');
  assert.ok((await verifyModel(await open(),'new-default-model','alternate')).every(instructions => instructions.includes(marker)));
});

test('subscription status reads the shared account through the native offline CLI and validates the active session', options, async t => {
  const {get,send,open,demo} = await fixture(t);
  const root = await realpath(demo.root);
  const source = await readFile(demo.config,'utf8');
  const providers = [['siwc','chatgpt_subscription','https://api.openai.com/v1'],
    ['catalog','codex_subscription','https://chatgpt.com/backend-api/codex']].map(([id,type,url]) =>
    `[providers.${id}]
binding = "http_sse"
wire_api = "responses"
base_url = "${url}"
model = "fixture"
generation = 1
capability_mapping = "fixture"
[providers.${id}.${type}]
account = "offline-${id}"
auth_store = ${JSON.stringify(join(root,id))}
`);
  await writeFile(demo.config,[source,...providers].join('\n'));
  const session = await open();
  for (const id of ['siwc','catalog']) {
    const res = await get('/api/subscription?' + new URLSearchParams({session, provider:id}));
    assert.equal(res.status,200, await res.clone().text());
    const {email,name,plan,...status}=await res.json();
    assert.deepEqual(status, {account:'offline-' + id, state:'disconnected'});
    // Older CLIs omit profile fields; the account-display CLI returns null when signed out.
    assert.ok([email,name,plan].every(value=>value==null),'a disconnected account has no display profile');
  }
  const doc = await (await get('/api/settings?session=' + session+'&scope=resources')).json();
  const login = (data, headers) => send('/api/subscription/login',{session,provider:'catalog',revision:doc.revision,...data},'POST',headers);
  assert.equal((await login({revision:'stale'})).status,409);
  assert.equal((await login({provider:'primary'})).status,400);
  assert.equal((await login({}, {origin:'https://unrelated.test'})).status,403);
  await open();
  assert.equal((await login({})).status,409);
});

test('retained child output is scoped to the active session and the actual command', options, async t => {
  const {get,send,wait,open,demo,workbench} = await fixture(t,{events(wire,number){
    const events=demoEvents(wire,number);
    const batch=events.find(e=>e.item?.name==='run_commands');
    if(batch){
      const args=JSON.parse(batch.item.arguments);
      args.commands[0].argv=['/bin/sh','-c','yes x | head -c 20000'];
      batch.item.arguments=JSON.stringify(args);
    }
    return events;
  }});
  const session = await open();
  assert.equal((await send('/api/message',{session,text:CHECK_TASK})).status,200);
  const row = (await wait()).messages.find(m => m.name === 'run_commands');
  const output = (params = {}) => get('/api/command-output?' + new URLSearchParams({session,call:row.call_id,...params}));
  const children=await output();assert.equal(children.status,200,await children.clone().text());
  assert.deepEqual((await children.json()).children, [0,1].map(index => ({index,exit_code:0,state:'succeeded'})));
  const streams = (await (await output({child:'1'})).json()).streams;
  assert.deepEqual(Object.fromEntries(streams.map(s => [s.stream,s.text])),{stdout:'',stderr:'Review reminder\n'});
  for (const [query,code] of [[{child:'2'},404],[{child:'../1'},400],[{call:'unknown'},404]]) assert.equal((await output(query)).status,code);
  const path='/api/command-receipts?'+new URLSearchParams({session});
  const report=await (await get(path)).json();
  assert.deepEqual(report.rows.map(r=>[r.call_id,r.child_index,r.direct_process,r.exit_code]),
    [0,1].map(i=>[row.call_id,i,'exited',0]));
  const lostFrame=t.mock.method(workbench.runtime,'commandName',()=>null);
  assert.equal((await output({child:'1'})).status,404);
  assert.deepEqual((await (await output({preview:1})).json()).receipts,report.rows);
  const preview=await (await output({child:'1',preview:1})).json();
  assert.deepEqual(preview.receipt,report.rows[1]);
  assert.deepEqual(preview.streams,streams);
  const large=await (await output({child:'0',preview:1})).json();
  const stdout=large.streams.find(s=>s.stream==='stdout');
  assert.equal(large.receipt.capture,'complete');
  assert.equal(stdout.retained_bytes,20000);
  assert.equal(stdout.preview_truncated,true);
  assert.equal(Buffer.byteLength(stdout.text),16*1024);
  lostFrame.mock.restore();
  assert.deepEqual(await (await get(path+'&check=1')).json(),report.scope);
  assert.equal((await get('/api/terminals')).status,404);
  assert.equal((await send('/api/terminals',{action:'create',name:'User shell'})).status,404);
  const terminals='/api/agent-terminals?session='+session;
  assert.deepEqual((await (await get(terminals)).json()).terminals,[]);
  assert.equal((await send(terminals,{action:'write',input:'unexpected'})).status,404);
  assert.equal((await get(terminals+'&after=-1')).status,400);
  const control=join(demo.project,'.echidna'),mode=(await stat(control)).mode;
  await chmod(control,0o777);
  try{
    for(const response of [await get(path),await get(path+'&check=1'),await get(terminals),await output({child:'1',preview:1})]){
      assert.equal(response.status,403);
      const text=await response.text();
      assert.ok(!text.includes(report.rows[1].evidence_ref)&&!text.includes('Review reminder'));
    }
  }finally{await chmod(control,mode);}
  await open();
  assert.equal((await output()).status,409);
  assert.equal((await get(path)).status,409);
});
