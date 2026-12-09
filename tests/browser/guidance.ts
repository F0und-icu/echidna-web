import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {Page} from 'playwright-core';
import type {SettingsDoc} from '../../shared/settings.js';
import type {AgentReload} from '../../shared/workbench.js';
import {screenshot, state} from './support.ts';

const manifest = `schema_version = 1
id = "archive-editor"
name = "Archive editor"
[instructions]
persona_file = "persona.md"
work_file = "work.md"
method_files = ["citations.md"]
[context]
personal = "none"
project = "none"
memory = "project"
[tools]
[research]
domain = "source"
phase = "mapping"
[research.domain_prompt_files]
source = "sources.md"
web = "sources.md"
mobile = "sources.md"
binary = "sources.md"
[research.phase_prompt_files]
mapping = "notes.md"
hypothesis = "notes.md"
experiment = "notes.md"
verification = "review.md"
evidence_curation = "notes.md"
`;
const notes = {
  'persona.md':[
    '# Oral history archive', '', 'You edit an archive of oral histories.', '', '> Preserve the original wording.',
    '', '- Keep **quoted dates**.', '- Note the speaker.', '', '| Interview | Date |', '| --- | --- |',
    '| Rivera | May 12 |', '', '```text', 'Box 14', '```', '', '[Catalog](https://example.org/catalog)', '',
  ].join('\n'),
  'work.md':[
    'Prepare excerpts for the exhibition.', '', '<img src="https://assets.invalid/raw.png">',
    '![Archive cover](https://assets.invalid/cover.png)', '[Unsafe](javascript:alert%281%29)', '',
  ].join('\n'),
  'citations.md':'Record the interview date for each quote.\n',
  'sources.md':'List the original interviews.\n',
  'notes.md':'Organize the field notes by date.\n',
  'review.md':'Compare the exhibit captions with the transcripts.\n',
  'notes.txt':'Collect the interview dates.\n',
};

