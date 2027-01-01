import {randomUUID} from 'node:crypto';
import {isAbsolute,sep} from 'node:path';
import type {Mission,MissionData,Report,ReviewImpact,RouteDecision,VerificationPath,WorkItem} from '../../shared/mission.js';
import {BadRequest,Conflict} from '../errors.js';
import {member,object,strings,text} from './input.js';
import type {ReasoningStep} from '../../shared/knowledge.js';

function acceptedReport(data:MissionData,item:WorkItem) {
  if(item.state!=='accepted')return;
  const attempt=data.attempts.findLast(a=>a.item===item.id);
  return data.reports.find(r=>r.id===attempt?.report&&r.attempt===attempt.id&&r.decision==='accepted');
}

/** Publication checks the exact set. A derived task can also cite ordinary findings. */
export function waitingDecision(data:MissionData,item:WorkItem,decision:RouteDecision|undefined) {
  const questions=item.dependencies.map(id=>member(data.items,id,'dependency')).filter(source=>source.question);
  if(!questions.length)return;
  if(decision&&questions.every(source=>{
    const report=acceptedReport(data,source);
    return source.mission===item.mission&&report&&decision.reports.includes(report.id);
  }))return;
  return questions.map(source=>source.id);
}

export function routeDecision(raw:unknown):RouteDecision|undefined {
  if(raw===undefined)return;
  const value=object(raw);
  return {reports:strings(value.reports,'decision report IDs'),reason:text(value.reason,'a route decision reason'),time:new Date().toISOString()};
}

export function closedBranch(item:WorkItem) {
  return !!(item.closedBy||item.supersededBy||item.stop?.kind==='blocked'||item.proposition&&item.stop?.kind==='excluded');
}

// Dependencies always predate their consumers. Retire only work that has never
// started. A delivered wake or an attempt needs an explicit disposition.
export function closeDependents(data:MissionData,sources:string[]) {
  const closed=new Set(sources);
  for(const item of data.items) {
    const parent=item.dependencies.find(id=>closed.has(id));
    if(!parent||sources.includes(item.id))continue;
    closed.add(item.id);
    if(item.state==='cancelled')continue;
    if(item.state!=='queued'||data.attempts.some(a=>a.item===item.id))
      throw new Conflict('Resolve downstream work before closing its dependency: '+item.id);
    for(const message of data.inbox)if(message.graph?.item===item.id&&!message.graph.outcome&&message.state!=='cancelled') {
      if(message.state!=='queued')throw new Conflict('Settle the downstream graph wake first: '+item.id);
      message.state='cancelled';message.cancelReason='Dependency closed: '+parent;message.graph.outcome='unclaimed';
    }
    item.state='cancelled';item.closedBy=parent;item.blocker=null;
  }
}

export function checkPublication(data:MissionData,item:WorkItem,decision:RouteDecision|undefined) {
  if(member(data.missions,item.mission,'mission').state==='completed')throw new Conflict('This mission is complete.');
  if(closedBranch(item))throw new Conflict('This task is closed. Record a new task if its conditions change.');
  const questions=item.dependencies.filter(id=>member(data.items,id,'dependency').question);
  if(item.dependencies.some(id=>closedBranch(member(data.items,id,'dependency'))))
    throw new Conflict('A dependency is closed. Plan a new route if the conditions change.');
  if(decision&&!questions.length) {
    throw new BadRequest('Only tasks with direct exploration dependencies take a decision. Publish different routes separately.');
  }
  if((decision&&decision.reports.length!==questions.length)||waitingDecision(data,item,decision)) {
    throw new Conflict('A route decision must cite the accepted report of every direct exploration dependency, and no others.');
  }
}

export function publishTask(data:MissionData,id:string,decision:RouteDecision|undefined) {
  const item=member(data.items,id,'task');
  checkPublication(data,item,decision);
  if(decision)(item.decisions??=[]).push(decision);
  if(item.eligibleWorkers)item.worker=null;
  item.state='queued';item.dispatched=true;item.blocker=null;
  follow(data,item.dependencies);
}

// A draft can be abandoned. Only published work carries the finding forward.
export function decisionPoints(data:MissionData) {
  const open=new Set(data.missions.filter(m=>m.state!=='completed').map(m=>m.id));
  const points=new Set(data.items.filter(i=>open.has(i.mission)&&i.state==='accepted'&&!i.stop).map(i=>i.id));
  for(const item of data.items)if(item.dispatched&&item.state!=='cancelled') {
    for(const source of item.dependencies)points.delete(source);
  }
  return points;
}

