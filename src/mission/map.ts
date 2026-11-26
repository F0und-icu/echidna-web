import type {Mission, MissionSnapshot} from '../../shared/mission.js';
import {node} from '../dom.js';

export type MapSelection={kind:'commander'|'worker'|'task'|'report'|'memory';id:string};
type Point={x:number;y:number};
type MapNode=MapSelection&Point&{key:string;label:string;subtitle:string;state:string;radius:number};
type Edge={from:string;to:string;kind:'command'|'assignment'|'dependency'|'report'|'memory';active:boolean};
type Sector={name:string;x:number;y:number;width:number;height:number};
const ns='http://www.w3.org/2000/svg';
function svg<K extends keyof SVGElementTagNameMap>(tag:K,attrs:Record<string,string|number>={}) {
  const element=document.createElementNS(ns,tag);
  for(const [key,value] of Object.entries(attrs))element.setAttribute(key,String(value));
  return element;
}
function caption(x:number,y:number,value:string,cls:string) {
  const text=svg('text',{x,y,class:cls});text.textContent=value;return text;
}
function titleLines(value:string) {
  const lines:string[]=[];let line='',width=0;
  for(const char of value){const size=/[^\u0000-\u00ff]/u.test(char)?2:1;
    if(width+size>26){lines.push(line.trim());line='';width=0;}line+=char;width+=size;}
  if(line)lines.push(line);
  return lines.slice(0,2).map((line,i)=>i===1&&lines.length>2?Array.from(line).slice(0,-1).join('')+'…':line);
}

