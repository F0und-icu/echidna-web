import type {MemoryDoc, SessionSummary, WorkspaceState, WorkspaceUpdate} from '../shared/workbench.js';
import type {ConversationUpdate} from '../shared/conversation.js';
import {api} from './api.js';
import {at, icon, node, waitMark, loadingPreview} from './dom.js';
import {sessionManagement} from './session-management.js';
import {setupConversation} from './conversation/panel.js';
import {ConversationSource} from './conversation/source.js';
import {setupRequests} from './requests/inspector.js';
import {setupStatement} from './usage/statement.js';
import {setupMemory} from './memory/editor.js';
import {setupConfiguration} from './configuration/editor.js';
import {setupCapabilities} from './capabilities/page.js';
import {setupKnowledge} from './knowledge/page.js';
import {setupTerminalPage} from './terminal/page.js';
import {setupGuidance} from './guidance/editor.js';
import {setupMissions} from './mission/page.js';
import {showConversation} from './layout.js';

const errorBar = node('div', 'client-error'), errorText = node('span');
const retryRead = node('button', 'small-button', 'Retry connection');
const dismiss = node('button', 'small-button', 'Dismiss');
errorBar.hidden = true;
errorBar.setAttribute('role', 'alert');
errorBar.append(errorText, retryRead, dismiss);
at('.topbar').after(errorBar);
dismiss.onclick = () => { errorBar.hidden = true; };
retryRead.onclick = () => refresh();
function showError(error: unknown, connection = false) {
  errorText.textContent = error instanceof Error ? error.message : String(error);
  retryRead.hidden = !connection;
  errorBar.hidden = false;
}

