import assert from 'node:assert/strict';
import type {CDPSession, Page} from 'playwright-core';
import {openDetails, waitText} from './support.ts';

type Sizes = Record<string, [number, number]>;
const panel = (id:string) => '[data-panel="' + id + '"]';
const desktop = {width:1672, height:941, deviceScaleFactor:1, mobile:false};
const mobile = {width:390, height:844, deviceScaleFactor:1, mobile:true};

export async function viewport(page: Page, cdp: CDPSession, device:'desktop'|'mobile') {
  const screen = device === 'mobile' ? mobile : desktop;
  await page.setViewportSize({width:screen.width,height:screen.height});
  await cdp.send('Emulation.setDeviceMetricsOverride', screen);
  await cdp.send('Emulation.setTouchEmulationEnabled', {enabled:device === 'mobile'});
}

async function panelSizes(page: Page): Promise<Sizes> {
  return page.locator('#panel-grid > [data-panel]:not([hidden])').evaluateAll(items => Object.fromEntries(items.map(item => {
    const {width,height} = item.getBoundingClientRect();
    return [(item as HTMLElement).dataset.panel!, [width, height]];
  })));
}

async function positions(page: Page): Promise<Sizes> {
  return page.locator('#panel-grid > [data-panel]:not([hidden])').evaluateAll(items => {
    const grid = items[0].parentElement!.getBoundingClientRect();
    return Object.fromEntries(items.map(el => {
      const box = el.getBoundingClientRect();
      return [(el as HTMLElement).dataset.panel!, [box.left - grid.left, box.top - grid.top]];
    }));
  });
}

function displaced(before: Sizes, after: Sizes, id: string, dx: number, dy: number) {
  unchanged(before, after, id);
  assert.ok(Math.abs(after[id][0] - before[id][0] - dx) < 1.1 &&
    Math.abs(after[id][1] - before[id][1] - dy) < 1.1,
    `${id} moves (${dx}, ${dy}) from ${before[id]} to ${after[id]}`);
}

function unchanged(before: Sizes, after: Sizes, except?: string) {
  assert.deepEqual(Object.keys(before).sort(), Object.keys(after).sort());
  for (const [name, size] of Object.entries(before)) {
    if (name !== except) assert.ok(size.every((v,i) => Math.abs(v - after[name][i]) < 1.1),
      `${name} changed from ${size} to ${after[name]}`);
  }
}

async function resizeKey(page: Page, id: string, key: string, count = 1) {
  const handle = page.locator(panel(id) + ' .resize-panel[data-edge=se]');
  assert.ok(await handle.isVisible(), 'visible keyboard resize handle on ' + id);
  await handle.focus();
  // Exercise the same repeat path as holding down an arrow while retaining focus.
  await handle.evaluate((el, {key, count}) => {
    for (let i = 0; i < count; i++) el.dispatchEvent(new KeyboardEvent('keydown', {key,bubbles:true,cancelable:true}));
  }, {key,count});
}

async function center(page: Page, selector: string) {
  const box = await page.locator(selector).boundingBox();
  assert.ok(box, selector + ' visible');
  return {x:box.x + box.width / 2, y:box.y + box.height / 2};
}

type Point = {x:number; y:number};
async function drag(page: Page, from: Point, to: Point) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y);
  await page.mouse.up();
}

async function resizeDrag(page: Page, name: string, edge: string, dx: number, dy: number) {
  const handle = await center(page, panel(name) + ' .resize-panel[data-edge=' + edge + ']');
  await drag(page, handle, {x:handle.x + dx, y:handle.y + dy});
}

async function moveBy(page: Page, id: string, dx: number, dy: number) {
  const from = await center(page, panel(id) + ' .move-panel');
  await drag(page, from, {x:from.x + dx, y:from.y + dy});
}

