import assert from 'node:assert/strict';
import {EventEmitter,once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {parse,stringify} from 'smol-toml';
import {Archive} from '../dist/server/storage/archive.js';
import {Workbench} from '../dist/server/workbench.js';

// The entire CLI boundary is an offline protocol fixture: no OAuth account, token exchange or Provider call.
async function fixture(t) {
  const root=await mkdtemp(join(tmpdir(),'echidna-login-hot-')),config=join(root,'config.toml'),binary=join(root,'fixture-cli.mjs');
  await writeFile(config,stringify({schema_version:1,active_agent_profile:'one',agent_profiles:{one:{primary:'p',vision_mode:'disabled',generation:1}},
    providers:{p:{model:'fixture-model',base_url:'http://127.0.0.1:9',binding:'http_sse',wire_api:'responses',generation:1,capability_mapping:'m',api_key:'offline-fixture-key'}},
    capability_mappings:{m:{version:1,context_window:272000,text_input:true,image_input:false,streaming:true,tool_call:true,structured_output:false,incremental_input:false,usage_reporting:true}}}));
  await writeFile(binary,`#!${process.execPath}
import {appendFileSync,existsSync,readFileSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {parse} from ${JSON.stringify(import.meta.resolve('smol-toml'))};
const args=process.argv.slice(2),load=path=>parse(readFileSync(path,'utf8'));
if(args[2]==='doctor')process.exit(0);
if(args[2]==='auth'){
  const provider=load(args[1]).providers[args[5]],subscription=provider.codex_subscription??provider.chatgpt_subscription;
  console.error('Open this URL to authorize Echidna:');
  console.error('https://auth.openai.com/oauth/authorize?state=offline-fixture');
  console.log(JSON.stringify({account:subscription.account,state:'connected'}));process.exit(0);
}
let config=load(args[1]);const session='fixture-'+process.pid;
const emit=(type,data)=>console.log(JSON.stringify({v:1,type,...data})),prompt=()=>emit('input',{mode:'task'});
process.on('SIGUSR2',()=>{emit('turn',{state:'stopped'});prompt();});
emit('session',{session_id:session});prompt();
for await(const line of createInterface({input:process.stdin})){
  if(line==='/exit')process.exit(0);
  if(line==='/agent')emit('message',{text:JSON.stringify({session_id:session,agent_id:'writer',definition_digest:'fixture-digest',memory:'project',source:{kind:'builtin',template:'technical_writing'},research_enabled:false})});
  else if(line.startsWith('/model reload ')){
    appendFileSync(${JSON.stringify(join(root,'reloads'))},'reload\\n');
    const rejected=existsSync(${JSON.stringify(join(root,'reject-reload'))});
    if(!rejected)config=load(line.slice('/model reload '.length));
    const profile=config.agent_profiles[config.active_agent_profile],provider=config.providers[profile.primary],runtime=config.runtime??{};
    emit('model_reload',{session_id:session,status:rejected?'rejected':'applied',message:rejected?'Offline native rejection.':'Offline configuration applied.',
      model:provider.model,reasoning_effort:config.capability_mappings[provider.capability_mapping].reasoning_effort??null,
      vision_mode:profile.vision_mode,vision_model:null,vision_reasoning_effort:null,model_request_limit_per_turn:runtime.model_request_limit_per_turn??0,
      auto_compact:runtime.auto_compact??false,task_selection:runtime.task_selection??true,compaction_reasoning_effort:runtime.compaction_reasoning_effort??null,
      task_selection_reasoning_effort:runtime.task_selection_reasoning_effort??null,mcp_servers:[],mcp_tools:[]});
  }else throw new Error('Unexpected fixture command: '+line);
  prompt();
}
`,{mode:0o700});
  const archive=new Archive(join(root,'archive','display.sqlite3')),notice=new EventEmitter();
  const bench=new Workbench(binary,root,config,archive,true,()=>notice.emit('change'));
  t.after(async()=>{try{await bench.runtime.close();}finally{archive.close();await rm(root,{recursive:true,force:true});}});
  await bench.switch(null);
  const until=async predicate=>{const signal=AbortSignal.timeout(10000);while(!predicate())await once(notice,'change',{signal});};
  return {root,bench,until};
}

for(const outcome of ['applied','stopped','rejected'])test('subscription conversion separates successful login from selected Session '+outcome,async t=>{
  const {root,bench,until}=await fixture(t);
  const other=bench.runtime.configuration.read();await bench.switch(null);
  const runtime=bench.runtime,session=runtime.session,before=runtime.configuration.read();
  if(outcome==='stopped'){runtime.child.kill('SIGUSR2');await until(()=>runtime.lastTurn==='stopped'&&runtime.ready);}
  if(outcome==='rejected')await writeFile(join(root,'reject-reload'),'reject');
  const urls=[];
  const status=await bench.login(session,{provider:'p',kind:'codex_subscription',create:false,revision:bench.sharedResources.read().revision},
    AbortSignal.timeout(10000),url=>urls.push(url));
  assert.deepEqual(status,{account:'p',state:'connected'});assert.equal(urls.length,1);
  const shared=parse(bench.sharedResources.read().text),selected=runtime.configuration.read(),current=await bench.composer(session);
  assert.equal(shared.providers.p.codex_subscription.account,'p');
  assert.equal(current.update.status,outcome==='stopped'?'rejected':outcome);
  assert.equal(current.applied.current.model,'fixture-model');assert.equal(runtime.state().requests.length,0);
  assert.equal(await readFile(other.path,'utf8'),other.text,'another Session is not refreshed');
  if(outcome==='stopped'){
    assert.deepEqual(selected,before);assert.equal(runtime.lastTurn,'stopped');
    assert.match(current.update.message,/Shared resources were saved.*not refreshed/);
    await assert.rejects(readFile(join(root,'reloads')),{code:'ENOENT'});
  }else{
    const provider=parse(selected.text).providers.p;
    assert.equal(provider.base_url,'https://chatgpt.com/backend-api/codex');
    assert.deepEqual(provider.codex_subscription,shared.providers.p.codex_subscription);assert.equal(provider.api_key,undefined);
    assert.equal(provider.model,'fixture-model');assert.equal(provider.capability_mapping,'m');
    assert.equal(await readFile(join(root,'reloads'),'utf8'),'reload\n');
    assert.equal(current.applied.revision,outcome==='applied'?selected.revision:before.revision);
  }
});
