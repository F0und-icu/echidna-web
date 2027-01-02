import type {GraphTask,Mission,MissionSnapshot,Report,WorkerView,WorkItem} from '../../shared/mission.js';
import {icon,node,readable as label,fadeInPanels} from '../dom.js';
import {workerStatus} from './session-picker.js';
import {createProgressPath,type PathStep} from './progress.js';
import {missionGraphs} from '../knowledge/navigation.js';

export type MapSelection={kind:'commander'|'worker'|'task'|'report'|'memory';id:string};
type Point={x:number;y:number};
type MapNode=Point&{kind:Exclude<MapSelection['kind'],'worker'>;id:string;key:string;label:string;subtitle:string;state:string;width:number;height:number;
  phase?:string;owner?:string;reason?:string;evidence?:string;report?:string;needsPlan?:boolean};
type Edge={from:string;to:string;kind:'command'|'dependency'|'report'|'memory';active:boolean;route?:'pending'|'chosen'};
type Lane={depth:number;count:number;x:number};
type Relation='selected'|'upstream'|'downstream'|'owned'|'eligible';
const ns='http://www.w3.org/2000/svg',cardWidth=284,cardHeight=190,firstRow=165,rowGap=248,laneGap=410;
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
const countLabel=(count:number,one:string,many=one+'s')=>count+' '+(count===1?one:many);

export function taskSignal(task:WorkItem,ready?:GraphTask,report?:Report) {
  if(task.stop)return {status:label(task.stop.kind),detail:task.stop.reason};
  if(task.state==='unknown')return {status:'Verify outcome',detail:'Inspect the Session and effects before continuing.'};
  if(task.state==='awaiting_report')return {status:'Needs reply',detail:task.blocker??'Resume this attempt to finish the report.'};
  if(task.blocker&&['queued','running'].includes(task.state))return {status:'Blocked',detail:task.blocker};
  if(ready?.selectingWorker)return {status:'Selecting context',detail:ready.selectingWorker+' · reviewing history before claim'};
  if(ready?.waitingDecision)return {status:'Awaiting decision',detail:'Choose a route from accepted findings.'};
  if(task.state==='review'&&ready?.impact) {
    const {unlocks,choices}=ready.impact;
    const impact=[unlocks.length?'Clears '+countLabel(unlocks.length,'dependency','dependencies'):'',
      choices.length?countLabel(choices.length,'route')+' to decide':''].filter(Boolean);
    if(impact.length)return {status:'In review',detail:impact.join(' · ')};
  }
  if(task.question&&task.state==='accepted'&&report?.conclusion)return {status:label(report.conclusion),detail:task.question};
  if(ready?.needsPlan)return {status:'Next step',detail:'Finding awaiting a decision'};
  if(task.question&&task.state==='running')return {status:'Exploring',detail:task.question};
}

function activityTime(worker:WorkerView) {
  return worker.activityTime?new Date(worker.activityTime).toLocaleTimeString([], {hour12:false})+' · ':'';
}
export function activityLabel(worker:WorkerView) {return activityTime(worker)+worker.activity;}

export function mapContours(id:string) {
  // Stationary contour lines frame the moving paper grid without competing with routes.
  const relief=svg('svg',{class:'mission-contours','aria-hidden':'true'}),defs=svg('defs');
  const hill=svg('path',{id,d:'M -217 -70 C -170 -156 -88 -113 -29 -144 S 48 -216 132 -165 S 147 -77 200 -4 S 228 130 144 159 S 62 120 -9 105 S -138 153 -174 103 S -264 31 -217 -70 Z'});
  defs.append(hill);relief.append(defs);
  for(const corner of [false,true]){
    const field=svg('g',{class:corner?'contour-east':'contour-west'});
    for(let i=0;i<12;i++)field.append(svg('use',{href:'#'+id,transform:`scale(${.5+i*.105}) rotate(${i*1.5})`}));
    relief.append(field);
  }
  return relief;
}