export function advanceSources(data:MissionData,mission:Mission,reports:string[]) {
  if(mission.state==='completed')throw new Conflict('This mission is complete.');
  if(!reports.length||new Set(reports).size!==reports.length)throw new BadRequest('Use distinct, nonempty report IDs.');
  return reports.map(id=>{
    const report=member(data.reports,id,'report'),attempt=member(data.attempts,report.attempt,'attempt');
    const item=member(data.items,attempt.item,'task');
    if(item.mission!==mission.id||acceptedReport(data,item)!==report)throw new Conflict('Advance only from current accepted reports in this mission.');
    return item.id;
  });
}

export function missionContract({goal,limits,acceptance}:Mission) {
  return {goal,limits,criteria:acceptance};
}

export const nextInstruction='Use task_advance to extend a check or test a different explanation with reframe=true. For a conflict compare both sides with synthesis. For repeated or inconclusive work change the check, consider independent context, or name the blocker. Publish tasks with stop=null. To close a side branch use tasks=null and stop (excluded, resolved or blocked with a reopen_condition). Preserve the user goal, permissions and criteria. When verified, call mission_finish alone with the final answer and exact report mappings. Yield after dispatch, finish, or name the blocker.';

// Prior results are observations. Only the commander chooses whether to change direction.
export function planningSignals(data:MissionData,item:WorkItem,report:Report) {
  const signals:{kind:string;target?:string;count?:number}[]=[];
  for(const {relation} of report.knowledge??[]) {
    if(relation?.kind==='refutes')signals.push({kind:'conflict',target:relation.target});
    if(relation?.kind==='invalidates')signals.push({kind:'invalidation',target:relation.target});
  }
  if(report.conclusion==='inconclusive')signals.push({kind:'inconclusive'});
  const same=new Set(data.items.filter(other=>other.mission===item.mission&&
    (other.id===item.id||item.question&&other.question===item.question&&JSON.stringify(other.inputs)===JSON.stringify(item.inputs)))
    .map(other=>other.id));
  const count=data.attempts.filter(row=>same.has(row.item)&&row.inputStarted).length;
  if(count>1)signals.push({kind:'repeated_check',count});
  return signals;
}

export function planNotice(data:MissionData,ids:string[]) {
  const findings=ids.map(report=>{
    const finding=member(data.reports,report,'report'),{attempt,conclusion}=finding;
    const {item}=member(data.attempts,attempt,'attempt');
    const source=member(data.items,item,'task'),{mission,title,question}=source;
    return {mission,item,report,title,question,conclusion,signals:planningSignals(data,source,finding)};
  });
  const mission=member(data.missions,findings[0].mission,'mission');
  return '[Echidna host event; not a new operator instruction]\n'+JSON.stringify({
    mission:mission.id,...missionContract(mission),findings,instruction:nextInstruction
  });
}

// Most decisions happen in the review turn. Keep only references until the
// input boundary so cancelled reminders never duplicate the full brief.
export function queuePlan(data:MissionData,mission:Mission,sources:string[]) {
  const points=decisionPoints(data);
  const ids=sources.filter(id=>points.has(id)).map(id=>acceptedReport(data,member(data.items,id,'task'))!.id);
  if(!ids.length)return false;
  const pending=data.inbox.findLast(row=>row.worker===mission.commander&&row.state==='queued'&&row.plan);
  if(pending?.plan)pending.plan.push(...ids);
  else data.inbox.push({id:randomUUID(),worker:mission.commander,kind:'host',state:'queued',
    created:new Date().toISOString(),plan:ids,text:'Choose the next step for the accepted findings.'});
  return true;
}

export function retirePlans(data:MissionData,sources:string[]) {
  const tasks=new Set(sources);
  for(const row of data.inbox)if(row.state==='queued'&&row.plan) {
    const keep=row.plan.filter(id=>!tasks.has(member(data.attempts,member(data.reports,id,'report').attempt,'attempt').item));
    if(keep.length===row.plan.length)continue;
    if(!keep.length)row.state='cancelled';
    else row.plan=keep;
  }
}

export function follow(data:MissionData,sources:string[]) {
  if(!sources.length)return;
  for(const id of sources)delete member(data.items,id,'task').stop;
  retirePlans(data,sources);
}