async function dragBelowViewport(page: Page) {
  const stage = page.locator('.panel-stage');
  const area = (await stage.boundingBox())!;
  const originalEnd = await stage.evaluate(el => el.scrollHeight);
  const from = await center(page, panel('memory') + ' .move-panel');
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  try {
    await page.mouse.move(from.x - 30, area.y + area.height - 6, {steps:5});
    await page.waitForFunction(end => {
      const stage = document.querySelector('.panel-stage')!;
      const card = document.querySelector('[data-panel=memory]')!.getBoundingClientRect();
      return stage.scrollTop > 80 && card.top - stage.getBoundingClientRect().top + stage.scrollTop > end + 24;
    }, originalEnd, {timeout:5000});
  } finally {
    await page.mouse.up();
  }
  const moved = await positions(page);
  assert.ok(moved.memory[1] > originalEnd, 'placed beyond the original canvas');
}

export async function desktopLayout(page: Page) {
  assert.equal(await page.locator('body.editing').count(),0,'start in reading mode when no layout has been saved');
  await page.locator('#edit-layout').click();
  const initial = await panelSizes(page);
  assert.deepEqual(Object.keys(initial), ['conversation', 'requests', 'memory']);
  const grid = (await page.locator('#panel-grid').boundingBox())!;
  assert.ok(Math.abs(initial.conversation[0] - grid.width) < 1.1, 'full width conversation by default');
  const requests = (await page.locator(panel('requests')).boundingBox())!;
  const memory = (await page.locator(panel('memory')).boundingBox())!;
  assert.ok(Math.abs(requests.y - memory.y) < 1 && requests.x + requests.width <= memory.x, 'inspectors share the lower row');
  await resizeDrag(page, 'requests', 'se', -84, -45);
  let sized = await panelSizes(page);
  assert.ok(sized.requests[0] < initial.requests[0] - 50 && sized.requests[1] < initial.requests[1] - 30, 'corner resize');
  unchanged(initial, sized, 'requests');
  for (const name of ['memory', 'conversation']) {
    const before = sized;
    if (name === 'memory') {
      const origins = await positions(page);
      await resizeDrag(page, name, 'w', 32, 0);
      await resizeDrag(page, name, 'n', 0, -32);
      displaced(origins, await positions(page), name, 32, -32);
    } else {
      await resizeKey(page, name, 'ArrowLeft');
      await resizeKey(page, name, 'ArrowDown');
    }
    sized = await panelSizes(page);
    unchanged(before, sized, name);
    assert.ok(sized[name][0] < before[name][0] - 12 && sized[name][1] > before[name][1] + 12, 'resize ' + name);
  }
  const origins = await positions(page);
  await moveBy(page, 'requests', 97, -147);
  let moved = await positions(page);
  displaced(origins, moved, 'requests', 97, -147);
  const overlap = await center(page, panel('requests') + ' .move-panel');
  const topPanel = () => page.evaluate(({x,y}) =>
    document.elementFromPoint(x,y)?.closest<HTMLElement>('[data-panel]')?.dataset.panel, overlap);
  assert.equal(await topPanel(), 'requests', 'dragged card is accessible on top of the overlap');
  await page.locator('#conversation-title').click();
  assert.equal(await topPanel(), 'conversation', 'clicking the exposed card brings it forward');
  await page.locator(panel('requests') + ' .resize-panel[data-edge=s]').click();
  // Drop the header into the empty space left behind in the original lower row.
  await moveBy(page, 'requests', -73, 178);
  displaced(moved, await positions(page), 'requests', -73, 178);
  moved = await positions(page);
  const grip = page.locator(panel('requests') + ' .move-panel');
  await grip.press('ArrowRight');
  await grip.press('ArrowUp');
  displaced(moved, await positions(page), 'requests', 24, -24);
  moved = await positions(page);
  const from = await center(page, panel('requests') + ' .move-panel');
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 109, from.y - 66);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  unchanged(moved, await positions(page));
  unchanged(sized, await panelSizes(page));
  await page.locator(panel('requests') + ' .expand-panel').click();
  assert.ok(!await page.locator(panel('memory')).isVisible() && await page.locator('#return-overview').isVisible());
  await page.locator('#return-overview').click();
  await page.locator('#add-panel').press('Enter');
  assert.equal(await page.locator(':focus').getAttribute('id'), 'show-conversation');
  const visiblePanels = page.getByRole('group', {name:'Visible panels'});
  assert.equal(await visiblePanels.locator('label svg[aria-hidden=true]').count(), 3);
  await visiblePanels.getByRole('checkbox', {name:'Memory editor', checked:true}).press('Space');
  assert.ok(!await page.locator(panel('memory')).isVisible());
  await page.locator('#add-panel').click();
  await page.locator('#edit-layout').click();
  const locked = await center(page, '#requests-title');
  await drag(page, locked, {x:locked.x + 41, y:locked.y - 57});
  assert.deepEqual((await positions(page)).requests, moved.requests, 'locked header stays in place');
  await page.locator('#collapse-sidebar').click();
  const before = await panelSizes(page);
  await page.reload({waitUntil:'domcontentloaded'});
  await page.locator('#connection-status[data-state=connected]').waitFor();
  assert.deepEqual((await positions(page)).requests, moved.requests, 'saved free position survives reload');
  assert.equal(await page.locator(panel('memory')).isVisible(), false);
  assert.equal(await page.locator('body.editing').count(), 0);
  assert.equal(await page.locator('#collapse-sidebar').getAttribute('aria-expanded'), 'false');
  unchanged(before, await panelSizes(page));
  for (const id of ['collapse-sidebar','add-panel','show-memory','add-panel','edit-layout']) await page.locator('#'+id).click();
  unchanged(sized, await panelSizes(page));
  unchanged(moved, await positions(page));
  const available = (await page.locator('#panel-grid').boundingBox())!.width;
  await resizeKey(page, 'requests', 'ArrowRight', 50);
  const wide = await panelSizes(page);
  assert.ok(wide.requests[0] > available * .75, 'expand beyond shared width');
  unchanged(sized, wide, 'requests');
  await resizeKey(page, 'requests', 'ArrowLeft', 70);
  await resizeKey(page, 'requests', 'ArrowDown', 50);
  const tall = await panelSizes(page);
  assert.ok(tall.requests[0] < available * .25 && tall.requests[1] > 1200, 'narrow and tall panel');
  unchanged(sized, tall, 'requests');
  await page.locator('#add-panel').click();
  await page.locator('#reset-layout').click();
  assert.equal(await page.locator('#collapse-sidebar').getAttribute('aria-expanded'), 'true');
  assert.equal(await page.locator(panel('memory')).isVisible(), true);
  await dragBelowViewport(page);
  await page.locator('#add-panel').click();
  await page.locator('#reset-layout').click();
}

