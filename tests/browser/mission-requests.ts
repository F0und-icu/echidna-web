import assert from 'node:assert/strict';
import type {Page} from 'playwright-core';
import type {MissionSnapshot} from '../../shared/mission.js';
import type {MissionRequests} from '../../shared/mission-requests.js';
import type {RequestDetail} from '../../shared/workbench.js';
import {promptMessages} from '../../src/requests/prompt.ts';
import {screenshot} from './support.ts';

export async function missionRequestChecks(page:Page,screenshots?:string) {
  const snapshot:MissionSnapshot=await (await page.request.get('/api/missions')).json();
  const attempt=snapshot.attempts.find(row=>row.state==='accepted'&&row.session)!;
  assert.ok(attempt,'the mission fixture provides a completed child Session');
  const worker=snapshot.workers.find(row=>row.id===attempt.worker)!,query=new URLSearchParams({worker:worker.id,session:attempt.session!});
  const observations:MissionRequests=await (await page.request.get('/api/missions/requests?'+query)).json();
  assert.ok(observations.requests.length>0,'the real offline runtime captured requests');
  await page.goto('/missions/requests?'+query,{waitUntil:'domcontentloaded'});
  const viewer=page.locator('.mission-requests-page'),rows=viewer.locator('.request-item'),detail=viewer.locator('.request-data');
  await rows.first().waitFor();
  assert.match(await viewer.locator('.mission-requests-identity').innerText(),new RegExp(worker.name));
  assert.ok((await viewer.locator('.mission-requests-identity').innerText()).includes(attempt.session!));
  await rows.last().click();
  const selected=await rows.last().getAttribute('data-id'),captured:RequestDetail=await(await page.request.get('/api/missions/request?'+query+'&id='+selected)).json();
  const expected=promptMessages(captured.body,observations.messages).map(message=>message.role[0].toUpperCase()+message.role.slice(1)+'\n'+message.text).join('\n\n');
  await detail.locator('.prompt-message').first().waitFor();
  const copy=viewer.getByRole('button',{name:'Copy',exact:true});
  await page.context().grantPermissions(['clipboard-read','clipboard-write'],{origin:new URL(page.url()).origin});
  await copy.click();await viewer.getByRole('button',{name:'Copied',exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),expected,'Command Map uses the same sent-prompt projection as Overview');
  assert.doesNotMatch(await detail.innerText(),/TASK_CONTEXT_CANDIDATES_V1\n\{|"function_call_output"|"source_authority":/);
  assert.equal(await viewer.locator('.mission-request-metadata,.mission-request-original,.mission-request-totals,.mission-request-usage').count(),0);
  const shown=await detail.locator('.prompt-message').first().elementHandle();
  const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/missions/requests');
  await viewer.getByRole('button',{name:'Refresh requests',exact:true}).click();await(await refreshed).finished();
  assert.equal(await viewer.locator('.request-item[aria-pressed=true]').getAttribute('data-id'),selected);
  assert.ok(await shown!.evaluate(el=>el.isConnected),'unchanged refresh retains the selected prompt');
  await screenshot(page,screenshots,'mission-requests.png');
  const viewport=page.viewportSize()!;await page.setViewportSize({width:390,height:844});
  await viewer.scrollIntoViewIfNeeded();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'the request page fits a mobile viewport');
  assert.ok(await viewer.locator('.request-detail').evaluate(el=>el.scrollWidth<=el.clientWidth),'sent prompt text stays inside the detail panel');
  await screenshot(page,screenshots,'mission-requests-mobile.png');
  await page.setViewportSize(viewport);
  await page.locator('.mission-tree-parent .mission-tree-item').click();
  await viewer.locator('.mission-requests-identity').filter({hasText:'Main Session'}).waitFor();
  assert.equal(new URL(page.url()).pathname,'/missions/requests','the Session tree keeps the selected requests page');
  await page.getByRole('link',{name:'Overview',exact:true}).click();
  await requestRaceChecks(page);
}