let state: WorkspaceState | undefined, realtime = false, stateFailed = false, acting = false;
type SessionChange = {id:string|null; preview:boolean};
let sessionChange: SessionChange | null = null;
let switchingRevision: number | undefined;
let conversationSource=new ConversationSource();
const recent = at('#recent-sessions'), start = at<HTMLButtonElement>('#new-session');
const recents=new Map<string,{button:HTMLButtonElement;item:SessionSummary}>();
const emptyRecents=node('p','recents-empty','No recent sessions');
const backgroundLabels={running:'Running',jobs:'Jobs',done:'Done',cancelled:'Stopped',attention:'Review',disconnected:'Offline'};
let recentsDisabled=true,pendingButton:HTMLButtonElement|undefined;
const sessionManager=sessionManagement(document.body,async()=>{
  const {sessions,session,project,resetToken}=await api<WorkspaceState&{resetToken:string}>('/api/state');
  return {
    rows:sessions.map(row=>({...row,group:'chat',groupTitle:'Chat Sessions',symbol:'requests',current:row.id===session})),
    reset:{project,async run(){
      await api('/api/project/reset','POST',{project,confirm:'reset',token:resetToken});
      location.replace('/');
    }}
  };
},async(session,action,confirm)=>{
  await api('/api/session/lifecycle','POST',{id:session.id,action,confirm});await refresh();
});
const manageSessions=node('button','session-manager-action session-manage-trigger');manageSessions.type='button';
manageSessions.title='Manage Sessions';manageSessions.setAttribute('aria-label',manageSessions.title);
manageSessions.append(icon('archive'));manageSessions.onclick=()=>void sessionManager.open();at('.recent-heading').append(manageSessions);
const billingPage = at('#billing-page');
const capabilityPage=at('#capabilities-page');
const knowledge=setupKnowledge(at('#knowledge-page'));
const terminals=setupTerminalPage(at('#terminal-page'));
const capabilities=setupCapabilities(capabilityPage,history=>{
  at('.workspace-nav [data-view="terminal"]').click();
  terminals.select(history);
});
const configurationPage = at('#configuration-page'), workspacePanels = at('#workspace-panels');
const configuration = setupConfiguration(configurationPage);
const guidancePage = at('#guidance-page');
const guidance = setupGuidance(guidancePage);
const missionPage=at('#mission-page');
const missions=setupMissions(missionPage,showError);
const receiptView = at('#receipt-view'), dailyView = at('#daily-view');
const receiptStage = at('#receipt-stage'), directory = at('#task-directory');
const renderStatement = setupStatement(receiptView);
let daily: ReturnType<typeof import('./usage/daily.js').setupDailyUsage> | undefined;
let taskBills: ReturnType<typeof import('./usage/task-bill.js').setupTaskBills> | undefined;
let bill: 'task' | 'session' | 'daily' | null = null;
const billingLinks = billingPage.querySelectorAll<HTMLAnchorElement>('.billing-views a');
async function selectBillingView() {
  const param = new URLSearchParams(location.search).get('view');
  const next = billingPage.hidden ? null : param === 'daily' || param === 'session' ? param : 'task';
  if (bill === next) return;
  bill = next;
  taskBills?.hide();
  daily?.hide();
  billingPage.scrollTop = 0;
  receiptStage.hidden = next === 'daily';
  directory.hidden = next !== 'task';
  receiptStage.classList.toggle('task-layout', next === 'task');
  receiptView.hidden = next !== 'session';
  dailyView.hidden = next !== 'daily';
  for (const link of billingLinks) {
    if (link.dataset.bill === next) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  try {
    if (next === 'daily') {
      if (!daily) {
        const {setupDailyUsage} = await import('./usage/daily.js');
        if (dailyView.hidden) return;
        daily ??= setupDailyUsage(dailyView);
      }
      await daily.show();
    } else if (next === 'task') {
      if (!taskBills) {
        const {setupTaskBills} = await import('./usage/task-bill.js');
        if (directory.hidden) return;
        taskBills ??= setupTaskBills(directory, receiptView, renderStatement);
      }
      if (state) await taskBills.update(state);
    } else if (next === 'session' && state) renderStatement(state);
  } catch (error) { showError(error); }
}
for (const link of billingLinks) link.onclick = event => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
  event.preventDefault();
  if (link.href === location.href) return;
  history.pushState(history.state, '', link.href);
  void selectBillingView();
};
window.addEventListener('popstate', () => { void selectBillingView(); });
const renderRequests = setupRequests(at('#requests-content'), showError);
const memory = setupMemory(at('#memory-content'), api<MemoryDoc>);
const conversation = setupConversation(at('#conversation-content'), setBusy, refresh, showError, capabilities.openCommand);
at('#connection-status').prepend(waitMark());
at('#conversation-content .conversation-log').append(loadingPreview('Loading conversation…'));

