import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import fastify from 'fastify';
import {MissionControl} from '../dist/server/mission/controller.js';
import {KnowledgeIndex,contributions,indexTerms} from '../dist/server/mission/knowledge.js';
import {missionRoutes} from '../dist/server/mission/routes.js';
import {MissionStore} from '../dist/server/mission/store.js';

const criterion='Checked documentation',subject='ClientOptions.timeout';
const fact={kind:'fact',statement:'The timeout uses milliseconds.',version:'2.0',subject,criterion};
async function fixture(t) {
  const directory=await realpath(await mkdtemp(join(tmpdir(),'echidna-knowledge-')));
  const control=new MissionControl({archive:{directory},events:{changed(){}},runtime:{project:directory}},'http://127.0.0.1:1');
  t.after(async()=>{try{await control.close();}finally{await rm(directory,{recursive:true,force:true});}});
  const file=async(name,bytes)=>{const path=join(directory,name);await writeFile(path,bytes);return path;};
  const spec=await file('spec.md','timeout defaults to 5027 milliseconds. Read the chronometer.\n');
  const item=(id,subjects)=>({id,title:id,objective:'Check the documentation.',mission:'m',subjects,inputs:[],dependencies:[],resources:[],
    acceptance:[criterion],dispatched:true,worker:'writer',created:new Date().toISOString(),state:'awaiting_report'});
  control.store.update('fixture','Independent report checks',{},data=>{
    data.missions.push({id:'m',title:'SDK',goal:'Resolve SDK compatibility',acceptance:['SDK checked'],commander:'chief',state:'paused'});
    data.workers.push({id:'writer',commander:false},{id:'chief',commander:true});
    data.items.push({...item('reader',[subject]),state:'queued'},{...item('unrelated',['clientoptions.timeout']),state:'queued'});
  });
  const command=body=>control.command({operation_id:randomUUID(),...body});
  const submit=(id,knowledge,files=[spec],references=files)=>{
    control.store.update('fixture','Worker reached a report boundary',{},data=>{
      data.items.push(item(id,[subject]));
      data.attempts.push({id,item:id,worker:'writer',session:id+'-session',state:'awaiting_report',ended:new Date().toISOString(),inputStarted:true,usage:[]});
    });
    return command({action:'report.submit',attempt:id,summary:'Checked documentation in '+id,checks:[{criterion,result:'passed',evidence:references}],
      knowledge,artifacts:files,limitations:[]});
  };
  const review=(report,decision='accepted')=>command({action:'report.review',report:report.id,decision,review:'Compared original and result.'});
  const index=()=>control.knowledge();
  return {control,index,file,submit,review,directory,spec,command};
}

test('project material needs an explicit reference across missions, even for the same subject, file and search term',async t=>{
  const {control,index,submit,review,command,spec}=await fixture(t);
  await review(await submit('first',[fact,{...fact,kind:'hypothesis',statement:'Privateguess in an old mission.'}]));
  const old=index().view(),source=old.nodes.find(n=>n.kind==='fact'),idea=old.nodes.find(n=>n.kind==='hypothesis');
  control.store.update('fixture','New mission with a different contract',{},data=>{
    data.missions[0].goal='Oldgoal';
    data.workers[1].id='commander';
    data.missions.push({...data.missions[0],id:'next',title:'Next',goal:'New goal',commander:'commander'});
    data.items.push({...data.items[0],id:'same',mission:'next',inputs:[spec],objective:'Read the chronometer.'});
  });
  for(const selected of [false,true])assert.equal(await index().forTask('same',selected),undefined);
  const local=index().view('same','next');
  assert.deepEqual(local.related,[]);assert.deepEqual(local.nodes,[]);
  assert.doesNotMatch(JSON.stringify(local),/Oldgoal|Privateguess|milliseconds/);
  assert.throws(()=>index().view('same','m'),/mission/);
  assert.equal(await index().brief('Privateguess'),undefined);
  const search=await command({action:'knowledge.search',actor:'commander',mission:'next',query:'milliseconds'});
  assert.ok(search.entries.some(n=>n.id===source.id));
  assert.doesNotMatch(JSON.stringify(search),/Oldgoal|Privateguess|snapshot|Checked documentation/);
  await assert.rejects(command({action:'knowledge.search',actor:'writer',mission:'next',query:'milliseconds'}),/commander/);
  const create=(context_mode,knowledge_refs)=>command({action:'task.create',mission:'next',actor:'commander',workers:['writer'],
    title:'Check',objective:'Test the units.',inputs:[],acceptance:[criterion],resources:[],dependencies:[],context_mode,knowledge_refs});
  await assert.rejects(create('shared',[idea.id]),/reviewed project/);
  await assert.rejects(create('evidence_only',[source.id]),/originals/);
  await assert.rejects(create('independent',[source.id]),/Independent/);
  await assert.rejects(create('anything',[]),/context mode/);
  const imported=await create('shared',[source.id]);
  const grant=await index().forTask(imported.id);
  assert.deepEqual(grant.cards.map(c=>c.id),[source.id]);
  assert.match(grant.sources[0].content,/chronometer/);
  const raw=await create('evidence_only',source.evidence);
  assert.deepEqual((await index().forTask(raw.id,true)).cards.map(c=>c.id),source.evidence);
  assert.doesNotMatch(JSON.stringify(index().view(imported.id,'next')),/Oldgoal|Privateguess/);
  assert.deepEqual(index().view(imported.id,'next').related,[]);
  assert.throws(()=>index().checkRevisions([{...fact,supersedes:source.id}],'next'),/mission/);
});