/** A projection of coordinator facts. Moving nodes never changes assignments. */
export function createMissionMap(onSelect:(selection:MapSelection)=>void) {
  const element=node('section','mission-surface mission-map'),bar=node('div','mission-map-bar');
  const heading=node('div');heading.append(node('strong','','Mission topology'),node('span','','Click a Session to read the conversation · select a report to view results'));
  const controls=node('div','mission-map-controls'),zoomLabel=node('output','mission-map-zoom','100%');
  const action=(label:string,text:string,run:()=>void)=>{const button=node('button','mission-button',text);button.type='button';button.title=label;button.setAttribute('aria-label',label);button.onclick=run;return button;};
  const filter=node('select');filter.setAttribute('aria-label','Highlight task status');
  for(const state of ['all','running','review','accepted','failed','unknown','queued','cancelled','awaiting_report']){const option=node('option','',state==='all'?'All states':state.replaceAll('_',' '));option.value=state;filter.append(option);}
  const zoom=node('div','mission-map-zoom-controls');zoom.setAttribute('role','group');zoom.setAttribute('aria-label','Map zoom');
  zoom.append(action('Zoom out','−',()=>zoomAt(scale/1.2)),zoomLabel,action('Zoom in','+',()=>zoomAt(scale*1.2)));
  controls.append(filter,zoom,action('Fit map','Fit view',()=>fit()),action('Reset node positions','↺',()=>{positions.clear();draw();fit();}));
  bar.append(heading,controls);
  const stage=node('div','mission-map-stage'),canvas=svg('svg',{class:'mission-canvas',tabindex:0,'aria-label':'Mission map. Drag to pan, drag nodes to arrange, scroll to zoom.','role':'group'});
  const defs=svg('defs'),pattern=svg('pattern',{id:'mission-grid',width:28,height:28,patternUnits:'userSpaceOnUse'});
  pattern.append(svg('circle',{cx:1,cy:1,r:1,fill:'#d4d8cb'}));defs.append(pattern);
  const marker=svg('marker',{id:'mission-arrow',viewBox:'0 0 10 10',refX:9,refY:5,markerWidth:7,markerHeight:7,orient:'auto-start-reverse'});
  marker.append(svg('path',{d:'M 1 1 L 9 5 L 1 9',fill:'none',stroke:'#688076','stroke-width':1.5}));defs.append(marker);
  const world=svg('g',{class:'mission-world'}),grid=svg('rect',{x:-10000,y:-10000,width:20000,height:20000,fill:'url(#mission-grid)'});
  const territories=svg('g',{class:'mission-territories'}),edges=svg('g',{class:'mission-edges'}),nodes=svg('g',{class:'mission-nodes'});
  world.append(grid,territories,edges,nodes);canvas.append(defs,world);
  const mini=svg('svg',{class:'mission-minimap','aria-label':'Map overview',role:'img'}),miniNodes=svg('g'),window=svg('rect',{class:'mission-map-window'});
  mini.append(miniNodes,window);stage.append(canvas,mini);
  const footer=node('div','mission-map-footer'),legend=node('div','mission-map-legend');
  for(const [kind,title] of [['commander','Command'],['worker','Session'],['task','Task'],['report','Report'],['memory','Memory']]) {
    const item=node('span'),shape=node('i');shape.dataset.kind=kind;item.append(shape,title);legend.append(item);
  }
  footer.append(legend,node('span','mission-map-help','Drag to explore · scroll to zoom · 0 to fit'));
  element.append(bar,stage,footer);
  let missionId='',graph:MapNode[]=[],links:Edge[]=[],sectors:Sector[]=[],selection:MapSelection|null=null;
  let scale=1,pan={x:0,y:0},bounds={x:0,y:0,width:1200,height:600},needsFit=true,manualView=false,topology='';
  const positions=new Map<string,Point>();
  const key=(kind:string,id:string)=>kind+':'+id;
  function point(item:MapNode) {return positions.get(item.key)??item;}
  function transform() {
    world.setAttribute('transform',`translate(${pan.x} ${pan.y}) scale(${scale})`);
    zoomLabel.textContent=Math.round(scale*100)+'%';
    for(const [k,v] of Object.entries({x:-pan.x/scale,y:-pan.y/scale,width:stage.clientWidth/scale,height:stage.clientHeight/scale}))window.setAttribute(k,String(v));
  }
  function zoomAt(next:number,anchor:Point={x:stage.clientWidth/2,y:stage.clientHeight/2}) {
    manualView=true;
    next=Math.max(.15,Math.min(2.5,next));
    pan={x:anchor.x-(anchor.x-pan.x)*next/scale,y:anchor.y-(anchor.y-pan.y)*next/scale};scale=next;transform();
  }
  function fit() {
    if(!stage.clientWidth)return;
    const margin=36;scale=Math.max(.15,Math.min(1.15,(stage.clientWidth-margin*2)/bounds.width,(stage.clientHeight-margin*2)/bounds.height));
    pan={x:(stage.clientWidth-bounds.width*scale)/2-bounds.x*scale,y:(stage.clientHeight-bounds.height*scale)/2-bounds.y*scale};
    needsFit=false;manualView=false;transform();
  }
  new ResizeObserver(()=>{if(needsFit)fit();else transform();}).observe(stage);
  function draw() {
    const focused=nodes.contains(document.activeElement)?(document.activeElement as SVGGElement).dataset.key:undefined;
    territories.replaceChildren();edges.replaceChildren();nodes.replaceChildren();miniNodes.replaceChildren();
    const lookup=new Map(graph.map(item=>[item.key,item]));
    for(const [i,sector] of sectors.entries()){
      const group=svg('g');group.append(svg('rect',{x:sector.x,y:sector.y,width:sector.width,height:sector.height,rx:48}),
        caption(sector.x+30,sector.y+31,String(i+1).padStart(2,'0')+' / '+sector.name,'mission-sector-label'));territories.append(group);
    }
    for(const edge of links){
      const from=lookup.get(edge.from)!,to=lookup.get(edge.to)!,a=point(from),b=point(to);
      const angle=Math.atan2(b.y-a.y,b.x-a.x),start={x:a.x+Math.cos(angle)*(from.radius+8),y:a.y+Math.sin(angle)*(from.radius+8)},end={x:b.x-Math.cos(angle)*(to.radius+12),y:b.y-Math.sin(angle)*(to.radius+12)};
      const bend=Math.max(40,Math.abs(end.x-start.x)*.45);
      const path=svg('path',{d:`M ${start.x} ${start.y} C ${start.x+bend} ${start.y} ${end.x-bend} ${end.y} ${end.x} ${end.y}`,'data-kind':edge.kind,'data-active':String(edge.active)});
      if(edge.kind!=='memory')path.setAttribute('marker-end','url(#mission-arrow)');edges.append(path);
    }
    for(const item of graph){
      const p=point(item),group=svg('g',{transform:`translate(${p.x} ${p.y})`,class:'mission-map-node'+(item.kind==='task'?' mission-task':''),tabindex:0,role:'button','aria-label':item.kind+': '+item.label+' · '+item.subtitle,'aria-pressed':String(selection?.kind===item.kind&&selection.id===item.id),'data-kind':item.kind,'data-state':item.state,'data-key':item.key});
      if(item.kind==='task')group.dataset.task=item.id;
      group.classList.toggle('is-dimmed',filter.value!=='all'&&item.kind==='task'&&item.state!==filter.value);
      const title=svg('title');title.textContent=item.label+'\n'+item.subtitle;group.append(title);
      group.append(svg('circle',{r:item.radius+10,fill:'transparent',class:'mission-node-hit'}));
      if(item.kind==='commander')group.append(svg('circle',{r:89,class:'mission-command-orbit'}),svg('path',{class:'mission-node-shape',d:'M -64 -36 L 0 -73 L 64 -36 L 64 36 L 0 73 L -64 36 Z'}));
      if(item.kind==='worker')group.append(svg('circle',{r:49,class:'mission-node-ring'}),svg('circle',{r:40,class:'mission-node-shape'}));
      if(item.kind==='task')group.append(svg('path',{class:'mission-node-shape',d:'M 0 -45 Q 0 -49 5 -44 L 44 -5 Q 49 0 44 5 L 5 44 Q 0 49 -5 44 L -44 5 Q -49 0 -44 -5 L -5 -44 Z'}));
      if(item.kind==='report')group.append(svg('path',{class:'mission-node-shape',d:'M -23 -31 L 9 -31 L 23 -17 L 23 31 L -23 31 Z M 9 -31 L 9 -17 L 23 -17'}));
      if(item.kind==='memory')group.append(svg('path',{class:'mission-node-shape',d:'M -27 -6 L 0 -20 L 27 -6 L 0 8 Z M -27 3 L 0 17 L 27 3 M -27 12 L 0 26 L 27 12'}));
      const glyph=item.kind==='commander'?'M 0 -23 V 23 M 0 -21 H 24 L 18 -10 L 24 0 H 0':item.kind==='worker'?'M -13 17 V 9 Q -13 -1 0 -1 Q 13 -1 13 9 V 17 M -7 -13 A 7 7 0 1 0 7 -13 A 7 7 0 1 0 -7 -13':item.kind==='task'?(item.state==='accepted'?'M -14 0 L -4 10 L 16 -12':item.state==='failed'||item.state==='unknown'?'M 0 -14 V 4 M 0 12 V 15':'M -12 -8 H 12 M -12 0 H 12 M -12 8 H 4'):item.kind==='report'?'M -12 -9 H 7 M -12 0 H 12 M -12 9 H 8':'';
      if(glyph)group.append(svg('path',{d:glyph,class:'mission-node-glyph'}));
      if(item.state==='running'||item.state==='working')group.append(svg('circle',{r:item.radius+10,class:'mission-node-pulse'}));
      const y=item.radius+25;
      titleLines(item.label).forEach((line,i)=>group.append(caption(0,y+i*19,line,'mission-node-label')));
      group.append(caption(0,y+titleLines(item.label).length*19+2,item.subtitle,'mission-node-subtitle'));
      group.onkeydown=event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();onSelect(item);}};
      nodes.append(group);
      miniNodes.append(svg('circle',{cx:p.x,cy:p.y,r:item.kind==='commander'?18:10,'data-state':item.state}));
    }
    const xs=graph.map(n=>point(n).x),ys=graph.map(n=>point(n).y);
    bounds={x:Math.min(0,...xs)-100,y:Math.min(0,...ys)-80,width:Math.max(900,...xs)+230-Math.min(0,...xs),height:Math.max(400,...ys)+210-Math.min(0,...ys)};
    mini.setAttribute('viewBox',`${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}`);transform();
    if(focused)nodes.querySelector<SVGGElement>(`[data-key="${focused}"]`)?.focus({preventScroll:true});
  }
  filter.onchange=()=>draw();
  let drag:{pointer:number;start:Point;origin:Point;item?:MapNode;moved:boolean}|null=null;
  canvas.onpointerdown=event=>{
    if(event.button!==0||drag)return;
    const target=(event.target as Element).closest<SVGGElement>('.mission-map-node'),item=graph.find(n=>n.key===target?.dataset.key);
    drag={pointer:event.pointerId,start:{x:event.clientX,y:event.clientY},origin:item?{...point(item)}:{...pan},item,moved:false};canvas.setPointerCapture(event.pointerId);
  };
  canvas.onpointermove=event=>{
    if(!drag||event.pointerId!==drag.pointer)return;
    const dx=event.clientX-drag.start.x,dy=event.clientY-drag.start.y;
    if(Math.hypot(dx,dy)>4)drag.moved=true;
    if(!drag.moved)return;
    manualView=true;
    if(drag.item){positions.set(drag.item.key,{x:drag.origin.x+dx/scale,y:drag.origin.y+dy/scale});draw();}
    else{pan={x:drag.origin.x+dx,y:drag.origin.y+dy};transform();}
  };
  canvas.onpointerup=event=>{if(!drag||drag.pointer!==event.pointerId)return;const end=drag;drag=null;canvas.releasePointerCapture(event.pointerId);if(!end.moved&&end.item)onSelect(end.item);};
  canvas.onpointercancel=()=>{drag=null;};
  canvas.addEventListener('wheel',event=>{event.preventDefault();const rect=canvas.getBoundingClientRect();zoomAt(scale*Math.exp(-event.deltaY*.0015),{x:event.clientX-rect.left,y:event.clientY-rect.top});},{passive:false});
  canvas.onkeydown=event=>{
    if(event.key==='0'){event.preventDefault();fit();}
    if(event.key==='+'||event.key==='='){event.preventDefault();zoomAt(scale*1.2);}
    if(event.key==='-'){event.preventDefault();zoomAt(scale/1.2);}
    const directions:Record<string,Point>={ArrowLeft:{x:40,y:0},ArrowRight:{x:-40,y:0},ArrowUp:{x:0,y:40},ArrowDown:{x:0,y:-40}};
    if(directions[event.key]){event.preventDefault();manualView=true;pan.x+=directions[event.key].x;pan.y+=directions[event.key].y;transform();}
  };
  mini.onclick=event=>{manualView=true;const matrix=mini.getScreenCTM()!;const p=new DOMPoint(event.clientX,event.clientY).matrixTransform(matrix.inverse());pan={x:stage.clientWidth/2-p.x*scale,y:stage.clientHeight/2-p.y*scale};transform();};

  function update(data:MissionSnapshot,mission:Mission,selected:MapSelection|null) {
    if(missionId!==mission.id){missionId=mission.id;positions.clear();needsFit=true;manualView=false;}
    selection=selected;graph=[];links=[];sectors=[];
    const tasks=data.items.filter(t=>t.mission===mission.id),ranks=new Map<string,number>();
    for(const task of tasks)ranks.set(task.id,Math.max(0,...task.dependencies.map(id=>ranks.get(id)!+1)));
    const workers=data.workers.filter(w=>!w.commander&&tasks.some(t=>t.worker===w.id));
    const commander=data.workers.find(w=>w.id===mission.commander)!;
    const add=(kind:MapSelection['kind'],id:string,x:number,y:number,label:string,subtitle:string,state:string,radius:number)=>graph.push({key:key(kind,id),kind,id,x,y,label,subtitle,state,radius});
    const status=(w:typeof commander)=>w.connected?w.ready?'ready':'working':'disconnected';
    let top=20;
    for(const worker of workers){
      const assigned=tasks.filter(t=>t.worker===worker.id),height=Math.max(280,assigned.length*180+100),middle=top+height/2;
      const last=Math.max(0,...assigned.map(t=>ranks.get(t.id)!));
      sectors.push({name:worker.name,x:345,y:top,width:670+last*340,height});
      add('worker',worker.id,450,middle,worker.name,'View conversation · '+status(worker),status(worker),49);
      add('memory',worker.id,375,middle+95,'Memory',data.lessons.filter(l=>l.worker===worker.id).length+' sourced lessons','ready',27);
      links.push({from:key('commander',commander.id),to:key('worker',worker.id),kind:'command',active:status(worker)==='working'},
        {from:key('worker',worker.id),to:key('memory',worker.id),kind:'memory',active:false});
      assigned.forEach((task,index)=>{
        const x=730+ranks.get(task.id)!*340,y=top+90+index*180,attempt=data.attempts.findLast(a=>a.item===task.id),report=data.reports.find(r=>r.id===attempt?.report);
        add('task',task.id,x,y,task.title,task.blocker?'Blocked':task.state.replaceAll('_',' '),task.state,48);
        links.push({from:key('worker',worker.id),to:key('task',task.id),kind:'assignment',active:task.state==='running'});
        for(const dependency of task.dependencies)links.push({from:key('task',dependency),to:key('task',task.id),kind:'dependency',active:task.state==='running'});
        if(report){add('report',report.id,x+170,y,'Report',report.decision,report.decision,31);links.push({from:key('task',task.id),to:key('report',report.id),kind:'report',active:report.decision==='pending'});}
      });
      top+=height+30;
    }
    add('commander',commander.id,135,Math.max(180,(top-30)/2),'Mission commander',mission.state==='completed'?'Mission complete':status(commander),status(commander),73);
    add('memory',commander.id,135,Math.max(180,(top-30)/2)+180,'Command memory',data.lessons.filter(l=>l.worker===commander.id).length+' sourced lessons','ready',27);
    links.push({from:key('commander',commander.id),to:key('memory',commander.id),kind:'memory',active:false});
    const nextTopology=graph.map(n=>n.key).join('|');if(topology!==nextTopology&&!manualView)needsFit=true;topology=nextTopology;
    draw();if(needsFit)requestAnimationFrame(fit);
  }
  return {element,update};
}
