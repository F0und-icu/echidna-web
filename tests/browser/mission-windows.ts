import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import type {Page} from 'playwright-core';
import {screenshot} from './support.ts';

type Fixture={
  windowLayout:{setVisible:(id:string,visible:boolean)=>void;setTitle:(id:string,title:string)=>void;reset:()=>void;refresh:()=>void;maximized:string|null};
  readerNode:HTMLElement;
  windowErrors:string[];
  ancestorEscapes:number;
};
const storage='echidna.mission.windows.browser-check';
const fixture=`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
  <link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/mission-windows.css">
  <style>body{display:block;overflow:auto}#window-test{width:min(1200px,calc(100% - 32px));margin:16px auto}
  .mission-window-grid{grid-template-columns:44fr 56fr}.mission-window:first-child{grid-column:auto}
  .fixture-content{padding:16px}.fixture-scroll{height:180px;overflow:auto;border:1px solid #ccc}</style></head>
  <body><main id="window-test"></main></body></html>`;

export async function missionWindowChecks(workspace:Page,folder?:string){
  const page=await workspace.context().newPage();
  try {
    const template=await readFile(new URL('../../public/index.html',import.meta.url),'utf8');
    const symbols=template.match(/<svg class="icon-sheet"[\s\S]+?<\/svg>/)![0];
    await page.setViewportSize({width:1672,height:941});
    await page.route('**/__mission-window-check',route=>route.fulfill({contentType:'text/html',body:fixture.replace('<body>','<body>'+symbols)}));
    await page.goto('/__mission-window-check');
    const previousOverview=await page.evaluate(()=>localStorage.getItem('echidna.workspace.layout.v1'));
    await page.evaluate(key=>{localStorage.removeItem(key+'.desktop');localStorage.removeItem(key+'.mobile');},storage);
    async function mount(){
      await page.evaluate(async key=>{
        const module='/assets/mission/windows.js';
        const {setupMissionWindows}=await import(module),target=window as unknown as Fixture;
        const map=document.createElement('div'),reader=document.createElement('div'),events=document.createElement('div');
        map.className=reader.className=events.className='fixture-content';
        map.textContent='Task map content stays mounted.';events.textContent='Coordination events stay mounted.';
        reader.innerHTML='<label>Session draft<textarea id="window-draft"></textarea></label><details open><summary>Tool output</summary>Preserved output</details><div class="fixture-scroll"><div style="height:1200px">Scrollable history</div></div>';
        target.readerNode=reader;target.windowErrors=[];target.ancestorEscapes=0;
        document.body.addEventListener('keydown',event=>{if(event.key==='Escape')target.ancestorEscapes++;});
        target.windowLayout=setupMissionWindows(document.querySelector('#window-test'),[
          {id:'map',title:'Task map',icon:'grid',element:map},
          {id:'reader',title:'Session reader',icon:'text',element:reader},
          {id:'events',title:'Events',icon:'requests',element:events,initiallyVisible:false},
        ],{storageKey:key,onError:(error:unknown)=>target.windowErrors.push(String(error))});
      },storage);
    }
    await mount();
    const map=page.locator('[data-mission-window=map]'),reader=page.locator('[data-mission-window=reader]');
    const rectangle=()=>reader.evaluate(element=>{const box=element.getBoundingClientRect(),origin=element.parentElement!.getBoundingClientRect();
      return {x:box.x-origin.x,y:box.y-origin.y,width:box.width,height:box.height};});
    const initial=await rectangle(),initialMap=await map.boundingBox();
    assert.equal(await page.locator('[data-mission-window=events]').isVisible(),false,'optional panels start hidden');
    await reader.getByRole('textbox',{name:'Session draft'}).fill('Keep this Session draft and its mounted history.');
    await reader.locator('.fixture-scroll').evaluate(el=>{el.scrollTop=117;});
    const title=(await reader.locator('h2').boundingBox())!;
    await page.mouse.move(title.x+20,title.y+title.height/2);await page.mouse.down();
    await page.mouse.move(title.x-20,title.y+title.height/2+26,{steps:5});
    await page.evaluate(()=>(window as unknown as Fixture).windowLayout.refresh());await page.mouse.up();
    const moved=await rectangle();
    assert.ok(Math.abs(moved.x-initial.x+40)<1&&Math.abs(moved.y-initial.y-26)<1,'the title bar moves its panel');
    assert.deepEqual(await map.boundingBox(),initialMap,'moving one panel preserves the other panel');
    const corner=reader.locator('.resize-panel[data-edge=se]');
    await corner.press('ArrowRight');await corner.press('ArrowDown');
    const resized=await rectangle();
    assert.ok(Math.abs(resized.width-moved.width-24)<1&&Math.abs(resized.height-moved.height-24)<1,'the corner supports keyboard resize');
    const west=(await reader.locator('.resize-panel[data-edge=w]').boundingBox())!;
    await page.mouse.move(west.x+2,west.y+west.height/2);await page.mouse.down();
    await page.mouse.move(west.x+26,west.y+west.height/2);await page.mouse.up();
    const edged=await rectangle();
    assert.ok(Math.abs(edged.x-resized.x-24)<1&&Math.abs(edged.width-resized.width+24)<1,'the west edge changes position and width together');
    await reader.getByRole('button',{name:'Move Session reader',exact:true}).press('ArrowDown');
    const arranged=await rectangle();assert.ok(Math.abs(arranged.y-edged.y-24)<1,'the move grip supports keyboard movement');
    const handle=(await reader.locator('h2').boundingBox())!;
    await page.mouse.move(handle.x+15,handle.y+10);await page.mouse.down();await page.mouse.move(handle.x+90,handle.y+60);
    await page.keyboard.press('Escape');await page.mouse.up();assert.deepEqual(await rectangle(),arranged,'Escape rolls back a pending drag');
    await reader.getByRole('button',{name:'Maximize Session reader',exact:true}).click();
    assert.equal(await map.isVisible(),false);
    assert.equal(await reader.getByRole('textbox',{name:'Session draft'}).inputValue(),'Keep this Session draft and its mounted history.');
    assert.equal(await page.evaluate(()=>(window as unknown as Fixture).readerNode===document.querySelector('[data-mission-window=reader] .fixture-content')),true);
    assert.equal(await reader.locator('details').evaluate(el=>(el as HTMLDetailsElement).open),true);
    assert.equal(await reader.locator('.fixture-scroll').evaluate(el=>el.scrollTop),117);
    await reader.getByRole('button',{name:'Restore Session reader',exact:true}).click();
    assert.deepEqual(await rectangle(),arranged,'restore retains the arranged rectangle');
    await page.evaluate(()=>(window as unknown as Fixture).windowLayout.setTitle('reader','Updated Session'));
    assert.ok(await reader.getByRole('button',{name:'Maximize Updated Session',exact:true}).isVisible());
    await page.evaluate(()=>(window as unknown as Fixture).windowLayout.setTitle('reader','Session reader'));
    await page.evaluate(()=>(window as unknown as Fixture).windowLayout.setVisible('events',true));
    await page.locator('[data-mission-window=events]').getByRole('button',{name:'Hide Events',exact:true}).click();
    assert.equal(await page.evaluate(()=>localStorage.getItem('echidna.workspace.layout.v1')),previousOverview,'Mission window preferences do not change Overview layout');
    await screenshot(page,folder,'mission-window-desktop.png');
    await page.reload();await mount();
    assert.deepEqual(await rectangle(),arranged,'desktop arrangement survives reload');
    assert.equal(await page.locator('[data-mission-window=events]').isVisible(),false);
    const host=page.locator('#window-test');
    await host.evaluate(el=>{el.style.width='570px';});
    await page.locator('.mission-windows.is-compact').waitFor();
    const narrowMap=(await map.boundingBox())!;
    assert.ok((await reader.boundingBox())!.y>=narrowMap.y+narrowMap.height,
      'a narrow workspace stacks the two windows even on a desktop viewport');
    await host.evaluate(el=>{el.style.removeProperty('width');});
    await page.locator('.mission-windows:not(.is-compact)').waitFor();
    assert.deepEqual(await rectangle(),arranged,'widening a workspace restores the desktop positions');
    await page.setViewportSize({width:390,height:844});
    await page.locator('.mission-windows.is-compact').waitFor();
    const mobileMap=(await map.boundingBox())!,mobileReader=(await reader.boundingBox())!;
    assert.ok(mobileReader.y>=mobileMap.y+mobileMap.height,'narrow screens use a readable single column');
    assert.ok(mobileReader.x>=0&&mobileReader.x+mobileReader.width<=390);
    assert.equal(await reader.getByRole('button',{name:'Move Session reader',exact:true}).isVisible(),false);
    assert.equal(await corner.isVisible(),false);
    await map.getByRole('button',{name:'Hide Task map',exact:true}).click();
    await page.setViewportSize({width:1672,height:941});
    await page.locator('.mission-windows:not(.is-compact)').waitFor();
    assert.ok(await map.isVisible(),'mobile visibility does not change desktop visibility');
    assert.deepEqual(await rectangle(),arranged,'mobile layout never overwrites desktop coordinates');
    await page.setViewportSize({width:390,height:844});await page.locator('.mission-windows.is-compact').waitFor();
    assert.equal(await map.isVisible(),false,'mobile visibility is restored independently');
    await reader.getByRole('button',{name:'Maximize Session reader',exact:true}).click();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await screenshot(page,folder,'mission-window-mobile.png');
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(()=>(window as unknown as Fixture).windowLayout.maximized),null);
    assert.equal(await page.evaluate(()=>(window as unknown as Fixture).ancestorEscapes),0,'restoring a window does not also trigger parent Escape navigation');
    await page.evaluate(()=>(window as unknown as Fixture).windowLayout.reset());assert.ok(await map.isVisible());
    await page.setViewportSize({width:1672,height:941});await page.locator('.mission-windows:not(.is-compact)').waitFor();
    assert.deepEqual(await rectangle(),arranged,'resetting mobile leaves desktop arrangement intact');
    await page.evaluate(()=>(window as unknown as Fixture).windowLayout.reset());assert.deepEqual(await rectangle(),initial);
    assert.deepEqual(await page.evaluate(()=>(window as unknown as Fixture).windowErrors),[]);
  } catch(error){await screenshot(page,folder,'mission-window-failure.png');throw error;}
  finally {
    await page.evaluate(key=>{localStorage.removeItem(key+'.desktop');localStorage.removeItem(key+'.mobile');},storage);
    await page.close();
  }
}
