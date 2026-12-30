import assert from 'node:assert/strict';
import type {Page} from 'playwright-core';
import type {DailyUsage} from '../../shared/usage.js';
import type {Usage} from '../../shared/workbench.js';
import {viewport} from './layout.ts';
import {screenshot, state, stateEndpoint} from './support.ts';

const formatted = (n: number) => n.toLocaleString('en-US');
const sum = (reports: Usage[]) => reports.reduce((n, r) => n + r.input_tokens + r.output_tokens, 0);

async function checkStatement(page: Page, reports: Usage[], title = 'Session receipt') {
  const statement = page.locator('#billing-page');
  await statement.getByRole('heading', {name:title, exact:true}).waitFor();
  const total = statement.locator('#statement-total');
  await total.filter({hasText:formatted(sum(reports))}).waitFor();
  assert.equal(await total.innerText(), formatted(sum(reports)));
  assert.equal(await statement.locator('#statement-count').innerText(), reports.length + (reports.length === 1 ? ' report' : ' reports'));
  const rows = statement.getByRole('table', {name:'Usage reports'}).locator('tbody tr[data-audit-id]');
  assert.deepEqual(await rows.evaluateAll(items => items.map(row => row.getAttribute('data-audit-id'))),
    reports.slice(-25).reverse().map(r => r.audit_id));
  const r = reports.at(-1)!;
  const cells = await rows.first().locator('td').allTextContents();
  assert.deepEqual(cells.slice(-5), [r.input_tokens, r.cached_input_tokens, r.output_tokens, r.reasoning_output_tokens,
    r.input_tokens + r.output_tokens].map(n => n == null ? '—' : formatted(n)));
}