test('an explicitly requested local fact is linked even without matching input, subject or dependency',async t=>{
  const {control,index,submit,review}=await fixture(t);
  await review(await submit('writer-check',[fact]));
  const {id}=index().view().nodes.find(n=>n.kind==='fact');
  control.store.update('fixture','Request a named fact',{},data=>{
    data.items.find(i=>i.id==='unrelated').knowledge_refs=[id];
  });
  assert.deepEqual(index().view('unrelated','m').related,[{id,reasons:['Requested by commander']}]);
  assert.deepEqual((await index().forTask('unrelated')).cards.map(card=>card.id),[id]);
});

test('same bytes in two missions retain the local name, origin, download and hash check',async t=>{
  const {control,index,file,submit,review}=await fixture(t);
  const first=await submit('first',[fact],[await file('old-name.txt','identical')]);
  await review(first);
  const second=await submit('second',[fact],[await file('current-name.txt','identical')]);
  control.store.update('fixture','Different mission',{},data=>{
    data.missions.push({...data.missions[0],id:'next'});
    data.items.find(i=>i.id==='second').mission='next';
    data.items.find(i=>i.id==='reader').mission='next';
  });
  await review(second);
  const graph=index().view('reader','next'),artifact=graph.nodes.find(n=>n.artifact);
  assert.equal(artifact.subject,'current-name.txt');
  assert.equal(artifact.artifact.report,second.id);assert.equal(artifact.origins.length,1);
  assert.ok(graph.edges.every(edge=>graph.nodes.some(n=>n.id===edge.from)&&graph.nodes.some(n=>n.id===edge.to)));
  await writeFile(first.artifacts[0].snapshot,'corrupt');
  assert.match((await index().forTask('reader')).sources[0].content,/current-name/);
});

