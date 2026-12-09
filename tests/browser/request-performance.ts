import assert from 'node:assert/strict';
import type {Page} from 'playwright-core';
import type {RequestDetail, RequestSummary} from '../../shared/workbench.js';
import {responseText} from '../../src/requests/prompt.ts';
import {screenshot} from './support.ts';

type Inspector=ReturnType<typeof import('../../src/requests/inspector.js').setupRequests>;
interface RequestFixtureWindow extends Window {requestFixture:Inspector}

/** Shared Chat/Command inspector: exact revisions, bounded views and late reads. */
export async function requestPerformanceChecks(workspace:Page,screenshots?:string) {
  const page=await workspace.context().newPage(),errors:string[]=[],reads:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  const summary=(id:string):RequestSummary=>({id,role:'primary',state:'started',time:'2026-12-09T01:00:00Z',detail_revision:1});
  const summaries=['B','C','D','E','A'].map(summary);
  const detail=(row:RequestSummary):RequestDetail=>({...row,method:null,path:null,headers:{},capture:null,
    body:JSON.stringify({instructions:'Sent '+row.id+' revision '+row.detail_revision,model:'fixture',
      input:Array.from({length:120},(_,i)=>({role:'user',content:'## Saved '+i+'\n\nKeep **captured content** with `source` references.\n\n'+row.id+' paragraph '+i+'.'}))}),
    responses:[{kind:'reasoning_delta',text:'Recorded reasoning '+row.id},{kind:'text_delta',text:'# Reply '+row.id+'\n\n'+Array.from({length:180},(_,i)=>'Recorded paragraph '+i+' with **Markdown** and `source` references.').join('\n\n')}]});
  const details=new Map(summaries.map(row=>[row.id,detail(row)]));
  let fail:string|undefined,hold:string|undefined,release:()=>void=()=>{},entered:()=>void=()=>{};
  let blocked=Promise.resolve(),started=Promise.resolve();
  function block(id:string) {
    hold=id;blocked=new Promise(resolve=>{release=resolve;});started=new Promise(resolve=>{entered=resolve;});
  }
  const count=(id:string)=>reads.filter(value=>value===id).length;
  const row=(id:string)=>page.locator('.request-item[data-id="'+id+'"]');
  const wait=(id:string)=>page.locator('.request-sent-view').getByText('Sent '+id+' revision '+details.get(id)!.detail_revision,{exact:true}).waitFor({state:'attached'});
  const publish=(switched=false,session='requests-cache')=>page.evaluate(({requests,switched,session})=>{
    (window as unknown as RequestFixtureWindow).requestFixture({session,requests},switched,true);
  },{requests:summaries,switched,session});
  async function select(id:string) {await row(id).click();await wait(id);}
  try {
    await page.route('**/requests-cache-fixture',route=>route.fulfill({contentType:'text/html',body:
      '<!doctype html><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/panels.css"><link rel="stylesheet" href="/request-observations.css"><style>body{padding:20px}#viewer{display:grid;grid-template-columns:minmax(140px,25%) minmax(0,1fr);height:700px;overflow:hidden}.request-data{overflow:auto;min-height:0}</style><main id="viewer"></main>'}));
    await page.route('**/api/request?*',async route=>{
      const id=new URL(route.request().url()).searchParams.get('id')!;reads.push(id);
      const body=JSON.stringify(details.get(id));
      if(hold===id){hold=undefined;entered();await blocked;}
      if(fail===id){await route.fulfill({status:503,json:{error:'Fixture request unavailable.'}});return;}
      await route.fulfill({contentType:'application/json',body});
    });
    await page.goto('/requests-cache-fixture');
    await page.evaluate(async()=>{
      const path='/assets/requests/inspector.js',module:typeof import('../../src/requests/inspector.js')=await import(path);
      (window as unknown as RequestFixtureWindow).requestFixture=module.setupRequests(document.getElementById('viewer')!,error=>{throw error;});
    });
    await publish(true);await wait('A');
    const original=await page.locator('.request-sent-view .prompt-message').first().elementHandle();
    await page.locator('.request-sent-view details').first().evaluate(node=>{(node as HTMLDetailsElement).open=true;});
    const sentTop=await page.locator('.request-data').evaluate(node=>{node.scrollTop=300;return node.scrollTop;});
    assert.ok(sentTop>0);
    await page.getByRole('tab',{name:'Response',exact:true}).click();
    await page.locator('.request-response-view details').first().evaluate(node=>{(node as HTMLDetailsElement).open=true;});
    const responseTop=await page.locator('.request-data').evaluate(node=>{node.scrollTop=140;return node.scrollTop;});
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    await select('B');await select('A');
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(count('A'),1,'returning to the exact request reuses its captured content');
    assert.ok(await original!.evaluate(node=>node.isConnected),'the original Markdown DOM is retained');
    assert.ok(await page.locator('.request-response-view details').first().evaluate(node=>(node as HTMLDetailsElement).open));
    assert.equal(await page.locator('.request-data').evaluate(node=>node.scrollTop),responseTop);
    await page.getByRole('tab',{name:'Sent',exact:true}).click();
    assert.equal(await page.locator('.request-data').evaluate(node=>node.scrollTop),sentTop);
    assert.ok(await page.locator('.request-sent-view details').first().evaluate(node=>(node as HTMLDetailsElement).open));
    await page.context().grantPermissions(['clipboard-read','clipboard-write'],{origin:new URL(page.url()).origin});
    await page.getByRole('button',{name:'Copy',exact:true}).click();
    await page.getByRole('button',{name:'Copied',exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),details.get('A')!.body);
    await page.evaluate(()=>{(window as unknown as RequestFixtureWindow).requestFixture.hide();});
    await publish();await wait('A');assert.equal(count('A'),1,'same-source page return retains the exact detail');

    const a=summaries.find(row=>row.id==='A')!;
    a.detail_revision++;details.set('A',detail(a));details.get('A')!.responses.push({kind:'text_delta',text:'\n\nFresh response suffix.'});
    await publish();await wait('A');
    assert.equal(count('A'),2,'a new revision rereads the current request');
    assert.ok(await original!.evaluate(node=>node.isConnected),'a streamed revision updates its existing DOM');
    await page.getByRole('tab',{name:'Response',exact:true}).click();
    await page.getByText('Fresh response suffix.',{exact:true}).waitFor();
    await page.getByRole('button',{name:'Copy',exact:true}).click();await page.getByRole('button',{name:'Copied',exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),responseText(details.get('A')!.responses));
    a.state='completed';details.get('A')!.state=a.state;await publish();
    await page.locator('.request-response-status').filter({hasText:'Recorded sample state: completed.'}).waitFor();
    assert.equal(count('A'),3,'state changes invalidate even without another detail revision');
    const b=summaries.find(row=>row.id==='B')!;
    b.detail_revision++;details.set('B',detail(b));await publish();await select('B');
    assert.equal(count('B'),2,'an inactive retained request is invalidated by its latest summary');

    a.detail_revision++;details.set('A',detail(a));fail='A';await publish();await row('A').click();
    await page.getByText('Fixture request unavailable.',{exact:true}).waitFor();
    assert.ok(await page.getByRole('button',{name:'Retry',exact:true}).isVisible());
    fail=undefined;await page.getByRole('button',{name:'Retry',exact:true}).click();await wait('A');
    assert.ok(await page.locator('.request-error').isHidden());
    assert.equal(count('A'),5,'failed details are not retained as successful views');

    // The detail can race ahead of its list. Do not bind it to the older key.
    const c=summaries.find(row=>row.id==='C')!;
    details.set('C',detail({...c,detail_revision:2}));
    await select('C');await select('B');await select('C');
    assert.equal(count('C'),2,'an ahead-of-list result is not cached as the old revision');
    c.detail_revision=2;
    const cUpdated=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/request'&&new URL(response.url()).searchParams.get('id')==='C');
    await publish();await(await cUpdated).finished();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    await wait('C');
    await select('B');await select('C');assert.equal(count('C'),3,'the matching revision is reusable after list refresh');

    block('D');await row('D').click();await started;
    await select('E');
    const dIndex=summaries.findIndex(row=>row.id==='D'),removed=summaries.splice(dIndex,1)[0];await publish();
    const finished=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/request'&&new URL(response.url()).searchParams.get('id')==='D');
    release();await(await finished).finished();
    assert.equal(await page.locator('.request-item[aria-pressed=true]').getAttribute('data-id'),'E');
    assert.doesNotMatch(await page.locator('.request-response-view').textContent()??'',/Reply D/);
    summaries.splice(dIndex,0,removed);await publish();await select('D');assert.equal(count('D'),2,'a removed request late response cannot seed the cache');

    // Start with five known revisions and prove LRU eviction through actual reads.
    details.set('C',detail(c));await publish(true,'bounded-requests');await wait('A');
    const before=Object.fromEntries(summaries.map(row=>[row.id,count(row.id)]));
    await select('B');await select('C');await select('D');await select('E');await select('A');
    assert.equal(count('A'),before.A+1,'the fifth distinct view evicts the least-recently used of four');
    const cReads=count('C');await select('C');assert.equal(count('C'),cReads,'a retained view still reuses its exact revision');
    const sameId=count('C');await publish(true,'bounded-requests');await wait('A');await select('C');
    assert.equal(count('C'),sameId+1,'explicit source switches clear views even for identical Session and request IDs');
    await page.getByRole('tab',{name:'Sent',exact:true}).click();
    assert.ok(await page.evaluate(()=>(window as unknown as {find(text:string):boolean}).find('C paragraph 119.')),'browser find sees retained offscreen Markdown');
    // A single very long instruction must retain scroll through Sent/Response
    // tabs and cached request switches, not just many short input messages.
    c.detail_revision++;details.set('C',{...detail(c),body:JSON.stringify({instructions:'Long input fixture',input:[{role:'user',content:Array.from({length:200},(_,i)=>'Long captured instruction paragraph '+i+'.').join('\n\n')}]})});
    await publish();await page.getByText('Long captured instruction paragraph 199.',{exact:true}).scrollIntoViewIfNeeded();
    const longTop=await page.locator('.request-data').evaluate(node=>node.scrollTop);assert.ok(longTop>1000);
    await page.getByRole('tab',{name:'Response',exact:true}).click();await page.getByRole('tab',{name:'Sent',exact:true}).click();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await page.locator('.request-data').evaluate(node=>node.scrollTop),longTop,'a long single instruction keeps its position across tabs');
    await select('B');await row('C').click();
    await page.getByText('Long captured instruction paragraph 199.',{exact:true}).waitFor({state:'attached'});
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await page.locator('.request-data').evaluate(node=>node.scrollTop),longTop,'a long single instruction keeps its position across cached requests');
    await screenshot(page,screenshots,'requests-retained-desktop.png');
    await page.setViewportSize({width:390,height:844});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'long retained content fits mobile');
    await page.getByRole('tab',{name:'Response',exact:true}).click();
    await page.locator('.request-response-view').getByText('Recorded paragraph 179 with Markdown and source references.',{exact:true}).scrollIntoViewIfNeeded();
    await screenshot(page,screenshots,'requests-retained-mobile.png');
    assert.deepEqual(errors,[]);
    console.log('Requests: exact view reuse, content/revision/state freshness, four-view eviction, source isolation, late deletion, visible retry, Markdown/find/copy and scroll passed.');
  } finally {release();await page.close();}
}
