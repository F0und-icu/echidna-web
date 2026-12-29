import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {Archive} from '../dist/server/storage/archive.js';
import {Workbench} from '../dist/server/workbench.js';

const config=`schema_version=1
active_agent_profile="one"
[agent_profiles.one]
primary="p"
vision_mode="disabled"
generation=1
[providers.p]
model="fixture-model"
base_url="http://127.0.0.1:9"
binding="http_sse"
wire_api="responses"
api_key="unused-offline-fixture"
generation=1
capability_mapping="fixture"
[capability_mappings.fixture]
version=1
context_window=272000
text_input=true
image_input=false
streaming=true
tool_call=true
structured_output=false
incremental_input=false
usage_reporting=true
`;

async function fixture(t,mode) {
  const root=await mkdtemp(join(tmpdir(),'echidna-restore-bridge-')),binary=join(root,'fixture-cli'),configuration=join(root,'config.toml');
  await mkdir(join(root,'.echidna','sessions','one'),{recursive:true});
  await writeFile(join(root,'.echidna','project.toml'),'fixture');
  await writeFile(join(root,'.echidna','research.jsonl'),'');
  await writeFile(join(root,'.echidna','sessions','one','events.jsonl'),'fixture\n');
  await writeFile(configuration,config);
  await writeFile(binary,`#!${process.execPath}
const fs=require('node:fs'),mode=${JSON.stringify(mode)},args=process.argv.slice(2);
const emit=(type,data)=>console.log(JSON.stringify({v:1,type,...data}));
const prompt=()=>emit('input',{mode:'task'});
const transcript=[{kind:'text',role:'user',text:'Earlier input'},
  {kind:'tool_call',call:{call_id:'read-one',name:'read_file',arguments:{path:'note.md'}}},
  {kind:'tool_result',result:{call_id:'read-one',tool_name:'read_file',status:'succeeded',output:{text:'Retained output'}}},
  {kind:'text',role:'assistant',text:'Earlier answer'}];
if(args.includes('list')){console.log(JSON.stringify({sessions:[{session_id:'one'}]}));process.exit(0);}
if(args.includes('export')){fs.appendFileSync('exports','one\\n');console.log(JSON.stringify({session_id:'one',transcript}));process.exit(0);}
if(mode==='replaced-binary'){fs.copyFileSync(__filename,__filename+'.next');fs.renameSync(__filename+'.next',__filename);}
emit('session',{session_id:'one',disposition:'resumed'});
emit('message',{text:'Startup observation'});
if(mode!=='legacy'){
  emit('resume_history_start',{session_id:'one'});
  for(const [index,item] of transcript.entries())emit('resume_history_item',{session_id:'one',index:mode==='wrong-order'?index+1:index,item});
  if(mode!=='incomplete')emit('resume_history_end',{session_id:'one',count:mode==='wrong-count'?transcript.length+1:transcript.length});
}
if(mode==='limited')emit('input',{mode:'task',recovery:'context'});
else prompt();
let pasted=null;
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  fs.appendFileSync('received',line+'\\n');
  if(line==='/compact'){prompt();return;}
  if(line==='/agent'){
    emit('message',{text:JSON.stringify({session_id:'one',agent_id:'writer',definition_digest:'fixture-digest',memory:'project',source:{kind:'builtin',template:'technical_writing'},research_enabled:false,...(mode==='legacy'?{}:{host_context:true,shared_knowledge:true})})});prompt();return;
  }
  if(line.startsWith('/host context ')){
    const payload=JSON.parse(line.slice('/host context '.length));fs.appendFileSync('hosts',JSON.stringify(payload)+'\\n');
    if(mode!=='no-ack')emit('host_context',{session_id:mode==='wrong-host'?'another':'one',status:mode==='reject-host'?'rejected':'applied',message:'Fixture host update',revision:mode==='reject-host'?null:'fixture-revision'});
    prompt();return;
  }
  if(line==='/paste'){pasted=[];emit('input',{mode:'paste'});return;}
  if(pasted&&line!=='/end'){pasted.push(line);return;}
  const text=pasted?pasted.join('\\n'):line;pasted=null;fs.appendFileSync('tasks',JSON.stringify(text)+'\\n');
  emit('assistant_delta',{text:'Current answer'});emit('turn',{state:'completed'});prompt();
});
`,{mode:0o700});
  const archive=new Archive(join(root,'display','display.sqlite3')),workbench=new Workbench(binary,root,configuration,archive,true);
  t.after(async()=>{try{await workbench.runtime.close();}finally{archive.close();await rm(root,{recursive:true,force:true});}});
  await workbench.runtime.discover();
  return {root,workbench,runtime:workbench.runtime,open:()=>workbench.switch('one'),
    lines:async name=>{try{return (await readFile(join(root,name),'utf8')).trimEnd().split('\n');}catch(error){if(error.code==='ENOENT')return [];throw error;}}};
}

