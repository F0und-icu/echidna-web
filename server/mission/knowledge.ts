import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {basename} from 'node:path';
import type {ContextMode,Contribution,KnowledgeCost,KnowledgeEdge,KnowledgeGraph,KnowledgeKind,KnowledgeNode,KnowledgeOrigin,KnowledgeStatus} from '../../shared/knowledge.js';
import type {Evidence,MissionData,Report,WorkItem} from '../../shared/mission.js';
import {BadRequest,Conflict} from '../errors.js';
import {object,strings,text} from './input.js';
import {reasoningMap} from './planning.js';

const prefixes={evidence:'E',observation:'O',fact:'K',hypothesis:'H',question:'Q'} as const;
const identity=(kind:KnowledgeKind,...parts:(string|number)[])=>prefixes[kind]+'-'+
  createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0,24);
const key=(s:string)=>s.normalize('NFC').trim();
const segmenter=new Intl.Segmenter('en',{granularity:'word'});
function terms(s:string) {
  const words=new Set<string>();
  for(const part of segmenter.segment(key(s).toLowerCase()))if(part.isWordLike&&part.segment.length>=2)words.add(part.segment);
  return words;
}
const prefixBytes=8192;
export function preview(bytes:Buffer) {
  const prefix=bytes.subarray(0,prefixBytes);
  if(prefix.includes(0))return;
  // A complete review copy must encode back to the submitted bytes, including a UTF-8 BOM.
  try {return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(prefix,{stream:bytes.length>prefixBytes});}
  catch(error) {
    if(error instanceof TypeError)return; // Binary or non-UTF-8 artifact. Keep its metadata searchable.
    throw error;
  }
}
export function indexTerms(bytes:Buffer) {
  const text=preview(bytes);
  return text?[...terms(text)].filter(term=>term.length<=32).slice(0,192):[];
}
function field(value:unknown,label:string,bytes:number) {
  const s=text(value,label).trim();
  if(Buffer.byteLength(s)>bytes)throw new BadRequest(label+' exceeds '+bytes+' UTF-8 bytes.');
  return s;
}
export function subjects(value:unknown) {
  const names=strings(value,'task subjects');
  if(names.length>12)throw new BadRequest('Declare up to 12 task subjects.');
  return [...new Set(names.map(name=>field(name,'A task subject',128)))];
}
export const specificSubject=(name:string)=>/^(?:(?:component|pattern):\S+|pv:\S+@\S+)$/.test(name);
export function contextMode(value:unknown):ContextMode {
  if(value===undefined)return 'shared';
  if(value==='shared'||value==='evidence_only'||value==='independent'||value==='synthesis')return value;
  throw new BadRequest('Unknown context mode. Choose shared, evidence_only, independent or synthesis.');
}
export const restricted=(mode?:ContextMode)=>mode==='independent'||mode==='evidence_only';

export function contributions(value:unknown,checks:Report['checks']):Contribution[] {
  if(!Array.isArray(value)||value.length>8)throw new BadRequest('Submit up to eight knowledge entries.');
  const seen=new Set<string>();
  return value.map(raw=>{
    const entry=object(raw),{kind,criterion}=entry;
    if(kind!=='fact'&&kind!=='observation'&&kind!=='hypothesis'&&kind!=='question')
      throw new BadRequest('Use fact, observation, hypothesis or question. Evidence comes from report checks.');
    const check=checks.find(row=>row.criterion===criterion);
    if(!check)throw new BadRequest('Knowledge must cite an exact report criterion.');
    if(check.not_applicable)throw new BadRequest('A skipped conditional check cannot establish a knowledge entry.');
    if(kind==='fact'&&!check.evidence.some(path=>!path.startsWith('session:')))
      throw new BadRequest('A fact requires a retained artifact. Use observation for a Session-only result.');
    const subject=field(entry.subject,'A knowledge subject',128),statement=field(entry.statement,'A knowledge statement',480);
    const version=entry.version==null||entry.version===''?undefined:field(entry.version,'A version',64);
    const supersedes=entry.supersedes==null||entry.supersedes===''?undefined:text(entry.supersedes,'a knowledge ID');
    const condition=entry.condition==null||entry.condition===''?undefined:field(entry.condition,'An applicability condition',128);
    let relation:Contribution['relation'];
    if(entry.relation!=null) {
      const link=object(entry.relation);
      if(supersedes||link.kind!=='supports'&&link.kind!=='refutes'&&link.kind!=='invalidates')
        throw new BadRequest('Choose one relation (supports, refutes or invalidates) or supersedes.');
      if(kind==='question'||!check.evidence.some(path=>!path.startsWith('session:'))||
        link.kind==='invalidates'&&kind!=='fact')
        throw new BadRequest('A relation needs a claim with a retained artifact. Invalidation requires a fact.');
      relation={kind:link.kind,target:text(link.target,'a target entry ID')};
    }
    const signature=JSON.stringify([kind,key(subject),version,condition,statement]);
    if(seen.has(signature))throw new BadRequest('A report cannot repeat the same knowledge entry.');
    seen.add(signature);
    return {kind,subject,statement,criterion:check.criterion,version,supersedes,condition,relation};
  });
}

