import type {Usage, WorkspaceState} from '../../shared/workbench.js';
import {at, node, readable} from '../dom.js';

export type StatementState = Pick<WorkspaceState, 'session' | 'project' | 'requests' | 'usage' | 'mediaUsage'>;
export type ReceiptTask = {id: string | null; title: string; auditIds: ReadonlySet<string>};
const format = new Intl.NumberFormat('en-US');
const day = new Intl.DateTimeFormat('en-GB', {day:'2-digit', month:'short', year:'numeric'});
const stamp = new Intl.DateTimeFormat('en-US', {month:'short', day:'numeric', hour:'2-digit', minute:'2-digit', hour12:false});
const pageSize = 25;
const ranges = [[0,'This session'], [10,'Last 10 reports'], [30,'Last 30 reports']] as const;
const count = (value: number | null | undefined) => value == null ? '—' : format.format(value);
const reportCount = (n: number) => format.format(n) + (n === 1 ? ' report' : ' reports');

function timestamp(value: string, format: Intl.DateTimeFormat) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : format.format(date);
}

function subset(value: number, reported: number, total: number) {
  if (reported === 0) return '—';
  return reported === total ? count(value) : count(value) + ' in ' + reportCount(reported);
}

function line(report: Usage, ordinal: number, request: {number:number;role:string} | undefined, open: boolean) {
  const row = node('tr');
  row.dataset.auditId = report.audit_id;
  const entry = node('th', 'statement-entry');
  entry.scope = 'row';
  const details = node('details');
  details.open = open;
  const summary = node('summary');
  const caption = node('span', 'statement-entry-caption');
  const time = node('time', '', timestamp(report.time, stamp));
  time.dateTime = report.time;
  time.title = report.time;
  caption.append(node('strong', '', readable(request?.role??report.role)), time);
  summary.append(node('span', 'statement-ordinal', 'U' + String(ordinal).padStart(3, '0')), caption);
  details.append(summary);
  const references = node('dl', 'statement-references');
  const ref = (key: string, value: string) => references.append(node('dt', '', key), node('dd', '', value));
  ref('Audit ID', report.audit_id);
  if (report.request_id != null) {
    const label = request ? 'Request #' + String(request.number).padStart(3, '0') : 'Request ID';
    ref(label, report.request_id);
    if(request&&request.role!==report.role)ref('Provider role',readable(report.role));
  } else ref('Request link', 'Unavailable');
  ref('Cached input', report.cached_input_tokens == null ? 'Unreported' : count(report.cached_input_tokens));
  ref('Reasoning output', report.reasoning_output_tokens == null ? 'Unreported' : count(report.reasoning_output_tokens));
  details.append(references);
  entry.append(details);
  row.append(entry);
  for (const [key, value] of [
    ['input',report.input_tokens], ['cached',report.cached_input_tokens], ['output',report.output_tokens],
    ['reasoning',report.reasoning_output_tokens], ['total',report.input_tokens + report.output_tokens]
  ] as const) {
    const cell = node('td', 'statement-' + key, count(value));
    if (value == null) cell.setAttribute('aria-label', 'Unreported');
    row.append(cell);
  }
  return row;
}

