import type {TaskUsage} from '../../shared/usage.js';
import {api} from '../api.js';
import {at, node, revealPaperContent, waitMark} from '../dom.js';
import type {ReceiptTask, StatementState} from './statement.js';

const number = new Intl.NumberFormat('en-US');
const percent = new Intl.NumberFormat('en-US', {style:'percent',maximumFractionDigits:1});

export function setupTaskBills(directory: HTMLElement, paper: HTMLElement, render: (state: StatementState, task: ReceiptTask) => void,
    readTasks:(session:string)=>Promise<TaskUsage>=session=>api<TaskUsage>('/api/usage/tasks?'+new URLSearchParams({session}))) {
  const list = at('.task-bill-list', directory), status = at('.task-directory-status', directory);
  const retry = at<HTMLButtonElement>('button', directory);
  let state: StatementState | undefined, selected: string | null | undefined, revision = 0;
  let tasks: ReceiptTask[] = [];

  function show(task: ReceiptTask, animate = false) {
    for (const [i, button] of [...list.children].entries()) {
      button.setAttribute('aria-pressed', String(tasks[i] === task));
    }
    render(state!, task);
    paper.hidden = false;
    if (animate) revealPaperContent(paper);
  }
  function choices(next: TaskUsage) {
    const focused = tasks[[...list.children].findIndex(el => el === document.activeElement)];
    const attributed = new Set(next.tasks.flatMap(task => task.audit_ids));
    const unassigned = state!.usage.filter(report => !attributed.has(report.audit_id));
    const amounts = new Map(state!.usage.map(row => [row.audit_id, row.input_tokens + row.output_tokens]));
    const sessionTotal = [...amounts.values()].reduce((total, amount) => total + amount, 0);
    tasks = next.tasks.slice().reverse().map(t => ({id:t.id, title:t.title, auditIds:new Set(t.audit_ids.filter(id => amounts.has(id)))}));
    if (unassigned.length) tasks.push({id:null, title:'Unassigned reports', auditIds:new Set(unassigned.map(r => r.audit_id))});
    list.replaceChildren(...tasks.map(task => {
      const button = node('button'), count = task.auditIds.size;
      button.type = 'button';
      const total = [...task.auditIds].reduce((sum, audit) => sum + amounts.get(audit)!, 0);
      const measure = node('span', 'task-share'), fill = node('span');
      measure.setAttribute('aria-hidden', 'true');
      const amount = node('small', '', count ? number.format(total) + ' tokens' : 'No reports');
      if (count && sessionTotal) {
        const fraction = total / sessionTotal;
        fill.style.width = fraction * 100 + '%';
        const share = node('span', '', percent.format(fraction));
        share.title = 'Share of reported Session tokens';
        amount.append(share);
      }
      measure.append(fill);
      measure.hidden = !count || !sessionTotal;
      button.append(node('strong', '', task.title), amount, measure);
      button.onclick = () => {
        selected = task.id;
        show(task, true);
      };
      return button;
    }));
    const task = tasks.find(item => item.id === selected) ?? tasks[0];
    if (task) show(task);
    else paper.hidden = true;
    status.textContent = tasks.length ? '' : 'No tasks or usage reports recorded in this session.';
    if (focused) (list.children[tasks.findIndex(t => t.id === focused.id)] as HTMLElement | undefined)?.focus({preventScroll:true});
  }

  async function update(next: StatementState) {
    const request = ++revision;
    if (!state || state.session !== next.session) {
      tasks = [];
      selected = undefined;
      list.replaceChildren();
    }
    state = next;
    retry.hidden = true;
    if (!tasks.length) {
      paper.hidden = true;
      if(next.session)status.replaceChildren(waitMark(),'Loading tasks…');
      else status.textContent='Open a session to view its task bills.';
    }
    if (!next.session) return;
    try {
      const response = await readTasks(next.session);
      if (request === revision) choices(response);
    } catch (error) {
      if (request !== revision) return;
      status.textContent = error instanceof Error ? error.message : String(error);
      retry.hidden = false;
    }
  }
  retry.onclick = () => update(state!);
  return {update, hide() { revision++; }};
}