export async function billingNavigation(page: Page, folder?: string) {
  const draft = page.locator('#message-text');
  await draft.fill('A draft to keep while reading the statement.');
  const before = await state(page);
  assert.equal(await page.locator('[data-panel=usage], #show-usage').count(), 0);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await page.getByRole('link', {name:'Billing'}).click();
  assert.equal(new URL(page.url()).pathname, '/billing');
  assert.equal(await page.locator('#billing-link').getAttribute('aria-current'), 'page');
  assert.equal(await draft.isVisible(), false);
  assert.equal(await page.locator('.topbar').evaluate(el => el.getBoundingClientRect().top), 0);
  const taskLink = page.getByRole('link', {name:'Task bill', exact:true});
  const sessionLink = page.getByRole('link', {name:'Session receipt', exact:true});
  await page.getByRole('heading', {name:'Task receipt'}).waitFor();
  assert.equal(await taskLink.getAttribute('aria-current'), 'page');

  await page.goBack();
  await draft.waitFor();
  assert.equal(await draft.inputValue(), 'A draft to keep while reading the statement.');
  await page.goForward();
  await page.getByRole('heading', {name:'Task receipt'}).waitFor();
  await sessionLink.click();
  await checkStatement(page, before.usage);
  await page.getByRole('button',{name:'Back to overview'}).click();
  await draft.waitFor();
  assert.equal(new URL(page.url()).pathname, '/');
  assert.equal(await draft.inputValue(), 'A draft to keep while reading the statement.');
  await draft.fill('');

  // A numeric update arriving while a bookmarked statement is open must reach that page through SSE.
  const direct = await page.context().newPage();
  const detailReads: string[] = [];
  direct.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path === '/api/memory' || path === '/api/request') detailReads.push(path);
  });
  try {
    assert.equal((await direct.goto('/billing?view=session'))?.status(), 200);
    await checkStatement(direct, before.usage);
    assert.equal((await direct.reload())?.status(), 200);
    await checkStatement(direct, before.usage);
    const reading = direct.locator('tr[data-audit-id]').first();
    const audit = await reading.getAttribute('data-audit-id');
    await reading.locator('summary').focus();
    const res = await page.request.post('/api/message',{data:{session:before.session,text:'Confirm the review date.'}});
    assert.ok(res.ok(), 'offline CLI accepted another turn');
    await direct.waitForFunction(previous => {
      const count = document.querySelector('#statement-count')?.textContent;
      return count && Number.parseInt(count, 10) > previous;
    }, before.usage.length);
    await direct.locator('#connection-status[data-state=connected]').waitFor();
    const after = await state(direct);
    assert.equal(after.session, before.session);
    assert.ok(after.usage.length > before.usage.length);
    await checkStatement(direct, after.usage);
    assert.equal(await direct.locator('summary:focus').evaluate(el => el.closest('tr')!.dataset.auditId), audit);
    assert.deepEqual(detailReads, [], 'billing can show counts without fetching a prompt or memory file');

    await direct.locator('#new-session').click();
    await direct.waitForFunction(old => {
      const label = document.querySelector('#session-label')?.textContent;
      return location.pathname === '/' && label && label !== old;
    }, after.session);
    await direct.locator('#billing-link').click();
    await direct.getByText('No tasks or usage reports recorded in this session.', {exact:true}).waitFor();
    // One ordinary demo turn yields a complete short receipt on either screen.
    const newSession = (await state(direct)).session;
    const sent = await direct.request.post('/api/message',{data:{session:newSession,text:'Summarize the field notes.'}});
    assert.ok(sent.ok());
    await direct.locator('#statement-count').filter({hasText:/^2 reports$/}).waitFor();
    await direct.locator('#connection-status[data-state=connected]').waitFor();
    const fresh = await state(direct), short = fresh.usage;
    assert.deepEqual(fresh.requests.map(request=>request.role),['primary','primary'],'a fresh Chat needs only the tool call and its follow-up');
    assert.deepEqual(short.map(report=>report.request_id),fresh.requests.map(request=>request.id));
    await checkStatement(direct, short, 'Task receipt');
    await direct.getByRole('link', {name:'Session receipt',exact:true}).click();
    await checkStatement(direct, short);
    await receiptLayout(direct, false);
    await screenshot(direct, folder, 'billing-desktop.png');
    const device = await direct.context().newCDPSession(direct);
    await viewport(direct, device, 'mobile');
    await receiptLayout(direct, true);
    await screenshot(direct, folder, 'billing-mobile.png');
    await viewport(direct, device, 'desktop');
    await device.detach();
    await direct.locator('.recent-session[data-id="' + after.session + '"]').click();
    await direct.locator('#workspace-title').filter({hasText:'Conversation'}).waitFor();
    // A cached preview opens before Native restoration completes.
    await direct.waitForFunction(session => document.querySelector('#session-label')?.textContent === session
      && document.querySelector('#connection-status')?.getAttribute('data-state') === 'connected'
      && !document.querySelector<HTMLButtonElement>('#new-session')!.disabled, after.session);
    assert.equal(await direct.locator('#session-label').textContent(),after.session);
    assert.equal(new URL(direct.url()).pathname,'/');
    await direct.locator('#billing-link').click();
    await direct.getByRole('link',{name:'Session receipt',exact:true}).click();
    await checkStatement(direct, after.usage);
    assert.equal(new URL(direct.url()).pathname, '/billing');
  } finally { await direct.close(); }
}

async function receiptLayout(page: Page, mobile: boolean) {
  const receipt = page.locator('article.billing-paper');
  const [paper, stage, lines, total] = await Promise.all([receipt.boundingBox(), page.locator('#billing-page').boundingBox(),
    receipt.getByRole('table',{name:'Usage reports'}).boundingBox(), receipt.locator('#statement-total').boundingBox()]);
  assert.ok(paper && stage && lines && total);
  if (mobile) {
    assert.ok(paper.x >= 0 && paper.x + paper.width <= page.viewportSize()!.width + 1, 'receipt fits the mobile width');
    assert.ok(await receipt.evaluate(el => el.scrollWidth <= el.clientWidth), 'receipt content fits the paper');
  } else {
    assert.ok(paper.width < stage.width * .65, 'narrow receipt on the desktop');
  }
  assert.ok(total.y >= lines.y + lines.height - 1 && total.width > 0 && total.height > 0, 'receipt total follows the itemized lines');
}

