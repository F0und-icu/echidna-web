import {isAbsolute,sep} from 'node:path';
import type {MissionData,ReviewImpact,RouteDecision,WorkItem} from '../../shared/mission.js';
import {BadRequest,Conflict} from '../errors.js';
import {member,object,strings,text} from './input.js';

function acceptedReport(data:MissionData,item:WorkItem) {
  if(item.state!=='accepted')return;
  const attempt=data.attempts.findLast(a=>a.item===item.id);
  return data.reports.find(r=>r.id===attempt?.report&&r.attempt===attempt.id&&r.decision==='accepted');
}

/** Only the direct questions on this edge can supply its release evidence. */
export function waitingDecision(data:MissionData,item:WorkItem,decision:RouteDecision|undefined) {
  const questions=item.dependencies.map(id=>member(data.items,id,'dependency')).filter(source=>source.question);
  if(!questions.length)return;
  if(decision?.reports.length===questions.length&&questions.every(source=>{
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
  if(waitingDecision(data,item,decision))throw new Conflict('A route decision must cite the accepted report of every direct exploration dependency, and no others.');
  if(decision&&!item.dependencies.some(id=>member(data.items,id,'dependency').question)) {
    throw new BadRequest('Only tasks with direct exploration dependencies take a decision. Publish different routes separately.');
  }
}

export function publishTask(data:MissionData,id:string,decision:RouteDecision|undefined) {
  const item=member(data.items,id,'task');
  checkPublication(data,item,decision);
  if(decision)(item.decisions??=[]).push(decision);
  if(item.eligibleWorkers)item.worker=null;
  item.state='queued';item.dispatched=true;item.blocker=null;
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
