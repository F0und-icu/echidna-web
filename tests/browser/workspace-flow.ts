import assert from 'node:assert/strict';
import type {Page} from 'playwright-core';
import {ready,screenshot,state,waitText} from './support.ts';

/** Everyday navigation with the offline CLI and its real display observations. */
export async function workspaceFlow(workspace:Page,folder?:string) {
  const page=await workspace.context().newPage(),errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  try {
    await page.setViewportSize({width:1440,height:900});
    let allowState!:()=>void;
    const held=new Promise<void>(resolve=>{allowState=resolve;});
    await page.route('**/api/state?*',async route=>{await held;await route.continue();},{times:1});
    await page.goto('/');
    const waiting=page.locator('#conversation-content .loading-preview');
    await waiting.waitFor();
    assert.ok(await page.locator('#memory-content>.loading-preview').isVisible());
    assert.ok(await page.locator('#requests-content .request-sent-view .loading-preview').isVisible());
    assert.ok(await page.locator('#requests-content .request-latest').isDisabled());
    assert.ok(await waiting.locator('.wait-mark').evaluate(mark=>mark.getAnimations({subtree:true}).length>0));
    await page.emulateMedia({reducedMotion:'reduce'});
    assert.equal(await waiting.evaluate(mark=>mark.getAnimations({subtree:true}).length),0);
    await page.emulateMedia({reducedMotion:'no-preference'});
    allowState();await ready(page);await waiting.waitFor({state:'hidden'});
    const sidebar=page.locator('#sidebar'),toggle=page.locator('#show-sidebar');
    await page.locator('#collapse-sidebar').click();await toggle.click();
    assert.ok(await sidebar.isHidden());
    assert.equal(await toggle.getAttribute('aria-expanded'),'false');
    await page.reload();await page.locator("#connection-status[data-state=connected]").waitFor();
    assert.ok(await sidebar.isHidden(),'full width persists across reloads');
    await page.keyboard.press('Control+b');
    assert.ok(await sidebar.isVisible());
    assert.equal(await page.locator('#collapse-sidebar').getAttribute('aria-expanded'),'false','restores the icon rail');
    await page.locator('#collapse-sidebar').click();
    const input=page.locator('#message-text'),quick=page.locator('#quick-switch'),search=quick.getByRole('combobox');
    const chat=page.locator('[data-panel=conversation]'),log=chat.locator('.conversation-log');
    await log.locator('.chat-entry.assistant').last().waitFor();
    await page.locator('.request-item').first().waitFor();
    const current=await state(page);
    assert.ok(current.demo);
    const geometry=await page.evaluate(()=>{
      const box=(selector:string)=>document.querySelector(selector)!.getBoundingClientRect();
      return {
        heads:['.request-controls','.request-toolbar','.memory-toolbar'].map(selector=>box(selector).bottom),
        tops:['#workspace-title','[data-panel=conversation]','#show-sidebar'].map(selector=>box(selector).left),
        insets:[['.request-toolbar','.request-copy'],['.memory-toolbar','.memory-refresh'],['.memory-file','.memory-mode']]
          .map(([bar,button])=>box(bar).right-box(button).right),
      };
    });
    for(const [name,edges] of Object.entries(geometry))
      assert.ok(Math.max(...edges)-Math.min(...edges)<=1,name+' align within a pixel: '+edges);
    const draft='整理一下今天的记录\n列出下一步';
    const singleLine=(await input.boundingBox())!.height;
    await input.fill(draft);
    assert.ok((await input.boundingBox())!.height>singleLine,'multiline drafts grow as you type');
    assert.equal(await input.evaluate((field:HTMLTextAreaElement)=>{
      const observer=new MutationObserver(()=>{});
      observer.observe(field.form!,{attributes:true,childList:true,subtree:true});
      field.value+='。';field.dispatchEvent(new InputEvent('input',{bubbles:true}));
      field.value=field.value.slice(0,-1);field.dispatchEvent(new InputEvent('input',{bubbles:true}));
      const changes=observer.takeRecords().filter(event=>event.target!==field);
      observer.disconnect();
      return changes.length;
    }),0,'typing into a valid draft leaves the other controls untouched');
    await input.press('Meta+b');
    assert.ok(await sidebar.isHidden());
    assert.equal(await input.inputValue(),draft);
    await input.press('Control+k');
    await search.waitFor();
    await quick.getByRole('button',{name:'Pages'}).click();
    assert.equal(await quick.getByRole('option').count(),await page.locator('.workspace-nav > [data-view]').count());
    await quick.getByRole('button',{name:'Chats'}).click();
    assert.equal(await quick.getByRole('option').count(),await page.locator('#recent-sessions button').count());
    assert.ok(await search.evaluate(el=>el===document.activeElement));
    await quick.getByRole('button',{name:'All',exact:true}).click();
    await quick.evaluate(dialog=>Promise.all(dialog.getAnimations().map(animation=>animation.finished)));
    const searchTop=(await search.boundingBox())!.y;
    const destination=await quick.getByRole('option',{name:/Conversation/}).first().elementHandle();
    await search.fill('no such workspace page');
    assert.ok(await quick.locator('.quick-empty').isVisible());
    assert.equal((await search.boundingBox())!.y,searchTop,'the search field stays put when the list shrinks');
    await search.fill('conversation');
    assert.ok(await quick.getByRole('option',{name:/Conversation/}).isVisible());
    assert.ok(await destination.evaluate(row=>row.isConnected&&row.checkVisibility()),'filtering reuses the original result');
    assert.equal(await search.getAttribute('aria-activedescendant'),await destination.getAttribute('id'));
    await search.evaluate(el=>el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true})));
    assert.ok(await quick.isVisible(),'IME confirmation keeps the switcher open');
    await search.fill('');
    await search.press('ArrowDown');
    assert.equal(await search.getAttribute('aria-activedescendant'),'quick-result-1');
    await screenshot(page,folder,'quick-switch.png');
    await search.press('Enter');
    await chat.getByRole('button',{name:'Restore overview'}).waitFor();
    assert.ok(await input.evaluate(el=>el===document.activeElement),'keyboard navigation can continue typing immediately');
    assert.equal(await input.inputValue(),draft);
    await input.press('Control+b');
    assert.ok(await sidebar.isVisible());
    assert.equal(await input.inputValue(),draft);
    await chat.getByRole('button',{name:'Turn timing'}).click();
    const timing=page.getByRole('dialog',{name:'Turn timing'});
    for(const phase of ['first_assistant_text','primary_turn_settled']){
      const point=current.timings!.find(row=>row.phase===phase)!;
      const row=timing.locator('.milestone').filter({hasText:phase==='first_assistant_text'?'First assistant text':'Primary turn settled'});
      assert.equal(await row.locator('span').last().textContent(),point.turn_ms+' ms');
    }
    await timing.evaluate(dialog=>Promise.all(dialog.getAnimations({subtree:true}).map(animation=>animation.finished)));
    await screenshot(page,folder,'turn-timing.png');
    await page.keyboard.press('Escape');
    assert.ok(await chat.locator('.turn-details').evaluate(dialog=>
      dialog.querySelector('header')!.getBoundingClientRect().bottom<=dialog.querySelector('.timing-body')!.getBoundingClientRect().top
    ),'closing the timing dialog keeps the header above the table throughout the fade');
    await timing.waitFor({state:'hidden'});
    const reply=log.locator('.assistant').last();
    await reply.hover();
    await reply.getByRole('button',{name:'Copy reply'}).click();
    await reply.getByRole('button',{name:'Copied'}).waitFor();
    assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),current.messages.findLast(item=>item.role==='assistant')!.text);
    await page.keyboard.press('Meta+k');await search.fill('requests');await search.press('Enter');
    const inspector=page.locator('#requests-content'),filter=inspector.getByRole('searchbox'),latest=inspector.locator('.request-latest');
    assert.ok(await filter.evaluate(el=>el===document.activeElement));
    await filter.fill('no matching request');await latest.click();
    assert.equal(await filter.inputValue(),'','Latest clears a search even before selecting a row');
    assert.equal(await latest.getAttribute('aria-pressed'),'true');
    await filter.fill('task selection');await filter.press('Enter');
    assert.equal(await latest.getAttribute('aria-pressed'),'false');
    await waitText(inspector.locator('.request-item[aria-pressed=true]'),'Task selection');
    await latest.click();
    assert.equal(await latest.getAttribute('aria-pressed'),'true');
    assert.equal(await filter.inputValue(),'');
    assert.equal(await inspector.locator('.request-item[aria-pressed=true]').getAttribute('data-id'),current.requests.at(-1)!.id);
    await inspector.getByRole('tab',{name:'Sent'}).press('ArrowRight');
    assert.ok(await inspector.locator('.request-response-view').isVisible());
    await page.getByRole('button',{name:'Back to overview'}).click();
    await page.setViewportSize({width:320,height:844});
    assert.ok(await inspector.locator('.request-list').evaluate(list=>{
      const {left,right}=list.getBoundingClientRect();
      const firstThree=Array.from(list.querySelectorAll('.request-item')).slice(0,3);
      return firstThree.length===3&&firstThree.every(row=>{
        const rect=row.getBoundingClientRect();
        return rect.left>=left+3&&rect.right<=right-3;
      });
    }),'the three latest requests fit inside the narrow panel');
    await page.setViewportSize({width:390,height:844});
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.getByRole('button',{name:'Quick switch'}).click();
    assert.ok(await quick.locator('.quick-scopes button').evaluateAll(items=>items.every(item=>
      item.scrollWidth<=item.clientWidth+1&&getComputedStyle(item).justifyContent==='center')));
    await search.fill('chat '+current.session);
    assert.equal(await quick.getByRole('option').count(),1,'active Session is searchable by ID');
    assert.equal(await quick.evaluate(dialog=>dialog.getAnimations().length),0);
    await page.keyboard.press('Escape');
    assert.equal(await input.inputValue(),draft);
    assert.ok(await chat.locator('.composer-row').evaluate(row=>row.clientHeight<=50&&row.scrollWidth<=row.clientWidth));
    await chat.locator('.activity-head').first().click();
    await chat.locator('.tool-head').first().click();
    const jump=chat.getByRole('button',{name:'Jump to latest'});
    await log.evaluate(element=>{element.scrollTop=0;});
    await jump.click();await jump.waitFor({state:'hidden'});
    assert.ok(await log.evaluate(el=>el.scrollHeight-el.scrollTop-el.clientHeight<2));
    await screenshot(page,folder,'conversation-mobile.png');
    await page.getByRole('button',{name:'Quick switch'}).click();
    await quick.getByRole('button',{name:'Map',exact:true}).click();
    await search.fill('Task map');
    let releaseBoard!:()=>void;
    const board=new Promise<void>(resolve=>{releaseBoard=resolve;});
    await page.route('**/api/missions',async route=>{await board;await route.continue();},{times:1});
    const create=page.getByRole('button',{name:'New mission',exact:true});
    try{
      await search.press('Enter');
      await page.waitForURL(url=>url.pathname==='/missions');
      await page.locator('#mission-page>.loading-preview').waitFor();
      assert.ok(await create.isHidden(),'a pending first read never offers an uninitialized mission form');
    }finally{releaseBoard();}
    await create.click();
    await page.getByLabel('Mission title',{exact:true}).waitFor();
    assert.deepEqual(errors,[]);
  } finally {await page.close();}
}
