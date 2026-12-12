import assert from 'node:assert/strict';
import type {Page} from 'playwright-core';
import type {MissionSnapshot} from '../../shared/mission.js';
import type {MissionRequests} from '../../shared/mission-requests.js';
import type {RequestDetail} from '../../shared/workbench.js';
import type {ModelResponse} from '../../shared/model-observation.js';
import {responseText} from '../../src/requests/prompt.ts';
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
  const expected=captured.body;
  await detail.locator('.prompt-message').first().waitFor();
  const copy=viewer.getByRole('button',{name:'Copy',exact:true});
  await page.context().grantPermissions(['clipboard-read','clipboard-write'],{origin:new URL(page.url()).origin});
  await copy.click();await viewer.getByRole('button',{name:'Copied',exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),expected,'Command Map copies the exact captured content, independently of conversation history');
  assert.equal(captured.capture?.phase,'prepared_for_send');
  assert.match(await detail.locator('.request-capture').innerText(),/Omitted:/);
  assert.equal(await viewer.locator('.mission-request-metadata,.mission-request-original,.mission-request-totals,.mission-request-usage').count(),0);
  const shown=await detail.locator('.prompt-message').first().elementHandle();
  const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/missions/requests');
  await viewer.getByRole('button',{name:'Refresh requests',exact:true}).click();await(await refreshed).finished();
  assert.equal(await viewer.locator('.request-item[aria-pressed=true]').getAttribute('data-id'),selected);
  assert.ok(await shown!.evaluate(el=>el.isConnected),'unchanged refresh retains the selected prompt');
  await viewer.getByRole('tab',{name:'Response',exact:true}).click();
  assert.ok(captured.responses.length,'the offline native runtime records response events');
  await viewer.getByRole('button',{name:'Copy',exact:true}).click();await viewer.getByRole('button',{name:'Copied',exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),responseText(captured.responses),'response observations stay paired with the selected child Session request');
  await viewer.getByRole('tab',{name:'Sent',exact:true}).click();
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
  await requestRaceChecks(page,screenshots);
}

