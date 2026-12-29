import {expandFrom,icon,node,loadingPreview} from '../dom.js';
import {request,requireSameScope,watchScope} from '../api.js';
import {observationTime} from '../conversation/receipt.js';
import type {AgentTerminal,TerminalReport} from '../../shared/terminal.js';
import {terminalScreen} from './screen.js';
import {commandHistory} from './history.js';

function button(name:string,symbol:string,run:()=>void){
  const button=node('button','term-action');
  button.type='button';
  button.append(icon(symbol),node('span','',name));
  button.onclick=run;
  return button;
}
function stateBadge(t:AgentTerminal){
  const label={running:'Running',stopping:'Stopping',completed:'Exited',failed:'Failed',cancelled:'Terminated',unconfirmed:'Unconfirmed'}[t.state];
  const badge=node('span','term-status',label+(t.exitCode===null?'':' · '+t.exitCode));
  badge.dataset.state=t.state;
  if(t.reason)badge.title=t.reason;
  return badge;
}
function metadata(symbol:string,text:string){
  const line=node('span','term-meta');
  line.append(icon(symbol),text);
  return line;
}

function pane(){
  const output=node('section','term-console'),head=node('header','term-head');
  const host=node('div','term-canvas'),foot=node('footer','term-foot');
  const screen=terminalScreen(host);
  output.append(head,host,foot);
  function render(t:AgentTerminal){
    const name=node('strong','',t.program);
    name.title=t.program;
    const pid=node('code','',t.pid===null?'PTY':'PID '+t.pid);
    pid.title=t.id;
    output.setAttribute('aria-label',t.program+' · '+pid.textContent);
    head.replaceChildren(icon('terminal'),name,pid,stateBadge(t),screen.latest);
    const hint=node('span','term-hint');
    const running=t.state==='running'||t.state==='stopping';
    hint.append(icon(running?'persona':'archive'),running?'Agent controlled · Read only':'Recorded output · Read only');
    const detail=node('small','term-stream');
    if(t.truncated)detail.append(node('span','term-truncated','Preview truncated'));
    detail.append('Observed ',observationTime(t.observedAt));
    foot.replaceChildren(hint,detail);
    if(t.readError)foot.append(node('span','term-truncated',t.readError));
  }
  return {output,head,host,foot,screen,render};
}

type TerminalContext={session:string|null;ready:boolean;connected:boolean;worker?:string};