test('contradictory evidence coexists, synthesis includes both sides, invalidation changes retrieval only after review',async t=>{
  const {control,index,file,submit,review}=await fixture(t);
  await review(await submit('first',[fact]));
  const prior=index().view().nodes.find(n=>n.kind==='fact');
  const refutation={...fact,statement:'The timeout uses seconds.',condition:'Legacy mode',relation:{kind:'refutes',target:prior.id}};
  const report=await submit('counter',[refutation],[await file('counter.md','seconds source')]);
  assert.equal(index().view().edges.some(e=>e.relation==='refutes'),false);
  const reviewResult=await review(report);
  const graph=index().view(),counter=graph.nodes.find(n=>n.statement===refutation.statement);
  assert.equal(counter.condition,'Legacy mode');
  assert.deepEqual(graph.edges.filter(e=>e.relation==='refutes'),[{from:counter.id,to:prior.id,relation:'refutes'}]);
  assert.equal(graph.nodes.find(n=>n.id===prior.id).status,'verified');
  assert.ok(reviewResult.next.signals.some(row=>row.kind==='conflict'));
  const mode=value=>control.store.update('fixture','Command mode',{},data=>{data.items[0].context_mode=value;});
  mode('synthesis');
  const grant=await index().forTask('reader');
  assert.equal(grant.cards.length,2);
  assert.ok(grant.cards.every(card=>card.content.includes('Disputed')));
  assert.match(JSON.stringify(grant.cards),/Legacy mode/);
  mode('independent');
  for(const selected of [false,true])assert.equal(await index().forTask('reader',selected),undefined);
  mode('evidence_only');
  const originals=await index().forTask('reader',true);
  assert.equal(originals.cards.length,2);
  assert.ok(originals.cards.every(c=>c.id.startsWith('E-')));
  assert.doesNotMatch(JSON.stringify(originals.cards),/Disputed|Legacy mode|uses seconds|uses milliseconds/);
  await assert.rejects(submit('wrong',[{...refutation,relation:{kind:'invalidates',target:'missing'}}]),/reviewed/);
  const correction=await submit('correction',[{...fact,statement:'The example value was obsolete.',relation:{kind:'invalidates',target:prior.id}}]);
  assert.equal(index().view().nodes.find(n=>n.id===prior.id).status,'verified');
  await review(correction);mode('shared');
  assert.equal(index().view().nodes.find(n=>n.id===prior.id).status,'invalidated');
  assert.ok((await index().forTask('reader')).cards.every(card=>card.id!==prior.id&&!card.content.includes('Disputed')));
});

test('synthesis keeps both sides together within six cards, including when the commander names other sources',async t=>{
  const {control,index,submit,review}=await fixture(t);
  await review(await submit('original',[fact]));
  const prior=index().view().nodes.find(n=>n.kind==='fact').id;
  await review(await submit('challenger',[{...fact,statement:'This release uses seconds.',relation:{kind:'refutes',target:prior}}]));
  await review(await submit('recent',Array.from({length:5},(_,i)=>({...fact,statement:'Additional observation '+i}))));
  const facts=index().view().nodes.filter(n=>n.kind==='fact');
  const set=ids=>control.store.update('fixture','Request a comparison',{},data=>{
    Object.assign(data.items[0],{context_mode:'synthesis',knowledge_refs:ids});
  });
  set([]);
  const automatic=await index().forTask('reader');
  assert.equal(automatic.cards.filter(c=>c.content.includes('Disputed')).length,2);
  const other=facts.filter(n=>!n.disputed).map(n=>n.id);
  set([prior,...other.slice(0,4)]);
  const named=await index().forTask('reader');
  assert.deepEqual(new Set(named.cards.map(c=>c.id)),new Set(facts.slice(0,6).map(n=>n.id)));
  set([prior,...other]);
  assert.throws(()=>index().forTask('reader'),/six cards/);
  set(other);
  assert.equal((await index().forTask('reader')).cards.some(c=>c.content.includes('Disputed')),false);
});

test('a mission-only hypothesis cannot escape through a cross-mission synthesis request',async t=>{
  const {index,submit,review}=await fixture(t);
  await review(await submit('original',[fact]));
  const prior=index().view().nodes.find(n=>n.kind==='fact').id;
  await review(await submit('challenger',[{...fact,kind:'hypothesis',statement:'Private alternative.',relation:{kind:'refutes',target:prior}}]));
  assert.deepEqual(index().references('synthesis',[prior],'m'),[prior]);
  assert.throws(()=>index().references('synthesis',[prior],'other'),/opposing/);
});

