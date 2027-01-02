import type {Mission, MissionSidebar, MissionSnapshot, SidebarWorker, WorkerView, WorkItem} from '../../shared/mission.js';
import type {ConversationUpdate,Message,OutputReply,ChildListReply} from '../../shared/conversation.js';
import type {MemoryDoc,MemoryScope} from '../../shared/workbench.js';
import type {ComposerEdit,ComposerSettings} from '../../shared/composer.js';
import type {GuidanceCatalog,GuidanceDocument,OperatingGuide} from '../../shared/guidance.js';
import {api} from '../api.js';
import {workspaceLink} from '../layout.js';
import {setupCapabilities} from '../capabilities/page.js';
import {setupTerminalPage} from '../terminal/page.js';
import {node,icon,at,fadeInPanels,revealPaperContent,waitMark,loadingPreview,readable} from '../dom.js';
import {richText} from '../conversation/rich-text.js';
import {catalogFrames,modelOptions,readModelCatalogs,renderModelLabels,type CatalogRead} from '../conversation/model-options.js';
import type {CatalogModel} from '../../shared/model-catalog.js';
import {setupModelPicker} from '../conversation/model-picker.js';
import {effortLabel} from '../configuration/fields.js';
import {createConversationRenderer,restoreTranscriptScroll,transcriptStage} from '../conversation/timeline.js';
import {commandAccess} from '../conversation/command-output.js';
import {duration,turnClock} from '../conversation/turn-clock.js';
import {ConversationSource} from '../conversation/source.js';
import {reasoningDisplayToggle} from '../conversation/reasoning-display.js';
import {setupAttachment} from '../conversation/attachment.js';
import {acceptsDraft,setupRecovery} from '../conversation/recovery.js';
import {contextCapacity} from '../conversation/capacity.js';
import {mediaButtons,mediaLabelsUpdate} from '../conversation/media-options.js';
import {activityLabel,createMissionMap,mapContours,taskSignal,type MapSelection} from './map.js';
import {renderSessionResults} from './session-results.js';
import {renderMarkdown} from '../guidance/markdown.js';
import {memoryDocuments} from '../memory/documents.js';
import {createSessionConfiguration} from '../configuration/editor.js';
import {setupStatement,type StatementState} from '../usage/statement.js';
import {setupTaskBills} from '../usage/task-bill.js';
import type {TaskUsage} from '../../shared/usage.js';
import {setupMissionWindows} from './windows.js';
import {createMissionRequests} from './requests.js';
import {setupMissionSessionPicker,workerStatus} from './session-picker.js';
import {setupMissionPicker} from './mission-picker.js';
import {MissionOutbox} from './outbox.js';
import {sessionManagement} from '../session-management.js';

const views=[['map','Task map','grid'],['conversation','Conversation','persona'],['sessions','All sessions','phases'],
  ['requests','Requests','requests'],['capabilities','Capabilities','capabilities'],['terminal','Terminal','terminal'],
  ['configuration','Configuration','settings'],['instructions','Instructions','guidance'],
  ['memory','Memory','memory'],['billing','Billing','billing'],['experience','Experience','methods']] as const;
type MissionView=typeof views[number][0];
const readerViews:MissionView[]=['configuration','instructions','memory','billing'];
const sessionViews:MissionView[]=[...readerViews,'requests','capabilities','terminal'];

const lines=(value:string)=>value.split('\n').map(s=>s.trim()).filter(Boolean);
const label=(value:string)=>value.replaceAll('_',' ');
const short=(value:string)=>value.length>28?value.slice(0,16)+'…'+value.slice(-8):value;
const count=(value:number)=>new Intl.NumberFormat(undefined,{notation:value>=10000?'compact':'standard'}).format(value);
const missionModels=(provider:string,worker?:string,refresh=false)=>api<CatalogModel[]>('/api/missions/models?'
  +new URLSearchParams({provider,...(worker?{worker}:{}),...(refresh?{refresh:'true'}:{})}));
const missionSettings=(worker:string,catalogs?:'text'|'vision'|'media')=>api<ComposerSettings>('/api/missions/composer?'
  +new URLSearchParams({worker,...(catalogs?{catalogs}:{})}));
const postCommand=<T=unknown>(body:Record<string,unknown>)=>api<T>('/api/missions/command','POST',{operation_id:crypto.randomUUID(),...body});

function sendMessage(worker:string,session:string|null,text:string,file?:File) {
  if(!file)return postCommand<{id:string}>({action:'worker.send',worker,session,text});
  const form=new FormData();
  form.set('session',session!);form.set('text',text);form.set(file.type.startsWith('audio/')?'audio':'image',file);
  return api<{id:string}>('/api/missions/message?'+new URLSearchParams({worker}),'POST',form);
}

