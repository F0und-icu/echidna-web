import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import type {Page} from 'playwright-core';
import {parse} from 'smol-toml';
import type {SessionSettingsDoc} from '../../shared/settings.js';
import {screenshot, state} from './support.ts';

export async function capacityChecks(page:Page,folder?:string) {
  const original=await state(page);
  assert.ok(original.demo&&original.session&&original.capacity?.report);
  const session=original.session,enabled=original.autoCompact;
  assert.equal(enabled,true);
  const button=page.locator('#conversation-content .capacity-trigger');
  const dialog=page.getByRole('dialog',{name:'Context capacity'});
  const draft=page.locator('#message-text'),viewport=page.viewportSize();
  await draft.fill('Keep this draft while inspecting the input budget.');
  for(const width of [1440,390,320]){
    await page.setViewportSize({width,height:850});
    if(!await button.isVisible())await page.locator('[data-view="conversation"]').click();
    await button.click();
    await dialog.locator('summary').click();
    assert.ok(await dialog.evaluate(el=>el.querySelector('.capacity-compact')!.getBoundingClientRect().bottom<=el.getBoundingClientRect().bottom));
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth&&el.getBoundingClientRect().left>=0&&
      el.getBoundingClientRect().right<=innerWidth&&el.getBoundingClientRect().top>=0&&el.getBoundingClientRect().bottom<=innerHeight));
    const limit=original.capacity.report.limit.toLocaleString('en-US');
    assert.ok((await dialog.innerText()).includes(limit));
    await screenshot(page,folder,'capacity-'+width+'.png');
    await dialog.locator('summary').click();
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'hidden'});
  }
  if(viewport)await page.setViewportSize(viewport);
  await button.click();
  const toggle=dialog.getByRole('switch',{name:'Automatic compaction'});
  for(const value of [false,true]){
    await toggle.click();
    await dialog.locator('.capacity-auto[aria-checked="'+value+'"]:enabled').waitFor();
    assert.equal((await state(page)).autoCompact,value);
  }
  await dialog.getByRole('button',{name:'Inspect'}).click();
  await dialog.getByText('Refreshed estimate').waitFor();
  assert.deepEqual((await state(page)).timings,original.timings);
  assert.equal(await draft.inputValue(),'Keep this draft while inspecting the input budget.');
  assert.equal((await state(page)).session,session);
  await page.keyboard.press('Escape');
  await draft.fill('');
}

