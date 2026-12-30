import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {appendFileSync,chmodSync,linkSync,mkdirSync,mkdtempSync,realpathSync,rmSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {CommandOutput} from '../dist/server/storage/command-output.js';
import {TerminalFeed,terminalSelection} from '../dist/server/terminals/observations.js';

const start={pty_session_id:'pty:1',program:'python3',cwd:'.',pid:91,status:'running'};
const frame=(bytes,overrides={})=>({...start,exit_code:null,exit_reason:null,read_error:null,observed_bytes:bytes.length,
  data:bytes.subarray(-32768).toString('base64'),...overrides});
const decode=report=>Buffer.from(report.preview.data,'base64').toString();

function fixture(t){
  const root=realpathSync(mkdtempSync(join(tmpdir(),'echidna-pty-'))),control=join(root,'.echidna');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(control);
  writeFileSync(join(control,'project.toml'),'project_id="test"\ncanonical_root='+JSON.stringify(root)+'\n');
  const file=session=>join(control,'sessions',session,'events.jsonl');
  for(const session of ['first','second']){
    mkdirSync(join(control,'sessions',session),{recursive:true});
    writeFileSync(file(session),'');
  }
  const events=new CommandOutput(root),driver={terminals:new TerminalFeed(),session:'first',acceptingCommands:true};
  const append=(tool_name,output,output_captures=[],session='first')=>appendFileSync(file(session),JSON.stringify({
    stream_id:'session:'+session,event_type:'tool.execution_outcome_recorded',occurred_at:'unix:1798416000.3456789',
    payload:{receipt:{output_captures},result:{tool_name,output,status:'succeeded'}}
  })+'\n');
  const read=(selection={},session='first')=>events.terminals(session,{after:0,...selection},()=>driver);
  return {control,append,read,driver,file};
}

test('input observations include new output without exposing keystrokes or fabricating liveness for old writes',async t=>{
  const {append,read}=fixture(t);
  append('start_pty',start);
  append('input_pty',{pty_session_id:start.pty_session_id,bytes_written:3});
  assert.equal((await read()).terminals[0].state,'unconfirmed');
  append('input_pty',{...start,bytes_written:3,completion:null,output:{data:'result',offset:23,read_error:null,truncated:false}});
  const report=await read();
  assert.equal(decode(report),'result');
  assert.equal(report.terminals[0].truncated,true);
  assert.equal(report.terminals[0].state,'unconfirmed');
});

test('a PTY event stream never follows its file identity to a different Session',async t=>{
  const {append,read,file}=fixture(t);
  append('start_pty',start);
  append('poll_pty',{...start,completion:null,output:{data:'first only',offset:0,read_error:null,truncated:false}});
  assert.equal(decode(await read()),'first only');
  unlinkSync(file('second'));
  linkSync(file('first'),file('second'));
  await assert.rejects(read({},'second'),/different Session/);
  assert.equal(decode(await read()),'first only');
});

test('only a selected Session start can match its own live feed and loss of the driver removes liveness',async t=>{
  const {append,read,driver,control}=fixture(t);
  driver.terminals.observe(frame(Buffer.from('running')));
  assert.deepEqual((await read()).terminals,[]);
  append('start_pty',start);
  append('start_pty',{pty_session_id:'pty:old',cwd:'old'},[],'second');
  const [live,other,again]=await Promise.all([read(),read({},'second'),read()]);
  assert.deepEqual(live,again);
  assert.equal(decode(live),'running');
  assert.equal(live.terminals[0].source,'runtime');
  assert.deepEqual(other.terminals.map(r=>[r.id,r.state,r.source,r.pid]),[['pty:old','unconfirmed','history',null]]);
  driver.acceptingCommands=false;
  const record=await read();
  assert.equal(record.terminals[0].state,'unconfirmed');
  assert.equal(record.terminals[0].observedAt,new Date(1798416000003).toISOString());
  assert.equal(decode(record),'');
  chmodSync(control,0o777);
  await assert.rejects(read(),{statusCode:403});
});

test('PTY previews use byte cursors, identify gaps and never leak a different handle',async t=>{
  const {append,read,driver}=fixture(t);
  append('start_pty',start);
  const id=start.pty_session_id;
  driver.terminals.observe(frame(Buffer.from('你好 world')));
  assert.equal(decode(await read({id,after:6})),' world');
  assert.equal(decode(await read({id,after:12})),'');
  const bytes=Buffer.from('x'.repeat(40000)+'last');
  driver.terminals.observe(frame(bytes));
  const next=await read({id,after:12});
  assert.equal(next.preview.start,bytes.length-32768);
  assert.equal(next.preview.next,bytes.length);
  assert.equal(next.terminals[0].truncated,true);
  assert.equal(decode(next),bytes.subarray(-32768).toString());
  append('start_pty',{...start,pty_session_id:'pty:2',pid:99});
  driver.terminals.observe(frame(Buffer.from('other'),{pty_session_id:'pty:2',pid:99}));
  assert.equal(decode(await read({id,after:40000})),'last');
  assert.equal(decode(await read({id:'pty:2'})),'other');
  assert.throws(()=>driver.terminals.observe(frame(bytes,{data:'!'})),/preview/);
  assert.throws(()=>terminalSelection({after:'-1'}),/offset/);
  assert.throws(()=>terminalSelection({id:['a','b']}),/PTY ID/);
});

test('an empty poll preserves prior text, a saved exit supersedes a late running frame, and stored bytes are verified',async t=>{
  const {append,read,control,driver}=fixture(t);
  append('start_pty',start);
  for(const [offset,data] of [[0,'(Pdb)'],[5,'']])
    append('poll_pty',{...start,completion:null,output:{data,offset,read_error:null,truncated:false}});
  const paused=await read();
  assert.equal(paused.terminals[0].state,'unconfirmed');
  assert.equal(decode(paused),'(Pdb)');
  const bytes=Buffer.from('z'.repeat(33000)+'exit'),blob_id=createHash('sha256').update(bytes).digest('hex');
  const directory=join(control,'artifacts/blobs/sha256');
  mkdirSync(directory,{recursive:true});
  writeFileSync(join(directory,blob_id),bytes);
  driver.terminals.observe(frame(Buffer.from('running')));
  const completion={pty_session_id:start.pty_session_id,status:'failed',exit_code:7,exit_reason:'pty_process_exited_nonzero'};
  append('poll_pty',{...start,status:'failed',completion},[{stream:'pty',child_index:null,blob_id,retained_bytes:bytes.length,
    observed_bytes:bytes.length,complete:true,read_error:null}]);
  const ended=await read();
  assert.deepEqual(ended.terminals.map(r=>[r.state,r.exitCode,r.truncated]),[['failed',7,true]]);
  assert.equal(decode(ended),bytes.subarray(-32768).toString());
  writeFileSync(join(directory,blob_id),Buffer.alloc(bytes.length));
  await assert.rejects(read(),/does not match/);
});

test('a mismatched completion never proves a terminal outcome',async t=>{
  const {append,read}=fixture(t);
  append('start_pty',start);
  append('stop_pty',{...start,status:'cancelled',completion:{status:'cancelled',pty_session_id:'other'}});
  await assert.rejects(read(),/does not match/);
});

test('script reservations split only on evidence and each linked pane has its own byte cursor',async t=>{
  const {append,read,driver}=fixture(t);
  const id=start.pty_session_id,peer='pty:2',child={pty_session_id:peer,pid:92,program:'sh'};
  append('start_pty',{...start,companion_id:peer});
  driver.terminals.observe(frame(Buffer.from('parent abc')));
  const first=await read({split:'auto'});
  assert.equal(first.terminals.length,1);
  assert.equal(first.companion,undefined);
  driver.terminals.observe(frame(Buffer.from('child xyz'),child));
  const both=await read(terminalSelection({id,after:'7',split:'auto',peer,peerAfter:'6'}));
  assert.equal(both.terminals.find(t=>t.id===peer).parentId,id);
  assert.equal(decode(both),'abc');
  assert.equal(Buffer.from(both.companion.data,'base64').toString(),'xyz');
  assert.equal((await read({id:peer,split:'on'})).companion.id,id);
  assert.equal((await read({id})).companion,undefined);
  assert.equal((await read({metadataOnly:true})).preview,null);
  assert.throws(()=>terminalSelection({split:'on',peerAfter:'-1'}),/offset/);
  assert.throws(()=>terminalSelection({split:'bad'}),/split/);
  const completion={pty_session_id:peer,status:'completed',exit_code:0,exit_reason:'pty_process_completed'};
  append('poll_pty',{...completion,completion,companion:{parent:id,pid:92,program:'sh'},
    output:{data:'child saved',read_error:null,truncated:false,offset:0}});
  driver.acceptingCommands=false;
  const past=await read({id:peer,split:'auto'});
  assert.equal(past.companion,undefined);
  assert.equal(decode(past),'child saved');
  assert.deepEqual(past.terminals.map(t=>[t.id,t.source,t.state]),[[peer,'history','completed'],[id,'history','unconfirmed']]);
  assert.equal((await read({id,split:'on'})).companion.id,peer);
});

test('a foreign poll cannot fabricate an associated terminal',async t=>{
  const {append,read}=fixture(t);
  append('start_pty',{...start,companion_id:'pty:2'});
  append('poll_pty',{pty_session_id:'pty:2',companion:{parent:'foreign',pid:92,program:'sh'}});
  await assert.rejects(read(),/not reserved by this Session/);
});
