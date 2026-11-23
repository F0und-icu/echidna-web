import assert from 'node:assert/strict';
import type {Page} from 'playwright-core';
import type {MemoryDoc, RequestDetail} from '../../shared/workbench.js';
import {openDetails, ready, state, submit, waitText} from './support.ts';

export async function requestChecks(page: Page) {
  const answer = page.locator('.chat-entry.assistant'), previous = await answer.count();
  await submit(page, 'Summarize the field notes.');
  await answer.nth(previous).waitFor();
  await ready(page);
  const next = await state(page);
  assert.ok(next.messages.some(m => m.role === 'tool' && m.name === 'read_file'));
  const transcript = await page.locator('.conversation-log').innerText();
  assert.match(transcript, /Summarize the field notes\./);
  assert.match(transcript, /The next review is on Friday\./);
  assert.doesNotMatch(transcript, /read_file|\[request budget\]|response\.output_text\.delta/);
  const reader = page.locator('.tool-record').filter({has:page.getByText('read_file', {exact:true})}).first();
  const activity = reader.locator('xpath=ancestor::details[contains(@class,"chat-activity")]');
  await openDetails(activity, true);
  await openDetails(reader, true);
  assert.match(await reader.innerText(), /field-notes\.md/);
  assert.match(await reader.locator('.tool-result-text').innerText(), /review is on Friday/);
  assert.doesNotMatch(await reader.innerText(), /configured deadline|truncated: false/);
  await openDetails(reader, false);
  await openDetails(activity, false);

  const detailView = page.locator('.request-detail');
  let selectorId: string | undefined, primaryId: string | undefined;
  for (const {id} of next.requests) {
    const response = await page.request.get('/api/request', {params:{id}});
    const detail: RequestDetail = await response.json();
    const wire: {instructions:string; input:{type:string}[]} = JSON.parse(detail.body!);
    if (wire.instructions.startsWith('Select the task relationship')) selectorId = id;
    if (wire.input.some(item => item.type === 'function_call_output')) {
      assert.ok(wire.instructions.includes('You are a concise field notes editor.'));
      primaryId = id;
    }
  }
  assert.ok(selectorId && primaryId, 'captured selector and followup requests');
  await page.locator('.request-item[data-id=' + JSON.stringify(selectorId) + ']').click();
  await waitText(detailView, 'Select the task relationship');
  assert.doesNotMatch(await detailView.innerText(), /TASK_CONTEXT_CANDIDATES_V1\n\{/);
  await page.locator('.request-item[data-id=' + JSON.stringify(primaryId) + ']').click();
  await waitText(detailView, 'You are a concise field notes editor.');
  const blocks = await detailView.locator('.prompt-message').evaluateAll(items => items.map(el => ({
    role:el.querySelector('h4')!.textContent!, text:el.querySelector('pre')!.textContent!
  })));
  assert.ok(blocks.every(b => ['System','Developer','User','Assistant'].includes(b.role)));
  assert.ok(blocks.some(b => ['System','Developer'].includes(b.role) && b.text.includes('You are a concise field notes editor.')));
  assert.ok(blocks.some(b => b.text.includes('Read the field notes and summarize the draft and review date.')));
  assert.ok(blocks.some(b => b.role === 'User' && b.text.includes('Summarize the field notes.')));
  const shown = blocks.map(b => b.role + '\n' + b.text).join('\n\n');
  assert.doesNotMatch(shown, /"project_snapshot_full"|"function_call_output"|"tool_choice"|"additionalProperties":|TASK_CONTEXT_CANDIDATES_V1\n\{|Input chat:project-|Keep summaries concise\./);
  assert.equal(await page.locator('.request-code,.request-headers,[data-tab=headers]').count(), 0);
  assert.equal(await detailView.getByRole('button',{name:/^(Raw body|Headers)$/}).count(), 0);
  await detailView.getByRole('button',{name:'Copy'}).click();
  await detailView.getByRole('button',{name:'Copied'}).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), shown);

  const before = (await state(page)).requests.length;
  await submit(page, '/agent');
  const cli = page.locator('.chat-entry.system').filter({hasText:'field-notes-editor'});
  await waitText(cli, 'CLI');
  await ready(page);
  assert.equal((await state(page)).requests.length, before, 'local CLI command');
}

export async function memoryChecks(page: Page) {
  const doc = async (): Promise<MemoryDoc> => (await page.request.get('/api/memory?scope=project')).json();
  const file = await doc(), draft = file.text + '\nBrowser edit';
  const editor = page.locator('.memory-page textarea'), status = page.locator('.memory-status');
  await editor.fill(draft);
  await page.locator('[data-scope=agent]').click();
  await status.filter({hasText:/Unavailable|Read only/}).waitFor();
  assert.equal(await editor.isEditable(), false);
  await page.locator('[data-scope=project]').click();
  await waitText(status, 'Unsaved changes');
  assert.equal(await editor.inputValue(), draft);
  const session = (await state(page)).session!;
  const rival = await page.request.put('/api/memory', {data:{scope:'project',session,revision:file.revision,text:file.text+'\nExternal edit'}});
  assert.ok(rival.ok(), 'second editor write');
  await page.locator('.memory-save').click();
  await page.locator('.memory-conflict').waitFor();
  assert.equal(await editor.inputValue(), draft);
  await page.locator('.memory-conflict summary').click();
  await page.locator('[data-resolve=draft]').click();
  await page.locator('.memory-save').click();
  await waitText(status, 'Saved locally');
  assert.equal((await doc()).text, draft);
  await editor.fill(draft + ' unsaved');
  await page.locator('#new-session').click();
  await page.waitForFunction(id => document.querySelector('#session-label')!.textContent !== id, session);
  await waitText(status, 'Unsaved changes');
  assert.equal(await editor.inputValue(), draft + ' unsaved');
  await page.locator('.recent-session[data-id=' + JSON.stringify(session) + ']').click();
  await page.waitForFunction(id => document.querySelector('#session-label')!.textContent === id, session);
  await waitText(status, 'Unsaved changes');
  assert.equal(await editor.inputValue(), draft + ' unsaved');
  await waitText(page.locator('.chat-entry.user .chat-image-name'), 'Image attachment');
  await page.locator('.chat-code-block').first().waitFor({state:'attached'});
  assert.equal(await page.locator('.subcommand').count(), 2);
  await editor.fill(draft);
}
