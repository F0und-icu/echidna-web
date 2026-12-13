import {at,icon,node} from '../dom.js';

type Destination={key:string;label:string;group:string;symbol:string;control:HTMLElement};

// Reuse the sidebar's current destinations and their normal navigation handlers.
function destinations() {
  const rows:Destination[]=[];
  for(const control of document.querySelectorAll<HTMLElement>('.workspace-nav > [data-view]')) {
    rows.push({key:control.dataset.view!,label:control.title,group:'Workspace',
      symbol:control.querySelector('use')!.getAttribute('href')!.slice(3),control});
  }
  for(const control of document.querySelectorAll<HTMLButtonElement>('#recent-sessions .recent-session')) {
    rows.push({key:'chat '+control.dataset.id,label:at('.recent-name',control).textContent!,
      group:control.dataset.background?'Chat · '+at('small',control).textContent:'Chat',symbol:'chat',control});
  }
  for(const control of document.querySelectorAll<HTMLButtonElement>('#mission-sessions .mission-tree-item')) {
    rows.push({key:'mission '+control.dataset.worker+' '+control.dataset.session,label:at('strong',control).textContent!,
      group:at('small',control).textContent!,symbol:'phases',control});
  }
  return rows;
}

export function setupQuickSwitch() {
  const trigger=at<HTMLButtonElement>('#quick-open'),dialog=at<HTMLDialogElement>('#quick-switch');
  const input=at<HTMLInputElement>('input',dialog),list=at('#quick-results'),empty=at('.quick-empty',dialog);
  at('kbd',trigger).textContent=/Mac|iPhone|iPad/.test(navigator.platform)?'⌘ K':'Ctrl K';
  let matches:Destination[]=[],selected=-1;

  function select(index:number) {
    list.children[selected]?.setAttribute('aria-selected','false');
    selected=index;
    if(index<0){input.removeAttribute('aria-activedescendant');return;}
    const option=list.children[index];
    option.setAttribute('aria-selected','true');
    input.setAttribute('aria-activedescendant',option.id);
    option.scrollIntoView({block:'nearest'});
  }
  function render() {
    const words=input.value.trim().toLocaleLowerCase().split(/\s+/);
    matches=destinations().filter(row=>{
      const text=[row.label,row.group,row.key].join(' ').toLocaleLowerCase();
      return words.every(word=>text.includes(word));
    });
    const fragment=document.createDocumentFragment();
    for(const [index,row] of matches.entries()) {
      const option=node('div','quick-option');
      option.id='quick-result-'+index;
      option.setAttribute('role','option');
      option.setAttribute('aria-disabled',String(row.control.matches(':disabled')));
      option.append(icon(row.symbol),node('span','',row.label),node('small','',row.group),icon('return'));
      option.onclick=()=>open(index);
      fragment.append(option);
    }
    list.replaceChildren(fragment);
    empty.hidden=matches.length>0;
    select(matches.length?0:-1);
  }
  function open(index:number) {
    // A Session can disappear or become busy while the dialog is open.
    const target=destinations().find(row=>row.key===matches[index].key)?.control;
    if(!target||target.matches(':disabled')){render();return;}
    dialog.close();
    target.click();
    return target.dataset.view;
  }
  function show() {
    input.value='';
    dialog.showModal();
    render();
  }
  trigger.onclick=show;
  trigger.hidden=false;
  at('button',dialog).onclick=()=>dialog.close();
  input.oninput=render;
  input.onkeydown=event=>{
    if(event.isComposing||event.keyCode===229||!matches.length)return;
    if(event.key==='Enter'){
      const view=open(selected);
      if(view==='conversation')at('#message-text').focus({preventScroll:true});
      if(view==='requests')at('#requests-content .request-controls input').focus({preventScroll:true});
    }
    else if(event.key==='ArrowDown'||event.key==='ArrowUp'){
      select((selected+(event.key==='ArrowDown'?1:-1)+matches.length)%matches.length);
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
