import assert from 'node:assert/strict';
import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {chmod,mkdtemp,readFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Archive} from '../dist/server/storage/archive.js';
import {startDemo} from '../dist/server/demo/project.js';
import {application} from '../dist/server/http/routes.js';
import {Workbench} from '../dist/server/workbench.js';
import {reserve,remaining} from '../dist/server/terminals/slots.js';

const binary=process.env.ECHIDNA_BIN;
const options={skip:!binary&&'Set ECHIDNA_BIN to exercise the real operator terminal',timeout:30000};
// Scope the OS quota locks to this test process, away from open workbenches.
const isolated=await mkdtemp(join(tmpdir(),'term-'));
process.env.HOME=isolated;
test.after(()=>rm(isolated,{recursive:true}));

async function fixture(t){
  const demo=await startDemo(binary);
  const archive=new Archive(join(demo.root,'cache','display.sqlite3'));
  const workbench=new Workbench(binary,demo.project,demo.config,archive);
  const app=application(workbench);
  t.after(async()=>{
    try{await app.close();await workbench.runtime.close();archive.close();}finally{await demo.close();}
  });
  const origin=await app.listen({host:'127.0.0.1',port:0});
  const key=app.launchFragment.slice('#inspector='.length);
  async function terminal(body,expected=200,secret=key){
    const res=await fetch(origin+'/api/terminals',{method:body?'POST':'GET',
      headers:{'X-Echidna-Inspector':secret,'Content-Type':'application/json',Origin:origin},body:JSON.stringify(body)});
    const result=await res.json();
    if(Array.isArray(expected))assert.ok(expected.includes(res.status),result.error);
    else assert.equal(res.status,expected,result.error);
    return result;
  }
  return {project:demo.project,terminal};
}

test('user terminals are private and addressable only by the current explicit attachment',options,async t=>{
  const {terminal,project}=await fixture(t);
  await terminal(undefined,403,'missing');
  await terminal({action:'create',name:'No authority'},403,'missing');
  const create={action:'create',name:'Editor'};
  const one=await terminal(create),two=await terminal(create);
  assert.notEqual(one.id,two.id);
  const inventory=await terminal();
  assert.equal(inventory.projectFree,0);
  assert.equal(inventory.terminals.length,2);
  assert.ok(inventory.terminals.every(t=>t.name==='Editor'&&t.owner&&t.state==='live'&&t.observedAt&&!('lease' in t)));
  await terminal(create,409);
  await terminal({action:'write',id:two.id,lease:one.lease,text:'wrong'},409);
  await terminal({action:'history',id:one.id},409);
  await terminal({action:'close',id:one.id},400);
  await terminal({action:'write',...one,text:'printf draft > continued'});
  const next=await terminal({action:'attach',id:one.id});
  assert.notEqual(next.lease,one.lease);
  await terminal({action:'write',...one,text:'stale'},409);
  await terminal({action:'write',...next,text:'\rprintf "RESULT-%s" 17; exit 7\r'});
  let after=0,output='',screen;
  do {
    screen=await terminal({action:'read',...next,after});
    output+=Buffer.from(screen.data,'base64').toString();
    after=screen.next;
  }while(screen.terminal.state==='live');
  assert.equal(screen.terminal.exitCode,7);
  assert.match(output,/RESULT-17/);
  assert.equal(await readFile(join(project,'continued'),'utf8'),'draft');
  await terminal({action:'attach',id:one.id},409);
  await terminal({action:'write',...next,text:'wrong'},409);
  const history=await terminal({action:'history',id:one.id});
  assert.equal(history.terminal.observedAt,screen.terminal.observedAt);
  assert.ok(!('lease' in history));
  assert.equal(history.data,screen.data);
  const detached=await terminal({action:'close',id:two.id,confirm:two.id});
  assert.equal(detached.state,'exited');
  assert.equal((await terminal()).projectFree,2);
  assert.deepEqual((await terminal()).terminals.map(t=>t.id),[one.id,two.id]);
});

