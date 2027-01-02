import {at,icon,node} from '../dom.js';

type Destination={key:string;label:string;group:string;symbol:string;control:HTMLElement;scope:'page'|'chat'|'mission'};
type Result={key:string;text:string;option:HTMLElement;control:HTMLElement};

// Reuse the sidebar's current destinations and their normal navigation handlers.
function destinations(scope:string) {
  const rows:Destination[]=[];
  const map=scope==='mission';
  for(const control of document.querySelectorAll<HTMLElement>(map?'#mission-navigation a':'.workspace-nav > [data-view]')) {
    rows.push({key:control.dataset.missionView??control.dataset.view!,label:control.title,group:map?'Command map':'Workspace',scope:map?'mission':'page',
      symbol:control.querySelector('use')!.getAttribute('href')!.slice(3),control});
  }
  for(const control of document.querySelectorAll<HTMLButtonElement>('#recent-sessions .recent-session')) {
    rows.push({key:'chat '+control.dataset.id,scope:'chat',label:at('.recent-name',control).textContent!,
      group:control.dataset.background?'Chat · '+at('small',control).textContent:'Chat',symbol:'chat',control});
  }
  for(const control of document.querySelectorAll<HTMLButtonElement>('#mission-sessions .mission-tree-item')) {
    rows.push({key:'mission '+control.dataset.worker+' '+control.dataset.session,scope:'mission',label:at('strong',control).textContent!,
      group:at('small',control).textContent!,symbol:'phases',control});
  }
  return scope==='all'?rows:rows.filter(row=>row.scope===scope);
}

export function setupQuickSwitch() {
  const trigger=at<HTMLButtonElement>('#quick-open'),dialog=at<HTMLDialogElement>('#quick-switch');
  const input=at<HTMLInputElement>('input',dialog),list=at('#quick-results'),empty=at('.quick-empty',dialog);
  at('kbd',trigger).textContent=/Mac|iPhone|iPad/.test(navigator.platform)?'⌘ K':'Ctrl K';
  const scopes=dialog.querySelectorAll<HTMLButtonElement>('[data-scope]');
  let scope='all',entries:Result[]=[],matches:Result[]=[],selected:Result|undefined;
  // Reset an actually scrolled list without forcing layout on every keystroke.
  let scrolled=false;
  list.onscroll=()=>{scrolled=list.scrollTop>0;};

  function filter(value:string) {
    scope=value;
    for(const button of scopes)button.setAttribute('aria-pressed',String(button.dataset.scope===scope));
    entries=destinations(scope).map((row,index)=>{
      const option=node('div','quick-option');
      option.id='quick-result-'+index;
      option.setAttribute('role','option');
      option.title=row.control.title;
      option.dataset.scope=row.scope;
      option.append(icon(row.symbol),node('span','',row.label),node('small','',row.group),icon('return'));
      option.onclick=()=>open(row.key);
      return {key:row.key,text:[row.label,row.group,row.key].join(' ').toLocaleLowerCase(),option,control:row.control};
    });
    list.replaceChildren(...entries.map(entry=>entry.option));
    render();
  }
  for(const button of scopes)button.onclick=()=>{
    filter(button.dataset.scope!);
    input.focus({preventScroll:true});
  };

  function select(next:Result|undefined) {
    if(next===selected)return;
    selected?.option.setAttribute('aria-selected','false');
    selected=next;
    if(!selected){input.removeAttribute('aria-activedescendant');return;}
    selected.option.setAttribute('aria-selected','true');
    input.setAttribute('aria-activedescendant',selected.option.id);
  }
  function render() {
    if(scrolled)list.scrollTop=0;
    const words=input.value.trim().toLocaleLowerCase().split(/\s+/);
    matches=entries.filter(({text,option,control})=>{
      const hidden=!words.every(word=>text.includes(word));
      if(option.hidden!==hidden)option.hidden=hidden;
      if(hidden)return false;
      const disabled=String(control.matches(':disabled'));
      if(option.ariaDisabled!==disabled)option.ariaDisabled=disabled;
      return true;
    });
    const noMatches=matches.length===0;
    if(list.hidden!==noMatches){
      list.hidden=noMatches;
      empty.hidden=!noMatches;
    }
    select(matches[0]);
  }
  function open(key:string) {
    // A Session can disappear or become busy while the dialog is open.
    const target=destinations(scope).find(row=>row.key===key)?.control;
    if(!target||target.matches(':disabled')){filter(scope);return;}
    dialog.close();
    target.click();
    return target.dataset.view;
  }
  function show() {
    input.value='';
    dialog.showModal();
    filter('all');
  }
  trigger.onclick=show;
  trigger.hidden=false;
  at('button',dialog).onclick=()=>dialog.close();
  input.oninput=render;
  input.onkeydown=event=>{
    if(event.isComposing||event.keyCode===229||!selected)return;
    if(event.key==='Enter'){
      const view=open(selected.key);
      if(view==='conversation')at('#message-text').focus({preventScroll:true});
      if(view==='requests')at('#requests-content .request-controls input').focus({preventScroll:true});
    }
    else if(event.key==='ArrowDown'||event.key==='ArrowUp'){
      const index=matches.indexOf(selected)+(event.key==='ArrowDown'?1:-1);
      const next=matches[(index+matches.length)%matches.length];
      select(next);
      next.option.scrollIntoView({block:'nearest'});
    }else return;
    event.preventDefault();
  };
  document.addEventListener('keydown',event=>{
    if(event.isComposing||event.keyCode===229||event.defaultPrevented||!(event.metaKey||event.ctrlKey)||event.altKey||event.shiftKey||event.key.toLowerCase()!=='k')return;
    if(!dialog.open&&document.querySelector('dialog:modal,:popover-open'))return;
    event.preventDefault();
    if(!event.repeat){if(dialog.open)dialog.close();else show();}
  });
}