export interface KnowledgeBrief {
  cards:{id:string;content:string}[];
  sources:{id:string;content:string}[];
}
// An immutable, bounded excerpt, never an arbitrary path readable by the tool.
async function source(id:string,artifact:Evidence) {
  const hash=createHash('sha256'),chunks:Buffer[]=[];
  let size=0;
  for await(const chunk of createReadStream(artifact.snapshot)) {
    hash.update(chunk);
    if(size<=prefixBytes)chunks.push(chunk.subarray(0,prefixBytes+1-size));
    size+=chunk.length;
  }
  if(hash.digest('hex')!==artifact.hash||size!==artifact.bytes)
    throw new Conflict('The retained report artifact does not match its submitted hash.');
  const excerpt=preview(Buffer.concat(chunks));
  const header=clip(basename(artifact.path),128)+' · '+size+' bytes · SHA-256 '+artifact.hash;
  const body=excerpt===undefined?'Binary or non-UTF-8. Open the original in Knowledge.':
    (size>prefixBytes?'UTF-8 prefix only. Open the full original in Knowledge.\n':'Full UTF-8 source\n')+excerpt;
  return {id,content:header+'\n'+body};
}
const approved:Record<Contribution['kind'],KnowledgeStatus>={
  observation:'observed',fact:'verified',hypothesis:'unverified',question:'open'
};
const current=(n:KnowledgeNode)=>!['pending','returned','superseded','invalidated','resolved'].includes(n.status);
const shareable=(n:KnowledgeNode)=>current(n)&&!!(n.evidence.length||n.artifact?.indexed||!n.origins[0].report);
// Free-form summaries and working hypotheses stay with their originating mission.
const reusable=(n:KnowledgeNode)=>shareable(n)&&(n.artifact?.indexed||n.status==='reviewed'||
  !!n.criterion&&(n.kind==='fact'||n.kind==='observation'));
export const clip=(s:string,bytes:number)=>Buffer.byteLength(s)<=bytes?s:Buffer.from(s).subarray(0,bytes-3).toString('utf8').replace(/\uFFFD$/,'')+'…';
function emptyCost():KnowledgeCost {
  return {requests:0,usageReports:0,input:0,output:0,firstOutputMs:0,outputs:0,firstDeltaMs:0,deltas:0,offered:0,selected:0,offeredBytes:0,selectedBytes:0};
}

/** Rebuildable project view. Report snapshots remain the only artifact store. */
export class KnowledgeIndex {
  private readonly nodes=new Map<string,KnowledgeNode>();
  private readonly edges:KnowledgeEdge[]=[];
  private readonly byTask=new Map<string,Set<string>>();
  private readonly bySubject=new Map<string,Set<string>>();
  private readonly byInput=new Map<string,Set<string>>();
  private readonly postings=new Map<string,Set<string>>();
  private readonly sources=new Map<string,Evidence>();
  private readonly items:Map<string,WorkItem>;
  private readonly missions:KnowledgeGraph['missions'];
  private readonly costs=new Map<string,KnowledgeCost>();
  private readonly conflicts=new Map<string,Set<string>>();