export async function guidanceChecks(workspace: Page, binary: string, folder?: string) {
  const {demo, session} = await state(workspace);
  assert.ok(demo && session);
  const settings = async (): Promise<SettingsDoc> => {
    const result = await workspace.request.get('/api/settings', {params:{session}});
    assert.ok(result.ok(), await result.text());
    return result.json();
  };
  const initial = await settings(), config = initial.path;
  const file = initial.groups.flatMap(group => group.fields).find(field => field.path.join('.') === 'agent_definition')!;
  assert.equal(typeof file.value, 'string');
  const bind = async (value: string | null) => {
    const {revision} = await settings();
    const result = await workspace.request.put('/api/settings', {data:{session, revision, changes:[{path:file.path, value}]}});
    assert.ok(result.ok(), await result.text());
  };
  const activate = async (id: string | null) => {
    const result = await workspace.request.post('/api/session', {data:{id}});
    assert.ok(result.ok(), await result.text());
  };
  const dir = await mkdtemp(join(tmpdir(), 'echidna-guidance-browser-'));
  const page = await workspace.context().newPage();
  const externalRequests:string[] = [];
  await page.route('https://assets.invalid/**', route => {
    externalRequests.push(route.request().url());
    return route.fulfill({contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMwmdYEAAJOAU0NILKpAAAAAElFTkSuQmCC','base64')});
  });
  const text = page.locator('#guidance-text'), preview = page.locator('.guidance-preview');
  const status = page.locator('.guidance-status');
  const editButton = page.getByRole('button', {name:'Edit', exact:true});
  const menu = page.getByRole('group', {name:'File categories'});
  const entries = page.getByRole('group', {name:'Files in this category'});
  const operating = menu.getByRole('button', {name:'Operating guide', exact:true});
  const choose = async (name: string) => {
    await menu.getByRole('button', {name, exact:true}).click();
    await preview.waitFor();
  };
  const button = page.locator('.guidance-save');
  const check = () => execFileSync(binary, ['--config', config, 'agent', 'check', dir], {cwd:dir, stdio:'pipe'});
  let stateRevision = 1_000_000;
  const reloadState:AgentReload = {session,manifest:null,status:'applied',message:'Fixture native reload confirmed.'};
  const notify = async (ready:boolean,reload:AgentReload|null) => {
    await page.route('**/api/state?**',async route=>{
      const response=await route.fetch(),body=await response.json();
      await route.fulfill({response,json:{...body,revision:++stateRevision,ready,agentReload:reload}});
    },{times:1});
    const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/state');
    await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    await(await response).finished();
  };
  try {
    await writeFile(join(dir, 'agent.toml'), manifest);
    await Promise.all(Object.entries(notes).map(([name, value]) => writeFile(join(dir, name), value)));
    await bind(dir);
    check();
    await page.goto('/guidance');
    await preview.getByRole('heading', {name:'Oral history archive'}).waitFor();
    assert.equal(await preview.locator('blockquote').innerText(), 'Preserve the original wording.');
    assert.equal(await preview.locator('ul li strong').innerText(), 'quoted dates');
    assert.equal(await preview.getByRole('cell', {name:'May 12'}).count(), 1);
    assert.equal(await preview.locator('pre code').textContent(), 'Box 14\n');
    assert.equal(await preview.getByRole('link', {name:'Catalog'}).getAttribute('href'), 'https://example.org/catalog');
    assert.equal(await preview.getByRole('link').count(), 1);
    assert.ok(await text.isHidden());
    await screenshot(page, folder, 'guidance-desktop.png');
    await writeFile(join(dir,'persona.md'),'# Updated by Chat\n\nUse the current source.\n');
    await notify(true,reloadState);
    await preview.getByRole('heading',{name:'Updated by Chat',exact:true}).waitFor();
    await page.locator('.guidance-reload-state').filter({hasText:'Last reload: Applied'}).waitFor();
    await screenshot(page,folder,'guidance-reload-desktop.png');
    await notify(false,reloadState);
    await writeFile(join(dir,'persona.md'),'# Updated during task\n\nRefresh at the idle boundary.\n');
    await notify(true,reloadState);
    await preview.getByRole('heading',{name:'Updated during task',exact:true}).waitFor();
    await writeFile(join(dir,'persona.md'),notes['persona.md']);
    await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    await preview.getByRole('heading',{name:'Oral history archive',exact:true}).waitFor();
    const work = menu.getByRole('button', {name:'Work', exact:true});
    await page.route('**/api/guidance/*', route => route.abort('connectionrefused'), {times:1});
    await work.press('Enter');
    await status.filter({hasText:'Could not open Work'}).waitFor();
    assert.ok(await preview.isHidden());
    assert.equal(await work.getAttribute('aria-pressed'), 'true');
    assert.equal(await work.evaluate(el => el === document.activeElement), true);
    await operating.click();
    await status.filter({hasText:'Read only · included with the next non-command message.'}).waitFor();
    assert.ok((await preview.innerText()).includes(session));
    assert.match(await page.locator('.guidance-path').innerText(),/not a historical request or loaded Agent instructions/);
    assert.ok(await editButton.isHidden() && await text.isHidden() && await button.isHidden());
    assert.equal(await operating.getAttribute('aria-pressed'),'true');
    await work.click();
    await page.getByRole('button', {name:'Refresh source', exact:true}).click();
    await preview.getByText(/Prepare excerpts/).waitFor();
    const cover=preview.getByRole('img',{name:'Archive cover',exact:true});
    assert.equal(await cover.count(),1);await cover.scrollIntoViewIfNeeded();
    await cover.evaluate((image:HTMLImageElement)=>image.decode());
    assert.equal(await preview.locator('a').count(),1);
    assert.equal(await preview.locator('a').getAttribute('href'),'https://assets.invalid/cover.png');
    assert.equal(await preview.locator('script,iframe,img[src="https://assets.invalid/raw.png"]').count(),0,'raw HTML and unsafe links remain literal');
    assert.deepEqual([...new Set(externalRequests)],['https://assets.invalid/cover.png']);
    await choose('Methods');
    await editButton.click();
    assert.equal(await text.inputValue(), notes['citations.md']);
    const edit = '## Citation rules\n\n' + notes['citations.md'] + 'Keep each quotation in its original language.\n';
    await text.fill(edit);
    await text.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(3, 12));
    await page.getByRole('link', {name:'Billing'}).click();
    await Promise.all([page.waitForResponse(r => new URL(r.url()).pathname === '/api/guidance'), page.goBack()]);
    assert.equal(await text.inputValue(), edit);
    assert.ok(await text.isVisible());
    assert.deepEqual(await text.evaluate(el => [(el as HTMLTextAreaElement).selectionStart, (el as HTMLTextAreaElement).selectionEnd]), [3,12]);
    await page.getByRole('link', {name:'Billing'}).click();
    await page.route('**/api/guidance?**',route=>route.fulfill({status:500,json:{error:'Fixture source catalog unavailable.'}}),{times:1});
    await page.goBack();await status.filter({hasText:'Fixture source catalog unavailable.'}).waitFor();
    assert.equal(await text.inputValue(),edit,'a source catalog failure preserves the unsaved editor');
    assert.ok(await text.isVisible());
    assert.deepEqual(await text.evaluate(el => [(el as HTMLTextAreaElement).selectionStart, (el as HTMLTextAreaElement).selectionEnd]), [3,12]);
    await page.getByRole('button', {name:'Preview', exact:true}).click();
    await preview.getByRole('heading', {name:'Citation rules'}).waitFor();
    assert.equal(await readFile(join(dir, 'citations.md'), 'utf8'), notes['citations.md']);
    let releaseGuide!:()=>void,guideEntered!:()=>void;
    const blocked=new Promise<void>(resolve=>{releaseGuide=resolve;}),entered=new Promise<void>(resolve=>{guideEntered=resolve;});
    await page.route('**/api/guidance/operating?**',async route=>{
      const response=await route.fetch();guideEntered();await blocked;await route.fulfill({response});
    },{times:1});
    try {
      await operating.click();await entered;
      await activate(null);
      await preview.getByRole('heading',{name:'New Chat',exact:true}).waitFor();
      const neutral=await preview.innerText();
      assert.match(neutral,/general-purpose assistant/);
      const replied=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/guidance/operating');
      releaseGuide();await(await replied).finished();
      assert.equal(await preview.innerText(),neutral,'late platform guidance cannot replace the new Chat persona');
      assert.equal(await menu.getByRole('button').count(), 4);
      assert.equal(await menu.getByRole('button',{name:'Methods',exact:true}).count(),1);
    } finally {releaseGuide();}
    await activate(session);
    await status.filter({hasText:'Read only · included with the next non-command message.'}).waitFor();
    assert.ok((await preview.innerText()).includes(session));
    await choose('Methods (draft)');
    await preview.getByRole('heading', {name:'Citation rules'}).waitFor();
    assert.equal(await menu.getByRole('button', {pressed:true}).getAttribute('title'), 'Methods · citations.md');
    await choose('Domains');
    await entries.getByRole('button', {name:'Source', exact:true}).click();
    assert.equal(await preview.innerText(), notes['sources.md'].trim());
    await page.getByRole('link', {name:'Billing'}).click();
    await page.goBack();
    await choose('Methods (draft)');
    await editButton.click();
    assert.equal(await text.inputValue(), edit);
    await text.press('Control+s');
    await status.filter({hasText:'Saved on disk.'}).waitFor();
    await preview.getByRole('heading', {name:'Citation rules'}).waitFor();
    await page.locator('.guidance-status.editor-saved').waitFor();
    assert.equal(await editButton.evaluate(el => el === document.activeElement), true);
    assert.ok(await text.isHidden());
    assert.equal(await readFile(join(dir, 'citations.md'), 'utf8'), edit);
    check();

    const stale = 'Add the catalog number.\n', external = 'Use the revised transcript.\n';
    await editButton.click();
    await text.fill(stale);
    await text.evaluate(el=>(el as HTMLTextAreaElement).setSelectionRange(2,8));
    assert.equal(await status.evaluate(el => el.classList.contains('editor-saved')), false);
    await writeFile(join(dir, 'citations.md'), external);
    const previousMenu=await operating.elementHandle();assert.ok(previousMenu);
    const refreshed=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/guidance');
    await notify(true,{...reloadState,message:'Fixture second reload confirmed.'});
    await(await refreshed).finished();
    await page.waitForFunction(previous=>!previous.isConnected,previousMenu);
    await previousMenu.dispose();
    assert.equal(await text.inputValue(),stale,'background refresh cannot replace an unsaved draft');
    assert.deepEqual(await text.evaluate(el=>[(el as HTMLTextAreaElement).selectionStart,(el as HTMLTextAreaElement).selectionEnd]),[2,8]);
    const [conflict] = await Promise.all([
      page.waitForResponse(r => r.url().includes('/api/guidance/') && r.request().method() === 'PUT'),
      button.click(),
    ]);
    assert.equal(conflict.status(), 409);
    await status.filter({hasText:'changed'}).waitFor();
    assert.equal(await text.inputValue(), stale);
    assert.equal(await readFile(join(dir, 'citations.md'), 'utf8'), external);
    page.once('dialog', dialog => dialog.accept());
    await page.locator('.guidance-reload').click();
    await preview.getByText(external.trim()).waitFor();

    await page.setViewportSize({width:390, height:844});
    await choose('Phases');
    await entries.getByRole('button', {name:'Verification', exact:true}).click();
    await preview.getByText(notes['review.md'].trim()).waitFor();
    await choose('Persona');
    await choose('Phases');
    await preview.getByText(notes['review.md'].trim()).waitFor();
    assert.equal(await entries.getByRole('button', {name:'Verification'}).getAttribute('aria-pressed'), 'true');
    await choose('Persona');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await notify(true,{...reloadState,message:'Fixture mobile reload confirmed.'});
    await page.locator('.guidance-reload-state[title="Fixture mobile reload confirmed."]').waitFor();
    await preview.getByRole('heading',{name:'Oral history archive',exact:true}).waitFor();
    await screenshot(page, folder, 'guidance-mobile.png');

    await writeFile(join(dir, 'agent.toml'), manifest.replace(/"[^"\n]+\.md"/g, '"notes.txt"'));
    check();
    await page.locator('.guidance-reload').click();
    await status.filter({hasText:/no Markdown/i}).waitFor({timeout:5000});
    assert.ok(await text.isHidden());
    assert.equal(await text.inputValue(), '');
    assert.equal(await menu.getByRole('button').count(), 1);
    assert.ok(await operating.isVisible(),'platform guidance remains available without Markdown source files');

    await bind(null);
    await page.locator('.guidance-reload').click();
    await status.filter({hasText:'Read only'}).waitFor();
    await preview.waitFor();
    assert.ok(await editButton.isHidden() && await text.isHidden() && await button.isHidden());
    const rsi=page.locator('.guidance-rsi');
    assert.equal(await rsi.locator('summary').innerText(),'Source RSI disabled');
    await rsi.locator('summary').click();
    assert.match(await rsi.innerText(),/Persona: disabled · Methods: disabled · Active improvement: disabled/);
    assert.match(await rsi.innerText(),/current Session binding may differ/);
    assert.match(await rsi.innerText(),/external Agent definition and start a new Session/);
    await page.route('**/api/guidance?**',route=>route.fulfill({status:500,json:{error:'Fixture source catalog unavailable.'}}),{times:1});
    await page.getByRole('button',{name:'Refresh source',exact:true}).click();
    await status.filter({hasText:'Fixture source catalog unavailable.'}).waitFor();
    assert.ok(await operating.isVisible(),'source catalog failure retains the independent platform entry');
    await operating.click();
    await status.filter({hasText:'Read only · included with the next non-command message.'}).waitFor();
    assert.match(await page.locator('.guidance-availability').innerText(),/Fixture source catalog unavailable/);
    assert.ok(await editButton.isHidden() && await text.isHidden() && await button.isHidden());
    assert.deepEqual([...new Set(externalRequests)],['https://assets.invalid/cover.png']);
  } finally {
    if ((await state(workspace)).session !== session) await activate(session);
    await bind(file.value as string);
    await page.close();
    await rm(dir, {recursive:true});
  }
}
