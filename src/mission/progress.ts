import type {Mission,VerificationPath,WorkItem} from '../../shared/mission.js';
import {icon,node,readable} from '../dom.js';

export interface PathStep {
  task:WorkItem;depth:number;status:string;finding?:string;needsPlan?:boolean;
}

/** A reading view over the same graph. Depth groups parallel ideas without
 * implying an order between independent tasks. Only final citations select a path. */
export function createProgressPath(map:HTMLElement,locate:(id:string)=>void) {
  const button=node('button','mission-button mission-path-toggle'),panel=node('section','mission-path');
  button.type='button';button.append(icon('path'),node('span','','Path'));button.title='Show progress path';
  button.setAttribute('aria-label',button.title);button.setAttribute('aria-expanded','false');
  panel.hidden=true;panel.setAttribute('aria-label','Mission progress path');
  const heading=node('header'),title=node('strong'),back=node('button','mission-button'),body=node('div','mission-path-body');
  back.type='button';back.append(icon('grid'),node('span','','Map'));back.setAttribute('aria-label','Back to task map');
  heading.append(icon('path'),title,back);panel.append(heading,body);
  let mission:Mission,steps:PathStep[],paths:VerificationPath[],chosen:VerificationPath|undefined;
  function close(){
    if(panel.hidden)return;
    const restore=panel.contains(document.activeElement);
    panel.hidden=true;button.setAttribute('aria-expanded','false');
    for(const child of map.children)if(child instanceof HTMLElement)child.inert=false;
    if(restore)button.focus({preventScroll:true});
  }
  back.onclick=close;
  panel.onkeydown=event=>{
    if(event.key==='Escape'&&!event.isComposing){event.preventDefault();event.stopPropagation();close();}
  };
  button.onclick=()=>{
    for(const child of map.children)if(child instanceof HTMLElement&&child!==panel)child.inert=true;
    panel.hidden=false;button.setAttribute('aria-expanded','true');render();
    map.scrollIntoView({block:'nearest'});
    back.focus({preventScroll:true});
  };
  function render(){
    const focus=document.activeElement,scroll=body.scrollTop;
    const complete=paths.length>0;
    const visible=chosen?[chosen]:paths;
    const traced=new Set(visible.flatMap(p=>p.items)),ends=new Set(visible.flatMap(p=>p.ends));
    const labels=new Map(steps.map(({task},i)=>[task.id,'T'+String(i+1).padStart(2,'0')]));
    const pending=steps.filter(s=>s.needsPlan).length;
    title.textContent=complete?'Verified path':'Progress path';
    const goal=node('div','mission-path-goal');
    goal.append(node('small','','Goal'),node('strong','',mission.goal));
    const fragment=document.createDocumentFragment();
    fragment.append(goal);
    if(paths.length>1) {
      const controls=node('div','mission-path-criteria');
      controls.setAttribute('role','group');controls.setAttribute('aria-label','Verified criteria');
      for(const path of [undefined,...paths]) {
        const choice=node('button','',path?.criterion??'All criteria');choice.type='button';
        choice.setAttribute('aria-pressed',String(chosen===path));
        choice.prepend(icon(path?'check':'phases'));
        choice.onclick=()=>{chosen=path;render();};
        controls.append(choice);
      }
      fragment.append(controls);
    } else if(complete) {
      const criterion=node('p','mission-path-note',paths[0].criterion);
      criterion.prepend(icon('check'));fragment.append(criterion);
    } else {
      const note=pending?pending+' awaiting a decision':readable(mission.state)+' · '+steps.length+' tasks';
      fragment.append(node('p','mission-path-note',note));
    }
    const levels=new Map<number,HTMLElement>(),other=node('details','mission-path-other');
    other.open=!!body.querySelector('.mission-path-other[open]');
    for(const {task,depth,status,finding,needsPlan} of steps) {
      const direct=ends.has(task.id),onPath=traced.has(task.id);
      const row=node('button','mission-path-step');row.type='button';row.dataset.task=task.id;
      row.dataset.mode=direct?'verified':needsPlan?'pending':task.stop?.kind??task.state;
      const meta=node('span','mission-path-meta'),parents=task.dependencies.map(id=>labels.get(id)).join(' + ');
      meta.append(node('b','',labels.get(task.id)),node('span','',parents?'From '+parents:'Starting idea'),node('strong','',direct?'Verified':status));
      row.append(meta,node('strong','',task.title));
      const reason=task.decisions?.at(-1)?.reason;
      if(reason)row.append(node('span','mission-path-reason',reason));
      if(task.question&&task.question!==task.title)row.append(node('span','mission-path-question',task.question));
      if(finding)row.append(node('span','mission-path-finding',finding));
      if(task.stop||needsPlan)row.append(node('span','mission-path-next',task.stop?.reason??'Commander to decide the next step'));
      row.onclick=()=>{close();locate(task.id);};
      if(complete&&!onPath){other.append(row);continue;}
      let level=levels.get(depth);
      if(!level) {
        level=node('div','mission-path-level');
        level.append(node('small','',String(depth+1).padStart(2,'0')));
        levels.set(depth,level);
      }
      level.append(row);
    }
    for(const [,level] of [...levels].sort(([a],[b])=>a-b))fragment.append(level);
    if(complete){
      const end=node('div','mission-path-end');
      end.append(icon('check'),node('strong','',chosen?.criterion??'Goal verified'),
        node('small','',[...ends].map(id=>labels.get(id)).join(' + ')));
      fragment.append(end);
    }
    if(other.childElementCount){
      other.prepend(node('summary','','Other branches · '+other.childElementCount));
      fragment.append(other);
    }
    const active=focus instanceof HTMLButtonElement&&body.contains(focus)?focus:null;
    body.replaceChildren(fragment);body.scrollTop=scroll;
    if(active) {
      const same=Array.from(body.querySelectorAll('button')).find(b=>active.dataset.task?b.dataset.task===active.dataset.task:b.textContent===active.textContent);
      (same??back).focus({preventScroll:true});
    }
  }
  function update(current:Mission,rows:PathStep[],routes:VerificationPath[]){
    if(mission?.id!==current.id){close();chosen=undefined;body.replaceChildren();}
    mission=current;steps=rows;paths=routes;
    chosen=paths.find(p=>p.criterion===chosen?.criterion);
    if(!panel.hidden)render();
  }
  return {button,panel,update};
}
