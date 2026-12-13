import type {DailyModelUsage, DailyUsage, DailyUsageDay} from '../../shared/usage.js';
import {api} from '../api.js';
import {at, node, waitMark} from '../dom.js';

const number = new Intl.NumberFormat('en-US');
const compact = new Intl.NumberFormat('en-US', {notation:'compact', maximumFractionDigits:1});
// The server has already assigned each date to a local calendar day.
const labelDate = new Intl.DateTimeFormat('en-US', {month:'short', day:'numeric', timeZone:'UTC'});
const fullDate = new Intl.DateTimeFormat('en-US', {year:'numeric', month:'short', day:'numeric', timeZone:'UTC'});
const calendar = (date: string) => new Date(date + 'T00:00:00Z');
const metrics = [
  ['requests','Requests'], ['reports','Usage reports'], ['input_tokens','Input'], ['output_tokens','Output'],
  ['cached_input_tokens','Cached input'], ['reasoning_output_tokens','Reasoning output']
] as const;
const tokens = (day: DailyUsageDay) => day.input_tokens + day.output_tokens;

function value(day: DailyUsageDay, key: keyof DailyUsageDay) {
  const unreported = day.reports === 0 && (key === 'input_tokens' || key === 'output_tokens');
  return day[key] == null || unreported ? '—' : number.format(day[key]);
}

function svg(tag: string, attributes: Record<string, string | number>) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, attribute] of Object.entries(attributes)) el.setAttribute(name, String(attribute));
  return el;
}

function chart(kind: 'requests' | 'tokens', days: DailyUsageDay[], dates: string[], select: (index: number) => void) {
  const requests = kind === 'requests', title = requests ? 'API requests' : 'Reported tokens';
  const counts = days.map(day => requests ? day.requests : tokens(day));
  const sum = counts.reduce((n, count) => n + count, 0);
  const peak = Math.max(1, ...counts);
  const unit = 10 ** Math.floor(Math.log10(peak));
  const ceiling = ([1, 2, 5, 10].find(step => step * unit >= peak)!) * unit;
  const x = (i: number) => 100 * (i + .5) / days.length, y = (n: number) => 100 - n * 100 / ceiling;

  const figure = node('figure', 'daily-chart');
  const caption = node('figcaption');
  const heading = node('h4', '', title);
  const total = node('strong', 'daily-chart-total', !requests && !days.some(d => d.reports) ? '—' : number.format(sum));
  total.title = 'Total for this period';
  caption.append(heading, total);
  figure.append(caption);

  const graph = node('div', 'daily-graph');
  const axis = node('div', 'daily-scale');
  axis.setAttribute('aria-hidden', 'true');
  for (const tick of [ceiling, ceiling / 2, 0]) axis.append(node('span', '', Number.isInteger(tick) ? compact.format(tick) : ''));
  const plot = node('div', 'daily-plot');
  plot.dataset.chart = kind;
  plot.tabIndex = 0;
  plot.setAttribute('role', 'slider');
  plot.setAttribute('aria-label', title + ' by day');
  plot.setAttribute('aria-valuemin', '1');
  plot.setAttribute('aria-valuemax', String(days.length));
  const drawing = svg('svg', {viewBox:'0 0 100 100', preserveAspectRatio:'none', 'aria-hidden':'true'});
  drawing.append(svg('path', {class:'daily-grid', d:'M0 0H100 M0 50H100 M0 100H100'}));
  if (requests) {
    const points = counts.map((n, i) => x(i) + ' ' + y(n));
    drawing.append(svg('path', {class:'daily-area', d:'M' + x(0) + ' 100 L' + points.join(' L') + ' L' + x(days.length - 1) + ' 100 Z'}),
      svg('path', {class:'daily-line', d:'M' + points.join(' L')}));
  } else {
    const width = Math.min(8, 66 / days.length);
    days.forEach((day, i) => {
      const left = x(i) - width / 2;
      drawing.append(svg('rect', {class:'daily-input', x:left, y:y(day.input_tokens), width, height:100 - y(day.input_tokens)}),
        svg('rect', {class:'daily-output', x:left, y:y(tokens(day)), width, height:100 - y(day.output_tokens)}));
    });
  }
  const cursor = node('span', 'daily-cursor'), marker = node('span', 'daily-dot');
  cursor.setAttribute('aria-hidden', 'true');
  plot.append(drawing, cursor);
  if (requests) cursor.append(marker);
  const ticks = node('div', 'daily-ticks');
  ticks.setAttribute('aria-hidden', 'true');
  for (const i of [0, Math.floor((days.length - 1) / 2), days.length - 1]) {
    const tick = node('span', '', labelDate.format(calendar(dates[i])));
    tick.style.left = x(i) + '%';
    ticks.append(tick);
  }
  graph.append(axis, plot, ticks);
  figure.append(graph);
  const legend = node('div', 'daily-legend');
  if (requests) legend.append(node('span', 'legend-requests', 'Observed requests'));
  else legend.append(node('span', 'legend-input', 'Input'), node('span', 'legend-output', 'Output'));
  figure.append(legend);
  let index = 0;
  const point = (event: PointerEvent) => {
    const bounds = plot.getBoundingClientRect();
    select(Math.min(days.length - 1, Math.max(0, Math.floor((event.clientX - bounds.left) * days.length / bounds.width))));
  };
  plot.onpointerdown = point;
  plot.onpointermove = event => { if (event.pointerType === 'mouse' || event.buttons) point(event); };
  plot.onkeydown = event => {
    let next: number;
    switch (event.key) {
      case 'ArrowLeft': case 'ArrowDown': next = Math.max(0, index - 1); break;
      case 'ArrowRight': case 'ArrowUp': next = Math.min(days.length - 1, index + 1); break;
      case 'Home': next = 0; break;
      case 'End': next = days.length - 1; break;
      default: return;
    }
    event.preventDefault();
    select(next);
  };
  return {figure, plot, update(i: number) {
    index = i;
    const day = days[i];
    cursor.style.left = x(i) + '%';
    if (requests) marker.style.top = y(day.requests) + '%';
    plot.setAttribute('aria-valuenow', String(i + 1));
    const amount = requests ? number.format(day.requests) + ' requests' : day.reports
      ? number.format(tokens(day)) + ' tokens, ' + value(day, 'input_tokens') + ' input, ' + value(day, 'output_tokens') + ' output'
      : 'no token reports';
    plot.setAttribute('aria-valuetext', fullDate.format(calendar(dates[i])) + ', ' + amount);
  }};
}