export async function mobileLayout(page: Page, cdp: CDPSession) {
  await page.locator('#show-sidebar').waitFor();
  const initial = await panelSizes(page);
  const origins = await positions(page);
  assert.ok(await page.locator('#panel-grid > [data-panel]:visible').evaluateAll(items => {
    const boxes = items.map(el => el.getBoundingClientRect());
    return boxes.every((r, i) => !i || r.top >= boxes[i-1].bottom - 1);
  }), 'mobile starts with one column');
  await resizeKey(page, 'conversation', 'ArrowLeft', 2);
  await resizeKey(page, 'conversation', 'ArrowDown', 2);
  const sized = await panelSizes(page);
  unchanged(initial, sized, 'conversation');
  assert.ok(sized.conversation[0] < initial.conversation[0] - 30 && sized.conversation[1] > initial.conversation[1] + 30);
  unchanged(origins, await positions(page));
  const from = await center(page, panel('conversation') + ' .move-panel');
  await cdp.send('Input.dispatchTouchEvent', {type:'touchStart', touchPoints:[from]});
  await cdp.send('Input.dispatchTouchEvent', {type:'touchMove', touchPoints:[{x:from.x + 22, y:from.y + 67}]});
  await cdp.send('Input.dispatchTouchEvent', {type:'touchEnd', touchPoints:[]});
  const moved = await positions(page);
  displaced(origins, moved, 'conversation', 22, 67);
  await viewport(page, cdp, 'desktop');
  assert.deepEqual((await positions(page)).conversation, [0,0], 'desktop arrangement is independent');
  await viewport(page, cdp, 'mobile');
  unchanged(moved, await positions(page));
  const fits = () => page.locator('html, .composer, .conversation-log').evaluateAll(items => items.every(el => el.scrollWidth <= el.clientWidth));
  assert.ok(await fits(), 'mobile conversation fits');
  const toggle = page.locator('#show-sidebar');
  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  await page.locator('#collapse-sidebar').click();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  await toggle.click();
  await page.locator('[data-view=memory]').click();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  await page.locator('#return-overview').click();
  const child = page.locator('.subcommand').last();
  await openDetails(child.locator('xpath=ancestor::details[contains(@class,"chat-activity")]'), true);
  await openDetails(child.locator('xpath=ancestor::details[contains(@class,"tool-record")]'), true);
  await openDetails(child, true);
  await waitText(child.locator('.stream-text'), 'Review reminder');
  assert.ok(await fits(), 'expanded command fits the mobile panel');
}