/** Only explicit final citations and their real dependencies belong on the completion path. */
export function verificationPaths(data:MissionData,mission?:string):VerificationPath[] {
  const complete=data.missions.filter(m=>m.state==='completed'&&(mission===undefined||m.id===mission));
  if(!complete.length)return [];
  const order=new Map(data.items.map((item,i)=>[item.id,i]));
  const source=new Map(data.attempts.map(attempt=>[attempt.report,attempt.item]));
  return complete.flatMap(m=>m.verification.map(check=>{
    const ends=[...new Set(check.reports.map(id=>source.get(id)!))],pending=[...ends],path=new Set<string>();
    while(pending.length) {
      const id=pending.pop()!;
      if(path.has(id))continue;
      path.add(id);
      pending.push(...data.items[order.get(id)!].dependencies);
    }
    return {mission:m.id,criterion:check.criterion,ends,items:[...path].sort((a,b)=>order.get(a)!-order.get(b)!)};
  }));
}

/** Only submitted explanations, review records and formal verification paths. */
export function reasoningMap(data:MissionData,mission:string) {
  const points=decisionPoints(data);
  const steps=new Map<string,ReasoningStep>();
  for(const item of data.items)if(item.mission===mission) {
    const {id,title,objective,state,question,reframe,dependencies,decisions,stop,context_mode,blocker,replaces,supersededBy,closedBy,mission_criteria,proposition}=item;
    steps.set(id,{id,title,objective,state,question,reframe,dependencies,decisions,stop,context_mode,blocker,replaces,supersededBy,closedBy,mission_criteria,proposition,
      reports:[],attempts:0,needsPlan:points.has(id)});
  }
  const owners=new Map<string,{step:ReasoningStep;worker:string;session:string|null}>();
  for(const attempt of data.attempts) {
    const step=steps.get(attempt.item);
    if(step){step.attempts++;owners.set(attempt.id,{step,worker:attempt.worker,session:attempt.session});}
  }
  for(const {id,attempt,summary,conclusion,review,reviewedBy,verifies,decision,checks} of data.reports) {
    const owner=owners.get(attempt);
    if(owner)owner.step.reports.push({id,summary,conclusion,review,reviewedBy,verifies,decision,worker:owner.worker,session:owner.session,
      checks:checks.map(({criterion,result,not_applicable})=>({criterion,result,not_applicable}))});
  }
  return {steps:[...steps.values()],paths:verificationPaths(data,mission)};
}

/** Count dependency releases separately from drafts that still need a choice. */
export function reviewImpact(data:MissionData,item:WorkItem):ReviewImpact {
  const unlocks:string[]=[],choices:string[]=[];
  for(const next of data.items) {
    if(next.state!=='queued'||next.blocker||!next.dependencies.includes(item.id))continue;
    const remaining=next.dependencies.filter(id=>id!==item.id).map(id=>member(data.items,id,'dependency'));
    if(item.question&&!next.dispatched&&remaining.every(other=>!other.question||other.state==='accepted'))choices.push(next.id);
    else if(next.dispatched&&remaining.every(other=>other.state==='accepted'))unlocks.push(next.id);
  }
  return {unlocks,choices};
}

export function resourceConflict(a:string,b:string) {
  return a===b||(isAbsolute(a)&&isAbsolute(b)&&(a.startsWith(b+sep)||b.startsWith(a+sep)));
}

// A path shared as a read-only input declares which accepted version to check.
// Writers may intentionally replace it. Prose in inputs is not a path.
export function attemptPlan(data:MissionData,item:WorkItem,started:string) {
  const direct=new Set(item.dependencies.map(id=>acceptedReport(data,member(data.items,id,'dependency'))));
  // Reports are appended in submission order. A repair supersedes the same
  // path in an earlier dependency, regardless of the order of dependency IDs.
  const sources=new Map<string,{report:string;path:string;hash:string}>();
  for(const report of data.reports) {
    if(!direct.has(report))continue;
    for(const {path,hash} of report.artifacts) {
      if(item.inputs.includes(path)&&!item.resources.some(r=>resourceConflict(r,path)))sources.set(path,{report:report.id,path,hash});
    }
  }
  return {...(sources.size?{sources:[...sources.values()]}:{}),...(item.checkpointSeconds?{
    checkpoint:{due:new Date(Date.parse(started)+item.checkpointSeconds*1000).toISOString()}}:{})};
}