function field(name:string,title:string,multiline=false,value='',required=true) {
  const wrap=node('label','mission-field'),input=multiline?node('textarea'):node('input');
  input.name=name;input.value=value;input.required=required;
  if(input instanceof HTMLTextAreaElement)input.rows=3;
  wrap.append(node('span','',title),input);return wrap;
}
export function setupMissions(root:HTMLElement,onError:(error:unknown)=>void) {
  let state:MissionSnapshot|undefined,selectedMission:string|null=null,selectedTask:string|null=null;
  let sidebarWorkers:SidebarWorker[]=[];
  let view:MissionView='map',selectedWorker:string|null=null,selectedSession:string|undefined;
  let locationKey='',readerKey='',lastWorkspaceView:MissionView|undefined,headerKey='';
  let locateLinkedTask=false;
  let fetching:Promise<void>|null=null,refreshAgain=false,detailKey='',inspection=0,mapSelection:MapSelection|null=null;
  const transcripts=new Map<string,{worker:string;session:string|null;element:HTMLElement;source:ConversationSource;top:number;access:ReturnType<typeof commandAccess>;
    stage:HTMLElement;timing:ReturnType<typeof turnClock>;render:ReturnType<typeof createConversationRenderer>;reading?:Promise<Message[]>;again:boolean}>();
  let sessionTab:'conversation'|'results'='conversation',selectedReport:string|null=null;
  let savingModel=false,updateComposer:((worker?:WorkerView)=>void)|undefined;
  const sidebar=at('#mission-sessions'),drafts=new Map<string,{text:string}>();let treeExpanded=true;
  let outbox:MissionOutbox|undefined;
  const configurationEditors=new Map<string,ReturnType<typeof createSessionConfiguration>>();
  let activeConfiguration:{editor:ReturnType<typeof createSessionConfiguration>;worker:string;session:string}|undefined;
  const header=node('div','mission-header'),toolbar=node('div','mission-toolbar'),content=node('div','mission-content');
  const overview=node('div','mission-overview'),surface=node('div','mission-surface'),detail=node('aside','mission-detail');
  const timeline=node('details','mission-timeline'),dialog=node('dialog','mission-dialog'),finalReport=node('div','mission-report-container');
  const readerPage=node('section','mission-reader-page'),requestPage=node('section','mission-requests-page');
  const profilesPage=node('section','mission-capabilities'),terminalPage=node('section','mission-terminal');
  terminalPage.id='mission-terminal';
  const terminals=setupTerminalPage(terminalPage);
  let profiles:ReturnType<typeof setupCapabilities>|undefined;
  const pageNotice=node('p','mission-empty');pageNotice.hidden=true;
  const contextBar=node('div','mission-context-bar'),windowHost=node('div'),summary=node('div');
  const loading=loadingPreview('Loading command workspace…');
  // Only a loaded snapshot can distinguish an empty board from an existing mission.
  header.hidden=contextBar.hidden=content.hidden=true;
  root.append(loading,header,toolbar,contextBar,content,pageNotice,readerPage,requestPage,profilesPage,terminalPage,dialog);
  const missionChooser=setupMissionPicker(root,mission=>{
    selectedMission=mission.id;selectedTask=null;selectedReport=null;mapSelection=null;detailKey='';navigate(view,mission.commander,null);
  });
  readerPage.hidden=requestPage.hidden=profilesPage.hidden=terminalPage.hidden=true;
  const requests=createMissionRequests(requestPage,onError);
  const sessionManager=sessionManagement(root,async()=>{
    const snapshot=await api<MissionSnapshot>('/api/missions');
    const main=snapshot.workers.find(worker=>worker.commander)?.name??'Main Session';
    return {rows:snapshot.workers.flatMap(worker=>worker.sessions.map((id,index)=>({id,title:worker.name+' · Session '+(index+1),
      status:worker.sessionStates[id],group:worker.id,groupTitle:worker.commander?'Main · '+worker.name:'Child of '+main+' · '+worker.name,
      symbol:worker.commander?'home':'persona',current:worker.session===id})))};
  },async(session,action,confirm)=>{
    await api('/api/missions/session/lifecycle','POST',{worker:session.group,id:session.id,action,confirm});
    await refresh();
    if(action!=='restore'&&selectedWorker===session.group&&selectedSession===session.id)navigate('sessions',session.group,null);
  });
  const sessionPicker=setupMissionSessionPicker(root,(worker,session)=>{
    sessionTab='conversation';selectedReport=null;navigate(view,worker,session);
  },()=>void sessionManager.open());
  const navigation=at('#mission-navigation');
  for(const [id,title,symbol] of views){const link=node('a');link.dataset.view='missions';link.dataset.missionView=id;link.title=title;
    link.href=id==='map'?'/missions':'/missions/'+id;link.append(icon(symbol),node('span','',title));navigation.append(link);}
  function navigate(next:MissionView,worker=selectedWorker,session:string|null|undefined=selectedSession){
    view=next;selectedWorker=worker;selectedSession=session??undefined;
    if(next==='map')mapSelection=worker?{kind:worker==='commander'?'commander':'worker',id:worker}:null;
    const query=new URLSearchParams();if(worker)query.set('worker',worker);if(session)query.set('session',session);if(selectedMission)query.set('mission',selectedMission);
    const link=navigation.querySelector<HTMLAnchorElement>(`[data-mission-view="${next}"]`)!;
    link.href=(next==='map'?'/missions':'/missions/'+next)+(query.size?'?'+query:'');
    const previous=location.pathname+location.search;
    link.click();
    if(previous===location.pathname+location.search&&state){render();renderSidebar();}
  }
  function syncLocation(){
    if(root.hidden)return;
    const key=location.pathname+location.search;if(locationKey===key)return;
    for(const audio of detail.querySelectorAll('audio'))audio.pause();
    locationKey=key;
    const path=location.pathname.split('/')[2]??'map';view=views.find(([id])=>id===path)?.[0]??'map';
    const query=new URLSearchParams(location.search);selectedWorker=query.get('worker');selectedSession=query.get('session')??undefined;
    selectedMission=query.get('mission')??selectedMission;readerKey='';
    locateLinkedTask=view==='map'&&query.has('task');
    if(locateLinkedTask){mapSelection={kind:'task',id:query.get('task')!};return;}
    mapSelection=view==='map'&&selectedWorker?{kind:selectedWorker==='commander'?'commander':'worker',id:selectedWorker}:null;
  }
  window.addEventListener('popstate',()=>{syncLocation();if(state&&!root.hidden){render();renderSidebar();}});
  document.addEventListener('workspace-page-change',()=>{
    missionChooser.close();
    sessionPicker.close();
    navigation.hidden=root.hidden;
    if(root.hidden){
      locationKey='';
      inspection++;
      for(const reader of transcripts.values())reader.access.clear();
      for(const audio of detail.querySelectorAll('audio'))audio.pause();
      requests.hide();readerPage.hidden=true;closeObservations();readerKey='';return;
    }
    syncLocation();if(state){render();renderSidebar();}
  });
  const picker=setupModelPicker(root,value=>{savingModel=value;updateComposer?.();},refresh,onError,{
    id:'mission-model-picker',read:missionSettings,
    models:(worker,provider,refresh)=>missionModels(provider,worker,refresh),
    // The picker refreshes once after the save, including rejected changes.
    save:(worker,selection)=>postCommand({action:'worker.configure',worker,selection}),
    configure:id=>{const worker=state!.workers.find(worker=>worker.id===id)!;fullConfiguration(worker,worker.session!);},
  });
  let missionDraft:ComposerSettings,missionModelWorker:string|undefined,manualModel:true|undefined;
  const missionModelHost=node('div'),missionModelChoice=node('button','composer-option');
  missionModelChoice.type='button';missionModelChoice.setAttribute('aria-label','Commander model and reasoning');
  missionModelChoice.setAttribute('aria-haspopup','dialog');missionModelChoice.setAttribute('aria-expanded','false');
  const missionPicker=setupModelPicker(missionModelHost,()=>{},async()=>{},onError,{
    id:'mission-start-model-picker',read:async()=>missionDraft,
    models:(_,provider,refresh)=>missionModels(provider,missionModelWorker,refresh),
    save:async(_,edit)=>{
      // This picker is opened only for the text role; edits stay in the new-mission draft.
      const selection=edit as Extract<ComposerEdit,{role?:'text'}>;
      missionDraft.provider=selection.provider;manualModel=selection.manual;
      missionDraft.current={model:selection.model,effort:selection.effort};
      describeMissionModel();
    },
  });
  missionModelChoice.onclick=()=>{void missionPicker.open(missionModelChoice,'new-mission','text').catch(onError);};
  dialog.addEventListener('close',()=>{if(missionModelHost.isConnected)missionPicker.close();});
  function describeMissionModel(){const provider=missionDraft.current;
    missionModelChoice.replaceChildren(icon('text'),node('span','',provider.model+' · '+(provider.effort?effortLabel(provider.effort):'Provider default')));}
  const intro=node('section','mission-intro'),illustration=node('div','mission-intro-path');
  illustration.setAttribute('aria-hidden','true');
  for(const symbol of ['phases','work','check'])illustration.append(icon(symbol));
  const start=button('',newMission,'mission-primary');start.append(icon('plus'),node('span','','New mission'));
  intro.append(mapContours('intro-contour'),illustration,node('h2','','Plan your first mission'),
    node('p','','Set a goal and define what counts as done. The commander can assign tasks to Sessions. Follow their progress here and review the reports.'),start);
  content.append(intro,windowHost);summary.append(overview,finalReport);
  const timelineRows=node('div');
  let timelineRevision:number|undefined,timelineMission:string|null;
  let displayedReport:Mission|undefined;
  timeline.append(node('summary','','Mission timeline · latest 50 events'),timelineRows);
  timeline.open=true;
  timeline.ontoggle=()=>{if(timeline.open&&state)renderTimeline();};
  detail.setAttribute('aria-label','Task and Session details');
  const windows=setupMissionWindows(windowHost,[
    {id:'map',title:'Task map',icon:'grid',element:surface},
    {id:'reader',title:'Conversation & results',icon:'persona',element:detail},
    {id:'activity',title:'Mission activity',icon:'phases',element:timeline,initiallyVisible:false},
    {id:'overview',title:'Mission overview',icon:'work',element:summary,initiallyVisible:false},
  ],{onError,onChange:()=>{
    if(!state||root.hidden)return;
    const mission=state.missions.find(m=>m.id===selectedMission);
    renderHeader(mission);
    renderSidePanels(mission);
  }});
  const map=createMissionMap(selection=>{
    mapSelection=selection;detailKey='';
    windows.setVisible('reader',true);
    if(selection.kind==='memory'){renderHeader(state!.missions.find(m=>m.id===selectedMission));renderMap(state!.missions.find(m=>m.id===selectedMission));void memory(state!.workers.find(w=>w.id===selection.id)!).catch(onError);return;}
    selectedSession=undefined;selectedReport=null;sessionTab='conversation';
    if(selection.kind==='report'){
      const attempt=state!.attempts.find(a=>a.report===selection.id)!;
      selectedSession=attempt.session!;selectedReport=selection.id;sessionTab='results';
    }
    renderHeader(state!.missions.find(m=>m.id===selectedMission));renderMap(state!.missions.find(m=>m.id===selectedMission));
  },()=>{
    windows.restore();
    detail.scrollIntoView({block:'nearest'});
    detail.focus({preventScroll:true});
  });
  detail.tabIndex=-1;
  function closeInspector(){
    const previous=mapSelection;mapSelection=null;detailKey='';windows.setVisible('reader',false);renderHeader(state!.missions.find(m=>m.id===selectedMission));renderMap(state!.missions.find(m=>m.id===selectedMission));
    if(previous)map.element.querySelector<SVGGElement>(`[data-key="${previous.kind}:${previous.id}"]`)?.focus({preventScroll:true});
  }
  const openPanels=()=>toolbar.querySelector<HTMLDetailsElement>('.mission-window-menu[open]');
  document.addEventListener('click',event=>{
    const menu=openPanels();
    if(menu&&!menu.contains(event.target as Node))menu.open=false;
  });
  root.addEventListener('keydown',event=>{
    if(event.key!=='Escape'||event.defaultPrevented||document.querySelector('dialog:modal,:popover-open'))return;
    const menu=openPanels();
    if(menu){event.preventDefault();menu.open=false;menu.querySelector('summary')!.focus();return;}
    if(view==='map'&&mapSelection){event.preventDefault();closeInspector();}
  });
  dialog.addEventListener('keydown',event=>{if(dialog.classList.contains('mission-dialog-configuration')&&(event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'){event.preventDefault();activeConfiguration!.editor.save();}});
  readerPage.addEventListener('keydown',event=>{if(readerPage.classList.contains('mission-dialog-configuration')&&(event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'){event.preventDefault();activeConfiguration!.editor.save();}});
  window.addEventListener('beforeunload',event=>{if([...configurationEditors.values()].some(editor=>editor.dirty||editor.signingIn)){event.preventDefault();event.returnValue='';}});
  function openSession(worker:string,session?:string){
    picker.close();
    sessionTab='conversation';selectedReport=null;navigate('conversation',worker,session??null);
  }
  function renderSidebar(){
    const revision=JSON.stringify([root.hidden,view,selectedWorker,selectedSession,treeExpanded,sidebarWorkers.map(w=>[w.id,w.name,w.session,w.sessions,w.sessionStates,workerStatus(w)])]);
    if(sidebar.dataset.revision===revision)return;sidebar.dataset.revision=revision;sidebar.replaceChildren();
    const commander=sidebarWorkers.find(w=>w.commander);if(!commander)return;
    const parent=node('div','mission-tree-parent'),children=node('div','mission-tree-children');children.hidden=!treeExpanded;
    const toggle=button('',()=>{
      treeExpanded=!treeExpanded;renderSidebar();
      sidebar.querySelector<HTMLButtonElement>('.mission-tree-toggle')!.focus({preventScroll:true});
    },'mission-tree-toggle');
    toggle.title=treeExpanded?'Collapse child Sessions':'Expand child Sessions';
    toggle.setAttribute('aria-label',toggle.title);toggle.setAttribute('aria-expanded',String(treeExpanded));toggle.append(icon('chevron'));
    const entry=(worker:SidebarWorker,session:string|null,child=false)=>{
      const current=session===worker.session,status=current?workerStatus(worker):'history';
      const link=button('',()=>sessionViews.includes(view)&&!root.hidden?navigate(view,worker.id,session):openSession(worker.id,session??undefined),'mission-tree-item');link.dataset.worker=worker.id;link.dataset.session=session??'';link.title=(session??'Not started')+' · '+worker.purpose;
      const dot=node('i'),words=node('span');dot.dataset.state=status;
      words.append(node('strong','',child?worker.name:'Mission commander'),node('small','',status==='recovery'?'Recovery required':child?'Session '+(worker.sessions.indexOf(session!)+1)+' · '+(current?'current':'history'):'Main conversation'));
      link.append(dot,words);link.setAttribute('aria-label',(child?'Open child Session: '+worker.name+' · '+session:'Open main Session'));
      if(!root.hidden&&selectedWorker===worker.id&&(selectedSession??worker.session)===session)link.setAttribute('aria-current','page');return link;
    };
    parent.append(toggle,entry(commander,commander.session));
    for(const worker of sidebarWorkers.filter(w=>!w.commander))for(const session of [...worker.sessions].reverse().filter(id=>worker.sessionStates[id]==='active'))children.append(entry(worker,session,true));
    sidebar.append(parent,children);
  }

  function button(title:string,run:()=>void|Promise<void>,className='mission-button') {
    const button=node('button',className,title);button.type='button';
    button.onclick=()=>{void Promise.resolve().then(run).catch(onError);};return button;
  }
  function readerSurface(){return readerViews.includes(view)?readerPage:dialog;}
  function showReader(target:HTMLElement){target.hidden=false;if(target===dialog&&!dialog.open)dialog.showModal();target.scrollTop=0;}
  function closeReader(target:HTMLElement){if(target===dialog)dialog.close();else navigate('map');}
  async function readDialog<T>(title:string,read:()=>Promise<T>) {
    const target=readerSurface();
    const heading=node('header'),status=node('p','mission-empty','Loading…');
    status.prepend(waitMark());
    heading.append(node('h2','',title),button('Close',()=>closeReader(target),'mission-dialog-close'));
    status.setAttribute('role','status');
    target.classList.remove('mission-dialog-configuration','mission-dialog-billing');target.classList.add('mission-dialog-reader');
    target.replaceChildren(heading,status);showReader(target);
    try {
      const value=await read();
      // A closed or replaced reader no longer owns this response.
      if((target===dialog&&!dialog.open)||target.hidden||!status.isConnected)return;
      return {value,surface:target};
    } catch(error) {
      if(!target.hidden&&status.isConnected){status.className='mission-form-error';status.textContent=error instanceof Error?error.message:String(error);}
      throw error;
    }
  }
  async function command(body:Record<string,unknown>) {
    await postCommand(body);
    await refresh();
  }
  function form(title:string,fields:Node[],submit:(get:(name:string)=>string)=>Promise<void>,caption='Save') {
    dialog.classList.remove('mission-dialog-reader','mission-dialog-configuration','mission-dialog-billing');
    dialog.replaceChildren();
    const heading=node('header'),close=button('Close',()=>dialog.close(),'mission-dialog-close');
    heading.append(node('h2','',title),close);
    const form=node('form'),error=node('p','mission-form-error'),save=node('button','mission-primary',caption);
    error.setAttribute('role','alert');save.type='submit';
    form.append(...fields,error,save);dialog.append(heading,form);dialog.showModal();dialog.scrollTop=0;
    form.onsubmit=async event=>{
      event.preventDefault();save.disabled=true;error.textContent='';
      const data=new FormData(form);
      try{await submit(name=>String(data.get(name)??''));if(form.isConnected)dialog.close();}
      catch(cause){if(form.isConnected&&dialog.open)error.textContent=cause instanceof Error?cause.message:String(cause);else onError(cause);}
      finally{save.disabled=false;}
    };
  }
  function newMission() {
    const commander=state!.workers.find(worker=>worker.commander);missionModelWorker=commander?.id;
    if(commander&&!commander.settings){onError(new Error('The main Session is still opening. Its model settings must be available before starting a mission.'));return;}
    manualModel=undefined;
    missionDraft=structuredClone(commander?.settings??state!.defaults);describeMissionModel();
    const model=node('div','mission-field mission-new-model');model.append(node('span','','Commander model'),missionModelChoice);
    const parallel=field('parallelism','Parallel workers',false,'3');parallel.querySelector('input')!.type='number';
    parallel.querySelector('input')!.min='1';parallel.querySelector('input')!.max='8';
    const improvement=node('label','mission-improvement'),enabled=node('input');enabled.type='checkbox';enabled.name='rsi';enabled.value='true';
    improvement.append(enabled,node('span','','Enable commander persona and method self-improvement (RSI)'));
    form('Start a mission',[field('title','Mission title'),field('goal','What should be accomplished?',true),
      field('limits','Permissions and limits · optional',false,'',false),
      field('acceptance','Acceptance criteria · one per line',true),
      model,parallel,
      ...(!commander?[improvement]:[])],async get=>{
      const provider=missionDraft.current;
      await command({action:'mission.create',title:get('title'),goal:get('goal'),acceptance:lines(get('acceptance')),parallelism:Number(get('parallelism')),
        limits:get('limits').trim()||undefined,
        selection:{provider:missionDraft.provider,model:provider.model,effort:provider.effort,manual:manualModel,resourcesRevision:missionDraft.resourcesRevision},rsi:get('rsi')==='true'});
      selectedMission=state!.missions.at(-1)!.id;selectedTask=null;mapSelection=null;sessionTab='conversation';navigate('conversation','commander',null);
    },'Start commander');
    dialog.append(missionModelHost);
  }
  function configure(worker:WorkerView,role:'text'|'vision'='text') {
    const settings=worker.settings;
    if(!settings){onError(new Error('Session model settings are not available while this Session is opening.'));return;}
    dialog.classList.remove('mission-dialog-reader','mission-dialog-configuration','mission-dialog-billing');
    dialog.replaceChildren();const heading=node('header');heading.append(node('h2','',worker.name+' · models'),button('Close',()=>dialog.close(),'mission-dialog-close'));
    const tabs=node('div','mission-actions'),body=node('div','mission-model-options'),status=node('p','mission-form-error');
    tabs.append(button('Text model',()=>configure(worker,'text')),button('Vision model',()=>configure(worker,'vision')));
    dialog.append(heading,tabs,body,status);dialog.scrollTop=0;
    let request=0,saving=false,catalogs:CatalogRead;
    const reload=button('Refresh models',()=>load(true));reload.prepend(icon('refresh'));tabs.append(reload);
    function render(next:CatalogRead){
      catalogs=next;if(saving||!body.isConnected)return;
      modelOptions(body,settings!,role,async selection=>{
        saving=true;body.inert=true;reload.disabled=true;
        try{await command({action:'worker.configure',worker:worker.id,selection});if(dialog.open&&body.isConnected)configure(state!.workers.find(w=>w.id===worker.id)!,role);}
        catch(error){if(dialog.open&&body.isConnected){saving=false;body.inert=false;reload.disabled=false;render(catalogs);status.textContent=error instanceof Error?error.message:String(error);}else onError(error);}
      },()=>dialog.close(),catalogs,()=>fullConfiguration(worker,worker.session!));
      body.inert=settings!.pendingReopen||settings!.update.status==='applying';
      status.textContent=!['applied','saved'].includes(settings!.update.status)?settings!.update.message:
        next.pending.size?'Reading '+next.pending.size+' connection'+(next.pending.size===1?'':'s')+'… Available models can be selected now.':'';
    }
    async function load(force=false){
      const turn=++request;
      body.inert=true;
      await readModelCatalogs(settings!,role,provider=>missionModels(provider,worker.id,force),catalogFrames(next=>{if(turn===request)render(next);}));
    }
    void load().catch(error=>{if(body.isConnected)status.textContent=error instanceof Error?error.message:String(error);});
    if(!dialog.open)dialog.showModal();
  }
  async function memory(worker:WorkerView,scope:MemoryScope='agent',path='core.md') {
    const title=worker.name+' · Memory';
    const result=await readDialog(title,()=>api<MemoryDoc>('/api/missions/memory?'+new URLSearchParams({worker:worker.id,scope,path})));
    if(!result)return;const doc=result.value,dialog=result.surface;
    dialog.replaceChildren();dialog.classList.remove('mission-dialog-configuration','mission-dialog-billing');dialog.classList.add('mission-dialog-reader');
    const heading=node('header'),body=node('article','mission-memory-content markdown-body'),scopes=node('nav','mission-actions mission-memory-scopes');
    const refresh=button('Refresh',()=>memory(worker,scope,path));refresh.prepend(icon('refresh'));
    heading.append(node('h2','',title),refresh,button('Close',()=>closeReader(dialog),'mission-dialog-close'));
    scopes.setAttribute('aria-label','Memory scope');
    for(const key of ['agent','project'] as const) {
      const tab=button(key==='agent'?'Agent':'Project',()=>memory(worker,key));
      tab.dataset.scope=key;tab.setAttribute('aria-pressed',String(scope===key));tab.prepend(icon(key==='agent'?'persona':'work'));scopes.append(tab);
    }
    body.setAttribute('aria-label',(scope==='agent'?'Agent':'Project')+' memory');
    if(!doc.available)body.append(node('p','mission-output-hint',doc.reason??'Memory is unavailable for this identity.'));
    else if(!doc.text.trim())body.append(node('p','mission-empty','This memory document is empty.'));
    else renderMarkdown(body,doc.text);
    dialog.append(heading,scopes,node('p','mission-memory-caption',scope==='agent'
      ?'Read only · shared across this identity’s Sessions · maintained by the Agent'
      :'Read only · project memory for this worker’s workspace · maintained by the Agent'),
      memoryDocuments(doc.documents,path,next=>{void memory(worker,scope,next).catch(onError);}),node('p','mission-source-path',doc.path),body);
  }
  function sourceCaption(worker:WorkerView,session:string|null) {
    return node('p','mission-source-caption',session!==worker.session
      ? 'Current identity sources and configuration · not a historical Session snapshot.'
      : 'Current identity sources and configuration · shared across this identity’s Sessions.');
  }
  async function guidance(worker:WorkerView,session:string|null,document?:string) {
    const base='/api/missions/guidance?worker='+encodeURIComponent(worker.id),operating=document==='operating';
    const result=await readDialog(worker.name+' · Instructions',async()=>{
      let catalog:GuidanceCatalog|undefined,sourceError:string|undefined;
      try{catalog=await api<GuidanceCatalog>(base);}
      catch(error){sourceError='Could not read Agent sources. '+(error instanceof Error?error.message:String(error));}
      const selected=document??catalog?.documents[0]?.id;
      let doc:GuidanceDocument|undefined,guide:OperatingGuide|undefined,readError:string|undefined;
      try{
        if(operating)guide=await api<OperatingGuide>(base+'&operating=true');
        else if(selected&&catalog)doc=await api<GuidanceDocument>(base+'&document='+encodeURIComponent(selected));
      }catch(error){readError=error instanceof Error?error.message:String(error);}
      return {catalog,selected,doc,guide,sourceError,readError};
    });
    if(!result)return;const {catalog,selected,doc,guide,sourceError,readError}=result.value,dialog=result.surface;
    dialog.replaceChildren();dialog.classList.remove('mission-dialog-configuration','mission-dialog-billing');dialog.classList.add('mission-dialog-reader');
    const heading=node('header'),chooser=node('nav','mission-source-documents'),body=node('div','mission-source-content markdown-body');
    heading.append(node('h2','',worker.name+' · Instructions'),
      button(operating?'Refresh guide':'Refresh source',()=>guidance(worker,session,document)),
      button('Close',()=>closeReader(dialog),'mission-dialog-close'));
    chooser.setAttribute('aria-label','Instruction documents');
    const groups=node('nav','mission-source-groups'),current=catalog?.documents.find(entry=>entry.id===selected);
    groups.setAttribute('aria-label','Instruction categories');
    const platform=button('Operating guide',()=>guidance(worker,session,'operating'));
    platform.prepend(icon('guidance'));platform.setAttribute('aria-pressed',String(operating));groups.append(platform);
    for(const group of ['persona','work','methods','domains','phases','rules'] as const) {
      const entries=catalog?.documents.filter(entry=>entry.group===group)??[];
      if(!entries.length)continue;
      const choose=button(group[0].toUpperCase()+group.slice(1),()=>guidance(worker,session,entries[0].id));
      choose.prepend(icon(group));choose.setAttribute('aria-pressed',String(current?.group===group));groups.append(choose);
      if(current?.group===group&&entries.length>1)for(const entry of entries) {
        const file=button(entry.label,()=>guidance(worker,session,entry.id));file.title=entry.path;
        file.setAttribute('aria-pressed',String(entry.id===selected));chooser.append(file);
      }
    }
    chooser.hidden=!chooser.childElementCount;
    dialog.append(heading,operating
      ?node('p','mission-source-caption','Current platform guidance · not a historical request or loaded Agent instructions.')
      :sourceCaption(worker,session));
    if(sourceError)dialog.append(node('p','mission-form-error',sourceError));
    if(!operating&&catalog){
      const research=catalog.research.enabled;
      const researchStatus=node('p','mission-research-status',research
        ?'Research source enabled · source defaults: '+catalog.research.domain+' / '+catalog.research.phase+'. Source edits require /agent reload in the same Session.'
        :'Research is not enabled in this source definition. No domain or phase instructions are declared.');
      researchStatus.prepend(icon('domains'));
      const rsi=node('details','mission-source-rsi');
      rsi.append(node('summary','','Source RSI '+(catalog.rsi.enabled?'enabled':'disabled')),
        node('p','','Persona: '+(catalog.rsi.persona?'enabled':'disabled')+' · Methods: '+(catalog.rsi.methods?'enabled':'disabled')
          +' · Active improvement: '+(catalog.rsi.improvement?'enabled':'disabled')
          +'. Source settings only; the current Session binding may differ. Changing RSI availability or active improvement requires a new Session.'
          +(catalog.builtin?' To enable RSI, use an external Agent definition and start a new Session.':'')));
      dialog.append(node('p','mission-source-access',catalog.builtin?'Built-in instructions · read only.':worker.commander?'You manage the main Session’s instructions.':'Read only · the main Session manages this specialist’s persona and methods.'),researchStatus,rsi);
    }
    dialog.append(groups,chooser);
    if(guide){
      dialog.append(node('p','mission-source-access','Read only · included with the next non-command message.'));
      renderMarkdown(body,guide.text);
    }else if(doc){
      dialog.append(node('p','mission-source-path',doc.path));
      renderMarkdown(body,doc.text);
    }else body.append(node('p','mission-form-error',readError??sourceError??'This definition has no Markdown instruction documents.'));
    dialog.append(body);
    if(doc&&worker.commander&&catalog&&!catalog.builtin){const actions=node('div','mission-actions mission-source-actions');actions.append(button('Edit source',()=>{
      if(dialog instanceof HTMLDialogElement)dialog.close();
      form(worker.name+' · Edit '+doc.path,[sourceCaption(worker,session),
        node('p','mission-source-caption','Save the source, then send /agent reload in the main conversation to adopt the revised instructions.'),field('text','Instruction source',true,doc.text)],async get=>{
        await command({action:'worker.guidance',worker:worker.id,document:selected,text:get('text'),revision:doc.revision});
        if(dialog===readerPage&&!readerPage.hidden&&body.isConnected)void guidance(worker,session,selected).catch(onError);
      },'Save source');
    }));dialog.append(actions);}
    showReader(dialog);
  }
  async function configuration(worker:WorkerView,session:string|null) {
    const result=await readDialog(worker.name+' · Configuration',()=>Promise.all([
      missionSettings(worker.id),
      api<GuidanceCatalog>('/api/missions/guidance?worker='+encodeURIComponent(worker.id)),
    ]));
    if(!result)return;const [settings,catalog]=result.value,dialog=result.surface;
    const text=settings.applied?.current??settings.current,vision=settings.applied?.vision??settings.vision;
    const image=vision.current;
    const route={primary_direct:'Use text model',secondary_tool:'Dedicated vision model',disabled:'Off',unavailable:'Unavailable'}[vision.route];
    dialog.replaceChildren();dialog.classList.remove('mission-dialog-configuration','mission-dialog-billing');dialog.classList.add('mission-dialog-reader');
    const heading=node('header'),body=node('div','mission-configuration-content');
    heading.append(node('h2','',worker.name+' · Configuration'),button('Close',()=>closeReader(dialog),'mission-dialog-close'));
    body.append(pair('Identity',worker.id),pair('Purpose',worker.purpose),pair(settings.applied?'Active text model':'Saved text model',text.model),
      pair('Text reasoning',text.effort?effortLabel(text.effort):'Provider default'),pair('Text provider',settings.applied?.provider??settings.provider),
      pair('Vision routing',(vision.mode==='auto'?'Automatic · ':'')+route),pair('Vision model',vision.model??'Not active'),
      pair('Vision reasoning',image?(image.effort?effortLabel(image.effort):'Provider default'):'Not active'),
      pair('Configuration status',settings.update.message),
      ...(settings.applied&&settings.update.status!=='applied'?[pair('Saved text model',settings.current.model),
        pair('Saved text reasoning',settings.current.effort?effortLabel(settings.current.effort):'Provider default'),
        pair('Saved vision model',settings.vision.model??'Off')]:[]),
      pair('Persona RSI',catalog.rsi.persona?'Enabled':'Disabled'),pair('Method RSI',catalog.rsi.methods?'Enabled':'Disabled'),
      pair('Improvement RSI',catalog.rsi.improvement?'Enabled':'Disabled'),pair('Agent definition',worker.definition),
      pair('Configuration file',worker.config),pair('Execution project',worker.project));
    dialog.append(heading,sourceCaption(worker,session),node('p','mission-source-access',worker.commander?
      'You select the main Session’s models and reasoning effort.':'Read only · the main Session selects this specialist’s configuration.'),body);
    if(worker.commander){const actions=node('div','mission-actions mission-source-actions');actions.append(button('Models',()=>configure(state!.workers.find(w=>w.id===worker.id)!)));
      if(session&&session===worker.session)actions.append(button(worker.connected?'Full configuration':'Reopen Session to configure',async()=>{
        if(!worker.connected)await command({action:'worker.open',worker:worker.id});
        if(body.isConnected&&!dialog.hidden&&(!(dialog instanceof HTMLDialogElement)||dialog.open))
          fullConfiguration(state!.workers.find(w=>w.id===worker.id)!,session,dialog);
      },'mission-primary'));
      dialog.append(actions);}
    showReader(dialog);
  }
  function fullConfiguration(worker:WorkerView,session:string,dialog:HTMLElement=readerSurface()) {
    const key=worker.id+':'+session;
    let editor=configurationEditors.get(key);
    if(!editor){
      editor=createSessionConfiguration(session,{
        endpoint:path=>{const url=new URL(path,location.origin);url.pathname=url.pathname.replace('/api/','/api/missions/configuration/');url.searchParams.set('worker',worker.id);url.searchParams.set('session',session);return url.pathname+url.search;},
        onAuthorized:()=>{navigate('configuration',worker.id,session);fullConfiguration(state!.workers.find(w=>w.id===worker.id)!,session,readerPage);window.focus();},
      });
      configurationEditors.set(key,editor);
    }
    dialog.replaceChildren();dialog.classList.remove('mission-dialog-billing');dialog.classList.add('mission-dialog-reader','mission-dialog-configuration');
    const heading=node('header');heading.append(node('h2','',worker.name+' · Full configuration'),button('Close',()=>closeReader(dialog),'mission-dialog-close'));
    dialog.append(heading,sourceCaption(worker,session),editor.root);
    dialog.scrollTop=0;
    activeConfiguration={editor,worker:worker.id,session};
    editor.describe(worker.name,worker.ready,worker.settings?.update);editor.show();
    showReader(dialog);
  }
  async function billing(worker:WorkerView,session:string,byTask=false) {
    const result=await readDialog(worker.name+' · Billing',()=>api<{statement:StatementState;tasks:TaskUsage}>('/api/missions/billing?'+new URLSearchParams({worker:worker.id,session})));
    if(!result)return;const doc=result.value,dialog=result.surface;
    dialog.replaceChildren();dialog.classList.remove('mission-dialog-configuration');dialog.classList.add('mission-dialog-reader','mission-dialog-billing');
    const heading=node('header'),tabs=node('nav','mission-billing-tabs'),layout=node('div','mission-billing-layout'),directory=node('section','mission-billing-tasks'),paper=node('div');
    const actions=node('div','mission-actions');actions.append(button('Refresh receipt',()=>billing(worker,session,byTask)),button('Close',()=>closeReader(dialog),'mission-dialog-close'));
    heading.append(node('h2','',worker.name+' · Billing'),actions);
    directory.append(node('h3','','Session tasks'),node('p','task-directory-status'),button('Retry',()=>{}),node('div','task-bill-list'));
    directory.querySelector('p')!.setAttribute('role','status');directory.hidden=true;
    const render=setupStatement(paper,'mission-billing'),tasks=setupTaskBills(directory,paper,render,async()=>doc.tasks);
    const sessionTab=button('Session receipt',()=>selectReceipt(false)),taskTab=button('Task receipts',()=>selectReceipt(true));
    sessionTab.prepend(icon('billing'));taskTab.prepend(icon('work'));
    tabs.setAttribute('aria-label','Session billing views');tabs.append(sessionTab,taskTab);
    function selectReceipt(nextByTask:boolean){
      byTask=nextByTask;
      sessionTab.setAttribute('aria-pressed',String(!byTask));taskTab.setAttribute('aria-pressed',String(byTask));
      directory.hidden=!byTask;layout.classList.toggle('is-task',byTask);
      if(byTask)void tasks.update(doc.statement);else{tasks.hide();paper.hidden=false;render(doc.statement);}
    }
    layout.append(directory,paper);dialog.append(heading,node('p','mission-source-caption',worker.id+' · '+session),
      node('p','mission-source-access','Provider-reported tokens for this Session. No monetary price has been supplied.'),tabs,layout);
    dialog.addEventListener('close',()=>tasks.hide(),{once:true});selectReceipt(byTask);
    showReader(dialog);
  }
  function badge(text:string,state=text) {const tag=node('span','mission-badge',label(text));tag.dataset.state=state;return tag;}
  function mainControls(worker:WorkerView) {
    dialog.classList.remove('mission-dialog-reader','mission-dialog-configuration','mission-dialog-billing');
    const heading=node('header'),controls=node('div','mission-main-controls');
    heading.append(node('h2','','Main Session controls'),button('Close',()=>dialog.close(),'mission-dialog-close'));
    controls.append(button('Models',()=>configure(state!.workers.find(w=>w.id===worker.id)!)));
    const actions:[string,()=>Promise<unknown>][]=[
      ['Request stop',()=>command({action:'worker.stop',worker:worker.id})],
      ['Reopen Session',()=>command({action:'worker.open',worker:worker.id})],
      ['New Session',async()=>{const origin={view,worker:selectedWorker,session:selectedSession,selection:mapSelection};await command({action:'worker.open',worker:worker.id,new_session:true});
        if(!root.hidden&&view===origin.view&&selectedWorker===origin.worker&&selectedSession===origin.session&&mapSelection===origin.selection)navigate(view,worker.id,null);}],
    ];
    if(worker.recoveryRequired&&worker.recovery!=='context')actions.push(['Resume after stop',()=>command({action:'worker.send',worker:worker.id,text:'/resume'})]);
    for(const [title,run] of actions)controls.append(button(title,async()=>{dialog.close();await run();}));
    dialog.replaceChildren(heading,controls);dialog.showModal();
  }
  function prose(text:string){const body=node('div','mission-prose');richText(body,text,onError);return body;}
  function pair(name:string,value:string){const row=node('div','mission-pair');row.append(node('span','',name),node('strong','',value));return row;}

  function renderHeader(mission:Mission|undefined) {
    const context=inspectedIdentity(mission);
    const revision=JSON.stringify([mission?.id,mission?.pendingStart,mission?.limits,mission?.acceptance,state!.missions.map(m=>[m.id,m.title,m.goal,m.state]),view,context?.worker.id,context?.session,state!.workers.map(w=>[w.id,w.name,w.session,w.sessions,w.sessionStates,workerStatus(w)]),windows.maximized,
      ['map','reader','activity','overview'].map(id=>windows.isVisible(id))]);
    if(headerKey===revision)return;headerKey=revision;
    const query=new URLSearchParams();
    if(context){query.set('worker',context.worker.id);if(context.session)query.set('session',context.session);}
    if(mission)query.set('mission',mission.id);
    for(const link of navigation.querySelectorAll<HTMLAnchorElement>('a')){
      const id=link.dataset.missionView!;link.href=(id==='map'?'/missions':'/missions/'+id)+(query.size?'?'+query:'');
      if(id===view)link.setAttribute('aria-current','page');else link.removeAttribute('aria-current');
    }
    const briefOpen=header.querySelector<HTMLDetailsElement>('.mission-brief')?.open??false;
    header.replaceChildren();const title=node('div','mission-heading');
    const empty=state!.missions.length===0;
    header.hidden=empty&&view==='map';
    intro.hidden=!header.hidden;
    title.append(node('h2','',mission?.title??(empty?'No mission yet':'Choose a mission')));
    if(mission){const brief=node('details','mission-brief'),caption=node('summary');brief.open=briefOpen;
      caption.setAttribute('aria-label','Mission brief');caption.append(icon('work'),node('span','',mission.goal));
      const terms=node('div','mission-contract');
      terms.append(node('p','',mission.goal));
      if(mission.limits)terms.append(node('strong','','Permissions and limits'),node('p','',mission.limits));
      const criteria=node('ol');
      for(const criterion of mission.acceptance)criteria.append(node('li','',criterion));
      terms.append(node('strong','','Acceptance criteria'),criteria);
      brief.append(caption,terms);title.append(brief);
    }
    const actions=node('div','mission-actions mission-header-actions');
    actions.append(missionChooser.button);
    const create=button('',newMission,'mission-primary');create.append(icon('plus'),node('span','','New mission'));actions.append(create);
    if(mission?.pendingStart) {
      const pending=mission.pendingStart;
      title.append(node('p','',pending.error??(pending.requested?'Waiting for the current Session to settle.':'Awaiting mission start.')));
      actions.append(button(pending.requested?'Hold start':'Start mission',()=>command({action:pending.requested?'mission.pause':'mission.resume',mission:mission.id})));
      if(pending.error&&pending.selection)actions.append(button('Start with current settings',()=>command({action:'mission.resume',mission:mission.id,selection:null})));
    } else if(mission&&mission.state!=='completed')actions.append(button(mission.state==='paused'?'Resume dispatch':'Pause dispatch',()=>command({action:'mission.'+(mission.state==='paused'?'resume':'pause'),mission:mission.id})));
    header.append(title,actions);
    missionChooser.update(state!.missions,mission?.id??null);
    toolbar.replaceChildren();const tabs=node('nav','mission-tabs');tabs.setAttribute('aria-label','Command workspace views');
    for(const [key,name,symbol] of views.filter(([id])=>!readerViews.includes(id))){
      const tab=button('',()=>navigate(key,context?.worker.id,context?.session));
      tab.title=name;tab.append(icon(symbol),node('span','',name));tab.setAttribute('aria-pressed',String(view===key));tabs.append(tab);
    }
    const controls=node('div','mission-actions mission-toolbar-tools');
    const manage=button('',()=>sessionManager.open());
    manage.title='Manage Sessions';manage.setAttribute('aria-label',manage.title);
    manage.classList.add('mission-manage');
    manage.append(icon('archive'),node('span','','Manage'));
    tabs.append(manage);
    if(context){
      const {worker,session}=context,caption=node('span','mission-toolbar-context');
      caption.append(node('strong','',worker.name),node('span','',session?'Session '+(worker.sessions.indexOf(session)+1):'Not started'));
      caption.title=worker.id+' · '+(session??'Not started');
      const settings=button('',()=>readerViews.includes(view)?navigate('configuration',worker.id,session):configuration(worker,session)),
        receipt=button('',()=>readerViews.includes(view)?navigate('billing',worker.id,session):billing(worker,session!));
      settings.append(icon('settings'));receipt.append(icon('billing'));settings.title='Configuration · '+worker.name;receipt.title='Billing · '+worker.name;
      settings.setAttribute('aria-label','Open configuration for '+worker.name);receipt.setAttribute('aria-label','Open billing for '+worker.name);receipt.disabled=session===null;
      controls.append(caption,settings,receipt);
    }
    if((view!=='map'||mission)&&!sessionViews.includes(view)){
      const menu=node('details','mission-window-menu'),caption=node('summary');caption.title='Panels';caption.append(icon('grid'),node('span','','Panels'),icon('chevron'));menu.append(caption);
      const choices=node('div','mission-window-choices');
      for(const [id,name,symbol] of [['map','Task map','grid'],['reader','Conversation & results','persona'],['activity','Mission activity','phases'],['overview','Mission overview','work']]){
        const choice=node('label'),input=node('input');input.type='checkbox';input.checked=windows.isVisible(id);
        input.onchange=()=>windows.setVisible(id,input.checked);choice.append(input,icon(symbol),node('span','',name));choices.append(choice);
      }
      const reset=button('Reset layout',()=>windows.reset(),'reset-layout');reset.prepend(icon('refresh'));
      choices.append(reset);menu.append(choices);controls.append(menu);
    }
    toolbar.append(tabs,controls);
    contextBar.replaceChildren();contextBar.hidden=!context||!sessionViews.includes(view);
    if(context&&!contextBar.hidden){
      const {worker,session}=context,identity=node('nav','mission-identity-switcher'),children=node('div','mission-identity-children');
      identity.setAttribute('aria-label','Session identities');
      for(const member of state!.workers){
        const choice=button('',()=>navigate(view,member.id,null),'mission-identity-choice');
        choice.dataset.worker=member.id;choice.setAttribute('aria-pressed',String(member.id===worker.id));
        choice.title=(member.commander?'Main Session · ':'Child Session · ')+member.name;
        choice.append(icon(member.commander?'persona':'phases'),node('span','',member.name));
        (member.commander?identity:children).append(choice);
      }
      identity.append(children);
      const ownership=node('span','mission-context-ownership',worker.commander?'Main Session · managed by you':'Main → '+worker.name+' · read only');
      ownership.prepend(icon(worker.commander?'persona':'phases'));contextBar.append(identity,sessionPicker.button,ownership);
      sessionPicker.update(state!.workers,worker.id,session);
    }
  }
  function inspectedIdentity(mission:Mission|undefined) {
    let id=selectedWorker??mission?.commander,session:string|null|undefined=selectedSession;
    if(view==='map'&&mapSelection){
      if(mapSelection.kind==='task'){const task=state!.items.find(item=>item.id===mapSelection!.id)!,attempt=state!.attempts.findLast(a=>a.item===task.id);id=attempt?.worker??task.worker??undefined;session=attempt?.session;}
      else if(mapSelection.kind==='report'){const attempt=state!.attempts.find(a=>a.report===mapSelection!.id)!;id=attempt.worker;session=attempt.session;}
      else {id=mapSelection.id;if(mapSelection.kind!=='memory')session=selectedSession;}
    }
    const worker=state!.workers.find(worker=>worker.id===id);
    return worker?{worker,session:session??worker.session}:undefined;
  }
  function renderSidePanels(mission:Mission|undefined) {
    if(!summary.closest('[hidden]'))renderOverview(mission);
    if(timeline.open)renderTimeline();
  }
  function renderTimeline(){
    const {revision,events}=state!;
    // The snapshot revision is the sequence of the last stored event.
    if(timeline.closest('[hidden]')||timelineRevision===revision&&timelineMission===selectedMission)return;
    const rows=document.createDocumentFragment();
    for(let i=events.length-1;i>=0&&rows.childElementCount<50;i--){
      const event=events[i];
      if(selectedMission&&event.mission&&event.mission!==selectedMission)continue;
      const row=node('div','mission-event');
      row.append(node('time','',new Date(event.time).toLocaleTimeString()),node('span','',event.kind),node('p','',event.text));
      rows.append(row);
    }
    timelineRows.replaceChildren(rows);
    timelineRevision=revision;timelineMission=selectedMission;
  }
  function renderOverview(mission:Mission|undefined) {
    renderReport(mission);
    overview.replaceChildren();if(!mission)return;
    const tasks=state!.items.filter(i=>i.mission===mission.id),ids=new Set(tasks.map(item=>item.id));
    const attempts=state!.attempts.filter(a=>ids.has(a.item));
    const accepted=tasks.filter(i=>i.state==='accepted').length,commander=state!.workers.find(w=>w.id===mission.commander)!;
    const commandCard=node('div','mission-command-card'),identity=node('div');
    const status=workerStatus(commander);
    const message={ready:'Ready · persistent identity',working:'Working on the mission',recovery:'Recovery required',disconnected:'Session available to reopen'};
    identity.append(node('span','mission-kicker','COMMANDER'),node('h3','',commander.name),node('p','',message[status]));
    const controls=node('div','mission-actions');controls.append(button('Message commander',()=>openSession(commander.id)),button('Models',()=>configure(commander)),
      button('Open Session',()=>navigate('sessions',commander.id,null)));
    commandCard.append(icon('phases'),identity,controls);
    const stats=node('div','mission-stats');
    for(const [value,title] of [[accepted+' / '+tasks.length,'Accepted work items'],[String(tasks.filter(i=>i.state==='running').length),'Executing'],
      [String(tasks.filter(i=>['review','awaiting_report','unknown','failed'].includes(i.state)).length),'Need attention'],
      [count(attempts.flatMap(a=>a.usage).reduce((sum,u)=>sum+u.input_tokens+u.output_tokens,0)),'Child task tokens']]){
      const stat=node('div');stat.append(node('strong','',value),node('span','',title));stats.append(stat);
    }
    if(view!=='map')overview.append(commandCard);
    overview.append(stats);
  }
  function renderReport(mission:Mission|undefined) {
    const sameMission=displayedReport?.id===mission?.id;
    if(sameMission&&displayedReport?.report===mission?.report&&
       JSON.stringify(displayedReport?.unmet_criteria)===JSON.stringify(mission?.unmet_criteria))return;
    displayedReport=mission;
    if(!mission?.report){finalReport.replaceChildren();return;}
    const report=node('details','mission-final-report');
    report.open=sameMission&&!!finalReport.querySelector('details')?.open;
    report.append(node('summary','',mission.unmet_criteria?.length?'Final report · unmet criteria':'Final mission report'),prose(mission.report));
    if(mission.unmet_criteria?.length)report.append(pair('Unmet criteria',mission.unmet_criteria.join(' · ')));
    finalReport.replaceChildren(report);
  }
  function renderMap(mission:Mission|undefined) {
    surface.className='mission-surface mission-map-host';
    if(!mission)return;
    if(surface.firstElementChild!==map.element)surface.replaceChildren(map.element);
    map.update(state!,mission,mapSelection);
    if(locateLinkedTask){
      locateLinkedTask=false;
      if(mapSelection?.kind==='task')map.focusSelection();
    }
    if(!mapSelection||mapSelection.kind==='memory'){
      const worker=state!.workers.find(w=>w.id===(selectedWorker??mission.commander))!;
      selectedWorker=worker.id;void renderSessionDetail(worker).catch(onError);return;
    }
    if(mapSelection.kind==='commander'||mapSelection.kind==='worker'||mapSelection.kind==='report') {
      selectedWorker=mapSelection.kind==='report'?state!.attempts.find(a=>a.report===mapSelection!.id)!.worker:mapSelection.id;
      void renderSessionDetail(state!.workers.find(w=>w.id===selectedWorker)!).catch(onError);
    } else {
      selectedTask=mapSelection.id;
      renderTaskDetail(state!.items.find(i=>i.id===selectedTask)!);
    }
  }
  function leaveSessionDetail(){
    picker.close();
    updateComposer=undefined;
    for(const audio of detail.querySelectorAll('audio'))audio.pause();
    for(const cached of transcripts.values())if(detail.contains(cached.element)){
      cached.top=cached.element.scrollTop;
      cached.access.suspend();
    }
  }
  function renderTaskDetail(item:WorkItem) {
    detail.hidden=false;
    if(detail.contains(document.activeElement)&&document.activeElement?.tagName==='TEXTAREA')return;
    const attempt=state!.attempts.findLast(a=>a.item===item.id),report=attempt?.report?state!.reports.find(r=>r.id===attempt.report):undefined;
    const readiness=state!.graph.tasks.find(task=>task.item===item.id),worker=state!.workers.find(worker=>worker.id===item.worker);
    const dependencies=state!.items.filter(task=>item.dependencies.includes(task.id)),dependents=state!.items.filter(task=>task.dependencies.includes(item.id));
    const eligible=state!.workers.filter(worker=>item.eligibleWorkers?.includes(worker.id));
    const activity=worker&&item.state==='running'?activityLabel(worker):undefined;
    const verifies=state!.graph.paths.filter(path=>path.ends.includes(item.id)).map(path=>path.criterion);
    const key=JSON.stringify([item,attempt,report,readiness,verifies,[...dependencies,...dependents].map(task=>[task.id,task.title,task.state]),worker?.name,activity,eligible.map(worker=>worker.name)]);if(detailKey===key)return;detailKey=key;
    if(detail.dataset.kind==='session')leaveSessionDetail();
    detail.dataset.kind='task';
    const expanded=detail.dataset.task===item.id&&detail.querySelector<HTMLDetailsElement>('.mission-task-metadata')?.open;
    if(detail.dataset.task!==item.id){detail.dataset.task=item.id;detail.scrollTop=0;revealPaperContent(detail);}
    detail.replaceChildren(node('span','mission-kicker','TASK GRAPH'),node('h3','',item.title),badge(item.state));
    const overview=node('div','mission-task-overview'),stages=node('ol','mission-task-stages');stages.setAttribute('aria-label','Recorded task stages');
    for(const [title,observed] of [['Published',item.dispatched],[item.eligibleWorkers?'Claimed':'Assigned',item.state!=='queued'&&Boolean(attempt)],['Reported',item.state!=='queued'&&Boolean(report)],['Accepted',item.state==='accepted']] as const){
      const stage=node('li');stage.dataset.observed=String(observed);stage.append(node('i','',observed?'✓':'○'),node('span','',title));stages.append(stage);
    }
    overview.append(stages);
    const progress=node('div','mission-task-readiness');progress.dataset.ready=String(readiness?.ready===true);
    const signal=taskSignal(item,readiness,report);
    progress.append(icon(readiness?.ready?'work':'phases'),node('span','',signal?signal.status+' · '+signal.detail:
      readiness?.ready?(item.eligibleWorkers?'Ready to claim':'Ready to dispatch'):readiness?.reason??label(item.state)));
    overview.append(progress,pair(item.eligibleWorkers?'Claimed by':'Assigned to',worker?.name??'Unclaimed'));detail.append(overview);
    if(activity)overview.append(pair('Activity',activity));
    if(readiness?.needsPlan)overview.append(pair('Next step','Awaiting a decision from the commander'));
    if(verifies.length)overview.append(pair('Verifies',verifies.join(' · ')));
    const receipt=readiness?.receipt??attempt?.checkpoint?.receipt;
    if(receipt)overview.append(pair('Tool result',receipt.name+' · '+receipt.status+' · '+new Date(receipt.time).toLocaleTimeString()));
    if(attempt?.checkpoint)overview.append(pair(attempt.checkpoint.notified?'Checkpoint raised':'Checkpoint',
      new Date(attempt.checkpoint.notified??attempt.checkpoint.due).toLocaleString()));
    const inspectTask=(target:WorkItem)=>{
      mapSelection={kind:'task',id:target.id};detailKey='';
      const mission=state!.missions.find(mission=>mission.id===item.mission);renderHeader(mission);renderMap(mission);map.focusSelection();
    };
    if(item.question) {
      const finding=node('section','mission-route');
      finding.append(node('strong','',item.proposition?'Proposition':'Exploration'),node('p','',item.question));
      if(item.proposition)finding.append(pair('Version',item.proposition.version),pair('Boundary',item.proposition.boundary),pair('Deciding check',item.proposition.check));
      if(report)finding.append(node('p','',report.summary));
      detail.append(finding);
    }
    if(item.stop)detail.append(pair('Branch disposition',readable(item.stop.kind)),prose(item.stop.reason));
    if(item.stop?.reopen_condition)detail.append(pair('Reopen condition',item.stop.reopen_condition));
    if(item.closedBy)detail.append(pair('Closed with dependency',item.closedBy));
    if(item.supersededBy)detail.append(pair('Superseded by',item.supersededBy));
    if(readiness?.waitingDecision) {
      const pending=node('section','mission-route');pending.dataset.pending='true';
      pending.append(node('strong','','Awaiting decision'));
      for(const source of dependencies.filter(d=>readiness.waitingDecision!.includes(d.id))) {
        pending.append(button(source.question!,()=>inspectTask(source),'mission-dependency'));
      }
      detail.append(pending);
    }
    for(const [index,decision] of (item.decisions??[]).toReversed().entries()) {
      const route=node('section','mission-route');
      route.append(node('strong','',index||!item.dispatched?'Previous decision':'Route decision'),
        node('time','',new Date(decision.time).toLocaleString()),node('p','',decision.reason));
      for(const id of decision.reports) {
        const source=state!.attempts.find(row=>row.report===id)!;
        const target=dependencies.find(task=>task.id===source.item)!;
        const link=button('',()=>inspectTask(target),'mission-dependency');
        link.append(icon('requests'),node('span','',target.title),node('small','',short(id)));link.title=id;route.append(link);
      }
      detail.append(route);
    }
    if(item.reframe) {
      const route=node('section','mission-route');
      route.append(node('strong','','Independent route'),node('p','',item.reframe.reason));
      for(const id of item.reframe.reports) {
        const source=state!.attempts.find(row=>row.report===id)!;
        const prior=state!.items.find(task=>task.id===source.item)!;
        route.append(button('Reconsidered · '+prior.title,()=>inspectTask(prior),'mission-dependency'));
      }
      detail.append(route);
    }
    const actions=node('div','mission-actions');
    const knowledge=workspaceLink('knowledge','Related knowledge',{mission:item.mission,task:item.id});
    knowledge.className='mission-button';knowledge.prepend(icon('knowledge'));actions.append(knowledge);
    const reasoning=workspaceLink('knowledge','Reasoning map',{mission:item.mission,view:'reasoning',step:item.id});
    reasoning.className='mission-button';reasoning.prepend(icon('path'));actions.append(reasoning);
    const locate=button('Locate on map',()=>map.focusSelection());locate.prepend(icon('grid'));actions.append(locate);
    if(attempt?.session)actions.append(button('View conversation',()=>{
      selectedWorker=attempt.worker;selectedSession=attempt.session!;sessionTab='conversation';selectedReport=null;
      mapSelection={kind:'worker',id:attempt.worker};detailKey='';const mission=state!.missions.find(m=>m.id===item.mission);renderHeader(mission);renderMap(mission);
    }));
    if(report)actions.append(button('View report',()=>{
      selectedWorker=attempt!.worker;selectedSession=attempt!.session!;sessionTab='results';selectedReport=report.id;
      mapSelection={kind:'report',id:report.id};detailKey='';const mission=state!.missions.find(m=>m.id===item.mission);renderHeader(mission);renderMap(mission);
    }));
    detail.append(actions,node('h4','','Objective'),prose(item.objective),node('h4','','Acceptance criteria'));
    const list=node('ul','mission-checklist');for(const criterion of item.acceptance){const result=report?.checks.find(c=>c.criterion===criterion);list.append(node('li','',(result?.result==='passed'?'✓ ':'○ ')+criterion));}detail.append(list);
    for(const [heading,description,tasks] of [['Depends on','Task dependencies',dependencies],['Unlocks next','Dependent tasks',dependents]] as const){
      if(!tasks.length)continue;
      const links=node('div','mission-dependencies');links.setAttribute('aria-label',description);
      for(const target of tasks){
        const choice=button('',()=>inspectTask(target),'mission-dependency');
        choice.dataset.task=target.id;choice.append(icon('phases'),node('span','',target.title),badge(target.state));links.append(choice);
      }
      detail.append(node('h4','',heading),links);
    }
    if(eligible.length)detail.append(pair('Eligible Sessions',eligible.map(worker=>worker.name).join(' · ')));
    if(item.inputs.length)detail.append(node('h4','','Inputs'),prose(item.inputs.join('\n')));
    if(item.resources.length)detail.append(node('h4','','Exclusive resources'),prose(item.resources.join('\n')));
    const metadata=node('details','mission-task-metadata');metadata.append(node('summary','','Execution details'),pair('Task ID',item.id));
    if(expanded)metadata.open=true;
    metadata.append(pair('Context mode',readable(item.context_mode??'shared')));
    if(item.knowledge_refs?.length)metadata.append(pair('Project references',item.knowledge_refs.join(' · ')));
    for(const pin of item.inputPins??[])metadata.append(pair('Pinned input',pin.path),pair('SHA-256',pin.hash));
    if(item.task_selection!==undefined)metadata.append(pair('Context selection',item.task_selection?'On · requested by commander':'Off · local context'));
    if(attempt){metadata.append(pair('Session',attempt.session??'Unconfirmed'),pair('Configuration',attempt.configRevision??'Unconfirmed'));
      metadata.append(pair('Attempt',attempt.id));
      for(const [index,config] of attempt.configurations.entries())if(index>0&&config.task_selection!==undefined)
        metadata.append(pair('Follow-up '+index,config.task_selection?'Context selection on':'Local context'));
      for(const source of attempt.sources??[])metadata.append(pair('Input',source.path),pair('Report',source.report),pair('SHA-256',source.hash));
      detail.append(node('h4','','Latest attempt'),pair('Executed model',attempt.model??'Unconfirmed'));
      if(attempt.model)detail.append(pair('Reasoning effort',attempt.effort?effortLabel(attempt.effort):'Provider default'));
      if(attempt.claimTiming) {
        const {wakeMs,selection}=attempt.claimTiming;
        detail.append(pair('Wake to claim',duration(wakeMs)));
        if(selection)detail.append(pair('History selection',duration(selection.ms)+' · '+selection.requests+
          (selection.requests===1?' request':' requests')+' · '+(selection.effort?effortLabel(selection.effort):'Provider default')));
      }
      if(attempt.error)detail.append(node('p','mission-form-error',attempt.error));}
    detail.append(metadata);
    if(report){detail.append(node('h4','','Task report'),pair('Report ID',report.id),prose(report.summary));
      for(const check of report.checks)detail.append(pair(check.criterion,check.not_applicable?'Not applicable · '+check.not_applicable:check.result));
      for(const [index,artifact] of report.artifacts.entries()){const link=node('a','mission-artifact',artifact.path);link.href='/api/missions/artifact?report='+encodeURIComponent(report.id)+'&index='+index;detail.append(link);}
      if(report.limitations.length)detail.append(node('h4','','Limitations'),prose(report.limitations.join('\n')));
      if(report.review)detail.append(node('h4','','Review'),prose(report.review));
    }
    const history=state!.attempts.filter(a=>a.item===item.id);if(history.length>1){detail.append(node('h4','','Attempt history'));for(const row of history){
      const entry=node('details');entry.append(node('summary','',row.started+' · '+label(row.state)));
      if(row.session)entry.append(button('View attempt conversation',()=>openSession(row.worker,row.session!)));
      const report=state!.reports.find(r=>r.id===row.report);if(report){
        entry.append(pair('Report ID',report.id),prose(report.summary),prose(report.review??'Pending review'));
        for(const check of report.checks)entry.append(pair(check.criterion,check.not_applicable?'Not applicable · '+check.not_applicable:check.result));
        for(const [index,artifact] of report.artifacts.entries()){const link=node('a','mission-artifact',artifact.path);link.href='/api/missions/artifact?report='+encodeURIComponent(report.id)+'&index='+index;entry.append(link);}
        if(report.limitations.length)entry.append(prose(report.limitations.join('\n')));
      }
      if(row.error)entry.append(prose(row.error));detail.append(entry);
    }}
  }
  function renderSessions() {
    surface.replaceChildren();surface.className='mission-surface mission-session-list';
    function chooseSession(worker:WorkerView,session?:string){
      sessionTab='conversation';selectedReport=null;navigate('sessions',worker.id,session??null);
    }
    for(const worker of state!.workers){const card=node('section','mission-worker');
      const top=node('header');top.append(node('h3','',worker.name),badge(workerStatus(worker)));
      card.append(top,node('p','',worker.purpose),node('small','',worker.id+' · '+worker.sessions.length+' Sessions'));
      const choose=button(worker.session?'Current Session':'View identity',()=>chooseSession(worker));card.append(choose);
      for(const session of [...worker.sessions].reverse().filter(id=>worker.sessionStates[id]==='active')){const link=button(short(session),()=>chooseSession(worker,session),'mission-session-link');link.title=session;card.append(link);}surface.append(card);
    }
    const selected=state!.workers.find(w=>w.id===selectedWorker)??state!.workers[0];
    if(selected){selectedWorker=selected.id;void renderSessionDetail(selected).catch(onError);}else detail.hidden=true;
  }
  function presentInput(row:HTMLElement,text:string) {
    const assignment=text.startsWith('Echidna work assignment\n')?'Task assignment':text.startsWith('Echidna mission assignment\n')?'Mission brief':text.startsWith('[Echidna graph wake;')?'Graph work available':text.startsWith('[Echidna host event')?'Coordination event':null;
    if(text.startsWith('[Echidna agent message from '))row.querySelector('header strong')!.textContent='Agent message';
    if(!assignment)return;
    row.querySelector('header strong')!.textContent='Mission control';
    const handoff=node('details','mission-handoff');handoff.append(node('summary','',assignment+' · original handoff'),node('pre','',text));
    row.querySelector('.message-body')!.replaceChildren(handoff);
  }
  async function renderSessionDetail(worker:WorkerView) {
    detail.hidden=false;detail.dataset.kind='session';delete detail.dataset.task;
    const session=selectedSession??worker.session,draftKey='session:'+worker.id+':'+session,key=draftKey+':'+(session===worker.session?'current':'history');
    let reader=transcripts.get(draftKey);
    if(!reader){
      detailKey='';
      const element=node('div','mission-transcript conversation-log'),source=new ConversationSource();
      const outputQuery=(call:string)=>new URLSearchParams({worker:worker.id,session:session!,call,preview:'1'});
      const access=commandAccess(element,'/api/missions/output?'+new URLSearchParams({worker:worker.id,session:session!,check:'1'}));
      reader={worker:worker.id,session,element,source,access,stage:transcriptStage(element),timing:turnClock(),top:0,again:false,render:createConversationRenderer(element,{onError,
        presentInput(row,input){
          presentInput(row,input.text);
          if(outbox?.worker===worker.id&&outbox.session===session&&input.inbox_id)outbox.displayedInput(input.inbox_id);
        },
        inspectCommand:access.inspectCommand,
        mediaSource:(source,blob)=>'/api/missions/media?'+new URLSearchParams({worker:worker.id,session:session!,source,...(blob?{blob}:{})}),
        onListChildren:call=>{const query=outputQuery(call);query.set('list','true');return api<ChildListReply>('/api/missions/output?'+query);},
        onReadOutput:(call,index)=>{const query=outputQuery(call);if(index!==null)query.set('child',String(index));return api<OutputReply>('/api/missions/output?'+query);},
      })};
      if(!session)element.append(node('p','mission-output-hint','This Session has not started yet.'));
    }
    // Keep a bounded working set of main/child readers, not every opened long history.
    transcripts.delete(draftKey);transcripts.set(draftKey,reader);
    if(transcripts.size>4){
      const [key,older]=transcripts.entries().next().value!;
      older.access.clear();transcripts.delete(key);
    }
    const opening=detailKey!==key;
    if(opening){
      leaveSessionDetail();
      detailKey=key;detail.replaceChildren();
      const head=node('header','mission-session-head'),heading=node('h3','sr-only',worker.name),status=node('span','mission-badge mission-session-status');
      status.setAttribute('role','status');
      const history=node('div','mission-history-picker');
      head.append(heading,history,status);
      const quick=node('div','mission-session-quick');
      quick.append(reader.timing.button);
      function shortcut(title:string,symbol:string,run:()=>void|Promise<void>){
        const action=button('',run);action.title=title;action.setAttribute('aria-label',title);action.append(icon(symbol));quick.append(action);return action;
      }
      shortcut('Memory','memory',()=>memory(state!.workers.find(w=>w.id===worker.id)!));
      shortcut('Instructions','guidance',()=>guidance(state!.workers.find(w=>w.id===worker.id)!,session));
      shortcut('Capabilities','capabilities',()=>navigate('capabilities',worker.id,session)).disabled=session===null;
      shortcut('Terminal','terminal',()=>navigate('terminal',worker.id,session)).disabled=session===null;
      shortcut('Configuration','settings',()=>configuration(state!.workers.find(w=>w.id===worker.id)!,session));
      shortcut('Billing','billing',()=>billing(state!.workers.find(w=>w.id===worker.id)!,session!)).disabled=session===null;
      if(worker.commander)shortcut('Main Session controls','menu',()=>mainControls(state!.workers.find(w=>w.id===worker.id)!)).classList.add('mission-worker-controls');
      else shortcut('Main conversation','home',()=>openSession(state!.workers.find(w=>w.commander)!.id));
      const tabs=node('nav','mission-session-tabs');tabs.setAttribute('role','tablist');tabs.setAttribute('aria-label','Session content');
      const conversation=node('section','mission-session-conversation'),results=node('section','mission-session-results');
      conversation.setAttribute('role','tabpanel');conversation.id='mission-conversation-panel';results.setAttribute('role','tabpanel');results.id='mission-results-panel';
      for(const [value,title] of [['conversation','Conversation'],['results','Results']] as const){const tab=button(title,()=>{sessionTab=value;selectedReport=null;syncSessionView(state!.workers.find(row=>row.id===worker.id)!,session);});tab.prepend(icon(value==='conversation'?'chat':'methods'));tab.setAttribute('role','tab');tab.dataset.tab=value;tab.setAttribute('aria-controls',value==='conversation'?conversation.id:results.id);tabs.append(tab);}
      const readError=node('div','mission-session-read-error');readError.hidden=true;readError.setAttribute('role','alert');
      conversation.append(readError,reader.stage);
      const capacity=contextCapacity(refresh,onError,worker.commander?
        (session,text)=>command({action:'worker.send',worker:worker.id,session,text}):undefined,worker.id);
      const updateCapacity=(w:WorkerView,locked:boolean)=>capacity.update({
        session:w.connected&&w.session===session?session:null,capacity:w.capacity,enabled:w.settings?.applied?.runtime.auto_compact,
        change:w.settings?.update,ready:w.ready,recovery:w.recovery,locked
      });
      if(outbox?.worker===worker.id&&outbox.session===session){
        const composer=node('form','mission-chat-composer composer'),input=node('textarea'),send=node('button','mission-primary','Send'),error=node('p','mission-form-error');
        error.setAttribute('role','alert');
        input.rows=1;input.placeholder='Message…';input.setAttribute('aria-label','Message to main Session');input.value=drafts.get(draftKey)?.text??'';send.type='submit';
        send.title='Send (⌘ Enter / Ctrl Enter)';
        send.setAttribute('aria-keyshortcuts','Meta+Enter Control+Enter');
        input.onkeydown=event=>{
          if(event.key==='Enter'&&(event.metaKey||event.ctrlKey)&&!event.isComposing&&event.keyCode!==229){
            event.preventDefault();
            if(!send.disabled)composer.requestSubmit();
          }
        };
        const options=node('div','composer-options mission-model-controls'),row=node('div','mission-compose-input');
        for(const role of ['text','vision'] as const){const choose=node('button','composer-option');choose.type='button';choose.dataset.role=role;choose.setAttribute('aria-label',role==='text'?'Text model':'Vision model');choose.setAttribute('aria-haspopup','dialog');choose.setAttribute('aria-expanded','false');choose.append(icon(role),node('span','composer-option-label'),node('span','composer-option-detail'));choose.onclick=()=>{void picker.open(choose,worker.id,role).catch(onError);};options.append(choose);}
        options.append(reasoningDisplayToggle(onError));
        mediaButtons(options,(button,role)=>{void picker.open(button,worker.id,role).catch(onError);});
        row.append(input,capacity.element,send);composer.append(row,options,error);
        let current=worker;
        const delivery=outbox,sending=()=>delivery.sending;
        const attachment=setupAttachment(composer,{key:()=>session,disabled:sending,
          audio:()=>!!current.settings?.media?.transcription.provider,changed:()=>updateSend(),error:onError});
        const recovery=setupRecovery(composer,text=>{
          reader.element.scrollTop=reader.element.scrollHeight;
          return command({action:'worker.send',worker:worker.id,session,text});
        },onError);
        const updateSend=()=>{
          const {settings}=current,locked=sending()||savingModel;
          updateCapacity(current,locked);
          const route=(settings?.queued?settings:settings?.applied??settings)?.vision.route;
          const blocked=attachment.needsVision(current.recovery?undefined:route,locked);
          send.disabled=locked||blocked||!acceptsDraft(current.recovery,input.value)||(!!current.recovery&&!current.ready);
        };
        input.oninput=()=>{
          drafts.set(draftKey,{text:input.value});
          // Only recovery mode restricts the text to specific commands.
          if(current.recovery)updateSend();
        };
        updateComposer=(next=current)=>{
          current=next;
          options.inert=savingModel;
          send.ariaBusy=String(sending());
          attachment.render();
          recovery(current.recovery,current.ready&&!savingModel&&!sending(),reader.element,current.capacity);
          updateSend();
        };
        composer.onsubmit=async event=>{
          event.preventDefault();
          if(send.disabled||!input.value.trim())return;
          const text=input.value,submitted=drafts.get(draftKey);
          if(document.activeElement===send)input.focus({preventScroll:true});
          const file=current.recovery?undefined:attachment.file(session!);
          delivery.start(text,file?.name);updateComposer!();error.textContent='';
          let receipt:{id:string}|undefined;
          try{
            receipt=await sendMessage(worker.id,session,text,file);
            if(file)attachment.clear(session!);
            // A replacement form may already hold a new draft, even with identical text.
            if(drafts.get(draftKey)===submitted){
              drafts.delete(draftKey);
              if(detailKey===key)at<HTMLTextAreaElement>('.mission-chat-composer textarea',detail).value='';
            }
          }catch(cause){
            if(detailKey===key)at('.mission-chat-composer .mission-form-error',detail).textContent=cause instanceof Error?cause.message:String(cause);
            else onError(cause);
            return;
          }finally{
            delivery.finish(receipt?.id);
            if(detailKey===key)updateComposer!();
          }
          // Start the visible Session's delta before the map read, without forcing layout after clearing the draft.
          if(current.ready&&!document.hidden&&composer.isConnected&&!composer.closest('[hidden]'))void renderSessionDetail(current).catch(onError);
          void refresh();
        };
        conversation.append(delivery.element,composer);
      }else {
        const hint=node('p','mission-output-hint',worker.commander?'Viewing a saved Session. Select the current Session to continue the main conversation.':'Viewing a child Session. Send new instructions through the main conversation.');
        const footer=node('div','mission-capacity-footer');
        footer.append(hint,capacity.element);
        conversation.append(footer);
        updateComposer=(next=worker)=>updateCapacity(next,true);
      }
      const bar=node('div','mission-session-bar');bar.append(tabs,quick);detail.append(head,bar,conversation,results);
      revealPaperContent(reader.stage);
    }
    syncSessionView(worker,session);
    if(opening){
      void reader.access.resume();
      restoreTranscriptScroll(reader.element,reader.top);
    }
    if(!session)return;
    const status=worker.sessionStates[session];
    if(status==='deleted'||status==='deleting') {
      inspection++;
      const notice=detail.querySelector<HTMLElement>('.mission-session-read-error')!;notice.hidden=false;
      notice.setAttribute('role','alert');
      notice.textContent=status==='deleted'?'This Session’s conversation was permanently deleted. Independent task reports remain in Results.'
        :'Session deletion is incomplete. Open Manage Sessions → Archived to finish cleanup.';
      reader.access.clear();reader.timing.update(undefined);reader.element.replaceChildren();reader.element.setAttribute('aria-busy','false');transcripts.delete(draftKey);return;
    }
    const request=++inspection;
    reader.element.setAttribute('aria-busy','true');
    const notice=detail.querySelector<HTMLElement>('.mission-session-read-error')!;
    notice.setAttribute('role','status');
    if(!reader.element.childElementCount)reader.element.append(loadingPreview('Loading conversation…'));
    notice.hidden=reader.element.firstElementChild!.classList.contains('loading-preview');
    if(!notice.hidden)notice.textContent='Refreshing conversation…';
    let messages:Message[];
    if(reader.reading)reader.again=true;
    else {
      reader.again=false;
      const source=reader.source,query=source.query();query.set('worker',worker.id);query.set('session',session);
      reader.reading=api<ConversationUpdate>('/api/missions/inspect?'+query).then(result=>source.apply(result))
        .finally(()=>{reader.reading=undefined;});
    }
    try{messages=await reader.reading;}
    catch(error){
      if(detailKey!==key||request!==inspection)return;
      reader.element.setAttribute('aria-busy','false');notice.hidden=false;notice.setAttribute('role','alert');
      notice.replaceChildren(node('p','mission-form-error','Could not load conversation: '+(error instanceof Error?error.message:String(error))),
        button('Retry',()=>renderSessionDetail(state!.workers.find(w=>w.id===worker.id)!)));
      detail.querySelector('.mission-transcript>.loading-preview')?.remove();return;
    }
    if(detailKey!==key||request!==inspection)return;
    reader.render(messages,{session,connected:worker.connected&&session===worker.session,ready:worker.ready,switched:false});
    reader.timing.update(reader.source.timings);

    // A refresh received during the read needs one serial suffix read, not a lost update.
    if(reader.again)return renderSessionDetail(state!.workers.find(row=>row.id===worker.id)!);
    notice.hidden=true;reader.element.setAttribute('aria-busy','false');
  }
  function syncSessionView(worker:WorkerView,session:string|null){
    const current=session===worker.session,status=detail.querySelector<HTMLElement>('.mission-session-status')!;
    updateComposer?.(worker);
    const stored=session&&worker.sessionStates[session];
    const phase=workerStatus(worker);
    const caption=stored&&stored!=='active'?label(stored):!current?'Saved history':phase==='recovery'?'Recovery required':readable(phase);
    const queued=outbox?.worker===worker.id&&outbox.session===session?outbox.queued:0;
    const summary=queued?caption+' · '+queued+' queued':caption;
    if(status.textContent!==summary)status.textContent=summary;
    status.title=current&&worker.commander&&(queued||!worker.ready)?'New messages wait for the next input boundary':'';
    const tone=current&&worker.connected?phase:'history';
    if(status.dataset.state!==tone)status.dataset.state=tone;
    const history=detail.querySelector('.mission-history-picker')!;
    if(sessionPicker.button.parentElement!==history)history.append(sessionPicker.button);
    sessionPicker.update(state!.workers,worker.id,session);
    const conversation=detail.querySelector<HTMLElement>('.mission-session-conversation')!,results=detail.querySelector<HTMLElement>('.mission-session-results')!;
    const changed=conversation.hidden===(sessionTab==='conversation');
    conversation.hidden=sessionTab!=='conversation';results.hidden=sessionTab!=='results';
    if(changed)revealPaperContent(sessionTab==='conversation'?conversation:results);
    for(const tab of detail.querySelectorAll<HTMLElement>('[role=tab]'))tab.setAttribute('aria-selected',String(tab.dataset.tab===sessionTab));
    const resultTab=detail.querySelector<HTMLElement>('[data-tab=results]')!;
    const finished=worker.commander&&state!.missions.some(m=>m.commander===worker.id&&m.reportSession===session);
    resultTab.toggleAttribute('data-final',finished);
    resultTab.title=finished?'View the final answer':'View Session results';
    if(sessionTab==='results'){
      renderSessionResults(results,state!,worker.id,session);
      if(selectedReport){const report=results.querySelector<HTMLElement>(`[data-report="${selectedReport}"]`);report?.scrollIntoView({block:'nearest'});selectedReport=null;}
    }
    const options=detail.querySelector<HTMLElement>('.mission-model-controls');
    if(options)options.hidden=!worker.settings;
    if(options&&worker.settings){const settings=worker.settings;
      renderModelLabels(options,settings.applied?.current??settings.current,settings.applied?.vision??settings.vision,settings.update,settings.applied!==null);
      mediaLabelsUpdate(options,settings.media);
    }
  }
  function renderExperience() {
    detail.hidden=true;surface.replaceChildren();surface.className='mission-surface mission-experience';
    surface.append(node('h3','','Sourced lessons'),node('p','','Accepted reports supply the sources. Lessons remain guidance for future work.'));
    for(const lesson of state!.lessons){const card=node('article','mission-lesson');card.append(badge(lesson.worker),prose(lesson.lesson),pair('Applies to',lesson.appliesTo),pair('Limits',lesson.counterexample),pair('Source report',lesson.report));surface.append(card);}
    if(!state!.lessons.length)surface.append(node('p','mission-empty','Agent-recorded lessons will appear here after verified work.'));
    surface.append(node('h3','','Execution comparisons'));
    for(const comparison of state!.evaluations){const card=node('article','mission-lesson');card.append(badge(comparison.worker),prose(comparison.conclusion));
      for(const [title,key] of [['Reported tokens','tokens'],['Usage reports','reports'],['Elapsed milliseconds','elapsedMs']] as const)card.append(pair(title,String(comparison.baselineMetrics[key])+' → '+String(comparison.candidateMetrics[key])));surface.append(card);}
    if(!state!.evaluations.length)surface.append(node('p','mission-empty','Ask the main Session to compare completed attempts and record the result.'));
  }
  function closeObservations(){
    profiles?.hide();profiles=undefined;
    profilesPage.hidden=terminalPage.hidden=true;
    terminals.update(undefined);
  }
  function render() {
    if(!state)return;loading.hidden=true;navigation.hidden=root.hidden;
    if(activeConfiguration){const worker=state.workers.find(worker=>worker.id===activeConfiguration!.worker)!;
      activeConfiguration.editor.describe(worker.name,worker.ready&&worker.session===activeConfiguration.session,worker.settings?.update);}
    if(!selectedMission)selectedMission=state.missions.at(-1)?.id??null;
    const mission=state.missions.find(m=>m.id===selectedMission);
    if(mapSelection?.kind==='task'&&!state.items.some(item=>item.id===mapSelection!.id&&item.mission===mission?.id))mapSelection=null;
    renderHeader(mission);
    content.dataset.view=view;
    const pageView=sessionViews.includes(view);
    if(lastWorkspaceView!==view){
      // A pending conversation read must not move the shared Session picker back into hidden detail.
      if(pageView)inspection++;
      closeObservations();
    }
    content.hidden=pageView;readerPage.hidden=!readerViews.includes(view);requestPage.hidden=view!=='requests';pageNotice.hidden=true;
    windowHost.hidden=view==='map'&&!mission;
    if(windowHost.hidden&&state.missions.length){
      pageNotice.hidden=false;
      pageNotice.textContent='This mission could not be found. Choose a saved mission to open its task map.';
    }
    if(lastWorkspaceView!==view){
      if(lastWorkspaceView){
        if(pageView)revealPaperContent(view==='requests'?requestPage:view==='capabilities'?profilesPage:view==='terminal'?terminalPage:readerPage);
        else fadeInPanels(content);
      }
      if(view==='conversation')windows.maximize('reader');
      else if(view==='experience')windows.maximize('map');
      else if(view==='map'||view==='sessions')windows.restore();
      lastWorkspaceView=view;
    }
    windows.setTitle('map',view==='sessions'?'All sessions':view==='experience'?'Experience':'Task map');
    windows.refresh();
    if(view!=='requests')requests.hide();
    if(pageView){
      const context=inspectedIdentity(mission);
      if(!context){requests.hide();closeObservations();readerKey='';readerPage.hidden=true;pageNotice.hidden=false;pageNotice.textContent='Select a mission Session.';return;}
      const {worker,session}=context;
      const current=session===worker.session;
      const settings=view==='configuration'&&!(worker.commander&&worker.connected&&current)?worker.settings:null;
      const key=JSON.stringify([view,worker.id,session,view==='configuration'&&worker.connected,
        settings&&[settings.revision,settings.applied?.revision,settings.update],
        view==='capabilities'&&current&&[worker.connected,worker.connected?worker.settings?.applied?.revision:worker.settings?.revision]]);
      if(view==='capabilities'||view==='terminal'){
        if(!session||!['active','archived'].includes(worker.sessionStates[session])){
          closeObservations();readerKey='';pageNotice.hidden=false;pageNotice.textContent='Select an available Session.';return;
        }
        const target={worker:worker.id,session};
        if(view==='terminal'){
          terminalPage.hidden=false;
          terminals.update({...target,ready:current&&worker.ready,connected:current&&worker.connected});
        }else if(readerKey!==key){
          closeObservations();readerKey=key;
          profilesPage.hidden=false;profilesPage.replaceChildren();
          profiles=setupCapabilities(profilesPage,history=>{navigate('terminal',worker.id,session);terminals.select(history);},target);
          void profiles.show();
        }
      }else if(view==='requests'){
        if(session)void requests.show(worker,session).catch(onError);
        else {requests.hide();pageNotice.hidden=false;pageNotice.textContent='This identity has no Session requests yet.';}
      }else if(readerKey!==key){
        readerKey=key;
        if(view==='configuration'){
          if(worker.commander&&worker.connected&&session&&session===worker.session)fullConfiguration(worker,session,readerPage);
          else void configuration(worker,session).catch(onError);
        }else if(view==='instructions')void guidance(worker,session).catch(onError);
        else if(view==='memory')void memory(worker).catch(onError);
        else if(session)void billing(worker,session).catch(onError);
        else readerPage.replaceChildren(node('p','mission-empty','This identity has no Session receipt yet.'));
      }
      return;
    }
    if(view==='conversation'){
      const worker=state.workers.find(w=>w.id===(selectedWorker??mission?.commander));
      if(worker){selectedWorker=worker.id;void renderSessionDetail(worker).catch(onError);}else{detail.hidden=false;detail.replaceChildren(node('p','mission-empty','Start a mission to talk with its main Session.'));}
    }else if(view==='map')renderMap(mission);else if(view==='sessions')renderSessions();else renderExperience();
    renderSidePanels(mission);
  }
  function refresh():Promise<void> {
    refreshAgain=true;if(document.hidden)return Promise.resolve();if(fetching)return fetching;
    fetching=(async()=>{try{while(refreshAgain&&!document.hidden){
      refreshAgain=false;
      if(root.hidden)sidebarWorkers=(await api<MissionSidebar>('/api/missions/sidebar')).workers;
      else {state=await api<MissionSnapshot>('/api/missions');sidebarWorkers=state.workers;
        const main=state.workers.find(w=>w.commander);
        if(!main||main.session&&main.sessionStates[main.session]!=='active')outbox=undefined;
        else {
          if(outbox?.worker!==main.id||outbox.session!==main.session)outbox=new MissionOutbox(main.id,main.session);
          outbox.sync(state.inbox);
        }
        for(const [key,reader] of transcripts){const worker=state.workers.find(worker=>worker.id===reader.worker),status=reader.session&&worker?.sessionStates[reader.session];
          if(!worker||status==='deleted'||status==='deleting'){
            if(detail.contains(reader.element))inspection++;
            reader.access.clear();
            transcripts.delete(key);
          }
        }
      }
      syncLocation();renderSidebar();if(!root.hidden&&state)render();
    }}
      catch(error){loading.className='mission-empty';loading.textContent='Could not load command workspace.';onError(error);}finally{fetching=null;}})();return fetching;
  }
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)void refresh();});
  return {refresh};
}