function modelCard(model: DailyModelUsage, dates: string[], select: (i: number) => void) {
  const section = node('section', 'daily-model');
  const title = model.model ?? 'Unattributed model';
  section.setAttribute('aria-label', title);
  section.append(node('h3', '', title));
  const charts = node('div', 'daily-charts');
  const requests = chart('requests', model.days, dates, select);
  const usage = chart('tokens', model.days, dates, select);
  charts.append(requests.figure, usage.figure);
  const details = node('div', 'daily-details'), selected = node('div', 'daily-day');
  const date = node('time'), total = node('strong'), list = node('dl');
  selected.append(date, total);
  const values = metrics.map(([key, label]) => {
    const pair = node('div'), dd = node('dd');
    dd.dataset.metric = key;
    pair.append(node('dt', '', label), dd);
    list.append(pair);
    return dd;
  });
  details.append(selected, list);
  section.append(charts, details);
  return {section, model:model.model, requests:requests.plot, tokens:usage.plot, update(i: number) {
    date.dateTime = dates[i];
    date.textContent = fullDate.format(calendar(dates[i]));
    total.textContent = (model.days[i].reports ? number.format(tokens(model.days[i])) : '—') + ' tokens';
    metrics.forEach(([key], j) => { values[j].textContent = value(model.days[i], key); });
    requests.update(i);
    usage.update(i);
  }};
}