function controls() {
  const online = !!state && realtime && !stateFailed;
  if(!state){
    for(const preview of document.querySelectorAll<HTMLElement>('#workspace-panels .loading-preview,#configuration-page>.loading-preview'))
      preview.hidden=stateFailed;
  }
  start.disabled = !online || acting;
  const disabled=!online||(acting&&!sessionChange?.id);
  if(recentsDisabled!==disabled){
    recentsDisabled=disabled;
    for(const {button} of recents.values())button.disabled=disabled;
  }
  const pending=sessionChange?.id?recents.get(sessionChange.id)?.button:undefined;
  if(pending!==pendingButton){
    if(pendingButton)pendingButton.ariaBusy=null;
    if(pending)pending.ariaBusy='true';
    pendingButton=pending;
  }
  conversation.availability(online, acting);
  const [kind, label] = stateFailed || (!realtime && state) ? ['offline', 'Reconnecting'] :
    sessionChange ? ['busy',sessionChange.id===null?'Creating session':'Restoring session'] :
    !state ? ['connecting', 'Connecting'] : !missionPage.hidden ? ['connected', 'Workspace connected'] : !state.connected ? ['offline', 'Disconnected'] :
    state.ready&&state.recovery ? ['recovery',state.recovery==='resume'?'Turn stopped':'Context limit'] :
    state.ready ? ['connected', 'Connected'] : ['busy', conversation.selecting ? 'Selecting context' : 'Processing'];
  const status=at('#connection-status');
  if(status.dataset.state!==kind)status.dataset.state=kind;
  const connection = at('#connection-label'), text = state?.demo ? 'Offline demo · ' + label : label;
  if (connection.textContent !== text) connection.textContent = text;
}
function setBusy(value:boolean) {
  acting = value;
  if (value) errorBar.hidden = true;
  controls();
}
function focusDraft() {
  // Keep touch keyboards closed until the user taps the input.
  if (matchMedia('(pointer:fine)').matches) at('#message-text').focus({preventScroll:true});
}
async function requestChat(id: string | null) {
  const query=id===null?undefined:conversation.cachedSource(id)?.query();
  try {
    const result=await api<WorkspaceUpdate&ConversationUpdate>('/api/session','POST',
      {id,...(query?Object.fromEntries(query):{messages:'delta'})});
    // A concurrent tab may already have changed the selection. Serialize a
    // fresh read behind any in-flight one instead of overwriting its state.
    if(!pendingRead&&state!.revision<=result.revision)receive(result);
    else await refresh();
    return !stateFailed&&!!state?.session&&state.session===result.session;
  } catch (error) { await refresh();showError(error,stateFailed);return false; }
}
function previewChat(change:SessionChange) {
  // Keep a full page (e.g. Billing) in place if there is no retained view
  // to show. A failed cold open must not take the reader away from it.
  change.preview=change.id!==null&&(!workspacePanels.hidden||!!conversation.cachedSource(change.id));
  conversation.restorePreview(change.preview?change.id:null);
  setBusy(true);
  if(change.preview){showConversation();focusDraft();}
}
async function changeSession(id: string | null) {
  if (acting) {
    if(id&&sessionChange?.id&&sessionChange.id!==id) {
      sessionChange.id=id;
      previewChat(sessionChange);
    }
    return;
  }
  if (id!==null && state?.connected && state.session===id) {showConversation();focusDraft();return;}
  const change=sessionChange={id,preview:false};
  let selected:boolean;
  try {
    // Start I/O before layout. While Resume runs, keep only the latest
    // requested destination. Never overlap or repeat a switch mutation.
    const request=requestChat(id);
    previewChat(change);
    selected=await request;
    while(!stateFailed&&change.id!==id) {
      id=change.id;
      selected=await requestChat(id);
    }
  } finally {
    sessionChange=null;conversation.restorePreview(null);setBusy(false);
    if(switchingRevision!==undefined&&state&&switchingRevision>state.revision)void refresh();
    switchingRevision=undefined;
  }
  if(selected&&!change.preview){showConversation();focusDraft();}
}
start.onclick = () => changeSession(null);
recent.onclick = event => {
  const id = event.target instanceof Element && event.target.closest<HTMLElement>('.recent-session')?.dataset.id;
  if (id) void changeSession(id);
};
function relative(value: string | null) {
  if (!value) return '';
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(value)) / 60000));
  if (minutes < 1) return 'Now';
  if (minutes < 60) return minutes + 'm';
  return minutes < 1440 ? Math.floor(minutes / 60) + 'h' : Math.floor(minutes / 1440) + 'd';
}
function renderSessions(next: WorkspaceState) {
  const active=new Map(next.sessions.filter(item=>item.status==='active').map(item=>[item.id,item]));
  for(const [id,row] of recents)if(!active.has(id)){
    row.button.remove();
    recents.delete(id);
  }
  if(!active.size){recent.append(emptyRecents);return;}
  emptyRecents.remove();
  const focused=document.activeElement;
  let cursor=recent.firstElementChild;
  for(const [id,item] of active){
    const previous=recents.get(id),old=previous?.item;
    const button=previous?.button??node('button','recent-session');
    if(!previous){
      button.type='button';button.dataset.id=id;button.disabled=recentsDisabled;
      button.append(node('span','recent-name'));
    }
    if(!old||old.title!==item.title||old.background!==item.background){
      button.firstElementChild!.textContent=item.title||id;
      button.title=item.title+' · '+id;
      if(item.background){
        button.dataset.background=item.background;
        button.title+=' · '+backgroundLabels[item.background];
      }else delete button.dataset.background;
    }
    if(!old||old.background!==item.background||(!item.background&&old.updated!==item.updated)){
      button.children[1]?.remove();
      if(item.background)button.append(node('small','',backgroundLabels[item.background]));
      else{
        const time=node('time','',relative(item.updated));
        if(item.updated){time.dateTime=item.updated;time.title=new Date(item.updated).toLocaleString();}
        button.append(time);
      }
    }
    const current=String(id===next.session);
    if(button.ariaCurrent!==current)button.ariaCurrent=current;
    recents.set(id,{button,item});
    if(button!==cursor){
      recent.insertBefore(button,cursor);
      if(button===focused)button.focus({preventScroll:true});
    }else cursor=button.nextElementSibling;
  }
}
setInterval(() => {
  for (const time of recent.querySelectorAll<HTMLTimeElement>('time[datetime]')) {
    const label=relative(time.dateTime);
    if(time.textContent!==label)time.textContent=label;
  }
}, 60000);