export async function billingRanges(workspace: Page) {
  // Exercise pagination, partial token reports and empty statements without charging a provider.
  const base = await state(workspace);
  const usage: Usage[] = Array.from({length:34}, (_, i) => ({
    audit_id:'sample-' + i, request_id:null, time:new Date(Date.UTC(2026,10,1,15,i)).toISOString(), role:'primary',
    input_tokens:80 + i, output_tokens:10 + i, ...(i % 2 === 0 ? {cached_input_tokens:0,reasoning_output_tokens:4} : {}),
  }));
  const page = await workspace.context().newPage();
  usage[32].request_id = base.requests[0].id;
  let fixture = {...base,usage};
  await page.route(stateEndpoint, route => route.fulfill({json:fixture}));
  await page.route('**/api/usage/tasks?*', route => route.fulfill({json:{session:base.session,tasks:[
    {id:'task-a',title:'Summarize the field notes',audit_ids:[usage[0].audit_id,usage[2].audit_id]},
    {id:'task-b',title:'Review the release plan',audit_ids:[]},
    {id:'task-c',title:'Prepare the handoff',audit_ids:usage.slice(3).map(row => row.audit_id)},
  ]}}));
  try {
    await page.goto('/');
    await page.locator('#connection-status[data-state=connected]').waitFor();
    await page.emulateMedia({reducedMotion:'no-preference'});
    await page.locator('#billing-link').click();
    await checkStatement(page, usage.slice(3), 'Task receipt');
    const tasks=page.locator('.task-bill-list button');
    assert.equal(await tasks.filter({hasText:'Summarize the field notes'}).locator('small span').textContent(),'4.4%');
    assert.ok(await tasks.filter({hasText:'Review the release plan'}).locator('.task-share').isHidden());
    await page.getByRole('button', {name:/Summarize the field notes/}).and(page.locator('.task-bill-list button')).click();
    await checkStatement(page, [usage[0], usage[2]], 'Task receipt');
    assert.equal(await page.locator('.statement-ordinal').first().innerText(), 'U003');
    await page.getByRole('button', {name:/Review the release plan/}).click();
    await page.getByText('No usage reports attributed to this task yet.').waitFor();
    assert.equal(await page.locator('#statement-total').innerText(), '—');
    await page.getByRole('button', {name:/Unassigned reports/}).click();
    await checkStatement(page, [usage[1]], 'Unassigned usage');
    await page.getByRole('link', {name:'Session receipt',exact:true}).click();
    await checkStatement(page, usage);
    await page.goBack();
    await checkStatement(page, [usage[1]], 'Unassigned usage');
    await page.getByRole('button', {name:'Back to overview'}).click();
    const feed = await page.evaluateHandle(() => {
      document.querySelector<HTMLElement>('#billing-link')!.click();
      document.querySelector<HTMLElement>('.billing-views [data-bill=session]')!.click();
      const animation = document.querySelector('.receipt-roll')!.getAnimations()[0] as CSSAnimation;
      animation.pause();
      animation.currentTime = 0;
      return animation;
    });
    assert.equal(await feed.evaluate(a => a.animationName), 'receipt-feed');
    await checkStatement(page, usage);
    const report = page.getByRole('table',{name:'Usage reports'});
    const row = report.locator('[data-audit-id="sample-32"]');
    const linePosition = await row.boundingBox();
    await feed.evaluate(a => { a.currentTime = Number(a.effect!.getTiming().duration) / 2; });
    assert.deepEqual(await row.boundingBox(), linePosition);
    assert.deepEqual((await row.locator('td').allTextContents()).slice(-5), ['112','0','42','4','154']);
    await row.locator('summary').click();
    assert.ok((await row.innerText()).includes(base.requests[0].id));
    await page.getByRole('button',{name:'Next',exact:true}).click();
    assert.equal(await report.locator('tbody tr[data-audit-id]').count(), 9);
    await page.getByRole('button',{name:'Previous',exact:true}).click();
    await checkStatement(page, usage);
    for (const n of [10, 30]) {
      await page.getByRole('radio',{name:'Last ' + n + ' reports'}).check();
      await checkStatement(page, usage.slice(-n));
    }
    assert.ok(await feed.evaluate(a => document.querySelector('.receipt-roll')!.getAnimations()[0] === a),
      'changing ranges and pages preserves the active feed');
    await page.emulateMedia({reducedMotion:'reduce'});
    assert.equal(await page.locator('.receipt-roll').evaluate(el => el.getAnimations().length), 0);
    await page.goBack();
    await page.goForward();
    assert.equal(await page.locator('.receipt-roll').evaluate(el => el.getAnimations().length), 0);
    await feed.dispose();
    fixture = {...fixture,usage:[]};
    await page.reload();
    await page.getByText('No usage reports yet.',{exact:true}).waitFor();
    assert.equal(await page.locator('#statement-total').innerText(),'—');
    fixture = {...fixture,session:null};
    await page.reload();
    await page.getByText('Open a session to view its statement.',{exact:true}).waitFor();
  } finally { await page.close(); }
}