test('automatic Chat recall uses query coverage and keeps named subjects and explicit searches',async t=>{
  const {index,submit,review,file}=await fixture(t);
  await review(await submit('stock',[{...fact,subject:'晚班盘点',statement:'记录账面库存、合计件数与实盘差异。'}]));
  const handoff=await file('handoff.md','仓库晚班实盘复核。确认货位共 429 件。逐项记录状态和理由。合计一行，未过账流水不计。');
  await review(await submit('handoff',[{...fact,subject:'inventory.SKU',statement:'仓库晚班交接单。'}],[handoff]));
  assert.equal(await index().brief('请检查以下报销记录，给出合计金额和不符合要求的单号。'),undefined);
  assert.equal(await index().brief('请复核模拟报销记录，给出一行中文结论、合计金额、不计入的理由。核对单据状态，未通过审批或没有发票的不计。每张最多按 100 元报销，超额不得跨单抵扣。'),undefined);
  assert.equal(await index().brief('How many milliseconds did the lunch queue take?'),undefined);
  assert.equal(await index().brief('再确认上一笔报销。'),undefined);
  assert.equal(await index().brief('Please explain 429 retry handling'),undefined);
  await review(await submit('http',[{...fact,subject:'429',statement:'Rate limited.'}]));
  const named=await index().brief('Please explain 429 retry handling');
  assert.equal(named.cards.length,1);
  assert.match(named.cards[0].content,/Rate limited/);
  assert.ok(await index().brief('请复查晚班盘点的差异，并继续整理交接单。'));
  assert.ok((await index().brief('请根据 handoff.md 给出一份详细中文结论，分开说明时间、负责人及签收凭证。')).cards.some(c=>c.content.includes('handoff.md')));
  assert.ok(await index().brief('仓库晚班交接单需要复核实盘流水状态和理由。'));
  assert.ok(await index().brief('Read the chronometer and check the timeout defaults.'));
  assert.ok(index().search('合计').entries.length);
});

test('only reviewed, cited evidence is offered, with explicit and lexical matches kept separate',async t=>{
  const {control,index,file,submit,review,spec,directory}=await fixture(t);
  const other=await file('extra.txt','unlinkedmetadata');
  const report=await submit('source',[fact,{...fact,kind:'hypothesis',statement:'Legacy values may be short.'}],[spec,other],[spec]);
  assert.equal(await index().forTask('reader'),undefined);
  assert.equal(await index().brief('chronometer'),undefined);
  await review(report);
  const graph=index().view('reader');
  assert.ok(graph.related.some(row=>row.reasons.includes('Shared subject · '+subject)));
  assert.deepEqual(index().view('unrelated').related,[]);
  assert.throws(()=>index().view('foreign'),/Unknown knowledge task/);
  assert.equal(await index().forTask('unrelated'),undefined);
  assert.equal(await index().brief('unlinkedmetadata'),undefined);
  const result=await index().forTask('reader');
  assert.equal(result.cards.length,2);assert.equal(result.sources.length,1);
  assert.doesNotMatch(JSON.stringify(result.cards),/chronometer|unlinkedmetadata/);
  assert.match(result.sources[0].content,/chronometer/);
  assert.deepEqual((await index().brief('chronometer')).sources,result.sources);
  assert.doesNotMatch(JSON.stringify([control.graph('m'),graph]),/indexTerms|chronometer/);
  assert.ok(!JSON.stringify([result,graph]).includes(directory));
  const {data,revision}=MissionStore.snapshot(directory);
  assert.deepEqual(new KnowledgeIndex(revision,graph.project,data).view('reader'),graph);
  await writeFile(spec,'Since edited in the working tree.');
  assert.deepEqual(await index().forTask('reader'),result);
  await writeFile(report.artifacts[0].snapshot,'Corrupt retained copy');
  await assert.rejects(index().forTask('reader'),/submitted hash/);
});

test('review verifies the retained artifact and a returned claim never enters the brief',async t=>{
  const {index,submit,review}=await fixture(t);
  const draft=await submit('draft',[fact]);
  await writeFile(draft.artifacts[0].snapshot,'Replaced.');
  await assert.rejects(review(draft),/submitted hash/);
  await review(draft,'returned');
  assert.ok(index().view().nodes.every(n=>n.status==='returned'));
  assert.equal(await index().forTask('reader'),undefined);
});