function rowsChanged<T>(previous: T[], next:T[], keys:(keyof T)[]) {
  return previous!==next&&(previous.length !== next.length || next.some((row, i) => keys.some(key => row[key] !== previous[i][key])));
}
let lastPanelState: WorkspaceState | undefined, lastRequests:WorkspaceState|undefined, lastMemory:WorkspaceState|undefined;
const memoryPanel=at('[data-panel=memory]'),requestPanel=at('[data-panel=requests]');
function auxiliaryPanels(next:WorkspaceState,returning=false) {
  // Switching identity can revoke write access even while a draft is hidden.
  if(!memoryPanel.hidden||memory.hasDraft()){
    const old=lastMemory,binding=JSON.stringify(next.memory_identity);
    lastMemory=next;
    if(returning||!old||old.session!==next.session||JSON.stringify(old.memory_identity)!==binding||(!old.ready&&next.ready))
      void memory.load(next.session,binding);
  }
  if(!requestPanel.hidden){
    const old=lastRequests,switched=!old||old.session!==next.session;
    lastRequests=next;
    renderRequests(next,switched,switched||rowsChanged(old.requests,next.requests,['id','role','time','state','detail_revision']));
  }
}
// Read deferred details as soon as their panel becomes visible.
const panelVisibility=new MutationObserver(()=>{
  if(state&&!workspacePanels.hidden)auxiliaryPanels(state);
});
for(const panel of [memoryPanel,requestPanel])panelVisibility.observe(panel,{attributes:true,attributeFilter:['hidden']});
function refreshPanels(next: WorkspaceState, returning = false) {
  const old = lastPanelState;
  lastPanelState = next;
  const switched = !old || old.session !== next.session;
  conversation.update(next, switched, realtime,conversationSource);
  auxiliaryPanels(next,returning);
}
document.addEventListener('workspace-page-change', () => {
  terminals.update(state);
  knowledge.activate();
  void selectBillingView();
  if(capabilityPage.hidden)capabilities.hide();
  else if(state)void capabilities.show();
  if (configurationPage.hidden) configuration.hide();
  else configuration.show();
  if (!guidancePage.hidden) void guidance.show();
  void missions.refresh();
  if (!state) return;
  if (!workspacePanels.hidden) refreshPanels(state, true);
  controls();
});
function applyState(next: WorkspaceState) {
  const old = state;
  state = next;
  terminals.update(next);
  knowledge.changed();
  void missions.refresh();
  const switched = !old || old.session !== next.session;
  if(!capabilityPage.hidden && (switched || next.ready && !old.ready ||
    JSON.stringify(old.configurationUpdate)!==JSON.stringify(next.configurationUpdate)))void capabilities.show();
  if(next.project!==old?.project)at('#project-name').textContent = next.project;
  if(switched)at('#session-label').textContent = at('#session-label').title = next.session || '';
  const connectionsChanged=!switched&&!configurationPage.hidden&&
    (old.connected!==next.connected||rowsChanged(old.sessions,next.sessions,['background']));
  configuration.setSession(next.session, next.sessions.find(row => row.id === next.session)?.title,
    !next.connected || next.ready,next.configurationUpdate,connectionsChanged);
  guidance.setSession(next.session);
  guidance.setReload(next.agentReload);
  if (!guidancePage.hidden && !switched && ((!old.ready && next.ready)
    || JSON.stringify(old.agentReload) !== JSON.stringify(next.agentReload))) void guidance.show();
  if (!old || rowsChanged(old.sessions, next.sessions, ['id','title','updated','status','background'])) renderSessions(next);
  else if(switched){
    if(old.session)recents.get(old.session)?.button.setAttribute('aria-current','false');
    if(next.session)recents.get(next.session)?.button.setAttribute('aria-current','true');
  }
  if (!workspacePanels.hidden) refreshPanels(next);
  else conversation.selection(next, realtime);
  const reportsChanged = switched || next.project !== old.project
    || rowsChanged(old.usage, next.usage, ['audit_id','request_id','role','time','input_tokens','output_tokens','cached_input_tokens','reasoning_output_tokens']);
  const usageChanged = reportsChanged || rowsChanged(old.requests, next.requests, ['id','detail_revision']);
  if (bill === 'task' && (reportsChanged || (next.ready && !old?.ready))) void taskBills?.update(next);
  if (bill === 'session' && usageChanged) renderStatement(next);
  if (bill === 'daily' && old && (usageChanged||rowsChanged(old.sessions,next.sessions,['id','status','background']))) void daily?.refresh();
}