  constructor(readonly revision:number,private readonly project:string,private readonly data:MissionData) {
    this.items=new Map(data.items.map(item=>[item.id,item]));
    this.missions=data.missions.map(({id,title,goal,limits,acceptance})=>({id,title,goal,limits,acceptance}));
    for(const attempt of data.attempts)if(attempt.ended) {
      const mission=this.items.get(attempt.item)!.mission;
      const cost=this.costs.get(mission)??emptyCost();
      this.costs.set(mission,cost);
      for(const usage of attempt.usage) {
        cost.usageReports++;cost.input+=usage.input_tokens;cost.output+=usage.output_tokens;
      }
      for(const {requests,firstDeltaMs,deltas,firstOutput,knowledge} of attempt.turns??[]) {
        cost.requests+=requests;cost.firstDeltaMs+=firstDeltaMs;cost.deltas+=deltas;
        if(firstOutput){cost.firstOutputMs+=firstOutput.ms;cost.outputs+=firstOutput.count;}
        if(knowledge) {
          cost.offered+=knowledge.offered;cost.selected+=knowledge.selected;
          cost.offeredBytes+=knowledge.offeredBytes;cost.selectedBytes+=knowledge.selectedBytes;
        }
      }
    }
    const attempts=new Map(data.attempts.map(row=>[row.id,row]));
    const reportFiles=new Map<string,Map<string,string>>();
    const conclusions=new Map<string,string[]>(),questions=new Map<string,KnowledgeNode>();
    for(const item of data.items)if(item.question&&item.dispatched||item.stop?.kind==='blocked') {
      const id=identity('question',item.id);
      const origin={mission:item.mission,task:item.id,worker:item.plannedBy??'Task brief',time:item.created};
      const node=this.add({id,kind:'question',subject:item.subjects?.find(specificSubject)??item.subjects?.[0]??item.title,statement:item.question??item.objective,
        version:item.proposition?.version,condition:item.proposition?.boundary,criterion:item.proposition?.check,disposition:item.stop,
        revision:1,status:item.stop?'resolved':'open',origins:[origin],evidence:[]});
      questions.set(item.id,node);
    }
    for(const report of data.reports) {
      const a=attempts.get(report.attempt)!,item=this.items.get(a.item)!;
      const origin:KnowledgeOrigin={mission:item.mission,task:item.id,worker:a.worker,report:report.id,time:report.submitted};
      const accepted=report.decision==='accepted';
      const references=new Set(report.checks.filter(check=>!check.not_applicable).flatMap(check=>check.evidence));
      const files=new Map<string,string>();
      for(const [index,artifact] of report.artifacts.entries()) {
        const {hash,bytes,path}=artifact;
        const indexed=accepted&&references.has(path);
        // Identical bytes in a different mission have their own source and download.
        const id=indexed?identity('evidence',item.mission,hash):identity('evidence',report.id,path,hash);
        files.set(path,id);
        if(indexed&&!this.sources.has(id))this.sources.set(id,artifact);
        this.add({id,kind:'evidence',subject:basename(path),statement:basename(path),revision:1,
          status:report.decision==='accepted'?'retained':report.decision,origins:[origin],evidence:[],
          artifact:{report:report.id,index,bytes,hash,indexed}},path);
      }
      // Resolve the original report and path before grouping equal content.
      const inputs=(a.sources??[]).map(source=>{
        const id=reportFiles.get(source.report)?.get(source.path);
        if(!id||this.nodes.get(id)!.artifact!.hash!==source.hash)throw new Conflict('The declared input does not match its source report.');
        return id;
      });
      reportFiles.set(report.id,files);
      const originals=new Map(report.artifacts.map((artifact,index)=>[artifact.path,{path:basename(artifact.path),hash:artifact.hash,index}]));
      const citations=report.checks.filter(c=>!c.not_applicable).flatMap(check=>[...new Set(check.evidence)].flatMap(path=>{
        const original=originals.get(path);
        return original?[{criterion:check.criterion,report:report.id,...original}]:[];
      }));
      const question=questions.get(item.id);
      if(accepted&&question&&report.conclusion) {
        question.conclusion=report.conclusion;
        question.origins.push(origin);
        if(report.conclusion!=='inconclusive')question.status='resolved';
        if(item.proposition) {
          question.citations=citations.filter(c=>c.criterion===item.proposition!.check);
          question.evidence=[...new Set(question.citations.map(c=>files.get(report.artifacts[c.index]!.path)!))];
        }
      }
      const entries:Contribution[]=report.knowledge?.length?report.knowledge:[
        {kind:'observation',subject:item.subjects?.[0]??item.title,statement:report.summary,criterion:''}
      ];
      const ids:string[]=[];
      for(const [index,entry] of entries.entries()) {
        const {kind,subject,version,statement,criterion,supersedes,condition,relation}=entry;
        const checks=report.checks.filter(c=>!c.not_applicable&&(!criterion||c.criterion===criterion));
        const skipped=report.checks.length>0&&!checks.length;
        const evidence=[...new Set(checks.flatMap(c=>c.evidence.flatMap(ref=>files.has(ref)?[files.get(ref)!]:[])))];
        const entryCitations=criterion?citations.filter(c=>c.criterion===criterion):citations;
        const prior=supersedes?this.nodes.get(supersedes):undefined;
        const id=identity(kind,report.id,index);
        this.add({id,kind,subject,version,statement,condition,criterion:criterion||undefined,revision:(prior?.revision??0)+1,
          origins:[origin],evidence,...(entryCitations.length?{citations:entryCitations}:{}),status:report.decision==='accepted'?(skipped?'unverified':approved[kind]):report.decision},undefined,!!report.knowledge?.length);
        ids.push(id);
        for(const from of evidence)this.edges.push({from,to:id,relation:'supports'});
        if(accepted&&prior) {
          prior.status='superseded';
          this.edges.push({from:id,to:prior.id,relation:'supersedes'});
        }
        if(accepted&&relation) {
          this.edges.push({from:id,to:relation.target,relation:relation.kind});
          if(relation.kind==='invalidates')this.nodes.get(relation.target)!.status='invalidated';
        }
        if(accepted&&question&&!skipped) {
          this.edges.push({from:id,to:question.id,relation:'addresses'});
        }
        for(const from of inputs)this.edges.push({from,to:id,relation:'derived_from'});
      }
      if(accepted)conclusions.set(report.id,ids);
    }
    for(const report of data.reports)if(report.verifies&&report.decision==='accepted') {
      const target=data.reports.find(r=>r.id===report.verifies)!;
      const question=questions.get(attempts.get(target.attempt)!.item)!;
      const stop=this.items.get(attempts.get(report.attempt)!.item)!.stop?.kind;
      if(question.disposition?.kind==='blocked'||question.disposition?.kind==='excluded'||stop==='blocked'||stop==='excluded')continue;
      question.verifiedBy=report.id;
      const sources=reportFiles.get(report.id)!;
      const files=report.checks.filter(c=>c.result==='passed'&&c.criterion===question.criterion).flatMap(c=>c.evidence);
      for(const path of new Set(files))if(sources.has(path))this.edges.push({from:sources.get(path)!,to:question.id,relation:'supports'});
    }
    for(const lesson of data.lessons) {
      const cited=conclusions.get(lesson.report)!;
      const source=this.nodes.get(cited[0]!)!;
      const id=identity('observation',lesson.id);
      this.add({id,kind:'observation',lesson:{id:lesson.id,worker:lesson.worker},subject:lesson.appliesTo,statement:lesson.lesson,limit:lesson.counterexample,
        revision:1,status:lesson.author?'reviewed':'unverified',origins:[{...source.origins[0]!,worker:lesson.author??'Unknown author',time:lesson.created}],
        evidence:lesson.author?[...new Set(cited.flatMap(ref=>this.nodes.get(ref)!.evidence))]:[]});
      for(const to of cited)this.edges.push({from:id,to,relation:'learned_from'});
    }
    // An explicit disagreement persists until its supporting claim or target is retired.
    for(const {from,to,relation} of this.edges)if(relation==='refutes'&&current(this.nodes.get(from)!)&&current(this.nodes.get(to)!)) {
      for(const [id,other] of [[from,to],[to,from]]) {
        this.nodes.get(id)!.disputed=true;
        const peers=this.conflicts.get(id)??new Set<string>();peers.add(other);this.conflicts.set(id,peers);
      }
    }
  }
  private add(node:KnowledgeNode,path?:string,declared=false) {
    const origin=node.origins[0]!,task=this.items.get(origin.task)!;
    const existing=this.nodes.get(node.id);
    if(existing)existing.origins.push(origin);
    else this.nodes.set(node.id,node);
    const post=(table:Map<string,Set<string>>,term:string)=>{
      const set=table.get(term)??new Set<string>();set.add(node.id);table.set(term,set);
    };
    post(this.byTask,origin.task);
    if(declared)post(this.bySubject,key(node.subject));
    for(const name of task.subjects??[])post(this.bySubject,key(name));
    for(const name of task.inputs)post(this.byInput,name);
    if(path)post(this.byInput,path);
    for(const term of terms([node.subject,node.statement,node.version??'',...task.subjects??[]].join(' ')))post(this.postings,term);
    if(node.artifact)for(const term of this.sources.get(node.id)?.indexTerms??[])post(this.postings,term);
    return node;
  }
  checkRevisions(entries:Contribution[],mission:string) {
    const seen=new Set<string>();
    for(const entry of entries) {
      const target=entry.supersedes??entry.relation?.target;
      if(!target)continue;
      const prior=this.nodes.get(target);
      if(!prior||!prior.criterion||!prior.origins[0].report||!current(prior)||prior.origins[0].mission!==mission||seen.has(target))
        throw new Conflict('Choose a current reviewed entry in this mission.');
      if(entry.supersedes||entry.relation?.kind==='invalidates') {
        if(entry.supersedes&&prior.kind!==entry.kind||key(prior.subject)!==key(entry.subject)||prior.version!==entry.version)
          throw new Conflict('Revise one current reviewed entry with the same kind, subject and version.');
        seen.add(target);
      }
    }
  }
  // Reserve a visible counterclaim for each disputed entry before spending the card budget.
  private comparison(ids:string[],mission?:string) {
    const group=new Set(ids);
    for(const id of ids) {
      const peers=this.conflicts.get(id);
      if(!peers||[...peers].some(other=>group.has(other)))continue;
      const other=[...peers].findLast(ref=>{
        const peer=this.nodes.get(ref)!;
        return peer.origins[0].mission===mission?shareable(peer):reusable(peer);
      });
      if(!other)return;
      group.add(other);
    }
    return group;
  }
  references(mode:ContextMode,value:unknown,mission:string) {
    const ids=strings(value,'knowledge references');
    if(ids.length>6||ids.length!==new Set(ids).size)throw new BadRequest('Use up to six distinct project references.');
    if(mode==='independent'&&ids.length)throw new BadRequest('Independent tasks cannot import previous material.');
    const problem=this.referenceIssue(mode,ids,mission);
    if(problem)throw new Conflict(problem);
    return ids;
  }
  referenceIssue(mode:ContextMode,ids:string[],mission:string) {
    for(const id of ids) {
      const node=this.nodes.get(id);
      if(!node||!reusable(node))return 'Use current reviewed project facts, observations or cited originals.';
      if(mode==='evidence_only'&&!node.artifact)return 'Evidence Only tasks accept cited originals only.';
      if(node.disputed&&mode!=='synthesis')return 'Use synthesis to compare disputed findings.';
    }
    if(mode==='synthesis') {
      const group=this.comparison(ids,mission);
      if(!group)return 'The opposing claim is not shared with this mission. Compare the original sources instead.';
      if(group.size>6)return 'Requested references and their opposing claims exceed six cards. Narrow the comparison.';
    }
  }
  private related(task:string) {
    const item=this.items.get(task);
    if(!item)throw new BadRequest('Unknown knowledge task.');
    const found=new Map<string,Set<string>>();
    const add=(ids:Iterable<string>|undefined,reason:string)=>{
      for(const id of ids??[]) {
        if(this.nodes.get(id)!.origins[0].mission!==item.mission)continue;
        const reasons=found.get(id)??new Set<string>();reasons.add(reason);found.set(id,reasons);
      }
    };
    add(this.byTask.get(task),'From this task');
    add(item.knowledge_refs,'Requested by commander');
    for(const dep of item.dependencies)add(this.byTask.get(dep),'Declared dependency');
    for(const subject of item.subjects??[])add(this.bySubject.get(key(subject)),'Shared subject · '+subject);
    for(const input of item.inputs)add(this.byInput.get(input),'Shared input · '+basename(input));
    return found;
  }
  view(task?:string,mission?:string,view?:string):KnowledgeGraph {
    const related=task?this.related(task):undefined;
    const scope=mission??(task&&this.items.get(task)!.mission);
    if(task&&scope!==this.items.get(task)!.mission)throw new BadRequest('The task belongs to another mission.');
    const missions=scope?this.missions.filter(row=>row.id===scope):this.missions;
    if(scope&&!missions.length)throw new BadRequest('Unknown knowledge mission.');
    if(view==='reasoning'&&!scope)throw new BadRequest('Choose a mission to inspect its reasoning map.');
    if(view==='library'&&scope)throw new BadRequest('Open the project library outside a mission.');
    const nodes=[...this.nodes.values()].filter(n=>view==='library'?reusable(n):!scope||n.origins[0].mission===scope);
    const visible=new Set(nodes.map(n=>n.id));
    const cost=emptyCost();
    for(const {id} of missions) {
      const row=this.costs.get(id);
      if(row)for(const field of Object.keys(cost) as (keyof KnowledgeCost)[])cost[field]+=row[field];
    }
    return {project:this.project,revision:this.revision,nodes,missions,cost,
      edges:scope||view==='library'?this.edges.filter(e=>visible.has(e.from)&&visible.has(e.to)):this.edges,
      ...(scope&&view==='reasoning'?{reasoning:reasoningMap(this.data,scope)}:{}),
      tasks:[...this.items.values()].filter(item=>!scope||item.mission===scope)
        .map(({id,title,mission,subjects,context_mode,knowledge_refs})=>({id,title,mission,subjects:subjects??[],context_mode,knowledge_refs})),
      ...(related?{related:[...related].map(([id,reasons])=>({id,reasons:[...reasons]}))}:{})};
  }
  forTask(task:string,select=false) {
    const item=this.items.get(task)!;
    const mode=item.context_mode??'shared';
    if(mode==='independent')return;
    const pins=item.knowledge_refs?this.references(mode,item.knowledge_refs,item.mission):[];
    return this.brief(select?item.title+' '+item.objective:'',item.mission,new Set(this.related(task).keys()),mode,pins);
  }
  forReports(reports:string[]) {
    const ids=new Set<string>();
    for(const node of this.nodes.values())if(node.origins.some(o=>o.report&&reports.includes(o.report)))ids.add(node.id);
    if(ids.size)return this.brief('',this.nodes.get([...ids][0])!.origins[0].mission,ids,'synthesis');
  }
  private ranked(query:string,mission?:string,explicit=new Set<string>(),automatic=false) {
    const matches=new Map<string,number>();
    for(const id of explicit.keys())matches.set(id,0);
    const words=[...terms(query)].filter(term=>!['and','are','for','from','of','on','in','is','to','the','this','that','with'].includes(term));
    const automaticChat=automatic&&!mission;
    const minimum=Math.ceil(words.length/3);
    const normalized=key(query).toLowerCase();
    for(const term of words) {
      // A number in a long question can name a subject, but shared amounts
      // in the body of two reports do not establish relevance.
      const weight=automaticChat&&words.length>3&&/^\p{N}+$/u.test(term)?0:1;
      for(const id of this.postings.get(term)??[])matches.set(id,(matches.get(id)??0)+weight);
    }
    return [...matches].map(([id,score])=>({node:this.nodes.get(id)!,score,direct:explicit.has(id)}))
      .filter(({node})=>mission?node.origins[0].mission===mission&&shareable(node):reusable(node))
      // One incidental word from a full document (e.g. "confirm") is too
      // little for a multi-word Chat query. Keep explicit and named sources.
      .filter(({node,score,direct})=>!automaticChat||direct||
        score>=(node.artifact&&words.length>1?Math.max(2,minimum):minimum)||normalized.includes(node.subject.toLowerCase()))
      .sort((a,b)=>Number(b.direct)-Number(a.direct)||b.score-a.score||
        Number(!!a.node.artifact)-Number(!!b.node.artifact)||b.node.origins[0]!.time.localeCompare(a.node.origins[0]!.time))
      .map(row=>row.node);
  }
  search(query:unknown) {
    const term=field(query,'A project search',256);
    // A qualified subject is an exact lookup, including the closure record.
    // Closure metadata is returned on request and never injected as a new finding.
    const nodes=specificSubject(term)?[...this.bySubject.get(key(term))??[]].map(id=>this.nodes.get(id)!)
      .filter(n=>reusable(n)||n.kind==='question'&&(n.conclusion||n.disposition))
      .sort((a,b)=>Number(b.kind==='question')-Number(a.kind==='question')||b.origins.at(-1)!.time.localeCompare(a.origins.at(-1)!.time)):this.ranked(term);
    const entries=nodes.slice(0,6).map(n=>({
      id:n.id,subject:clip(n.subject,128),kind:n.kind,version:n.version,condition:n.condition,status:n.status,
      ...(n.kind==='question'?{conclusion:n.conclusion,disposition:n.disposition,criterion:n.criterion,verifiedBy:n.verifiedBy}:{}),
      statement:clip(n.statement,480),evidence:n.evidence.slice(0,3),disputed:n.disputed,limit:n.limit&&clip(n.limit,128)
    }));
    return {entries};
  }
  async brief(query:string,mission?:string,explicit=new Set<string>(),mode:ContextMode='shared',pins:string[]=[]):Promise<KnowledgeBrief|undefined> {
    const choices=mode==='synthesis'?this.comparison(pins,mission)!:new Set(pins);
    const ranked=this.ranked(query,mission,explicit,true);
    if(mode==='synthesis')for(const node of ranked) {
      if(!node.disputed||choices.has(node.id)||choices.size===6)continue;
      const group=this.comparison([...choices,node.id],mission);
      if(group&&group.size<=6)for(const ref of group)choices.add(ref);
    }
    for(const node of ranked) {
      if(node.disputed||mode==='evidence_only'&&!node.artifact)continue;
      choices.add(node.id);
    }
    if(!choices.size)return;
    const sources=new Set<string>(),seen=new Set<string>();
    const cards:KnowledgeBrief['cards']=[];
    for(const ref of choices) {
      const node=this.nodes.get(ref)!;
      if(cards.length===6)break;
      if(node.artifact&&sources.has(node.id)&&!pins.includes(ref))continue;
      const evidence=node.evidence.slice(0,3);
      if(node.artifact)evidence.push(node.id);
      for(const id of evidence)sources.add(id);
      const scope=node.version?' · '+node.version:'';
      const source=evidence.length?'\nEvidence: '+evidence.map(id=>'knowledge:'+id).join(', '):'';
      const limit=node.limit?'\nLimits: '+clip(node.limit,128):node.condition?'\nWhen: '+node.condition:'';
      const dispute=node.disputed?' · Disputed':'';
      const header=node.kind+' · '+node.status+dispute+' · '+clip(node.subject,128)+scope+' · r'+node.revision;
      const content=clip(header+(node.artifact?'':'\n'+clip(node.statement,480))+limit,1024-Buffer.byteLength(source))+source;
      if(!node.disputed&&!pins.includes(ref)&&seen.has(content))continue;
      seen.add(content);
      cards.push({id:node.id,content});
    }
    return {cards,sources:await Promise.all([...sources].map(id=>source(id,this.sources.get(id)!)))};
  }
}
