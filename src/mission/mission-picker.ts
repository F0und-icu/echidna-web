import type {Mission} from '../../shared/mission.js';
import {icon,node} from '../dom.js';

export function setupMissionPicker(root:HTMLElement,onSelect:(mission:Mission)=>void) {
  const button=node('button','mission-stack-trigger'),panel=node('section','mission-card-picker');
  button.type='button';button.setAttribute('aria-label','Choose mission');button.setAttribute('aria-haspopup','dialog');
  button.setAttribute('aria-expanded','false');button.setAttribute('aria-controls','mission-card-picker');
  panel.id='mission-card-picker';panel.popover='auto';panel.setAttribute('role','dialog');
  panel.setAttribute('aria-labelledby','mission-card-picker-title');
  const header=node('header'),title=node('h3','','Missions'),count=node('span','mission-card-total');
  title.id='mission-card-picker-title';
  const dismiss=node('button','mission-card-dismiss');dismiss.type='button';dismiss.setAttribute('aria-label','Close mission picker');dismiss.append(icon('close'));
  header.append(title,count,dismiss);
  const grid=node('div','mission-card-grid');panel.append(header,grid);root.append(panel);
  let revision='';

  function position() {
    if(!panel.matches(':popover-open'))return;
    const rect=button.getBoundingClientRect(),below=rect.bottom+12,above=rect.top-panel.offsetHeight-12;
    panel.style.left=Math.max(8,Math.min(rect.right-panel.offsetWidth,innerWidth-panel.offsetWidth-8))+'px';
    panel.style.top=(below+panel.offsetHeight<=innerHeight-8?below:above>=8?above:Math.max(8,innerHeight-panel.offsetHeight-8))+'px';
  }
  function close(){panel.hidePopover();}
  function open() {
    panel.showPopover();button.setAttribute('aria-expanded','true');position();
    panel.scrollTop=0;
    grid.querySelector('button')!.focus({preventScroll:true});
  }
  button.onclick=()=>panel.matches(':popover-open')?close():open();
  button.onkeydown=event=>{
    if(event.key==='ArrowDown'||event.key==='ArrowUp'){event.preventDefault();open();}
  };
  dismiss.onclick=()=>{close();button.focus({preventScroll:true});};
  panel.onkeydown=event=>{
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close();button.focus({preventScroll:true});return;}
    if(!grid.contains(event.target as Node)||!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
    event.preventDefault();
    const cards=[...grid.querySelectorAll('button')],index=cards.indexOf(event.target as HTMLButtonElement);
    const columns=getComputedStyle(grid).gridTemplateColumns.split(' ').length;
    const next:Record<string,number>={ArrowUp:index-columns,ArrowDown:index+columns,ArrowLeft:index-1,ArrowRight:index+1,Home:0,End:cards.length-1};
    cards[Math.max(0,Math.min(cards.length-1,next[event.key]))].focus();
  };
  panel.addEventListener('beforetoggle',event=>{
    if((event as ToggleEvent).newState!=='closed')return;
    button.setAttribute('aria-expanded','false');
    if(document.activeElement===document.body||panel.contains(document.activeElement))queueMicrotask(()=>{
      if(button.checkVisibility()&&(document.activeElement===document.body||panel.contains(document.activeElement)))button.focus({preventScroll:true});
    });
  });
  new ResizeObserver(position).observe(panel);
  window.addEventListener('resize',position);
  window.addEventListener('popstate',close);
  document.addEventListener('scroll',event=>{if(!(event.target instanceof Node&&panel.contains(event.target)))position();},true);

  function update(missions:Mission[],selected:string|null) {
    const next=JSON.stringify([missions.map(mission=>[mission.id,mission.title,mission.goal,mission.state]),selected]);
    if(next===revision){position();return;}
    revision=next;
    button.hidden=!missions.length||(missions.length===1&&selected!==null);
    if(button.hidden)close();
    const current=missions.find(mission=>mission.id===selected),face=node('span','mission-stack-face'),words=node('span','mission-stack-caption');
    button.dataset.mission=current?.id??'';button.dataset.layers=String(Math.min(2,missions.length-1));
    button.title=current?.title??'Choose a mission';
    button.setAttribute('aria-description',(current?current.title+' · '+current.state+' · ':'')+missions.length+' missions');
    words.append(node('strong','',current?.title??'Choose a mission'),node('small','',current?.state??'Browse saved missions'));
    const total=node('span','mission-stack-count',String(missions.length));total.append(icon('grid'));
    face.append(icon('work'),words,total);button.replaceChildren(face);count.textContent=missions.length+' missions';
    const focused=grid.querySelector<HTMLElement>(':focus')?.dataset.mission,scroll=panel.scrollTop;
    grid.replaceChildren();
    for(const mission of [...missions].sort((a,b)=>Number(b.id===selected)-Number(a.id===selected))) {
      const card=node('button','mission-choice-card');card.type='button';card.dataset.mission=mission.id;card.dataset.state=mission.state;
      card.setAttribute('aria-pressed',String(mission.id===selected));
      const meta=node('span','mission-card-meta');meta.append(icon('work'),node('span','',mission.state));
      if(mission.id===selected)meta.append(node('small','','Current'));
      const goal=node('p','mission-card-goal',mission.goal);goal.title=mission.goal;
      card.append(meta,node('h4','',mission.title),goal);
      card.onclick=()=>{close();onSelect(mission);button.focus({preventScroll:true});};grid.append(card);
    }
    if(focused)[...grid.querySelectorAll<HTMLButtonElement>('button')].find(card=>card.dataset.mission===focused)?.focus({preventScroll:true});
    panel.scrollTop=scroll;position();
  }
  return {button,update,close};
}
