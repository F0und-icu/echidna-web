import assert from 'node:assert/strict';
import type {Locator, Page} from 'playwright-core';
import type {ActivityMessage, Message, OutputStream, ToolFrame} from '../../shared/conversation.js';
import type {ReadOutput} from '../../src/conversation/types.js';
import {openDetails, ready, releaseCheckTool, screenshot, state, submit, waitText} from './support.ts';

type Renderer = typeof import('../../src/conversation/timeline.js');
const timelinePath = '/assets/conversation/timeline.js';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMwmdYEAAJOAU0NILKpAAAAAElFTkSuQmCC','base64');
const isOpen = (locator: Locator) => locator.evaluate(el => (el as HTMLDetailsElement).open);

export async function markdownReasoningChecks(page: Page, screenshots?: string) {
  const toggle = page.locator('.composer-options .reasoning-toggle').first();
  const writes:string[]=[];
  const observeWrite=(request:import('playwright-core').Request)=>{
    if(request.method()==='PUT'&&['/api/composer','/api/settings'].includes(new URL(request.url()).pathname))writes.push(request.url());
  };
  page.on('request',observeWrite);
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true', 'model thinking is visible by default');
  const source = '# Result\n\n**Verified** and *ready* with `inline`.\n\n- First\n- Second\n\n| Check | Result |\n| --- | --- |\n| Product | 667 |\n\n[Safe](https://example.com) [Unsafe](javascript:alert(1))\n\n<img src="https://example.invalid/injected">\n\n![Description only](https://example.invalid/image.png)\n\n~~~js\nconst product = 23 * 29;\n~~~\n';
  await page.evaluate(async ({path, source}) => {
    const {createConversationRenderer,transcriptStage}: Renderer = await import(path);
    const log = document.createElement('div');
    log.id = 'markdown-reasoning-test';
    log.className = 'conversation-log';
    const stage=transcriptStage(log);
    stage.style.cssText = 'position:fixed;inset:20px;z-index:1000;background:white';
    document.body.append(stage);
    const messages: Message[] = [
      {role:'user', text:'Check **Markdown**.', time:null, state:null},
      {role:'summary', text:'## Plan\n\n- **Read** the result.\n- Verify the output.', time:null, state:null},
      {role:'reasoning', text:'Compare `23 * 29` with the **tool output**.', time:null, state:null},
      {role:'tool', name:'run_command', call_id:'markdown-test', stage:'requested', text:'{}', time:null, state:null},
      {role:'assistant', text:source, time:'2026-11-26T00:00:00Z', state:'draft'},
    ];
    const render = createConversationRenderer(log, {onError: error => { throw error; }});
    Object.assign(log, {render, messages});
    render(messages, {session:'markdown-test', switched:true, ready:false, connected:true});
  }, {path:timelinePath, source});
  const fixture = page.locator('#markdown-reasoning-test'), activity = fixture.locator('.chat-activity');
  try {
    assert.ok(await isOpen(activity), 'new thinking-bearing activity opens by default');
    assert.equal(await fixture.locator('.chat-entry.user strong').last().textContent(), 'Markdown');
    const output = fixture.locator('.chat-entry.assistant');
    assert.equal(await output.locator('h1').textContent(), 'Result');
    assert.ok(await output.locator('.chat-prose p strong').evaluate(strong => getComputedStyle(strong).fontSize === getComputedStyle(strong.parentElement!).fontSize), 'inline emphasis keeps the body text size');
    assert.equal(await output.locator('li').count(), 2);
    assert.equal(await output.locator('table tbody td').last().textContent(), '667');
    assert.equal(await output.locator('a[href="https://example.com"]').count(), 1, 'unsafe URL schemes stay literal');
    assert.equal(await output.locator('script,img[src="https://example.invalid/injected"]').count(), 0, 'raw HTML remains literal');
    assert.equal(await output.locator('img[alt="Description only"]').count(),1,'ordinary HTTPS Markdown images are rendered');
    const reasoning = fixture.locator('.reasoning-summary');
    assert.equal(await reasoning.count(), 2);
    assert.equal(await reasoning.first().locator('h2').textContent(), 'Plan');
    assert.equal(await reasoning.last().locator('strong').last().textContent(), 'tool output');
    await screenshot(page, screenshots, 'conversation-markdown.png');
    const code = output.locator('.chat-code-block');
    await code.locator('.code-copy').click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'const product = 23 * 29;\n');
    const retained = await fixture.evaluate(element => {
      const log = element as HTMLElement & {render: ReturnType<Renderer['createConversationRenderer']>; messages: Message[]};
      const prose = log.querySelector('.chat-entry.assistant .chat-prose')!, code = log.querySelector('.chat-entry.assistant .chat-code-block')!;
      const strong = prose.querySelector('strong')!;
      const activityChanges=new MutationObserver(()=>{});
      activityChanges.observe(log.querySelector('.chat-activity')!,{subtree:true,childList:true,characterData:true,attributes:true});
      const selection = window.getSelection()!, range = document.createRange();
      range.selectNodeContents(strong);selection.removeAllRanges();selection.addRange(range);
      log.render(log.messages, {session:'markdown-test', switched:false, ready:false, connected:true});
      const selected = selection.toString();
      log.messages = log.messages.map(message => message.role === 'assistant' ? {...message, text:message.text.replace('const product = 23 * 29;\n', 'const product = 23 * 29;\nconsole.log(product);\n')} : message);
      log.render(log.messages, {session:'markdown-test', switched:false, ready:false, connected:true});
      const mutations=activityChanges.takeRecords().length;
      activityChanges.disconnect();
      return {selected, mutations, prose:prose === log.querySelector('.chat-entry.assistant .chat-prose'), code:code === log.querySelector('.chat-entry.assistant .chat-code-block')};
    });
    assert.deepEqual(retained, {selected:'Verified', mutations:0, prose:true, code:true}, 'streaming code retains Markdown and leaves unchanged activity untouched');
    await code.locator('.code-copy').click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'const product = 23 * 29;\nconsole.log(product);\n');
    // The fixture overlays the real composer; exercise the real preference without moving the reader.
    await toggle.evaluate(button => (button as HTMLButtonElement).click());
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
    assert.equal(await page.evaluate(()=>localStorage.getItem('echidna.show-reasoning')),'false');
    assert.ok(!await reasoning.first().isVisible());
    assert.ok(await fixture.locator('.tool-record').isVisible(), 'hiding thinking keeps tool activity available');
    await toggle.evaluate(button => (button as HTMLButtonElement).click());
    assert.ok(await reasoning.first().isVisible());
    assert.equal(await page.evaluate(()=>localStorage.getItem('echidna.show-reasoning')),'true');
    await activity.locator(':scope > summary').click();
    assert.ok(!await isOpen(activity));
    await fixture.evaluate(element => {
      const log = element as HTMLElement & {render: ReturnType<Renderer['createConversationRenderer']>; messages: Message[]};
      log.render(log.messages, {session:'markdown-test', switched:false, ready:true, connected:true});
    });
    await toggle.evaluate(button => (button as HTMLButtonElement).click());
    await toggle.evaluate(button => (button as HTMLButtonElement).click());
    assert.ok(!await isOpen(activity), 'refresh and display changes preserve a manual disclosure choice');
    const order = await fixture.evaluate(element => {
      const log = element as HTMLElement & {render: ReturnType<Renderer['createConversationRenderer']>};
      const frame: ToolFrame = {role:'tool', name:'read_file', call_id:'ordered', stage:'started', text:'{}', time:null, state:null};
      log.render([
        {role:'reasoning', text:'First reasoning.', time:null, state:null}, frame,
        {role:'assistant', text:'Intermediate answer.', time:null, state:null},
        {role:'reasoning', text:'Later reasoning.', time:null, state:null}, {...frame, stage:'recorded'},
      ], {session:'ordered', switched:true, ready:true, connected:true});
      return [...log.querySelectorAll('.reasoning-summary,.chat-entry,.tool-record')].map(row => row.classList.contains('tool-record') ? 'tool' : row.classList.contains('chat-entry') ? 'assistant' : row.querySelector('.reasoning-body')!.textContent!.trim());
    });
    assert.deepEqual(order, ['First reasoning.', 'tool', 'assistant', 'Later reasoning.', 'tool'], 'activity segments preserve observed reasoning, answer, and tool frame order');
    await fixture.evaluate(element=>{
      const log=element as HTMLElement & {render:ReturnType<Renderer['createConversationRenderer']>};
      log.parentElement!.style.height='260px';
      log.render([
        {role:'reasoning',text:'Checking the next point.\n\n'.repeat(18),time:null,state:null},
        {role:'assistant',text:'Finished.',time:null,state:null},
      ],{session:'thinking',switched:true,ready:true,connected:true});
      log.scrollTop=0;
    });
    const jump=page.locator('#markdown-reasoning-test + .jump-latest');
    await jump.waitFor();
    await toggle.evaluate(button=>(button as HTMLButtonElement).click());
    assert.ok(await fixture.evaluate(log=>log.scrollHeight<=log.clientHeight));
    await jump.waitFor({state:'hidden',timeout:3000});
    await toggle.evaluate(button=>(button as HTMLButtonElement).click());
    await jump.waitFor();
    const resize=async(height:number)=>fixture.evaluate(async(log,height)=>{
      log.parentElement!.style.height=height+'px';
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      return {top:log.scrollTop,gap:log.scrollHeight-log.clientHeight-log.scrollTop};
    },height);
    assert.equal((await resize(370)).top,0,'resizing preserves the position when reading history');
    await fixture.evaluate(log=>{log.scrollTop=log.scrollHeight;});
    await jump.waitFor({state:'hidden'});
    assert.ok((await resize(220)).gap<2,'a shorter reader keeps the newest reply in view');
    assert.deepEqual(writes,[],'Show thinking never writes model settings');
  } finally { page.off('request',observeWrite);await fixture.evaluate(element => element.parentElement!.remove()); }
}