test('reading the graph, its sidebar and originals does not take over or recover a mission',async t=>{
  const {control,directory,submit,review}=await fixture(t);
  const report=await submit('first',[fact]);
  await review(report);
  control.beginShutdown(); // Retain the lease without scheduling the fixture's queued work.
  control.store.update('fixture','Running mission',{},data=>{
    data.missions[0].state='active';
    for(const worker of data.workers)Object.assign(worker,{session:null,sessions:[]});
  });
  const before=MissionStore.snapshot(directory);
  const app=fastify();
  missionRoutes(app,()=>({archive:{directory},runtime:{project:directory}}),new AbortController().signal);
  t.after(()=>app.close());
  const graph=await app.inject('/api/knowledge');
  assert.equal(graph.statusCode,200);
  const sidebar=await app.inject('/api/missions/sidebar');
  assert.equal(sidebar.statusCode,200);
  assert.deepEqual(sidebar.json().workers.map(w=>[w.id,w.connected,w.ready]),[['writer',false,false],['chief',false,false]]);
  const url='/api/missions/artifact?report='+report.id+'&index=0';
  const original=await app.inject(url);
  assert.equal(original.statusCode,200);
  assert.match(original.body,/chronometer/);
  await writeFile(report.artifacts[0].snapshot,'Modified');
  assert.equal((await app.inject(url)).statusCode,409);
  assert.deepEqual(MissionStore.snapshot(directory),before);
});

test('a read-only project shares one index until a write, project change or reset',async t=>{
  const a=await fixture(t),b=await fixture(t);
  let directory=a.directory;
  const app=fastify();
  const routes=missionRoutes(app,()=>({archive:{directory},runtime:{project:directory}}),new AbortController().signal);
  t.after(()=>app.close());
  const first=routes.knowledge();
  assert.equal((await app.inject('/api/knowledge?after='+first.revision)).statusCode,204);
  assert.strictEqual(routes.knowledge(),first);
  directory=b.directory;
  assert.equal(b.control.store.revision,first.revision);
  const second=routes.knowledge();
  assert.notStrictEqual(second,first);
  await b.review(await b.submit('source',[fact]));
  const response=await app.inject('/api/knowledge?after='+second.revision);
  assert.equal(response.statusCode,200);
  assert.ok(response.json().nodes.some(n=>n.statement===fact.statement));
  const updated=routes.knowledge();
  assert.notStrictEqual(updated,second);
  await routes.close();
  assert.notStrictEqual(routes.knowledge(),updated);
});

test('input provenance follows the cited report and path even when another file has identical bytes',async t=>{
  const {control,index,file,spec,submit,review}=await fixture(t);
  const extra=await file('uncited.txt','Identical'),other=await file('cited.txt','Identical');
  const initial=await submit('first',[fact],[spec,extra],[spec]);
  await review(initial);
  await review(await submit('second',[fact],[other]));
  const consumer=await submit('consumer',[fact]);
  const source={report:initial.id,path:extra,hash:initial.artifacts[1].hash};
  control.store.update('fixture','Check the uncited input',{},data=>data.attempts.at(-1).sources=[source]);
  await review(consumer);
  const {nodes,edges}=index().view();
  const input=nodes.find(n=>n.subject==='uncited.txt'),finding=nodes.find(n=>n.kind==='fact'&&n.origins[0].report===consumer.id);
  assert.deepEqual(edges.filter(e=>e.relation==='derived_from'),[{from:input.id,to:finding.id,relation:'derived_from'}]);
  assert.equal(input.artifact.indexed,false);
  for(const edit of [{path:'missing'},{report:'missing'},{hash:'mismatch'}]) {
    const data=control.store.read();
    Object.assign(data.attempts.at(-1).sources[0],edit);
    assert.throws(()=>new KnowledgeIndex(1,'test',data),/declared input/);
  }
});

