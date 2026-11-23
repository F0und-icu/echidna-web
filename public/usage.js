const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const amount = value => compact.format(value).toLowerCase();
const series = [
  ['cached', 'Cached input'], ['other', 'Other input'],
  ['unreported', 'Input · cache unknown'], ['output', 'Output']
];

function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

// Optional cached tokens are a subset of input. Unreported cache use cannot
// be assigned to either the cached or uncached part of the stack.
function summarize(rows) {
  const result = { cached: 0, other: 0, unreported: 0, output: 0, known: 0, total: 0, reasoning: null };
  for (const row of rows) {
    if (row.cached_input_tokens == null) {
      result.unreported += row.input_tokens;
    } else {
      result.known++;
      result.cached += row.cached_input_tokens;
      result.other += row.input_tokens - row.cached_input_tokens;
    }
    result.output += row.output_tokens;
    if (row.reasoning_output_tokens != null) result.reasoning = (result.reasoning || 0) + row.reasoning_output_tokens;
    result.total += row.input_tokens + row.output_tokens;
  }
  return result;
}

function scale(maximum) {
  if (!maximum) return { step: 1, top: 1 };
  const target = maximum / 4;
  const unit = 10 ** Math.floor(Math.log10(target));
  const step = Math.max(1, [1, 2, 2.5, 5, 10].find(n => n * unit >= target) * unit);
  return { step, top: Math.ceil(maximum / step) * step };
}

export function setupUsage(root) {
  root.innerHTML = `
    <div class="usage-summary">
      <div><strong id="token-total">—</strong> <span>total tokens</span></div>
      <select id="usage-range" aria-label="Token usage range">
        <option value="0">This session</option><option value="10">Last 10 reports</option><option value="30">Last 30 reports</option>
      </select>
    </div>
    <div class="usage-area"><div class="usage-axis" aria-hidden="true"></div><div class="usage-graph"><div class="usage-bars"></div><div class="usage-ticks" aria-hidden="true"></div></div></div>
    <p class="panel-hint usage-empty" hidden></p>
    <div class="usage-legend"></div>`;
  const at = selector => root.querySelector(selector);
  const range = at('select'), plot = at('.usage-area'), graph = at('.usage-graph');
  const axis = at('.usage-axis'), bars = at('.usage-bars'), ticks = at('.usage-ticks');
  const legend = at('.usage-legend'), total = at('strong'), empty = at('.usage-empty');
  let reports = [], requestNumbers = new Map(), missingReports = 0, lastWidth = -1;

  function render() {
    const limit = Number(range.value);
    const start = limit ? Math.max(0, reports.length - limit) : 0;
    const rows = reports.slice(start);
    plot.hidden = !rows.length;
    empty.hidden = !!rows.length;
    at('.usage-summary span').textContent = !limit && missingReports ? 'reported tokens' : 'total tokens';
    legend.replaceChildren();
    if (!rows.length) {
      empty.textContent = 'Token counts appear when the provider reports usage.';
      total.textContent = '—';
      total.removeAttribute('title');
      return;
    }
    const sums = summarize(rows);
    total.textContent = amount(sums.total);
    total.title = sums.total.toLocaleString('en') + ' tokens in ' + rows.length + ' usage reports';
    if (!limit && missingReports) total.title += ' · ' + missingReports + ' request(s) without a linked usage report';
    const shown = series.filter(([key]) =>
      key === 'output' || (key === 'unreported' ? sums.known < rows.length : sums.known > 0));
    for (const [key, label] of shown) {
      const item = element('span', 'legend-item', '');
      item.append(element('i', 'usage-color ' + key, ''), label, element('b', '', amount(sums[key])));
      item.title = sums[key].toLocaleString('en') + ' ' + label +
        (key === 'unreported' ? ' (cached count was not reported)' : '');
      legend.append(item);
    }

    const width = Math.max(1, graph.clientWidth);
    const bucketSize = Math.max(1, Math.ceil(rows.length / Math.max(1, Math.floor(width / 11))));
    const groups = [];
    let highest = 0;
    function rowLabel(index) {
      const number = requestNumbers.get(rows[index].request_id);
      return number ? '#' + String(number).padStart(3, '0') : 'U' + String(start + index + 1).padStart(3, '0');
    }
    for (let offset = 0; offset < rows.length; offset += bucketSize) {
      const members = rows.slice(offset, offset + bucketSize);
      const values = summarize(members);
      const label = members.length === 1 ? rowLabel(offset) : rowLabel(offset) + '–' + rowLabel(offset + members.length - 1);
      groups.push({ values, label, role: members.length === 1 ? members[0].role : members.length + ' usage reports' });
      highest = Math.max(highest, values.total);
    }
    const { step, top } = scale(highest);
    axis.replaceChildren();
    for (let n = 0; n <= top; n += step) {
      const tick = element('span', '', amount(n));
      tick.style.bottom = (100 * n / top) + '%';
      axis.append(tick);
    }
    graph.style.setProperty('--tick-size', (100 * step / top) + '%');
    const fragment = document.createDocumentFragment();
    for (const group of groups) {
      const column = element('div', 'usage-column', '');
      const bar = element('div', 'usage-bar', '');
      bar.style.height = (100 * group.values.total / top) + '%';
      for (const [key] of shown) {
        if (!group.values[key]) continue;
        const block = element('i', 'usage-color ' + key, '');
        block.style.flexGrow = group.values[key];
        bar.append(block);
      }
      const detail = [group.label + ' · ' + group.role, ...shown.map(([key, label]) =>
        label + ': ' + group.values[key].toLocaleString('en'))];
      if (group.values.reasoning != null) detail.push('Reported reasoning tokens within output: ' + group.values.reasoning.toLocaleString('en'));
      column.title = detail.join('\n');
      column.setAttribute('aria-label', detail.join(', '));
      column.setAttribute('role', 'img');
      column.append(bar);
      fragment.append(column);
    }
    bars.replaceChildren(fragment);
    ticks.replaceChildren();
    const labelCount = Math.min(groups.length, Math.max(1, Math.min(4, Math.floor(width / 62))));
    for (let i = 0; i < labelCount; i++) {
      const pos = labelCount === 1 ? 0 : Math.round(i * (groups.length - 1) / (labelCount - 1));
      const tick = element('span', '', groups[pos].label.split('–')[0]);
      tick.style.left = (100 * (pos + 0.5) / groups.length) + '%';
      ticks.append(tick);
    }
  }
  range.addEventListener('change', render);
  new ResizeObserver(() => {
    if (graph.clientWidth !== lastWidth) {
      lastWidth = graph.clientWidth;
      if (reports.length && lastWidth) render();
    }
  }).observe(graph);
  return (usage, requests) => {
    reports = usage;
    requestNumbers = new Map(requests.map((r, i) => [r.id, i + 1]));
    const linked = new Set(usage.map(row => row.request_id));
    missingReports = requests.filter(row => !linked.has(row.id)).length;
    render();
  };
}
