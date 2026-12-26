import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {join} from 'node:path';
import {office} from '../scripts/capability-demo.mjs';
import {startDemo} from '../dist/server/demo/project.js';
import {application} from '../dist/server/http/routes.js';
import {Archive} from '../dist/server/storage/archive.js';
import {Workbench} from '../dist/server/workbench.js';

const binary=process.env.ECHIDNA_BIN;
const options={skip:!binary&&'Set ECHIDNA_BIN to test the native snapshot',timeout:60000};
const subject=(snapshot,id)=>snapshot.subjects.find(row=>row.subject_id===id);

test('capability inspector uses the native offline view, audit attempts and changes',options,async t=>{
  const demo=await office(binary);
  t.after(demo.close);
  const calls=demo.requests();
  assert.ok(calls>0);
  const url=demo.address+'/api/capabilities';
  const read=async suffix=>{
    const response=await fetch(url+suffix);
    assert.equal(response.status,200);
    assert.equal(response.headers.get('cache-control'),'no-store');
    return response.json();
  };
  const snapshot=await read(''),cli=await demo.read();
  assert.equal(snapshot.generation,cli.generation);
  assert.equal(snapshot.as_of,cli.as_of);
  assert.deepEqual(snapshot.subjects,cli.subjects);
  assert.equal(snapshot.evidence,null);
  const primary=snapshot.subjects.find(s=>s.data.provider==='primary'&&s.data.config_id);
  assert.equal(primary.state,'recent_success');
  assert.equal(primary.data.service.attempts,calls);
  assert.ok(primary.data.service.input_tokens>0&&primary.data.service.output_tokens>0);
  assert.equal(snapshot.unassigned_audits.length,0);
  const archive=snapshot.subjects.find(s=>s.data.provider==='archive');
  assert.equal(archive.display_name,primary.display_name);
  assert.equal(archive.state,'unconfirmed');
  assert.equal(archive.data.service.last.outcome,'success');
  assert.notEqual(archive.data.channel,primary.data.channel);
  assert.equal(subject(snapshot,'document:A-018').state,'conflict');
  assert.equal(subject(snapshot,'document:A-019').state,'unverified');
  const activity=subject(snapshot,'activity:amount');
  const quality=activity.data.quality;
  assert.deepEqual([quality.schema_valid,quality.outputs,quality.correct_among_checked,quality.checked],[98,100,15,20]);
  assert.deepEqual(quality.correct_bounds,[15,95]);
  assert.equal(quality.accuracy_all,null);
  const detail=await read('?subject=document%3AA-017');
  assert.deepEqual(detail.evidence,(await demo.read('--subject','document:A-017')).evidence);
  assert.equal(detail.subjects.length,1);
  assert.equal(detail.evidence[0].supersedes,'total-A-017');
  assert.equal(detail.evidence[1].freshness,'superseded');
  const delta=await read('?since='+demo.initial.generation);
  assert.equal(delta.has_updates,true);
  const document=delta.changes.find(c=>c.subject_id==='document:A-017');
  assert.ok(document.differences.some(d=>d.before==='180.00'&&d.after==='108.00'));
  assert.equal(document.cause.event_id,'verified-A-017');
  await demo.correct();
  const latest=await read('?subject=activity:amount&since='+snapshot.generation);
  assert.equal(latest.changes.length,1);
  assert.equal(latest.changes[0].cause.supersedes,'delivery-16');
  assert.equal(latest.changes[0].after.conclusion.quality.correct_among_checked,16);
  assert.equal(latest.changes[0].after.conclusion.quality.checked,20);
  assert.equal(demo.requests(),calls,'all profile and history queries are local');
  assert.doesNotMatch(JSON.stringify([snapshot,detail,latest]),/offline-demo|127\.0\.0\.1|Summarize the field notes|Authorization: Bearer/);
  const chats=await readFile(join(demo.project,'.echidna','project.toml'),'utf8');
  assert.ok(chats.includes(cli.scope));
  const session=primary.data.service.last.event_id.split(':')[2];
  await demo.command('session','delete',session);
  const withoutChat=await read('?subject='+encodeURIComponent(primary.subject_id));
  assert.equal(withoutChat.subjects[0].data.service.attempts,0);
  assert.equal(withoutChat.subjects[0].data.configured_at,primary.data.configured_at);
  assert.ok(!JSON.stringify(withoutChat).includes(session));
  const independent=await read('?since=2');
  assert.ok(independent.changes.some(c=>c.cause?.event_id==='corrected-16'));
  assert.ok(!JSON.stringify(independent).includes(session));
  assert.equal(subject(await read(''),'document:A-017').state,'confirmed');
});