test('leaving a terminal preserves it, an exited record only has the last 16 KiB and cannot receive input',options,async t=>{
  const {terminal}=await fixture(t);
  const view=await terminal({action:'create',name:'Local log'});
  await terminal({action:'detach',...view});
  await terminal({action:'write',...view,text:'old'},409);
  const current=await terminal({action:'attach',id:view.id});
  await terminal({action:'write',...current,text:'printf EARLY; yes x | head -c 40000; printf LATE; exit\r'});
  let after=0,reply;
  do{
    reply=await terminal({action:'read',...current,after});
    after=reply.next;
  }while(reply.terminal.state==='live');
  const past=await terminal({action:'history',id:view.id});
  const preview=Buffer.from(past.data,'base64');
  assert.equal(past.terminal.state,'exited');
  assert.equal(past.terminal.trimmed,true);
  assert.equal(preview.length,16*1024);
  assert.equal(past.terminal.cachedBytes,preview.length);
  assert.ok(!preview.includes('EARLY')&&preview.includes('LATE'));
  assert.equal(reply.data,past.data);
  assert.equal(reply.terminal.observedAt,past.terminal.observedAt);
});

test('terminal history and in-flight reads lose visibility when project ownership checks fail',options,async t=>{
  const {terminal,project}=await fixture(t);
  const current=await terminal({action:'create',name:'Private local title'});
  const control=join(project,'.echidna'),mode=(await stat(control)).mode;
  await chmod(control,0o777);
  try {
    for(const body of [undefined,{action:'read',...current,after:0},{action:'write',...current,text:'hello'}]) {
      const failure=await terminal(body,403);
      assert.doesNotMatch(JSON.stringify(failure),/Private local title|project-|lease|observedAt/);
    }
  }finally{await chmod(control,mode);}
  await terminal({action:'write',...current,text:'stale'},409);
  const next=await terminal({action:'attach',id:current.id});
  assert.notEqual(next.lease,current.lease);
});

test('terminal input saturation rejects new keys and still permits explicit close',options,async t=>{
  const {terminal}=await fixture(t);
  const view=await terminal({action:'create',name:'Paused reader'});
  const write=text=>({action:'write',...view,text});
  await terminal(write("stty raw -echo; printf 'READY-%s' START; exec sleep 12\r"));
  let after=0,buffer='';
  while(!buffer.includes('READY-START')){
    const frame=await terminal({action:'read',...view,after});
    after=frame.next;
    buffer+=Buffer.from(frame.data,'base64').toString();
  }
  await terminal(write('x'.repeat(32768)));
  let reply;
  for(let i=0;i<48;i++){
    reply=await terminal(write('y'),[200,409]);
    if(reply.error)break;
  }
  assert.match(reply.error,/queue full/);
  assert.equal((await terminal()).terminals[0].state,'live');
  const start=performance.now();
  assert.equal((await terminal({action:'close',id:view.id,confirm:view.id})).state,'exited');
  assert.ok(performance.now()-start<5000);
  assert.equal((await terminal()).projectFree,2);
});

test('project and global slots count across independent owners and release without idle eviction',()=>{
  const held=[];
  try{
    const a='scope-1',b='scope-2',c='scope-3';
    held.push(reserve(a),reserve(a));
    assert.throws(()=>reserve(a),/slots are in use/);
    held.push(reserve(b),reserve(b));
    assert.deepEqual(remaining(c),{projectFree:2,globalFree:0});
    const url=new URL('../dist/server/terminals/slots.js',import.meta.url);
    const available=execFileSync(process.execPath,['--input-type=module','-e',
      `import {remaining} from '${url}';console.log(JSON.stringify(remaining('scope-1')))`],
      {env:{...process.env,TMPDIR:isolated},encoding:'utf8'});
    assert.deepEqual(JSON.parse(available),{projectFree:0,globalFree:0});
    assert.throws(()=>reserve(c),/slots are in use/);
    held.pop().close();
    held.push(reserve(c));
    assert.equal(remaining(c).globalFree,0);
  }finally{for(const slot of held)slot.close();}
});
