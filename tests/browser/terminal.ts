import assert from 'node:assert/strict';
import {chmod,readFile,stat,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {openDetails,screenshot,waitText} from './support.ts';

// Only the Provider is scripted. Native tools own a real Python debugger across turns.
export async function terminalChecks(executablePath:string,binary:string,shots?:string){
  const server=(name:string)=>import(new URL('../../dist/server/'+name+'.js',import.meta.url).href);
  const [{startDemo,CHECK_TASK,demoEvents},{Archive},{Workbench},{application},{ChatSessions}]=await Promise.all(
    ['demo/project','storage/archive','workbench','http/routes','chat-sessions'].map(server));
  let interruptBatch=false;
  let id='',pid=0,offset=0,companion='',peerOffset=0;
  type Step=[string,object];
  let steps:Step[]|undefined,previous='',lastTool='',issue:unknown;
  const observations:string[]=[];
  const demo=await startDemo(binary,{events(wire:{tools?:{name:string}[];input:{call_id?:string;output:string}[]},n:number){
    if(steps&&wire.tools?.length)try{
      if(previous){
        const result=JSON.parse(wire.input.findLast(item=>item.call_id===previous)!.output);
        assert.equal(result.status,'succeeded',JSON.stringify(result));
        const output=result.output;
        if(lastTool==='start_pty'){
          assert.equal(id,'','the debugger is launched once');
          id=output.pty_session_id;pid=output.pid;
          companion=output.companion_id;
          assert.ok(id&&pid>0);
        }else if(lastTool==='list_ptys'){
          assert.deepEqual(output.terminals.map((t:{pty_session_id:string;pid:number})=>[t.pty_session_id,t.pid]),[[id,pid]]);
        }else if(lastTool==='poll_pty'&&output.pty_session_id===companion){
          assert.equal(output.companion.parent,id);
          assert.equal(output.output.offset,peerOffset);
          peerOffset=output.output.next_offset;
        }else if(lastTool==='poll_pty'){
          assert.equal(output.output.offset,offset);
          offset=output.output.next_offset;
          observations.push(output.output.data);
        }
      }
      const done={type:'response.completed',response:{id:'pdb-'+n,usage:{input_tokens:240,output_tokens:24}}};
      if(!steps.length){
        previous='';steps=undefined;
        return [{type:'response.output_text.delta',delta:'Debugger observation recorded.'},done];
      }
      const [name,args]=steps.shift()!;
      assert.ok(wire.tools.some(tool=>tool.name===name),name+' must be discovered before use');
      previous='pdb-call-'+n;lastTool=name;
      const argsForHandle=name==='poll_pty'?{pty_session_id:id,offset,wait_ms:2000,...args}:name==='input_pty'?{pty_session_id:id,...args}:args;
      return [{type:'response.output_item.done',item:{type:'function_call',call_id:previous,name,arguments:JSON.stringify(argsForHandle)}},done];
    }catch(error){issue=error;throw error;}
    const events=demoEvents(wire,n);
    if(interruptBatch)for(const event of events)if(event.item?.name==='run_commands'){
      event.item.arguments=JSON.stringify({mode:'serial',commands:[
        {argv:['/bin/sh','-c','printf x >> once; yes x | head -c 1100000'],resources:[{kind:'output',path:'once'}]},
        {argv:['/bin/sh','-c','printf yes > running; exec sleep 20'],resources:[{kind:'output',path:'running'}]},
        {argv:['/bin/sh','-c','printf yes > unexpected'],resources:[{kind:'output',path:'unexpected'}]}
      ]});
    }
    return events;
  }});
  const originalHome=process.env.HOME;
  process.env.HOME=demo.root;
  const archive=new Archive(join(demo.root,'display','history.sqlite3'));
  const workbench=new Workbench(binary,demo.project,demo.config,archive);
  const chats=new ChatSessions(workbench),app=application(workbench,chats);
  const browser=await chromium.launch({executablePath});
  const origin=await app.listen({host:'127.0.0.1',port:0});
  const context=await browser.newContext({baseURL:origin,viewport:{width:1440,height:900}});
  const page=await context.newPage(),errors:string[]=[];
  page.setDefaultTimeout(12000);
  page.on('pageerror',error=>errors.push(error.message));
  const project=demo.project;
  const terminal=page.locator('#terminal-page'),cards=terminal.locator('.term-card'),console=terminal.locator('.term-console');
  const click=(text:string)=>terminal.getByRole('button',{name:text,exact:true}).click();
  const measured=()=>console.evaluate(async el=>{
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const grid=el.querySelector('.xterm-screen')!.getBoundingClientRect();
    const canvas=el.querySelector('.term-canvas')!.getBoundingClientRect();
    const foot=el.querySelector('.term-foot')!.getBoundingClientRect();
    return {width:grid.width,fits:grid.right<=canvas.right&&grid.bottom<=foot.top};
  });
  const chatReady=async()=>{
    for(let i=0;i<300;i++){
      if(issue)throw issue;
      if(workbench.runtime.ready&&!workbench.runtime.turnInProgress)return;
      await delay(100);
    }
    throw new Error('The isolated Chat did not return to its input boundary.');
  };
  const debug=async(text:string,...calls:Step[])=>{
    steps=[['tool_search',{query:'pty'}],...calls];
    await workbench.send(workbench.runtime.session,text);
    await chatReady();
    assert.equal(steps,undefined);
    assert.equal(workbench.runtime.lastTurn,'completed');
  };
  const send=(input:string):Step=>['input_pty',{input:input+'\n'}];
  const list:Step=['list_ptys',{}],poll:Step=['poll_pty',{}];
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
    await workbench.newChat();
    const session=workbench.runtime.session;
    await workbench.send(session,CHECK_TASK);
    await chatReady();
    await page.goto('/terminal');
    await waitText(terminal.locator('.term-empty'),'No Agent terminals');
    await waitText(console.locator('.term-head'),session);
    assert.equal(await terminal.getByRole('button',{name:'New terminal'}).count(),0);
    await screenshot(page,shots,'terminal-empty.png');
    await writeFile(join(project,'example.py'),'value = 37\nprint(value)\n');
    await debug('Start the Python debugger and inspect its prompt.',
      ['start_pty',{argv:['python3','-u','-m','pdb','example.py'],resources:[{kind:'output',path:'example.py'}]}],poll);
    const screen=console.locator('.xterm-screen');
    await waitText(screen,'(Pdb)');
    await waitText(console.locator('.term-head'),'PID '+pid);
    await waitText(console.locator('.term-foot'),'Agent controlled · Read only');
    assert.equal(await cards.count(),1);
    await debug('Step once, set a breakpoint and keep the local variable.',list,send('break 2'),send('next'),send('!value += 5'),poll);
    await waitText(screen,'print(value)');
    await waitText(screen,'Breakpoint 1');
    await screen.click();
    await page.keyboard.type('!value = 99');
    await page.keyboard.press('Enter');
    assert.equal(await terminal.getByRole('button',{name:/interrupt|close|return|create terminal/i}).count(),0);
    await screenshot(page,shots,'terminal-paused.png');

    // Another Chat may run in the foreground without taking over this PTY.
    await chats.switch(null,false);
    await waitText(console.locator('.term-head'),chats.current.runtime.session);
    assert.equal(await cards.count(),0);
    assert.equal(await terminal.locator('.xterm').count(),0);
    assert.equal((await page.request.get('/api/agent-terminals',{params:{session}})).status(),409);
    await chats.switch(session,false);
    await waitText(screen,'(Pdb)');
    await page.reload();
    await waitText(screen,'(Pdb)');
    await page.locator('[data-view="overview"]').click();
    await page.locator('[data-view="terminal"]').click();
    await waitText(console.locator('.term-head'),'PID '+pid);

    // Stop the wait on this exact debugger, then use the same PID and variable.
    offset=workbench.runtime.terminals.get(id).entry.bytes;
    steps=[['tool_search',{query:'pty'}],['poll_pty',{wait_ms:5000}]];
    await workbench.send(session,'Wait for more debugger output.');
    const waiting=()=>workbench.state().messages.some((row:{stage:string;call_id:string})=>
      row.stage==='started'&&row.call_id===previous&&lastTool==='poll_pty');
    for(let i=0;i<300&&!waiting();i++)await delay(10);
    assert.ok(waiting());
    await workbench.stopTurn(session);
    await chatReady();
    assert.equal(workbench.runtime.lastTurn,'cancelled');
    assert.equal(workbench.runtime.session,session);
    assert.equal(workbench.runtime.lastToolResult.call,previous);
    assert.equal(workbench.runtime.lastToolResult.status,'succeeded');
    previous='';steps=undefined;

    // Interrupt an ordinary batch disjoint from this paused debugger.
    interruptBatch=true;
    await workbench.send(session,CHECK_TASK);
    await read('running','yes');
    await workbench.stopTurn(session);
    await chatReady();
    await debug('Find the existing debugger and verify both pieces of state.',list,send('break'),send('!print("retained", value)'),poll);
    await waitText(screen,'retained 42');
    await debug('Read the remaining debugger output.',list,poll);
    assert.match(observations.join(''),/retained 42/);
    assert.ok(!(await screen.textContent())!.includes('value = 99'));
    assert.equal(await cards.first().getAttribute('data-id'),id);
    await screenshot(page,shots,'terminal-live.png');
    const normal=await measured();assert.ok(normal.fits);
    await click('Expand terminal');
    assert.ok((await measured()).width>normal.width);
    await click('Restore layout');
    assert.deepEqual(await measured(),normal);
    for(const width of [390,320]){
      await page.setViewportSize({width,height:844});
      assert.ok((await measured()).fits);
      await screenshot(page,shots,'terminal-'+width+'.png');
      assert.ok(await terminal.evaluate(el=>el.scrollWidth<=el.clientWidth));
    }
    await page.setViewportSize({width:1440,height:900});
    await debug('Print several pages of debugger output.',list,send('!print("scrollback\\n"*140,"LATEST-ROW")'),poll);
    await waitText(screen,'LATEST-ROW');
    await screen.hover();await page.mouse.wheel(0,-800);
    await console.getByRole('button',{name:'Latest output'}).waitFor();
    await click('Latest output');
    await waitText(screen,'LATEST-ROW');
    await console.getByRole('button',{name:'Latest output'}).waitFor({state:'hidden'});
    await debug('Exit the same debugger.',list,send('quit'),poll);
    await waitText(console.locator('.term-head'),'Exited · 0');
    await debug('Record the final exit and output.',poll);
    const ended=terminal.locator('.term-card:has([data-state=completed])');
    const observed=await ended.locator('time').getAttribute('datetime');
    await page.clock.setFixedTime(new Date(Date.now()+86400000));
    await page.reload();
    assert.equal(await ended.locator('time').getAttribute('datetime'),observed);
    await waitText(console.locator('.term-foot'),'Read only');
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
    interruptBatch=false;
    await workbench.send(workbench.runtime.session,CHECK_TASK);
    await chatReady();
    await waitText(terminal.locator('.term-counts strong'),'3 calls');
    assert.equal(await terminal.locator('.term-call').count(),3,'the finished turn updates an open history without Refresh');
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
    const activity=page.locator('#conversation-content .chat-activity').filter({hasText:'run_commands'}).first();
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
    // A script can request a second Agent PTY without opening a desktop shell.
    await page.locator('[data-view="terminal"]').click();
    await click('Agent terminals');
    await waitText(console.locator('.term-head'),'Exited · 0');
    id='';offset=0;
    const script='stty -echo; "$ECHIDNA_BIN" terminal -- sh -c \'stty -echo; echo CHILD-READY; read line; echo child-done-$line\' || exit 7; echo PARENT-READY; read line; echo parent-done-$line';
    await debug('Start a script with a linked terminal.', ['start_pty',{argv:['sh','-c',script],script_terminal:true}],poll);
    assert.ok(companion&&companion!==id);
    const side=terminal.locator('.term-console:has-text("CHILD-READY")');
    await waitText(console,'PARENT-READY');
    await side.waitFor();
    assert.equal(await console.count(),2);
    assert.equal(await console.filter({hasText:'PARENT-READY'}).filter({hasText:'CHILD-READY'}).count(),0);
    await ended.click();
    await console.nth(1).waitFor({state:'detached'});
    await waitText(console.locator('.term-head'),'Exited · 0');
    await cards.locator('code').filter({hasText:id.slice(-9)}).click();
    await side.waitFor();
    await click('Split view');
    await console.nth(1).waitFor({state:'detached'});
    await click('Split view');
    await side.waitFor();
    await page.locator('[data-view="capabilities"]').click();
    await capabilities.getByRole('button',{name:'Runtime',exact:true}).click();
    const resources=capabilities.locator('.cap-runtime');
    await waitText(resources,'Context selection · On');
    await waitText(resources,'PID '+pid);
    await waitText(resources,'Linked to '+id.slice(-9));
    assert.ok(!(await resources.textContent())!.includes('CHILD-READY'));
    assert.equal(await resources.locator('.cap-badge').filter({hasText:'Running'}).count(),2);
    await screenshot(page,shots,'session-resources.png');
    await resources.getByRole('button',{name:'View terminals'}).click();
    await side.waitFor();
    await page.setViewportSize({width:1700,height:920});
    await screenshot(page,shots,'script-pair.png');
    for(const width of [390,320]){
      await page.setViewportSize({width,height:844});
      await screenshot(page,shots,'script-pair-'+width+'.png');
      assert.ok(await terminal.evaluate(el=>el.scrollWidth<=el.clientWidth));
      assert.ok(await console.evaluateAll(rows=>rows[0].getBoundingClientRect().bottom<=rows[1].getBoundingClientRect().top));
    }
    await page.setViewportSize({width:1440,height:900});
    await page.locator('[data-view="conversation"]').click();
    const contextSwitch=page.getByRole('switch',{name:'Context selection'});
    await contextSwitch.waitFor();
    for(const width of [320,390,1440]){
      await page.setViewportSize({width,height:900});
      assert.ok(await contextSwitch.evaluate(button=>{
        const field=button.previousElementSibling!,state=button.querySelector('.context-state')!;
        return field.id==='message-text'&&field.getBoundingClientRect().right<=button.getBoundingClientRect().left&&
          state.clientWidth>0&&button.scrollWidth<=button.clientWidth;
      }),'The switch fits beside the draft at '+width);
    }
    assert.equal(await contextSwitch.getAttribute('aria-checked'),'true');
    await contextSwitch.click();
    await waitText(contextSwitch,'Off');
    await page.locator('.context-switch[aria-checked=false]:enabled').waitFor();
    assert.equal(workbench.state().taskSelection,false);
    await debug('Use the companion handle only.', ['input_pty',{pty_session_id:companion,input:'green\n'}],
      ['poll_pty',{pty_session_id:companion,offset:peerOffset}]);
    await contextSwitch.click();
    await page.locator('.context-switch[aria-checked=true]:enabled').waitFor();
    assert.equal(workbench.state().taskSelection,true);
    await page.locator('[data-view="terminal"]').click();
    await waitText(side,'child-done-green');
    await waitText(console.filter({hasText:'PARENT-READY'}),'Running');
    await debug('Finish the original script.', send('blue'),poll);
    await waitText(console,'parent-done-blue');
    await waitText(cards.filter({hasText:'Linked to'}),'Exited · 0');
    assert.equal(workbench.runtime.session,session);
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