test('context recovery holds tasks and probes the binding only after compaction',{timeout:10000},async t=>{
  const f=await fixture(t,'limited');await f.open();
  assert.equal(f.workbench.state().recovery,'context');
  await assert.rejects(f.workbench.send('one','Unsaved draft'),/compact the Session/);
  await assert.rejects(f.workbench.closeIdle(),/explicitly recover/);
  assert.deepEqual(await f.lines('received'),[]);
  await f.workbench.send('one','/compact');
  for(let i=0;i<100&&!f.runtime.ready;i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(f.runtime.agentId,'writer');
  assert.equal(f.workbench.state().recovery,undefined);
  assert.deepEqual(await f.lines('received'),['/compact','/agent']);
});

for(const mode of ['stream','legacy'])test('restore '+mode+' keeps complete history and startup observations',{timeout:10000},async t=>{
  const f=await fixture(t,mode);await f.open();
  assert.equal(f.runtime.ready,true);
  const messages=f.runtime.state().messages;
  assert.deepEqual(messages.filter(row=>row.role==='user'||row.role==='assistant').map(row=>row.text),['Earlier input','Earlier answer']);
  assert.equal(messages.filter(row=>row.role==='tool').length,2);
  assert.equal(messages.at(-1).text,'Startup observation');
  assert.equal((await f.lines('exports')).length,mode==='stream'?0:1);
});

test('a binary replaced during startup does not cache the old child transcript under its new identity',{timeout:10000},async t=>{
  const f=await fixture(t,'replaced-binary');await f.open();
  assert.equal(f.runtime.ready,true);assert.equal((await f.lines('exports')).length,0);
  await f.runtime.history.view('one',join(f.root,'config.toml'));
  assert.equal((await f.lines('exports')).length,1,'the replacement exporter must build its own projection');
});

for(const mode of ['incomplete','wrong-order','wrong-count'])test('restore '+mode+' never exposes an editable incomplete transcript',{timeout:10000},async t=>{
  const f=await fixture(t,mode);
  await assert.rejects(f.open(),/restored transcript/);
  assert.equal(f.runtime.ready,false);assert.equal((await f.lines('exports')).length,0,'a broken advertised stream is not hidden by another export');
});

test('Host context is acknowledged once and tasks carry only original user text',{timeout:10000},async t=>{
  const f=await fixture(t,'stream');await f.open();
  await f.workbench.send('one','A small first task.');
  for(let i=0;i<100&&!f.runtime.ready;i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(f.runtime.ready,true);
  await f.workbench.send('one','A small second task.');
  for(let i=0;i<100&&!f.runtime.ready;i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.deepEqual((await f.lines('tasks')).map(JSON.parse),['A small first task.','A small second task.']);
  const hosts=(await f.lines('hosts')).map(JSON.parse);
  assert.equal(hosts.length,1);assert.match(hosts[0].text,/Agent operating guide:/);assert.match(hosts[0].text,/fixture-model/);
  assert.equal(f.runtime.state().messages.filter(row=>row.role==='user').at(-1).text,'A small second task.');
});

test('an absolute path starts a task and repeated knowledge grants are per input',async t=>{
  const f=await fixture(t,'stream');await f.open();
  const grant={cards:[{id:'O-0123456789abcdef01234567',content:'Checked two files'}],sources:[]};
  const names=['Check the files','/tmp/notes.md compare the two files','  /context/other.md find the missing title  '];
  for(const text of names) {
    await f.workbench.send('one',text,undefined,undefined,false,{knowledge:()=>text===names[2]?undefined:grant});
    for(let i=0;i<100&&!f.runtime.ready;i++)await new Promise(resolve=>setTimeout(resolve,10));
    assert.equal(f.runtime.ready,true);
  }
  assert.deepEqual((await f.lines('hosts')).map(line=>JSON.parse(line).knowledge),[grant,grant,undefined]);
  assert.deepEqual((await f.lines('tasks')).map(JSON.parse),names);
  await f.workbench.send('one','  /context  ');
  for(let i=0;i<100&&!f.runtime.ready;i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(JSON.parse((await f.lines('tasks')).at(-1)),'/context');
  assert.equal((await f.lines('hosts')).length,3);
});

for(const mode of ['reject-host','no-ack','wrong-host'])test('Host '+mode+' prevents task delivery',{timeout:10000},async t=>{
  const f=await fixture(t,mode);await f.open();
  await assert.rejects(f.workbench.send('one','This must not reach the model.'),/Fixture host update|Host context/);
  assert.deepEqual(await f.lines('tasks'),[]);
});

test('legacy binaries keep the existing host suffix and never receive unknown host controls',{timeout:10000},async t=>{
  const f=await fixture(t,'legacy');await f.open();await f.workbench.send('one','Legacy task.');
  for(let i=0;i<100&&!f.runtime.ready;i++)await new Promise(resolve=>setTimeout(resolve,10));
  const tasks=(await f.lines('tasks')).map(JSON.parse);
  assert.equal(tasks.length,1);assert.match(tasks[0],/^Legacy task\./);assert.match(tasks[0],/Agent operating guide:/);
  assert.deepEqual(await f.lines('hosts'),[]);
});