export async function selectionChecks(page: Page) {
  const live = (await state(page)).messages.find((m): m is ActivityMessage =>
    m.role === 'activity' && m.kind === 'sample' && m.provider_role === 'task selection');
  assert.equal(live?.state, 'completed', 'real selector sample observed');
  const result = await page.evaluate(async ({live,path}) => {
    const {updateSelectionProgress}: Renderer = await import(path);
    const indicator = document.querySelector('.selection-progress')!.cloneNode(true) as HTMLElement;
    const bar = indicator.querySelector('[role=progressbar]')!;
    const show = (messages: Message[], realtime = true) => {
      updateSelectionProgress(indicator, {session:'fixture', ready:false, connected:true, messages}, realtime);
      return !indicator.hidden;
    };
    const started = {...live, state:'started'};
    return {label:bar.getAttribute('aria-labelledby'), determinate:bar.hasAttribute('aria-valuenow'), started:show([started]),
      stopped:['completed','rejected','interrupted','unknown'].map(state => show([{...started, state}])),
      nextUser:show([started,{role:'user', text:'new input', state:null, time:null}]),
      nextSample:show([started,{...started, provider_role:'primary'}]), disconnected:show([started], false)};
  }, {live:live!,path:timelinePath});
  assert.ok(result.label);
  assert.equal(result.determinate, false);
  assert.ok(result.started);
  assert.deepEqual(result.stopped, [false,false,false,false]);
  assert.ok(!result.nextUser && !result.nextSample && !result.disconnected);

  const notices = await page.evaluate(async path => {
    const {createConversationRenderer}: Renderer = await import(path);
    const log = document.createElement('div');
    document.body.append(log);
    try {
      const retry = '[task selection] rejected: Invalid fixture decision; retrying (1/2).';
      const fallback = '[task selection] rejected: Invalid fixture decision; continuing with previous conversation.';
      const messages: Message[] = [
        {role:'user', text:'Original task.', time:null, state:null},
        {role:'assistant', text:'Prior answer.', time:null, state:null},
        {role:'user', text:'Continue from the prior answer.', time:null, state:null},
        {role:'system', text:retry, time:'2026-11-30T00:00:00Z', state:null},
        {role:'system', text:'[request budget] 2 admitted.', time:null, state:'diagnostic'},
        {role:'system', text:fallback, time:'2026-11-30T00:00:01Z', state:'diagnostic'},
        {role:'system', text:'Unrelated internal diagnostic.', time:null, state:'diagnostic'},
      ];
      const render = createConversationRenderer(log, {onError: error => { throw error; }});
      const view = {session:'selection-recovery', switched:true, ready:false, connected:true};
      render(messages, view);
      const before = [...log.children];
      const visible = [...log.querySelectorAll('.chat-entry.system .message-body')].map(row => row.textContent);
      const expected = [retry, fallback];
      messages.push({role:'assistant', text:'Continued response.', time:null, state:null});
      render(messages, {...view, switched:false, ready:true});
      return {visible, expected, retained:before.every((row, index) => row === log.children[index]),
        transcript:[...log.querySelectorAll('.chat-entry .message-body')].map(row => row.textContent!.trim())};
    } finally { log.remove(); }
  }, timelinePath);
  assert.deepEqual(notices.visible, notices.expected, 'normal tasks show retry and fallback notices without unrelated diagnostics');
  assert.ok(notices.retained, 'completion keeps the existing conversation and recovery notices');
  assert.deepEqual(notices.transcript, ['Original task.', 'Prior answer.', 'Continue from the prior answer.',
    ...notices.expected, 'Continued response.']);
}

