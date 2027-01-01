import assert from 'node:assert/strict';
import type {Page} from 'playwright-core';
import type {KnowledgeGraph,KnowledgeNode} from '../../shared/knowledge.js';
import {viewport} from './layout.ts';
import {screenshot,waitText} from './support.ts';

export async function knowledgeChecks(workspace:Page,folder?:string) {
  const page=await workspace.context().newPage(),cdp=await page.context().newCDPSession(page);
  const writes:string[]=[],errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('request',request=>{if(request.method()!=='GET')writes.push(request.url());});
  const origin={mission:'sdk',task:'compat',report:'check-802',worker:'sdk-maintainer',time:'2026-12-26T07:10:00Z'};
  const row=(id:string,kind:KnowledgeNode['kind'],subject:string,statement:string,status:KnowledgeNode['status'],evidence:string[]=[]):KnowledgeNode=>({
    id,kind,subject,statement,status,evidence,revision:1,origins:[origin]});
  const artifact=(id:string,subject:string,index:number)=>({...row(id,'evidence',subject,subject,'retained'),
    artifact:{report:origin.report,index,bytes:3053,hash:'a'.repeat(64),indexed:true}});
  const fact='K-591abc742bb364371237a4cc',file='E-2cf298603f5d356c3ac18063';
  const graph:KnowledgeGraph={project:'client-sdk',revision:1,
    missions:[{id:'sdk',title:'SDK compatibility',goal:'Check the units used for timeouts.',limits:'Read only',acceptance:['Verify both versions']}],
    tasks:[{id:'compat',title:'Compare timeout units',mission:'sdk',subjects:['ClientOptions.timeout'],knowledge_refs:[file]},
      {id:'import',title:'Test the import layer',mission:'sdk',subjects:[]},{id:'units',title:'Reconsider the unit boundary',mission:'sdk',subjects:[]},
      {id:'theme',title:'Review the web theme',mission:'sdk',subjects:['theme']}],
    nodes:[artifact(file,'client-options-v2.md',0),artifact('E-101','compatibility-notes.txt',1),
      {...row('O-814','observation','Migration test','The legacy client waited for five seconds.','observed',['E-101']),version:'1.0'},
      {...row(fact,'fact','ClientOptions.timeout','Timeout values are in milliseconds in the v2 client.','verified',[file]),version:'2.0',criterion:'Verify the documented timeout unit.'},
      row('H-822','hypothesis','Migration behavior','Older configuration files may shorten timeouts.','unverified',[file,'E-101']),
      row('Q-361','question','Configuration import','Does the importer convert legacy units?','open')],
    edges:[{from:file,to:fact,relation:'supports'},{from:'E-101',to:'O-814',relation:'supports'},
      {from:'E-101',to:fact,relation:'derived_from'},
      {from:file,to:'H-822',relation:'supports'},{from:'E-101',to:'H-822',relation:'supports'},
      {from:fact,to:'Q-361',relation:'addresses'}],
    cost:{requests:8,input:14783,output:720,usageReports:8,deltas:3,firstDeltaMs:4053,firstOutputMs:6000,outputs:6,offered:5,selected:2,offeredBytes:510,selectedBytes:207}};
  let empty=true,blocked=false;
  await page.route('**/api/knowledge*',async route=>{
    const params=new URL(route.request().url()).searchParams,task=params.get('task');
    if(params.get('after')==='1')return route.fulfill({status:204});
    if(params.get('view')==='reasoning') {
      assert.equal(params.get('mission'),'sdk');
      const report={id:'r0',worker:origin.worker,session:'review-session',summary:'Configuration input is unchanged.',decision:'accepted' as const,review:'Checked the input trace.',
        checks:[{criterion:'Compare input',result:'passed'}]};
      const step={id:'import',title:'Test the import layer',state:'accepted' as const,objective:'Compare the imported numbers.',
        question:'Does import round seconds?',needsPlan:false,dependencies:[],blocker:null,attempts:1,reports:[report]};
      graph.reasoning={steps:[
        {...step,stop:{kind:'excluded',reason:'The importer preserved the value.',time:origin.time}},
        {...step,id:'units',title:'Reconsider the unit boundary',context_mode:'independent',reframe:{reports:['r0'],reason:'Test a different explanation.',time:origin.time},
          question:'Are the units version dependent?',reports:[{...report,id:'r1',summary:'Fresh comparison of SDK contract versions.'}]},
        {...step,id:'compat',title:'Verify both SDK versions',context_mode:'synthesis',dependencies:['units'],
          decisions:[{reports:['r1'],reason:'Compare effective values under each version.',time:origin.time}],
          question:undefined,reports:[{...report,id:'check-802',summary:'The two SDK versions use different units.'}]}
      ],paths:[{mission:'sdk',criterion:'Verify both versions',items:['units','compat'],ends:['compat']}]};
      if(blocked)graph.reasoning={steps:[
        {...step,state:'cancelled',blocker:'Obsolete input request',reports:[]},
        {...step,id:'units',title:'Check time unit',state:'queued',blocker:'Need the legacy configuration file.',reports:[],attempts:0}
      ],paths:[]};
    }
    if(task==='reuse')return route.fulfill({json:{...graph,nodes:[],edges:[],related:[],
      tasks:[{id:'reuse',mission:'sdk',title:'Check the cited source',subjects:[],knowledge_refs:[file]}]}});
    const related=task==='theme'?[]:task?graph.nodes.map(n=>({id:n.id,reasons:['Same declared subject']})):undefined;
    await route.fulfill({json:empty?{...graph,nodes:[],edges:[],missions:[],tasks:[]}:{...graph,related}});
  });
  const stage=page.locator('#knowledge-page');
  const button=(name:string)=>stage.getByRole('button',{name,exact:true});
  const fits=async()=>assert.deepEqual(await stage.evaluate(s=>[s,...s.querySelectorAll('.kg-board,.kg-canvas,.kg-card,.kg-row,.kg-layer,.kg-record,.kg-head,.kg-strip,.rm-card,.mission-graphs')]
    .filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.className)),[]);
  try {
    await page.goto('/knowledge');await waitText(stage,'No knowledge recorded yet');await fits();
    await screenshot(page,folder,'knowledge-empty.png');
    empty=false;await button('Refresh knowledge').click();
    await stage.locator('.kg-board path').first().waitFor({state:'attached'});
    assert.equal(await stage.locator('.kg-board path').count(),6);
    assert.equal(await stage.locator('.kg-input-edge').count(),1);
    assert.deepEqual(await stage.locator('.kg-edge-key span').allTextContents(),['Cited source','Task input','Related finding']);
    await waitText(stage.locator('.kg-record'),'ClientOptions.timeout');await fits();
    await screenshot(page,folder,'knowledge-graph.png');
    const order=()=>stage.locator('.kg-card').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('data-entry')));
    const positions=await order();
    assert.deepEqual(positions.slice(0,4),[file,'E-101',fact,'O-814']);
    await stage.locator('[data-entry="H-822"]').click();
    assert.deepEqual(await order(),positions);
    await page.setViewportSize({width:1280,height:800});await fits();
    await screenshot(page,folder,'knowledge-laptop.png');
    await page.setViewportSize({width:1024,height:768});await fits();
    await viewport(page,cdp,'desktop');
    await stage.locator('.kg-reference').filter({hasText:'client-options-v2'}).click();
    assert.equal(await stage.locator('.kg-download').getAttribute('href'),'/api/missions/artifact?report=check-802&index=0');
    await button('Index').click();await stage.getByRole('searchbox').fill('legacy');
    assert.equal(await stage.locator('.kg-row').count(),2);
    await stage.getByRole('searchbox').fill('');await stage.getByRole('combobox',{name:'Status'}).selectOption('unverified');
    assert.equal(await stage.locator('.kg-row').count(),1);
    await stage.getByRole('combobox',{name:'Status'}).selectOption('');
    // Changing a filter while a scoped request is pending must not apply
    // a new task to the preceding project snapshot.
    await stage.evaluate(root=>{
      const task=root.querySelector<HTMLSelectElement>('select[aria-label=Task]')!;
      task.value='compat';task.dispatchEvent(new Event('change'));
      root.querySelector('input[type=search]')!.dispatchEvent(new Event('input'));
    });
    await stage.locator('.kg-requested').waitFor();
    assert.deepEqual(errors,[]);
    await stage.getByRole('combobox',{name:'Task'}).selectOption('theme');
    await waitText(stage,'No explicit link found');await stage.locator('summary').click();await waitText(stage,'Read only');
    await button('Clear filters').click();await stage.locator('.kg-row').first().waitFor();await fits();
    await screenshot(page,folder,'knowledge-index.png');
    await button('Architecture').click();await waitText(stage,'Context planner');await fits();
    await waitText(stage,'Measured · 3 of 8');await waitText(stage,'Settled turns · mission totals');
    assert.deepEqual(await stage.locator('.kg-scopes strong').allTextContents(),['Global','Project','Mission','Task','Session']);
    assert.equal(await stage.locator('.kg-layer').count(),5);
    await screenshot(page,folder,'knowledge-architecture.png');
    await stage.locator('.kg-layer').filter({hasText:'Facts'}).click();
    await waitText(stage.locator('.kg-record'),'milliseconds');await fits();
    await viewport(page,cdp,'mobile');await fits();
    await screenshot(page,folder,'knowledge-mobile.png');
    await stage.locator('.kg-card[data-kind=fact]').click();
    await button('Back to graph').click();
    assert.equal(await stage.locator('.kg-card:focus').getAttribute('data-entry'),fact);
    await button('Architecture').click();await fits();
    await button('Index').click();await fits();
    await page.goto('/knowledge?mission=sdk&task=reuse');
    await waitText(stage,'No local findings yet');
    const requested=stage.getByRole('link',{name:file,exact:true});
    await requested.waitFor();await fits();
    assert.equal(await stage.getByText('No explicit link found').count(),0);
    assert.equal(await stage.getByRole('link',{name:'Reasoning map'}).getAttribute('href'),'/knowledge?mission=sdk&view=reasoning&step=reuse');
    assert.equal(await stage.getByRole('link',{name:'Task graph'}).getAttribute('href'),'/missions?mission=sdk&task=reuse');
    await screenshot(page,folder,'knowledge-project-link.png');
    await requested.click();
    await stage.locator('.kg-row[aria-pressed=true]').waitFor();
    assert.equal(await stage.locator('.kg-row[aria-pressed=true]').getAttribute('data-entry'),file);
    await page.goto('/knowledge?mission=sdk&node=E-other-mission');
    await waitText(stage,'Record unavailable in this view');
    assert.equal(await stage.locator('.kg-record').count(),0);
    await button('Browse this view').click();
    await stage.locator('.kg-card').first().waitFor();
    await page.goto('/knowledge?mission=sdk');
    await button('Architecture').click();await waitText(stage,'Settled turns · mission totals');await fits();
    await stage.getByRole('link',{name:'Reasoning map'}).click();
    const decision=stage.locator('.rm-detail');
    await waitText(decision,'Verify both versions');await fits();
    assert.equal(await decision.getByRole('link',{name:file}).getAttribute('href'),'/knowledge?view=index&node='+file);
    await screenshot(page,folder,'reasoning-mobile.png');
    await viewport(page,cdp,'desktop');
    await stage.locator('[data-step=units]').click();await waitText(decision,'Test a different explanation.');
    await waitText(decision,'without prior findings');
    assert.match(page.url(),/step=units/);
    await stage.locator('.rm-parents button').click();await waitText(decision,'The importer preserved the value.');
    await button('Verified path 2').click();
    assert.equal(await stage.locator('.rm-card').count(),2);
    assert.equal(await stage.locator('[data-step=import]').count(),0);
    await fits();await screenshot(page,folder,'reasoning-verified.png');
    await decision.locator('.kg-reference').filter({hasText:'milliseconds'}).click();
    await waitText(stage.locator('.kg-record'),'milliseconds');
    await stage.getByRole('link',{name:'Reasoning map'}).click();
    await waitText(decision,'Final verification');await fits();
    await screenshot(page,folder,'reasoning-map.png');
    blocked=true;await button('Refresh knowledge').click();
    await button('All routes 2').waitFor();
    assert.equal(await button('Open decisions 1').count(),1);
    await button('Open decisions 1').click();
    assert.deepEqual(await stage.locator('.rm-card .kg-state').allTextContents(),['Blocked']);
    await waitText(decision,'Need the legacy configuration file.');
    assert.equal(await button('Verified path 0').isDisabled(),true);
    await stage.getByRole('link',{name:'Knowledge graph'}).click();
    await stage.locator('.kg-card').first().waitFor();
    await stage.getByRole('combobox',{name:'Mission'}).selectOption('@library');
    await waitText(stage,'Reviewed project library');await fits();
    await button('Architecture').click();await waitText(stage,'Settled turns · project totals');await fits();
    for(const entry of graph.nodes)if(entry.id===fact||entry.id==='H-822')entry.disputed=true;
    graph.edges.push({from:'H-822',to:fact,relation:'refutes'});
    await page.goto('/knowledge?mission=sdk&node='+fact);
    await stage.getByRole('combobox',{name:'Status'}).selectOption('disputed');
    await stage.locator('.kg-conflict-edge').waitFor({state:'attached'});
    assert.equal(await stage.locator('.kg-card .kg-state[data-state=disputed]').count(),2);
    await waitText(stage,'Challenged by · Disputed');await fits();
    await screenshot(page,folder,'knowledge-dispute.png');
    await button('Architecture').click();
    assert.match(await stage.locator('.kg-layer').filter({hasText:'Facts'}).innerText(),/1 disputed/);
    await fits();
    await viewport(page,cdp,'mobile');
    for(let i=0;i<54;i++)graph.nodes.push(row('O-'+i,'observation','Trial '+i,'Compared sources.','observed'));
    await page.goto('/knowledge?node='+fact);
    await stage.locator('.kg-card[aria-pressed=true]').waitFor();
    await button('Index').click();
    const selected=stage.locator('.kg-row[aria-pressed=true]');
    assert.equal(await selected.getAttribute('data-entry'),fact);
    assert.equal(await stage.locator('.kg-row').count(),50);
    await button('Show more').click();
    assert.equal(await stage.locator('.kg-row').count(),graph.nodes.length);
    assert.equal(await selected.getAttribute('data-entry'),fact);
    await page.goto('/knowledge?view=index&node=O-18');
    await selected.waitFor();
    assert.equal(await selected.getAttribute('data-entry'),'O-18');
    assert.ok(await selected.evaluate(el=>{
      const row=el.getBoundingClientRect(),list=el.parentElement!.getBoundingClientRect();
      return row.top>=list.top-1&&row.bottom<=list.bottom+1;
    }));
    await fits();
    assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);
  } finally {await page.close();}
}
