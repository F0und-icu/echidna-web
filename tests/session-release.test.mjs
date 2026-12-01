import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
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
  const root=await mkdtemp(join(tmpdir(),'echidna-session-release-')),binary=join(root,'fixture-cli'),configuration=join(root,'config.toml');
  await writeFile(configuration,config);
  await writeFile(binary,`#!${process.execPath}
const fs=require('node:fs'),mode=${JSON.stringify(mode)};
const emit=(type,data)=>console.log(JSON.stringify({v:1,type,...data}));
const prompt=()=>emit('input',{mode:'task'});
emit('session',{session_id:'fixture'});prompt();
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  fs.appendFileSync('received',line+'\\n');
  if(line==='/agent')emit('message',{text:JSON.stringify({session_id:'fixture',agent_id:'writer',definition_digest:'fixture-digest',memory:'project',source:{kind:'builtin',template:'technical_writing'},research_enabled:false,...(mode==='unadvertised'?{}:{session_release:true})})});
  else if(line==='/session release'){
    if(mode==='unsupported')emit('message',{text:'Unknown command: /session release'});
    else if(mode==='rejected')emit('session_release',{session_id:'fixture',status:'rejected',message:'A live background job still owns this Session.'});
    else {
      const acknowledgement={v:1,type:'session_release',session_id:'another-session',status:'released',message:'Wrong owner fixture.'};
      if(mode==='post-ack-error') {
        process.stdout.write(JSON.stringify({...acknowledgement,session_id:'fixture'})+'\\n'+JSON.stringify(acknowledgement)+'\\n',()=>process.exit(0));return;
      }
      process.stdout.write(JSON.stringify(acknowledgement)+'\\n',()=>process.exit(7));return;
    }
  }
  prompt();
});
`,{mode:0o700});
  const archive=new Archive(join(root,'display','display.sqlite3')),workbench=new Workbench(binary,root,configuration,archive,true);
  t.after(async()=>{try{await workbench.runtime.close();}finally{archive.close();await rm(root,{recursive:true,force:true});}});
  await workbench.switch(null);
  return {root,workbench,runtime:workbench.runtime};
}

for(const mode of ['unadvertised','unsupported','rejected'])test('native release '+mode+' is visible and keeps the current process open',{timeout:10000},async t=>{
  const {root,runtime}=await fixture(t,mode),process=runtime.child;
  await assert.rejects(runtime.release(),mode==='unadvertised'?/does not advertise Session release support/:
    mode==='unsupported'?/did not confirm|supporting \/session release/:/live background job/);
  assert.equal(runtime.child,process);assert.equal(runtime.active,true);assert.equal(runtime.ready,true);assert.equal(runtime.session,'fixture');
  assert.equal(runtime.state().requests.length,0);
  const commands=(await readFile(join(root,'received'),'utf8')).trimEnd().split('\n');
  assert.equal(commands.filter(line=>line==='/session release').length,mode==='unadvertised'?0:1,
    'an unadvertised command is never written; supported release is requested once without implicit retry');
});

test('a release acknowledgement for another Session can never report success',{timeout:10000},async t=>{
  const {runtime}=await fixture(t,'wrong-session'),process=runtime.child;
  await assert.rejects(runtime.release(),/Unexpected Echidna Session release acknowledgement|before confirming Session release/);
  assert.equal(runtime.session,'fixture');assert.equal(runtime.state().requests.length,0);
  assert.equal(process.exitCode,7,'a malformed acknowledgement is not treated as a clean release');
});

test('a protocol error after release acknowledgement prevents success even on exit zero',{timeout:10000},async t=>{
  const {runtime}=await fixture(t,'post-ack-error'),process=runtime.child;
  await assert.rejects(runtime.release(),/Cannot read Echidna display: Unexpected Echidna Session release acknowledgement/);
  assert.equal(process.exitCode,0);
  assert.equal(runtime.session,'fixture');
  assert.equal(runtime.state().requests.length,0);
  assert.ok(runtime.state().messages.some(row=>row.state==='error'&&row.text.includes('Unexpected Echidna Session release acknowledgement')));
});
