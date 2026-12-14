import assert from 'node:assert/strict';
import type {Page} from 'playwright-core';
import {viewport} from './layout.ts';
import {state,stateEndpoint,waitText} from './support.ts';

export async function sessionNavigationChecks(workspace:Page) {
  const original=await state(workspace),message=original.messages.find(row=>row.role==='user'&&row.text.trim());
  assert.ok(original.session&&message,'the offline workspace supplies a populated standalone Session');
  // The shared context emulates touch on every page, including desktop sizes.
  const page=await workspace.context().browser()!.newPage({baseURL:new URL(workspace.url()).origin});
  const posts:(string|null)[]=[],errors:string[]=[];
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
    const cdp=await workspace.context().newCDPSession(page);
    await viewport(page,cdp,'desktop');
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
    assert.ok(await draft.evaluate(el=>el===document.activeElement),'a new desktop Chat is ready to type in');
    await draft.fill('Draft for second Chat');
    await page.locator('#conversation-content .panel-hint').filter({hasText:'No messages in this session yet.'}).waitFor();
    await page.getByRole('link',{name:'Command map',exact:true}).click();
    let finishRestore!:()=>void;
    const restoring=new Promise<void>(resolve=>{finishRestore=resolve;});
    const details:string[]=[];
    page.on('request',request=>{
      const path=new URL(request.url()).pathname;
      if(path==='/api/memory'||path==='/api/request')details.push(path);
    });
    await page.route('**/api/session',async route=>{await restoring;await route.continue();});
    const switching=page.waitForRequest(request=>new URL(request.url()).pathname==='/api/session');
    await page.keyboard.press('Control+k');
    await page.locator('#quick-switch button[data-scope=chat]').click();
    await page.locator('#quick-switch input').fill(original.session);
    await page.keyboard.press('Enter');
    const target=(await switching).postDataJSON();
    assert.equal(target.messages,'delta');
    assert.ok(target.cursor&&Number(target.after)>0,'the cached Session asks for its own verified suffix');
    await waitText(page.locator('#connection-label'),'Restoring session');
    assert.ok(await page.locator('#new-session').isDisabled());
    finishRestore();
    await conversation(original.session);await page.unroute('**/api/session');
    await page.locator('#message-text:enabled').waitFor();
    assert.deepEqual(details,[],'returning to a focused Chat defers hidden request and memory details');
    assert.equal(await draft.inputValue(),'Draft for original Chat');
    await page.keyboard.type(' continued');
    assert.equal(await draft.inputValue(),'Draft for original Chat continued','keyboard selection continues the restored draft without another click');
    await page.locator('#conversation-content .chat-entry.user').filter({hasText:message.text.split('\n')[0]}).first().waitFor();
    assert.deepEqual(posts,[null,original.session],'creation and restoration each send one mutation before showing their dialogue');

    const ready=await state(page);
    const sessions=ready.sessions.map(row=>row.id===original.session?{...row,title:'生成一张春日花园漫画插画图'}:
      row.id===empty.session?{...row,title:'整理本周的 API 接入文档与常见问题，更新项目说明',background:'running'}:row);
    await page.route(stateEndpoint,route=>route.fulfill({json:{...ready,sessions,ready:false,revision:ready.revision+1}}));
    await page.locator('.workspace-nav [data-view=requests]').click();
    await page.locator('#requests-content .prompt-message').first().waitFor();
    assert.equal(await page.locator('#requests-content .request-item[aria-pressed=true]').getAttribute('data-id'),ready.requests.at(-1)!.id);
    await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    await page.locator('#connection-status[data-state=busy]').waitFor();
    const lines=await recent(original.session).locator('.recent-name').evaluate(title=>{
      const range=new Range();range.selectNodeContents(title);
      return [...range.getClientRects()].map(rect=>rect.width);
    });
    assert.ok(lines.length>0&&lines.length<=2&&Math.min(...lines)>Math.max(...lines)/2,'a Chinese title avoids a lone character on the last line');
    assert.ok(await recent(empty.session).evaluate(row=>{
      const title=row.querySelector('.recent-name')!,status=row.querySelector('small')!;
      return title.clientHeight<=2*parseFloat(getComputedStyle(title).lineHeight)+1&&
        title.getBoundingClientRect().right<status.getBoundingClientRect().left&&row.scrollWidth<=row.clientWidth;
    }),'long titles leave the background status intact');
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

    // An older read still in flight requires a fresh authoritative snapshot.
    let release!:()=>void;
    const held=new Promise<void>(resolve=>{release=resolve;});
    await page.route(stateEndpoint,async route=>{
      await held;
      await route.fulfill({status:503,json:{error:'Session state unavailable after the switch.'}});
    });
    await Promise.all([page.waitForRequest(request=>stateEndpoint(new URL(request.url()))),page.evaluate(()=>window.dispatchEvent(new Event('online')))]);
    const switched=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/session');
    await recent(empty.session).click();
    assert.ok((await switched).ok());release();
    await page.locator('.client-error').filter({hasText:'Session state unavailable after the switch.'}).waitFor();
    assert.equal(new URL(page.url()).pathname,'/billing','a successful POST followed by a failed state read does not navigate');
    assert.ok(await page.locator('#billing-page').isVisible());
    assert.ok(await page.locator('[data-panel=conversation]').isHidden());
    assert.ok(await page.getByRole('button',{name:'Retry connection',exact:true}).isVisible());
    assert.ok(await page.locator('#new-session').isDisabled());
    assert.deepEqual(posts,[null,original.session,empty.session,empty.session],'failed reads do not retry the Session mutation');
    await page.unroute(stateEndpoint);

    await viewport(page,cdp,'mobile');
    await page.goto('/missions');await page.locator('#new-session:enabled').waitFor({state:'attached'});
    await page.locator('#show-sidebar').click();
    await recent(empty.session).click();await conversation(empty.session);
    assert.ok(await draft.evaluate(el=>el!==document.activeElement),'opening a Chat on touch leaves the keyboard out of the way');
    assert.equal(await page.locator('#show-sidebar').getAttribute('aria-expanded'),'false');
    assert.equal(await page.locator('main').evaluate(element=>(element as HTMLElement).inert),false);
    assert.deepEqual(posts,[null,original.session,empty.session,empty.session]);
    assert.deepEqual(errors,[],'standalone Session navigation produces no browser errors');
  } finally {
    await page.close();
    assert.ok((await workspace.request.post('/api/session',{data:{id:original.session}})).ok(),'restore the original offline Session');
  }
}