async function requestRaceChecks(page:Page) {
  const fixture=await page.context().newPage();
  const sample=(session:string,id:string):MissionRequests=>({worker:session,session,requests:[{
    id,role:'primary',state:'started',time:'2026-11-26T01:00:00Z',detail_revision:0,
  }],messages:[]});
  const documents=new Map([['first',sample('first','request-first')],['second',sample('second','request-second')],['sample',sample('sample','request-sample')]]);
  let releaseDetail:()=>void=()=>{},detailEntered:()=>void=()=>{};
  const detailStarted=new Promise<void>(resolve=>{detailEntered=resolve;}),detailBlocked=new Promise<void>(resolve=>{releaseDetail=resolve;});
  let holdList=false,releaseList:()=>void=()=>{},listEntered:()=>void=()=>{};
  const listStarted=new Promise<void>(resolve=>{listEntered=resolve;}),listBlocked=new Promise<void>(resolve=>{releaseList=resolve;});
  try{
    await fixture.route('**/requests-view-fixture',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html><body><main id="viewer"></main></body></html>'}));
    await fixture.route('**/api/missions/requests?*',async route=>{
      const session=new URL(route.request().url()).searchParams.get('session')!;
      if(holdList&&session==='first'){listEntered();await listBlocked;}
      await route.fulfill({json:documents.get(session)});
    });
    await fixture.route('**/api/missions/request?*',async route=>{
      const session=new URL(route.request().url()).searchParams.get('session')!;
      if(session==='first'){detailEntered();await detailBlocked;}
      const row=documents.get(session)!.requests[0];
      const body=session==='sample'?null:JSON.stringify({instructions:session+' '+row.state+' sent prompt'});
      await route.fulfill({json:{...row,body,method:body?'POST':null,path:body?'/v1/responses':null,headers:{}}});
    });
    await fixture.goto('/requests-view-fixture');
    await fixture.evaluate(async()=>{
      const modulePath='/assets/mission/requests.js',module=await import(modulePath);
      (window as any).requestFixture=module.createMissionRequests(document.getElementById('viewer'),(error:unknown)=>{throw error;});
      await (window as any).requestFixture.show({id:'first',name:'First worker',commander:false},'first');
    });
    await detailStarted;
    await fixture.evaluate(()=>(window as any).requestFixture.show({id:'second',name:'Second worker',commander:false},'second'));
    await fixture.locator('.request-data').getByText('second started sent prompt',{exact:true}).waitFor();
    const staleDetail=fixture.waitForResponse(response=>new URL(response.url()).pathname==='/api/missions/request'&&new URL(response.url()).searchParams.get('session')==='first');
    releaseDetail();await(await staleDetail).finished();
    assert.match(await fixture.locator('.request-data').innerText(),/second started sent prompt/);
    assert.doesNotMatch(await fixture.locator('.request-data').innerText(),/first started sent prompt/);
    documents.get('second')!.requests[0].state='completed';
    await fixture.getByRole('button',{name:'Refresh requests',exact:true}).click();
    await fixture.locator('.request-data').getByText('second completed sent prompt',{exact:true}).waitFor();
    assert.match(await fixture.locator('.request-item').getAttribute('title')??'',/completed/,'a state-only update refreshes the selected detail');
    holdList=true;
    await fixture.evaluate(()=>{void (window as any).requestFixture.show({id:'first',name:'First worker',commander:false},'first');});
    await listStarted;
    await fixture.evaluate(()=>(window as any).requestFixture.show({id:'second',name:'Second worker',commander:false},'second'));
    await fixture.locator('.request-data').getByText('second completed sent prompt',{exact:true}).waitFor();
    const staleList=fixture.waitForResponse(response=>new URL(response.url()).pathname==='/api/missions/requests'&&new URL(response.url()).searchParams.get('session')==='first');
    releaseList();await(await staleList).finished();
    assert.match(await fixture.locator('.mission-requests-identity').innerText(),/Second worker/);
    assert.match(await fixture.locator('.request-data').innerText(),/second completed sent prompt/,'a late Session list cannot replace the selected Session');
    await fixture.evaluate(()=>(window as any).requestFixture.show({id:'sample',name:'Sample worker',commander:false},'sample'));
    await fixture.locator('.request-data').getByText(/did not expose its sent prompt/).waitFor();
    assert.equal(await fixture.locator('.prompt-message').count(),0,'samples never invent captured prompt text');
    assert.ok(await fixture.locator('.request-copy').isDisabled());
  }finally{releaseDetail();releaseList();await fixture.close();}
}
