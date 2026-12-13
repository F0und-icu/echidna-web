import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {Locator, Page} from 'playwright-core';
import type {WorkspaceState} from '../../shared/workbench.js';
import type {SessionSettingsDoc} from '../../shared/settings.js';

export const stateEndpoint=(url:URL)=>url.pathname==='/api/state';

export async function state(page: Page): Promise<WorkspaceState> {
  const response = await page.request.get('/api/state');
  assert.ok(response.ok(), 'workspace state');
  return response.json();
}

// Shared resources outlive disposable Sessions. Keep each offline browser case isolated.
export async function resourceFixture(page:Page) {
  const current=await state(page);
  assert.ok(current.demo&&current.session,'resource fixtures only mutate the offline demo');
  const response=await page.request.get('/api/settings',{params:{session:current.session,scope:'resources'}});
  assert.ok(response.ok(),await response.text());
  const doc:SessionSettingsDoc=await response.json(),bytes=await readFile(doc.path);
  return {doc,restore:()=>writeFile(doc.path,bytes)};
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

// The demo's two release checks precede its JSON reply. On a cold restore
// their tool cards are only created when the reader opens that activity.
export async function releaseCheckTool(page: Page) {
  const activity = page.locator('#conversation-content .chat-activity:has(+ .chat-entry.assistant .chat-code-block)').first();
  await openDetails(activity, true);
  const tool = activity.locator('.tool-record').filter({has:page.getByText('run_commands', {exact:true})}).first();
  await tool.waitFor({state:'attached'});
  return tool;
}

export async function submit(page: Page, text: string) {
  await page.locator('#message-text').fill(text);
  await page.locator('.composer [type=submit]').click();
}

export async function ready(page: Page) {
  await page.locator('#new-session:enabled').waitFor();
  await page.locator('#connection-status:is([data-state=connected],[data-state=recovery])').waitFor();
}
