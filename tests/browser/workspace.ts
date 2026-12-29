import assert from 'node:assert/strict';
import type {Page} from 'playwright-core';
import type {MemoryDoc, RequestDetail} from '../../shared/workbench.js';
import {responseText} from '../../src/requests/prompt.ts';
import {openDetails, ready, releaseCheckTool, state, submit, waitText} from './support.ts';

export async function requestChecks(page: Page) {
  const inspector=page.locator('[data-panel=requests]');
  const answer = page.locator('.chat-entry.assistant'), previous = await answer.count();
  const pinned = inspector.locator('.request-item').last();
  await pinned.press('Enter');
  const pinnedId = await pinned.getAttribute('data-id');
  await waitText(page.locator('.prompt-message .markdown-body li'), 'source_ranges');
  const detailScroll = await inspector.locator('.request-data').evaluate(el => { el.scrollTop = 30; return el.scrollTop; });
  assert.ok(detailScroll > 0, 'demo prompt overflows its panel');
  const session = (await state(page)).session;
  const task = [
    'Summarize the field notes.', '', '## Review checklist', '', '- Keep the **date** and `owner`.',
    '', '```json', '{', '  "review": "Friday"', '}', '```', '', 'First note', 'Second note'
  ].join('\n');
  const sent = await page.request.post('/api/message', {data:{session, text:task}});
  assert.ok(sent.ok(), 'submit an offline turn while the inspector has keyboard focus');
  await answer.nth(previous).waitFor();
  await ready(page);
  assert.equal(await inspector.locator('.request-item:focus[aria-pressed=true]').getAttribute('data-id'), pinnedId);
  assert.equal(await inspector.locator('.request-data').evaluate(el => el.scrollTop), detailScroll);
  const next = await state(page);
  assert.ok(next.messages.some(m => m.role === 'tool' && m.name === 'read_file'));
  const transcript = await page.locator('.conversation-log').innerText();
  assert.match(transcript, /Summarize the field notes\./);
  assert.match(transcript, /The next review is on Friday\./);
  assert.doesNotMatch(transcript, /read_file|\[request budget\]|response\.output_text\.delta/);
  const activity = page.locator('#conversation-content .chat-activity').filter({hasText:'1 tool call'}).last();
  await activity.locator(':scope > summary').click();
  const reader = activity.locator('.tool-record').filter({has:page.getByText('read_file', {exact:true})}).first();
  await openDetails(reader, true);
  await reader.locator('.tool-result-text').waitFor();
  assert.match(await reader.innerText(), /field-notes\.md/);
  assert.match(await reader.locator('.tool-result-text').innerText(), /review is on Friday/);
  assert.doesNotMatch(await reader.innerText(), /configured deadline|truncated: false/);
  await openDetails(reader, false);
  await openDetails(activity, false);

  const detailView = inspector.locator('.request-detail');
  let selectorId: string | undefined, primary: RequestDetail | undefined;
  for (const {id} of next.requests) {
    const response = await page.request.get('/api/request', {params:{id}});
    const detail: RequestDetail = await response.json();
    const wire: {instructions:string; input:{type:string}[]} = JSON.parse(detail.body!);
    if (wire.instructions.startsWith('Select the task relationship')) selectorId = id;
    if (wire.input.some(item => item.type === 'function_call_output')) {
      assert.ok(wire.instructions.includes('You are a concise field notes editor.'));
      primary = detail;
    }
  }
  assert.ok(selectorId && primary, 'captured selector and followup requests');
  await inspector.locator('.request-item[data-id=' + JSON.stringify(selectorId) + ']').click();
  await waitText(detailView, 'Select the task relationship');
  for(const fold of await detailView.locator('details.observation-fold').all())await openDetails(fold,true);
  const candidates=detailView.locator('.request-sent-view .observation-body').filter({hasText:'TASK_CONTEXT_CANDIDATES_V1'}).first();
  await candidates.scrollIntoViewIfNeeded();
  await candidates.waitFor();
  assert.match(await detailView.innerText(), /TASK_CONTEXT_CANDIDATES_V1/,'selector context is captured content, not reconstructed operator dialogue');
  await inspector.locator('.request-item[data-id=' + JSON.stringify(primary.id) + ']').click();
  await waitText(detailView, 'You are a concise field notes editor.');
  for(const fold of await detailView.locator('details.observation-fold').all())await openDetails(fold,true);
  const blocks: {role:string;text:string}[] = [];
  // Offscreen prompt bodies defer layout. Inspect each block where a user
  // reads it before asserting its rendered text, rather than only its DOM.
  for (const block of await detailView.locator('.request-sent-view .prompt-message').all()) {
    await block.scrollIntoViewIfNeeded();
    blocks.push({role:await block.locator(':scope > h4,:scope > summary').innerText(),text:await block.locator('.observation-body').innerText()});
  }
  assert.ok(blocks.some(b => b.role==='System · instructions' && b.text.includes('You are a concise field notes editor.')));
  assert.ok(blocks.some(b => b.text.includes('Read the field notes and summarize the draft and review date.')));
  assert.ok(blocks.some(b => b.role === 'User' && b.text.includes('Summarize the field notes.')));
  const userBody = detailView.locator('.markdown-body').filter({has:page.getByRole('heading', {name:'Review checklist', level:2})});
  await userBody.scrollIntoViewIfNeeded();
  assert.equal(await userBody.locator('li strong').innerText(), 'date');
  assert.equal(await userBody.locator('li code').innerText(), 'owner');
  assert.equal(await userBody.locator('pre > code').textContent(), '{\n  "review": "Friday"\n}\n');
  assert.match(await userBody.innerText(), /First note\nSecond note/);
  const source=primary.body!;
  assert.ok(JSON.parse(source).input.some((item:{type:string})=>item.type==='function_call_output'));
  const inspectedText=blocks.map(block=>block.text).join('\n');
  assert.match(inspectedText, /function_call_output/,'tool results remain inspectable');
  assert.match(inspectedText, /Keep summaries concise\./,'Core Memory remains inspectable');
  assert.equal(primary.capture?.phase,'prepared_for_send');
  assert.match(await detailView.locator('.request-capture').innerText(), /preparation alone does not confirm network delivery/);
  for(const omission of primary.capture!.omitted)assert.ok((await detailView.locator('.request-capture').innerText()).includes(omission));
  assert.equal(await page.locator('.request-code,.request-headers,[data-tab=headers]').count(), 0);
  assert.equal(await detailView.getByRole('button',{name:/^(Raw body|Headers)$/}).count(), 0);
  const copy = detailView.getByRole('button',{name:'Copy',exact:true});
  const copyWidth = (await copy.boundingBox())!.width;
  await copy.press('Enter');
  const copied = detailView.getByRole('button',{name:'Copied',exact:true});
  await copied.waitFor();
  assert.equal((await copied.boundingBox())!.width, copyWidth);
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), source);
  await copy.waitFor();
  assert.ok(await copy.evaluate(el => el === document.activeElement));
  await detailView.getByRole('tab',{name:'Response',exact:true}).click();
  assert.match(await detailView.locator('.request-response-view').innerText(), /The next review is on Friday\./);
  await copy.click();await copied.waitFor();
  assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),responseText(primary.responses),'response Copy belongs to the selected captured request');
  await detailView.getByRole('tab',{name:'Sent',exact:true}).click();

  const before = (await state(page)).requests.length;
  await submit(page, '/agent');
  const cli = page.locator('.chat-entry.system').filter({hasText:'field-notes-editor'});
  await waitText(cli, 'CLI');
  await ready(page);
  assert.equal((await state(page)).requests.length, before, 'local CLI command');
}

