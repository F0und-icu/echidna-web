import type {ContextCapacity,InputRecovery} from '../../shared/workbench.js';
import {node,waitMark} from '../dom.js';
import {atLatest} from './timeline.js';

export function acceptsDraft(mode:InputRecovery|undefined,text:string) {
  return !mode||text==='/context'||text==='/exit'||text===(mode==='resume'?'/resume':'/compact');
}

/** Send a single native control independently of the current draft and attachment. */
export function setupRecovery(form:HTMLFormElement,send:(command:string)=>Promise<unknown>,onError:(error:unknown)=>void) {
  const bar=node('fieldset','input-recovery'),heading=node('strong'),hint=node('span');
  const copy=node('div'),actions=node('div','recovery-actions'),waiting=waitMark();
  const inspect=node('button','','Inspect'),next=node('button','recovery-next');
  bar.hidden=true;
  bar.setAttribute('aria-label','Session recovery');
  copy.setAttribute('role','status');
  inspect.type=next.type='button';
  inspect.title='Inspect context usage (/context)';
  copy.append(heading,hint);actions.append(inspect,next);bar.append(copy,waiting,actions);form.prepend(bar);
  let pending=false,available=false;
  async function run(command:string) {
    pending=bar.disabled=true;
    try { await send(command); }
    catch(error) { onError(error); }
    finally { pending=false;bar.disabled=!available; }
  }
  inspect.onclick=()=>run('/context');
  return (mode:InputRecovery|undefined,ready:boolean,transcript:HTMLElement,capacity?:ContextCapacity)=>{
    if(!mode){if(!bar.hidden)bar.hidden=true;return;}
    available=ready;
    bar.disabled=pending||!ready;
    const resume=mode==='resume';
    // Only the actual rejected candidate explains a stop. A high last
    // accepted input alone can also precede an unrelated transport failure.
    const report=capacity?.phase==='stopped'?capacity.report:undefined;
    const title=(resume?'Turn stopped':'Context limit reached')+
      (report?' · '+(report.needed-report.limit).toLocaleString('en-US')+' tokens over':'');
    if(!bar.hidden&&bar.dataset.mode===mode&&heading.textContent===title)return;
    const pinned=atLatest(transcript);
    bar.hidden=false;
    bar.dataset.mode=mode;
    heading.textContent=title;
    hint.textContent=resume?'Rebuild from saved history. Commands are not replayed. A saved record cannot restart a terminal.':'Compact uses the model to summarize history.';
    next.textContent=resume?'Resume':'Compact';
    next.title=resume?'Rebuild the session (/resume)':'Summarize earlier work (/compact)';
    next.onclick=()=>run(resume?'/resume':'/compact');
    if(pinned)transcript.scrollTop=transcript.scrollHeight;
  };
}
