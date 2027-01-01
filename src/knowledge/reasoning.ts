import type {ContextMode,KnowledgeGraph,ReasoningStep} from '../../shared/knowledge.js';
import {icon,node,readable,revealPaperContent} from '../dom.js';
import {workspaceLink} from '../layout.js';
import {mark,statusLabel} from './graph.js';
import {requestedSources} from './navigation.js';

const boundary:Record<ContextMode,string>={
  shared:'Use related work in this mission and any named project sources.',
  evidence_only:'Start a fresh Session with originals only, without earlier interpretations.',
  independent:'Start a fresh Session with the assignment and mission contract, without prior findings.',
  synthesis:'Compare competing findings, their conditions and cited sources.'
};
const blocked=(step:ReasoningStep)=>step.blocker&&['queued','running','awaiting_report'].includes(step.state);

/** Only explicit routes and cited checks. A change of plan is not a dependency. */
export function reasoningMap(graph:KnowledgeGraph,initial:string,selected:(step:string)=>void) {
  const mission=graph.missions[0],{steps,paths}=graph.reasoning!;
  const panel=node('section','rm-panel');
  panel.setAttribute('aria-label','Reasoning map');
  if(!steps.length) {
    const empty=node('div','kg-empty');
    empty.append(icon('path'),node('h3','','No routes yet'),node('p','','Questions, checks and decisions will appear here as tasks are added.'),
      workspaceLink('missions','Open task graph',{mission:mission.id}));
    panel.append(empty);return panel;
  }
  const byId=new Map(steps.map((s,i)=>[s.id,{step:s,number:String(i+1).padStart(2,'0')}]));
  const owners=new Map(steps.flatMap(step=>step.reports.map(r=>[r.id,step.id] as const)));
  const verified=new Set(paths.flatMap(p=>p.items)),ends=new Set(paths.flatMap(p=>p.ends));
  const toolbar=node('div','kg-legend'),deck=node('div','kg-deck'),canvas=node('section','kg-canvas rm-canvas');
  const list=node('div','rm-steps'),details=node('aside','kg-inspector rm-detail'),footer=node('div','kg-foot');
  list.setAttribute('aria-label','Recorded routes');details.setAttribute('aria-label','Decision details');
  footer.append(node('span','','Only reported findings, decisions and checks are shown.'));
  canvas.append(list,footer);deck.append(canvas,details);panel.append(toolbar,deck);
  const groups=[
    {name:'All routes',rows:steps},
    {name:'Open decisions',rows:steps.filter(s=>s.needsPlan||blocked(s)||
      ['review','awaiting_report','failed','unknown'].includes(s.state))},
    {name:'Verified path',rows:steps.filter(s=>verified.has(s.id))},
    {name:'Excluded',rows:steps.filter(s=>s.stop?.kind==='excluded'||s.reports.some(r=>r.decision==='accepted'&&r.conclusion==='excluded'))},
    {name:'Blocked',rows:steps.filter(s=>s.stop?.kind==='blocked')},
  ];
  const cards=new Map<string,HTMLButtonElement>(),tabs:HTMLButtonElement[]=[];
  const links=(step:ReasoningStep)=>step.reframe?step.reframe.reports.map(r=>owners.get(r)!):step.dependencies;
  function inspect(step:ReasoningStep,scroll=false) {
    selected(step.id);
    const mode=step.context_mode??'shared';
    for(const [id,card] of cards)card.setAttribute('aria-pressed',String(id===step.id));
    const head=node('div','kg-record'),top=node('div','kg-line');
    top.append(node('span','kg-kicker','Step '+byId.get(step.id)!.number),node('small','kg-version',readable(mode)));
    head.append(top,node('h3','',step.title),node('p','kg-statement',step.objective));
    head.append(node('p','kg-note',boundary[mode]));
    if(step.question)head.append(node('h4','kg-kicker',step.proposition?'Proposition':'Question'),node('p','',step.question));
    if(step.proposition)head.append(node('small','kg-version',step.proposition.version),node('p','kg-note',step.proposition.boundary),
      node('h4','kg-kicker','Deciding check'),node('p','',step.proposition.check));
    const parents=links(step);
    if(parents.length) {
      const trail=node('div','rm-parents');
      for(const id of parents) {
        const source=byId.get(id)!,link=node('button','kg-action','↖ '+source.number+'  '+source.step.title);
        link.type='button';link.onclick=()=>{
          if(!cards.has(id))show(0,source.step);
          else inspect(source.step);
          cards.get(id)!.scrollIntoView({block:'nearest'});cards.get(id)!.focus({preventScroll:true});
        };
        trail.append(link);
      }
      head.append(node('h4','kg-kicker',step.reframe?'Informed by · separate root':'Depends on'),trail);
    }
    for(const change of step.reframe?[step.reframe]:step.decisions??[])
      head.append(node('h4','kg-kicker',step.reframe?'Change of direction':'Route decision'),node('p','',change.reason));
    if(step.blocker)head.append(node('h4','kg-kicker','Blocker'),node('p','',step.blocker));
    if(step.stop)head.append(node('h4','kg-kicker',readable(step.stop.kind)),node('p','',step.stop.reason));
    if(step.stop?.reopen_condition)head.append(node('h4','kg-kicker','Reopen condition'),node('p','',step.stop.reopen_condition));
    details.replaceChildren(head);
    const records=graph.nodes.filter(n=>n.origins.some(o=>o.task===step.id));
    if(step.mission_criteria?.length)head.append(node('h4','kg-kicker','Planned mission criteria'),...step.mission_criteria.map(c=>node('p','',c)));
    if(step.supersededBy)head.append(node('p','kg-note','Superseded by accepted task '+step.supersededBy));
    if(step.closedBy)head.append(node('p','kg-note','Closed with dependency '+step.closedBy));
    if(step.replaces)head.append(node('p','kg-note','Replaces failed task '+step.replaces.item));
    for(const report of step.reports) {
      const group=node('div','kg-record'),status=node('div','kg-line');
      status.append(node('h4','kg-kicker',report.conclusion?readable(report.conclusion):'Report'),node('span','kg-state',readable(report.decision)));
      group.append(status,node('p','kg-statement',report.summary));
      group.append(node('p','kg-note','Submitted by '+report.worker+(report.session?' · Session '+report.session:'')+
        (report.reviewedBy?' · Reviewed by '+report.reviewedBy:'')));
      if(report.verifies)group.append(node('p','kg-note','Independently verifies report '+report.verifies));
      for(const check of report.checks) {
        const row=node('div','rm-check');
        row.append(node('span','',check.criterion),node('small','',check.not_applicable??readable(check.result)));group.append(row);
      }
      if(report.review)group.append(node('h4','kg-kicker','Review'),node('p','',report.review));
      details.append(group);
    }
    const refs=node('div','kg-references');
    for(const path of paths)if(path.ends.includes(step.id))refs.append(node('h4','kg-kicker','Final verification'),node('p','',path.criterion));
    const requested=graph.tasks.find(t=>t.id===step.id)!.knowledge_refs;
    if(requested?.length)refs.append(requestedSources(requested));
    if(records.length)refs.append(node('h4','kg-kicker','Knowledge · '+records.length));
    for(const record of records) {
      const link=workspaceLink('knowledge','',{mission:mission.id,node:record.id}),copy=node('span');
      copy.append(node('small','',readable(record.kind)+' · '+statusLabel(record)),node('b','',record.statement));
      link.className='kg-reference';link.append(mark(record),copy,icon('chevron'));refs.append(link);
    }
    refs.append(workspaceLink('missions','Inspect task →',{mission:mission.id,task:step.id}));details.append(refs);
    if(scroll) {
      revealPaperContent(details);
      if(details.getBoundingClientRect().top>innerHeight*.85)details.scrollIntoView({block:'start'});
    }
  }
  function show(index:number,preferred?:ReasoningStep) {
    const {rows}=groups[index];
    tabs.forEach((tab,i)=>tab.setAttribute('aria-pressed',String(index===i)));
    list.replaceChildren();cards.clear();
    for(const step of rows) {
      const card=node('button','rm-card'),pin=node('span','rm-pin',byId.get(step.id)!.number);
      card.type='button';card.dataset.step=step.id;
      card.dataset.path=ends.has(step.id)?'end':verified.has(step.id)?'verified':blocked(step)?'blocked':step.stop?.kind??'';
      const content=node('span','rm-copy'),meta=node('span','rm-meta'),state=node('span','kg-state');
      const parents=links(step),source=parents.map(id=>byId.get(id)!.number).join(' + ');
      const kind=step.reframe?'New direction':parents.length?'Follow-up':step.question?'Hypothesis check':'Starting point';
      meta.append(node('small','',kind+(source?' · from '+source:'')),node('small','',readable(step.context_mode??'shared')));
      const result=step.reports.at(-1);
      state.textContent=ends.has(step.id)?'Final evidence':step.stop?readable(step.stop.kind):step.needsPlan?'Needs decision':
        verified.has(step.id)?'Verified path':blocked(step)?'Blocked':readable(step.state);
      content.append(meta,node('strong','',step.title),node('span','rm-preview',step.stop?.reason??step.blocker??step.question??result?.summary??step.objective));
      if(step.attempts>1)content.append(node('small','',step.attempts+' attempts'));
      card.append(pin,content,state);card.onclick=()=>inspect(step,true);cards.set(step.id,card);list.append(card);
    }
    const focus=preferred??rows.at(-1)!;
    inspect(focus);
    const card=cards.get(focus.id)!;
    requestAnimationFrame(()=>{list.scrollTop=card.offsetTop-(list.clientHeight-card.offsetHeight)/2;});
  }
  groups.forEach(({name,rows},index)=>{
    const tab=node('button','kg-action',name);
    tab.type='button';tab.append(node('b','',rows.length.toString()));tab.disabled=!rows.length;
    if(index===2&&!paths.length)tab.title='Available once the mission has a verified final report.';
    tab.onclick=()=>show(index);tabs.push(tab);toolbar.append(tab);
  });
  show(0,byId.get(initial)?.step??steps.findLast(step=>ends.has(step.id))??steps.find(step=>step.needsPlan));
  return panel;
}
