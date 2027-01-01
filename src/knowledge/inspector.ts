import type {KnowledgeEdge,KnowledgeGraph,KnowledgeNode} from '../../shared/knowledge.js';
import {icon,node} from '../dom.js';
import {workspaceLink} from '../layout.js';
import {badge,label,mark,statusLabel} from './graph.js';

const relations:Record<KnowledgeEdge['relation'],[string,string]>={
  supports:['Cited by','Source'],addresses:['Addresses','Addressed by'],supersedes:['Revises','Revised by'],
  derived_from:['Input to','Input from'],learned_from:['Lesson from','Lesson'],
  refutes:['Refutes','Challenged by'],invalidates:['Invalidates','Invalidated by']
};
const fileSize=(bytes:number)=>bytes<1024?bytes+' B':bytes<1048576?(bytes/1024).toFixed(1)+' KB':(bytes/1048576).toFixed(1)+' MB';
export function inspector(data:KnowledgeGraph,entry:KnowledgeNode,all:Map<string,KnowledgeNode>,choose:(id:string)=>void) {
  const aside=node('aside','kg-inspector'),body=node('div','kg-record'),top=node('div','kg-line');
  aside.setAttribute('aria-label','Knowledge details');
  const meta=node('div','kg-id');
  meta.append(node('code','',entry.id),node('span','','Rev '+entry.revision));
  top.append(mark(entry),node('strong','',label(entry)),badge(entry));
  body.append(top,meta,node('h3','',entry.subject));
  if(entry.version)body.append(node('small','kg-version','Version '+entry.version));
  if(entry.disputed)body.append(node('p','kg-dispute','Disputed · Compare the linked findings and their conditions.'));
  if(!entry.artifact)body.append(node('p','kg-statement',entry.statement));
  if(entry.conclusion)body.append(node('p','kg-note','Reviewed conclusion · '+entry.conclusion));
  if(entry.disposition)body.append(node('p','kg-note',entry.disposition.reason));
  if(entry.disposition?.reopen_condition)body.append(node('p','kg-note','Reopen when · '+entry.disposition.reopen_condition));
  if(entry.verifiedBy)body.append(node('p','kg-note','Independent report · '+entry.verifiedBy));
  for(const citation of entry.citations??[]) {
    const link=node('a','kg-download',citation.path);
    link.href='/api/missions/artifact?'+new URLSearchParams({report:citation.report,index:String(citation.index)});
    body.append(node('p','kg-note',citation.criterion),link,node('code','kg-hash','SHA-256 '+citation.hash));
  }
  if(entry.condition)body.append(node('p','kg-note','Applies when · '+entry.condition));
  if(entry.lesson)body.append(node('p','kg-note','Saved to '+entry.lesson.worker+' · '+(entry.status==='reviewed'?'Reviewed by '+entry.origins[0].worker:'Review unconfirmed · excluded from retrieval')));
  if(entry.limit)body.append(node('p','kg-note','Limits · '+entry.limit));
  if(entry.criterion)body.append(node('h4','kg-kicker','Cited check'),node('p','',entry.criterion));
  if(entry.artifact) {
    const {bytes,hash,report,index,indexed}=entry.artifact;
    const link=node('a','kg-download','Download original · '+fileSize(bytes));
    link.href='/api/missions/artifact?'+new URLSearchParams({report,index:String(index)});
    link.prepend(icon('down'));link.download=entry.subject;
    body.append(node('p','kg-note',indexed?'Cited in an accepted check · indexed':'Outside automatic retrieval'),
      node('h4','kg-kicker','SHA-256'),node('code','kg-hash',hash),link);
  }
  if(data.related) {
    const pair=data.related.find(row=>row.id===entry.id);
    body.append(node('h4','kg-kicker','Task relevance'),node('p','',pair?.reasons.join(' · ')??'No explicit link found'));
  }
  const linked=new Map<string,string>();
  for(const id of entry.evidence)linked.set(id,'Source');
  for(const {from,to,relation} of data.edges) {
    if(from===entry.id)linked.set(to,relations[relation][0]);
    if(to===entry.id)linked.set(from,relations[relation][1]);
  }
  const links=node('div','kg-references');
  links.append(node('h4','kg-kicker','Connections · '+linked.size));
  for(const [id,relation] of linked) {
    const target=all.get(id)!,button=node('button','kg-reference'),text=node('span');
    text.append(node('small','',relation+' · '+statusLabel(target)),node('b','',target.subject+(target.revision>1?' · r'+target.revision:'')));
    button.type='button';button.append(mark(target),text,icon('chevron'));button.onclick=()=>choose(id);
    button.title=target.statement;links.append(button);
  }
  if(!linked.size)links.append(node('p','kg-note','No explicit link found'));
  const origins=node('div','kg-origins');
  origins.append(node('h4','kg-kicker','Provenance'));
  for(const origin of entry.origins) {
    const task=data.tasks.find(row=>row.id===origin.task)!,mission=data.missions.find(row=>row.id===origin.mission)!;
    const link=workspaceLink('missions',task.title,{mission:mission.id,task:task.id});
    link.prepend(icon('phases'));link.title='View this task in Command map';
    const byline=node('div','kg-byline');
    byline.append(node('strong','',origin.worker),node('time','',new Date(origin.time).toLocaleString()));
    origins.append(link,byline,node('p','kg-note',mission.title));
    if(origin.report)origins.append(node('code','kg-report','Report '+origin.report));
  }
  aside.append(body,links,origins);
  return aside;
}
