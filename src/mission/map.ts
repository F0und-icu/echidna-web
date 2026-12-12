import type {Mission,MissionSnapshot,WorkItem} from '../../shared/mission.js';
import {icon,node,readable as label} from '../dom.js';

export type MapSelection={kind:'commander'|'worker'|'task'|'report'|'memory';id:string};
type Point={x:number;y:number};
type MapNode=Point&{kind:Exclude<MapSelection['kind'],'worker'>;id:string;key:string;label:string;subtitle:string;state:string;width:number;height:number;
  phase?:string;owner?:string;reason?:string;evidence?:string;report?:string;search?:string};
type Edge={from:string;to:string;kind:'command'|'dependency'|'report'|'memory';active:boolean};
type Lane={depth:number;count:number;x:number;height:number};
type Relation='selected'|'upstream'|'downstream'|'owned'|'eligible';
const ns='http://www.w3.org/2000/svg',cardWidth=280,cardHeight=190;
const key=(kind:string,id:string)=>kind+':'+id;
function svg<K extends keyof SVGElementTagNameMap>(tag:K,attrs:Record<string,string|number>={}) {
  const element=document.createElementNS(ns,tag);
  for(const [name,value] of Object.entries(attrs))element.setAttribute(name,String(value));
  return element;
}
function caption(x:number,y:number,value:string,cls:string) {const text=svg('text',{x,y,class:cls});text.textContent=value;return text;}
function lines(value:string,width=32,count=3) {
  const result:string[]=[];let line='',size=0;
  for(const char of value){const weight=/[^\u0000-\u00ff]/u.test(char)?2:1;
    if(size+weight>width){result.push(line.trim());line='';size=0;}line+=char;size+=weight;}
  if(line)result.push(line.trim());
  return result.slice(0,count).map((line,index)=>index===count-1&&result.length>count?Array.from(line).slice(0,-1).join('')+'…':line);
}
const short=(value:string,width=36)=>lines(value,width,1)[0]??'';
const countLabel=(count:number,one:string,many=one+'s')=>count+' '+(count===1?one:many);