export async function dailyBilling(workspace: Page, folder?: string) {
  const page = await workspace.context().newPage();
  try {
    await page.goto('/billing?view=session');
    await checkStatement(page, (await state(page)).usage);
    const statement = page.locator('#billing-page');
    const daily = statement.locator('.daily-usage');
    const zone = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
    const loadRange = async (days: 7 | 30, select: () => Promise<void>): Promise<DailyUsage> => {
      const [response] = await Promise.all([page.waitForResponse(response => {
        const url = new URL(response.url());
        return url.pathname === '/api/usage/daily' && url.searchParams.get('days') === String(days);
      }), select()]);
      assert.ok(response.ok(), 'daily archive response');
      assert.equal(new URL(response.url()).searchParams.get('time_zone'), zone);
      const data: DailyUsage = await response.json();
      assert.equal(data.time_zone, zone);
      assert.equal(data.dates.length, days);
      assert.ok(data.models.some(model => model.days.some(day => day.requests > 0 && day.reports > 0)),
        'the offline CLI has recorded requests and reported usage');
      await daily.getByRole('button', {name:days + ' days', exact:true, pressed:true}).waitFor();
      await daily.locator('[role=slider][aria-valuemax="' + days + '"]').first().waitFor();
      const activity=await daily.locator('.daily-dates button').evaluateAll((buttons:HTMLButtonElement[])=>buttons.map(button=>({
        title:button.title,value:parseFloat(button.style.getPropertyValue('--usage')),
      })));
      assert.equal(activity.length,days);
      assert.equal(Math.max(...activity.map(day=>day.value)),100);
      assert.ok(activity.every(day=>day.value===0||day.title.endsWith(' reported tokens')));
      return data;
    };

    const week = await loadRange(7, () => statement.getByRole('link', {name:'Daily bill', exact:true}).click());
    assert.equal(new URL(page.url()).searchParams.get('view'), 'daily');
    await daily.getByRole('heading', {name:'Daily bill', exact:true}).waitFor();
    for (const {model} of week.models) {
      await daily.getByRole('heading', {name:model ?? 'Unattributed model', exact:true}).waitFor();
    }
    const model = week.models.find(series => series.days.some(day => day.requests > 0 && day.reports > 0))!;
    const card = daily.locator('.daily-model').filter({has:page.getByRole('heading', {name:model.model ?? 'Unattributed model', exact:true})});
    const requests = card.getByRole('slider', {name:'API requests by day', exact:true});
    const tokens = card.getByRole('slider', {name:'Reported tokens by day', exact:true});
    const selectedDate = card.locator('.daily-details time');
    const dayShown = (date:string) => card.locator('.daily-details time[datetime="' + date + '"]').waitFor();
    const observed = model.days.findLastIndex(day => day.requests > 0 && day.reports > 0);
    await requests.press('End');
    for (let i = week.dates.length - 1; i > observed; i--) await requests.press('ArrowLeft');
    await dayShown(week.dates[observed]);
    const dayStrip = daily.getByRole('group',{name:'Billing day'});
    const selectedDay = dayStrip.getByRole('button',{pressed:true});
    assert.equal(await selectedDay.innerText(), await dayStrip.getByRole('button').nth(observed).innerText());
    const aggregate = week.models.reduce((n, series) => n + series.days[observed].input_tokens + series.days[observed].output_tokens, 0);
    assert.equal(await daily.locator('.daily-recap strong').innerText(), formatted(aggregate) + ' tokens');
    const expected = model.days[observed];
    for (const key of ['requests', 'reports', 'input_tokens', 'output_tokens', 'cached_input_tokens', 'reasoning_output_tokens'] as const) {
      const count = expected[key];
      assert.equal(await card.locator('.daily-details [data-metric="' + key + '"]').innerText(), count == null ? '—' : formatted(count));
    }
    await screenshot(page, folder, 'billing-daily-desktop.png');

    const month = await loadRange(30, () => daily.getByRole('button', {name:'30 days',exact:true}).click());
    await selectedDay.press('Home');
    await dayShown(month.dates[0]);
    assert.equal(month.models.find(series => series.model === model.model)!.days[0].reports, 0);
    assert.equal(await card.locator('[data-metric=reports]').innerText(), '0');
    assert.equal(await daily.locator('.daily-recap strong').innerText(), 'No reported tokens');
    for (const key of ['input_tokens', 'output_tokens']) {
      assert.equal(await card.locator('[data-metric="' + key + '"]').innerText(), '—', 'no token report for this day');
    }
    await tokens.press('ArrowRight');
    assert.equal(await selectedDate.getAttribute('datetime'), month.dates[1]);
    await tokens.press('End');
    assert.equal(await selectedDate.getAttribute('datetime'), month.dates.at(-1));

    const device = await page.context().newCDPSession(page);
    await page.emulateMedia({reducedMotion:'reduce'});
    await viewport(page, device, 'mobile');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const box = await tokens.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= page.viewportSize()!.width + 1,
      'the complete chart fits the mobile viewport');
    await tokens.tap({position:{x:Math.floor(box.width / 2), y:Math.floor(box.height / 2)}});
    const dayNumber = Number(await tokens.getAttribute('aria-valuenow'));
    assert.ok(dayNumber > 1 && dayNumber < month.dates.length, 'a touch on the chart selects an interior day');
    assert.equal(await selectedDate.getAttribute('datetime'), month.dates[dayNumber - 1]);
    await tokens.press('End');
    await statement.evaluate(el => { el.scrollTop = 0; });
    await screenshot(page, folder, 'billing-daily-mobile.png');
    await device.detach();
    await page.goBack();
    await checkStatement(page, (await state(page)).usage);
    await page.goForward();
    await daily.getByRole('heading', {name:'Daily bill', exact:true}).waitFor();
    await page.reload();
    await card.getByRole('slider', {name:'API requests by day', exact:true}).waitFor();
    await statement.getByRole('link', {name:'Session receipt', exact:true}).click();
    await checkStatement(page, (await state(page)).usage);
    assert.equal(new URL(page.url()).search, '?view=session');
  } finally { await page.close(); }
}

export async function mobileBilling(page: Page) {
  await page.locator('#show-sidebar').tap();
  await page.getByRole('link',{name:'Billing'}).tap();
  await page.getByRole('heading', {name:'Task receipt'}).waitFor();
  await page.getByRole('link',{name:'Session receipt',exact:true}).tap();
  await checkStatement(page,(await state(page)).usage);
  assert.equal(await page.locator('#show-sidebar').getAttribute('aria-expanded'), 'false');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'statement fits the mobile viewport');
  await receiptLayout(page, true);
  await page.getByRole('radio',{name:'Last 10 reports'}).check();
  await checkStatement(page,(await state(page)).usage.slice(-10));
  await page.getByRole('button',{name:'Back to overview'}).tap();
  await page.locator('#panel-grid').waitFor();
}