function receive(response:WorkspaceUpdate&ConversationUpdate) {
  if(response.session!==state?.session)
    conversationSource=(response.session&&conversation.cachedSource(response.session))||new ConversationSource();
  const next=conversationSource.workspace(response);
  if (stateFailed && !retryRead.hidden) errorBar.hidden = true;
  stateFailed = false;
  if (!state || state.revision !== next.revision) applyState(next);
  else conversation.selection(next, realtime);
}

let needsRefresh = false, pendingRead: Promise<void> | null = null;
function refresh(): Promise<void> {
  needsRefresh = true;
  if(document.hidden)return Promise.resolve();
  if (pendingRead) return pendingRead;
  pendingRead = (async () => {
    try {
      while (needsRefresh&&!document.hidden) {
        needsRefresh = false;
        receive(await api<WorkspaceUpdate&ConversationUpdate>('/api/state?'+conversationSource.query()));
        controls();
      }
    } catch (error) { stateFailed = true; controls(); showError(error, true); }
    finally { pendingRead = null; }
  })();
  return pendingRead;
}
const events = new EventSource('/api/events');
events.addEventListener('reset',()=>location.replace('/'));
events.onopen = () => { realtime = true; controls(); void refresh(); };
events.onerror = () => { realtime = false; controls(); };
events.addEventListener('change', event=>{
  const revision=Number((event as MessageEvent).data);
  // The switch returns the selected Session's suffix. An event read with
  // the outgoing cursor would transfer the entire incoming transcript.
  if(sessionChange)switchingRevision=revision;
  else if(stateFailed||revision!==state?.revision)void refresh();
});
window.addEventListener('online', refresh);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    void refresh();
    if (!guidancePage.hidden) void guidance.show();
    if (bill === 'daily') void daily?.refresh();
    if (state && !workspacePanels.hidden&&!memoryPanel.hidden) void memory.load(state.session, JSON.stringify(state.memory_identity));
  }
});
controls();
void selectBillingView();
if (!configurationPage.hidden) configuration.show();
if (!guidancePage.hidden) void guidance.show();
if (!missionPage.hidden) void missions.refresh();
knowledge.activate();
void refresh();