export async function budgetChecks(workspace: Page, folder?: string) {
  const original = await state(workspace);
  assert.ok(original.demo && original.session);
  const page = await workspace.context().newPage();
  const activate = async (id: string | null) => {
    const response = await workspace.request.post('/api/session', {data:{id}});
    assert.ok(response.ok());
  };
  try {
    await activate(null);
    const {session} = await state(page);
    assert.ok(session && session !== original.session);
    const [settings] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === '/api/settings' && new URL(r.url()).searchParams.get('session') === session),
      page.goto('/configuration?section=context'),
    ]);
    assert.ok(settings.ok());
    const doc: SessionSettingsDoc = await settings.json();
    assert.equal(doc.session, session);
    const disk = async () => {
      const config = parse(await readFile(doc.path, 'utf8')) as {runtime?:{context_budget?:Record<string,number>}};
      return config.runtime?.context_budget;
    };
    await page.getByRole('button', {name:'Context budget', exact:true}).click();
    const row = (key: string) => page.locator(`[data-setting='${JSON.stringify(['runtime','context_budget',key])}']`);
    const reserve = row('output_reserve_bps'), diagnostic = row('diagnostic_task_bps');
    const percent = reserve.locator('input[inputmode=decimal]'), fine = diagnostic.locator('input[inputmode=decimal]');
    const slider = diagnostic.getByRole('slider'), saveButton = page.locator('#config-save');
    const save = async (shortcut = false) => {
      const [response] = await Promise.all([
        page.waitForResponse(r => new URL(r.url()).pathname === '/api/settings' && r.request().method() === 'PUT'),
        shortcut ? percent.press('Control+s') : saveButton.click(),
      ]);
      assert.equal(response.status(), 200, await response.text());
      assert.equal(response.request().postDataJSON().session, session);
      await page.locator('#config-status').filter({hasText:/saved/i}).waitFor();
    };
    assert.equal(await percent.inputValue(), '12.5');
    assert.match(await reserve.innerText(), /%/);
    assert.equal(await reserve.getByRole('slider').inputValue(), '12.5');
    assert.equal(await fine.inputValue(), '3.13');
    assert.match(await diagnostic.innerText(), /%/);
    assert.equal(await slider.inputValue(), '3.13');
    assert.equal((await disk())?.output_reserve_bps, undefined);

    const bytes = row('max_core_file_bytes'), items = row('compaction_reference_items');
    assert.equal(await bytes.getByRole('slider').count(), 0);
    assert.equal(await items.getByRole('slider').count(), 0);
    const exact = bytes.getByRole('textbox'), add = bytes.getByRole('button', {name:/increase/i});
    await exact.fill('9007199254740992');
    await add.click();
    assert.equal(await exact.inputValue(), '9007199254740993');
    await exact.fill('0');
    assert.ok(await bytes.getByRole('button', {name:/decrease/i}).isDisabled());
    await exact.fill('262143');
    await add.click();
    await items.getByRole('button', {name:/decrease/i}).press('Enter');
    assert.equal(await items.getByRole('textbox').inputValue(), '63');
    await percent.fill('12.34');
    await save(true);
    assert.equal(await percent.evaluate(box => box === document.activeElement), true);
    await page.locator('#config-status.editor-saved').waitFor();
    const saved = await disk();
    assert.equal(saved?.output_reserve_bps, 1234);
    assert.equal(saved?.max_core_file_bytes, 262144);
    assert.equal(saved?.compaction_reference_items, 63);
    assert.equal(await percent.inputValue(), '12.34');
    await page.locator('#config-section-title').scrollIntoViewIfNeeded();
    await screenshot(page, folder, 'context-budget-desktop.png');

    const pane = page.locator('.config-section');
    const top = await pane.evaluate(el => { el.scrollTop = el.scrollHeight; return el.scrollTop; });
    assert.ok(top > 0);
    await page.getByRole('button', {name:'Providers', exact:true}).click();
    await page.getByRole('textbox',{name:'Model',exact:true}).waitFor();
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.waitForFunction(() => !document.querySelector('#config-fields')!.getAnimations().length);
    await page.getByRole('button', {name:'Context budget', exact:true}).click();
    await reserve.waitFor();
    await page.getByRole('button',{name:'Reload from disk',exact:true,disabled:false}).waitFor();
    const motions=await page.locator('#config-fields').evaluate(el=>el.getAnimations().length);
    assert.equal(motions, 0);
    assert.equal(await pane.evaluate(el => el.scrollTop), top);
    await page.emulateMedia({reducedMotion:null});

    await page.setViewportSize({width:390, height:844});
    await percent.scrollIntoViewIfNeeded();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    for (const control of [percent, reserve.getByRole('slider'), reserve.getByRole('button', {name:/reset/i})]) {
      const box = await control.boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= 390);
    }
    await screenshot(page, folder, 'context-budget-mobile.png');

    const unchanged = await readFile(doc.path, 'utf8');
    await slider.press('ArrowRight');
    assert.equal(await fine.inputValue(), '3.14');
    assert.ok(await saveButton.isEnabled());
    await percent.fill('12.345');
    assert.equal(await percent.inputValue(), '12.345');
    assert.equal(await percent.getAttribute('aria-invalid'), 'true');
    await reserve.getByText(/up to two decimal places/i).waitFor();
    assert.ok(await saveButton.isDisabled());
    await percent.press('Control+s');
    assert.equal(await readFile(doc.path, 'utf8'), unchanged);
    assert.equal((await disk())?.diagnostic_task_bps, undefined);

    await percent.fill('');
    await save();
    const cleared = await disk();
    assert.equal(cleared?.output_reserve_bps, undefined);
    assert.equal(cleared?.diagnostic_task_bps, 314);
    assert.equal(await percent.inputValue(), '12.5');
    await diagnostic.getByRole('button', {name:/reset/i}).click();
    await save();
    assert.equal((await disk())?.diagnostic_task_bps, undefined);
    assert.equal(await fine.inputValue(), '3.13');
  } finally {
    await page.close();
    if ((await state(workspace)).session !== original.session) await activate(original.session);
  }
}
