import type {MemoryDoc, WorkspaceState} from '../shared/workbench.js';
import {api} from './api.js';
import {at, node} from './dom.js';
import {setupConversation} from './conversation/panel.js';
import {setupRequests} from './requests/inspector.js';
import {setupStatement} from './usage/statement.js';
import {setupMemory} from './memory/editor.js';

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
const recent = at('#recent-sessions'), start = at<HTMLButtonElement>('#new-session');
const billingPage = at('#billing-page');
const renderStatement = setupStatement(billingPage);
let statementDirty = true;
function refreshStatement() {
  if (!state || billingPage.hidden || !statementDirty) return;
  const {project, session, requests, usage} = state;
  renderStatement({project, session, requests, usage});
  statementDirty = false;
}
const renderRequests = setupRequests(at('#requests-content'), showError);
const loadMemory = setupMemory(at('#memory-content'), api<MemoryDoc>);
const conversation = setupConversation(at('#conversation-content'), setBusy, refresh, showError);

function controls() {
  const online = !!state && realtime && !stateFailed;
  const switching = !online || acting || (!!state?.connected && !state.ready);
  start.disabled = switching;
  for (const btn of recent.querySelectorAll('button')) btn.disabled = switching || (!!state?.connected && btn.dataset.id === state.session);
  conversation.availability(online, acting);
  const [kind, label] = stateFailed || (!realtime && state) ? ['offline', 'Reconnecting'] :
    !state ? ['connecting', 'Connecting'] : !state.connected ? ['offline', 'Disconnected'] :
    state.ready ? ['connected', 'Connected'] : ['busy', conversation.selecting ? 'Selecting context' : 'Processing'];
  at('#connection-status').dataset.state = kind;
  at('#connection-label').textContent = state?.demo ? 'Offline demo · ' + label : label;
}
function setBusy(value:boolean) {
  acting = value;
  if (value) errorBar.hidden = true;
  controls();
}
async function changeSession(id: string | null) {
  if (acting) return;
  setBusy(true);
  try {
    await api('/api/session', 'POST', {id});
    await refresh();
  } catch (error) { showError(error); }
  finally { setBusy(false); }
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
  const fragment = document.createDocumentFragment();
  for (const item of next.sessions) {
    const btn = node('button', 'recent-session');
    btn.dataset.id = item.id;
    btn.type = 'button';
    btn.setAttribute('aria-current', String(item.id === next.session));
    btn.title = item.title + ' · ' + item.id;
    const time = node('time', '', relative(item.updated));
    if (item.updated) { time.dateTime = item.updated; time.title = new Date(item.updated).toLocaleString(); }
    btn.append(node('span', 'recent-name', item.title || item.id), time);
    fragment.append(btn);
  }
  if (!next.sessions.length) fragment.append(node('p', 'recents-empty', 'No recent sessions'));
  recent.replaceChildren(fragment);
}
setInterval(() => {
  for (const time of recent.querySelectorAll<HTMLTimeElement>('time[datetime]')) time.textContent = relative(time.dateTime);
}, 60000);

function rowsChanged<T>(previous: T[], next:T[], keys:(keyof T)[]) {
  return previous.length !== next.length || next.some((row, i) => keys.some(key => row[key] !== previous[i][key]));
}
let lastPanelState: WorkspaceState | undefined;
function refreshPanels(next: WorkspaceState, returning = false) {
  const old = lastPanelState;
  lastPanelState = next;
  const switched = !old || old.session !== next.session;
  const binding = JSON.stringify(next.memory_identity);
  if (returning || switched || JSON.stringify(old.memory_identity) !== binding || (!old.ready && next.ready)) void loadMemory(next.session, binding);
  conversation.update(next, switched, realtime);
  const changed = switched || rowsChanged(old.requests, next.requests, ['id','role','time','state','detail_revision']);
  renderRequests(next, switched, changed);
}
billingPage.addEventListener('billing-visibility', () => {
  if (!state) return;
  if (billingPage.hidden) refreshPanels(state, true);
  else refreshStatement();
  controls();
});
function applyState(next: WorkspaceState) {
  const old = state;
  state = next;
  const switched = !old || old.session !== next.session;
  at('#project-name').textContent = next.project;
  at('#session-label').textContent = at('#session-label').title = next.session || '';
  if (switched || rowsChanged(old.sessions, next.sessions, ['id','title','updated'])) renderSessions(next);
  if (billingPage.hidden) refreshPanels(next);
  else conversation.selection(next, realtime);
  statementDirty ||= switched || next.project !== old.project || rowsChanged(old.requests, next.requests, ['id'])
    || rowsChanged(old.usage, next.usage, ['audit_id','request_id','role','time','input_tokens','output_tokens','cached_input_tokens','reasoning_output_tokens']);
  refreshStatement();
}

let needsRefresh = false, pendingRead: Promise<void> | null = null;
function refresh(): Promise<void> {
  needsRefresh = true;
  if (pendingRead) return pendingRead;
  pendingRead = (async () => {
    try {
      while (needsRefresh) {
        needsRefresh = false;
        const next = await api<WorkspaceState>('/api/state');
        if (stateFailed && !retryRead.hidden) errorBar.hidden = true;
        stateFailed = false;
        if (!state || state.revision !== next.revision) applyState(next);
        else conversation.selection(next, realtime);
        controls();
      }
    } catch (error) { stateFailed = true; controls(); showError(error, true); }
    finally { pendingRead = null; }
  })();
  return pendingRead;
}
const events = new EventSource('/api/events');
events.onopen = () => { realtime = true; controls(); void refresh(); };
events.onerror = () => { realtime = false; controls(); };
events.addEventListener('change', refresh);
window.addEventListener('online', refresh);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    void refresh();
    if (state && billingPage.hidden) void loadMemory(state.session, JSON.stringify(state.memory_identity));
  }
});
controls();
void refresh();
