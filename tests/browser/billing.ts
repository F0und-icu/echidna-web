import assert from 'node:assert/strict';
import type {Page} from 'playwright-core';
import type {Usage} from '../../shared/workbench.js';
import {viewport} from './layout.ts';
import {screenshot, state} from './support.ts';

const formatted = (n: number) => n.toLocaleString('en-US');
const sum = (reports: Usage[]) => reports.reduce((n, r) => n + r.input_tokens + r.output_tokens, 0);

async function checkStatement(page: Page, reports: Usage[]) {
  const statement = page.locator('#billing-page');
  await statement.getByRole('heading', {name:'Usage receipt'}).waitFor();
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
  await checkStatement(page, before.usage);

  await page.goBack();
  await draft.waitFor();
  assert.equal(await draft.inputValue(), 'A draft to keep while reading the statement.');
  await page.goForward();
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
    assert.equal((await direct.goto('/billing'))?.status(), 200);
    await checkStatement(direct, before.usage);
    assert.equal((await direct.reload())?.status(), 200);
    await checkStatement(direct, before.usage);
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
    assert.deepEqual(detailReads, [], 'billing can show counts without fetching a prompt or memory file');

    await direct.locator('#new-session').click();
    await direct.waitForFunction(old => {
      const label = document.querySelector('#session-label')?.textContent;
      return location.pathname === '/' && label && label !== old;
    }, after.session);
    await direct.locator('#billing-link').click();
    await direct.getByText('No usage reports yet.', {exact:true}).waitFor();
    // One ordinary demo turn yields a complete short receipt on either screen.
    const newSession = (await state(direct)).session;
    const sent = await direct.request.post('/api/message',{data:{session:newSession,text:'Summarize the field notes.'}});
    assert.ok(sent.ok());
    await direct.locator('#statement-count').filter({hasText:/^3 reports$/}).waitFor();
    await direct.locator('#connection-status[data-state=connected]').waitFor();
    const short = (await state(direct)).usage;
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
  await page.route('**/api/state', route => route.fulfill({json:fixture}));
  try {
    await page.goto('/billing');
    await checkStatement(page, usage);
    const report = page.getByRole('table',{name:'Usage reports'});
    const row = report.locator('[data-audit-id="sample-32"]');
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
    fixture = {...fixture,usage:[]};
    await page.reload();
    await page.getByText('No usage reports yet.',{exact:true}).waitFor();
    assert.equal(await page.locator('#statement-total').innerText(),'—');
    fixture = {...fixture,session:null};
    await page.reload();
    await page.getByText('Open a session to view its statement.',{exact:true}).waitFor();
  } finally { await page.close(); }
}

export async function mobileBilling(page: Page) {
  await page.locator('#show-sidebar').tap();
  await page.getByRole('link',{name:'Billing'}).tap();
  await checkStatement(page,(await state(page)).usage);
  assert.equal(await page.locator('#show-sidebar').getAttribute('aria-expanded'), 'false');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'statement fits the mobile viewport');
  await receiptLayout(page, true);
  await page.getByRole('radio',{name:'Last 10 reports'}).check();
  await checkStatement(page,(await state(page)).usage.slice(-10));
  await page.getByRole('button',{name:'Back to overview'}).tap();
  await page.locator('#panel-grid').waitFor();
}
