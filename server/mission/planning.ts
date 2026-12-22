import {randomUUID} from 'node:crypto';
import {isAbsolute,sep} from 'node:path';
import type {Mission,MissionData,ReviewImpact,RouteDecision,VerificationPath,WorkItem} from '../../shared/mission.js';
import {BadRequest,Conflict} from '../errors.js';
import {member,object,strings,text} from './input.js';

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

export function checkPublication(data:MissionData,item:WorkItem,decision:RouteDecision|undefined) {
  if(member(data.missions,item.mission,'mission').state==='completed')throw new Conflict('This mission is complete.');
  const questions=item.dependencies.filter(id=>member(data.items,id,'dependency').question);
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

export const nextInstruction='If all criteria are verified, call mission.finish. Otherwise test the next distinct idea via control CLI task.advance with mission, reports, reason and tasks (task.create fields without mission or dependencies). Merge relevant findings. For a side branch use stop (excluded, resolved or blocked) instead of tasks. Leave work running, finish, or name the blocker.';

export function planNotice(data:MissionData,ids:string[]) {
  const findings=ids.map(report=>{
    const {attempt,conclusion}=member(data.reports,report,'report');
    const {item}=member(data.attempts,attempt,'attempt');
    const {mission,title,question}=member(data.items,item,'task');
    return {mission,item,report,title,question,conclusion};
  });
  const mission=member(data.missions,findings[0].mission,'mission');
  return '[Echidna host event; not a new operator instruction]\n'+JSON.stringify({
    mission:mission.id,goal:mission.goal,criteria:mission.acceptance,findings,instruction:nextInstruction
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