export async function memoryChecks(page: Page) {
  await page.locator('#overview-link').click();
  const doc = async (): Promise<MemoryDoc> => (await page.request.get('/api/memory?scope=project')).json();
  const file = await doc(), draft = file.text + '\n## Browser edit\n\nKeep **Friday** on the calendar.';
  const editor = page.locator('.memory-page textarea'), status = page.locator('.memory-status');
  const preview = page.locator('.memory-preview'), mode = page.locator('.memory-mode');
  await preview.getByRole('heading', {name:'Field notes'}).waitFor();
  assert.equal(await preview.getByRole('listitem').count(), 2);
  assert.ok(await editor.isHidden());
  assert.equal(await mode.innerText(), 'Edit');
  await mode.click();
  await editor.fill(draft);
  await mode.click();
  await preview.getByRole('heading', {name:'Browser edit'}).waitFor();
  assert.equal(await preview.locator('strong').textContent(), 'Friday');
  assert.equal((await doc()).text, file.text, 'preview leaves the file untouched');
  const originalHeading = await preview.getByRole('heading', {name:'Browser edit'}).elementHandle();
  const refresh = page.waitForResponse(response => new URL(response.url()).pathname === '/api/memory');
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await (await refresh).finished();
  assert.ok(await originalHeading!.evaluate(el => el.isConnected), 'refresh retains the selected preview DOM');
  await mode.click();
  const selected = () => editor.evaluate(el => [(el as HTMLTextAreaElement).selectionStart, (el as HTMLTextAreaElement).selectionEnd]);
  await editor.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(3, 8));
  await page.locator('[data-scope=agent]').click();
  await status.filter({hasText:/Unavailable|Read only/}).waitFor();
  assert.ok(await mode.isHidden());
  assert.equal(await editor.isEditable(), false);
  await page.locator('[data-scope=project]').click();
  await waitText(status, 'Unsaved changes');
  assert.equal(await editor.inputValue(), draft);
  assert.deepEqual(await selected(), [3,8]);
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
  await preview.getByRole('heading', {name:'Browser edit'}).waitFor();
  assert.ok(await editor.isHidden());
  assert.equal((await doc()).text, draft);
  const unsaved = draft + ' unsaved';
  const waitForRetainedDraft = (destination: 'new' | 'original') =>
    page.waitForFunction(({destination, session, unsaved}) => {
      const active = document.querySelector('#session-label')!.textContent;
      const atDestination = destination === 'original' ? active === session : !!active && active !== session;
      const status = destination === 'original' ? 'Unsaved changes' : 'Draft retained · read only';
      return atDestination && document.querySelector('.memory-status')!.textContent === status
        && document.querySelector<HTMLTextAreaElement>('.memory-page textarea')!.value === unsaved;
    }, {destination, session, unsaved});
  await mode.click();
  await editor.fill(unsaved);
  await page.locator('#new-session').click();
  await ready(page);
  await waitForRetainedDraft('new');
  assert.equal((await state(page)).memory_identity[1], 'agent', 'new Chat owns Agent memory');
  assert.equal((await doc()).writable, false, 'Project memory is read only in the new Chat');
  assert.equal(await editor.isEditable(), false, 'the Project draft is retained without enabling writes from another scope');
  await page.locator('.recent-session[data-id=' + JSON.stringify(session) + ']').click();
  await ready(page);
  await waitForRetainedDraft('original');
  assert.equal((await doc()).writable, true, 'returning to the original Project-memory Session restores editing');
  assert.equal(await editor.isEditable(), true);
  assert.equal(await page.locator('.chat-entry.user .chat-image-name').textContent(),'pasted.png','a warm return preserves the original upload name');
  await page.locator('.chat-code-block').first().waitFor({state:'attached'});
  const restored=await releaseCheckTool(page);
  assert.equal(await restored.locator('.subcommand').count(),0,'warm return drops command details until access is rechecked');
  await openDetails(restored,true);
  await restored.locator('.subcommand').nth(1).waitFor({state:'attached'});
  assert.equal(await restored.locator('.subcommand').count(), 2);
  await page.locator('#overview-link').click();
  await editor.fill(draft);
  await mode.click();
  // A fresh native restore has artifact references instead of browser file names.
  for(let i=0;i<4;i++){
    await page.locator('#new-session').click();
    await ready(page);
  }
  await page.locator('.recent-session[data-id=' + JSON.stringify(session) + ']').click();
  await ready(page);
  await waitText(page.locator('.chat-entry.user .chat-image-name'), 'Image attachment');
  await page.locator('.chat-code-block').first().waitFor({state:'attached'});
  const tool=await releaseCheckTool(page);
  await openDetails(tool,true);
  await tool.locator('.subcommand').nth(1).waitFor({state:'attached'});
  assert.equal(await tool.locator('.subcommand').count(),2);
  await page.locator('#overview-link').click();
}