/** The graph is a view of coordinator facts; node positions and camera are presentation only. */
export function createMissionMap(onSelect:(selection:MapSelection)=>void) {
  const element=node('section','mission-surface mission-map mission-map-v2'),bar=node('div','mission-map-bar');
  const heading=node('div'),description=node('span');heading.append(node('strong','','Task graph'),description);
  const action=(name:string,text:string,run:()=>void)=>{const button=node('button','mission-button',text);button.type='button';button.title=name;button.setAttribute('aria-label',name);button.onclick=run;return button;};
  const controls=node('div','mission-map-controls'),zoom=node('div','mission-map-zoom-controls'),zoomLabel=node('output','mission-map-zoom','100%');
  zoom.setAttribute('role','group');zoom.setAttribute('aria-label','Map zoom');
  zoom.append(action('Zoom out','−',()=>zoomAt(scale/1.2)),zoomLabel,action('Zoom in','+',()=>zoomAt(scale*1.2)));
  controls.append(zoom,action('Fit map','Fit overview',()=>fit(true)),action('Reset node positions','↺',()=>{positions.clear();draw();initialView();}));
  bar.append(heading,controls);
  const explore=node('div','mission-map-explore'),searchBox=node('label','mission-map-search'),search=node('input'),searchCount=node('output','mission-map-search-count');
  search.type='search';search.placeholder='Find a task…';search.setAttribute('aria-label','Search tasks');search.autocomplete='off';
  searchCount.setAttribute('aria-live','polite');searchBox.append(icon('search'),search,searchCount);
  const nextMatch=action('Next matching task','Next ↵',()=>focusMatch()),activeFocus=action('Focus active tasks','Active',()=>focusActive()),selectionFocus=action('Focus selection','Selection',()=>focusSelection());
  activeFocus.prepend(icon('work'));selectionFocus.prepend(icon('expand'));explore.append(searchBox,nextMatch,activeFocus,selectionFocus);
  const filters=node('div','mission-map-filters');filters.setAttribute('role','group');filters.setAttribute('aria-label','Highlight task status');
  let filter='all',matchIndex=-1;
  const filterButtons=new Map<string,HTMLButtonElement>();
  for(const [state,title,symbol] of [['all','All','grid'],['ready','Ready','work'],['running','Running','refresh'],['review','Review','requests'],['waiting','Waiting','phases'],['attention','Attention','rules'],['done','Done','archive'],['cancelled','Stopped','close']]){
    const choice=action('Highlight '+title.toLowerCase()+' tasks','',()=>{filter=state;highlight();});choice.dataset.filter=state;
    choice.append(icon(symbol),node('span','',title),node('small','','0'));filters.append(choice);filterButtons.set(state,choice);
  }
  const progress=node('div','mission-map-progress');progress.setAttribute('role','img');
  const pool=node('div','mission-worker-pool');pool.setAttribute('role','group');pool.setAttribute('aria-label','Reusable Session pool');
  const stage=node('div','mission-map-stage'),canvas=svg('svg',{class:'mission-canvas',tabindex:0,'aria-label':'Mission map. Drag to pan, drag nodes to arrange, scroll to zoom.','role':'group'});
  const defs=svg('defs'),pattern=svg('pattern',{id:'mission-grid',width:24,height:24,patternUnits:'userSpaceOnUse'});
  pattern.append(svg('circle',{cx:1,cy:1,r:.8,fill:'#abc5bd'}));defs.append(pattern);
  const marker=svg('marker',{id:'mission-arrow',viewBox:'0 0 10 10',refX:9,refY:5,markerUnits:'userSpaceOnUse',markerWidth:14,markerHeight:14,orient:'auto-start-reverse'});
  marker.append(svg('path',{d:'M 1 1 L 9 5 L 1 9',fill:'none',stroke:'context-stroke','stroke-width':1.6}));defs.append(marker);
  const world=svg('g',{class:'mission-world'}),grid=svg('rect',{x:-10000,y:-10000,width:200000,height:200000,fill:'url(#mission-grid)'});
  const territories=svg('g',{class:'mission-territories'}),edges=svg('g',{class:'mission-edges'}),nodes=svg('g',{class:'mission-nodes'});
  world.append(grid,territories,edges,nodes);canvas.append(defs,world);
  const mini=svg('svg',{class:'mission-minimap','aria-label':'Map overview',role:'img'}),miniNodes=svg('g'),viewport=svg('rect',{class:'mission-map-window'});
  mini.append(miniNodes,viewport);stage.append(canvas,mini);
  const footer=node('div','mission-map-footer'),context=node('span','mission-map-context'),help=node('span','mission-map-help','Drag to explore · 0 overview · F active');
  context.setAttribute('aria-live','polite');footer.append(context,help);element.append(bar,explore,filters,progress,pool,stage,footer);
  let missionId='',graph:MapNode[]=[],links:Edge[]=[],lanes:Lane[]=[],selection:MapSelection|null=null,tasks:WorkItem[]=[],selectedTaskId:string|undefined;
  let scale=1,pan={x:0,y:0},bounds={x:0,y:0,width:1000,height:600},needsView=true,viewMode:'auto'|'manual'|'overview'='auto';
  let relations=new Map<string,Relation>(),relatedKeys=new Set<string>(),matches:MapNode[]=[];
  const positions=new Map<string,Point>();
  function point(item:MapNode){return positions.get(item.key)??item;}
  let travel:Animation|undefined;
  function transform(animate=false){
    const start=animate&&!matchMedia('(prefers-reduced-motion: reduce)').matches?world.getCTM():null;
    travel?.cancel();
    world.setAttribute('transform',`translate(${pan.x} ${pan.y}) scale(${scale})`);
    const zoomText=Math.round(scale*100)+'%';
    if(zoomLabel.textContent!==zoomText)zoomLabel.textContent=zoomText;
    for(const [name,value] of Object.entries({x:-pan.x/scale,y:-pan.y/scale,width:stage.clientWidth/scale,height:stage.clientHeight/scale}))viewport.setAttribute(name,String(value));
    if(start){
      travel=world.animate([
        {transform:`translate(${start.e}px,${start.f}px) scale(${start.a})`},
        {transform:`translate(${pan.x}px,${pan.y}px) scale(${scale})`}
      ],{duration:255,easing:'cubic-bezier(.2,.8,.2,1)'});
    }
  }
  // A manual gesture takes over at the visible position, even mid-flight.
  function takeOver(){
    if(travel?.playState!=='running')return;
    const visible=world.getCTM()!;
    pan={x:visible.e,y:visible.f};scale=visible.a;transform();
  }
  function zoomAt(next:number,origin?:Point){
    const anchor=origin??{x:stage.clientWidth/2,y:stage.clientHeight/2};
    viewMode='manual';next=Math.max(.04,Math.min(2.5,next));
    pan={x:anchor.x-(anchor.x-pan.x)*next/scale,y:anchor.y-(anchor.y-pan.y)*next/scale};scale=next;transform(!origin);
  }
  function overviewWidth(){return stage.clientWidth-(mini.getClientRects().length?160:0);}
  function overviewScale(){return Math.min(1.05,(overviewWidth()-48)/bounds.width,(stage.clientHeight-48)/bounds.height);}
  function fit(animate=false){
    if(!stage.clientWidth||!stage.clientHeight)return;
    scale=Math.max(.01,overviewScale());pan={x:(overviewWidth()-bounds.width*scale)/2-bounds.x*scale,y:(stage.clientHeight-bounds.height*scale)/2-bounds.y*scale};
    needsView=false;viewMode='overview';transform(animate);
  }
  function center(item:MapNode,manual=true){
    if(!stage.clientWidth||!stage.clientHeight)return;
    // Allow space for the report check count below the centered card.
    const p=point(item),fitCard=Math.min((stage.clientWidth-48)/(cardWidth+40),stage.clientHeight/(cardHeight+48));
    scale=Math.min(1,Math.max(.65,fitCard));
    pan={x:stage.clientWidth/2-p.x*scale,y:stage.clientHeight/2-p.y*scale};needsView=false;viewMode=manual?'manual':'auto';transform(manual);
  }
  function activeNode(){return graph.find(item=>item.kind==='task'&&item.phase==='running')??graph.find(item=>item.kind==='task'&&item.phase==='review')
    ??graph.find(item=>item.kind==='task'&&item.phase==='ready')??graph.find(item=>item.kind==='task')??graph.find(item=>item.kind==='commander');}
  function initialView(){
    if(!graph.length||!stage.clientWidth||!stage.clientHeight)return;
    if(overviewScale()>=.8){fit();viewMode='auto';}else center(activeNode()!,false);
  }
  function focusActive(){const target=activeNode();if(target){filter='all';search.value='';matchIndex=-1;onSelect({kind:target.kind,id:target.id});center(target);}}
  function selectionNode(){return selection?.kind==='worker'?graph.find(item=>item.kind==='task'&&relations.get(item.id)==='owned')??graph.find(item=>item.kind==='task'&&relations.get(item.id)==='eligible')
    :graph.find(item=>item.kind===selection?.kind&&item.id===selection.id)??(selectedTaskId?graph.find(item=>item.kind==='task'&&item.id===selectedTaskId):undefined);}
  function focusSelection(){const target=selectionNode();if(target){filter='all';search.value='';matchIndex=-1;highlight();center(target);}}
  function focusMatch(backwards=false){
    if(!matches.length)return;
    matchIndex=backwards?(matchIndex<=0?matches.length-1:matchIndex-1):(matchIndex+1)%matches.length;
    filter='all';const target=matches[matchIndex];
    onSelect({kind:'task',id:target.id});center(target);
  }
  search.oninput=()=>{matchIndex=-1;highlight();};
  search.onkeydown=event=>{
    if(event.isComposing||event.keyCode===229)return;
    if(event.key==='Enter'){event.preventDefault();focusMatch(event.shiftKey);}
    if(event.key==='Escape'&&search.value)event.stopPropagation();
  };
  new ResizeObserver(()=>{if(needsView||viewMode==='auto')initialView();else if(viewMode==='overview')fit();else transform();}).observe(stage);

  function deriveRelations(){
    relations=new Map();relatedKeys=new Set();
    const selectedTask=selectedTaskId;
    if(selectedTask){
      const lookup=new Map(tasks.map(task=>[task.id,task])),children=new Map<string,string[]>();
      for(const task of tasks)for(const id of task.dependencies)children.set(id,[...(children.get(id)??[]),task.id]);
      const walk=(ids:string[],relation:'upstream'|'downstream')=>{const pending=[...ids];while(pending.length){const id=pending.pop()!;if(relations.has(id))continue;relations.set(id,relation);pending.push(...(relation==='upstream'?lookup.get(id)!.dependencies:children.get(id)??[]));}};
      walk(lookup.get(selectedTask)!.dependencies,'upstream');walk(children.get(selectedTask)??[],'downstream');relations.set(selectedTask,'selected');
      const upstream=[...relations.values()].filter(value=>value==='upstream').length,downstream=[...relations.values()].filter(value=>value==='downstream').length;
      context.textContent=`Task path · ${countLabel(upstream,'prerequisite')} · ${countLabel(downstream,'dependant')}`;
    }else if(selection?.kind==='worker'){
      for(const task of tasks){if(task.worker===selection.id)relations.set(task.id,'owned');else if(task.worker===null&&task.state==='queued'&&task.eligibleWorkers?.includes(selection.id))relations.set(task.id,'eligible');}
      context.textContent=`Session work · ${[...relations.values()].filter(value=>value==='owned').length} owned · ${[...relations.values()].filter(value=>value==='eligible').length} eligible`;
    }else context.textContent=`${countLabel(tasks.length,'task')} · ${countLabel(links.filter(edge=>edge.kind==='dependency').length,'dependency link')} · read only`;
    for(const item of graph)if(item.kind==='task'&&relations.has(item.id)){relatedKeys.add(item.key);if(item.report)relatedKeys.add(key('report',item.report));}
    if(selectedTask)for(const item of graph)if(item.kind==='commander')relatedKeys.add(item.key);
    selectionFocus.disabled=!selectionNode();
  }
  function drawTask(item:MapNode,group:SVGGElement){
    group.append(svg('rect',{x:-cardWidth/2,y:-cardHeight/2,width:cardWidth,height:cardHeight,rx:13,class:'mission-node-shape mission-task-card'}),
      svg('rect',{x:-cardWidth/2,y:-cardHeight/2+13,width:4,height:cardHeight-26,rx:2,class:'mission-task-accent'}),
      svg('circle',{cx:-119,cy:-72,r:4,class:'mission-task-status-dot'}),caption(-108,-68,item.subtitle,'mission-task-status'));
    const relation=relations.get(item.id);if(relation)group.append(caption(123,-68,label(relation),'mission-task-relation'));
    const titleBox=svg('foreignObject',{x:-122,y:-54,width:244,height:72});titleBox.append(node('div','mission-task-title',item.label));group.append(titleBox);
    group.append(svg('path',{d:'M -123 35 H 123',class:'mission-task-rule'}),caption(-122,55,short(item.owner!,38),'mission-task-owner'),caption(-122,75,short(item.reason!,42),'mission-task-reason'));
    group.append(caption(-122,cardHeight/2+20,short(item.evidence!,47),'mission-task-evidence'));
  }
  function highlight(){
    const query=search.value.trim().toLocaleLowerCase();matches=query?graph.filter(item=>item.kind==='task'&&item.search!.includes(query)):[];
    if(matchIndex>=matches.length)matchIndex=-1;
    searchCount.textContent=query?(matchIndex>=0?`${Math.min(matchIndex+1,matches.length)} / ${matches.length}`:`${matches.length} matches`):'';nextMatch.disabled=!matches.length;
    const matchIds=new Set(matches.map(item=>item.id));
    for(const [state,choice] of filterButtons)choice.setAttribute('aria-pressed',String(filter===state));
    for(const [index,item] of graph.entries())if(item.kind==='task'){
      const group=nodes.children[index];
      group.classList.toggle('is-dimmed',(filter!=='all'&&item.phase!==filter)||(!!query&&!matchIds.has(item.id)));
      group.classList.toggle('is-search-match',matchIds.has(item.id));
    }
  }
  const lookup=new Map<string,MapNode>();
  function connection(edge:Edge) {
    const from=lookup.get(edge.from)!,to=lookup.get(edge.to)!,a=point(from),b=point(to);
    if(edge.kind==='memory')return `M ${a.x} ${a.y+from.height/2+8} L ${b.x} ${b.y-to.height/2-8}`;
    const direction=b.x>=a.x?1:-1;
    const start=a.x+direction*(from.width/2+6),end=b.x-direction*(to.width/2+12);
    // Keep the short report link clear of outgoing dependencies. Incoming
    // paths from different rows enter above or below the same-row arrow.
    const row=edge.kind==='dependency'?Math.sign(b.y-a.y):0;
    const exit=edge.kind==='dependency'&&from.report?a.y+(row>0?from.height/2-8:-from.height/3):a.y;
    const entry=b.y-row*to.height/4,bend=direction*Math.abs(end-start)*.45;
    return `M ${start} ${exit} C ${start+bend} ${exit} ${end-bend} ${entry} ${end} ${entry}`;
  }
  function draw(){
    const focused=nodes.contains(document.activeElement)?(document.activeElement as SVGGElement).dataset.key:undefined;
    territories.replaceChildren();edges.replaceChildren();nodes.replaceChildren();miniNodes.replaceChildren();
    lookup.clear();
    for(const item of graph)lookup.set(item.key,item);
    const hasRelation=selection?.kind==='task'||selection?.kind==='report'||selection?.kind==='worker';
    progress.replaceChildren();const totals:string[]=[];
    for(const [state,choice] of filterButtons){const count=graph.filter(item=>item.kind==='task'&&(state==='all'||item.phase===state)).length;choice.querySelector('small')!.textContent=String(count);
      if(state!=='all'&&count){const segment=node('span');segment.dataset.phase=state;segment.style.flexGrow=String(count);progress.append(segment);totals.push(count+' '+(state==='done'?'accepted':state));}}
    progress.setAttribute('aria-label','Task counts: '+(totals.join(', ')||'no tasks'));
    for(const lane of lanes){const group=svg('g',{'data-depth':lane.depth});group.append(svg('rect',{x:lane.x,y:8,width:390,height:lane.height,rx:18}),
      caption(lane.x+20,36,lane.depth===0?'START / INDEPENDENT':'DEPENDENCY '+lane.depth,'mission-lane-label'),caption(lane.x+370,36,countLabel(lane.count,'task'),'mission-lane-count'));territories.append(group);}
    for(const edge of links){
      const related=hasRelation&&relatedKeys.has(edge.from)&&relatedKeys.has(edge.to);
      const path=svg('path',{d:connection(edge),
        'data-kind':edge.kind,'data-active':String(edge.active),'data-related':String(related),'data-from':edge.from,'data-to':edge.to});
      if(hasRelation&&!related)path.classList.add('is-muted');if(edge.kind!=='memory')path.setAttribute('marker-end','url(#mission-arrow)');edges.append(path);
    }
    for(const item of graph){
      const p=point(item),relation=relations.get(item.id),group=svg('g',{transform:`translate(${p.x} ${p.y})`,class:'mission-map-node'+(item.kind==='task'?' mission-task':''),tabindex:0,role:'button',
        'aria-label':[item.kind+': '+item.label,item.subtitle,item.owner,item.reason,item.evidence].filter(Boolean).join(' · '),'aria-pressed':String(selection?.kind===item.kind&&selection.id===item.id),'data-kind':item.kind,'data-state':item.state,'data-key':item.key});
      if(item.kind==='task')group.dataset.task=item.id;if(item.phase)group.dataset.phase=item.phase;if(relation)group.dataset.relation=relation;
      if(hasRelation&&!relatedKeys.has(item.key))group.classList.add('is-muted');
      const title=svg('title');title.textContent=[item.label,item.subtitle,item.owner,item.reason,item.evidence].filter(Boolean).join('\n');group.append(title);
      if(item.kind==='task')drawTask(item,group);
      else{
        group.append(svg('circle',{r:item.width/2+10,fill:'transparent',class:'mission-node-hit'}));
        if(item.kind==='commander')group.append(svg('circle',{r:85,class:'mission-command-orbit'}),svg('path',{class:'mission-node-shape',d:'M -64 -36 L 0 -73 L 64 -36 L 64 36 L 0 73 L -64 36 Z'}));
        if(item.kind==='report')group.append(svg('path',{class:'mission-node-shape',d:'M -23 -31 L 9 -31 L 23 -17 L 23 31 L -23 31 Z M 9 -31 L 9 -17 L 23 -17'}));
        if(item.kind==='memory')group.append(svg('path',{class:'mission-node-shape',d:'M -27 -6 L 0 -20 L 27 -6 L 0 8 Z M -27 3 L 0 17 L 27 3 M -27 12 L 0 26 L 27 12'}));
        const glyph=item.kind==='commander'?'M 0 -23 V 23 M 0 -21 H 24 L 18 -10 L 24 0 H 0':item.kind==='report'?'M -12 -9 H 7 M -12 0 H 12 M -12 9 H 8':'';
        if(glyph)group.append(svg('path',{d:glyph,class:'mission-node-glyph'}));
        const y=item.height/2+24;lines(item.label,25,2).forEach((line,index)=>group.append(caption(0,y+index*19,line,'mission-node-label')));
        group.append(caption(0,y+lines(item.label,25,2).length*19+1,item.subtitle,'mission-node-subtitle'));
      }
      group.onkeydown=event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();onSelect(item);}};nodes.append(group);
      const marker=svg(item.kind==='task'?'rect':'circle',item.kind==='task'?{x:-34,y:-18,width:68,height:36,rx:5}:{r:12});
      marker.dataset.state=item.state;marker.setAttribute('transform',group.getAttribute('transform')!);miniNodes.append(marker);
    }
    highlight();
    updateBounds();
    if(focused)nodes.querySelector<SVGGElement>(`[data-key="${focused}"]`)?.focus({preventScroll:true});
  }
  function updateBounds(){
    const left=Math.min(0,...graph.map(item=>point(item).x-item.width/2)),top=Math.min(0,...graph.map(item=>point(item).y-item.height/2));
    bounds={x:left-24,y:top-24,width:Math.max(600,...graph.map(item=>point(item).x+item.width/2+50))-left+48,height:Math.max(350,...graph.map(item=>point(item).y+item.height/2+65))-top+48};
    mini.setAttribute('viewBox',`${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}`);
  }
  let drag:{pointer:number;start:Point;origin:Point;item?:MapNode;moved:boolean}|null=null;
  canvas.onpointerdown=event=>{
    if(event.button!==0||drag)return;const target=(event.target as Element).closest<SVGGElement>('.mission-map-node'),item=graph.find(item=>item.key===target?.dataset.key);
    takeOver();
    drag={pointer:event.pointerId,start:{x:event.clientX,y:event.clientY},origin:item?{...point(item)}:{...pan},item,moved:false};canvas.setPointerCapture(event.pointerId);
  };
  canvas.onpointermove=event=>{
    if(!drag||event.pointerId!==drag.pointer)return;const dx=event.clientX-drag.start.x,dy=event.clientY-drag.start.y;
    if(Math.hypot(dx,dy)>4)drag.moved=true;if(!drag.moved)return;viewMode='manual';
    if(!drag.item){pan={x:drag.origin.x+dx,y:drag.origin.y+dy};transform();return;}
    // Canvas and minimap share graph order. Only the dragged node and its
    // incident paths move. Leave other cards and keyboard focus intact.
    const id=drag.item.key,index=graph.findIndex(item=>item.key===id);
    const x=drag.origin.x+dx/scale,y=drag.origin.y+dy/scale;
    positions.set(id,{x,y});
    for(const layer of [nodes,miniNodes])layer.children[index].setAttribute('transform',`translate(${x} ${y})`);
    links.forEach((edge,i)=>{
      if(edge.from===id||edge.to===id)edges.children[i].setAttribute('d',connection(edge));
    });
  };
  canvas.onpointerup=canvas.onpointercancel=event=>{
    if(!drag||drag.pointer!==event.pointerId)return;
    const end=drag;drag=null;canvas.releasePointerCapture(event.pointerId);
    if(end.item&&end.moved)updateBounds();
    else if(end.item&&event.type==='pointerup')onSelect(end.item);
  };
  canvas.addEventListener('wheel',event=>{event.preventDefault();takeOver();const rect=canvas.getBoundingClientRect();zoomAt(scale*Math.exp(-event.deltaY*.0015),{x:event.clientX-rect.left,y:event.clientY-rect.top});},{passive:false});
  canvas.onkeydown=event=>{
    if(event.ctrlKey||event.metaKey||event.altKey)return;
    if(event.key==='0'){event.preventDefault();fit(true);}if(event.key.toLowerCase()==='f'){event.preventDefault();focusActive();}
    if(event.key==='+'||event.key==='='){event.preventDefault();zoomAt(scale*1.2);}if(event.key==='-'){event.preventDefault();zoomAt(scale/1.2);}
    const directions:Record<string,Point>={ArrowLeft:{x:40,y:0},ArrowRight:{x:-40,y:0},ArrowUp:{x:0,y:40},ArrowDown:{x:0,y:-40}};
    if(directions[event.key]){event.preventDefault();takeOver();viewMode='manual';pan.x+=directions[event.key].x;pan.y+=directions[event.key].y;transform();}
  };
  mini.onclick=event=>{viewMode='manual';const matrix=mini.getScreenCTM()!,p=new DOMPoint(event.clientX,event.clientY).matrixTransform(matrix.inverse());pan={x:stage.clientWidth/2-p.x*scale,y:stage.clientHeight/2-p.y*scale};transform(true);};

  function update(data:MissionSnapshot,mission:Mission,selected:MapSelection|null){
    if(missionId!==mission.id){missionId=mission.id;drag=null;positions.clear();needsView=true;viewMode='auto';search.value='';matchIndex=-1;filter='all';}
    selection=selected;graph=[];links=[];lanes=[];tasks=data.items.filter(task=>task.mission===mission.id);
    selectedTaskId=selection?.kind==='task'?selection.id:selection?.kind==='report'?data.attempts.find(attempt=>attempt.report===selection!.id)?.item:undefined;
    const taskLookup=new Map(tasks.map(task=>[task.id,task])),ranks=new Map<string,number>(),workers=new Map(data.workers.map(worker=>[worker.id,worker]));
    const readiness=new Map(data.graph?.tasks.map(task=>[task.item,task])),members=new Map(data.graph?.workers.map(worker=>[worker.worker,worker]));
    const attempts=new Map(data.attempts.map(attempt=>[attempt.item,attempt])),reports=new Map(data.reports.map(report=>[report.id,report]));
    // Graph admission owns cycle/reference validation; the view resolves order-independent depth.
    function rank(id:string):number{if(ranks.has(id))return ranks.get(id)!;const value=Math.max(0,...taskLookup.get(id)!.dependencies.map(dependency=>rank(dependency)+1));ranks.set(id,value);return value;}
    for(const task of tasks)rank(task.id);
    const commander=workers.get(mission.commander)!,status=(worker:typeof commander)=>worker.connected?worker.ready?'ready':'working':'disconnected';
    const rows=new Map<number,number>();
    for(const task of tasks){
      const depth=ranks.get(task.id)!,row=rows.get(depth)??0;rows.set(depth,row+1);
      const x=420+depth*440,y=165+row*270,attempt=attempts.get(task.id),report=attempt?.report?reports.get(attempt.report):undefined;
      const ready=readiness.get(task.id),owner=task.worker?workers.get(task.worker):undefined,wake=data.graph?.workers.find(worker=>worker.item===task.id&&worker.state==='waking');
      const phase=task.state==='queued'?(ready?.ready&&!wake?'ready':'waiting'):task.state==='running'?'running':['review','awaiting_report'].includes(task.state)?'review':['failed','unknown'].includes(task.state)?'attention':task.state==='accepted'?'done':'cancelled';
      const subtitle=wake?'Wake pending':ready?.ready?(task.eligibleWorkers?'Ready to claim':'Ready to dispatch'):task.blocker?'Blocked':task.state==='queued'&&!task.dispatched?'Draft':task.state==='queued'&&ready?'Waiting':label(task.state);
      const reason=wake?'Waking '+workers.get(wake.worker)!.name+'; claim pending':ready?.ready?'Dependencies accepted · available':ready?.reason??task.blocker??(task.dependencies.length?countLabel(task.dependencies.length,'dependency','dependencies'):label(task.state));
      const ownerLabel=owner?owner.name:task.eligibleWorkers?.length?'Unclaimed · '+task.eligibleWorkers.length+' eligible Sessions':'Unclaimed';
      const evidence=report?`${report.checks.filter(check=>check.result==='passed').length}/${countLabel(report.checks.length,'report check')} passed · ${report.decision}`:`${countLabel(task.acceptance.length,'acceptance criterion','acceptance criteria')} · no report`;
      graph.push({key:key('task',task.id),kind:'task',id:task.id,x,y,label:task.title,subtitle,state:task.state,width:cardWidth,height:cardHeight,phase,owner:ownerLabel,reason,evidence,report:report?.id,
        search:[task.id,task.title,task.objective,owner?.name].filter(Boolean).join(' ').toLocaleLowerCase()});
      if(!task.dependencies.length)links.push({from:key('commander',commander.id),to:key('task',task.id),kind:'command',active:task.state==='running'});
      for(const dependency of task.dependencies)links.push({from:key('task',dependency),to:key('task',task.id),kind:'dependency',active:task.state==='running'});
      if(report){graph.push({key:key('report',report.id),kind:'report',id:report.id,x:x+197,y:y+4,label:'Report',subtitle:label(report.decision),state:report.decision,width:46,height:62});links.push({from:key('task',task.id),to:key('report',report.id),kind:'report',active:report.decision==='pending'});}
    }
    for(const [depth,count] of [...rows].sort(([a],[b])=>a-b))lanes.push({depth,count,x:260+depth*440,height:count*270+38});
    graph.push({key:key('commander',commander.id),kind:'commander',id:commander.id,x:100,y:165,label:'Main Session',subtitle:mission.state==='completed'?'Mission complete':label(status(commander)),state:status(commander),width:128,height:146},
      {key:key('memory',commander.id),kind:'memory',id:commander.id,x:100,y:365,label:'Command memory',subtitle:data.lessons.filter(lesson=>lesson.worker===commander.id).length+' sourced lessons',state:'ready',width:54,height:52});
    links.push({from:key('commander',commander.id),to:key('memory',commander.id),kind:'memory',active:false});
    description.textContent=`${tasks.filter(task=>task.state==='accepted').length} / ${tasks.length} accepted · one shared plan · click a card to inspect`;
    deriveRelations();const focusedPool=pool.contains(document.activeElement)?(document.activeElement as HTMLElement).dataset.key:undefined,poolScroll=pool.scrollLeft;
    pool.replaceChildren();const children=data.workers.filter(worker=>!worker.commander);pool.hidden=!children.length;
    const selectedTask=selectedTaskId?taskLookup.get(selectedTaskId):undefined;
    for(const worker of children){
      const member=members.get(worker.id),workerState=member?.state??status(worker),claimed=member?.item?taskLookup.get(member.item):undefined;
      const owned=tasks.filter(task=>task.worker===worker.id).length,eligible=tasks.filter(task=>task.worker===null&&task.state==='queued'&&task.eligibleWorkers?.includes(worker.id)).length;
      const relation=selectedTask?.worker===worker.id?'owner':selectedTask?.worker===null&&selectedTask.state==='queued'&&selectedTask.eligibleWorkers?.includes(worker.id)?'eligible':undefined;
      const card=node('div','mission-pool-card'),words=node('span'),stateLabel=workerState==='idle'?'Idle · ready to claim':label(workerState);
      if(relation)card.dataset.relation=relation;
      const open=action('View conversation: '+worker.name,'',()=>onSelect({kind:'worker',id:worker.id}));open.className='mission-pool-worker';open.dataset.key=key('worker',worker.id);open.dataset.state=workerState;
      open.setAttribute('aria-pressed',String(selection?.kind==='worker'&&selection.id===worker.id));open.title=worker.name+' · '+stateLabel+(claimed?' · '+claimed.title:'')+` · ${owned} owned / ${eligible} eligible tasks`;open.setAttribute('aria-description',open.title);
      words.append(node('strong','',worker.name),node('small','',stateLabel+(claimed?' · '+claimed.title:'')),node('span','mission-pool-task-count',relation?label(relation)+` · ${owned} owned / ${eligible} eligible`:`${owned} owned / ${eligible} eligible`));open.append(icon('persona'),words);
      const memory=action('View memory: '+worker.name,'',()=>onSelect({kind:'memory',id:worker.id}));memory.className='mission-pool-memory';memory.dataset.key=key('memory',worker.id);memory.append(icon('memory'));card.append(open,memory);pool.append(card);
    }
    if(focusedPool)pool.querySelector<HTMLButtonElement>(`[data-key="${focusedPool}"]`)?.focus({preventScroll:true});
    pool.scrollLeft=poolScroll;
    draw();if(needsView)requestAnimationFrame(initialView);
  }
  return {element,update,focusSelection};
}
