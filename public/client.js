import { setupUsage } from './usage.js';
import { setupMemory } from './memory.js';
import { promptMessages } from './prompt.mjs';

const byId = id => document.getElementById(id);
function node(tag, cls, text) {
  const el = document.createElement(tag);
  el.className = cls;
  el.textContent = text;
  return el;
}
const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
function timeLabel(value) { return value ? clock.format(new Date(value)) : '—'; }
function relative(value) {
  if (!value) return '';
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(value)) / 60000));
  if (minutes < 1) return 'Now';
  if (minutes < 60) return minutes + 'm';
  if (minutes < 1440) return Math.floor(minutes / 60) + 'h';
  return Math.floor(minutes / 1440) + 'd';
}
const readable = name => name.replaceAll('_', ' ').replace(/^./, c => c.toUpperCase());

async function api(path, method = 'GET', data) {
  const init = { method, cache: 'no-store' };
  if (data !== undefined) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(data);
  }
  const response = await fetch(path, init);
  const body = await response.json();
  if (!response.ok) {
    throw Object.assign(new Error(body.error || ('HTTP ' + response.status)), { status: response.status });
  }
  return body;
}

const errorBar = node('div', 'client-error', '');
errorBar.hidden = true;
errorBar.setAttribute('role', 'alert');
const errorText = node('span', '', ''), dismiss = node('button', 'small-button', 'Dismiss');
const retryRead = node('button', 'small-button', 'Retry connection');
retryRead.onclick = () => refresh();
errorBar.append(errorText, retryRead, dismiss);
document.querySelector('.topbar').after(errorBar);
dismiss.onclick = () => { errorBar.hidden = true; };
function showError(err, connection = false) {
  errorText.textContent = err.message;
  retryRead.hidden = !connection;
  errorBar.hidden = false;
}

let state, realtime = false, stateFailed = false, acting = false;
const recent = byId('recent-sessions'), start = byId('new-session');
const renderUsage = setupUsage(byId('usage-content'));
const loadMemory = setupMemory(byId('memory-content'), api);
const conversation = byId('conversation-content');
conversation.innerHTML = `
  <div class="conversation-log" aria-label="Session transcript" tabindex="0"></div>
  <form class="composer"><textarea id="message-text" rows="1" aria-label="Message Echidna" placeholder="Message Echidna…" disabled></textarea>
  <button type="submit" aria-label="Send message" title="Send message" disabled><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 3 19 9-19 9 3-8 10-1-10-1z" fill="currentColor"/></svg></button></form>`;
const transcript = conversation.querySelector('.conversation-log'), composer = conversation.querySelector('form');
const input = byId('message-text'), send = composer.querySelector('button');
const inputDrafts = new Map();

function controls() {
  const present = !!state && realtime && !stateFailed;
  const switching = !present || acting || (state.connected && !state.ready);
  start.disabled = switching;
  for (const btn of recent.querySelectorAll('button')) btn.disabled = switching || (state.connected && btn.dataset.id === state.session);
  input.disabled = !present || !state.session || !state.connected || acting;
  send.disabled = input.disabled || !state.ready || !input.value.trim();
  input.placeholder = !state ? 'Connecting…' : !state.session ? 'Start a new session to chat…' : !state.connected ? 'Session disconnected' : 'Message Echidna…';
  const [kind, label] = stateFailed || (!realtime && state) ? ['offline', 'Reconnecting'] :
    !state ? ['connecting', 'Connecting'] : !state.connected ? ['offline', 'Disconnected'] :
    state.ready ? ['connected', 'Connected'] : ['busy', 'Processing'];
  byId('connection-status').dataset.state = kind;
  byId('connection-label').textContent = state?.demo ? 'Offline demo · ' + label : label;
}

async function changeSession(id) {
  if (acting) return;
  acting = true;
  errorBar.hidden = true;
  controls();
  try {
    await api('/api/session', 'POST', { id });
    await refresh();
  } catch (err) {
    showError(err);
  } finally {
    acting = false;
    controls();
  }
}
start.onclick = () => changeSession(null);
recent.onclick = event => {
  const btn = event.target.closest('.recent-session');
  if (btn) void changeSession(btn.dataset.id);
};

function renderSessions() {
  const fragment = document.createDocumentFragment();
  for (const item of state.sessions) {
    const btn = node('button', 'recent-session', '');
    btn.type = 'button';
    btn.dataset.id = item.id;
    btn.setAttribute('aria-current', String(item.id === state.session));
    btn.title = item.title + ' · ' + item.id;
    const time = node('time', '', relative(item.updated));
    if (item.updated) {
      time.dateTime = item.updated;
      time.title = new Date(item.updated).toLocaleString();
    }
    btn.append(node('span', 'recent-name', item.title || item.id), time);
    fragment.append(btn);
  }
  if (!state.sessions.length) fragment.append(node('p', 'recents-empty', 'No recent sessions'));
  recent.replaceChildren(fragment);
}
setInterval(() => {
  for (const time of recent.querySelectorAll('time[datetime]')) time.textContent = relative(time.dateTime);
}, 60000);

