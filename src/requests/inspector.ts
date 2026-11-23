import type {WorkspaceState, RequestDetail} from '../../shared/workbench.js';
import {promptMessages, type PromptMessage} from './prompt.js';
import {at, node, readable} from '../dom.js';
import {api} from '../api.js';

const clock = new Intl.DateTimeFormat('en-GB', {hour:'2-digit', minute:'2-digit', second:'2-digit'});
const timeLabel = (value:string) => value ? clock.format(new Date(value)) : '—';

export function setupRequests(requests:HTMLElement, showError:(error:unknown)=>void) {
  let state: WorkspaceState;
  requests.innerHTML = `
    <div class="request-sidebar"><h3>Requests</h3><div class="request-list" aria-label="Requests, newest first"></div></div>
    <div class="request-detail"><div class="request-toolbar"><h3>Sent prompt</h3>
    <button type="button" class="small-button request-copy" disabled><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" aria-hidden="true"><path d="M7 4H4v13h10v-3M7 2h6l3 3v9H7z"/></svg><span>Copy</span></button></div>
    <div class="request-data" aria-label="Sent prompt by role" tabindex="0"></div></div>`;
  const reqList = at('.request-list', requests), reqData = at('.request-data', requests);
  const copyBtn = at<HTMLButtonElement>('.request-copy', requests);
  let selectedId: string | undefined, followLatest = true, requestKey = '', detailSerial = 0, shownPrompt: PromptMessage[] = [];

  function renderPrompt(messages: PromptMessage[], hint:string, retry = false) {
    shownPrompt = messages;
    copyBtn.disabled = !messages.length;
    at('span', copyBtn).textContent = 'Copy';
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
  async function selectRequest(id: string | undefined) {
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
      const detail = await api<RequestDetail>('/api/request?id=' + encodeURIComponent(req.id));
      if (serial !== detailSerial) return;
      if (detail.body == null) {
        renderPrompt([], 'The CLI reported this sample without a captured prompt.');
        return;
      }
      renderPrompt(promptMessages(detail.body, state.messages), 'This request contains no displayable role or prompt text.');
    } catch (err) {
      if (serial === detailSerial) renderPrompt([], err instanceof Error ? err.message : String(err), true);
    }
  }
  function renderRequests(next: WorkspaceState, switched:boolean, changed:boolean) {
    state = next;
    if (!changed) return;
    if (switched) followLatest = true;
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
    const btn = event.target instanceof Element && event.target.closest('button');
    if (!btn) return;
    followLatest = false;
    void selectRequest(btn.dataset.id);
  };
  copyBtn.onclick = async () => {
    const current = shownPrompt;
    const text = current.map(msg => readable(msg.role) + '\n' + msg.text).join('\n\n');
    try {
      await navigator.clipboard.writeText(text);
      if (shownPrompt === current) at('span', copyBtn).textContent = 'Copied';
    } catch (err) {
      showError(err);
    }
  };
  return renderRequests;
}