export function setupTerminalPage(page:HTMLElement){
  const stage=node('div','term-stage'),bar=node('div','term-bar'),tabs=node('div','term-tabs');
  const layout=node('section','term-layout'),rail=node('aside','term-rail'),entries=node('div','term-entries');
  const scope=node('div','term-scope'),panes=node('div','term-panes');
  const primary=pane(),secondary=pane();
  const {output,head,host,foot,screen}=primary;
  let split:'auto'|'on'|'off'='auto',peer:AgentTerminal|undefined;
  const divide=button('Split view','grid',()=>{
    split=peer?'off':'on';
    void load();
  });
  divide.title='Split view';
  divide.setAttribute('aria-label',divide.title);
  divide.hidden=true;
  const expand=node('button','term-action term-expand');
  expand.type='button';
  function widen(on:boolean){
    layout.classList.toggle('expanded',on);
    expand.title=on?'Restore layout':'Expand terminal';
    expand.setAttribute('aria-label',expand.title);
    expand.replaceChildren(icon(on?'restore':'expand'));
  }
  expand.onclick=()=>{
    const before=panes.getBoundingClientRect();
    widen(!layout.classList.contains('expanded'));
    if(layout.classList.contains('expanded'))expandFrom(panes,before);
  };
  const empty=node('div','term-empty'),error=node('div','term-error'),historyRoot=node('section','term-history');
  const history=commandHistory(historyRoot);
  const live=button('Agent terminals','terminal',()=>{if(auditing)select(false);});
  const audit=button('Command history','archive',()=>{if(!auditing)select(true);});
  const refresh=button('Refresh','refresh',()=>select(auditing));
  refresh.title='Refresh';
  refresh.setAttribute('aria-label',refresh.title);
  let state:TerminalContext|undefined,visible=false,auditing=false;
  let timer:number|undefined,read:AbortController|undefined,stopChecking:(()=>void)|undefined;
  let selected:AgentTerminal|undefined,pinned:string|undefined,lastReport='',source:TerminalReport['scope']|undefined;
  const brand=document.createElementNS('http://www.w3.org/2000/svg','svg');
  brand.setAttribute('viewBox','0 0 258 104');brand.setAttribute('aria-hidden','true');
  brand.innerHTML='<g fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="54" width="53" height="39" rx="9"/><path d="m19 67 7 6-7 6m13 0h11"/></g>'+
    '<path d="M60 73C117 69 121 35 100 39C81 43 95 81 141 64S163 23 193 31"/><use href="#i-butterfly" x="180" y="0" width="65" height="54" transform="rotate(12 214 27)"/>';
  const guidance=node('p'),title=node('strong');
  const viewHistory=button('View command history','archive',()=>select(true));
  empty.append(brand,title,guidance,viewHistory);
  error.hidden=true;error.setAttribute('role','alert');
  tabs.append(live,audit);bar.append(tabs,divide,refresh);rail.append(scope,entries);
  host.after(empty);panes.append(output);layout.append(rail,panes);
  stage.append(bar,error,layout,historyRoot);page.append(stage);

  function clear(){
    read?.abort();stopChecking?.();clearTimeout(timer);
    history.clear();screen.release();secondary.screen.release();secondary.output.remove();
    selected=peer=undefined;pinned=undefined;source=undefined;lastReport='';divide.hidden=true;
    output.removeAttribute('aria-label');
    widen(false);layout.hidden=true;host.hidden=true;empty.hidden=true;
    head.replaceChildren();foot.replaceChildren();scope.replaceChildren();entries.replaceChildren();
    error.hidden=true;error.textContent='';
  }
  function unavailable(reason:unknown){
    clear();
    error.textContent=reason instanceof Error?reason.message:String(reason);
    error.hidden=false;
  }
  function showEmpty(session:string|null){
    layout.classList.add('blank');layout.hidden=false;host.hidden=true;empty.hidden=false;
    head.replaceChildren(icon('terminal'),node('strong','',state!.worker??'Chat'));
    if(session)head.append(node('code','',session));
    title.textContent=session?'No Agent terminals':'Select a Session';
    guidance.textContent=session?'This Agent has no interactive programs on record. One-shot commands appear in Command history.':
      'Open a conversation from the sidebar to see its Agent terminals.';
    viewHistory.hidden=!session;
    foot.replaceChildren(icon('persona'),'This Session only · Read only');
  }
  function render(report:TerminalReport){
    const {terminals,session}=report;
    divide.hidden=terminals.length<2;
    divide.setAttribute('aria-pressed',String(!!peer));
    if(!selected)return showEmpty(session);
    const owner=node('span','term-kicker');
    owner.append(icon('persona'),state!.worker??'Chat');
    const identity=node('code','',session);
    identity.title=session;
    scope.replaceChildren(owner,node('strong','','Session terminals'),identity);
    const focused=document.activeElement?.closest<HTMLElement>('.term-card')?.dataset.id;
    const list=document.createDocumentFragment();
    for(const t of terminals){
      const card=node('button','term-card');
      card.type='button';card.dataset.id=t.id;card.title=t.id;
      const current=t.id===selected?.id;
      card.classList.toggle('selected',current);
      card.classList.toggle('paired',t.id===peer?.id);
      card.setAttribute('aria-pressed',String(current));
      const label=node('span','term-card-title');
      label.append(node('strong','',t.program),stateBadge(t));
      const id=metadata('terminal',t.pid===null?'PTY':'PID '+t.pid);
      id.append(node('code','',t.id.slice(-9)));
      const time=metadata('timing','');time.append(observationTime(t.observedAt));
      card.append(label,id,metadata('path',t.cwd==='.'?'Project root':t.cwd),time);
      if(t.parentId)card.append(metadata('grid','Linked to '+t.parentId.slice(-9)));
      card.onclick=()=>{pinned=t.id;if(!current)void load();};
      list.append(card);
    }
    entries.replaceChildren(list);
    if(focused)Array.from(entries.querySelectorAll<HTMLButtonElement>('.term-card')).find(el=>el.dataset.id===focused)?.focus({preventScroll:true});
    layout.classList.remove('blank');layout.hidden=false;host.hidden=false;empty.hidden=true;
    primary.render(selected);
    head.append(expand);
    if(peer){
      if(!secondary.output.isConnected)panes.append(secondary.output);
      secondary.render(peer);
    }else secondary.output.remove();
  }

  async function load(){
    // An open history pane should follow the next live program unless the
    // operator explicitly selected a record to inspect.
    const id=pinned??(selected?.state==='running'||selected?.state==='stopping'?selected.id:undefined);
    const {session,worker,connected}=state!;
    if(!session)return showEmpty(null);
    read?.abort();clearTimeout(timer);stopChecking?.();
    const stop=read=new AbortController();
    const target=new URLSearchParams({session});
    if(worker)target.set('worker',worker);
    const path=worker?'/api/missions/':'/api/';
    const query=new URLSearchParams(target);
    if(split!=='off'){
      query.set('split',split);
      if(peer?.source==='runtime'){
        query.set('peer',peer.id);
        query.set('peerAfter',String(secondary.screen.offset()));
      }
    }
    if(id){
      query.set('id',id);
      if(id===selected?.id&&selected.source==='runtime')query.set('after',String(screen.offset()));
    }
    try{
      const reply=await request(path+'agent-terminals?'+query,'GET',undefined,AbortSignal.any([stop.signal,AbortSignal.timeout(8000)]));
      const report:TerminalReport=await reply.json();
      if(stop.signal.aborted)return;
      if(report.session!==session)throw new Error('The selected Session changed.');
      if(source)requireSameScope(report.scope,source);
      source=report.scope;
      const item=report.terminals.find(t=>t.id===report.preview?.id);
      if(item?.id!==selected?.id||item?.source!==selected?.source)screen.release();
      const next=report.terminals.find(t=>t.id===report.companion?.id);
      if(next?.id!==peer?.id||next?.source!==peer?.source)secondary.screen.release();
      selected=item;peer=next;
      const key=JSON.stringify([item?.id,peer?.id,report.terminals]);
      if(key!==lastReport){
        render(report);
        await Promise.all([report.preview&&screen.display(report.preview,stop.signal),
          report.companion&&secondary.screen.display(report.companion,stop.signal)]);
        if(stop.signal.aborted)return;
        lastReport=key;
      }
      if(connected){
        const active=report.terminals.some(t=>t.state==='running'||t.state==='stopping');
        timer=window.setTimeout(()=>void load(),active?350:state!.ready?2500:600);
      }else stopChecking=watchScope(path+'command-receipts?'+target+'&check=1',report.scope,unavailable);
    }catch(cause){if(!stop.signal.aborted)unavailable(cause);}
  }
  function select(past:boolean){
    clear();auditing=past;
    live.setAttribute('aria-pressed',String(!past));audit.setAttribute('aria-pressed',String(past));
    historyRoot.hidden=!past;
    if(!visible)return;
    if(past)void history.show(state!.session,state!.worker);
    else {
      layout.classList.remove('blank');layout.hidden=false;
      entries.append(loadingPreview('Reading Session terminals…'));
      void load();
    }
  }
  function update(next:TerminalContext|undefined){
    const prior=state;state=next;
    if(!next||page.hidden||document.hidden){
      if(visible)clear();
      visible=false;return;
    }
    const switched=prior?.worker!==next.worker||prior?.session!==next.session;
    if(switched)split='auto';
    if(!visible||switched||prior?.connected!==next.connected){
      visible=true;
      select(auditing);
    }else if(next.ready!==prior?.ready){
      if(!auditing)void load();
      else if(next.ready)void history.show(next.session,next.worker);
    }
  }
  document.addEventListener('visibilitychange',()=>update(state));
  window.addEventListener('pagehide',()=>{visible=false;clear();});
  window.addEventListener('pageshow',()=>update(state));
  return {update,select};
}
