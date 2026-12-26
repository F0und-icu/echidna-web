import assert from 'node:assert/strict';
import {chmod,readFile,stat,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {openDetails,screenshot,waitText} from './support.ts';

// The synthetic Provider uses the ordinary private launch path in a fresh
// disposable project. The public --demo listener never grants terminal input.
export async function terminalChecks(executablePath:string,binary:string,shots?:string){
  const server=(name:string)=>import(new URL('../../dist/server/'+name+'.js',import.meta.url).href);
  const [{startDemo,CHECK_TASK,demoEvents},{Archive},{Workbench},{application}]=await Promise.all(
    ['demo/project','storage/archive','workbench','http/routes'].map(server));
  let interruptBatch=false;
  const demo=await startDemo(binary,{events(wire:unknown,n:number){
    const events=demoEvents(wire,n);
    if(interruptBatch)for(const event of events)if(event.item?.name==='run_commands'){
      event.item.arguments=JSON.stringify({mode:'serial',commands:[
        {argv:['/bin/sh','-c','printf x >> once; yes x | head -c 1100000']},
        {argv:['/bin/sh','-c','printf yes > running; exec sleep 20']},
        {argv:['/bin/sh','-c','printf yes > unexpected']}
      ]});
    }
    return events;
  }});
  const originalHome=process.env.HOME;
  process.env.HOME=demo.root;
  const archive=new Archive(join(demo.root,'display','history.sqlite3'));
  const workbench=new Workbench(binary,demo.project,demo.config,archive);
  const app=application(workbench);
  const browser=await chromium.launch({executablePath});
  const origin=await app.listen({host:'127.0.0.1',port:0});
  const context=await browser.newContext({baseURL:origin,viewport:{width:1440,height:900}});
  const page=await context.newPage(),errors:string[]=[];
  page.setDefaultTimeout(12000);
  page.on('pageerror',error=>errors.push(error.message));
  const project=demo.project;
  const terminal=page.locator('#terminal-page'),cards=terminal.locator('.term-card'),console=terminal.locator('.term-console');
  const click=(text:string)=>terminal.getByRole('button',{name:text,exact:true}).click();
  const focus=()=>page.waitForSelector('.xterm-helper-textarea:focus',{state:'attached'});
  const chatReady=async()=>{
    for(let i=0;i<300;i++){
      if(workbench.runtime.ready&&!workbench.runtime.turnInProgress)return;
      await delay(100);
    }
    throw new Error('The isolated Chat did not return to its input boundary.');
  };
  const cmd=async(text:string)=>{await focus();await page.keyboard.insertText(text);await page.keyboard.press('Enter');};
  const enter=async()=>{
    await click('New terminal');
    await terminal.getByRole('textbox',{name:'Terminal name'}).fill('Notebook');
    await click('Create terminal');await focus();
  };
  const read=async(id:string,expected:string)=>{
    for(let i=0;i<120;i++){
      const content=await readFile(join(project,id),'utf8').catch(error=>{if(error.code!=='ENOENT')throw error;});
      if(content===expected)return;
      await delay(30);
    }
    throw new Error('Expected isolated terminal output in '+id);
  };
  try{
    await workbench.runtime.discover();
    await workbench.switch(null);
    await workbench.send(workbench.runtime.session,CHECK_TASK);
    await page.goto('/terminal'+app.launchFragment);
    await waitText(terminal.locator('.term-scope'),'2 of 2 free');
    assert.ok(!page.url().includes('inspector'));
    await screenshot(page,shots,'terminal-empty.png');
    await enter();
    await writeFile(join(project,'example.py'),'value = 37\nprint(value)\n');
    await cmd('python3 -m pdb example.py');
    await waitText(console.locator('.xterm-rows'),'(Pdb)');
    await cmd('next');
    await waitText(console.locator('.xterm-rows'),'print(value)');
    // Stop a real foreground batch while the user's independent Python
    // debugger remains paused. Only the middle member is in flight.
    await chatReady();
    interruptBatch=true;
    await workbench.send(workbench.runtime.session,CHECK_TASK);
    await read('running','yes');
    await workbench.stopTurn(workbench.runtime.session);
    await chatReady();
    await page.locator('[data-view="overview"]').click();
    await page.locator('[data-view="terminal"]').click();
    await cards.first().waitFor();
    assert.equal(await page.locator('.xterm-helper-textarea').count(),0);
    await click('Return');await focus();
    await cmd('p value');
    await waitText(console.locator('.xterm-rows'),'37');
    await cmd('!open("paused","w").write(str(value))');await read('paused','37');
    await screenshot(page,shots,'terminal-paused.png');
    await cmd('quit');
    await cmd('printf first > first');await read('first','first');
    await enter();await cmd('printf second > second');await read('second','second');
    assert.equal(await cards.count(),2);
    assert.equal(new Set(await cards.evaluateAll(items=>items.map(e=>(e as HTMLElement).dataset.id))).size,2);
    assert.equal(await terminal.getByRole('button',{name:'New terminal'}).isEnabled(),false);
    await page.keyboard.insertText('printf retained > draft');
    await cards.first().getByRole('button',{name:'Close'}).click();
    await screenshot(page,shots,'terminal-confirm.png');
    await click('Cancel');
    await console.locator('.xterm-screen').click();
    await page.keyboard.press('Enter');await read('draft','retained');
    await cmd(`sh -c 'trap "printf yes > answered; exit" INT; printf yes > listening; sleep 20'`);
    await read('listening','yes');await page.keyboard.press('Control+c');await read('answered','yes');
    await cmd('printf interrupted > foreground');await read('foreground','interrupted');
    await cmd(`sh -c 'trap "printf yes > viaButton; exit" INT; printf yes > armed; sleep 20'`);
    await read('armed','yes');await click('Interrupt');await read('viaButton','yes');
    await screenshot(page,shots,'terminal-live.png');
    await page.setViewportSize({width:390,height:844});
    await terminal.locator('.term-canvas').waitFor();
    await screenshot(page,shots,'terminal-mobile.png');
    assert.ok(await terminal.evaluate(el=>el.scrollWidth<=el.clientWidth));
    await page.setViewportSize({width:1440,height:900});
    await cmd('exit 7');
    await waitText(console.locator('.term-head'),'Exited · 7');
    await click('View record');
    await waitText(console.locator('.term-foot'),'Read only');
    assert.equal(await console.locator('.xterm-helper-textarea:focus').count(),0);
    await click('Start fresh');
    await waitText(terminal.locator('dialog'),'will not carry over');
    await click('Cancel');
    assert.equal(await cards.count(),2);
    // Model a visit the next day without waiting a day or changing host time.
    const ended=terminal.locator('.term-card:has([data-state=exited])');
    const observed=await ended.locator('time').getAttribute('datetime');
    await page.clock.setFixedTime(new Date(Date.now()+86400000));
    await page.reload();
    assert.equal(await ended.locator('time').getAttribute('datetime'),observed);
    assert.equal(await ended.getByRole('button',{name:'Return'}).count(),0);
    assert.equal(await terminal.locator('.xterm-helper-textarea').count(),0);
    await click('View record');
    await waitText(console.locator('.term-foot'),'Read only');
    assert.equal(await ended.locator('time').getAttribute('datetime'),observed);
    await screenshot(page,shots,'terminal-history.png');
    await page.clock.setFixedTime(new Date());
    const capabilities=page.locator('#capabilities-page');
    await page.locator('[data-view="capabilities"]').click();
    await capabilities.getByRole('button',{name:'Receipts'}).click();
    await waitText(terminal.locator('.term-counts'),'3 exited with 0');
    assert.equal(await terminal.locator('.term-counts strong').textContent(),'2 calls');
    const batch=terminal.locator('.term-call').first(),rows=batch.locator('.command-receipt');
    assert.equal(await rows.count(),3);
    await waitText(rows.nth(0),'Output truncated');
    await waitText(rows.nth(1),'Operation interrupted');
    await waitText(rows.nth(2),'Not started');
    assert.equal(await rows.nth(1).getAttribute('data-state'),'interrupted');
    assert.equal(await batch.locator('.term-member').nth(2).locator('.term-preview').count(),0);
    const timestamps=await rows.locator('time').allTextContents();
    await click('Refresh');
    await waitText(terminal.locator('.term-counts'),'3 exited with 0');
    assert.deepEqual(await rows.locator('time').allTextContents(),timestamps);
    assert.equal(await readFile(join(project,'once'),'utf8'),'x');
    await assert.rejects(stat(join(project,'unexpected')),{code:'ENOENT'});
    const preview=terminal.locator('.term-call').last().locator('.term-preview').first();
    await preview.locator('summary').click();
    await waitText(preview,'Release checks passed');
    await screenshot(page,shots,'command-receipts.png');
    await page.setViewportSize({width:390,height:844});
    await screenshot(page,shots,'command-receipts-mobile.png');
    assert.ok(await terminal.evaluate(el=>el.scrollWidth<=el.clientWidth));
    const control=join(project,'.echidna'),mode=(await stat(control)).mode;
    await chmod(control,0o777);
    try{
      await terminal.locator('.term-history .term-error').waitFor();
      assert.equal(await terminal.locator('.term-call,.receipt-evidence,.stream-text,.term-card').count(),0);
    }finally{await chmod(control,mode);}
    await page.setViewportSize({width:1440,height:900});
    await page.locator('[data-view="capabilities"]').click();
    await capabilities.locator('.cap-local').waitFor();
    await chmod(control,0o777);
    try{
      await capabilities.locator('.cap-error').waitFor();
      assert.equal(await capabilities.locator('.cap-local,.cap-body,.cap-evidence').count(),0);
      assert.ok(await capabilities.getByRole('button',{name:'Receipts'}).isHidden());
    }finally{await chmod(control,mode);}
    await page.locator('[data-view="conversation"]').click();
    const activity=page.locator('#conversation-content .chat-activity').first();
    await openDetails(activity,true);
    const tool=activity.locator('.tool-record').filter({hasText:'run_commands'}).first();
    await openDetails(tool,true);
    const child=tool.locator('.subcommand').first();
    await openDetails(child,true);
    await waitText(child.locator('.stream-text'),'Release checks passed');
    await child.locator('.receipt-evidence').waitFor();
    await child.evaluate(el=>el.closest('.tool-record')!.scrollIntoView({block:'center'}));
    await screenshot(page,shots,'command-in-chat.png');
    await chmod(control,0o777);
    try{
      await tool.locator('.command-unavailable').waitFor();
      assert.equal(await tool.locator('.command-name,.stream-text,.receipt-evidence,.frame-source,.batch-frames').count(),0);
      await openDetails(tool,false);
      await openDetails(tool,true);
      await waitText(tool,'no longer readable');
      assert.ok(!(await tool.textContent())!.includes('Release checks passed'));
    }finally{await chmod(control,mode);}
    assert.deepEqual(errors,[]);
  }catch(error){
    await screenshot(page,shots,'terminal-failure.png');
    throw error;
  }finally{
    await browser.close();
    if(originalHome===undefined)delete process.env.HOME;else process.env.HOME=originalHome;
    try{await app.close();await workbench.runtime.close();archive.close();}finally{await demo.close();}
  }
}