test('a legacy lesson remains inspectable without borrowing review status or a source grant',async t=>{
  const {control,index,submit,review}=await fixture(t);
  const report=await submit('lesson',[fact]);
  await review(report);
  const base={worker:'writer',report:report.id,created:report.submitted,appliesTo:subject,counterexample:'Only this SDK'};
  control.store.update('fixture','Two lessons',{},data=>data.lessons.push(
    {...base,id:'known',lesson:'Check the timeout units.',author:'commander'},
    {...base,id:'legacy',lesson:'Unverifiedmemorandum'}));
  const lessons=index().view().nodes.filter(n=>n.lesson);
  assert.deepEqual(lessons.map(n=>[n.status,n.origins[0].worker,n.evidence.length]),[['reviewed','commander',1],['unverified','Unknown author',0]]);
  assert.equal(await index().brief('Unverifiedmemorandum'),undefined);
  const {cards}=await index().forTask('reader');
  assert.ok(cards.some(c=>c.id===lessons[0].id&&c.content.includes('Only this SDK')));
  assert.ok(!cards.some(c=>c.id===lessons[1].id));
});

test('competing revisions recheck the current entry at approval and retain the previous sources',async t=>{
  const {index,submit,review}=await fixture(t);
  await review(await submit('first',[fact]));
  const prior=index().view().nodes.find(n=>n.kind==='fact');
  const revision={...fact,statement:'Timeout defaults to 5027 ms.',supersedes:prior.id};
  for(const edit of [{version:'1.0'},{subject:'Other'},{kind:'question'}])
    await assert.rejects(submit(randomUUID(),[{...revision,...edit}]),/same kind, subject and version/);
  const next=await submit('new',[revision]),racing=await submit('stale',[{...revision,statement:'Another proposed change.'}]);
  assert.equal(index().view().nodes.find(n=>n.id===prior.id).status,'verified');
  await review(next);
  await assert.rejects(review(racing),/current reviewed entry/);
  await review(racing,'returned');
  const {nodes,edges}=index().view();
  assert.equal(nodes.find(n=>n.id===prior.id).status,'superseded');
  const current=nodes.find(n=>n.status==='verified');
  assert.equal(current.revision,2);assert.equal(current.statement,revision.statement);
  assert.deepEqual(edges.filter(e=>e.relation==='supersedes'),[{from:current.id,to:prior.id,relation:'supersedes'}]);
  assert.equal(nodes.filter(n=>n.artifact?.indexed).length,1);
  assert.equal(nodes.find(n=>n.artifact?.indexed).origins.length,2);
  const {cards}=await index().forTask('reader');
  assert.deepEqual(cards.map(c=>c.id),[current.id]);
});

test('bounded grants handle binary, split UTF-8, legacy observations and duplicate sources',async t=>{
  const {index,file,submit,review,spec}=await fixture(t);
  const binary=await file('bytes.bin',Buffer.of(0xff,0x61)),long=await file('large.txt','x'.repeat(8191)+'汉字 private-tail');
  await review(await submit('old',undefined,[spec,binary,long]));
  const historical=await index().forTask('reader');
  assert.equal(historical.cards.length,1);
  assert.match(historical.cards[0].content,/observation · observed/);
  assert.match(historical.sources[1].content,/Binary or non-UTF-8/);
  assert.match(historical.sources[2].content,/UTF-8 prefix only/);
  assert.doesNotMatch(historical.sources[2].content,/\uFFFD|private-tail/);
  const fourth=await file('appendix','One more file.');
  const findings=Array.from({length:8},(_,i)=>({...fact,statement:'Observation '+i}));
  await review(await submit('current',findings,[spec,binary,long,fourth]));
  const current=await index().forTask('reader');
  assert.equal(current.cards.length,6);assert.equal(current.sources.length,3);
  assert.ok(current.cards.every(c=>Buffer.byteLength(c.content)<=1024));
  assert.equal(indexTerms(Buffer.from(Array.from({length:300},(_,i)=>'term'+i).join(' '))).length,192);
});

test('report contribution validation binds a claim to an exact criterion and a file for facts',()=>{
  const checks=[{criterion,evidence:['session:one']}];
  assert.throws(()=>contributions([fact],checks),/retained artifact/);
  assert.throws(()=>contributions([{...fact,criterion:'Close enough'}],checks),/exact report criterion/);
  const observation={...fact,kind:'observation'};
  assert.throws(()=>contributions([observation,observation],checks),/repeat/);
  assert.throws(()=>contributions([{...observation,statement:'证'.repeat(161)}],checks),/480 UTF-8/);
  assert.throws(()=>contributions(Array(9).fill(observation),checks),/up to eight/);
});