export async function legacyLayout(page: Page, cdp: CDPSession) {
  await viewport(page, cdp, 'desktop');
  await page.evaluate(() => {
    const order = ['usage','requests','memory','conversation'];
    localStorage.setItem('echidna.workspace.layout.v1', JSON.stringify({order,visible:order,columns:[38,62],
      row:63,soloWidths:[100,100],soloHeight:100,mobileHeights:{usage:350,memory:365},editing:false,collapsed:true}));
  });
  await page.reload({waitUntil:'domcontentloaded'});
  await page.locator('#connection-status[data-state=connected]').waitFor();
  assert.deepEqual(await page.locator('#panel-grid > [data-panel]').evaluateAll(items => items.map(el => (el as HTMLElement).dataset.panel)),
    ['requests','memory','conversation']);
  assert.equal(await page.locator('body.editing').count(), 0);
  assert.equal(await page.locator('#collapse-sidebar').getAttribute('aria-expanded'), 'false');
  const sizes = await panelSizes(page);
  const share = (a:string,b:string,axis:number) => sizes[a][axis]/(sizes[a][axis]+sizes[b][axis]);
  assert.ok(Math.abs(share('memory','conversation',0)-.62)<.02, 'legacy columns');
  assert.ok(Math.abs(share('requests','memory',1)-.63)<.02, 'legacy rows');
  await viewport(page, cdp, 'mobile');
  await page.waitForFunction(() => Math.abs(document.querySelector('[data-panel=memory]')!.getBoundingClientRect().height - 365) < 1);

  // The later four-card format also stored independent pixel sizes and hidden panels.
  await page.evaluate(() => {
    const order = ['memory','usage','conversation','requests'];
    localStorage.setItem('echidna.workspace.layout.v1', JSON.stringify({order,visible:['usage','conversation','requests'],
      columns:[53,52],row:51,soloWidths:[100,100],soloHeight:100,editing:true,collapsed:false,
      sizes:{usage:{width:760},requests:{width:560,height:308}},compactSizes:{usage:{height:380},requests:{width:294,height:324}}}));
  });
  await page.reload({waitUntil:'domcontentloaded'});
  await page.locator('#connection-status[data-state=connected]').waitFor();
  const mobileSizes = await panelSizes(page);
  assert.deepEqual(Object.keys(mobileSizes), ['conversation','requests']);
  assert.deepEqual(mobileSizes.requests.map(Math.round), [294,324]);
  await viewport(page, cdp, 'desktop');
  const desktopSizes = await panelSizes(page);
  assert.deepEqual(desktopSizes.requests.map(Math.round), [560,308]);
}
