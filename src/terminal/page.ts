import {icon,node,loadingPreview} from '../dom.js';
import {observationTime} from '../conversation/receipt.js';
import type {WorkspaceState} from '../../shared/workbench.js';
import type {OperatorTerminal,TerminalConnection,TerminalInventory,TerminalScreen} from '../../shared/terminal.js';
import {terminalRequest,terminalScreen} from './screen.js';
import {commandHistory} from './history.js';

function button(name:string,symbol:string,run:()=>void,kind=''){
  const button=node('button','term-action '+kind);
  button.type='button';
  button.append(icon(symbol),node('span','',name));
  button.onclick=run;
  return button;
}
function size(bytes:number){
  if(bytes<1024)return bytes+' B';
  return bytes<1024**2?Math.ceil(bytes/1024)+' KiB':(bytes/1024**2).toFixed(1)+' MiB';
}
function stateLabel(t:OperatorTerminal) {
  switch(t.state){
    case 'live':return 'Shell live';
    case 'opening':return 'Starting';
    case 'closing':return 'Closing';
    case 'exited':return t.signal?'Terminated · '+t.signal:'Exited · '+t.exitCode;
    case 'unconfirmed':return 'Unconfirmed';
  }
}

export function setupTerminalPage(page:HTMLElement){
  const stage=node('div','term-stage'),bar=node('div','term-bar'),tabs=node('div','term-tabs');
  const layout=node('section','term-layout'),rail=node('aside','term-rail'),entries=node('div','term-entries');
  const scope=node('div','term-scope'),usage=node('div','term-usage'),output=node('section','term-console');
  const host=node('div','term-canvas'),head=node('header','term-head'),foot=node('footer','term-foot');
  const empty=node('div','term-empty'),error=node('div','term-error'),historyRoot=node('section','term-history');
  const history=commandHistory(historyRoot),screen=terminalScreen(host,observe,unavailable);
  const live=button('User terminals','terminal',()=>select(false)),audit=button('Command history','archive',()=>select(true));
  const refresh=button('Refresh','refresh',()=>reload()),create=button('New terminal','plus',()=>openDialog(),'primary');
  const dialog=node('dialog','term-dialog'),form=node('form'),prompt=node('h2'),warning=node('p','term-note');
  const name=node('input'),cancel=button('Cancel','close',()=>dialog.close()),accept=node('button','term-action primary');
  let state:WorkspaceState|undefined,visible=false,auditing=false;
  let revision=0,timer:number|undefined,busy=false,selected:OperatorTerminal|undefined;
  let closing:OperatorTerminal|undefined;
  name.type='text';name.maxLength=64;name.required=true;name.setAttribute('aria-label','Terminal name');name.autocomplete='off';
  accept.type='submit';prompt.id='terminal-dialog-title';dialog.setAttribute('aria-labelledby',prompt.id);
  const actions=node('footer');actions.append(cancel,accept);form.append(prompt,warning,name,actions);dialog.append(form);
  const brand=document.createElementNS('http://www.w3.org/2000/svg','svg');
  brand.setAttribute('viewBox','0 0 258 104');brand.setAttribute('aria-hidden','true');
  brand.innerHTML='<path d="M1 84C66 97 130 72 110 48C91 25 72 82 134 68S168 21 193 31"/><use href="#i-butterfly" x="180" y="0" width="65" height="54" transform="rotate(12 214 27)"/>';
  empty.append(brand,node('strong','','No terminal selected'),node('p','','Choose a live shell to return to its current state, or start an independent one.'));
  head.append(icon('terminal'),node('strong','','Local workspace'));
  foot.append(node('span','','Only a focused terminal receives input.'));
  error.hidden=true;error.setAttribute('role','alert');
  tabs.append(live,audit);bar.append(tabs,refresh,create);rail.append(scope,entries,usage);
  output.append(head,host,empty,foot);layout.append(rail,output);host.hidden=true;
  stage.append(bar,error,layout,historyRoot,dialog);page.append(stage);

  function openDialog(target?:OperatorTerminal,restart?:string){
    closing=target;
    prompt.textContent=target?'Close '+target.name+'?':restart?'Start a new shell?':'New independent terminal';
    name.hidden=!!target;name.disabled=!!target;name.value=restart||'Shell';
    warning.textContent=target?('Terminal '+target.id.slice(0,8)+' · '+target.owner+
      '. Unsaved work, drafts and process memory in this shell may be lost. File changes remain.'):
      'Opens a separate shell in this project. It will not carry over old process memory, drafts or environment changes.';
    accept.textContent=target?'Close terminal':'Create terminal';
    accept.classList.toggle('danger',!!target);
    dialog.showModal();
    if(target)cancel.focus();else name.select();
  }
  form.onsubmit=event=>{
    event.preventDefault();
    const target=closing;
    dialog.close();
    if(target)void perform(async()=>{
      if(target.id===screen.selected())disconnect();
      const closed=await terminalRequest<OperatorTerminal>({action:'close',id:target.id,confirm:target.id});
      if(closed.state==='unconfirmed')throw new Error(closed.error||'Shell exit unconfirmed.');
    });
    else void connect({action:'create',name:name.value.trim()});
  };

  function disconnect(){
    screen.release();selected=undefined;
    host.hidden=true;empty.hidden=false;
    head.replaceChildren(icon('terminal'),node('strong','','Local workspace'));
    foot.replaceChildren(node('span','','Only a focused terminal receives input.'));
  }
  function clear(){
    revision++;
    clearTimeout(timer);history.clear();
    if(dialog.open)dialog.close();
    closing=undefined;warning.textContent='';prompt.textContent='';name.value='';
    disconnect();entries.replaceChildren();scope.replaceChildren();scope.removeAttribute('title');usage.replaceChildren();
    error.hidden=true;error.textContent='';
  }
  function unavailable(reason:unknown){
    clear();
    create.disabled=true;
    error.textContent=reason instanceof Error?reason.message:String(reason);
    error.hidden=false;
  }
  function observe(t:OperatorTerminal) {
    if(screen.selected()!==t.id)return;
    const fresh=!selected||selected.id!==t.id||selected.state!==t.state;
    selected=t;
    if(fresh){
      const title=node('strong','',t.name),identity=node('code','',t.id.slice(0,8));
      const status=node('span','term-status',stateLabel(t));status.dataset.state=t.state;
      head.replaceChildren(icon('terminal'),title,identity,status);
      const hint=node('span','',t.state==='live'?'Ctrl+C interrupts the foreground here. Chat is unaffected.':'Read only · No input rights');
      foot.replaceChildren(hint,node('small','term-stream'));
      if(t.state==='live')foot.append(button('Interrupt','return',()=>screen.interrupt()));
      else if(!t.reserved){
        const restart=button('Start fresh','plus',()=>openDialog(undefined,t.name));
        restart.disabled=true;
        foot.append(restart);
        if(!busy)void refreshInventory();
      }
    }
    const detail=foot.querySelector<HTMLElement>('.term-stream')!;
    detail.textContent=(t.trimmed?'Preview truncated · ':'')+size(t.cachedBytes)+' cached';
    if(t.outputAt){detail.append(' · Last output ',observationTime(t.outputAt));}
  }

  function render(data:TerminalInventory){
    const available=Math.min(data.globalFree,data.projectFree);
    create.disabled=busy||!available;
    const start=foot.querySelector('button');
    if(start&&selected&&!selected.reserved)start.disabled=create.disabled;
    scope.replaceChildren(node('span','term-kicker','Local project'),node('strong','',data.project));
    scope.title=data.scope_ref;
    const quota=node('p','term-quota',data.projectFree+' of 2 free here · '+data.globalFree+' of 4 globally');
    scope.append(quota);
    if(!available)scope.append(node('p','term-limit','At capacity. Close a shell to free a slot. Idle shells stay open.'));
    const active=data.terminals.filter(t=>t.reserved);
    const past=data.terminals.filter(t=>!t.reserved).reverse();
    const list=document.createDocumentFragment();
    if(!active.length)list.append(node('div','term-none','No open terminals'));
    for(const t of [...active,...past]){
      if(t===past[0])list.append(node('span','term-kicker','Recent records'));
      const card=node('article','term-card');
      card.dataset.id=t.id;card.classList.toggle('selected',screen.selected()===t.id);
      const title=node('header'),status=node('span','term-status',stateLabel(t));
      status.dataset.state=t.state;title.append(node('strong','',t.name),status);
      const owner=node('p','term-meta',t.owner+' · '+t.id.slice(0,8)+' · '+t.shell);
      const stamp=node('p','term-meta','Native PTY');
      if(t.observedAt)stamp.append(' · ',observationTime(t.observedAt));
      const controls=node('footer');
      if(t.reserved){
        const attach=button(screen.selected()===t.id?'In view':'Return','return',()=>void connect({action:'attach',id:t.id}));
        attach.disabled=t.state!=='live'||screen.selected()===t.id||busy;
        const close=button('Close','close',()=>openDialog(t),'quiet');
        close.disabled=busy||t.state==='closing';
        controls.append(attach,close);
      }else controls.append(button('View record','archive',()=>void connect({action:'history',id:t.id})));
      card.append(title,owner,stamp);
      const rss=data.shells[t.id];
      card.append(node('p','term-meta',(rss?'Shell '+size(rss)+' · ':'')+'Cache '+size(t.cachedBytes)));
      if(t.error)card.append(node('p','term-limit',t.error));
      card.append(controls);list.append(card);
    }
    // A periodic liveness observation must not steal keyboard focus.
    const focused=document.activeElement;
    const item=focused?.closest<HTMLElement>('.term-card')?.dataset.id;
    const action=focused?.textContent;
    entries.replaceChildren(list);
    if(item)Array.from(entries.querySelectorAll<HTMLButtonElement>('.term-card button'))
      .find(b=>b.closest<HTMLElement>('.term-card')!.dataset.id===item&&b.textContent===action)?.focus({preventScroll:true});
    usage.replaceChildren(node('span','','Workbench RSS · '+size(data.workbenchBytes)),
      node('span','','Output cache · '+size(data.terminals.reduce((n,t)=>n+t.cachedBytes,0))));
  }
  async function refreshInventory(){
    if(!visible||auditing)return;
    const ticket=++revision;clearTimeout(timer);
    try {
      const data=await terminalRequest<TerminalInventory>(undefined,AbortSignal.timeout(6000));
      if(ticket!==revision)return;
      if(selected?.reserved&&(selected.state==='unconfirmed'||
        data.terminals.find(t=>t.id===selected!.id)?.state==='unconfirmed'))disconnect();
      render(data);
      timer=window.setTimeout(refreshInventory,3000);
    }catch(cause){if(ticket===revision)unavailable(cause);}
  }
  async function perform(operation:()=>Promise<void>){
    if(busy)return;
    busy=true;create.disabled=true;refresh.disabled=true;error.hidden=true;
    clearTimeout(timer);const ticket=++revision;
    try{await operation();}
    catch(cause){
      if(ticket!==revision)return;
      if(cause instanceof Error&&'status' in cause&&cause.status===403){unavailable(cause);return;}
      error.hidden=false;error.textContent=cause instanceof Error?cause.message:String(cause);
    }finally{
      busy=false;refresh.disabled=false;
      if(ticket===revision)void refreshInventory();
    }
  }
  function connect(body:object){
    return perform(async()=>{
      const ticket=revision;
      const source=await terminalRequest<TerminalConnection|TerminalScreen>(body);
      if(ticket!==revision)return;
      disconnect();host.hidden=false;empty.hidden=true;
      head.replaceChildren(loadingPreview('Connecting to local PTY…'));
      screen.display(source);
    });
  }
  function reload(){
    if(auditing)void history.show(state?.session??null);
    else void refreshInventory();
  }
  function select(past:boolean){
    clear();auditing=past;
    live.setAttribute('aria-pressed',String(!past));audit.setAttribute('aria-pressed',String(past));
    layout.hidden=past;historyRoot.hidden=!past;create.hidden=past;create.disabled=true;
    if(!past)entries.append(loadingPreview('Checking local terminals…'));
    reload();
  }
  function update(next:WorkspaceState|undefined){
    const prior=state;state=next;
    const show=!page.hidden&&!document.hidden&&!!state;
    if(show!==visible){
      visible=show;
      if(!show)clear();
      else select(auditing||!!state?.demo);
    }else if(show&&auditing&&prior?.session!==next?.session)reload();
  }
  document.addEventListener('visibilitychange',()=>update(state));
  window.addEventListener('pagehide',()=>{visible=false;clear();});
  window.addEventListener('pageshow',()=>update(state));
  return {update,history:()=>select(true)};
}
