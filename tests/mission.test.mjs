import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {chmod,mkdir,readFile,rename,stat,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';
import {Archive} from '../dist/server/storage/archive.js';
import {startDemo,demoEvents} from '../dist/server/demo/project.js';
import {application} from '../dist/server/http/routes.js';
import {Workbench} from '../dist/server/workbench.js';
import {withoutModelContext} from '../dist/server/settings/model-context.js';

const binary=process.env.ECHIDNA_BIN;
const options={skip:!binary&&'Set ECHIDNA_BIN to exercise native mission Sessions',timeout:120_000};
const response=(number,text)=>[{type:'response.output_text.delta',delta:text},{type:'response.completed',response:{id:'mission-'+number,
  usage:{input_tokens:400,output_tokens:30,input_tokens_details:{cached_tokens:100}}}}];

async function fixture(t,events=(wire,n)=>wire.tools?.length?response(n,'Offline assignment observed.'):demoEvents(wire,n)) {
  const demo=await startDemo(binary,{events,models:['fixture-text','operator-model','specialist-model','operator-next-model','fixture-next'].map(id=>({id}))});
  let archive,workbench,app,origin;
  const start=async()=>{
    archive=new Archive(join(demo.root,'command-test','display.sqlite3'));
    workbench=new Workbench(binary,demo.project,demo.config,archive,true);
    await workbench.runtime.discover();app=application(workbench);origin=await app.listen({host:'127.0.0.1',port:0});
  };
  const stop=async()=>{try{await app.close();}finally{await workbench.runtime.close();archive.close();}};
  await start();t.after(async()=>{try{await stop();}finally{await demo.close();}});
  const get=async(path,expected=200)=>{const res=await fetch(origin+path);assert.equal(res.status,expected,await res.clone().text());return res.json();};
  const board=()=>get('/api/missions');
  const attachment=async(report,index=0,expected=200)=>{
    const res=await fetch(origin+'/api/missions/artifact?report='+report+'&index='+index);
    assert.equal(res.status,expected,await res.clone().text());
    return res.text();
  };
  const send=async(body,expected=200)=>{
    const res=await fetch(origin+'/api/missions/command',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({operation_id:randomUUID(),...body})});
    const result=await res.json();assert.equal(res.status,expected,JSON.stringify(result));return result;
  };
  const request=async(path,body,method='POST')=>{
    const res=await fetch(origin+path,{method,headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    const result=await res.json();assert.equal(res.status,200,JSON.stringify(result));return result;
  };
  const wait=async predicate=>{
    for(let i=0;i<900;i++){const state=await board();if(predicate(state))return state;await delay(40);}
    throw new Error('Mission did not reach the expected boundary: '+JSON.stringify(await board()));
  };
  const mission=()=>send({action:'mission.create',title:'Offline release',goal:'Produce independently checked release notes.',acceptance:['Both deliverables verified'],parallelism:2});
  const worker=id=>send({action:'worker.create',actor:'commander',id,name:id,purpose:'Write and verify an assigned artifact.',persona:'Work precisely within the assigned scope.',methods:'Read inputs, write and check the artifact, submit its report.'});
  const item=(mission,worker,extra={})=>send({action:'task.create',mission,worker,title:'Deliver '+worker,objective:'Write the requested artifact.',
    acceptance:['Artifact contains the requested result'],inputs:[],dependencies:[],resources:[],...extra});
  const submit=async(task,extra={})=>{
    const state=await wait(b=>b.items.find(i=>i.id===task.id).state==='awaiting_report');
    const attempt=state.attempts.findLast(a=>a.item===task.id),path=join(state.workers.find(w=>w.id===task.worker).project,'result.txt');
    await writeFile(path,'Verified offline artifact.');
    const report=await send({action:'report.submit',attempt:attempt.id,summary:'Completed the artifact.',artifacts:[path],limitations:[],
      checks:[{criterion:task.acceptance[0],result:'passed',evidence:[path]}],...extra});
    return {report,attempt,path};
  };
  return {demo,get origin(){return origin;},get,attachment,board,send,request,wait,mission,worker,item,submit,restart:async()=>{await stop();await start();}};
}

test('Mission operator queue IDs follow duplicate text and an upload into the live conversation only',options,async t=>{
  const requests=[];
  const f=await fixture(t,(wire,n)=>{
    requests.push(JSON.stringify(wire));
    return wire.tools?.length?response(n,'Observed.'):demoEvents(wire,n);
  });
  const mission=await f.mission();
  const initial=await f.wait(b=>b.workers[0].ready&&b.inbox.every(m=>m.state==='sent'));
  const session=initial.workers[0].session,text='Review the same note.';
  await f.send({action:'mission.pause',mission:mission.id});
  const send=()=>f.send({action:'worker.send',worker:'commander',session,text});
  const a=await send(),b=await send();
  const data=new FormData();
  data.set('session',session);data.set('text',text);
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMwmdYEAAJOAU0NILKpAAAAAElFTkSuQmCC','base64');
  data.set('image',new Blob([png],{type:'image/png'}),'note.png');
  const upload=await fetch(f.origin+'/api/missions/message?worker=commander',{method:'POST',headers:{Origin:f.origin},body:data});
  assert.equal(upload.status,200,await upload.clone().text());
  const c=await upload.json();
  assert.ok(c.ok);assert.equal(c.state,'queued');
  const ids=[a.id,b.id,c.id];assert.equal(new Set(ids).size,3);
  const inspect=()=>f.get('/api/missions/inspect?worker=commander&session='+session+'&messages=delta');
  const queued=(await f.board()).inbox.filter(m=>m.operatorSession===session);
  assert.deepEqual(queued.map(m=>m.id),ids);
  assert.ok(queued.every(m=>m.state==='queued'));
  assert.ok(!(await inspect()).messages.some(m=>ids.includes(m.inbox_id)));
  await f.send({action:'mission.resume',mission:mission.id});
  await f.wait(b=>b.workers[0].ready&&b.inbox.every(m=>m.state==='sent'));
  const rows=(await inspect()).messages.filter(m=>m.role==='user'&&m.text===text);
  assert.deepEqual(rows.map(m=>m.inbox_id),ids);
  assert.equal(rows[2].image_name,'note.png');
  assert.ok(!requests.some(wire=>ids.some(id=>wire.includes(id))),'display correlation stays out of model input');
});

test('mission Memory lists separate project and Agent notes for the selected worker',options,async t=>{
  const f=await fixture(t);await f.worker('writer');await f.worker('reviewer');
  const writer=(await f.board()).workers.find(worker=>worker.id==='writer'),folder=join(writer.project,'.echidna/memory');
  await mkdir(join(folder,'notes'),{recursive:true});await mkdir(join(folder,'agents/writer/notes'),{recursive:true});
  await writeFile(join(folder,'notes/shared.md'),'# Project observations\n\nProject-level context.');
  await writeFile(join(folder,'agents/writer/notes/checks.md'),'# Writer checks\n\nOnly the selected worker sees this note.');
  await writeFile(join(folder,'agents/writer/decisions.md'),'# Writer decisions');
  const initial=await f.get('/api/missions/memory?worker=writer');
  assert.equal(initial.scope,'agent');assert.equal(initial.path,'core.md');assert.equal(initial.identity,'agent:writer');
  assert.equal(initial.writable,false);assert.deepEqual(initial.documents,['decisions.md','notes/checks.md']);
  const note=await f.get('/api/missions/memory?worker=writer&path=notes%2Fchecks.md');
  assert.match(note.text,/Only the selected worker/);assert.equal(note.writable,false);
  const project=await f.get('/api/missions/memory?worker=writer&scope=project&path=notes%2Fshared.md');
  assert.equal(project.identity,'project');assert.equal(project.writable,false);
  assert.deepEqual(project.documents,['notes/shared.md']);assert.match(project.text,/Project-level context/);
  const peer=await f.get('/api/missions/memory?worker=reviewer&path=notes%2Fchecks.md');
  assert.equal(peer.identity,'agent:reviewer');assert.deepEqual(peer.documents,[]);assert.equal(peer.available,false);
  const missing=await f.get('/api/missions/memory?worker=writer&scope=project&path=notes%2Fchecks.md');
  assert.equal(missing.available,false);assert.deepEqual(missing.documents,['notes/shared.md']);
  await f.get('/api/missions/memory?worker=writer&scope=invalid',400);
  await f.get('/api/missions/memory?worker=writer&path=notes%2F..%2Fcore.md',400);
  await f.get('/api/missions/memory?worker=missing&path=core.md',400);
});

test('mission shares available resources and keeps each Session selection with its operator or commander',options,async t=>{
  const f=await fixture(t),startup=await readFile(f.demo.config,'utf8');
  await f.request('/api/session',{id:null});
  const {session}=await f.get('/api/state'),overview=await f.get('/api/composer?session='+session);
  const selected=await f.request('/api/composer',{session,revision:overview.revision,resourcesRevision:overview.resourcesRevision,provider:overview.provider,model:'operator-model',effort:'high'},'PUT');
  assert.equal(selected.pendingReopen,false);
  assert.equal(await readFile(f.demo.config,'utf8'),startup,'Overview changes stay in the current Session configuration');
  const defaults=(await f.board()).defaults;
  assert.equal(defaults.current.model,'fixture-text');
  await f.mission();
  const commander=await f.send({action:'worker.settings',worker:'commander'});
  assert.deepEqual(commander.current,{model:'fixture-text',effort:null});
  assert.deepEqual(commander.providers,selected.providers,'the same available presets serve both entrances');
  const menu='/api/missions/composer?worker=commander';
  assert.deepEqual(await f.get(menu),commander);
  await f.get(menu+'&catalogs=unknown',400);
  const listing=await f.get('/api/missions/models?worker=commander&provider='+encodeURIComponent(commander.provider));
  const warm=await f.get(menu+'&catalogs=text');
  assert.deepEqual(warm.catalogs[commander.provider],listing);
  assert.equal((await f.get('/api/composer?session='+session+'&catalogs=text')).catalogs[commander.provider],undefined,
    'opening the commander catalog does not seed another project');
  await f.send({action:'worker.create',actor:'commander',id:'incomplete',name:'Incomplete',purpose:'Review.'},400);
  assert.equal((await f.board()).workers.some(w=>w.id==='incomplete'),false);
  const specialist=await f.send({action:'worker.create',actor:'commander',id:'specialist',name:'Specialist',purpose:'Review the assigned evidence.',persona:'Use concise source-linked reviews.',methods:'Read sources, run focused checks, then submit a sourced report.'});
  const persona=await readFile(join(specialist.definition,'..','persona.md'),'utf8');
  assert.match(persona,/You are a persistent Echidna specialist/);
  const operations=await readFile(join(specialist.definition,'..','capability.md'),'utf8');
  assert.match(operations,/inspect --summary/);
  assert.doesNotMatch(operations,/Actions and fields/);
  assert.match((await f.get('/api/missions/help')).guide,/Actions and fields/);
  assert.match(persona,/Submit the report using the native report_submit tool/);
  assert.match(persona,/## Specialist role\nUse concise source-linked reviews\./);
  let child=await f.send({action:'worker.settings',worker:specialist.id});
  assert.deepEqual(child.current,{model:'fixture-text',effort:null});
  const mainSelection={revision:commander.revision,resourcesRevision:commander.resourcesRevision,provider:commander.provider,model:'forbidden-main-model',effort:'low'};
  await f.send({action:'worker.configure',worker:specialist.id,selection:{revision:child.revision,provider:child.provider,model:'forbidden-operator-edit',effort:'low'}},409);
  for(const action of ['worker.open','worker.stop','worker.send'])await f.send({action,worker:specialist.id,text:'Bypass the main Session'},409);
  const childCatalog=await f.get('/api/missions/guidance?worker='+specialist.id);
  const beforeGuide=await f.board();
  const childGuide=await f.get('/api/missions/guidance?worker='+specialist.id+'&operating=true');
  assert.match(childGuide.text,/The commander manages your source instructions/);
  const mainGuide=await f.get('/api/missions/guidance?worker=commander&operating=true');
  assert.match(mainGuide.text,/You manage child identities/);
  assert.deepEqual((await f.board()).workers.map(w=>w.session),beforeGuide.workers.map(w=>w.session));
  const missing=specialist.definition+'.missing';
  await rename(specialist.definition,missing);
  try {
    const unavailable=await f.get('/api/missions/guidance?worker='+specialist.id+'&operating=true');
    assert.match(unavailable.text,/ENOENT/);
  } finally {await rename(missing,specialist.definition);}
  await f.get('/api/missions/guidance?worker=missing&operating=true',400);
  assert.deepEqual(await f.send({action:'worker.guidance.read',worker:specialist.id}),childCatalog);
  const childDoc=await f.get('/api/missions/guidance?worker='+specialist.id+'&document='+childCatalog.documents[0].id);
  await f.send({action:'worker.guidance',worker:specialist.id,document:childDoc.id,text:childDoc.text+'\nUnwanted operator change.',revision:childDoc.revision},409);
  const savedDoc=await f.send({action:'worker.guidance',actor:'commander',worker:specialist.id,document:childDoc.id,text:childDoc.text+'\nCommander refinement.',revision:childDoc.revision});
  assert.match(savedDoc.text,/Commander refinement/);
  const mainCatalog=await f.get('/api/missions/guidance?worker=commander');
  const mainDoc=await f.get('/api/missions/guidance?worker=commander&document='+mainCatalog.documents[0].id);
  await f.send({action:'worker.guidance',actor:'commander',worker:'commander',document:mainDoc.id,text:mainDoc.text+'\nSelf edit.',revision:mainDoc.revision},409);
  const savedMain=await f.send({action:'worker.guidance',worker:'commander',document:mainDoc.id,text:mainDoc.text+'\nOperator refinement.',revision:mainDoc.revision});
  assert.match(savedMain.text,/Operator refinement/);
  await f.send({action:'worker.configure',worker:'commander',actor:'commander',selection:mainSelection},409);
  await f.send({action:'worker.configure',worker:specialist.id,actor:specialist.id,selection:{revision:child.revision,provider:child.provider,model:'forbidden-child-model',effort:'low'}},409);
  assert.equal((await f.send({action:'worker.settings',worker:'commander'})).revision,commander.revision);
  assert.equal((await f.send({action:'worker.settings',worker:specialist.id})).revision,child.revision);
  await f.send({action:'worker.configure',worker:specialist.id,actor:'commander',selection:{revision:child.revision,provider:child.provider,model:'specialist-model',effort:'medium'}},400);
  child=await f.send({action:'worker.configure',worker:specialist.id,actor:'commander',selection:{revision:child.revision,resourcesRevision:child.resourcesRevision,provider:child.provider,model:'specialist-model',effort:'medium'}});
  assert.deepEqual(child.current,{model:'specialist-model',effort:'medium'});
  const main=await f.send({action:'worker.configure',worker:'commander',selection:{...mainSelection,model:'operator-next-model'}});
  assert.deepEqual(main.current,{model:'operator-next-model',effort:'low'});
  const agentMessage=await f.send({action:'worker.send',worker:'commander',actor:specialist.id,text:'The bounded check passed.'});
  const operatorMessage=await f.send({action:'worker.send',worker:'commander',text:'Read the report before accepting it.'});
  const slashMessage=await f.send({action:'worker.send',worker:'commander',actor:specialist.id,text:'/Please prioritize this finding'});
  const control=await f.send({action:'worker.send',worker:specialist.id,actor:'commander',text:'/context'});
  const inbox=(await f.board()).inbox;
  assert.equal(inbox.find(m=>m.id===agentMessage.id).kind,'agent');
  assert.equal(inbox.find(m=>m.id===agentMessage.id).text,'[Echidna agent message from specialist; not a new operator instruction]\nThe bounded check passed.');
  assert.equal(inbox.find(m=>m.id===operatorMessage.id).kind,'operator');
  assert.equal(inbox.find(m=>m.id===operatorMessage.id).text,'Read the report before accepting it.');
  assert.match(inbox.find(m=>m.id===slashMessage.id).text,/^\[Echidna agent message from specialist; not a new operator instruction\]\n\/Please/);
  assert.equal(inbox.find(m=>m.id===control.id).kind,'agent');
  assert.equal(inbox.find(m=>m.id===control.id).text,'/context','explicit native control remains executable');
});

test('mission dispatch, native identity reuse, report freshness, sourced memory and restart',options,async t=>{
  const f=await fixture(t);
  await f.send({action:'mission.create',title:'Invalid criteria',goal:'Exercise validation.',acceptance:['Repeated','Repeated']},400);
  assert.equal((await f.board()).missions.length,0);
  const mission=await f.mission();
  await f.worker('writer');const first=await f.item(mission.id,'writer');
  const command={action:'task.dispatch',item:first.id,operation_id:randomUUID()};
  const sent=await f.send(command);assert.deepEqual(await f.send(command),sent);
  const {report,path,attempt}=await f.submit(first);
  await writeFile(path,'Changed after submission.');
  await f.send({action:'report.review',report:report.id,decision:'accepted',review:'Checked the file.'},409);
  await writeFile(path,'Verified offline artifact.');
  const accepted=await f.send({action:'report.review',report:report.id,decision:'accepted',review:'Read the artifact and verified its criterion.'});
  const {verifiedAt,...counts}=accepted.integrity;
  assert.ok(Date.parse(verifiedAt)>0);
  assert.deepEqual(counts,{algorithm:'sha256',originals:1,retainedCopies:1,inputPins:0,sourcePins:0});
  const handoff=await f.get('/api/missions/handoff?report='+report.id);
  assert.deepEqual(handoff.artifacts,[path]);
  assert.equal(handoff.summary,report.summary);
  assert.equal(handoff.session,attempt.session);
  await writeFile(path,'Later work replaced the source file.');
  assert.equal(await f.attachment(report.id),'Verified offline artifact.','accepted report downloads retain their submitted bytes');
  await writeFile(report.artifacts[0].snapshot,'Changed retained bytes.');
  await f.attachment(report.id,0,409);
  await writeFile(report.artifacts[0].snapshot,'Verified offline artifact.');
  const record={action:'lesson.record',worker:'writer',report:report.id,lesson:'Check the generated artifact before reporting.',
    applies_to:'Release-note generation',counterexample:'A successful command alone does not establish content correctness.'};
  await f.send({...record,actor:'writer',author:'commander',lesson:'Unreviewed child text'},409);
  const lesson=await f.send({...record,author:'writer'});
  assert.equal(lesson.author,'operator');
  const reviewed=await f.send({...record,actor:'commander',lesson:'Compare the source with the retained copy.'});
  assert.equal(reviewed.author,'commander');
  const before=await f.board(),identity=before.workers.find(w=>w.id==='writer');
  assert.match(await readFile(join(identity.project,'.echidna','memory','agents','writer','core.md'),'utf8'),new RegExp(lesson.id));
  const memory=await f.get('/api/missions/memory?worker=writer');assert.equal(memory.writable,false);
  assert.doesNotMatch(memory.text,/Unreviewed child text/);
  await f.send({action:'worker.memory',worker:'writer',text:'Unwanted replacement',revision:memory.revision},400);
  assert.equal((await f.get('/api/missions/memory?worker=writer')).text,memory.text,'the viewer has no memory-edit command');
  const second=await f.item(mission.id,'writer',{dependencies:[first.id]});
  await f.send({action:'task.dispatch',item:second.id});
  const next=await f.submit(second);
  assert.notEqual(next.attempt.session,attempt.session);
  assert.equal(identity.sessionStates[attempt.session],'archived');
  await f.send({action:'report.review',report:next.report.id,decision:'accepted',review:'Verified the second artifact.'});
  const comparison=await f.send({action:'evaluation.record',worker:'writer',baseline:attempt.id,candidate:next.attempt.id,
    conclusion:'Same synthetic output and criteria; this is a fixture comparison, not a model-quality claim.'});
  assert.ok(comparison.baselineMetrics.reports>0);assert.ok(comparison.candidateMetrics.tokens>0);
  await f.send({action:'worker.open',actor:'commander',worker:'writer',new_session:true});
  const rotated=(await f.board()).workers.find(w=>w.id==='writer');
  assert.notEqual(rotated.session,identity.session);assert.equal(rotated.sessions.length,3);
  const history=await f.get('/api/missions/inspect?worker=writer&session='+attempt.session);
  assert.ok(history.messages.some(m=>m.role==='user'&&m.text.includes(first.id)));
  await f.send({action:'mission.finish',mission:mission.id,report:'Both outputs were independently checked.',verification:[{criterion:mission.acceptance[0],reports:[report.id,next.report.id]}]});
  await f.restart();
  const restored=await f.board();assert.equal(restored.missions[0].state,'completed');
  assert.deepEqual(restored.lessons.map(l=>l.author),['operator','commander']);
  assert.equal(await f.attachment(report.id),'Verified offline artifact.','report downloads survive a coordinator restart');
  assert.equal(restored.workers.find(w=>w.id==='writer').session,rotated.session);
  assert.ok(restored.workers.every(w=>!w.connected),'restart does not automatically run or replay Sessions');
});

test('dependencies and shared resources serialize work; returned reports retain attempts',options,async t=>{
  const f=await fixture(t),mission=await f.mission();await f.worker('alpha');await f.worker('beta');
  const first=await f.item(mission.id,'alpha',{resources:[join(f.demo.project,'shared')]}),second=await f.item(mission.id,'beta',{
    dependencies:[first.id],resources:[join(f.demo.project,'shared','file.txt')]});
  await f.send({action:'task.dispatch',item:second.id});
  assert.equal((await f.board()).attempts.length,0,'unaccepted dependencies prevent execution');
  await f.send({action:'task.dispatch',item:first.id});const a=await f.submit(first);
  assert.equal((await f.board()).attempts.length,1);
  await f.send({action:'report.review',report:a.report.id,decision:'returned',review:'Add a verification detail.'});
  await f.send({action:'task.dispatch',item:first.id});const b=await f.submit(first);
  assert.notEqual(a.attempt.id,b.attempt.id);
  await f.send({action:'report.review',report:b.report.id,decision:'accepted',review:'The revised evidence meets the criterion.'});
  await f.wait(state=>state.items.find(i=>i.id===second.id).state==='awaiting_report');
  const board=await f.board();assert.equal(board.attempts.length,3);assert.equal(board.reports[0].decision,'returned');
});

test('commander queues its own prompt reload from a native tool without waiting for its current turn',options,async t=>{
  const marker='COMMANDER_RELOAD_ACCEPTANCE: verify the exported result before reporting.';
  const observed=[];
  const events=(wire,n)=>{
    if(!wire.tools?.length)return demoEvents(wire,n);
    observed.push(wire);
    if(observed.length!==1)return response(n,'Completed the current turn.');
    const script=`const fs=require('node:fs'),cp=require('node:child_process'),path=require('node:path');
const c=JSON.parse(fs.readFileSync('command-context.json','utf8'));
const board=JSON.parse(cp.execFileSync(c.argv[0],[...c.argv.slice(1),'status'],{encoding:'utf8'}));
const worker=board.workers.find(w=>w.id===c.worker);
fs.appendFileSync(path.join(path.dirname(worker.definition),'persona.md'),'\\n'+${JSON.stringify(marker)}+'\\n');
cp.execFileSync(${JSON.stringify(binary)},['--config',worker.config,'agent','check',worker.definition]);
fs.writeFileSync('reload.json',JSON.stringify({operation_id:require('node:crypto').randomUUID(),action:'worker.send',worker:'commander',text:'/agent reload'}));
console.log(cp.execFileSync(c.argv[0],[...c.argv.slice(1),'command','--file',path.resolve('reload.json')],{encoding:'utf8'}));`;
    return [{type:'response.output_item.done',item:{type:'function_call',call_id:'commander-self-reload',name:'run_command',
      arguments:JSON.stringify({argv:[process.execPath,'-e',script]})}},response(n,'')[1]];
  };
  const f=await fixture(t,events);await f.mission();
  const queued=await f.wait(board=>board.inbox.some(message=>message.worker==='commander'&&message.text==='/agent reload'));
  const session=queued.workers.find(worker=>worker.id==='commander').session;
  await f.wait(board=>board.workers.find(worker=>worker.id==='commander').ready&&board.inbox.some(message=>message.text==='/agent reload'&&message.state==='sent'));
  const before=await f.get('/api/missions/inspect?worker=commander');
  assert.equal(before.session,session);
  assert.ok(before.messages.some(message=>/Agent `commander` reloaded at definition/.test(message.text)),'the native reply confirms application');
  const count=observed.length;
  assert.equal(count,2,'the reload itself sends no model request');
  await f.send({action:'worker.send',worker:'commander',text:'Confirm the updated working method.'});
  await f.wait(board=>board.workers.find(worker=>worker.id==='commander').ready&&observed.length>count);
  assert.ok(JSON.stringify(observed.at(-1)).includes(marker),'the next request uses the updated source');
  assert.equal((await f.get('/api/missions/inspect?worker=commander')).session,session);
});

test('real commander and worker invoke the control CLI through native tools',options,async t=>{
  const commandScript=body=>`const fs=require('node:fs'),cp=require('node:child_process'),path=require('node:path');
const c=JSON.parse(fs.readFileSync('command-context.json','utf8'));
function command(b){fs.writeFileSync('command.json',JSON.stringify({operation_id:require('node:crypto').randomUUID(),...b}));
return JSON.parse(cp.execFileSync(c.argv[0],[...c.argv.slice(1),'command','--file',path.resolve('command.json')],{encoding:'utf8'}));}
${body}`;
  const events=(wire,n)=>{
    if(!wire.tools?.length)return demoEvents(wire,n);
    const latest=wire.input.findLast(item=>item.type==='function_call_output'||(item.role==='user'&&item.content?.some(part=>
      /Echidna (?:mission|work) assignment\n|\[Echidna host event/.test(part.text??''))));
    if(latest?.type==='function_call_output')return response(n,'Control command completed.');
    const source=withoutModelContext(latest?.content?.map(p=>p.text??'').join('\n')??'');
    let script;
    if(source.includes('Echidna mission assignment\n')) {
      const {mission}=JSON.parse(source.slice(source.indexOf('Echidna mission assignment\n')+'Echidna mission assignment\n'.length));
      script=commandScript(`command({action:'worker.create',id:'native-writer',name:'Native writer',purpose:'Produce a verified note.',persona:'Write precise, evidence-based notes.',methods:'Write the note, read it back, then submit its report.'});
const task=command({action:'task.create',mission:${JSON.stringify(mission.id)},worker:'native-writer',title:'Write note',objective:'Write the note.',
acceptance:['The note is written'],inputs:[],dependencies:[],resources:[]});command({action:'task.dispatch',item:task.id});console.log('Dispatched '+task.id);`);
    } else if(source.includes('Echidna work assignment\n')) {
      const {attempt,task}=JSON.parse(source.slice(source.indexOf('Echidna work assignment\n')+'Echidna work assignment\n'.length));
      script=commandScript(`const artifact=path.resolve('note.txt');fs.writeFileSync(artifact,'A verified native result.');
console.log(command({action:'report.submit',attempt:${JSON.stringify(attempt)},summary:'Wrote the note.',artifacts:[artifact],limitations:[],
checks:[{criterion:${JSON.stringify(task.acceptance[0])},result:'passed',evidence:[artifact]}]}));`);
    } else if(source.includes('[Echidna host event')) {
      script=commandScript(`const board=JSON.parse(cp.execFileSync(c.argv[0],[...c.argv.slice(1),'status'],{encoding:'utf8'}));
for(const report of board.reports.filter(r=>r.decision==='pending')){
for(const artifact of report.artifacts){if(fs.readFileSync(artifact.path,'utf8')!=='A verified native result.')throw Error('Artifact mismatch');}
command({action:'report.review',report:report.id,decision:'accepted',review:'Read and matched the actual artifact.'});}
command({action:'mission.finish',mission:board.missions[0].id,report:'Verified the native worker artifact.',verification:board.missions[0].acceptance.map(criterion=>({criterion,reports:board.reports.map(r=>r.id)}))});
command({action:'worker.close',worker:'native-writer',reason:'The report is accepted; release this idle child.'});`);
    } else return response(n,'No additional command.');
    return [{type:'response.output_item.done',item:{type:'function_call',call_id:'mission-command-'+n,name:'run_command',
      arguments:JSON.stringify({argv:[process.execPath,'-e',script]})}},response(n,'')[1]];
  };
  const f=await fixture(t,events);await f.mission();
  const board=await f.wait(state=>state.missions[0].state==='completed'&&state.events.some(event=>event.kind==='worker.closed'));
  assert.equal(board.items[0].state,'accepted');assert.equal(board.reports.length,1);
  const commander=await f.get('/api/missions/inspect?worker=commander');
  assert.ok(commander.messages.some(m=>m.role==='tool'&&m.name==='run_command'));
  assert.ok(board.workers.find(w=>w.id==='native-writer').project!==board.workers.find(w=>w.id==='commander').project);
  assert.equal(board.workers.find(w=>w.id==='native-writer').connected,false,'the real commander closed its child through the control CLI');
  const writer=await f.get('/api/missions/inspect?worker=native-writer&session='+board.attempts[0].session);
  const call=writer.messages.find(m=>m.role==='tool'&&m.name==='run_command').call_id;
  const query=new URLSearchParams({worker:'native-writer',session:writer.session,call});
  const output=await f.get('/api/missions/output?'+query);
  assert.equal(output.exit_code,0);assert.match(output.streams.find(s=>s.stream==='stdout').text,/Wrote the note/);
  const check='/api/missions/output?'+new URLSearchParams({worker:'native-writer',session:writer.session,check:'1'});
  const scope=await f.get(check);
  const preview=await f.get('/api/missions/output?'+query+'&preview=1');
  assert.equal(preview.receipt.scope_ref,scope.id);
  assert.equal(preview.receipt.direct_process,'exited');
  assert.ok(scope.sessionIdentity);
  const control=join(board.workers.find(w=>w.id==='native-writer').project,'.echidna'),mode=(await stat(control)).mode;
  await chmod(control,0o777);
  try{
    await f.get(check,403);
    await f.get('/api/missions/output?'+query+'&preview=1',403);
  }finally{await chmod(control,mode);}
  await f.get('/api/missions/output?'+query+'&child=-1',400);
  query.set('worker','commander');await f.get('/api/missions/output?'+query,400);query.set('worker','native-writer');
  await f.send({action:'worker.open',actor:'commander',worker:'native-writer',new_session:true});
  assert.deepEqual(await f.get('/api/missions/output?'+query),output,'retained command output stays available for historical Sessions');
});

test('independent workers run concurrently; resource ownership and queued configuration are preserved',options,async t=>{
  let release;const blocked=new Promise(resolve=>{release=resolve;});t.after(()=>release());
  let started=0,entered;const bothStarted=new Promise(resolve=>{entered=resolve;});
  const f=await fixture(t,async(wire,n)=>{
    if(!wire.tools?.length)return demoEvents(wire,n);
    const assigned=wire.input.some(item=>item.content?.some(p=>p.text?.includes('Echidna work assignment\n')));
    if(assigned&&started<2){if(++started===2)entered();await blocked;}
    return response(n,'Concurrent offline task completed.');
  });
  const mission=await f.mission();await f.worker('left');await f.worker('right');await f.worker('later');
  const one=await f.item(mission.id,'left',{resources:[join(f.demo.project,'shared')]}),two=await f.item(mission.id,'right'),
    three=await f.item(mission.id,'later',{resources:[join(f.demo.project,'shared','result')]});
  await f.send({action:'task.dispatch',item:one.id});await f.send({action:'task.dispatch',item:two.id});await bothStarted;
  await f.send({action:'task.dispatch',item:three.id});
  let board=await f.board();assert.equal(board.attempts.length,2);assert.equal(board.items.find(i=>i.id===three.id).state,'queued');
  assert.notEqual(board.workers.find(w=>w.id==='left').project,board.workers.find(w=>w.id==='right').project);
  const settings=await f.send({action:'worker.settings',worker:'left'});
  const queued=await f.send({action:'worker.configure',actor:'commander',worker:'left',selection:{revision:settings.revision,resourcesRevision:settings.resourcesRevision,provider:settings.provider,model:'fixture-next',effort:'high'}});
  assert.equal(queued.queued,true);assert.equal(board.attempts.find(a=>a.worker==='left').model,'fixture-text');
  release();
  const settled=await f.wait(state=>state.workers.find(worker=>worker.id==='left').settings.update.status==='applied');
  assert.equal(settled.workers.find(worker=>worker.id==='left').settings.applied.current.model,'fixture-next');
  assert.equal(settled.attempts.find(attempt=>attempt.item===one.id).model,'fixture-text','completed attempt keeps the model actually used');
  const a=await f.submit(one),b=await f.submit(two);
  assert.equal((await f.board()).attempts.length,2,'the reported artifact retains its exclusive resource until review');
  await f.send({action:'report.review',report:a.report.id,decision:'accepted',review:'Verified the left artifact.'});
  await f.wait(state=>state.items.find(i=>i.id===three.id).state==='awaiting_report');
  await f.send({action:'report.review',report:b.report.id,decision:'accepted',review:'Verified the right artifact.'});
  const next=await f.item(mission.id,'left');await f.send({action:'task.dispatch',item:next.id});
  board=await f.wait(state=>state.items.find(i=>i.id===next.id).state==='awaiting_report');
  const actual=board.attempts.find(a=>a.item===next.id);assert.equal(actual.model,'fixture-next');assert.equal(actual.effort,'high');
  assert.equal(board.attempts.filter(a=>a.item===one.id).length,1,'model changes never replay the original task');
  const message=await f.send({action:'worker.send',actor:'commander',worker:'left',text:'Verify the same assignment once more before reporting.'});
  board=await f.wait(state=>state.inbox.find(m=>m.id===message.id).state==='sent'&&state.items.find(i=>i.id===next.id).state==='awaiting_report'&&
    state.attempts.find(a=>a.item===next.id).configurations.length===2);
  assert.equal(board.attempts.find(a=>a.item===next.id).model,'fixture-next');
  const result=await f.submit(next);await f.send({action:'report.review',report:result.report.id,decision:'accepted',review:'Checked the follow-up output.'});
  await f.send({action:'worker.open',actor:'commander',worker:'left',new_session:true});
  const inherited=await f.send({action:'worker.settings',worker:'left'});
  assert.equal(inherited.current.model,'fixture-next');
});

test('shutdown during execution preserves unknown state and does not redispatch on restart',options,async t=>{
  let release,enter;const blocked=new Promise(resolve=>{release=resolve;}),started=new Promise(resolve=>{enter=resolve;});
  t.after(()=>release());
  const f=await fixture(t,async(wire,n)=>{
    if(!wire.tools?.length)return demoEvents(wire,n);
    if(wire.input.some(item=>item.content?.some(p=>p.text?.includes('Echidna work assignment\n')))){enter();await blocked;}
    return response(n,'Execution reached an offline completion.');
  });
  const mission=await f.mission();await f.worker('recover');const item=await f.item(mission.id,'recover');
  const dispatch={action:'task.dispatch',item:item.id,operation_id:randomUUID()};await f.send(dispatch);await started;
  const restart=f.restart();await delay(40);release();await restart;
  let board=await f.board();assert.equal(board.items[0].state,'unknown');assert.equal(board.attempts.length,1);
  assert.equal(board.missions[0].state,'paused');
  await f.send(dispatch);board=await f.board();assert.equal(board.attempts.length,1);
  await f.send({action:'task.dispatch',item:item.id},409);
  const session=board.attempts[0].session;const history=await f.get('/api/missions/inspect?worker=recover&session='+session);
  assert.ok(history.messages.some(row=>row.role==='assistant'));
  await f.send({action:'task.resolve',item:item.id,outcome:'cancelled',reason:'Read the durable Session; abandon this attempt without replaying it.'});
  assert.equal((await f.board()).items[0].state,'cancelled');
});

test('native stop settles visibly; event waits and command errors retain their actual outcomes',options,async t=>{
  let release,enter;const blocked=new Promise(resolve=>{release=resolve;}),started=new Promise(resolve=>{enter=resolve;});t.after(()=>release());
  const f=await fixture(t,async(wire,n)=>{
    if(!wire.tools?.length)return demoEvents(wire,n);
    if(wire.input.some(item=>item.content?.some(p=>p.text?.includes('Echidna work assignment\n')))){enter();await blocked;}
    return response(n,'Stopped fixture response.');
  });
  const mission=await f.mission();await f.worker('stopper');const item=await f.item(mission.id,'stopper');
  const cursor=(await f.board()).revision;
  const waiting=f.get('/api/missions/wait?after='+cursor+'&mission='+mission.id+'&timeout=10');
  await f.send({action:'task.dispatch',item:item.id});assert.ok((await waiting).events.length);
  await started;await f.send({action:'worker.stop',actor:'commander',worker:'stopper'});release();
  const board=await f.wait(state=>['cancelled','failed','unknown'].includes(state.items[0].state));
  assert.notEqual(board.items[0].state,'accepted');assert.equal(board.reports.length,0);
  if(board.workers.find(w=>w.id==='stopper').connected){
    const resumed=await f.send({action:'worker.send',actor:'commander',worker:'stopper',text:'/resume'});
    await f.wait(state=>state.inbox.find(m=>m.id===resumed.id).state==='sent'&&state.workers.find(w=>w.id==='stopper').ready);
  }
  const bad={action:'worker.create',id:'bad identity',name:'Bad',purpose:'Bad',operation_id:randomUUID()};
  await f.send(bad,400);await f.send(bad,409);
  const after=(await f.board()).revision;const timeout=await f.get('/api/missions/wait?after='+after+'&timeout=0');assert.deepEqual(timeout.events,[]);
});

test('a commander can register a user-requested mission from its running turn and settle its receipt before switching',options,async t=>{
  let allowFinish,received;
  const hold=new Promise(resolve=>{allowFinish=resolve;});
  const operation_id=randomUUID(),create={operation_id,action:'mission.create',title:'Next sample',goal:'Read the next table.',acceptance:['Row count checked']};
  const script=`const fs=require('node:fs'),cp=require('node:child_process'),path=require('node:path');
    const ctx=JSON.parse(fs.readFileSync('command-context.json','utf8')),file=path.resolve('next-mission.json');
    fs.writeFileSync(file,JSON.stringify(${JSON.stringify(create)}));
    const cmd=()=>JSON.parse(cp.execFileSync(ctx.argv[0],[...ctx.argv.slice(1),'command','--file',file],{encoding:'utf8'}));
    const first=cmd(),again=cmd();
    if(first.id!==again.id||first.state!=='paused'||!first.pendingStart.requested)throw Error('Unexpected start acknowledgement');
    console.log('Pending mission '+first.id);`;
  const f=await fixture(t,async(wire,n)=>{
    if(!wire.tools?.length)return demoEvents(wire,n);
    const last=wire.input.findLast(row=>row.type==='function_call_output'||row.role==='user'&&row.content?.some(p=>p.text?.includes('Please register the next sample.')));
    if(last?.type==='function_call_output'){
      received=last.output;await hold;
      return response(n,'The start request has been recorded.');
    }
    if(last?.content?.some(p=>p.text?.includes('Please register the next sample.')))
      return [{type:'response.output_item.done',item:{type:'function_call',call_id:'create-next',name:'run_command',
        arguments:JSON.stringify({argv:[process.execPath,'-e',script]})}},response(n,'')[1]];
    return response(n,'Assignment received.');
  });
  const first=await f.mission();
  await f.worker('reader');
  const item=await f.item(first.id,'reader');
  await f.send({action:'task.resolve',item:item.id,outcome:'blocked',reason:'Sample unavailable.',reopen_condition:'New sample arrives.'});
  await f.send({action:'mission.finish',mission:first.id,report:'Closed pending a sample.',unmet_criteria:first.acceptance,verification:[]});
  const before=await f.wait(s=>s.workers[0].ready),old=before.workers[0].session;
  try {
    await f.send({action:'worker.send',worker:'commander',text:'Please register the next sample.'});
    await f.wait(()=>received!==undefined);
    assert.match(received,/Pending mission /);
    const pending=await f.board();
    assert.equal(pending.workers[0].session,old);
    assert.equal(pending.missions[1].pendingStart.requested,true);
    assert.equal(pending.inbox.filter(m=>m.text.startsWith('Echidna mission assignment')).length,1);
    await f.send({...create,operation_id:randomUUID()},409);
  } finally {allowFinish();}
  const after=await f.wait(s=>s.missions[1]?.state==='active'&&s.workers[0].ready&&s.inbox.at(-1).state==='sent');
  assert.notEqual(after.workers[0].session,old);
  assert.equal(after.workers[0].sessionScopes[after.workers[0].session].mission,after.missions[1].id);
  assert.equal(after.missions[1].pendingStart,undefined);
  assert.equal(after.inbox.filter(m=>m.text.startsWith('Echidna mission assignment')).length,2);
  const previous=await f.get('/api/missions/inspect?worker=commander&session='+old);
  assert.ok(previous.messages.some(m=>m.role==='tool'&&m.name==='run_command'));
  assert.ok(previous.messages.some(m=>m.text==='The start request has been recorded.'));
});