test('a private project requires its own launch link and reads only the applied configuration',options,async t=>{
  const demo=await startDemo(binary);
  const archive=new Archive(join(demo.root,'display','display.sqlite3'));
  const bench=new Workbench(binary,demo.project,demo.config,archive);
  const app=application(bench);
  t.after(async()=>{try{await app.close();}finally{archive.close();await demo.close();}});
  await bench.runtime.discover();
  await bench.switch(null);
  const address=await app.listen({host:'127.0.0.1',port:0});
  const url=address+'/api/capabilities';
  const key=new URLSearchParams(app.launchFragment.slice(1)).get('inspector');
  assert.ok(key);
  for(const suffix of ['','?since=0','?subject=document:A-017']){
    for(const headers of [{},{'X-Echidna-Inspector':'another-instance'}]){
      const denied=await fetch(url+suffix,{headers});
      assert.equal(denied.status,403);
      assert.doesNotMatch(await denied.text(),/fixture-text|subject_id|evidence|scope|generation|A-017/);
    }
  }
  const read=async()=>{
    const res=await fetch(url,{headers:{'X-Echidna-Inspector':key}});
    assert.equal(res.status,200);
    const view=await res.json();
    assert.ok(!JSON.stringify(view).includes(key));
    return view;
  };
  const original=await read();
  const runtime=bench.runtime;
  const saved=runtime.configuration.info().path;
  const initial=await readFile(saved,'utf8');
  await writeFile(saved,initial.replace('fixture-text','fixture-pending'));
  assert.notEqual(runtime.configuration.read().revision,runtime.appliedRevision);
  assert.deepEqual((await read()).subjects,original.subjects);
  await runtime.reloadModels(runtime.session,runtime.configuration.read().revision);
  assert.ok((await read()).subjects.some(m=>m.display_name==='fixture-pending'));
});

test('capability access is local, read-only, scoped and revoked on source removal',options,async t=>{
  const demo=await office(binary);
  t.after(demo.close);
  const url=demo.address+'/api/capabilities';
  for(const suffix of ['?scope=other','?project=..','?config=other','?subject=--help','?since=-1','?since=1&since=2']){
    const res=await fetch(url+suffix);
    assert.equal(res.status,400);
    assert.doesNotMatch(await res.text(),/A-017|Invoice|event_id|generation":/);
  }
  assert.equal((await fetch(url,{headers:{origin:'https://unrelated.invalid'}})).status,403);
  assert.equal((await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status,404);
  const feed=JSON.parse(await readFile(demo.source,'utf8'));
  const snapshot=await (await fetch(url)).json();
  await rm(join(demo.project,'A-018.txt'));
  const removed=await (await fetch(url+'?since=0')).text();
  assert.doesNotMatch(removed,/A-018|268\.00|286\.00/);
  const missing=await fetch(url+'?subject=document:A-018');
  assert.ok(!missing.ok);
  assert.doesNotMatch(await missing.text(),/A-018|268\.00|286\.00/);
  await writeFile(demo.source,JSON.stringify({...feed,scope_id:'unrelated'}));
  const other=await fetch(url+'?since='+snapshot.generation);
  assert.ok(!other.ok);
  assert.doesNotMatch(await other.text(),/A-017|108\.00|Invoice|event_id|subject_id/);
});

test('natural failed attempts record observed status and Retry-After without body content',options,async t=>{
  const demo=await office(binary);
  t.after(demo.close);
  let status=429;
  const server=createServer((req,res)=>{
    req.resume();
    res.writeHead(status,{'Retry-After':'90','Content-Type':'application/json'});
    res.end(JSON.stringify({error:{message:'private fixture diagnostic'}}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const config=(await readFile(demo.config,'utf8')).replace(/127\.0\.0\.1:\d+/,'127.0.0.1:'+server.address().port);
  await writeFile(demo.config,config);
  for(const [code,current,attempts] of [[429,'rate_limited',1],[403,'credential_restricted',2],[400,'recent_failure',3]]){
    status=code;
    const command=demo.command('chat','--output-format','jsonl');
    command.child.stdin.end('Test status.\n/exit\n');
    await assert.rejects(command,{code:1});
    const snapshot=await demo.read();
    const model=snapshot.subjects.find(m=>m.data.provider==='primary'&&m.data.config_id);
    assert.equal(model.state,current);
    const {service}=model.data;
    assert.equal(service.attempts,attempts);
    assert.equal(service.input_tokens,null);
    assert.equal(service.output_tokens,null);
    if(code===429){
      const interval=Date.parse(service.last.valid_until)-Date.parse(service.last.observed_at);
      assert.ok(interval>80000&&interval<=90000);
    }
    const detail=await demo.read('--subject',model.subject_id);
    assert.equal(detail.evidence.length,attempts);
    assert.doesNotMatch(JSON.stringify(detail),/private fixture diagnostic|Test status|offline-demo|127\.0\.0\.1/);
  }
});
