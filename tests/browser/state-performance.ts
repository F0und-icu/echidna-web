import assert from 'node:assert/strict';
import type {Page} from 'playwright-core';
import type {Message} from '../../shared/conversation.js';
import {ready,state} from './support.ts';

type Renderer=typeof import('../../src/conversation/timeline.js');
type Source=typeof import('../../src/conversation/source.js');

async function streamingDomChecks(page:Page) {
  const result=await page.evaluate(async ({rendererPath,sourcePath})=>{
    const {createConversationRenderer}:Renderer=await import(rendererPath);
    const {ConversationSource}:Source=await import(sourcePath);
    const transcript=document.createElement('div');
    transcript.style.cssText='position:fixed;inset:20px;overflow:auto;visibility:hidden';
    document.body.append(transcript);
    const observer=new MutationObserver(()=>{});
    try {
      const source=new ConversationSource(),render=createConversationRenderer(transcript,{onError:error=>{throw error;}});
      const history:Message[]=Array.from({length:1000},(_,index)=>({role:index%2?'assistant':'user',
        text:`## Saved ${index}\n\nA **verified** paragraph with \`code\`.\n\n- First\n- Second`,time:null,state:null}));
      const view={session:'streaming-dom',connected:true,ready:false,switched:false};
      render(source.apply({messages:history,conversation:{id:'fixture',start:0,stable:history.length,total:history.length}}),{...view,switched:true});
      const rows=[...transcript.children],bodies=rows.map(row=>row.querySelector('.message-body')!);
      const markdown=bodies.map(body=>body.firstElementChild);
      for(const body of bodies)observer.observe(body,{subtree:true,childList:true,characterData:true,attributes:true});
      const durations:number[]=[];
      let prefixRetained=true;
      for(let step=1;step<=20;step++) {
        const start=performance.now();
        const messages=source.apply({messages:[{role:'assistant',text:`## Streaming\n\n${'new output '.repeat(step)}`,time:'2026-11-30T00:00:00Z',state:'draft'}],
          conversation:{id:'fixture',start:history.length,stable:history.length,total:history.length+1}});
        prefixRetained&&=history.every((message,index)=>message===messages[index]);
        render(messages,view);
        durations.push(performance.now()-start);
      }
      return {prefixRetained,rowsRetained:rows.every((row,index)=>row===transcript.children[index]),
        markdownRetained:markdown.every((node,index)=>node===bodies[index].firstElementChild),
        oldBodyMutations:observer.takeRecords().length,rows:rows.length,updates:durations.length,
        final:transcript.lastElementChild!.querySelector('.message-body')!.textContent,
        p50RenderMs:durations.sort((a,b)=>a-b)[Math.floor(durations.length/2)]};
    } finally {observer.disconnect();transcript.remove();}
  },{rendererPath:'/assets/conversation/timeline.js',sourcePath:'/assets/conversation/source.js'});
  assert.ok(result.prefixRetained&&result.rowsRetained&&result.markdownRetained,'streaming deltas retain saved message objects, rows and Markdown nodes');
  assert.equal(result.oldBodyMutations,0,'streaming never rebuilds or reparses saved Markdown bodies');
  assert.match(result.final!,new RegExp('new output '.repeat(20).trim()));
  console.log('Conversation browser fixture: '+JSON.stringify(result));
}

export async function statePerformanceChecks(page:Page) {
  await ready(page);
  assert.ok(await page.locator('#mission-page').isHidden());
  const complete=await state(page);
  const [response]=await Promise.all([
    page.waitForResponse(response=>new URL(response.url()).pathname==='/api/state'),
    page.evaluate(()=>window.dispatchEvent(new Event('online'))),
  ]);
  assert.equal(new URL(response.url()).searchParams.get('messages'),'delta');
  const update=await response.json();
  assert.equal(update.conversation.total,complete.messages.length);
  assert.ok(update.messages.length<complete.messages.length,'ordinary refresh retains the already displayed history');
  assert.equal(new URL(response.url()).searchParams.get('reports'),complete.reportRevision);
  assert.equal(update.reportRevision,complete.reportRevision);
  assert.ok(update.reportsUnchanged);
  assert.ok(!('requests' in update)&&!('usage' in update)&&!('mediaUsage' in update));
  assert.equal(await page.locator('#requests-content .request-item').count(),complete.requests.length,
    'the browser retains the verified request list across a report delta');
  await streamingDomChecks(page);

  const requests:string[]=[];
  const observe=(request:import('playwright-core').Request)=>requests.push(new URL(request.url()).pathname);
  page.on('request',observe);
  try {
    const [sidebar]=await Promise.all([
      page.waitForResponse(response=>new URL(response.url()).pathname==='/api/missions/sidebar'),
      page.evaluate(()=>document.dispatchEvent(new Event('workspace-page-change'))),
    ]);
    assert.ok(sidebar.ok());
    assert.equal(requests.filter(path=>path==='/api/missions').length,0,'a hidden Command Map refreshes its sidebar without fetching its board');
    await page.evaluate(()=>{
      Object.defineProperty(document,'hidden',{configurable:true,value:true});
      document.dispatchEvent(new Event('visibilitychange'));
    });
    requests.length=0;
    await page.evaluate(()=>{
      window.dispatchEvent(new Event('online'));
      document.dispatchEvent(new Event('workspace-page-change'));
    });
    await page.waitForTimeout(100);
    assert.equal(requests.filter(path=>['/api/state','/api/missions','/api/missions/sidebar'].includes(path)).length,0,
      'a hidden browser tab does not start background state reads');
    await Promise.all([
      page.waitForResponse(response=>new URL(response.url()).pathname==='/api/state'),
      page.waitForResponse(response=>new URL(response.url()).pathname==='/api/missions/sidebar'),
      page.evaluate(()=>{
        Reflect.deleteProperty(document,'hidden');
        document.dispatchEvent(new Event('visibilitychange'));
      }),
    ]);
  } finally {
    await page.evaluate(()=>{Reflect.deleteProperty(document,'hidden');});
    page.off('request',observe);
  }
}
