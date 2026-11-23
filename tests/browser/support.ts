import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import type {Locator, Page} from 'playwright-core';
import type {WorkspaceState} from '../../shared/workbench.js';

export async function state(page: Page): Promise<WorkspaceState> {
  const response = await page.request.get('/api/state');
  assert.ok(response.ok(), 'workspace state');
  return response.json();
}

export async function screenshot(page: Page, folder: string | undefined, name: string) {
  if (!folder) return;
  await mkdir(folder, {recursive:true});
  await page.screenshot({path:join(folder, name)});
}

export async function waitText(target: Locator, text: string) {
  await target.filter({hasText:text}).first().waitFor({state:'attached'});
}

export async function openDetails(target: Locator, open: boolean) {
  await target.evaluate((el, value) => { (el as HTMLDetailsElement).open = value; }, open);
}

export async function submit(page: Page, text: string) {
  await page.locator('#message-text').fill(text);
  await page.locator('.composer [type=submit]').click();
}

export async function ready(page: Page) {
  await page.locator('#new-session:enabled').waitFor();
}
