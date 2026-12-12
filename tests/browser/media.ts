import assert from 'node:assert/strict';
import type {Page} from 'playwright-core';
import {screenshot} from './support.ts';

export async function mediaChecks(page:Page,screenshots?:string) {
  const png=Buffer.from(await page.evaluate(()=>{
    const canvas=document.createElement('canvas');canvas.width=480;canvas.height=180;
    const context=canvas.getContext('2d')!;context.fillStyle='#dce7d5';context.fillRect(0,0,480,180);
    context.fillStyle='#687f5b';context.beginPath();context.arc(110,90,45,0,Math.PI*2);context.fill();
    context.fillStyle='#33412d';context.font='22px sans-serif';context.fillText('Offline media fixture',185,95);
    return canvas.toDataURL('image/png').split(',')[1];
  }),'base64');
  const wav=Buffer.alloc(44+16000*2);wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(8000,24);wav.writeUInt32LE(16000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(wav.length-44,40);
  await page.route('**/media-browser-*',route=>route.fulfill({status:200,contentType:route.request().url().includes('audio')?'audio/wav':'image/png',body:route.request().url().includes('audio')?wav:png}));
  let release!:()=>void,reads=0;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  await page.route('https://media.example.test/picture.png',async route=>{
    await gate;
    if(++reads===1)await route.fulfill({status:503});
    else await route.fulfill({status:200,contentType:'image/png',body:png});
  });
  const generation=await page.evaluate(async({path,imageBytes})=>{
    const {createConversationRenderer,transcriptStage}=await import(path);
    const log=document.createElement('section');log.id='media-browser-test';log.className='conversation-log';
    log.style.cssText='position:fixed;inset:12px;z-index:1000;background:#faf9f5;padding:16px;overflow:auto;box-sizing:border-box';
    document.querySelector('.conversation-log')!.before(log);
    const image={artifact_id:'picture',media_type:'image/png',size_bytes:imageBytes,blob_id:'a'.repeat(64),name:'Generated image'},audio={artifact_id:'audio',media_type:'audio/wav',size_bytes:32044,blob_id:'b'.repeat(64),name:'Generated speech'};
    const messages=[{role:'user',text:'![Remote](https://media.example.test/picture.png)\n\n![Local](result.png)\n\n![Artifact](artifact:picture)\n\n![Unsafe](javascript:alert(1))',time:null,state:null,image_artifact:'picture'},
      {role:'tool',name:'generate_image',call_id:'one',stage:'recorded',state:'succeeded',time:null,text:'{}',media:[image]},
      {role:'tool',name:'generate_speech',call_id:'two',stage:'recorded',state:'succeeded',time:null,text:'{}',media:[audio]},
      {role:'assistant',text:'Finished. ![Result](result.png)',time:'2026-12-04T00:00:00Z',state:null}];
    const render=createConversationRenderer(log,{onError:(error:Error)=>{throw error;},mediaSource:(source:string)=>source.includes('audio')?'/media-browser-audio.wav':'/media-browser-image.png'});
    const state={session:'media-fixture',switched:false,ready:true,connected:true};
    const started={...messages[1],stage:'started',state:'started',media:undefined};
    render([started],{...state,ready:false});
    const pending=log.querySelector('.image-generation')?.textContent;
    render([started],{...state,connected:false,ready:false});
    const disconnected=log.querySelectorAll('.image-generation').length;
    render([started,{...started,stage:'recorded',state:'failed'}],{...state,ready:false});
    const failed=log.querySelectorAll('.image-generation').length;
    // A tall decoded image grows beyond the placeholder. Follow it only for readers at the end.
    const reader=document.createElement('div');reader.className='conversation-log';
    const stage=transcriptStage(reader);
    stage.style.cssText='position:fixed;top:0;left:0;width:310px;height:230px';
    document.body.append(stage);
    const portrait=URL.createObjectURL(new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="240" height="520"/>'],{type:'image/svg+xml'}));
    const show=createConversationRenderer(reader,{onError:(error:Error)=>{throw error;},mediaSource:()=>portrait});
    const offsets=[];
    for(const follow of [true,false]){
      const intro={role:'user',text:'Read the illustration.\n'.repeat(18),time:null,state:null};
      show([intro,started],{...state,switched:true,ready:false});
      show([intro,started,messages[1]],state);
      if(!follow)reader.scrollTop=0;
      await new Promise<void>(resolve=>reader.addEventListener('image-preview-resize',()=>requestAnimationFrame(()=>resolve()),{once:true}));
      offsets.push(follow?reader.scrollHeight-reader.clientHeight-reader.scrollTop:reader.scrollTop);
    }
    stage.remove();URL.revokeObjectURL(portrait);
    render(messages,state);
    log.scrollTop=0;Object.assign(log,{render,messages,state});
    return {pending,disconnected,failed,offsets};
  },{path:'/assets/conversation/timeline.js',imageBytes:png.length});
  const log=page.locator('#media-browser-test');
  try {
    assert.deepEqual(generation,{pending:'Generating image…',disconnected:0,failed:0,offsets:[0,0]});
    const frame=log.locator('.image-preview').filter({has:page.getByAltText('Remote')});
    await frame.locator('.image-status').filter({hasText:'Loading image'}).waitFor();
    assert.ok((await frame.boundingBox())!.height>90,'lazy preview reserves space');
    await screenshot(page,screenshots,'image-loading-'+(page.viewportSize()!.width<680?'mobile':'desktop')+'.png');
    release();
    await frame.getByRole('button',{name:'Retry image: Remote'}).click();
    await page.waitForFunction(()=>document.querySelector('#media-browser-test img[alt=Remote]')!.closest('.image-preview')!.getAttribute('data-state')==='ready');
    assert.equal(reads,2,'only an explicit retry requests the failed image again');
    await log.locator('.media-result img').waitFor({state:'visible'});
    await page.waitForFunction(()=>[...document.querySelectorAll<HTMLImageElement>('#media-browser-test img')].every(image=>image.complete&&image.naturalWidth===480));
    assert.equal(await log.locator('img[alt="Artifact"]').count(),1,'artifact Markdown uses the scoped media resolver');
    assert.equal(await log.locator('.chat-entry.user .chat-media-card .media-download').count(),1,'restored artifact-only messages have the same downloadable card');
    assert.equal(await log.locator('.chat-entry.user .chat-media-card small').count(),0,'restored references do not invent byte counts');
    assert.equal(await log.locator('img[alt="Unsafe"]').count(),0,'unsupported protocols remain literal');
    assert.equal(await log.locator('.chat-activity[open]').count(),0,'generated images and audio remain visible without expanding activity');
    assert.equal(await log.locator('.media-result').count(),2);
    const result=await log.getByAltText('Result',{exact:true}).elementHandle();
    const audio=log.locator('audio');await audio.evaluate(async(audio:HTMLAudioElement)=>{audio.muted=true;await audio.play();});
    await page.waitForFunction(()=>document.querySelector<HTMLAudioElement>('#media-browser-test audio')!.currentTime>.1);
    const before=await audio.evaluate((audio:HTMLAudioElement)=>{(window as unknown as {mediaPlaying:HTMLAudioElement}).mediaPlaying=audio;return audio.currentTime;});
    await page.evaluate(()=>{
      const log=document.querySelector('#media-browser-test') as HTMLElement&{render:(messages:unknown[],state:unknown)=>void;messages:{text:string}[];state:unknown};
      log.messages=structuredClone(log.messages);log.messages.at(-1)!.text+=' More text.';log.render(log.messages,log.state);
    });
    assert.ok(await result!.evaluate(image=>image.isConnected),'a new text delta preserves the decoded inline image');
    assert.equal(await audio.evaluate(audio=>audio===(window as unknown as {mediaPlaying:HTMLAudioElement}).mediaPlaying),true,'polling and text deltas keep the audio node');
    assert.ok(await audio.evaluate((audio:HTMLAudioElement)=>audio.currentTime)>=before,'playback is not reset');
    await audio.evaluate(audio=>audio.dispatchEvent(new Event('error')));
    await log.locator('.media-result img').evaluate(image=>image.dispatchEvent(new Event('error')));
    assert.equal(await log.locator('.media-result .media-download').count(),2,'failed previews retain original download links');
    assert.ok(await log.evaluate(log=>log.scrollWidth<=log.clientWidth+1),'media respects the available conversation width');
    await log.evaluate(log=>{log.scrollTop=0;});
    await screenshot(page,screenshots,'media-'+(page.viewportSize()!.width<680?'mobile':'desktop')+'.png');
  } finally {release();await page.evaluate(()=>document.querySelector('#media-browser-test')?.remove());await page.unroute('**/media-browser-*');await page.unroute('https://media.example.test/picture.png');}
}