export async function commandOutputChecks(page: Page) {
  const tool = await releaseCheckTool(page);
  if (!await isOpen(tool)) await tool.locator(':scope > summary').click();
  const children = tool.locator('.subcommand');
  await children.nth(1).waitFor({state:'attached'});
  assert.equal(await children.count(), 2);
  assert.deepEqual(await children.evaluateAll(rows => rows.map(row => (row as HTMLDetailsElement).open)), [false,false]);
  for (const [i,[stream,text]] of [['stdout','Release checks passed\n'], ['stderr','Review reminder\n']].entries()) {
    const child = children.nth(i), head = child.locator(':scope > summary');
    assert.match((await head.getAttribute('aria-label'))!, new RegExp('Subcommand ' + (i + 1) + '/2'));
    await head.click();
    assert.ok(await isOpen(child));
    assert.ok(!await isOpen(children.nth(1-i)));
    const output = child.locator('.stream-text');
    await output.waitFor();
    assert.equal(await output.textContent(), text);
    const regions = child.locator('.stream-region');
    assert.equal(await regions.count(), 1);
    assert.equal(await regions.getAttribute('data-stream'), stream);
    assert.equal(await child.locator('.output-exit').textContent(), 'Exit 0');
    const original = child.locator('details.frame-source');
    assert.equal(await original.locator('summary').textContent(), 'Original record');
    assert.ok(!await isOpen(original));
    assert.doesNotMatch(await child.innerText(), /truncated: false|configured deadline/);
    await openDetails(original, true);
    assert.ok((await original.locator('pre').innerText()).trim());
    await openDetails(original, false);
    await head.click();
  }
}