export function setupDailyUsage(root: HTMLElement) {
  root.classList.add('daily-usage');
  root.innerHTML = `
    <header class="daily-head">
      <div><h2>Daily bill</h2><p class="daily-period"></p></div>
      <div class="daily-ranges" role="group" aria-label="Usage period">
        <button type="button" aria-pressed="true">7 days</button><button type="button" aria-pressed="false">30 days</button>
      </div>
    </header>
    <p class="daily-status" role="status"></p>
    <button type="button" class="daily-retry" hidden>Retry</button>
    <section class="daily-calendar" aria-label="Daily project total" hidden>
      <div class="daily-date-row">
        <button type="button" class="day-arrow" aria-label="Previous day">‹</button>
        <div class="daily-dates" role="group" aria-label="Billing day"></div>
        <button type="button" class="day-arrow" aria-label="Next day">›</button>
      </div>
      <div class="daily-recap"><time></time><strong></strong><span></span></div>
    </section>
    <div class="daily-models"></div>
    <p class="daily-note" hidden>Requests include prepared attempts and previously captured provider POSTs. Preparation does not confirm delivery. Input includes cached tokens. Output includes reasoning tokens. A dash means the value was not fully reported.</p>`;
  const period = at('.daily-period', root), status = at('.daily-status', root), cards = at('.daily-models', root);
  const note = at('.daily-note', root), retry = at<HTMLButtonElement>('.daily-retry', root);
  const calendarBox = at('.daily-calendar', root), dates = at('.daily-dates', root);
  const [back, forward] = calendarBox.querySelectorAll<HTMLButtonElement>('.day-arrow');
  const recapDate = at<HTMLTimeElement>('.daily-recap time', root);
  const dailyTotal = at('.daily-recap strong', root), reports = at('.daily-recap span', root);
  const weekday = new Intl.DateTimeFormat('en-US', {weekday:'short', timeZone:'UTC'});
  const buttons = [...root.querySelectorAll<HTMLButtonElement>('.daily-ranges button')];
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  let data: DailyUsage | undefined, views: ReturnType<typeof modelCard>[] = [];
  let totals: {tokens:number; requests:number; reports:number}[] = [];
  let selectedDate = '', days = 7, active = false, revision = 0;
  function select(i: number) {
    const current = data!;
    selectedDate = current.dates[i];
    const buttons = dates.querySelectorAll<HTMLButtonElement>('button');
    for (const [j, button] of buttons.entries()) {
      button.tabIndex = j === i ? 0 : -1;
      button.setAttribute('aria-pressed', String(j === i));
    }
    // Keep the selected date in the horizontal strip without moving the page when hovering over a chart.
    const day = buttons[i], left = day.offsetLeft - dates.scrollLeft;
    if (left < 0) dates.scrollLeft += left;
    else if (left + day.offsetWidth > dates.clientWidth) dates.scrollLeft += left + day.offsetWidth - dates.clientWidth;
    back.disabled = i === 0;
    forward.disabled = i === current.dates.length - 1;
    const dayTotal = totals[i];
    recapDate.dateTime = selectedDate;
    recapDate.textContent = fullDate.format(calendar(selectedDate));
    dailyTotal.textContent = dayTotal.reports ? number.format(dayTotal.tokens) + ' tokens' : 'No reported tokens';
    reports.textContent = number.format(dayTotal.requests) + (dayTotal.requests === 1 ? ' request' : ' requests') +
      ' · ' + number.format(dayTotal.reports) + (dayTotal.reports === 1 ? ' report' : ' reports');
    for (const view of views) view.update(i);
  }
  back.onclick = () => select(data!.dates.indexOf(selectedDate) - 1);
  forward.onclick = () => select(data!.dates.indexOf(selectedDate) + 1);
  dates.onkeydown = event => {
    const all = data!.dates, i = all.indexOf(selectedDate);
    const target = {ArrowLeft:i - 1, ArrowRight:i + 1, Home:0, End:all.length - 1}[event.key];
    if (target === undefined) return;
    event.preventDefault();
    const index = Math.max(0, Math.min(all.length - 1, target));
    select(index);
    (dates.children[index] as HTMLButtonElement).focus({preventScroll:true});
  };
  function render(next: DailyUsage) {
    const focused = document.activeElement;
    const previous = views.find(v => v.requests === focused || v.tokens === focused);
    if (!data || data.dates[0] !== next.dates[0] || data.dates.length !== next.dates.length) {
      dates.replaceChildren(...next.dates.map((date, i) => {
        const item = node('button'), instant = calendar(date);
        item.type = 'button';
        item.setAttribute('aria-label', fullDate.format(instant));
        item.append(node('small', '', weekday.format(instant)), node('span', '', String(instant.getUTCDate())));
        item.onclick = () => select(i);
        return item;
      }));
    }
    calendarBox.hidden = false;
    data = next;
    totals = next.dates.map((_, i) => next.models.reduce((sum, {days}) => {
      const day = days[i];
      return {tokens:sum.tokens + tokens(day), reports:sum.reports + day.reports, requests:sum.requests + day.requests};
    }, {tokens:0, reports:0, requests:0}));
    const peak = Math.max(1, ...totals.map(day => day.tokens));
    totals.forEach((day, i) => {
      const button = dates.children[i] as HTMLButtonElement;
      button.title = day.reports ? number.format(day.tokens) + ' reported tokens' : 'No reported tokens';
      button.style.setProperty('--usage', day.tokens * 100 / peak + '%');
    });
    views = data.models.map(model => modelCard(model, next.dates, i => { if (next.dates[i] !== selectedDate) select(i); }));
    cards.replaceChildren(...views.map(view => view.section));
    const index = next.dates.indexOf(selectedDate);
    select(index < 0 ? next.dates.length - 1 : index);
    if (previous) {
      const replacement = views.find(v => v.model === previous.model);
      replacement?.[previous.requests === focused ? 'requests' : 'tokens'].focus({preventScroll:true});
    }
    period.textContent = fullDate.formatRange(calendar(next.dates[0]), calendar(next.dates.at(-1)!)) + ' · ' + next.time_zone;
    status.textContent = views.length ? '' : 'No API requests or token reports recorded for this period.';
    note.hidden = !views.length;
  }
  async function refresh() {
    if (!active) return;
    const current = ++revision;
    retry.hidden = true;
    if (!data) status.replaceChildren(waitMark(),'Loading daily usage…');
    try {
      const response = await api<DailyUsage>('/api/usage/daily?' + new URLSearchParams({days:String(days), time_zone:zone}));
      if (current === revision) render(response);
    } catch (error) {
      if (current !== revision) return;
      status.textContent = error instanceof Error ? error.message : String(error);
      retry.hidden = false;
    }
  }
  buttons.forEach((button, i) => {
    button.onclick = () => {
      const size = i === 0 ? 7 : 30;
      if (days === size) return;
      days = size;
      for (const option of buttons) option.setAttribute('aria-pressed', String(option === button));
      data = undefined;
      views = [];
      cards.replaceChildren();
      calendarBox.hidden = true;
      period.textContent = '';
      note.hidden = true;
      void refresh();
    };
  });
  retry.onclick = refresh;
  return {show() { active = true; return refresh(); }, hide() { active = false; revision++; }, refresh};
}
