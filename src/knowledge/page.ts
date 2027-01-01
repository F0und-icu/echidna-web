import type {KnowledgeGraph,KnowledgeKind,KnowledgeNode} from '../../shared/knowledge.js';
import {request} from '../api.js';
import {icon,loadingPreview,node,readable,revealPaperContent,selectControl} from '../dom.js';
import {workspaceLink} from '../layout.js';
import {architecture,layerMatches} from './architecture.js';
import {badge,displayStatus,drawGraph,entryButton,kinds,label,mark} from './graph.js';
import {inspector} from './inspector.js';
import {missionGraphs,requestedSources} from './navigation.js';
import {reasoningMap} from './reasoning.js';

type Mode='Graph'|'Index'|'Architecture'|'Reasoning';
function action(text:string,run:()=>void,symbol?:string) {
  const button=node('button','kg-action',text);
  if(symbol)button.prepend(icon(symbol));
  button.type='button';button.onclick=run;return button;
}
function select(label:string) {
  const menu=selectControl('kg-select');menu.setAttribute('aria-label',label);
  return menu;
}
function options(menu:HTMLSelectElement,placeholder:string,rows:{id:string;title:string}[],value:string) {
  for(const option of [...menu.options])option.remove();
  menu.add(new Option(placeholder,''));
  for(const row of rows)menu.add(new Option(row.title,row.id));
  menu.value=value;menu.title=menu.selectedOptions[0]?.textContent??placeholder;
}

