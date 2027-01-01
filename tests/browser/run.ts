import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {delimiter, join, resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {parseArgs} from 'node:util';
import {chromium, type Browser} from 'playwright-core';
import {billingNavigation, billingRanges, dailyBilling, mobileBilling} from './billing.ts';
import {budgetChecks,capacityChecks} from './budget.ts';
import {knowledgeChecks} from './knowledge.ts';
import {capabilityChecks} from './capabilities.ts';
import {composerChecks} from './composer.ts';
import {catalogChecks} from './catalog.ts';
import {configurationChecks} from './configuration.ts';
import {configurationStatusChecks} from './configuration-status.ts';
import {commandOutputChecks, conversationChecks, outputStateChecks, selectionChecks} from './conversation.ts';
import {guidanceChecks} from './guidance.ts';
import {desktopLayout, legacyLayout, mobileLayout, viewport} from './layout.ts';
import {screenshot, waitText} from './support.ts';
import {subscriptionChecks} from './subscription.ts';
import {memoryChecks, requestChecks} from './workspace.ts';
import {memoryNotesChecks,missionMemoryNotesChecks} from './memory-notes.ts';
import {missionChecks} from './mission.ts';
import {missionGraphChecks} from './mission-graph.ts';
import {configModelChecks} from './config-model.ts';
import {missionRequestChecks} from './mission-requests.ts';
import {missionWindowChecks} from './mission-windows.ts';
import {missionNavigationChecks} from './mission-navigation.ts';
import {missionPresentationChecks,missionResearchGuidanceChecks} from './mission-presentation.ts';
import {missionPickerChecks} from './mission-picker.ts';
import {sessionNavigationChecks} from './session-navigation.ts';
import {missionSessionLifecycleChecks,projectResetChecks,sessionDeletionFeedbackChecks,sessionLifecycleChecks,sessionResearchRetentionChecks} from './session-lifecycle.ts';
import {statePerformanceChecks} from './state-performance.ts';
import {missionPerformanceChecks} from './mission-performance.ts';
import {chatPerformanceChecks} from './chat-performance.ts';
import {requestPerformanceChecks} from './request-performance.ts';
import {mediaChecks} from './media.ts';
import {mediaSelectionChecks} from './media-selection.ts';
import {workspaceFlow} from './workspace-flow.ts';
import {terminalChecks} from './terminal.ts';

const {values} = parseArgs({options:{binary:{type:'string'}, chrome:{type:'string'}, screenshots:{type:'string'},suite:{type:'string'}}});
const installed = (process.env.PATH ?? '').split(delimiter).flatMap(dir =>
  ['chromium','google-chrome','chromium-browser'].map(name => join(dir,name)));
installed.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
const executablePath = values.chrome ?? installed.find(existsSync);
if (!executablePath) throw new Error('Use --chrome to select an installed Chromium executable.');

async function run(mode:'lifecycle'|'workspace'|'capabilities'|'capacity') {
const args = mode==='capabilities'?['scripts/capability-demo.mjs']:['dist/server/main.js', '--demo', '--port', '0'];
const env={...process.env};
if (values.binary) env.ECHIDNA_BIN=resolve(values.binary);
const server = spawn(process.execPath, args, {stdio:['ignore','pipe','inherit'],env});
const closed = once(server, 'close');
const lines = createInterface({input:server.stdout});
let browser: Browser | undefined;
try {
  const timeout = setTimeout(() => server.kill(), 45_000);
  let origin: string | undefined;
  try {
    for await (const line of lines) {
      origin = /^Echidna Web: (http:\/\/127\.0\.0\.1:\d+)(?:\/capabilities)?$/.exec(line)?.[1];
      if (origin) break;
    }
  } finally {
    clearTimeout(timeout);
    lines.close();
  }
  if (!origin) throw new Error('The offline CLI demo did not start.');
  browser = await chromium.launch({executablePath});
  const context = await browser.newContext({baseURL:origin, viewport:{width:1672,height:941}, hasTouch:true});
  await context.grantPermissions(['clipboard-read','clipboard-write'], {origin});
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await viewport(page, cdp, 'desktop');
  if(mode==='capabilities'){
    await capabilityChecks(page,cdp,values.screenshots);
    console.log('Passed desktop and mobile capability evidence checks.');return;
  }
  await page.goto('/', {waitUntil:'domcontentloaded'});
  await page.locator('#connection-status[data-state=connected]').waitFor();
  await page.locator('.chat-entry.assistant').first().waitFor();
  await page.locator('.prompt-message').first().waitFor();
  await waitText(page.locator('.memory-status'), 'Saved locally');
  // The switch writes an explicit override. Keep the unset-default fixture
  // used by the Configuration and lifecycle suites independent.
  if(mode==='capacity'){
    await capacityChecks(page,values.screenshots);
    console.log('Passed Context capacity, scoped compaction settings, draft preservation and narrow layout checks.');
    return;
  }
  if(!values.suite&&mode==='workspace'||values.suite==='knowledge') {
    await knowledgeChecks(page,values.screenshots);
    console.log('Passed project knowledge graph, index and architecture checks.');
    if(values.suite==='knowledge')return;
  }
  if(values.suite==='media') {
    await mediaChecks(page,values.screenshots);await viewport(page,cdp,'mobile');await mediaChecks(page,values.screenshots);
    console.log('Passed desktop and mobile media rendering and playback checks.');return;
  }
  if(values.suite==='media-selection') {
    await mediaSelectionChecks(page,values.screenshots);
    console.log('Passed desktop and mobile media selection checks for Chat and Command main.');return;
  }
  if(values.suite==='model-selection') {
    await composerChecks(page,values.screenshots);await catalogChecks(page,values.screenshots);
    console.log('Passed affected composer and catalog checks.');return;
  }
  if(values.suite==='guidance') {
    await guidanceChecks(page,values.binary ? resolve(values.binary) : process.env.ECHIDNA_BIN ?? 'echidna',values.screenshots);
    console.log('Passed Agent source refresh, reload status, editing and desktop/mobile guidance checks.');return;
  }
  if(values.suite==='navigation-performance') {
    await missionPerformanceChecks(page);await statePerformanceChecks(page);
    await chatPerformanceChecks(page,values.screenshots);await requestPerformanceChecks(page,values.screenshots);
    console.log('Passed conversation navigation performance and state retention checks.');return;
  }
  if(mode==='lifecycle') {
    await sessionLifecycleChecks(page,values.screenshots);
    await sessionDeletionFeedbackChecks(page,values.screenshots);
    await projectResetChecks(page,values.screenshots);
    console.log('Passed Session lifecycle checks in an isolated offline project.');
    return;
  }
  await workspaceFlow(page,values.screenshots);
  if(values.suite==='workspace-flow'){
    console.log('Passed desktop and mobile conversation, timing, quick switch and request controls.');return;
  }
  await screenshot(page, values.screenshots, 'desktop.png');
  await statePerformanceChecks(page);
  await missionPerformanceChecks(page);
  await chatPerformanceChecks(page,values.screenshots);
  await requestPerformanceChecks(page,values.screenshots);
  await selectionChecks(page);
  await requestChecks(page);
  await conversationChecks(page, values.screenshots);
  await mediaChecks(page,values.screenshots);
  await mediaSelectionChecks(page,values.screenshots);
  await outputStateChecks(page);
  await memoryChecks(page);
  await memoryNotesChecks(page,values.screenshots);
  await missionMemoryNotesChecks(page,values.screenshots);
  await commandOutputChecks(page);
  await billingNavigation(page, values.screenshots);
  await dailyBilling(page, values.screenshots);
  await billingRanges(page);
  await composerChecks(page, values.screenshots);
  await catalogChecks(page, values.screenshots);
  await configurationChecks(page, values.screenshots);
  await configModelChecks(page, values.screenshots);
  await subscriptionChecks(page);
  await budgetChecks(page, values.screenshots);
  await guidanceChecks(page, values.binary ? resolve(values.binary) : process.env.ECHIDNA_BIN ?? 'echidna', values.screenshots);
  await missionChecks(page,values.screenshots);
  await missionGraphChecks(page,values.screenshots);
  await configurationStatusChecks(page);
  await missionNavigationChecks(page,values.screenshots);
  await missionPresentationChecks(page,values.screenshots);
  await missionResearchGuidanceChecks(page,values.screenshots);
  await missionRequestChecks(page,values.screenshots);
  await missionWindowChecks(page,values.screenshots);
  await missionPickerChecks(page,values.screenshots);
  await sessionNavigationChecks(page);
  await sessionResearchRetentionChecks(page);
  await missionSessionLifecycleChecks(page,values.screenshots);
  await desktopLayout(page);
  await viewport(page, cdp, 'mobile');
  await mobileLayout(page, cdp);
  await mediaChecks(page,values.screenshots);
  await mobileBilling(page);
  await screenshot(page, values.screenshots, 'mobile.png');
  await legacyLayout(page, cdp);
  console.log('Passed desktop and mobile workspace checks with the offline CLI demo.');
} finally {
  try { await browser?.close(); }
  finally {
    server.kill();
    await closed;
  }
}
}

if(!values.suite||values.suite==='terminal'){
  await terminalChecks(executablePath,values.binary?resolve(values.binary):process.env.ECHIDNA_BIN??'echidna',values.screenshots);
  console.log('Passed Agent debugger continuity, Session isolation, desktop/mobile history and project visibility checks.');
}
if(!values.suite||values.suite==='capabilities')await run('capabilities');
if(!values.suite||values.suite==='capacity')await run('capacity');
if(!['media','media-selection','model-selection','navigation-performance','workspace-flow','knowledge','capabilities','terminal','capacity'].includes(values.suite??''))await run('lifecycle');
if(!['lifecycle','capabilities','terminal','capacity'].includes(values.suite??''))await run('workspace');
