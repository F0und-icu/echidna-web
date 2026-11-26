import assert from 'node:assert/strict';
import type {Page} from 'playwright-core';
import type {MissionSnapshot} from '../../shared/mission.js';
import {screenshot} from './support.ts';

export async function missionPresentationChecks(workspace:Page,screenshots?:string) {
  const snapshot:MissionSnapshot=await(await workspace.request.get('/api/missions')).json();
  const current=snapshot.missions.at(-1)!,report=snapshot.reports.find(row=>row.artifacts.length)!;
  const attempt=snapshot.attempts.find(row=>row.id===report.attempt)!;
  const parent=snapshot.workers.find(worker=>worker.commander)!;
  const fixture=structuredClone(snapshot);
  fixture.missions=[...Array.from({length:6},(_,index)=>({...current,id:'presentation-'+index,
    title:'Previous mission '+index+' · a long title that must fit in a compact task button',state:'completed' as const})),current];
  const paths=['/fixture/verification/main-only/summary.json','/fixture/verification/unordered/summary.json','/fixture/implementation/check.mjs'];
  const selected=fixture.reports.find(row=>row.id===report.id)!;
  selected.artifacts=paths.map(path=>({...report.artifacts[0],path,bytes:64}));
  const page=await workspace.context().newPage();let mutations=0;
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  try {
    await page.route('**/api/missions',route=>route.fulfill({json:fixture}));
    await page.route('**/api/missions/command',route=>{mutations++;return route.fulfill({status:400,json:{error:'Presentation checks must not send commands.'}});});
    await page.route('**/api/missions/inspect?**',route=>route.fulfill({json:{worker:parent.id,session:parent.session,messages:[]}}));
    await page.route('**/api/missions/artifact?**',route=>route.fulfill({contentType:'text/plain',body:'export const checked = true;\n'}));
    await page.goto('/missions?'+new URLSearchParams({mission:current.id,worker:parent.id}));
    const choices=page.getByRole('navigation',{name:'Missions',exact:true});
    const selectedChoice=choices.locator('[aria-pressed=true]');await selectedChoice.waitFor();
    assert.equal(await page.locator('.mission-header select').count(),0);
    assert.equal(await choices.locator('button').count(),7);
    assert.equal(await choices.locator('button .icon').count(),7);
    assert.equal(await selectedChoice.getAttribute('data-mission'),current.id);
    const create=page.getByRole('button',{name:'New mission',exact:true});
    const choiceBox=(await selectedChoice.boundingBox())!,createBox=(await create.boundingBox())!;
    assert.ok(Math.abs(choiceBox.height-createBox.height)<=1,'task choices and New mission share a height');
    assert.ok(Math.abs(choiceBox.y+choiceBox.height/2-createBox.y-createBox.height/2)<=1,'task choices and New mission align vertically');
    assert.ok(await selectedChoice.evaluate(el=>{const box=el.getBoundingClientRect(),parent=el.parentElement!.getBoundingClientRect();return box.left>=parent.left&&box.right<=parent.right;}),'selected task is scrolled into the visible strip');
    await choices.locator('[data-mission=presentation-0]').click();
    await page.waitForURL(url=>url.searchParams.get('mission')==='presentation-0');
    await choices.locator('[data-mission=presentation-0][aria-pressed=true]').waitFor();
    await page.goBack();await choices.locator(`[data-mission="${current.id}"][aria-pressed=true]`).waitFor();
    await screenshot(page,screenshots,'mission-task-buttons.png');
    await page.setViewportSize({width:390,height:844});
    await page.waitForFunction(()=>{const selected=document.querySelector('.mission-choice[aria-pressed=true]')!,box=selected.getBoundingClientRect(),parent=selected.parentElement!.getBoundingClientRect();return box.left>=parent.left&&box.right<=parent.right;});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'task navigation does not widen the mobile page');
    await create.scrollIntoViewIfNeeded();const mobileCreate=(await create.boundingBox())!;
    assert.ok(mobileCreate.x>=0&&mobileCreate.x+mobileCreate.width<=390,'mobile New mission stays reachable');
    await screenshot(page,screenshots,'mission-task-buttons-mobile.png');
    await page.setViewportSize({width:1672,height:941});
    await page.goto('/missions/conversation?'+new URLSearchParams({mission:current.id,worker:attempt.worker,session:attempt.session!}));
    await page.locator('.mission-session-tabs').getByRole('tab',{name:'Results',exact:true}).click();
    const card=page.locator(`.mission-result[data-report="${report.id}"]`);await card.waitFor();
    assert.deepEqual(await card.locator('.mission-result-filepath').allTextContents(),paths.map(path=>path.slice('/fixture/'.length)));
    const code=card.locator('.mission-result-file').filter({has:page.locator('strong',{hasText:'check.mjs'})});
    await code.getByText('Preview result',{exact:true}).click();
    await code.locator('pre').filter({hasText:'export const checked = true;'}).waitFor();
    await page.goto('/missions?mission=missing-mission');await choices.waitFor();
    await page.setViewportSize({width:390,height:844});
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await selectedChoice.count(),0,'an unknown mission URL does not select an unrelated mission');
    assert.deepEqual(errors,[],'mission navigation and resize produce no page errors');
    assert.equal(mutations,0,'task navigation and retained previews send no commands');
  } finally {await page.close();}
}