function conversationMessages(messages) {
  let command = false, stopped = false;
  return messages.filter(msg => {
    if (msg.role === 'user') {
      command = msg.text.startsWith('/') && !msg.text.includes('\n');
      stopped = false;
      return true;
    }
    if (msg.role === 'assistant') return true;
    if (msg.role !== 'system') return false;
    if (msg.state === 'stopped') stopped = true;
    if (['error', 'stopped', 'cancelled'].includes(msg.state)) return true;
    // The CLI also sends command replies and recovery instructions as ordinary messages.
    if (msg.state === null && msg.text.startsWith('Task input not accepted or saved:')) return true;
    return msg.time && (command || stopped) && (msg.state === null || msg.state === 'diagnostic')
      && msg.text.trim() && !msg.text.startsWith('[request budget]');
  });
}

let shownMessages = [];
function renderMessages(switched) {
  const scrollToEnd = transcript.scrollHeight - transcript.clientHeight - transcript.scrollTop < 56;
  const previous = switched ? [] : shownMessages;
  const messages = conversationMessages(state.messages);
  shownMessages = messages;
  if (!messages.length) {
    if (switched || previous.length || !transcript.firstChild) {
      transcript.replaceChildren(node('p', 'panel-hint', state.session ? 'No messages in this session yet.' : 'Start a session to begin a conversation.'));
    }
    return;
  }
  if (!previous.length) transcript.replaceChildren();
  messages.forEach((msg, i) => {
    const old = previous[i], existing = transcript.children[i];
    if (old && msg.role === old.role && msg.time === old.time && msg.state === old.state) {
      if (msg.text === old.text) return;
      if (msg.text.startsWith(old.text) && existing.lastElementChild.firstChild) {
        existing.lastElementChild.firstChild.appendData(msg.text.slice(old.text.length));
        return;
      }
    }
    const item = node('article', 'chat-entry ' + msg.role, '');
    const head = node('header', '', ''), time = node('time', '', timeLabel(msg.time));
    if (msg.time) time.dateTime = msg.time;
    const author = { user: 'You', assistant: 'Echidna', system: 'CLI' }[msg.role];
    head.append(time, node('strong', '', author));
    if (msg.role === 'assistant' && msg.state) head.append(node('small', 'message-state', readable(msg.state)));
    item.append(head, node('div', 'message-body', msg.text));
    if (existing) existing.replaceWith(item);
    else transcript.append(item);
  });
  while (transcript.children.length > messages.length) transcript.lastElementChild.remove();
  if (scrollToEnd || !previous.length) transcript.scrollTop = transcript.scrollHeight;
}
input.oninput = () => {
  inputDrafts.set(state.session, input.value);
  input.style.height = 'auto';
  input.style.height = Math.min(input.scrollHeight, 106) + 'px';
  controls();
};
input.onkeydown = event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault();
    if (!send.disabled) composer.requestSubmit();
  }
};
composer.onsubmit = async event => {
  event.preventDefault();
  if (send.disabled) return;
  const id = state.session, text = input.value;
  acting = true;
  errorBar.hidden = true;
  controls();
  try {
    await api('/api/message', 'POST', { text, session: id });
    inputDrafts.delete(id);
    if (state.session === id) {
      input.value = '';
      input.style.height = '';
    }
    await refresh();
  } catch (err) {
    showError(err);
  } finally {
    acting = false;
    controls();
    if (!input.disabled && state.session === id) input.focus();
  }
};

const requests = byId('requests-content');
requests.innerHTML = `
  <div class="request-sidebar"><h3>Requests</h3><div class="request-list" aria-label="Requests, newest first"></div></div>
  <div class="request-detail"><div class="request-toolbar"><h3>Sent prompt</h3>
  <button type="button" class="small-button request-copy" disabled><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" aria-hidden="true"><path d="M7 4H4v13h10v-3M7 2h6l3 3v9H7z"/></svg><span>Copy</span></button></div>
  <div class="request-data" aria-label="Sent prompt by role" tabindex="0"></div></div>`;
const reqList = requests.querySelector('.request-list'), reqData = requests.querySelector('.request-data');
const copyBtn = requests.querySelector('.request-copy');
let selectedId, followLatest = true, requestKey = '', detailSerial = 0, shownPrompt = [];

