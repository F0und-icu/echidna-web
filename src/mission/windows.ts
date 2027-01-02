import {expandFrom,fadeInPanels,icon,node} from '../dom.js';
import {PanelCanvas} from '../layout/canvas.js';
import {defaultLayout, loadLayout, storeLayout, type Layout} from '../layout/preferences.js';
import {installResizeHandles} from '../layout/resize.js';

export interface MissionWindow {
  id:string;
  title:string;
  icon:string;
  element:HTMLElement;
  initiallyVisible?:boolean;
}

export function setupMissionWindows(host:HTMLElement, windows:MissionWindow[], options:{
  onError:(error:unknown)=>void;
  onChange?:()=>void;
  storageKey?:string;
}) {
  const mobile=matchMedia('(max-width: 760px)'),names=windows.map(window=>window.id);
  const shouldStack=(width:number)=>mobile.matches||width<680;
  let compact=mobile.matches;
  const prefix=options.storageKey??'echidna.mission.windows.v1';
  const storageKey=()=>prefix+(mobile.matches?'.mobile':'.desktop');
  const defaults=()=>({...defaultLayout(names),visible:windows.filter(window=>window.initiallyVisible!==false).map(window=>window.id)});
  function readLayout():Layout {
    try {return localStorage.getItem(storageKey())===null?defaults():loadLayout(names,storageKey());}
    catch(error){options.onError(new Error('Could not load the saved Command Map layout.',{cause:error}));return defaults();}
  }
  let layout=readLayout(),maximized:string|null=null,applied=false;
  let restoreScroll={left:0,top:0};
  const panels=new Map<string,HTMLElement>(),headers=new Map<string,HTMLElement>(),expanders=new Map<string,HTMLButtonElement>();
  const stage=node('div','mission-window-stage'),grid=node('div','mission-window-grid'),status=node('p','sr-only');
  const moveHelp=node('p','sr-only','Drag the title bar to move this panel, or focus its Move button and use the arrow keys. Escape cancels a drag.');
  const resizeHelp=node('p','sr-only','Drag an edge or corner to resize this panel. On the lower-right handle, arrow keys adjust its width and height.');
  moveHelp.id='mission-window-move-help';resizeHelp.id='mission-window-resize-help';
  status.setAttribute('role','status');status.setAttribute('aria-live','polite');
  const empty=node('p','mission-windows-empty','Choose a panel in the Command Map toolbar.');
  host.classList.add('mission-windows');stage.append(grid);host.append(moveHelp,resizeHelp,status,empty,stage);
  const save=()=>{try{storeLayout(layout,storageKey());}catch(error){options.onError(new Error('Could not save the Command Map layout locally.',{cause:error}));}};
  const canvas=new PanelCanvas(grid,panels,boxes=>{layout.canvas=boxes;save();},message=>{status.textContent=message;});

  function control(className:string,symbol:string,label:string,run:()=>void) {
    const button=node('button',className);button.type='button';button.title=label;button.setAttribute('aria-label',label);
    button.append(icon(symbol));button.onclick=run;return button;
  }
  for(const window of windows){
    const panel=node('section','mission-window'),head=node('header','mission-window-head'),heading=node('h2');
    panel.dataset.missionWindow=window.id;heading.id='mission-window-'+window.id+'-title';heading.textContent=window.title;
    panel.setAttribute('aria-labelledby',heading.id);panel.setAttribute('role','region');
    const move=control('move-panel mission-window-move','menu','Move '+window.title,()=>{});
    move.replaceChildren();move.setAttribute('aria-describedby',moveHelp.id);move.setAttribute('aria-keyshortcuts','ArrowUp ArrowDown ArrowLeft ArrowRight');
    move.onkeydown=event=>{if(!compact&&!maximized)canvas.keyboard(event,window.id,'move');};
    const expand=control('mission-window-control','expand','Maximize '+window.title,()=>maximized===window.id?restore():maximize(window.id));
    if(window.id==='map'){
      expand.setAttribute('aria-keyshortcuts','M');
      panel.addEventListener('keydown',event=>{
        if(event.key.toLowerCase()!=='m'||event.repeat||event.ctrlKey||event.altKey||event.metaKey||event.isComposing)return;
        if(event.target!==expand&&!(event.target as Element).closest('.mission-canvas'))return;
        event.preventDefault();expand.click();
      });
    }
    const close=control('mission-window-control','close','Hide '+window.title,()=>setVisible(window.id,false));
    const body=node('div','mission-window-body');body.append(window.element);
    head.append(move,icon(window.icon),heading,expand,close);panel.append(head,body);grid.append(panel);
    panels.set(window.id,panel);headers.set(window.id,heading);expanders.set(window.id,expand);
    panel.addEventListener('pointerdown',()=>{if(!compact&&!maximized)canvas.raise(window.id);});
    head.addEventListener('pointerdown',event=>{
      const target=event.target as Element;
      if(compact||maximized||(target.closest('button')&&target.closest('button')!==move))return;
      canvas.pointer(event,window.id,'move');
    });
    head.addEventListener('dblclick',event=>{if(!(event.target as Element).closest('button'))maximized===window.id?restore():maximize(window.id);});
    installResizeHandles(panel,window.title,(event,edge)=>{if(!compact&&!maximized)canvas.pointer(event,window.id,edge);},
      event=>{if(!compact&&!maximized)canvas.keyboard(event,window.id,'se');});
    panel.querySelector('[data-edge=se]')!.setAttribute('aria-describedby',resizeHelp.id);
  }

  function render(notify=true){
    stage.classList.toggle('is-maximized',maximized!==null);
    for(const [id,panel] of panels){
      panel.hidden=maximized?id!==maximized:!layout.visible.includes(id);
      const expand=expanders.get(id)!,title=headers.get(id)!.textContent!;
      expand.title=(maximized===id?'Restore ':'Maximize ')+title;expand.setAttribute('aria-label',expand.title);
      expand.setAttribute('aria-pressed',String(maximized===id));expand.replaceChildren(icon(maximized===id?'restore':'expand'));
      if(id==='map')expand.append(maximized===id?'Restore':'Maximize');
    }
    grid.dataset.visible=String([...panels.values()].filter(panel=>!panel.hidden).length);
    empty.hidden=maximized!==null||layout.visible.length>0;stage.hidden=!empty.hidden;
    applied=false;
    refresh();
    if(notify)options.onChange?.();
  }
  function refresh(){
    if(applied||!stage.getClientRects().length)return;
    // The sidebar can leave less than two readable columns on a tablet.
    // Stack them temporarily without switching or rewriting layout profiles.
    compact=shouldStack(host.clientWidth);
    host.classList.toggle('is-compact',compact);
    canvas.show(compact||maximized?null:layout.canvas);applied=true;
  }
  function setVisible(id:string,visible:boolean){
    if(layout.visible.includes(id)===visible)return;
    layout.visible=visible?[...layout.visible,id]:layout.visible.filter(name=>name!==id);
    const closedMaximum=maximized===id&&!visible;
    if(closedMaximum)maximized=null;
    render();if(closedMaximum)stage.scrollTo(restoreScroll.left,restoreScroll.top);save();
    if(visible)fadeInPanels(panels.get(id)!);
  }
  function maximize(id:string){
    if(maximized===id)return;
    if(!maximized)restoreScroll={left:stage.scrollLeft,top:stage.scrollTop};
    if(!layout.visible.includes(id)){layout.visible.push(id);save();}
    const panel=panels.get(id)!,before=panel.getBoundingClientRect();
    maximized=id;render();stage.scrollTo(0,0);stage.scrollIntoView({block:'start'});
    expandFrom(panel,before);
    expanders.get(id)!.focus({preventScroll:true});
  }
  function restore(){
    if(!maximized)return;
    const id=maximized;maximized=null;render();stage.scrollTo(restoreScroll.left,restoreScroll.top);
    fadeInPanels(grid);
    expanders.get(id)!.focus({preventScroll:true});
  }
  function reset(){
    layout=defaults();maximized=null;render();stage.scrollTo(0,0);save();status.textContent='Command Map layout reset for this screen size.';
  }
  host.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&maximized&&!document.querySelector('dialog:modal, :popover-open')){event.preventDefault();event.stopPropagation();restore();}
  });
  mobile.addEventListener('change',()=>{layout=readLayout();render();});
  new ResizeObserver(([entry])=>{
    if(!entry.contentRect.width)return;
    if(compact!==shouldStack(entry.contentRect.width))applied=false;
    refresh();
  }).observe(host);
  render(false);
  return {
    setVisible,maximize,restore,reset,refresh,
    isVisible:(id:string)=>layout.visible.includes(id),
    get maximized(){return maximized;},
    setTitle(id:string,title:string){
      const heading=headers.get(id)!;if(heading.textContent===title)return;heading.textContent=title;
      const panel=panels.get(id)!;
      for(const button of panel.querySelectorAll<HTMLButtonElement>('.mission-window-move,.resize-panel')){
        button.title=(button.classList.contains('mission-window-move')?'Move ':'Resize ')+title;button.setAttribute('aria-label',button.title);
      }
      const close=panel.querySelector<HTMLButtonElement>('.mission-window-head>.mission-window-control:last-child')!;
      close.title='Hide '+title;close.setAttribute('aria-label',close.title);
      const expand=expanders.get(id)!;expand.title=(maximized===id?'Restore ':'Maximize ')+title;expand.setAttribute('aria-label',expand.title);
    },
  };
}
