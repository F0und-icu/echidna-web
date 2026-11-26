import type {WorkspaceState, RequestDetail} from '../../shared/workbench.js';
import {promptMessages, type PromptMessage} from './prompt.js';
import {at, node, readable} from '../dom.js';
import {api} from '../api.js';
import {renderMarkdown} from '../guidance/markdown.js';

const clock = new Intl.DateTimeFormat('en-GB', {hour:'2-digit', minute:'2-digit', second:'2-digit'});
const timeLabel = (value:string) => value ? clock.format(new Date(value)) : '—';

type RequestState = Pick<WorkspaceState,'session'|'requests'|'messages'>;
interface RequestSource {
  read:(id:string)=>Promise<RequestDetail>;
  missingBody?:string;
}

export function setupRequests(requests:HTMLElement, showError:(error:unknown)=>void,source?:RequestSource) {
  let state: RequestState;
  requests.innerHTML = `
    <div class="request-sidebar"><h3>Requests</h3><div class="request-list" aria-label="Requests, newest first"><p class="panel-hint">No requests yet.</p></div></div>
    <div class="request-detail"><div class="request-toolbar"><h3>Sent prompt</h3>
    <button type="button" class="small-button request-copy" disabled><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" aria-hidden="true"><path d="M7 4H4v13h10v-3M7 2h6l3 3v9H7z"/><path class="copy-check" d="m3.5 10 4.25 4.25 8.75-9"/></svg><span aria-live="polite">Copy</span></button></div>
    <div class="request-data" aria-label="Sent prompt by role" tabindex="0"></div></div>`;
  const reqList = at('.request-list', requests), reqData = at('.request-data', requests);
  const emptyRequests = at('.panel-hint', reqList);
  const copyBtn = at<HTMLButtonElement>('.request-copy', requests), copyLabel = at('span', copyBtn);
  let selectedId: string | undefined, followLatest = true, requestKey = '', detailSerial = 0, shownPrompt: PromptMessage[] = [];
  let copyTimer: number | undefined;

  function resetCopy() {
    if (copyTimer === undefined) return;
    window.clearTimeout(copyTimer);
    copyTimer = undefined;
    copyBtn.classList.remove('copied');
    copyLabel.textContent = 'Copy';
  }

  function renderPrompt(messages: PromptMessage[], hint:string, retry = false) {
    shownPrompt = messages;
    copyBtn.disabled = !messages.length;
    resetCopy();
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
      const section = node('section', 'prompt-message'), body = node('div', 'markdown-body');
      renderMarkdown(body, msg.text);
      section.append(node('h4', '', readable(msg.role)), body);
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
    const key = JSON.stringify([state.session, id, req?.detail_revision, req?.state]);
    if (requestKey === key) return;
    requestKey = key;
    const serial = ++detailSerial;
    renderPrompt([], req ? 'Reading prompt…' : 'Select a request to inspect its prompt.');
    if (!req) return;
    try {
      const detail = await (source ? source.read(req.id) : api<RequestDetail>('/api/request?id=' + encodeURIComponent(req.id)));
      if (serial !== detailSerial) return;
      if (detail.body == null) {
        renderPrompt([], source?.missingBody ?? 'The CLI reported this sample without a captured prompt.');
      } else renderPrompt(promptMessages(detail.body, state.messages), 'This request contains no displayable role or prompt text.');
    } catch (err) {
      if (serial === detailSerial) renderPrompt([], err instanceof Error ? err.message : String(err), true);
    }
  }
  function renderRequests(next: RequestState, switched:boolean, changed:boolean) {
    state = next;
    if (!changed) return;
    if (switched) followLatest = true;
    const existing = new Map(Array.from(reqList.querySelectorAll('button'), btn => [btn.dataset.id, btn]));
    emptyRequests.hidden = !!state.requests.length;
    let nextRow = emptyRequests;
    for (const [i, req] of state.requests.entries()) {
      let btn = existing.get(req.id);
      if (btn) existing.delete(req.id);
      else {
        btn = node('button', 'request-item');
        btn.type = 'button';
        btn.dataset.id = req.id;
        btn.append(node('code', '', '#' + String(i + 1).padStart(3, '0')), node('span', '', readable(req.role)), node('time', '', timeLabel(req.time)));
      }
      btn.title = [req.id, readable(req.role), req.state].filter(Boolean).join(' · ');
      if (btn.nextElementSibling !== nextRow) reqList.insertBefore(btn, nextRow);
      nextRow = btn;
    }
    for (const removed of existing.values()) removed.remove();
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
      if (shownPrompt === current) {
        window.clearTimeout(copyTimer);
        copyBtn.classList.add('copied');
        copyLabel.textContent = 'Copied';
        copyTimer = window.setTimeout(resetCopy, 1800);
      }
    } catch (err) {
      showError(err);
    }
  };
  return Object.assign(renderRequests,{hide(){detailSerial++;requestKey='';resetCopy();}});
}
