import assert from 'node:assert/strict';
import type {CDPSession,Page} from 'playwright-core';
import {viewport} from './layout.ts';
import {screenshot,waitText} from './support.ts';

export async function capabilityChecks(page:Page,cdp:CDPSession,folder?:string){
  const errors:string[]=[];
  page.on('pageerror',e=>errors.push(e.message));
  const writes:string[]=[];
  page.on('request',request=>{
    if(request.method()!=='GET'&&request.url().includes('/api/'))writes.push(request.url());
  });
  await page.goto('/capabilities');
  const stage=page.locator('#capabilities-page');
  const button=(name:string)=>stage.getByRole('button',{name,exact:true});
  const metrics=stage.locator('.cap-metrics').first();
  const fits=async()=>assert.ok(await stage.evaluate(s=>s.scrollWidth<=s.clientWidth+1 &&
    Array.from(s.querySelectorAll('.cap-directory,.cap-body,.cap-comparison,.cap-change,.cap-header,.cap-disclosure')).every(e=>e.scrollWidth<=e.clientWidth+1)));
  await metrics.waitFor();
  assert.deepEqual(await metrics.locator('strong').allTextContents(),['98 / 100','15 / 20','20 / 100']);
  await waitText(stage,'80 unchecked');
  await fits();
  await screenshot(page,folder,'capabilities-project.png');
  await button('Evidence').click();
  await stage.locator('.cap-evidence summary').first().waitFor();
  assert.equal(await stage.locator('.cap-evidence summary').count(),20);
  await button('Show more evidence').click();
  assert.equal(await stage.locator('.cap-evidence summary').count(),40);
  await button('Field').click();
  assert.equal(await stage.locator('.cap-evidence summary').count(),2);
  await waitText(stage.locator('.cap-evidence'),'108.00');
  await button('Sample').click();
  assert.equal(await stage.locator('.cap-evidence summary').count(),20);
  await button('All evidence').click();
  await fits();
  await button('Profile').click();
  await stage.getByRole('searchbox').fill('A-018');
  await stage.locator('.cap-item:visible').click();
  await waitText(stage.locator('.cap-body'),'Conflict');
  await button('Evidence').click();
  await stage.locator('.cap-evidence summary strong').first().waitFor();
  assert.deepEqual((await stage.locator('.cap-evidence summary strong').allTextContents()).sort(),['268.00','286.00']);
  await stage.locator('.cap-evidence summary').first().click();
  await fits();
  await screenshot(page,folder,'capabilities-conflict.png');
  await stage.getByRole('searchbox').fill('');
  await stage.locator('.cap-item').filter({hasText:'archive'}).click();
  await waitText(stage,'The last result does not confirm current availability');
  await stage.locator('.cap-item').filter({hasText:'paper-light'}).click();
  await waitText(stage.locator('.cap-comparison'),'Unknown');
  await stage.locator('.cap-item').filter({hasText:'primary · r1'}).click();
  await waitText(stage.locator('.cap-body'),'Authorization');
  await fits();
  await screenshot(page,folder,'capabilities-model.png');
  await button('Changes').click();
  await waitText(stage.locator('.cap-differences'),'180.00');
  await waitText(stage.locator('.cap-differences'),'108.00');
  await waitText(stage,'verified-A-017 corrected total-A-017');
  await screenshot(page,folder,'capabilities-changes.png');
  const since=stage.getByRole('spinbutton');
  await since.fill((await since.getAttribute('max'))!);
  await button('Compare').click();
  await waitText(stage,'No changes since this snapshot.');
  // These slash commands should switch views locally, without sending a
  // message or archiving the evidence in the conversation.
  const openFromChat=async (command:string)=>{
    await page.locator('.workspace-nav [data-view="conversation"]').click();
    const input=page.locator('#message-text');
    await input.fill(command);
    await input.press('Enter');
    await stage.waitFor();
  };
  await openFromChat('/capabilities document:A-017');
  await waitText(stage.locator('.cap-body'),'108.00');
  await openFromChat('/capabilities --since 2');
  await waitText(stage,'verified-A-017 corrected total-A-017');
  await viewport(page,cdp,'mobile');
  await button('Profiles').click();
  await stage.locator('.cap-select').selectOption('activity:amount');
  await metrics.waitFor();
  assert.ok(await stage.locator('.cap-select').evaluate(select=>{
    if(!CSS.supports('appearance','base-select'))return true;
    const box=select.getBoundingClientRect(),label=select.querySelector('selectedcontent')!.getBoundingClientRect();
    return Math.abs((box.top+box.bottom-label.top-label.bottom)/2)<1;
  }),'the selected resource and arrow share one line');
  await fits();
  await screenshot(page,folder,'capabilities-mobile.png');
  await stage.locator('.cap-select').selectOption('document:A-017');
  await button('Evidence').click();
  await stage.locator('.cap-evidence summary').first().click();
  await fits();
  await button('Refresh').click();
  await waitText(stage.locator('.cap-body'),'108.00');
  await fits();
  assert.deepEqual(errors,[]);
  assert.deepEqual(writes,[]);
}