function renderPrompt(messages, hint, retry = false) {
  shownPrompt = messages;
  copyBtn.disabled = !messages.length;
  copyBtn.querySelector('span').textContent = 'Copy';
  reqData.replaceChildren();
  reqData.scrollTop = 0;
  if (!messages.length) {
    reqData.append(node('p', 'panel-hint', hint));
    if (retry) {
      const button = node('button', 'small-button request-retry', 'Retry');
      button.onclick = () => { requestKey = ''; void selectRequest(selectedId); };
      reqData.append(button);
    }
    return;
  }
  const fragment = document.createDocumentFragment();
  for (const msg of messages) {
    const section = node('section', 'prompt-message', '');
    section.append(node('h4', '', readable(msg.role)), node('pre', '', msg.text));
    fragment.append(section);
  }
  reqData.append(fragment);
}
function markRequest() {
  for (const btn of reqList.querySelectorAll('button')) btn.setAttribute('aria-pressed', String(btn.dataset.id === selectedId));
}
async function selectRequest(id) {
  selectedId = id;
  markRequest();
  const req = state.requests.find(r => r.id === id);
  const key = JSON.stringify([state.session, id, req?.state, req?.detail_revision]);
  if (requestKey === key) return;
  requestKey = key;
  const serial = ++detailSerial;
  renderPrompt([], req ? 'Reading prompt…' : 'Select a request to inspect its prompt.');
  if (!req) return;
  try {
    const detail = await api('/api/request?id=' + encodeURIComponent(id));
    if (serial !== detailSerial) return;
    if (detail.body == null) {
      renderPrompt([], 'The CLI reported this sample without a captured prompt.');
      return;
    }
    renderPrompt(promptMessages(detail.body, state.messages), 'This request contains no displayable role or prompt text.');
  } catch (err) {
    if (serial === detailSerial) renderPrompt([], err.message, true);
  }
}
function renderRequests() {
  const fragment = document.createDocumentFragment();
  for (let i = state.requests.length - 1; i >= 0; i--) {
    const req = state.requests[i], btn = node('button', 'request-item', '');
    btn.type = 'button';
    btn.dataset.id = req.id;
    btn.title = [req.id, readable(req.role), req.state].filter(Boolean).join(' · ');
    btn.append(node('code', '', '#' + String(i + 1).padStart(3, '0')), node('span', '', readable(req.role)), node('time', '', timeLabel(req.time)));
    fragment.append(btn);
  }
  if (!state.requests.length) fragment.append(node('p', 'panel-hint', 'No requests yet.'));
  reqList.replaceChildren(fragment);
  if (followLatest || !state.requests.some(r => r.id === selectedId)) selectedId = state.requests.at(-1)?.id;
  void selectRequest(selectedId);
}
reqList.onclick = event => {
  const btn = event.target.closest('button');
  if (!btn) return;
  followLatest = false;
  void selectRequest(btn.dataset.id);
};
copyBtn.onclick = async () => {
  const current = shownPrompt;
  const text = current.map(msg => readable(msg.role) + '\n' + msg.text).join('\n\n');
  try {
    await navigator.clipboard.writeText(text);
    if (shownPrompt === current) copyBtn.querySelector('span').textContent = 'Copied';
  } catch (err) {
    showError(err);
  }
};

function rowsChanged(previous, next, fields) {
  return previous.length !== next.length ||
    next.some((row, i) => fields.some(field => row[field] !== previous[i][field]));
}
function applyState(next) {
  const old = state;
  // The binding is the API's [agent ID, effective scope] tuple.
  next.memory_identity = JSON.stringify(next.memory_identity);
  state = next;
  const switched = !old || old.session !== next.session;
  byId('project-name').textContent = next.project;
  byId('session-label').textContent = next.session || '';
  byId('session-label').title = next.session || '';
  if (switched || rowsChanged(old.sessions, next.sessions, ['id', 'title', 'updated'])) renderSessions();
  if (switched) {
    followLatest = true;
    input.value = inputDrafts.get(next.session) || '';
    input.style.height = '';
  }
  if (switched || old.memory_identity !== next.memory_identity || (!old.ready && next.ready)) {
    void loadMemory(next.session, next.memory_identity);
  }
  renderMessages(switched);
  const requestsChanged = switched || rowsChanged(old.requests, next.requests, ['id', 'role', 'time', 'state', 'detail_revision']);
  if (requestsChanged) renderRequests();
  if (requestsChanged || rowsChanged(old.usage, next.usage, ['id', 'audit_id', 'request_id', 'role', 'input_tokens', 'output_tokens', 'cached_input_tokens', 'reasoning_output_tokens'])) {
    renderUsage(next.usage, next.requests);
  }
  controls();
}

// At most one state read in flight. An event during a read requests one more
// snapshot, including the final change at the end of a stream.
let needsRefresh = false, pendingRead;
function refresh() {
  needsRefresh = true;
  if (pendingRead) return pendingRead;
  pendingRead = (async () => {
    try {
      while (needsRefresh) {
        needsRefresh = false;
        const next = await api('/api/state');
        if (stateFailed && !retryRead.hidden) errorBar.hidden = true;
        stateFailed = false;
        if (!state || state.revision !== next.revision) applyState(next);
        else controls();
      }
    } catch (err) {
      stateFailed = true;
      controls();
      showError(err, true);
    } finally {
      pendingRead = null;
    }
  })();
  return pendingRead;
}
const events = new EventSource('/api/events');
events.onopen = () => { realtime = true; controls(); void refresh(); };
events.onerror = () => { realtime = false; controls(); };
events.addEventListener('change', () => { void refresh(); });
window.addEventListener('online', refresh);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    void refresh();
    if (state) void loadMemory(state.session, state.memory_identity);
  }
});
controls();
void refresh();
