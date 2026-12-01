import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {promisify} from 'node:util';
import test from 'node:test';
import {Archive} from '../dist/server/storage/archive.js';
import {Workbench} from '../dist/server/workbench.js';
import {startDemo,demoEvents} from '../dist/server/demo/project.js';

const binary=process.env.ECHIDNA_BIN;
test('native Host persists once, follows model selection and restores without a second export',
  {skip:!binary&&'Set ECHIDNA_BIN for native Host verification',timeout:120000},async t=>{
  const requests=[];
  const demo=await startDemo(binary,{events(wire,n){requests.push(wire);return demoEvents(wire,n);}});
  const archive=new Archive(join(demo.root,'host-display','display.sqlite3'));
  const bench=new Workbench(binary,demo.project,demo.config,archive,true);
  t.after(async()=>{try{await bench.runtime.close();}finally{archive.close();await demo.close();}});
  const ready=async()=>{
    for(let i=0;i<700;i++) {if(bench.runtime.ready)return;await wait(20);}
    assert.fail('Native did not return to the ready boundary.');
  };
  await bench.switch(null);const session=bench.runtime.session;
  assert.equal(bench.runtime.supportsHostContext,true);
  const events=async()=>(await readFile(join(demo.project,'.echidna','sessions',session,'events.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
  const hostEvents=async()=>(await events()).filter(event=>event.event_type==='session.host_context_applied');
  for(const text of ['Summarize the first notes.','Continue with the same notes.']) {
    await bench.send(session,text);await ready();
  }
  assert.equal((await hostEvents()).length,1,'unchanged guidance must not add a durable event per task');
  const settings=await bench.composer(session);
  await bench.composer(session,{revision:settings.revision,resourcesRevision:settings.resourcesRevision,
    provider:settings.provider,model:'fixture-alternate',effort:'high'});
  await bench.send(session,'Use the selected model for these notes.');await ready();
  assert.equal((await hostEvents()).length,2);
  const primary=requests.filter(request=>request.tools?.length);
  assert.ok(primary.length>=3);
  for(const request of primary) {
    assert.match(JSON.stringify(request),/Agent operating guide:/,'Host guidance stays in actual Full requests');
    for(const item of request.input.filter(item=>item.role==='user'))
      assert.doesNotMatch(JSON.stringify(item),/Agent operating guide:/,'ordinary user History remains user content');
  }
  assert.match(JSON.stringify(primary.at(-1)),/fixture-alternate/);
  for(const request of requests.filter(request=>!request.tools?.length))
    assert.doesNotMatch(JSON.stringify(request),/Agent operating guide:/,'selector candidates must not accumulate Host guidance');
  const captures=archive.requests(session).map(row=>archive.request(session,row.id));
  assert.ok(captures.some(row=>row.body?.includes('Agent operating guide:')),'Requests retains sent Host content');
  const exported=JSON.parse((await promisify(execFile)(binary,['--config',demo.config,'session','export','--format','json',session],
    {cwd:demo.project,maxBuffer:16*1024*1024})).stdout);
  const before=bench.state().messages.filter(row=>row.role==='user'||row.role==='assistant').map(row=>row.text);
  await bench.runtime.close();
  bench.runtime.history.read=async()=>{assert.fail('A new Native resume must supply its validated transcript without export.');};
  await bench.switch(session);
  assert.deepEqual(bench.state().messages.filter(row=>row.role==='user'||row.role==='assistant').map(row=>row.text),before);
  assert.ok(exported.transcript.length>before.length,'fixture contains paired tool history');
  await bench.send(session,'Continue after reopening.');await ready();
  assert.equal((await hostEvents()).length,2,'unchanged Host after process restart is a native no-op');
});