export function setupStatement(root: HTMLElement,scope='') {
  root.innerHTML = `
    <div class="receipt-workspace" hidden>
      <fieldset class="statement-ranges" aria-label="Statement range"><legend class="sr-only">Statement range</legend></fieldset>
      <div class="receipt-roll"><article class="billing-paper" aria-labelledby="statement-title">
      <header class="receipt-heading">
        <div class="receipt-brand"><img src="/mark.svg#mono" alt=""><strong>Echidna</strong></div>
        <h2 id="statement-title">Session receipt</h2>
      </header>
      <dl class="receipt-meta">
        <div><dt>Project</dt><dd class="statement-project"></dd></div>
        <div><dt>Session</dt><dd class="receipt-session"></dd></div>
        <div class="receipt-task" hidden><dt>Task</dt><dd></dd></div>
        <div><dt>Date</dt><dd class="statement-period">—</dd></div>
      </dl>
      <section class="statement-ledger" aria-labelledby="statement-lines">
        <h3 id="statement-lines" class="sr-only">Report details</h3>
        <table aria-label="Usage reports"><thead><tr>
          <th scope="col">Report</th><th scope="col">Input</th><th scope="col" class="statement-cached">Cached</th>
          <th scope="col">Output</th><th scope="col" class="statement-reasoning">Reasoning</th><th scope="col">Total</th>
        </tr></thead><tbody></tbody></table>
        <p class="statement-empty" hidden></p>
      </section>
      <section class="statement-media" aria-label="Media operation usage" hidden></section>
      <footer class="receipt-footer">
        <dl class="receipt-reconciliation">
          <div><dt>Input tokens</dt><dd id="receipt-input">—</dd></div>
          <div class="receipt-subset"><dt>Cached input</dt><dd id="receipt-cached">—</dd></div>
          <div><dt>Output tokens</dt><dd id="receipt-output">—</dd></div>
          <div class="receipt-subset"><dt>Reasoning output</dt><dd id="receipt-reasoning">—</dd></div>
        </dl>
        <div class="receipt-total"><h3>Total tokens</h3><strong id="statement-total">—</strong></div>
        <div class="receipt-report-count"><span>Provider usage</span><span id="statement-count">0 reports</span></div>
        <p class="statement-note">Cached tokens are included in input and reasoning tokens in output. A dash means unreported.</p>
      </footer>
      </article></div>
      <nav class="statement-pagination" aria-label="Report pages" hidden>
        <span></span><button type="button" data-page="previous">Previous</button><button type="button" data-page="next">Next</button>
      </nav>
    </div>`;
  if(scope){
    for(const element of root.querySelectorAll<HTMLElement>('[id]'))element.id=scope+'-'+element.id;
    for(const element of root.querySelectorAll<HTMLElement>('[aria-labelledby]'))
      element.setAttribute('aria-labelledby',element.getAttribute('aria-labelledby')!.split(' ').map(id=>scope+'-'+id).join(' '));
  }
  const find = <T extends HTMLElement = HTMLElement>(selector: string) => at<T>(scope?selector.replace(/#([\w-]+)/g,'#'+scope+'-$1'):selector, root);
  const workspace = find('.receipt-workspace');
  const range = find<HTMLFieldSetElement>('fieldset');
  const tbody = find('tbody'), empty = find('.statement-empty');
  const pagination = find('.statement-pagination');
  const previous = find<HTMLButtonElement>('[data-page=previous]'), next = find<HTMLButtonElement>('[data-page=next]');
  let state: StatementState | undefined, task: ReceiptTask | undefined, limit = 0, page = 0;
  let rows: Usage[] = [], requestNumbers = new Map<string, {number:number;role:string}>(), ordinals = new Map<string, number>();
  for (const [size, text] of ranges) {
    const label = node('label');
    const radio = node('input');
    radio.type = 'radio';
    radio.name = scope?scope+'-statement-range':'statement-range';
    radio.value = String(size);
    radio.checked = size === 0;
    label.append(radio, node('span', '', text));
    radio.onchange = () => { limit = size; page = 0; render(); };
    range.append(label);
  }

  function renderRows() {
    const start = Math.max(0, rows.length - page * pageSize);
    const end = Math.max(0, start - pageSize);
    const focusedReport = tbody.querySelector('summary:focus')?.closest('tr')?.dataset.auditId;
    const expanded = new Set([...tbody.querySelectorAll<HTMLElement>('details[open]')].map(d => d.closest('tr')!.dataset.auditId));
    const fragment = document.createDocumentFragment();
    for (let i = start - 1; i >= end; i--) {
      const item = rows[i];
      fragment.append(line(item, ordinals.get(item.audit_id)!, item.request_id ? requestNumbers.get(item.request_id) : undefined, expanded.has(item.audit_id)));
    }
    tbody.replaceChildren(fragment);
    if (focusedReport) tbody.querySelector<HTMLElement>(`tr[data-audit-id="${CSS.escape(focusedReport)}"] summary`)?.focus({preventScroll:true});
    pagination.hidden = rows.length <= pageSize;
    previous.disabled = page === 0;
    next.disabled = end === 0;
    find('.statement-pagination span').textContent = 'Page ' + (page + 1) + ' of ' + Math.ceil(rows.length / pageSize);
  }
  previous.onclick = () => { page--; renderRows(); };
  next.onclick = () => { page++; renderRows(); };

  function render() {
    if (!state) return;
    const media=find('.statement-media');
    const operations=task?[]:state.mediaUsage??[];media.hidden=!operations.length;
    const revision=JSON.stringify(operations);
    if(media.dataset.revision!==revision){media.dataset.revision=revision;media.replaceChildren(node('h3','','Media operations'));
      for(const row of operations){
        const detail=node('details','statement-media-operation'),capture=row.capture;
        detail.append(node('summary','',readable(capture.operation)+' · '+capture.phase));
        if(capture.request_id)detail.append(node('p','', 'Provider request · '+capture.request_id));
        const usage=capture.response?.usage;
        detail.append(node('pre','',usage===undefined?'Provider usage was not reported.':JSON.stringify(usage,null,2)));
        if(capture.error)detail.append(node('p','',capture.error));
        media.append(detail);
      }
    }
    rows = task ? state.usage.filter(row => task!.auditIds.has(row.audit_id)) : limit ? state.usage.slice(-limit) : state.usage;
    range.hidden = !!task;
    range.disabled = !state.session || !state.usage.length;
    find('#statement-title').textContent = task?.id === null ? 'Unassigned usage' : task ? 'Task receipt' : 'Session receipt';
    find('.receipt-task').hidden = !task;
    find('.receipt-task dd').textContent = task?.id === null ? 'No confirmed task' : task?.title ?? '';
    find('.statement-project').textContent = state.project;
    const session = find('.receipt-session');
    session.textContent = state.session && state.session.length > 22 ? '…' + state.session.slice(-20) : state.session ?? '—';
    session.title = state.session ?? '';
    find('#statement-count').textContent = reportCount(rows.length);
    const hasRows = rows.length > 0;
    let earliest = Infinity, latest = -Infinity;
    let input = 0, output = 0, cached = 0, cachedReports = 0, reasoning = 0, reasoningReports = 0;
    for (const item of rows) {
      const observed = Date.parse(item.time);
      if (observed < earliest) earliest = observed;
      if (observed > latest) latest = observed;
      input += item.input_tokens;
      output += item.output_tokens;
      if (item.cached_input_tokens != null) { cached += item.cached_input_tokens; cachedReports++; }
      if (item.reasoning_output_tokens != null) { reasoning += item.reasoning_output_tokens; reasoningReports++; }
    }
    const firstDay = Number.isFinite(earliest) ? day.format(earliest) : '—';
    const lastDay = Number.isFinite(latest) ? day.format(latest) : '—';
    find('.statement-period').textContent = firstDay === lastDay ? firstDay : firstDay + ' – ' + lastDay;
    find('#statement-total').textContent = hasRows ? count(input + output) : '—';
    find('#receipt-input').textContent = hasRows ? count(input) : '—';
    find('#receipt-output').textContent = hasRows ? count(output) : '—';
    find('#receipt-cached').textContent = subset(cached, cachedReports, rows.length);
    find('#receipt-reasoning').textContent = subset(reasoning, reasoningReports, rows.length);
    empty.hidden = hasRows;
    if (!hasRows) empty.textContent = task ? 'No usage reports attributed to this task yet.'
      : state.session ? 'No usage reports yet.' : 'Open a session to view its statement.';
    find('table').hidden = !hasRows;
    find('.statement-note').hidden = !hasRows;
    page = Math.min(page, Math.max(0, Math.ceil(rows.length / pageSize) - 1));
    renderRows();
  }

  return (nextState: StatementState, nextTask?: ReceiptTask) => {
    if (state?.session !== nextState.session || task?.id !== nextTask?.id) {
      page = 0;
      tbody.replaceChildren();
    }
    state = nextState;
    task = nextTask;
    requestNumbers = new Map(state.requests.map((request, i) => [request.id, {number:i+1,role:request.role}]));
    ordinals = new Map(state.usage.map((report, i) => [report.audit_id, i + 1]));
    render();
    workspace.hidden = false;
  };
}