export function setupKnowledge(root:HTMLElement) {
  const stage=node('div','kg-stage'),head=node('header','kg-head'),intro=node('div'),heading=node('h2','','Project knowledge');
  const project=node('span','kg-kicker'),toolbar=node('div','kg-switch'),reload=action('',()=>void load(true),'refresh');
  reload.title='Refresh knowledge';reload.setAttribute('aria-label',reload.title);
  const tabs=new Map<Mode,HTMLButtonElement>();
  for(const [name,symbol] of [['Graph','knowledge'],['Index','menu'],['Architecture','capabilities']] as const) {
    const button=action(name,()=>{mode=name;render();},symbol);
    tabs.set(name,button);toolbar.append(button);
  }
  const strip=node('div','kg-strip'),search=node('input'),field=node('label','kg-search');
  search.type='search';search.placeholder='Search knowledge';search.setAttribute('aria-label',search.placeholder);field.append(icon('search'),search);
  const mission=select('Mission'),task=select('Task'),status=select('Status');
  const filters=node('div','kg-filters'),legend=node('div','kg-legend'),content=node('div','kg-content');
  const message=node('div','kg-error');message.setAttribute('role','alert');message.hidden=true;
  const navigation=node('div','kg-navigation');
  const contract=node('details','kg-contract');
  filters.append(field,mission,task,status);
  strip.append(toolbar,reload);intro.append(project,heading);head.append(intro,strip);
  stage.append(navigation,head,message,filters,legend,contract,content);root.append(stage);
  let mode:Mode='Graph',kind:KnowledgeKind|undefined,layer:number|undefined,focus='',currentTask='',currentMission='';
  let step='',library=false;
  let data:KnowledgeGraph|undefined,observer:ResizeObserver|undefined,loading:AbortController|undefined,timer:number|undefined;
  let pageSize=50;
  const setLocation=()=>{
    const params=new URLSearchParams();
    if(mode!=='Graph')params.set('view',mode.toLowerCase());
    if(library)params.set('library','1');
    if(mode==='Reasoning'&&step)params.set('step',step);
    if(currentMission)params.set('mission',currentMission);
    if(currentTask)params.set('task',currentTask);
    if(focus)params.set('node',focus);
    history.replaceState(history.state,'','/knowledge'+(params.size?'?'+params:''));
  };
  function clear() {
    search.value='';kind=undefined;status.value='';status.title='All states';layer=undefined;pageSize=50;
  }
  mission.onchange=()=>{library=mission.value==='@library';currentMission=library?'':mission.value;currentTask='';clear();focus='';void load(true);};
  task.onchange=()=>{currentTask=task.value;focus='';clear();void load(true);};
  search.oninput=()=>{pageSize=50;render();};
  status.onchange=()=>{status.title=status.selectedOptions[0].textContent!;render();};
  function scope(graph:KnowledgeGraph) {
    options(mission,'All missions',[{id:'@library',title:'Reviewed project library'},...graph.missions],library?'@library':currentMission);
    const tasks=graph.tasks.filter(t=>!currentMission||currentMission===t.mission);
    options(task,'All tasks',tasks,currentTask);
    task.disabled=library;
    const rows=[...new Set(graph.nodes.map(displayStatus))].sort().map(id=>({id,title:readable(id)}));
    options(status,'All states',rows,status.value);
    const brief=graph.missions.find(m=>m.id===currentMission),open=contract.open;
    navigation.replaceChildren();
    if(brief)navigation.append(missionGraphs(brief.id,mode==='Reasoning'?'reasoning':'knowledge',currentTask));
    contract.hidden=!brief;
    if(brief) {
      const summary=node('summary','','Mission contract');
      summary.append(node('span','',brief.title));
      const list=node('ol');
      for(const criterion of brief.acceptance)list.append(node('li','',criterion));
      contract.replaceChildren(summary,node('strong','','Goal'),node('p','',brief.goal));
      if(brief.limits)contract.append(node('strong','','Permissions and limits'),node('p','',brief.limits));
      contract.append(node('strong','','Acceptance criteria'),list);contract.open=open;
    }
  }
  function empty(title:string,detail:string) {
    const panel=node('div','kg-empty');
    panel.append(icon('knowledge'),node('h3','',title),node('p','',detail));content.append(panel);
    return panel;
  }
  function render() {
    if(!data||root.hidden)return;
    const graph=data;
    observer?.disconnect();
    const oldActive=document.activeElement;
    const previousFocus=oldActive instanceof HTMLElement?oldActive.dataset.entry:undefined;
    const previousList=content.querySelector('.kg-index'),listTop=previousList?.scrollTop??0;
    const activeRow=previousList?.querySelector<HTMLElement>('[aria-pressed=true]')?.dataset.entry;
    content.replaceChildren();legend.replaceChildren();
    toolbar.hidden=mode==='Reasoning';
    for(const [name,tab] of tabs)tab.setAttribute('aria-pressed',String(name===mode));
    heading.textContent=mode==='Reasoning'?'Reasoning map':mode==='Architecture'?'System architecture':library?'Reviewed project library':
      mode==='Graph'?'Evidence and findings':'All records';
    filters.hidden=mode==='Architecture'||mode==='Reasoning'||!graph.missions.length;
    legend.hidden=filters.hidden||!graph.nodes.length;
    contract.hidden=mode==='Architecture'||!currentMission;
    project.textContent=(currentMission?graph.missions[0].title:graph.project)+(mode==='Reasoning'?
      '  /  Steps · '+graph.reasoning!.steps.length.toLocaleString():'  /  Records · '+graph.nodes.length.toLocaleString());
    if(mode==='Reasoning') {
      content.append(reasoningMap(graph,step,id=>{step=id;setLocation();}));
      setLocation();return;
    }
    if(mode==='Architecture') {
      content.append(architecture(graph,!!currentMission,index=>{
        layer=index;kind=undefined;search.value='';status.value='';currentTask=focus='';mode='Graph';void load(true);
      }));setLocation();return;
    }
    const all=new Map(graph.nodes.map(n=>[n.id,n]));
    if(focus&&!all.has(focus)) {
      empty('Record unavailable in this view','The requested ID is missing from the current scope or revision.')
        .append(action('Browse this view',()=>{focus='';render();},'menu'));
      return;
    }
    const requested=currentTask?graph.tasks.find(t=>t.id===currentTask)!.knowledge_refs:undefined;
    if(requested?.length) {
      content.append(requestedSources(requested));
      if(!graph.related!.length) {
        empty('No local findings yet','This task has requested project sources. Its own checks and findings will appear here.')
          .append(workspaceLink('missions','Inspect task',{mission:currentMission,task:currentTask}));
        setLocation();return;
      }
    }
    if(!graph.nodes.length) {
      const panel=empty('No knowledge recorded yet','Publish a question or submit a report in Command map. Review keeps observations, confirmed facts and open ideas distinct.');
      panel.append(workspaceLink('missions','Open Command map'),action('View architecture',()=>{mode='Architecture';render();},'capabilities'));
      setLocation();return;
    }
    const related=graph.related&&new Set(graph.related.map(row=>row.id));
    const rows=graph.nodes.filter(entry=>related?related.has(entry.id):!currentMission||entry.origins.some(row=>row.mission===currentMission));
    const byKind=(choice:KnowledgeKind|undefined)=>{
      const count=choice?rows.filter(row=>row.kind===choice).length:rows.length;
      const chip=action(choice?readable(choice):'All',()=>{kind=choice;layer=undefined;pageSize=50;render();});
      chip.dataset.kind=choice??'all';chip.setAttribute('aria-pressed',String(kind===choice&&layer===undefined));
      chip.append(node('b','',count.toLocaleString()));legend.append(chip);
    };
    byKind(undefined);kinds.forEach(byKind);
    if(layer!==undefined)legend.append(action('L'+layer,()=>{layer=undefined;render();},'close'));
    const term=search.value.trim().toLowerCase();
    const taskSubjects=new Map(graph.tasks.map(task=>[task.id,task.subjects]));
    const matches=rows.filter(entry=>(!kind||entry.kind===kind)&&(!status.value||displayStatus(entry)===status.value)&&
      (layer===undefined||layerMatches(entry,layer))&&(!term||[entry.subject,entry.id,entry.statement,entry.version,entry.criterion,entry.condition,entry.limit,
        entry.artifact?.hash,entry.conclusion,...entry.origins.flatMap(o=>[o.worker,...taskSubjects.get(o.task)??[]])].join(' ').toLowerCase().includes(term)));
    if(!matches.length) {
      const none=!!related&&!related.size;
      const panel=none?empty('No explicit link found','No shared subject, input or dependency was declared. Other relationships may still exist.'):
        empty('No matching records','Try another subject, status or task.');
      panel.append(action('Clear filters',()=>{clear();currentTask=focus='';void load(true);},'refresh'));
      setLocation();return;
    }
    const choose=(id:string)=>{
      focus=id;
      if(!matches.some(row=>row.id===id)) {
        clear();
        if(!rows.some(row=>row.id===id)){currentTask='';void load(true);return;}
      }
      render();
      const aside=content.querySelector<HTMLElement>('.kg-inspector')!;
      revealPaperContent(aside);
      if(aside.getBoundingClientRect().top>innerHeight*.85)aside.scrollIntoView({block:'start'});
    };
    const record=matches.find(n=>n.id===focus)??matches.findLast(n=>displayStatus(n)==='verified')??
      matches.findLast(n=>displayStatus(n)==='observed')??matches.at(-1)!;
    focus=record.id;setLocation();
    const deck=node('div','kg-deck'),canvas=node('section','kg-canvas'),footer=node('footer','kg-foot');
    canvas.setAttribute('aria-label',mode==='Graph'?'Knowledge graph':'Knowledge index');
    if(mode==='Graph') {
      const result=drawGraph(canvas,matches,all,graph.edges,record,choose);
      observer=result.observer;
      footer.append(node('span','',result.visible+' of '+matches.length+(related?' · Explicit task links':' · Focus a card to trace it')),
        action('Browse index',()=>{mode='Index';render();},'menu'));
    } else {
      const list=node('div','kg-index');
      const visible=matches.slice(-pageSize).reverse();
      // A deep link or a source in the inspector can predate the current page.
      if(!visible.includes(record)){visible.pop();visible.unshift(record);}
      for(const row of visible) {
        const entry=entryButton(row,focus,choose,'kg-row'),copy=node('span');
        copy.append(node('b','',row.subject+(row.version?' · '+row.version:'')),node('small','',label(row)+' · '+(row.artifact?row.artifact.bytes+' bytes':row.statement)));
        entry.append(mark(row),copy,badge(row));list.append(entry);
      }
      if(matches.length>pageSize)list.append(action('Show more',()=>{pageSize+=50;render();},'down'));
      canvas.append(list);footer.append(node('span','','Matches · '+matches.length.toLocaleString()),action('Trace on graph',()=>{mode='Graph';render();},'knowledge'));
    }
    canvas.append(footer);
    const details=inspector(graph,record,all,choose);
    const back=action(mode==='Graph'?'Back to graph':'Back to index',()=>{
      canvas.scrollIntoView({block:'start'});
      canvas.querySelector<HTMLButtonElement>('[aria-pressed=true]')?.focus({preventScroll:true});
    });
    back.classList.add('kg-back');details.prepend(back);
    deck.append(canvas,details);content.append(deck);
    const list=canvas.querySelector('.kg-index');
    if(list) {
      list.scrollTop=listTop;
      if(activeRow!==focus) {
        const bounds=list.getBoundingClientRect(),row=list.querySelector('[aria-pressed=true]')!.getBoundingClientRect();
        if(row.top<bounds.top||row.bottom>bounds.bottom)list.scrollTop+=row.top-bounds.top;
      }
    }
    if(previousFocus)canvas.querySelector<HTMLButtonElement>('[data-entry="'+previousFocus+'"]')?.focus({preventScroll:true});
  }
  function clearView() {
    data=undefined;observer?.disconnect();project.textContent='';
    content.replaceChildren();contract.replaceChildren();navigation.replaceChildren();
    contract.hidden=filters.hidden=legend.hidden=true;
  }
  async function load(full=false) {
    if(root.hidden||document.hidden&&!full)return;
    if(loading&&!full)return;
    loading?.abort();
    const controller=loading=new AbortController();
    // The previous result belongs to different filters or a different mission.
    // Only a background revision check can keep using it while the request runs.
    if(full)clearView();
    if(!data)content.replaceChildren(loadingPreview('Reading project knowledge…'));
    reload.setAttribute('aria-busy','true');
    try {
      const query=new URLSearchParams();
      if(currentMission)query.set('mission',currentMission);
      if(mode==='Reasoning')query.set('view','reasoning');
      else if(library)query.set('view','library');
      if(currentTask)query.set('task',currentTask);
      if(!full&&data)query.set('after',String(data.revision));
      const response=await request('/api/knowledge?'+query,'GET',undefined,controller.signal);
      if(response.status===204)return;
      const graph=await response.json() as KnowledgeGraph;
      if(controller.signal.aborted)return;
      data=graph;message.hidden=true;
      if(currentTask)currentMission=data.tasks.find(t=>t.id===currentTask)!.mission;
      scope(data);render();
    } catch(error) {
      if(controller.signal.aborted)return;
      clearView();
      message.replaceChildren(node('span','',error instanceof Error?error.message:String(error)),
        action('Show project',()=>{currentMission=currentTask=focus='';library=false;mode='Graph';clear();void load(true);}));
      message.hidden=false;
    } finally {
      if(loading===controller){loading=undefined;reload.removeAttribute('aria-busy');}
    }
  }
  function activate() {
    window.clearTimeout(timer);timer=undefined;
    if(root.hidden){loading?.abort();observer?.disconnect();return;}
    const params=new URLSearchParams(location.search);
    currentTask=params.get('task')??'';currentMission=params.get('mission')??'';focus=params.get('node')??'';
    mode=params.get('view')==='reasoning'?'Reasoning':params.get('view')==='architecture'?'Architecture':params.get('view')==='index'?'Index':'Graph';
    step=params.get('step')??'';library=params.get('library')==='1';
    if(mode==='Reasoning'){currentTask=focus='';library=false;}
    clear();void load(true);
  }
  function changed() {
    if(root.hidden||document.hidden||timer!==undefined)return;
    timer=window.setTimeout(()=>{timer=undefined;void load();},400);
  }
  window.addEventListener('popstate',()=>{if(!root.hidden)activate();});
  return {activate,changed};
}