export async function outputStateChecks(page: Page) {
  // Exercise missing, partial and failed retained reads independently of the real successful fixture commands.
  await page.evaluate(async path => {
    const {createConversationRenderer}: Renderer = await import(path);
    const log = document.createElement('div');
    log.id = 'output-test';
    document.body.append(log);
    const calls = [0,0,0,0];
    log.dataset.calls = calls.join(',');
    log.dataset.single = '0';
    const empty: OutputStream = {stream:'stdout', text:'', complete:true, retained_bytes:0, observed_bytes:0};
    const read: ReadOutput = async (id, i) => {
      if (id === 'single' && i === null) {
        log.dataset.single = String(Number(log.dataset.single) + 1);
        return {exit_code:0, streams:[{...empty, text:'one', observed_bytes:3, retained_bytes:3}]};
      }
      if (id !== 'batch' || i === null) throw new Error('Output read for a different command.');
      calls[i]++;
      log.dataset.calls = calls.join(',');
      if (i === 0 && calls[i] === 1) throw new Error('Test read interrupted');
      if (i === 0) return {exit_code:3, streams:[
        {...empty, stream:'stderr', text:'err\n', complete:false, retained_bytes:4, observed_bytes:83}, empty]};
      return {exit_code:0, streams:i === 1 ? [empty,{...empty, stream:'stderr'}] : []};
    };
    const render = createConversationRenderer(log, {onReadOutput:read, onError:error => { throw error; }});
    const frames: ToolFrame[] = calls.map((_, index) => ({
      role:'tool', stage:'child_result', time:null, state:index === 0 ? 'failed' : 'succeeded', name:'run_commands',
      call_id:'batch', count:calls.length, index, argv:['check', String(index)], text:'fixture record',
      ...(index === 3 && {result:{exit_code:0, stdout:'Saved observation\n', stderr:'', truncated:false}}),
    }));
    frames.push({role:'tool', stage:'recorded', time:null, state:'succeeded', name:'run_command', call_id:'single', text:'{}'});
    // An unopened group can receive the rest of its commands before the first click.
    render(frames.slice(0,1), {session:'test', switched:true, ready:false, connected:true});
    render(frames, {session:'test', switched:false, ready:true, connected:true});
  }, timelinePath);
  const log = page.locator('#output-test');
  try {
    await openDetails(log.locator('.chat-activity'), true);
    const tools = log.locator('.tool-record');
    await openDetails(tools.first(), true);
    const children = tools.first().locator('.subcommand'), failed = children.first();
    assert.equal(await log.getAttribute('data-calls'), '0,0,0,0');
    await openDetails(failed, true);
    const retry = failed.locator('.output-retry');
    await retry.waitFor();
    assert.ok((await failed.innerText()).includes('Test read interrupted'));
    assert.equal(await log.getAttribute('data-calls'), '1,0,0,0');
    await retry.click();
    await waitText(failed.locator('.stream-text'), 'err');
    assert.equal(await failed.locator('.stream-text').textContent(), 'err\n');
    assert.equal(await failed.locator('.output-exit').textContent(), 'Exit 3');
    assert.match((await failed.locator('.stream-note').textContent())!, /4 of 83 bytes retained/);
    for (const open of [false,true]) {
      await failed.evaluate((node, open) => new Promise<void>(done => {
        node.addEventListener('toggle', () => done(), {once:true});
        (node as HTMLDetailsElement).open = open;
      }), open);
    }
    assert.equal(await log.getAttribute('data-calls'), '2,0,0,0');
    for (const [offset, text] of ['No output.', 'No retained output.', 'Saved observation'].entries()) {
      const child = children.nth(offset+1);
      await openDetails(child, true);
      await waitText(child.locator('.output-streams'), text);
    }
    assert.equal(await log.getAttribute('data-calls'), '2,1,1,1');
    assert.equal(await children.nth(1).locator('.stream-region').count(), 0);
    assert.equal(await children.nth(3).locator('.output-label').textContent(), 'Saved preview');
    assert.equal(await log.getAttribute('data-single'), '0');
    await openDetails(tools.last(), true);
    await waitText(tools.last().locator('.stream-text'), 'one');
    assert.equal(await log.getAttribute('data-single'), '1');
  } finally { await log.evaluate(node => node.remove()); }
}