export async function requestRaceChecks(page:Page,screenshots?:string) {
  const fixture=await page.context().newPage();
  const sample=(session:string,id:string):MissionRequests=>({worker:session,session,requests:[{
    id,role:'primary',state:'started',time:'2026-11-26T01:00:00Z',detail_revision:0,
  }]});
  const documents=new Map([['first',sample('first','request-first')],['second',sample('second','request-second')],['sample',sample('sample','request-sample')],['legacy',sample('legacy','request-legacy')],['denied',sample('denied','request-denied')],['rejected',sample('rejected','request-rejected')],['hosted',sample('hosted','request-hosted')]]);
  documents.get('legacy')!.requests[0].state='completed';
  documents.get('denied')!.requests[0].state='interrupted';
  documents.get('rejected')!.requests[0].state='rejected';
  documents.get('hosted')!.requests[0].state='rejected';
  const hostedTool={type:'image_generation',model:'actual-image-model',quality:'low'};
  const sentBody=(session:string)=>JSON.stringify({model:'fixture',instructions:session+' captured prompt',
    input:session==='hosted'?[{type:'image_generation_call',id:'prior-image',status:'completed',omitted:'image_payload'}]:[{type:'future_input',payload:'Opaque recorded content'}],
    ...(session==='hosted'?{hosted_image_tool:hostedTool}:{})});
  const responses=new Map<string,ModelResponse[]>([
    ['first',[{kind:'text_delta',text:'First Session response'}]],
    ['second',[
      {kind:'reasoning_delta',text:'Recorded reasoning'},
      {kind:'reasoning_item',text:'Recorded reasoning',matches_deltas:true},
      {kind:'reasoning_summary',text:'**First summary.**',starts_part:true},
      {kind:'reasoning_summary',text:'Second summary.',starts_part:true},
      {kind:'tool_call',call:{call_id:'second-call',name:'read_file',arguments:{path:'notes.md'}}},
      {kind:'text_delta',text:'Second response\n\n'+Array.from({length:40},(_,i)=>'Recorded paragraph '+i+'.').join('\n\n')},
    ]],['sample',[]],['legacy',[]],['denied',[{kind:'response_status',status:401},
      {kind:'response_error',category:'http_error',text:'{"error":{"message":"Unauthorized","code":"token_expired"}}'}]],
    ['rejected',[{kind:'response_status',status:200},{kind:'text_delta',text:'Observed partial answer.'},
      {kind:'response_error',category:'protocol_rejected',text:'Rejected completed item.'}]],
    ['hosted',[{kind:'response_status',status:200},{kind:'hosted_image',item_id:'actual-image',media_type:'image/png',size_bytes:817,state:'observed'},
      {kind:'response_error',category:'protocol_rejected',text:'Whole sample rejected after observing the image.'}]],
  ]);
  let releaseDetail:()=>void=()=>{},detailEntered:()=>void=()=>{};
  const detailStarted=new Promise<void>(resolve=>{detailEntered=resolve;}),detailBlocked=new Promise<void>(resolve=>{releaseDetail=resolve;});
  let holdList=false,failDetail=false,releaseList:()=>void=()=>{},listEntered:()=>void=()=>{};
  const listStarted=new Promise<void>(resolve=>{listEntered=resolve;}),listBlocked=new Promise<void>(resolve=>{releaseList=resolve;});
  try{
    await fixture.route('**/requests-view-fixture',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html><head><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/panels.css"><link rel="stylesheet" href="/request-observations.css"><link rel="stylesheet" href="/mission-requests.css"></head><body><main id="viewer"></main></body></html>'}));
    await fixture.route('**/api/missions/requests?*',async route=>{
      const session=new URL(route.request().url()).searchParams.get('session')!;
      if(holdList&&session==='first'){listEntered();await listBlocked;}
      await route.fulfill({json:documents.get(session)});
    });
    await fixture.route('**/api/missions/request?*',async route=>{
      const session=new URL(route.request().url()).searchParams.get('session')!;
      if(session==='first'){detailEntered();await detailBlocked;}
      if(failDetail){await route.fulfill({status:503,json:{error:'Fixture detail unavailable.'}});return;}
      const row=documents.get(session)!.requests[0];
      const body=session==='sample'?null:sentBody(session);
      const capture=body&&session!=='legacy'?{phase:'prepared_for_send',model:'fixture',delivery:'incremental',omitted:session==='hosted'?['image_payload']:['tools','reasoning settings'],truncated:false,run_id:'run-'+session,request_id:1}:null;
      await route.fulfill({json:{...row,body,capture,responses:responses.get(session),method:null,path:null,headers:{authorization:'never-display-header'}}});
    });
    await fixture.goto('/requests-view-fixture');
    await fixture.evaluate(async()=>{
      const modulePath='/assets/mission/requests.js',module=await import(modulePath);
      (window as any).requestFixture=module.createMissionRequests(document.getElementById('viewer'),(error:unknown)=>{throw error;});
      await (window as any).requestFixture.show({id:'first',name:'First worker',commander:false},'first');
    });
    await detailStarted;
    await fixture.evaluate(()=>(window as any).requestFixture.show({id:'second',name:'Second worker',commander:false},'second'));
    await fixture.locator('.request-data').getByText('second captured prompt',{exact:true}).waitFor();
    const staleDetail=fixture.waitForResponse(response=>new URL(response.url()).pathname==='/api/missions/request'&&new URL(response.url()).searchParams.get('session')==='first');
    releaseDetail();await(await staleDetail).finished();
    assert.match(await fixture.locator('.request-data').innerText(),/second captured prompt/);
    assert.doesNotMatch(await fixture.locator('.request-data').innerText(),/first captured prompt/);
    assert.match(await fixture.locator('.request-capture').innerText(),/Omitted: tools, reasoning settings/);
    await fixture.locator('summary').getByText('Future input',{exact:true}).click();
    await fixture.locator('.request-data code').filter({hasText:'Opaque recorded content'}).waitFor();
    assert.match(await fixture.locator('.request-data').innerText(),/Opaque recorded content/,'unknown typed input remains inspectable');
    await fixture.getByRole('button',{name:'Copy',exact:true}).click();await fixture.getByRole('button',{name:'Copied',exact:true}).waitFor();
    assert.equal(await fixture.evaluate(()=>navigator.clipboard.readText()),sentBody('second'),'Sent copies every captured field');
    assert.doesNotMatch(await fixture.locator('.request-data').innerText(),/never-display-header/);
    await fixture.getByRole('tab',{name:'Response',exact:true}).click();
    await fixture.locator('.request-data').getByText('Second response',{exact:true}).waitFor();
    assert.doesNotMatch(await fixture.locator('.request-response-view').innerText(),/First Session response/);
    const reasoning=fixture.locator('.observation-fold').filter({has:fixture.getByText('Reasoning',{exact:true})});
    await reasoning.locator('summary').click();
    assert.equal(await fixture.locator('.request-response-view').getByText('Recorded reasoning',{exact:true}).count(),1,'a matching complete reasoning item is not duplicated');
    const summaries=fixture.locator('.observation-fold').filter({has:fixture.getByText('Reasoning summary',{exact:true})});
    assert.equal(await summaries.count(),1,'summary parts share one continuous Markdown region');
    await summaries.locator('summary').click();
    assert.equal(await summaries.locator('strong').textContent(),'First summary.');
    assert.equal(await summaries.locator('p').count(),2);
    const reasoningNode=await reasoning.elementHandle();
    await fixture.locator('.request-data').getByText('Second response',{exact:true}).evaluate(el=>{
      const selection=getSelection()!,text=el.firstChild!;selection.setBaseAndExtent(text,0,text,6);
    });
    const streamedScroll=await fixture.locator('.request-data').evaluate(el=>{el.scrollTop=100;return el.scrollTop;});
    responses.get('second')!.push({kind:'text_delta',text:'\n\nStreamed suffix.'});documents.get('second')!.requests[0].detail_revision++;
    await fixture.getByRole('button',{name:'Refresh requests',exact:true}).click();
    await fixture.locator('.request-response-view').getByText('Streamed suffix.',{exact:true}).waitFor();
    assert.ok(await reasoningNode!.evaluate(el=>el.isConnected&&(el as HTMLDetailsElement).open),'streamed refresh preserves expanded observations');
    assert.equal(await fixture.evaluate(()=>getSelection()!.toString()),'Second','streamed Markdown preserves the selected text');
    assert.equal(await fixture.locator('.request-data').evaluate(el=>el.scrollTop),streamedScroll);
    await fixture.getByRole('button',{name:'Copy',exact:true}).click();
    await fixture.getByRole('button',{name:'Copied',exact:true}).waitFor();
    assert.equal(await fixture.evaluate(()=>navigator.clipboard.readText()),responseText(responses.get('second')!));
    documents.get('second')!.requests[0].state='completed';
    await fixture.getByRole('button',{name:'Refresh requests',exact:true}).click();
    await fixture.locator('.request-response-status').filter({hasText:'Recorded sample state: completed.'}).waitFor();
    assert.match(await fixture.locator('.request-item').getAttribute('title')??'',/completed/,'a state-only update refreshes the selected detail');
    failDetail=true;documents.get('second')!.requests[0].detail_revision++;
    await fixture.getByRole('button',{name:'Refresh requests',exact:true}).click();
    await fixture.locator('.request-error').getByText('Fixture detail unavailable.',{exact:true}).waitFor();
    assert.ok(await fixture.getByRole('button',{name:'Retry',exact:true}).isVisible(),'Response shows a visible error and retry');
    failDetail=false;await fixture.getByRole('button',{name:'Retry',exact:true}).click();
    await fixture.locator('.request-response-view').getByText('Streamed suffix.',{exact:true}).waitFor();
    assert.ok(await fixture.locator('.request-error').isHidden());
    await fixture.getByRole('tab',{name:'Sent',exact:true}).click();
    holdList=true;
    await fixture.evaluate(()=>{void (window as any).requestFixture.show({id:'first',name:'First worker',commander:false},'first');});
    await listStarted;
    await fixture.evaluate(()=>(window as any).requestFixture.show({id:'second',name:'Second worker',commander:false},'second'));
    await fixture.locator('.request-data').getByText('second captured prompt',{exact:true}).waitFor();
    const staleList=fixture.waitForResponse(response=>new URL(response.url()).pathname==='/api/missions/requests'&&new URL(response.url()).searchParams.get('session')==='first');
    releaseList();await(await staleList).finished();
    assert.match(await fixture.locator('.mission-requests-identity').innerText(),/Second worker/);
    assert.match(await fixture.locator('.request-data').innerText(),/second captured prompt/,'a late Session list cannot replace the selected Session');
    await fixture.evaluate(()=>(window as any).requestFixture.show({id:'sample',name:'Sample worker',commander:false},'sample'));
    await fixture.locator('.request-data').getByText(/did not expose its sent content/).waitFor();
    assert.equal(await fixture.locator('.prompt-message').count(),0,'samples never invent captured prompt text');
    assert.ok(await fixture.locator('.request-copy').isDisabled());
    await fixture.getByRole('tab',{name:'Response',exact:true}).click();
    await fixture.locator('.request-response-status').filter({hasText:'Waiting for response observations; none recorded yet.'}).waitFor();
    documents.get('sample')!.requests[0].state='completed';
    await fixture.getByRole('button',{name:'Refresh requests',exact:true}).click();
    await fixture.locator('.request-response-status').filter({hasText:'No response was observed for this sample.'}).waitFor();
    documents.get('sample')!.requests[0].state='unknown';
    await fixture.getByRole('button',{name:'Refresh requests',exact:true}).click();
    await fixture.locator('.request-response-status').filter({hasText:'Sample outcome unavailable:'}).waitFor();
    assert.doesNotMatch(await fixture.locator('.request-response-status').innerText(),/Waiting for response/);
    const marker=()=>fixture.locator('.request-item code').evaluate(el=>getComputedStyle(el,'::before').backgroundColor);
    const needsAttention=await marker();
    await fixture.evaluate(()=>(window as any).requestFixture.show({id:'denied',name:'Denied worker',commander:false},'denied'));
    await fixture.locator('.request-response-view summary').getByText('HTTP 401',{exact:true}).waitFor();
    await fixture.locator('.request-response-view').getByText('{"error":{"message":"Unauthorized","code":"token_expired"}}',{exact:true}).waitFor();
    assert.match(await fixture.locator('.request-response-status').innerText(),/Recorded sample state: interrupted/);
    assert.equal(await marker(),needsAttention,'interrupted requests have an attention marker');
    await fixture.getByRole('button',{name:'Copy',exact:true}).click();await fixture.getByRole('button',{name:'Copied',exact:true}).waitFor();
    assert.equal(await fixture.evaluate(()=>navigator.clipboard.readText()),responseText(responses.get('denied')!));
    await fixture.evaluate(()=>(window as any).requestFixture.show({id:'rejected',name:'Rejected worker',commander:false},'rejected'));
    await fixture.locator('.request-response-view').getByText('Observed partial answer.',{exact:true}).waitFor();
    await fixture.locator('.request-response-view').getByText('Rejected completed item.',{exact:true}).waitFor();
    assert.match(await fixture.locator('.request-response-status').innerText(),/Recorded sample state: rejected/);
    assert.equal(await marker(),needsAttention,'rejected requests have an attention marker');
    await fixture.evaluate(()=>(window as any).requestFixture.show({id:'legacy',name:'Legacy worker',commander:false},'legacy'));
    await fixture.getByRole('tab',{name:'Sent',exact:true}).click();
    await fixture.locator('.request-capture').filter({hasText:'Historical captured request body.'}).waitFor();
    await fixture.getByRole('button',{name:'Copy',exact:true}).click();await fixture.getByRole('button',{name:'Copied',exact:true}).waitFor();
    assert.equal(await fixture.evaluate(()=>navigator.clipboard.readText()),sentBody('legacy'),'historical body remains exact and readable');
    await fixture.setViewportSize({width:390,height:844});
    assert.ok(await fixture.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'shared viewer fits a mobile viewport');
    assert.ok(await fixture.locator('.request-detail').evaluate(el=>el.scrollWidth<=el.clientWidth));
    for(const [label,width,height] of [['desktop',1512,982],['mobile',390,844]] as const){
      await fixture.setViewportSize({width,height});
      await fixture.evaluate(()=>(window as any).requestFixture.show({id:'hosted',name:'Hosted fixture',commander:false},'hosted'));
      await fixture.getByRole('tab',{name:'Sent',exact:true}).click();
      await fixture.locator('.request-capture').filter({hasText:'Omitted: image_payload.'}).waitFor();
      const fields=fixture.locator('.request-sent-view details').filter({has:fixture.getByText('Request fields',{exact:true})});
      await fields.evaluate(element=>{(element as HTMLDetailsElement).open=true;});
      assert.deepEqual(JSON.parse((await fields.locator('code').textContent())!).hosted_image_tool,hostedTool);
      assert.equal(await fixture.locator('.request-sent-view code').filter({hasText:'actual-image-model'}).count(),1,'the existing fields block displays actual Hosted parameters once');
      await fixture.getByRole('button',{name:'Copy',exact:true}).click();await fixture.getByRole('button',{name:'Copied',exact:true}).waitFor();
      assert.equal(await fixture.evaluate(()=>navigator.clipboard.readText()),sentBody('hosted'));
      await screenshot(fixture,screenshots,'hosted-requests-sent-'+label+'.png');
      await fixture.getByRole('tab',{name:'Response',exact:true}).click();
      await fixture.getByText('Hosted image · observed, persistence unconfirmed',{exact:true}).waitFor();
      assert.match(await fixture.locator('.request-response-status').innerText(),/Recorded sample state: rejected/);
      assert.match(await fixture.locator('.request-response-view').innerText(),/actual-image[\s\S]*image\/png[\s\S]*817[\s\S]*observed/);
      assert.equal(await fixture.locator('.chat-media-card').count(),0,'a response observation creates no durable media card');
      assert.equal(await fixture.locator('.request-response-view').getByText(/Tool call/).count(),0);
      await screenshot(fixture,screenshots,'hosted-requests-response-'+label+'.png');
      assert.ok(await fixture.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Hosted observation fits the viewport');
    }
  }finally{releaseDetail();releaseList();await fixture.close();}
}