/** The graph is a view of coordinator facts; node positions and camera are presentation only. */
export function createMissionMap(onSelect:(selection:MapSelection)=>void,inspect:()=>void) {
  const element=node('section','mission-surface mission-map mission-map-v2'),bar=node('div','mission-map-bar');
  const heading=node('div','mission-map-heading'),description=node('span'),dial=node('i','mission-map-dial');
  dial.setAttribute('aria-hidden','true');heading.append(dial,node('strong','','Task graph'),description);
  const action=(name:string,text:string,run:()=>void)=>{const button=node('button','mission-button',text);button.type='button';button.title=name;button.setAttribute('aria-label',name);button.onclick=run;return button;};
  const controls=node('div','mission-map-controls'),zoom=node('div','mission-map-zoom-controls'),zoomLabel=node('output','mission-map-zoom','100%');
  zoom.setAttribute('role','group');zoom.setAttribute('aria-label','Map zoom');
  zoom.append(action('Zoom out','−',()=>zoomAt(scale/1.2)),zoomLabel,action('Zoom in','+',()=>zoomAt(scale*1.2)));
  const overview=action('Fit map','Fit',()=>fit(true)),reset=action('Reset node positions','',()=>{toggleList(false);positions.clear();draw();initialView();});
  overview.classList.add('mission-map-fit');overview.prepend(icon('expand'));reset.append(icon('refresh'));
  const browse=action('Browse tasks','',()=>toggleList(taskList.hidden));
  browse.setAttribute('aria-pressed','false');browse.append(icon('requests'),node('span','','List'));
  controls.append(browse,zoom,overview,reset);
  const explore=node('div','mission-map-explore'),searchBox=node('label','mission-map-search'),search=node('input'),searchCount=node('output','mission-map-search-count');
  search.type='search';search.placeholder='Find a task…';search.setAttribute('aria-label','Search tasks');search.autocomplete='off';
  searchCount.setAttribute('aria-live','polite');searchBox.append(icon('search'),search,searchCount);
  const nextMatch=action('Next matching task','Next ↵',()=>focusMatch()),activeFocus=action('Focus active tasks','Active',()=>focusActive()),selectionFocus=action('Focus selection','Selection',()=>focusSelection());
  activeFocus.prepend(icon('locate'));selectionFocus.prepend(icon('pin'));
  explore.append(searchBox,nextMatch,activeFocus,selectionFocus);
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
  const taskList=node('div','mission-task-list');
  taskList.hidden=true;taskList.setAttribute('role','group');taskList.setAttribute('aria-label','Task list');
  const defs=svg('defs'),pattern=svg('pattern',{id:'mission-grid',width:24,height:24,patternUnits:'userSpaceOnUse'});
  pattern.append(svg('circle',{cx:1,cy:1,r:1,fill:'#799e924f'}));defs.append(pattern);
  const marker=svg('marker',{id:'mission-arrow',viewBox:'0 0 10 10',refX:9,refY:5,markerUnits:'userSpaceOnUse',markerWidth:14,markerHeight:14,orient:'auto-start-reverse'});
  marker.append(svg('path',{d:'M 1 1 L 9 5 L 1 9',fill:'none',stroke:'context-stroke','stroke-width':1.6}));defs.append(marker);
  const fork=svg('marker',{id:'mission-fork',viewBox:'0 0 16 16',refX:13,refY:8,markerUnits:'userSpaceOnUse',markerWidth:20,markerHeight:20,orient:'auto'});
  fork.append(svg('path',{d:'M 1 8 8 1 15 8 8 15 Z',fill:'#fffaf0',stroke:'context-stroke','stroke-width':1.6}));defs.append(fork);
  const world=svg('g',{class:'mission-world'}),grid=svg('rect',{x:-10000,y:-10000,width:200000,height:200000,fill:'url(#mission-grid)'});
  const territories=svg('g',{class:'mission-territories'}),edges=svg('g',{class:'mission-edges',id:'mission-routes'}),nodes=svg('g',{class:'mission-nodes'});
  // Keep a finger-sized target at overview zoom without widening the drawn routes.
  const targets=svg('g',{'aria-hidden':'true',fill:'none',stroke:'transparent','stroke-width':24,cursor:'pointer'});
  world.append(grid,territories,targets,edges,nodes);canvas.append(defs,mapContours('mission-contour'),world);
  const mini=svg('svg',{class:'mission-minimap','aria-label':'Map overview. Click or drag to pan.',role:'img'}),miniNodes=svg('g'),viewport=svg('rect',{class:'mission-map-window'});
  mini.append(svg('use',{href:'#mission-routes'}),miniNodes,viewport);stage.append(canvas,mini,taskList);
  const footer=node('div','mission-map-footer'),context=node('span','mission-map-context'),help=node('span','mission-map-help','M toggle size · 0 fit · F active');
  const pathFocus=action('Fit selected task path','Fit path',()=>fitPath()),showDetails=action('Inspect selection','Inspect',inspect);
  pathFocus.prepend(icon('path'));showDetails.prepend(icon('requests'));
  const trail=createProgressPath(element,id=>{
    onSelect({kind:'task',id});focusSelection();
    nodes.querySelector<SVGGElement>(`[data-task="${CSS.escape(id)}"]`)!.focus({preventScroll:true});
  });
  explore.append(trail.button);
  context.setAttribute('aria-live','polite');footer.append(context,help,pathFocus,showDetails);
  bar.append(heading,explore,controls);element.append(bar,filters,progress,pool,stage,footer,trail.panel);
  let missionId='',graph:MapNode[]=[],links:Edge[]=[],lanes:Lane[]=[],selection:MapSelection|null=null,tasks:WorkItem[]=[],selectedTaskId:string|undefined;
  let scale=1,pan={x:0,y:0},bounds={x:0,y:0,width:1000,height:600},needsView=true,viewMode:'auto'|'manual'|'overview'='auto';
  let relations=new Map<string,Relation>(),relatedKeys=new Set<string>(),matches:MapNode[]=[];
  const positions=new Map<string,Point>();
  let taskLookup=new Map<string,WorkItem>();
  let verified=new Set<string>(),endpoints=new Set<string>();
  function point(item:MapNode){return positions.get(item.key)??item;}
  let travel:Animation|undefined,lastWidth=0,lastHeight=0;
  function transform(animate=false){
    const start=animate&&!matchMedia('(prefers-reduced-motion: reduce)').matches?world.getCTM():null;
    lastWidth=stage.clientWidth;lastHeight=stage.clientHeight;
    travel?.cancel();
    world.setAttribute('transform',`translate(${pan.x} ${pan.y}) scale(${scale})`);
    const zoomText=Math.round(scale*100)+'%';
    canvas.classList.toggle('is-distant',scale<.68);
    canvas.classList.toggle('is-small',scale<.51);
    canvas.classList.toggle('is-index',scale<.295);
    mini.classList.toggle('is-covered',pan.x+bounds.x*scale>=0&&pan.y+bounds.y*scale>=0&&
      pan.x+(bounds.x+bounds.width)*scale<=lastWidth&&pan.y+(bounds.y+bounds.height)*scale<=lastHeight);
    if(zoomLabel.textContent!==zoomText)zoomLabel.textContent=zoomText;
    viewport.setAttribute('x',String(-pan.x/scale));
    viewport.setAttribute('y',String(-pan.y/scale));
    viewport.setAttribute('width',String(lastWidth/scale));
    viewport.setAttribute('height',String(lastHeight/scale));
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
    if(!taskList.hidden)toggleList(false);
    const anchor=origin??{x:stage.clientWidth/2,y:stage.clientHeight/2};
    viewMode='manual';next=Math.max(.04,Math.min(2.5,next));
    pan={x:anchor.x-(anchor.x-pan.x)*next/scale,y:anchor.y-(anchor.y-pan.y)*next/scale};scale=next;transform(!origin);
  }
  function overviewScale(area=bounds){return Math.min(1.05,(stage.clientWidth-16)/area.width,(stage.clientHeight-12)/area.height);}
  function fit(animate=false,area=bounds){
    if(animate&&!taskList.hidden)toggleList(false);
    if(!stage.clientWidth||!stage.clientHeight)return;
    scale=Math.max(.01,overviewScale(area));pan={x:(stage.clientWidth-area.width*scale)/2-area.x*scale,y:(stage.clientHeight-area.height*scale)/2-area.y*scale};
    needsView=false;viewMode=area===bounds?'overview':'manual';transform(animate);
  }
  function fitPath(){
    filter='all';search.value='';matchIndex=-1;highlight();
    fit(true,extent(graph.filter(item=>item.kind!=='commander'&&relatedKeys.has(item.key))));
  }
  function center(item:MapNode,manual=true){
    if(manual&&!taskList.hidden)toggleList(false);
    if(manual&&element.closest('.is-compact'))element.scrollIntoView({block:'nearest',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
    if(!stage.clientWidth||!stage.clientHeight)return;
    // Allow space around the selected card on short laptop screens.
    const p=point(item),fitCard=Math.min((stage.clientWidth-48)/(cardWidth+40),stage.clientHeight/(cardHeight+48));
    scale=Math.min(1,Math.max(.65,fitCard));
    // Show the lane heading above the first row when there is room for both.
    const heading=p.y===firstRow&&item.kind==='task'&&stage.clientHeight>=264*scale?24*scale:0;
    pan={x:stage.clientWidth/2-p.x*scale,y:stage.clientHeight/2-p.y*scale+heading};
    needsView=false;viewMode=manual?'manual':'auto';transform(manual);
  }
  function activeNode(){return graph.find(item=>item.kind==='task'&&item.phase==='running')??graph.find(item=>item.kind==='task'&&item.phase==='review')
    ??graph.find(item=>item.needsPlan)??graph.find(item=>item.kind==='task'&&item.phase==='ready')
    ??graph.find(item=>item.phase==='attention')??graph.find(item=>endpoints.has(item.id))??graph.find(item=>item.kind==='task')??graph.find(item=>item.kind==='commander');}
  function initialView(){
    if(!graph.length||!stage.clientWidth||!stage.clientHeight)return;
    if(overviewScale()>=.32){fit();viewMode='auto';}
    else center(selection?.kind==='task'?selectionNode()!:activeNode()!,false);
  }
  function focusActive(){const target=activeNode();if(target){filter='all';search.value='';matchIndex=-1;highlight();onSelect({kind:target.kind,id:target.id});center(target);}}
  function selectionNode(){return selection?.kind==='worker'?graph.find(item=>item.kind==='task'&&relations.get(item.id)==='owned')??graph.find(item=>item.kind==='task'&&relations.get(item.id)==='eligible')
    :graph.find(item=>item.kind===selection?.kind&&item.id===selection.id)??(selectedTaskId?graph.find(item=>item.kind==='task'&&item.id===selectedTaskId):undefined);}
  function focusSelection(){const target=selectionNode();if(target){filter='all';search.value='';matchIndex=-1;highlight();center(target);}}
  function focusMatch(backwards=false){
    if(!matches.length)return;
    matchIndex=backwards?(matchIndex<=0?matches.length-1:matchIndex-1):(matchIndex+1)%matches.length;
    const target=matches[matchIndex];
    filter='all';highlight();
    onSelect({kind:'task',id:target.id});center(target);
  }
  search.oninput=()=>{matchIndex=-1;highlight();};
  search.onkeydown=event=>{
    if(event.isComposing||event.keyCode===229)return;
    if(event.key==='Enter'){event.preventDefault();focusMatch(event.shiftKey);}
    if(event.key==='Escape'&&search.value)event.stopPropagation();
  };
  new ResizeObserver(()=>{
    const w=stage.clientWidth,h=stage.clientHeight;
    if(!w||!h)return;
    if(needsView||viewMode==='auto')initialView();
    else if(viewMode==='overview')fit();
    else {
      // Keep the same world point centered when the sidebar or inspector changes width.
      pan.x+=(w-lastWidth)/2;pan.y+=(h-lastHeight)/2;transform();
    }
  }).observe(stage);

  function deriveRelations(){
    relations=new Map();relatedKeys=new Set();
    const selectedTask=selectedTaskId;
    if(selectedTask){
      const children=new Map<string,string[]>();
      for(const task of tasks)for(const id of task.dependencies)children.set(id,[...(children.get(id)??[]),task.id]);
      const walk=(ids:string[],relation:'upstream'|'downstream')=>{const pending=[...ids];while(pending.length){const id=pending.pop()!;if(relations.has(id))continue;relations.set(id,relation);pending.push(...(relation==='upstream'?taskLookup.get(id)!.dependencies:children.get(id)??[]));}};
      walk(taskLookup.get(selectedTask)!.dependencies,'upstream');walk(children.get(selectedTask)??[],'downstream');relations.set(selectedTask,'selected');
      const upstream=[...relations.values()].filter(value=>value==='upstream').length,downstream=[...relations.values()].filter(value=>value==='downstream').length;
      context.textContent=`Task path · ${countLabel(upstream,'prerequisite')} · ${countLabel(downstream,'dependant')}`;
    }else if(selection?.kind==='worker'){
      for(const task of tasks){if(task.worker===selection.id)relations.set(task.id,'owned');else if(task.worker===null&&task.state==='queued'&&task.eligibleWorkers?.includes(selection.id))relations.set(task.id,'eligible');}
      context.textContent=`Session work · ${[...relations.values()].filter(value=>value==='owned').length} owned · ${[...relations.values()].filter(value=>value==='eligible').length} eligible`;
    }else context.textContent=`${countLabel(tasks.length,'task')} · ${countLabel(links.filter(edge=>edge.kind==='dependency').length,'dependency link')} · read only`;
    for(const item of graph)if(item.kind==='task'&&relations.has(item.id)){relatedKeys.add(item.key);if(item.report)relatedKeys.add(key('report',item.report));}
    if(selectedTask)for(const item of graph)if(item.kind==='commander')relatedKeys.add(item.key);
    selectionFocus.disabled=!selectionNode();
    pathFocus.hidden=!selectedTask;
    showDetails.hidden=!selection||selection.kind==='memory';
  }
  function drawTask(item:MapNode,group:SVGGElement){
    const glyph:Record<string,string>={
      done:'M-5 0 -1 4 6 -4',running:'M-4 -5 5 0 -4 5 Z',review:'M-4 -5 H4 V5 H-4Z M-2 -2H2 M-2 1H1',
      ready:'M-5 0H5 M1 -4 5 0 1 4',waiting:'M0 -5V0L4 2',attention:'M0 -5V1 M0 4V5',cancelled:'M-4 -4 4 4 M4 -4 -4 4'
    };
    group.append(svg('rect',{x:-cardWidth/2,y:-cardHeight/2,width:cardWidth,height:cardHeight,rx:16,class:'mission-node-shape mission-task-card'}),
      svg('circle',{cx:-115,cy:-69,r:11,class:'mission-task-status-dot'}),
      svg('path',{d:glyph[item.phase!],transform:'translate(-115 -69)',class:'mission-task-icon'}),
      caption(-96,-64,item.subtitle,'mission-task-status'),caption(123,-64,'','mission-task-relation'));
    const titleBox=svg('foreignObject',{class:'mission-task-heading',x:-124,y:-48,width:248,height:65});
    titleBox.append(node('div','mission-task-title',item.label));group.append(titleBox);
    const owner=svg('foreignObject',{x:-124,y:18,width:248,height:42}),info=node('div','mission-task-info');
    const person=node('div','mission-task-owner',item.owner);person.prepend(icon('persona'));
    info.append(person,node('div','mission-task-reason',item.reason));owner.append(info);group.append(owner);
    const foot=svg('foreignObject',{class:'mission-task-foot',x:-105,y:68,width:230,height:23});
    foot.append(node('div','mission-task-evidence',item.evidence));
    group.append(svg('path',{d:'M -124 62 H 124',class:'mission-task-rule'}),
      svg('path',{d:item.state==='accepted'?'M-124 73h11v11h-11z M-121 78l2 2 4-5':'M-124 74h11 M-124 78h11 M-124 82h7',class:'mission-check-icon'}),
      foot);
  }
  function toggleList(open:boolean){
    const wasOpen=!taskList.hidden;
    if(open===wasOpen)return;
    taskList.hidden=!open;
    browse.setAttribute('aria-pressed',String(open));
    if(open)buildTaskList();else {taskList.replaceChildren();fadeInPanels(stage);}
    highlight();
  }
  element.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&!taskList.hidden&&!event.isComposing){
      event.stopPropagation();event.preventDefault();toggleList(false);browse.focus();
    }
  });
  const emptyList=node('p','panel-hint');
  function buildTaskList(){
    const focus=taskList.contains(document.activeElement)?(document.activeElement as HTMLElement).dataset.task:undefined;
    const rows=graph.filter(item=>item.kind==='task').map((item,index)=>{
      const row=node('button','mission-task-row'),words=node('span','mission-row-label');
      row.type='button';row.dataset.task=item.id;row.dataset.phase=item.phase;
      words.append(node('strong','',item.label),node('small','',item.owner));
      row.append(node('span','mission-row-index',String(index+1)),words,node('span','mission-row-state',item.subtitle),icon('locate'));
      row.onclick=()=>{
        onSelect({kind:'task',id:item.id});center(item);
        nodes.querySelector<SVGGElement>(`[data-task="${CSS.escape(item.id)}"]`)!.focus({preventScroll:true});
      };
      return row;
    });
    emptyList.textContent=tasks.length?'No matching tasks.':'No tasks in this mission yet.';
    taskList.replaceChildren(...rows,emptyList);
    if(focus)rows.find(row=>row.dataset.task===focus)?.focus({preventScroll:true});
  }
  function highlight(){
    const query=search.value.trim().toLocaleLowerCase();
    matches=query?graph.filter(item=>{
      if(item.kind!=='task'||(!taskList.hidden&&filter!=='all'&&filter!==item.phase))return false;
      const task=taskLookup.get(item.id)!;
      return [task.id,task.title,task.objective,task.question,task.decisions?.at(-1)?.reason,task.worker?item.owner:''].join(' ').toLocaleLowerCase().includes(query);
    }):[];
    if(matchIndex>=matches.length)matchIndex=-1;
    searchCount.textContent=query?(matchIndex>=0?`${Math.min(matchIndex+1,matches.length)} / ${matches.length}`:`${matches.length} matches`):'';nextMatch.disabled=!matches.length;
    const matchIds=new Set(matches.map(item=>item.id));
    for(const [state,choice] of filterButtons)choice.setAttribute('aria-pressed',String(filter===state));
    let rowIndex=0,anyVisible=false;
    for(const [index,item] of graph.entries())if(item.kind==='task'){
      const group=nodes.children[index];
      const dimmed=(filter!=='all'&&item.phase!==filter)||(!!query&&!matchIds.has(item.id));
      if(!taskList.hidden){
        const row=taskList.children[rowIndex++] as HTMLButtonElement;
        row.hidden=dimmed;
        row.setAttribute('aria-pressed',String(selectedTaskId===item.id));
        anyVisible||=!dimmed;
      }
      group.classList.toggle('is-dimmed',dimmed);
      group.classList.toggle('is-search-match',matchIds.has(item.id));
    }
    if(!taskList.hidden)emptyList.hidden=anyVisible;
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
    // A merge can skip a lane. Cross the gap between rows, then turn in
    // the space between the last report label and the destination card.
    if(edge.kind==='dependency'&&b.x-a.x>laneGap&&!positions.has(from.key)&&!positions.has(to.key)){
      const side=row||1,bridge=a.y+side*rowGap/2,entry=b.y+(row?-row:side)*(to.height/2-12);
      return `M ${start} ${a.y+side*(from.height/2-8)} Q ${start+22} ${bridge} ${start+58} ${bridge} H ${end-38} C ${end-12} ${bridge} ${end-28} ${entry} ${end} ${entry}`;
    }
    const entry=edge.kind==='dependency'&&from.report&&!row?b.y-to.height/3:b.y-row*to.height/4;
    const bend=direction*Math.abs(end-start)*.45;
    return `M ${start} ${exit} C ${start+bend} ${exit} ${end-bend} ${entry} ${end} ${entry}`;
  }
  function markSelection(){
    const hasRelation=selection?.kind==='task'||selection?.kind==='report'||selection?.kind==='worker';
    links.forEach((edge,i)=>{
      const related=hasRelation&&relatedKeys.has(edge.from)&&relatedKeys.has(edge.to);
      const path=edges.children[i];
      path.setAttribute('data-related',String(related));path.classList.toggle('is-muted',hasRelation&&!related);
    });
    graph.forEach((item,i)=>{
      const group=nodes.children[i],selected=selection?.kind===item.kind&&selection.id===item.id;
      const relation=relations.get(item.id);
      group.setAttribute('aria-pressed',String(selected));
      group.classList.toggle('is-muted',hasRelation&&!relatedKeys.has(item.key));
      if(relation)group.setAttribute('data-relation',relation);else group.removeAttribute('data-relation');
      if(item.kind==='task')group.querySelector('.mission-task-relation')!.textContent=relation?label(relation):
        endpoints.has(item.id)?'Verifies goal':item.needsPlan?'To decide':'';
      miniNodes.children[i].classList.toggle('is-selected',selected);
    });
    highlight();
  }
  function draw(entering?:Set<string>){
    const focused=nodes.contains(document.activeElement)?(document.activeElement as SVGGElement).dataset.key:undefined;
    territories.replaceChildren();targets.replaceChildren();edges.replaceChildren();nodes.replaceChildren();miniNodes.replaceChildren();
    lookup.clear();
    for(const item of graph)lookup.set(item.key,item);
    progress.replaceChildren();const totals:string[]=[];
    for(const [state,choice] of filterButtons){const count=graph.filter(item=>item.kind==='task'&&(state==='all'||item.phase===state)).length;choice.querySelector('small')!.textContent=String(count);
      if(state!=='all'&&count){const segment=node('span');segment.dataset.phase=state;segment.style.flexGrow=String(count);progress.append(segment);totals.push(count+' '+(state==='done'?'accepted':state));}}
    progress.setAttribute('aria-label','Task counts: '+(totals.join(', ')||'no tasks'));
    for(const lane of lanes){
      const group=svg('g',{'data-depth':lane.depth});
      group.append(svg('path',{d:`M${lane.x} 46 h284`}),
        caption(lane.x,32,lane.depth===0?'START':'DEPENDENCY '+lane.depth,'mission-lane-label'),
        caption(lane.x+284,32,countLabel(lane.count,'task'),'mission-lane-count'));
      territories.append(group);
    }
    for(const edge of links){
      const d=connection(edge),path=svg('path',{d,'data-kind':edge.kind,'data-active':String(edge.active),'data-from':edge.from,'data-to':edge.to});
      if((edge.kind==='dependency'||edge.kind==='command')&&verified.has(lookup.get(edge.to)!.id))path.dataset.verified='true';
      if(edge.kind!=='memory')path.setAttribute('marker-end',edge.route?'url(#mission-fork)':'url(#mission-arrow)');
      if(edge.route) {
        const target=lookup.get(edge.to)!,title=svg('title');
        title.textContent=(edge.route==='pending'?'Awaiting decision':'Route decision')+' · '+target.label;
        path.append(title);path.dataset.route=edge.route;path.setAttribute('role','button');path.setAttribute('tabindex','0');
        path.setAttribute('aria-label',title.textContent);
        const hit=svg('path',{d,'data-edge':edges.childElementCount,'vector-effect':'non-scaling-stroke'});
        targets.append(hit);
        path.onpointerdown=hit.onpointerdown=event=>event.stopPropagation();
        path.onclick=hit.onclick=()=>onSelect(target);
        path.onkeydown=event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();onSelect(target);}};
      }
      edges.append(path);
    }
    let ordinal=0;
    for(const item of graph){
      const p=point(item),group=svg('g',{transform:`translate(${p.x} ${p.y})`,class:'mission-map-node'+(item.kind==='task'?' mission-task':''),tabindex:0,role:'button',
        'aria-label':[item.kind+': '+item.label,item.subtitle,item.owner,item.reason,item.evidence].filter(Boolean).join(' · '),'data-kind':item.kind,'data-state':item.state,'data-key':item.key});
      if(item.kind==='task')group.dataset.task=item.id;if(item.phase)group.dataset.phase=item.phase;
      if(verified.has(item.id))group.dataset.verified=endpoints.has(item.id)?'direct':'upstream';
      if(entering?.has(item.id)&&item.kind==='task')group.classList.add('is-new');
      const title=svg('title');title.textContent=[item.label,item.subtitle,item.owner,item.reason,item.evidence].filter(Boolean).join('\n');group.append(title);
      if(item.kind==='task'){
        drawTask(item,group);
        group.append(caption(0,30,String(++ordinal),'mission-task-index'));
      }
      else{
        group.append(svg('circle',{r:item.width/2+10,fill:'transparent',class:'mission-node-hit'}));
        if(item.kind==='commander'){
          group.append(svg('circle',{r:82,class:'mission-command-orbit'}),svg('circle',{r:71,class:'mission-command-rose'}),
            svg('circle',{r:59,class:'mission-node-shape'}),svg('circle',{r:51,class:'mission-command-rim'}),
            svg('path',{d:'M0 -87 5 -69 0 -72 -5 -69Z M0 82 4 70 0 71 -4 70Z M82 0 70 4 71 0 70 -4Z M-82 0 -70 4 -71 0 -70 -4Z',class:'mission-command-needle'}));
        }
        if(item.kind==='report')group.append(svg('rect',{x:-24,y:-28,width:48,height:56,rx:11,class:'mission-node-shape'}));
        if(item.kind==='memory')group.append(svg('path',{class:'mission-node-shape',d:'M -27 -6 L 0 -20 L 27 -6 L 0 8 Z M -27 3 L 0 17 L 27 3 M -27 12 L 0 26 L 27 12'}));
        const glyph=item.kind==='commander'?'M-16 23V-21C-4-30 8-12 21-21V6C7 15-4-3-16 6':item.kind==='report'?'M-9 -15H4L11 -8V15H-11V-15Z M4 -15V-8H11 M-6 -2H5 M-6 4H5 M-6 10H0':'';
        if(glyph)group.append(svg('path',{d:glyph,class:'mission-node-glyph'}));
        const y=item.height/2+(item.kind==='commander'?34:19);lines(item.label,25,2).forEach((line,index)=>group.append(caption(0,y+index*19,line,'mission-node-label')));
        group.append(caption(0,y+lines(item.label,25,2).length*19+1,item.subtitle,'mission-node-subtitle'));
      }
      const trace=(active:boolean)=>links.forEach((edge,i)=>{
        if(edge.from===item.key||edge.to===item.key)edges.children[i].classList.toggle('is-traced',active);
      });
      group.onpointerenter=()=>trace(true);group.onpointerleave=()=>trace(false);
      group.onkeydown=event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();onSelect(item);}};nodes.append(group);
      const marker=svg(item.kind==='task'?'rect':'circle',item.kind==='task'?{x:-100,y:-54,width:200,height:108,rx:15}:{r:item.kind==='commander'?54:26});
      marker.dataset.state=item.state;marker.setAttribute('transform',group.getAttribute('transform')!);miniNodes.append(marker);
    }
    if(!taskList.hidden)buildTaskList();
    markSelection();updateBounds();
    if(focused)nodes.querySelector<SVGGElement>(`[data-key="${CSS.escape(focused)}"]`)?.focus({preventScroll:true});
  }
  function extent(items:MapNode[]){
    const left=Math.min(...items.map(item=>point(item).x-item.width/2))-24,top=Math.min(...items.map(item=>point(item).y-item.height/2))-24;
    const right=Math.max(...items.map(item=>point(item).x+item.width/2))+24;
    const bottom=Math.max(...items.map(item=>point(item).y+item.height/2+(item.kind==='task'?0:65)))+24;
    return {x:left,y:top,width:right-left,height:bottom-top};
  }
  function updateBounds(){
    bounds=extent(graph);
    if(lanes.length&&bounds.y>0){bounds.height+=bounds.y;bounds.y=0;}
    mini.setAttribute('viewBox',`${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}`);
  }
  let drag:{pointer:number;start:Point;origin:Point;item?:MapNode;moved:boolean}|null=null;
  const touches=new Map<number,Point>();
  function pinch(box:DOMRect){
    const [a,b]=touches.values();
    return {x:(a.x+b.x)/2-box.left,y:(a.y+b.y)/2-box.top,distance:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y))};
  }
  canvas.onpointerdown=event=>{
    if(event.pointerType==='touch'){
      touches.set(event.pointerId,{x:event.clientX,y:event.clientY});
      if(touches.size>1){canvas.setPointerCapture(event.pointerId);drag=null;return;}
    }
    if(event.button!==0||drag)return;
    const target=(event.target as Element).closest<SVGGElement>('.mission-map-node'),item=graph.find(item=>item.key===target?.dataset.key);
    takeOver();
    drag={pointer:event.pointerId,start:{x:event.clientX,y:event.clientY},origin:item?{...point(item)}:{...pan},item,moved:false};canvas.setPointerCapture(event.pointerId);
  };
  canvas.onpointermove=event=>{
    if(touches.has(event.pointerId)){
      const point={x:event.clientX,y:event.clientY};
      if(touches.size===2){
        const box=canvas.getBoundingClientRect(),before=pinch(box);
        touches.set(event.pointerId,point);
        const after=pinch(box);
        pan.x+=after.x-before.x;pan.y+=after.y-before.y;
        zoomAt(scale*after.distance/before.distance,after);return;
      }
      touches.set(event.pointerId,point);
    }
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
      if(edge.from!==id&&edge.to!==id)return;
      const d=connection(edge);edges.children[i].setAttribute('d',d);
      if(edge.route)targets.querySelector('[data-edge="'+i+'"]')!.setAttribute('d',d);
    });
  };
  canvas.onpointerup=canvas.onpointercancel=event=>{
    touches.delete(event.pointerId);
    if(!drag||drag.pointer!==event.pointerId)return;
    const end=drag;drag=null;canvas.releasePointerCapture(event.pointerId);
    if(end.item&&end.moved){updateBounds();transform();}
    else if(end.item&&event.type==='pointerup')onSelect(end.item);
  };
  canvas.addEventListener('wheel',event=>{event.preventDefault();takeOver();const rect=canvas.getBoundingClientRect();zoomAt(scale*Math.exp(-event.deltaY*.0015),{x:event.clientX-rect.left,y:event.clientY-rect.top});},{passive:false});
  canvas.onkeydown=event=>{
    if(event.ctrlKey||event.metaKey||event.altKey)return;
    if(event.key.toLowerCase()==='p'&&!pathFocus.hidden){event.preventDefault();fitPath();}
    if(event.key==='/'){event.preventDefault();search.focus();search.select();}
    if(event.key==='0'){event.preventDefault();fit(true);}if(event.key.toLowerCase()==='f'){event.preventDefault();focusActive();}
    if(event.key==='+'||event.key==='='){event.preventDefault();zoomAt(scale*1.2);}if(event.key==='-'){event.preventDefault();zoomAt(scale/1.2);}
    const directions:Record<string,Point>={ArrowLeft:{x:40,y:0},ArrowRight:{x:-40,y:0},ArrowUp:{x:0,y:40},ArrowDown:{x:0,y:-40}};
    if(directions[event.key]){event.preventDefault();takeOver();viewMode='manual';pan.x+=directions[event.key].x;pan.y+=directions[event.key].y;transform();}
  };
  // A tap recenters. Dragging the viewport keeps the grabbed world point under the pointer.
  function miniPoint(event:PointerEvent){
    return new DOMPoint(event.clientX,event.clientY).matrixTransform(mini.getScreenCTM()!.inverse());
  }
  let miniDrag:{pointer:number;start:Point;origin:Point;moved:boolean}|null=null;
  mini.onpointerdown=event=>{
    if(event.button!==0||miniDrag)return;
    takeOver();mini.setPointerCapture(event.pointerId);
    miniDrag={pointer:event.pointerId,start:miniPoint(event),origin:{...pan},moved:false};
  };
  mini.onpointermove=event=>{
    if(!miniDrag||event.pointerId!==miniDrag.pointer)return;
    const p=miniPoint(event);
    viewMode='manual';miniDrag.moved=true;
    pan={x:miniDrag.origin.x-(p.x-miniDrag.start.x)*scale,y:miniDrag.origin.y-(p.y-miniDrag.start.y)*scale};
    transform();
  };
  mini.onpointerup=mini.onpointercancel=event=>{
    if(!miniDrag||event.pointerId!==miniDrag.pointer)return;
    if(!miniDrag.moved&&event.type==='pointerup'){
      const p=miniPoint(event);viewMode='manual';
      pan={x:stage.clientWidth/2-p.x*scale,y:stage.clientHeight/2-p.y*scale};transform(true);
    }
    miniDrag=null;
  };

  let graphRevision='',poolRevision='',selectionRevision='';
  function update(data:MissionSnapshot,mission:Mission,selected:MapSelection|null){
    if(missionId!==mission.id) {
      element.querySelector('.mission-graphs')?.remove();
      element.prepend(missionGraphs(mission.id,'tasks'));
      missionId=mission.id;drag=miniDrag=null;touches.clear();toggleList(false);positions.clear();
      needsView=true;viewMode='auto';search.value='';matchIndex=-1;filter='all';
    }
    const wasEmpty=!tasks.length;
    selection=selected;graph=[];links=[];lanes=[];tasks=data.items.filter(task=>task.mission===mission.id);
    selectedTaskId=selection?.kind==='task'?selection.id:selection?.kind==='report'?data.attempts.find(attempt=>attempt.report===selection!.id)?.item:undefined;
    taskLookup=new Map(tasks.map(task=>[task.id,task]));
    const ranks=new Map<string,number>(),workers=new Map(data.workers.map(worker=>[worker.id,worker]));
    const readiness=new Map(data.graph.tasks.map(task=>[task.item,task])),members=new Map(data.graph.workers.map(worker=>[worker.worker,worker]));
    const attempts=new Map(data.attempts.map(attempt=>[attempt.item,attempt])),reports=new Map(data.reports.map(report=>[report.id,report]));
    // Graph admission owns cycle/reference validation; the view resolves order-independent depth.
    function rank(id:string):number{if(ranks.has(id))return ranks.get(id)!;const value=Math.max(0,...taskLookup.get(id)!.dependencies.map(dependency=>rank(dependency)+1));ranks.set(id,value);return value;}
    const commander=workers.get(mission.commander)!,status=workerStatus(commander);
    const waking=new Map(data.graph.workers.filter(worker=>worker.state==='waking').map(worker=>[worker.item,worker]));
    const rows=new Map<number,{taken:Set<number>;next:number}>(),placed=new Map<string,number>();
    const ownedCounts=new Map<string,number>(),eligibleCounts=new Map<string,number>();
    const paths=data.graph.paths.filter(p=>p.mission===mission.id);
    verified=new Set(paths.flatMap(p=>p.items));endpoints=new Set(paths.flatMap(p=>p.ends));
    const steps:PathStep[]=[];
    for(const task of tasks){
      if(task.worker!==null)ownedCounts.set(task.worker,(ownedCounts.get(task.worker)??0)+1);
      else if(task.state==='queued')for(const id of task.eligibleWorkers??[])eligibleCounts.set(id,(eligibleCounts.get(id)??0)+1);
      const depth=rank(task.id),lane=rows.get(depth)??{taken:new Set<number>(),next:0};
      const parent=task.dependencies.find(id=>ranks.get(id)===depth-1);
      // Prefer the parent's row, then the first free row. Each occupied
      // slot is passed only once even when many siblings share a parent.
      const preferred=parent?placed.get(parent):undefined;
      const row=preferred!==undefined&&!lane.taken.has(preferred)?preferred:lane.next;
      lane.taken.add(row);
      while(lane.taken.has(lane.next))lane.next++;
      rows.set(depth,lane);placed.set(task.id,row);
      const x=400+depth*laneGap,y=firstRow+row*rowGap,attempt=attempts.get(task.id),report=attempt?.report?reports.get(attempt.report):undefined;
      const ready=readiness.get(task.id),owner=task.worker?workers.get(task.worker):undefined,wake=waking.get(task.id);
      const phase=task.state==='queued'?(ready?.ready&&!wake?'ready':'waiting'):task.state==='running'?'running':['review','awaiting_report'].includes(task.state)?'review':
        task.stop?.kind==='blocked'||['failed','unknown'].includes(task.state)?'attention':task.state==='accepted'?'done':'cancelled';
      const signal=taskSignal(task,ready,report);
      const subtitle=signal?.status??(wake?'Wake pending':ready?.ready?(task.eligibleWorkers?'Ready to claim':'Ready to dispatch'):task.state==='queued'&&!task.dispatched?'Draft':task.state==='queued'&&ready?'Waiting':label(task.state));
      const finding=task.state==='accepted'?report!.summary:undefined;
      const reason=task.stop?.reason??finding??signal?.detail??task.question??(wake?'Waking '+workers.get(wake.worker)!.name+' · claim pending':ready?.ready?'Dependencies accepted · available':ready?.reason??label(task.state));
      const ownerLabel=owner?owner.name:task.eligibleWorkers?.length?'Unclaimed · '+task.eligibleWorkers.length+' eligible Sessions':'Unclaimed';
      steps.push({task,depth,status:subtitle,finding,needsPlan:ready?.needsPlan});
      const evidence=report?`${report.checks.filter(check=>check.result==='passed').length}/${countLabel(report.checks.length,'report check')} passed · ${report.decision}`:`${countLabel(task.acceptance.length,'acceptance criterion','acceptance criteria')} · no report`;
      graph.push({key:key('task',task.id),kind:'task',id:task.id,x,y,label:task.title,subtitle,state:task.state,width:cardWidth,height:cardHeight,phase,owner:ownerLabel,reason,evidence,report:report?.id,needsPlan:ready?.needsPlan});
      if(!task.dependencies.length)links.push({from:key('commander',commander.id),to:key('task',task.id),kind:'command',active:task.state==='running'});
      for(const dependency of task.dependencies){
        const source=attempts.get(dependency)?.report;
        links.push({from:key('task',dependency),to:key('task',task.id),kind:'dependency',active:task.state==='running',
          route:ready?.waitingDecision?.includes(dependency)?'pending':source&&task.decisions?.at(-1)?.reports.includes(source)?'chosen':undefined});
      }
      if(report){graph.push({key:key('report',report.id),kind:'report',id:report.id,x:x+197,y:y+4,label:'Report',subtitle:label(report.decision),state:report.decision,width:46,height:62});links.push({from:key('task',task.id),to:key('report',report.id),kind:'report',active:false});}
    }
    for(const [depth,lane] of [...rows].sort(([a],[b])=>a-b))lanes.push({depth,count:lane.taken.size,x:258+depth*laneGap});
    graph.push({key:key('commander',commander.id),kind:'commander',id:commander.id,x:100,y:165,label:'Main Session',subtitle:mission.unmet_criteria?.length?'Closed with unmet criteria':mission.state==='completed'?'Mission complete':label(status),state:status,width:128,height:146},
      {key:key('memory',commander.id),kind:'memory',id:commander.id,x:100,y:365,label:'Command memory',subtitle:data.lessons.filter(lesson=>lesson.worker===commander.id).length+' sourced lessons',state:'ready',width:54,height:52});
    links.push({from:key('commander',commander.id),to:key('memory',commander.id),kind:'memory',active:false});
    // Conversation events need no new SVG tree or restarted route animations.
    const revision=JSON.stringify([missionId,mission.state,graph,links,paths]);
    const focus=JSON.stringify([selection?.kind,selection?.id,selectedTaskId,
      selection?.kind==='worker'?tasks.map(task=>[task.worker,task.eligibleWorkers]):null]);
    if(revision!==graphRevision||focus!==selectionRevision){
      deriveRelations();
      if(revision!==graphRevision){
        const accepted=tasks.filter(task=>task.state==='accepted').length;
        description.textContent=`${accepted} / ${tasks.length} accepted`;
        dial.style.setProperty('--progress',(tasks.length?accepted/tasks.length:0)+'turn');
        graphRevision=revision;
        trail.update(mission,steps,paths);
        const entering=new Set(tasks.filter(task=>!needsView&&!lookup.has(key('task',task.id))).map(task=>task.id));
        draw(entering);
        // The initial empty board is framed around the commander. Frame the
        // first tasks once, then keep the camera still as branches arrive.
        if(viewMode==='auto'&&wasEmpty&&entering.size)initialView();
        if(viewMode==='overview'){
          if(entering.size)viewMode='manual';
          else fit();
        }
      }else markSelection();
      selectionRevision=focus;
    }else if(search.value)highlight();
    // Stream activity into the existing cards without rebuilding SVG or restarting routes.
    graph.forEach((item,index)=>{
      if(item.kind!=='task'||item.state!=='running')return;
      const worker=workers.get(taskLookup.get(item.id)!.worker!)!;
      const line=nodes.children[index].querySelector<HTMLElement>('.mission-task-evidence')!,time=activityTime(worker);
      if(line.dataset.time===time&&line.textContent===worker.activity)return;
      line.dataset.time=time;line.textContent=worker.activity;line.title=time+worker.activity;
    });
    if(needsView)requestAnimationFrame(initialView);

    // Keep pointer targets, keyboard focus and scroll through unrelated updates.
    const selectedTask=selectedTaskId?taskLookup.get(selectedTaskId):undefined;
    const cards=data.workers.filter(worker=>!worker.commander).map(worker=>{
      const member=members.get(worker.id),state=workerStatus(worker),claimed=member?.item?taskLookup.get(member.item):undefined;
      const workerState=state==='recovery'?state:member?.state??state;
      const owned=ownedCounts.get(worker.id)??0,eligible=eligibleCounts.get(worker.id)??0;
      const relation=selectedTask?.worker===worker.id?'owner':selectedTask?.worker===null&&selectedTask.state==='queued'&&selectedTask.eligibleWorkers?.includes(worker.id)?'eligible':undefined;
      return {id:worker.id,name:worker.name,workerState,claimed:claimed?.title,owned,eligible,relation,
        selected:selection?.kind==='worker'&&selection.id===worker.id};
    });
    const nextPool=JSON.stringify(cards);
    if(nextPool===poolRevision)return;
    poolRevision=nextPool;
    const focused=pool.contains(document.activeElement)?(document.activeElement as HTMLElement).dataset.key:undefined,scroll=pool.scrollLeft;
    pool.hidden=!cards.length;
    pool.replaceChildren(...cards.map(({id,name,workerState,claimed,owned,eligible,relation,selected})=>{
      const card=node('div','mission-pool-card'),words=node('span');
      const stateLabel=(workerState==='idle'?'Idle · ready to claim':label(workerState))+(claimed?' · '+claimed:'');
      const counts=`${owned} owned / ${eligible} eligible`;
      if(relation)card.dataset.relation=relation;
      const open=action('View conversation: '+name,'',()=>onSelect({kind:'worker',id}));
      open.className='mission-pool-worker';open.dataset.key=key('worker',id);open.dataset.state=workerState;
      open.setAttribute('aria-pressed',String(selected));
      open.title=name+' · '+stateLabel+' · '+counts+' tasks';open.setAttribute('aria-description',open.title);
      words.append(node('strong','',name),node('small','',stateLabel),node('span','mission-pool-task-count',relation?label(relation)+' · '+counts:counts));
      open.append(icon('persona'),words);
      const memory=action('View memory: '+name,'',()=>onSelect({kind:'memory',id}));
      memory.className='mission-pool-memory';memory.dataset.key=key('memory',id);memory.append(icon('memory'));
      card.append(open,memory);return card;
    }));
    if(focused)pool.querySelector<HTMLButtonElement>(`[data-key="${CSS.escape(focused)}"]`)?.focus({preventScroll:true});
    pool.scrollLeft=scroll;
  }
  return {element,update,focusSelection};
}