export async function conversationChecks(page: Page, screenshots?: string) {
  await markdownReasoningChecks(page, screenshots);
  await modelContextChecks(page);
  await submit(page, 'Run the two release checks and show the JSON result.');
  const code = page.locator('.chat-entry.assistant .chat-code-block');
  await code.waitFor();
  await ready(page);
  assert.equal(await code.locator('.code-language').textContent(), 'json');
  const source = '{"checks": 2, "status": "passed"}\n';
  assert.equal(await code.locator('code').textContent(), source);
  await code.locator('.code-copy').click();
  await waitText(code.locator('.code-copy'), 'Copied');
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), source);
  const summary = page.locator('.reasoning-summary');
  assert.match((await summary.textContent())!, /I will compare both command results before reporting the release status/);
  const activity = summary.locator('xpath=ancestor::details[contains(@class,"chat-activity")]');
  assert.ok(await isOpen(activity));
  assert.ok(await isOpen(activity) && await activity.locator('.activity-sample').count());
  await screenshot(page, screenshots, 'conversation-thinking.png');
  await commandOutputChecks(page);
  if (screenshots) {
    const child = page.locator('.subcommand').first();
    await openDetails(child, true);
    await waitText(child.locator('.stream-text'), 'Release checks passed');
    await child.evaluate(el => {
      const log = el.closest<HTMLElement>('.conversation-log')!;
      log.scrollTop += el.closest('.tool-record')!.getBoundingClientRect().top - log.getBoundingClientRect().top;
    });
    await screenshot(page, screenshots, 'conversation.png');
  }
  await page.locator('#image-file').setInputFiles({name:'review.png', mimeType:'image/png', buffer:png});
  const draft = page.locator('.image-draft'), name = draft.locator('span'), input = page.locator('#message-text');
  await page.waitForFunction(() => document.querySelector<HTMLImageElement>('.image-draft img')?.naturalWidth === 1);
  assert.equal(await draft.isVisible(), true);
  assert.equal(await name.textContent(), 'review.png');
  await page.locator('.remove-image').click();
  assert.ok(!await draft.isVisible());
  assert.equal(await draft.locator('img').getAttribute('src'), null);
  for (const kind of ['drop','paste'] as const) {
    const filename = kind === 'paste' ? 'pasted.png' : 'dropped.png';
    const handled = await input.evaluate((el, {data,kind,filename}) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([Uint8Array.from(data)], filename, {type:'image/png'}));
      const event = kind === 'paste'
        ? new ClipboardEvent('paste', {bubbles:true,cancelable:true,clipboardData:transfer})
        : new DragEvent('drop', {bubbles:true,cancelable:true,dataTransfer:transfer});
      el.dispatchEvent(event);
      return event.defaultPrevented;
    }, {data:[...png],kind,filename});
    assert.ok(handled);
    assert.equal(await name.textContent(), filename);
  }
  await input.fill('Inspect the attached image.');
  const session = page.locator('#session-label'), first = (await session.textContent())!;
  await page.locator('#new-session').click();
  await page.waitForFunction(first => !!document.querySelector('#session-label')?.textContent &&
    document.querySelector('#session-label')!.textContent !== first, first);
  await ready(page);
  assert.ok(!await draft.isVisible());
  assert.equal(await input.inputValue(), '');
  await page.locator('.recent-session[data-id=' + JSON.stringify(first) + ']').click();
  await waitText(session, first);
  await ready(page);
  assert.ok(await draft.isVisible());
  assert.equal(await name.textContent(), 'pasted.png');
  assert.equal(await input.inputValue(), 'Inspect the attached image.');
  await page.locator('.composer [type=submit]').click();
  await waitText(page.locator('.chat-entry.assistant'), 'The offline demo received the attached image.');
  await ready(page);
  assert.ok(!await draft.isVisible());
  assert.equal(await input.inputValue(), '');
  assert.equal(await page.locator('.chat-entry.user .chat-image-name').textContent(), 'pasted.png');
}

