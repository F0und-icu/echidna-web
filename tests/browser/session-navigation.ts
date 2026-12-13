import assert from 'node:assert/strict';
import type {Page} from 'playwright-core';
import {state,stateEndpoint,waitText} from './support.ts';

export async function sessionNavigationChecks(workspace:Page) {
  const original=await state(workspace),message=original.messages.find(row=>row.role==='user'&&row.text.trim());
  assert.ok(original.session&&message,'the offline workspace supplies a populated standalone Session');
  const page=await workspace.context().newPage(),posts:(string|null)[]=[],errors:string[]=[];
  page.on('request',request=>{
    if(new URL(request.url()).pathname==='/api/session'&&request.method()==='POST')posts.push(request.postDataJSON().id);
  });
  page.on('pageerror',error=>errors.push(error.message));
  const recent=(id:string)=>page.locator(`.recent-session[data-id="${id}"]`);
  async function conversation(id:string) {
    await waitText(page.locator('#workspace-title'),'Conversation');
    await waitText(page.locator('#session-label'),id);
    assert.equal(new URL(page.url()).pathname,'/');
    assert.equal(await page.evaluate(()=>history.state.panel),'conversation');
    assert.deepEqual(await page.locator('#panel-grid>[data-panel]:visible').evaluateAll(rows=>rows.map(row=>(row as HTMLElement).dataset.panel)),['conversation']);
    assert.ok(await page.locator('#mission-page').isHidden());
  }
  try {
    await page.goto('/missions');
    await page.locator('#new-session:enabled').waitFor();
    assert.ok(await recent(original.session).isEnabled(),'the current Session remains a navigation target');
    await recent(original.session).click();await conversation(original.session);
    await page.locator('.workspace-nav [data-view=requests]').click();
    await page.locator('[data-panel=requests]').waitFor();
    await recent(original.session).click();await conversation(original.session);
    assert.deepEqual(posts,[],'opening the connected current Session never reopens its runtime');

    const draft=page.locator('#message-text');
    await draft.fill('Draft for original Chat');
    await page.getByRole('link',{name:'Command map',exact:true}).click();
    let finishCreation!:()=>void;
    const creation=new Promise<void>(resolve=>{finishCreation=resolve;});
    await page.route('**/api/session',async route=>{await creation;await route.continue();});
    await page.locator('#new-session:enabled').click();
    await waitText(page.locator('#connection-label'),'Creating session');
    assert.ok(await page.locator('#new-session').isDisabled(),'creation cannot be submitted twice');
    assert.ok(await recent(original.session).isDisabled(),'another switch waits for creation');
    finishCreation();
    await page.locator('#new-session:enabled').waitFor();
    await page.unroute('**/api/session');
    const empty=await state(page);assert.ok(empty.session&&empty.session!==original.session);
    await conversation(empty.session);
    assert.equal(await draft.inputValue(),'');
    await draft.fill('Draft for second Chat');
    await page.locator('#conversation-content .panel-hint').filter({hasText:'No messages in this session yet.'}).waitFor();
    await page.getByRole('link',{name:'Command map',exact:true}).click();
    let finishRestore!:()=>void;
    const restoring=new Promise<void>(resolve=>{finishRestore=resolve;});
    await page.route('**/api/session',async route=>{await restoring;await route.continue();});
    await recent(original.session).click();
    await waitText(page.locator('#connection-label'),'Restoring session');
    assert.ok(await page.locator('#new-session').isDisabled());
    finishRestore();
    await conversation(original.session);await page.unroute('**/api/session');
    assert.equal(await draft.inputValue(),'Draft for original Chat');
    await page.locator('#conversation-content .chat-entry.user').filter({hasText:message.text.split('\n')[0]}).first().waitFor();
    assert.deepEqual(posts,[null,original.session],'creation and restoration each send one mutation before showing their dialogue');

    const ready=await state(page);
    await page.route(stateEndpoint,route=>route.fulfill({json:{...ready,ready:false,revision:ready.revision+1}}));
    await page.locator('.workspace-nav [data-view=requests]').click();
    await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    await page.locator('#connection-status[data-state=busy]').waitFor();
    assert.ok(await recent(original.session).isEnabled(),'a running current Session can still be viewed');
    assert.ok(await recent(empty.session).isEnabled(),'another Chat can open while this Session runs');
    assert.ok(await page.locator('#new-session').isEnabled());
    await recent(original.session).click();await conversation(original.session);
    assert.deepEqual(posts,[null,original.session],'viewing a busy Session sends no switch request');
    await page.unroute(stateEndpoint);

    await page.goto('/billing?view=session');
    await page.locator('#new-session:enabled').waitFor();
    await page.route('**/api/session',route=>route.fulfill({status:409,json:{error:'Session switch rejected by the navigation fixture.'}}));
    await recent(empty.session).click();
    await page.locator('.client-error').filter({hasText:'Session switch rejected by the navigation fixture.'}).waitFor();
    assert.equal(new URL(page.url()).pathname,'/billing');
    assert.ok(await page.locator('#billing-page').isVisible());
    assert.equal(await page.locator('#session-label').textContent(),original.session);
    await page.unroute('**/api/session');

    let failState=false;
    await page.route(stateEndpoint,route=>failState
      ?route.fulfill({status:503,json:{error:'Session state unavailable after the switch.'}}):route.continue());
    await page.route('**/api/session',async route=>{
      const response=await route.fetch();failState=true;await route.fulfill({response});
    });
    await recent(empty.session).click();
    await page.locator('.client-error').filter({hasText:'Session state unavailable after the switch.'}).waitFor();
    assert.equal(new URL(page.url()).pathname,'/billing','a successful POST followed by a failed state read does not navigate');
    assert.ok(await page.locator('#billing-page').isVisible());
    assert.ok(await page.locator('[data-panel=conversation]').isHidden());
    assert.ok(await page.getByRole('button',{name:'Retry connection',exact:true}).isVisible());
    assert.ok(await page.locator('#new-session').isDisabled());
    assert.deepEqual(posts,[null,original.session,empty.session,empty.session],'failed reads do not retry the Session mutation');
    await page.unroute(stateEndpoint);await page.unroute('**/api/session');

    await page.setViewportSize({width:390,height:844});
    await page.goto('/missions');await page.locator('#new-session:enabled').waitFor({state:'attached'});
    await page.locator('#show-sidebar').click();
    await recent(empty.session).click();await conversation(empty.session);
    assert.equal(await page.locator('#show-sidebar').getAttribute('aria-expanded'),'false');
    assert.equal(await page.locator('main').evaluate(element=>(element as HTMLElement).inert),false);
    assert.deepEqual(posts,[null,original.session,empty.session,empty.session]);
    assert.deepEqual(errors,[],'standalone Session navigation produces no browser errors');
  } finally {
    await page.close();
    assert.ok((await workspace.request.post('/api/session',{data:{id:original.session}})).ok(),'restore the original offline Session');
  }
}
