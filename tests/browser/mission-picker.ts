import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import type {Page} from 'playwright-core';
import type {SessionStatus} from '../../shared/workbench.js';
import {screenshot} from './support.ts';

type Worker={id:string;name:string;commander:boolean;session:string|null;sessions:string[];sessionStates:Record<string,SessionStatus>;connected:boolean;ready:boolean;activity:string};
type Fixture={
  picker:{button:HTMLButtonElement;update:(workers:Worker[],workerId:string,session:string|null)=>void;close:()=>void};
  workers:Worker[];selected:{workerId:string;session:string|null};selections:number;escapes:number;
  retained:Element|null;
};

export async function missionPickerChecks(workspace:Page,folder?:string){
  const page=await workspace.context().newPage();
  try{
    const template=await readFile(new URL('../../public/index.html',import.meta.url),'utf8');
    const symbols=template.match(/<svg class="icon-sheet"[\s\S]+?<\/svg>/)![0];
    await page.route('**/__mission-picker-check',route=>route.fulfill({contentType:'text/html',body:`<!doctype html><html><head>
      <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/mission-picker.css">
      <style>body{display:block;padding:30px;background:#f5f6ed}main{max-width:700px}h1{font:24px Georgia}#anchor{display:flex}</style>
      </head><body>${symbols}<main id="picker-test"><h1>Command Map · Sessions</h1><div id="anchor"></div><div id="other-anchor"></div></main></body></html>`}));
    await page.setViewportSize({width:1000,height:820});await page.goto('/__mission-picker-check');
    await page.evaluate(async()=>{
      const module='/assets/mission/session-picker.js',target=window as unknown as Fixture;
      const {setupMissionSessionPicker}=await import(module);
      target.workers=[
        {id:'main',name:'Mission commander',commander:true,session:'main-18',sessions:Array.from({length:18},(_,i)=>'main-'+(i+1)),
          sessionStates:Object.fromEntries(Array.from({length:18},(_,i)=>['main-'+(i+1),'active' as const])),connected:true,ready:true,activity:''},
        {id:'research',name:'Research analyst',commander:false,session:'research-2',sessions:['research-1','research-2'],sessionStates:{'research-1':'active','research-2':'active'},connected:true,ready:false,activity:''},
        {id:'review',name:'Independent reviewer',commander:false,session:null,sessions:[],sessionStates:{},connected:false,ready:false,activity:''},
      ];
      target.selected={workerId:'main',session:'main-18'};target.selections=0;target.escapes=0;
      const root=document.querySelector<HTMLElement>('#picker-test')!;
      root.addEventListener('keydown',event=>{if(event.key==='Escape')target.escapes++;});
      target.picker=setupMissionSessionPicker(root,(workerId:string,session:string|null)=>{
        target.selected={workerId,session};target.selections++;target.picker.update(target.workers,workerId,session);
      });
      document.querySelector('#anchor')!.append(target.picker.button);
      target.picker.update(target.workers,target.selected.workerId,target.selected.session);
    });
    const trigger=page.getByRole('button',{name:'Session history',exact:true}),panel=page.locator('#mission-session-picker');
    const main=panel.locator('button[data-worker=main][data-current=true]');
    const history=panel.locator('details[data-worker-history=main]');
    assert.equal(await trigger.getAttribute('data-session'),'main-18');
    await trigger.click();assert.ok(await panel.isVisible());
    assert.equal(await panel.locator('.mission-session-children>.mission-session-worker').count(),2);
    assert.ok(await main.getByText('Ready',{exact:true}).isVisible());
    assert.ok(await panel.locator('button[data-worker=research][data-current=true]').getByText('Running',{exact:true}).isVisible());
    assert.equal(await panel.locator('button[data-worker=main][data-session=main-1]').isVisible(),false);
    await main.press('ArrowDown');
    assert.equal(await history.locator('summary').evaluate(el=>el===document.activeElement),true);
    await page.keyboard.press('End');
    assert.equal(await panel.locator('button[data-worker=review]').evaluate(el=>el===document.activeElement),true);
    await page.keyboard.press('Home');assert.equal(await main.evaluate(el=>el===document.activeElement),true);
    await history.locator('summary').click();
    assert.equal(await history.locator('button').first().getAttribute('data-session'),'main-17');
    await history.locator('button[data-session=main-15]').click();
    assert.equal(await trigger.getAttribute('data-session'),'main-15');assert.equal(await panel.isVisible(),false);
    await trigger.click();assert.equal(await history.evaluate(el=>(el as HTMLDetailsElement).open),true);
    assert.equal(await history.locator('button[data-session=main-15]').getAttribute('aria-current'),'true');
    await panel.evaluate(el=>{el.scrollTop=120;});
    const before=await panel.evaluate(el=>el.scrollTop);
    await page.evaluate(()=>{
      const target=window as unknown as Fixture;
      target.retained=document.querySelector('#mission-session-picker button');target.workers[0].activity='Streaming output changed';
      target.picker.update(target.workers,target.selected.workerId,target.selected.session);
    });
    assert.equal(await page.evaluate(()=>(window as unknown as Fixture).retained===document.querySelector('#mission-session-picker button')),true,'stream output does not rebuild picker entries');
    await page.evaluate(()=>{
      const target=window as unknown as Fixture;target.workers[0].ready=false;
      target.picker.update(target.workers,target.selected.workerId,target.selected.session);
    });
    assert.equal(await panel.evaluate(el=>el.scrollTop),before,'status refresh preserves scroll');
    assert.equal(await history.locator('button[data-session=main-15]').evaluate(el=>el===document.activeElement),true,'status refresh preserves focused history');
    await screenshot(page,folder,'mission-picker-desktop.png');
    await history.locator('summary').click();
    await page.evaluate(()=>{
      const target=window as unknown as Fixture;target.workers[0].connected=false;
      target.picker.update(target.workers,target.selected.workerId,target.selected.session);
    });
    assert.equal(await history.evaluate(el=>(el as HTMLDetailsElement).open),false,'refresh preserves manually collapsed history');
    assert.ok(await main.getByText('Disconnected',{exact:true}).isVisible());
    await history.locator('summary').press('Escape');
    assert.equal(await panel.isVisible(),false);assert.equal(await trigger.evaluate(el=>el===document.activeElement),true);
    assert.equal(await page.evaluate(()=>(window as unknown as Fixture).escapes),0,'Escape does not also navigate the Mission reader');
    await page.evaluate(()=>{
      const target=window as unknown as Fixture;document.querySelector('#other-anchor')!.append(target.picker.button);
    });
    await trigger.press('ArrowDown');assert.ok(await panel.isVisible(),'the same trigger can move between page and reader');
    await page.locator('h1').click();assert.equal(await trigger.getAttribute('aria-expanded'),'false');
    await page.setViewportSize({width:390,height:640});
    await page.evaluate(()=>{const target=window as unknown as Fixture;target.picker.button.style.position='fixed';target.picker.button.style.right='8px';target.picker.button.style.bottom='8px';});
    await trigger.click();
    const bounds=(await panel.boundingBox())!;
    assert.ok(bounds.x>=8&&bounds.y>=8&&bounds.x+bounds.width<=382&&bounds.y+bounds.height<=632,'popover remains within mobile viewport');
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await screenshot(page,folder,'mission-picker-mobile.png');
    await page.evaluate(()=>{
      const target=window as unknown as Fixture;target.workers[0].sessionStates['main-15']='archived';
      target.picker.update(target.workers,target.selected.workerId,target.selected.session);
    });
    assert.equal(await panel.locator('button[data-session=main-15]').count(),0,'archived history is omitted without changing the identity tree');
    assert.equal(await panel.locator('.mission-session-children>.mission-session-worker').count(),2);
    await panel.locator('button[data-session=research-2]').focus();
    await page.evaluate(()=>{
      const target=window as unknown as Fixture,child=target.workers[1];
      child.sessionStates['research-2']='archived';child.session=null;
      target.picker.update(target.workers,target.selected.workerId,target.selected.session);
    });
    const child=panel.locator('.mission-session-worker[data-worker=research]');
    assert.equal(await child.locator('button[data-current=true]').count(),0,'archiving does not leave a Not started placeholder');
    assert.equal(await child.locator('button[data-session=research-2]').count(),0);
    assert.ok(await main.evaluate(el=>el===document.activeElement),'keyboard focus stays in the picker when the focused child is archived');
    await child.locator('summary').filter({hasText:'Research analyst'}).click();
    assert.ok(await child.locator('button[data-session=research-1]').isVisible(),'other active history is still selectable');
    await page.evaluate(()=>{
      const target=window as unknown as Fixture;
      target.workers[1].sessionStates['research-1']='archived';
      target.picker.update(target.workers,target.selected.workerId,target.selected.session);
    });
    assert.equal(await child.count(),0,'an entirely archived child is omitted');
    assert.ok(await panel.locator('button[data-worker=review]').isVisible(),'a never-started child is distinct from an archived one');
    await page.evaluate(()=>{
      const target=window as unknown as Fixture,child=target.workers[1];
      child.sessionStates['research-2']='active';child.session='research-2';
      target.picker.update(target.workers,target.selected.workerId,target.selected.session);
    });
    assert.ok(await child.locator('button[data-session=research-2]').isVisible(),'a restored child returns without a reload');
    await page.evaluate(()=>{const target=window as unknown as Fixture;target.picker.update([], '',null);});
    assert.equal(await trigger.isDisabled(),true);assert.equal(await panel.isVisible(),false);
  }catch(error){await screenshot(page,folder,'mission-picker-failure.png');throw error;}
  finally{await page.close();}
}