async function modelContextChecks(page:Page) {
  const marker='\n\n[Echidna Web model context; host-supplied configuration data and usage guidance]\n';
  const prompt='Explain **this literal marker**:'+marker+'This part was written by the user.';
  const context='Shared connections are available.\n{"current":{"model":"fixture-text","effort":"high"}}';
  await page.evaluate(async({path,prompt,marker,context})=>{
    const {createConversationRenderer}:Renderer=await import(path),log=document.createElement('div');
    log.id='model-context-test';log.style.cssText='position:fixed;inset:20px;z-index:1000;background:white;overflow:auto';
    document.body.append(log);
    const render=createConversationRenderer(log,{onError:error=>{throw error;}});
    render([{role:'user',text:prompt+marker+context,time:null,state:null},
      {role:'assistant',text:'Literal answer'+marker+'This stays in the answer.',time:null,state:'complete'}],
      {session:'model-context-test',switched:true,ready:true,connected:true});
  },{path:timelinePath,prompt,marker,context});
  const fixture=page.locator('#model-context-test'),user=fixture.locator('.chat-entry.user'),details=user.locator('.chat-model-context');
  try {
    assert.equal(await details.count(),1,'only the final host block is folded');
    assert.equal(await isOpen(details),false);
    assert.ok(await details.locator('pre').isHidden());
    assert.match(await user.locator('.chat-prose').innerText(),/This part was written by the user/);
    assert.match(await user.locator('.chat-prose').innerText(),/Echidna Web model context/,'an earlier literal marker stays in the user message');
    await details.getByText('Model context · sent with this task',{exact:true}).click();
    await details.locator('pre').waitFor();
    assert.equal(await details.locator('pre').innerText(),context,'expanding preserves the complete sent context');
    assert.equal(await fixture.locator('.chat-entry.assistant .chat-model-context').count(),0);
    assert.match(await fixture.locator('.chat-entry.assistant').innerText(),/This stays in the answer/);
  } finally {await fixture.evaluate(element=>element.remove());}
}
