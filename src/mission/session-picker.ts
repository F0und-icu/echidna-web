import type {SidebarWorker,WorkerView} from '../../shared/mission.js';
import {icon, node,readable} from '../dom.js';

export function workerStatus(worker:SidebarWorker){
  return !worker.connected?'disconnected':!worker.ready?'working':worker.recovery?'recovery':'ready';
}

export function setupMissionSessionPicker(root:HTMLElement,onSelect:(workerId:string,session:string|null)=>void,onManage?:()=>void) {
  const button=node('button','mission-session-trigger'),panel=node('div','mission-session-picker');
  const title=node('h3','','Session history'),tree=node('ul','mission-session-tree');
  button.type='button';button.setAttribute('aria-label','Session history');button.setAttribute('aria-haspopup','dialog');
  button.setAttribute('aria-expanded','false');button.setAttribute('aria-controls','mission-session-picker');
  panel.id='mission-session-picker';panel.popover='auto';panel.tabIndex=-1;
  title.id=panel.id+'-title';panel.setAttribute('role','dialog');panel.setAttribute('aria-labelledby',title.id);
  panel.append(title,tree);root.append(panel);
  if(onManage) {
    const manage=node('button','session-manager-action','Manage Sessions');manage.type='button';manage.prepend(icon('archive'));
    manage.onclick=()=>{close();onManage();};panel.append(manage);
  }
  let revision='',selection='';

  function position() {
    if(!panel.matches(':popover-open'))return;
    const rect=button.getBoundingClientRect(),below=rect.bottom+8,above=rect.top-panel.offsetHeight-8;
    panel.style.left=Math.max(8,Math.min(rect.left,innerWidth-panel.offsetWidth-8))+'px';
    panel.style.top=(below+panel.offsetHeight<=innerHeight-8?below:above>=8?above:
      Math.max(8,innerHeight-panel.offsetHeight-8))+'px';
  }
  function close(){panel.hidePopover();}
  function controls(){return [...tree.querySelectorAll<HTMLElement>('button,summary')].filter(item=>item.checkVisibility());}
  function open(){
    panel.showPopover();button.setAttribute('aria-expanded','true');position();
    const selected=tree.querySelector<HTMLElement>('[aria-current=true]');
    (selected?.checkVisibility()?selected:controls()[0]??panel).focus();
  }
  button.onclick=()=>panel.matches(':popover-open')?close():open();
  button.onkeydown=event=>{
    if(event.key==='ArrowDown'||event.key==='ArrowUp'){event.preventDefault();open();}
  };
  panel.addEventListener('beforetoggle',event=>{
    if((event as ToggleEvent).newState==='closed')button.setAttribute('aria-expanded','false');
  });
  panel.onkeydown=event=>{
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close();button.focus({preventScroll:true});return;}
    const items=controls(),index=items.indexOf(event.target as HTMLElement);
    const keys:Record<string,number>={ArrowDown:(index+1)%items.length,ArrowUp:(index+items.length-1)%items.length,Home:0,End:items.length-1};
    if(items.length&&Object.hasOwn(keys,event.key)){event.preventDefault();items[keys[event.key]].focus();}
  };
  new ResizeObserver(position).observe(panel);
  window.addEventListener('resize',position);
  document.addEventListener('scroll',event=>{if(!(event.target instanceof Node&&panel.contains(event.target)))position();},true);

  function update(workers:WorkerView[],workerId:string,session:string|null) {
    const next=JSON.stringify([workers.map(worker=>[worker.id,worker.name,worker.commander,worker.session,worker.sessions,worker.sessionStates,workerStatus(worker)]),workerId,session]);
    if(next===revision)return;
    revision=next;
    const nextSelection=JSON.stringify([workerId,session]),changed=selection!==nextSelection;selection=nextSelection;
    const expanded=new Set([...tree.querySelectorAll<HTMLDetailsElement>('details[open]')].map(detail=>detail.dataset.workerHistory));
    const focused=panel.contains(document.activeElement)?(document.activeElement as HTMLElement).dataset.pickerKey:undefined;
    const scroll=panel.scrollTop;
    button.disabled=workers.length===0;
    button.dataset.worker=workerId;button.dataset.session=session??'';
    if(!workers.length){button.replaceChildren(icon('requests'),node('span','','No Sessions'));tree.replaceChildren();close();return;}
    const selected=workers.find(worker=>worker.id===workerId)!;
    const number=(worker:WorkerView,value:string|null)=>value?'Session '+(worker.sessions.indexOf(value)+1):'Not started';
    button.replaceChildren(icon(selected.commander?'home':'persona'),node('span','',selected.name),
      node('span','mission-session-trigger-caption',number(selected,session)+' · '+(session===selected.session?'Current':'History')),icon('chevron'));
    button.title=selected.name+' · '+number(selected,session);
    if(changed&&session!==selected.session)expanded.add(selected.id);

    function entry(worker:WorkerView,value:string|null,current:boolean) {
      const item=node('button','mission-session-entry');item.type='button';
      item.dataset.worker=worker.id;item.dataset.session=value??'';item.dataset.current=String(current);
      item.dataset.pickerKey=JSON.stringify([worker.id,value]);
      if(worker.id===workerId&&value===session)item.setAttribute('aria-current','true');
      const status=workerStatus(worker);
      const state=!current?'History':!value?'Not started':status==='working'?'Running':readable(status);
      item.dataset.state=state.toLowerCase().replaceAll(' ','-');
      const words=node('span','mission-session-words'),badge=node('span','mission-session-state',state);
      words.append(node('strong','',current?worker.name:number(worker,value)),
        node('small','',current?(worker.commander?'Main Session':'Sub Session')+' · '+number(worker,value):'Saved conversation'));
      item.append(icon(current?(worker.commander?'home':'persona'):'requests'),words,badge);
      if(value)item.title=value;
      item.onclick=()=>{close();button.focus({preventScroll:true});onSelect(worker.id,value);};
      return item;
    }
    function workerItem(worker:WorkerView) {
      const item=node('li','mission-session-worker');item.dataset.worker=worker.id;
      // Archiving the current child clears its Session pointer but keeps the worker identity.
      const showCurrent=worker.commander||!worker.sessions.length||worker.session!==null&&worker.sessionStates[worker.session]==='active';
      if(showCurrent)item.append(entry(worker,worker.session,true));
      const previous=worker.sessions.filter(value=>value!==worker.session&&worker.sessionStates[value]==='active').toReversed();
      if(previous.length){
        const details=node('details','mission-session-history'),summary=node('summary'),list=node('ul');
        details.dataset.workerHistory=worker.id;details.open=expanded.has(worker.id);
        summary.dataset.pickerKey='history:'+worker.id;
        summary.setAttribute('aria-label','Saved Sessions for '+worker.name);
        summary.append(icon('requests'),node('span','',showCurrent?'Saved Sessions':worker.name),node('small','',String(previous.length)));
        for(const value of previous){const row=node('li');row.append(entry(worker,value,false));list.append(row);}
        details.append(summary,list);item.append(details);
      }
      return item;
    }
    tree.replaceChildren();
    const main=workers.find(worker=>worker.commander);
    const children=node('ul','mission-session-children');
    for(const worker of workers.filter(worker=>!worker.commander)){
      const item=workerItem(worker);
      if(item.childElementCount)children.append(item);
    }
    if(main){const item=workerItem(main);if(children.childElementCount)item.append(children);tree.append(item);}
    else tree.append(...children.children);
    if(focused){
      const items=controls();
      (items.find(item=>item.dataset.pickerKey===focused)??items[0]??panel).focus({preventScroll:true});
    }
    panel.scrollTop=scroll;position();
  }
  return {button,update,close};
}
