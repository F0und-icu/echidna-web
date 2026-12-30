import assert from 'node:assert/strict';
import type {Page,Route} from 'playwright-core';
import type {ComposerEdit,ComposerSettings,MediaRole} from '../../shared/composer.js';
import type {MissionSnapshot} from '../../shared/mission.js';
import {ready,screenshot,state} from './support.ts';

const labels={image:'Images',speech:'Generate speech',transcription:'Transcribe audio'};
const off=()=>({provider:null,model:null,capability_mapping:null});
const presets={image:['gpt-image-2.5-flare'],speech:['gpt-4o-mini-tts-2025-12-15'],transcription:['gpt-4o-mini-transcribe-2025-12-15']};
const models=[...Object.values(presets).flat().map(slug=>({slug,display_name:slug})),{slug:'gpt-6.2-astra',display_name:'Text model'},
  ...Array.from({length:100},(_,i)=>({slug:'opaque-'+i,display_name:'Unclassified candidate '+i}))];
const mappings={image:'image-map',speech:'speech-map',transcription:'transcription-map'};
const imageCapabilities={'image-map':{generation:true,editing:true},'image-alternate':{generation:false,editing:true}};

/** Real picker entrances with isolated API boundaries; no generation or configuration mutation. */
export async function mediaSelectionChecks(workspace:Page,folder?:string) {
  const current=await state(workspace),base:ComposerSettings=await(await workspace.request.get('/api/composer',{params:{session:current.session!}})).json();
  for(const entrance of ['chat','mission'] as const) {
    const page=await workspace.context().newPage(),errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
    const doc=structuredClone(base);doc.providers=[{id:'primary',model:'fixture-text',effort:null,catalog:true}];doc.provider='primary';doc.current={model:'fixture-text',effort:null};
    doc.media={image_route:'text_model',image_capabilities:{generation:true,editing:true},hosted_image:{model:null,available:true,availability:'ready'},image:off(),speech:off(),transcription:off(),presets,
      providers:[{id:'primary',model:'gpt-6.2-astra',effort:null,catalog:true,default_mappings:{...mappings}},
        {id:'__proto__',model:'another-text-default',effort:null,catalog:true,default_mappings:{...mappings}}],
      mappings:[{id:'image-map',image:true,speech:false,transcription:false},{id:'image-alternate',image:true,speech:false,transcription:false},
        {id:'speech-map',image:false,speech:true,transcription:false},{id:'transcription-map',image:false,speech:false,transcription:true}]};
    const media=doc.media,writes:ComposerEdit[]=[],refreshes:string[]=[];
    let hold:Promise<void>|undefined,release=()=>{},fail=false,empty=false,omitPreset=false,catalogReads=0;
    const fixture:MissionSnapshot={revision:1,graph:{revision:1,tasks:[],workers:[],paths:[]},sourceProject:'/offline/media-selection',controlCommand:[],defaults:doc,missions:[],items:[],attempts:[],reports:[],lessons:[],evaluations:[],inbox:[],events:[],workers:[{
      id:'main',name:'Main Session',purpose:'Offline media selection',commander:true,project:'/offline/media-selection',definition:'fixture',config:'fixture',session:doc.session,sessions:[doc.session],created:'2026-12-04T00:00:00Z',sessionStates:{[doc.session]:'active'},connected:true,ready:true,recoveryRequired:false,activity:'',activityTime:null,settings:doc,
    }]};
    async function save(edit:ComposerEdit) {
      assert.ok(edit.role==='image'||edit.role==='speech'||edit.role==='transcription','media UI never edits text, vision or legacy Hosted configuration');
      writes.push(edit);fixture.revision++;
      if(edit.role==='image'||edit.role==='speech'||edit.role==='transcription') {
        media[edit.role]=edit.provider===null?off():{provider:edit.provider,model:edit.model!,capability_mapping:edit.capability_mapping!};
        if(edit.role==='image'){
          media.hosted_image.model=null;media.image_route=edit.provider?'dedicated':media.hosted_image.available?'text_model':'unavailable';
          media.image_capabilities=edit.provider===null?{generation:media.hosted_image.available,editing:media.hosted_image.available}:imageCapabilities[edit.capability_mapping as keyof typeof imageCapabilities];
        }
      }
    }
    async function catalog(route:Route) {
      catalogReads++;
      const query=new URL(route.request().url()).searchParams,provider=query.get('provider')!;
      if(query.get('refresh')==='true')refreshes.push(provider);
      if(provider==='__proto__')await hold;
      await route.fulfill(fail&&provider==='primary'?{status:400,json:{error:'Offline catalog unavailable.'}}:{json:empty?[]:omitPreset?models.filter(item=>!Object.values(presets).flat().includes(item.slug)):models});
    }
    try {
      await page.route(url=>url.pathname==='/api/state',async route=>{const response=await route.fetch(),snapshot=await response.json();await route.fulfill({json:{...snapshot,media,vision:doc.vision,revision:snapshot.revision+writes.length}});});
      await page.route(url=>url.pathname==='/api/composer',async route=>{
        if(route.request().method()==='PUT'){const {session,...edit}=route.request().postDataJSON();assert.equal(session,doc.session);await save(edit);}
        await route.fulfill({json:doc});
      });
      await page.route('**/api/models?*',catalog);await page.route('**/api/missions/models?*',catalog);
      await page.route('**/api/missions',route=>route.fulfill({json:fixture}));
      await page.route('**/api/missions/composer?*',route=>route.fulfill({json:doc}));
      await page.route(url=>url.pathname==='/api/missions/inspect',route=>route.fulfill({json:{worker:'main',session:doc.session,messages:[]}}));
      await page.route('**/api/missions/command',async route=>{
        const command=route.request().postDataJSON();assert.equal(command.worker,'main');
        assert.equal(command.action,'worker.configure');await save(command.selection);
        await route.fulfill({json:doc});
      });
      await page.goto(entrance==='chat'?'/':'/missions/conversation?worker=main');await ready(page);
      const composer=page.locator(entrance==='chat'?'.composer:not(.mission-chat-composer)':'.mission-chat-composer').first();
      const message=composer.getByRole('textbox',{name:entrance==='chat'?'Message Echidna':'Message to main Session',exact:true});await message.fill('Preserve the media task draft.');
      const picker=page.locator(entrance==='chat'?'#model-picker':'#mission-model-picker'),imageButton=composer.getByRole('button',{name:labels.image,exact:true});
      const form=picker.locator('[data-media-form=dedicated]'),advanced=form.locator('.media-advanced'),thirdParty=picker.locator('.media-third-party');
      async function open(role:MediaRole){await composer.getByRole('button',{name:labels[role],exact:true}).click();await picker.waitFor();await form.waitFor({state:'attached'});}
      async function commit(action:()=>Promise<void>){const before=writes.length;await action();await picker.waitFor({state:'hidden'});assert.equal(writes.length,before+1);return writes.at(-1)!;}
      async function expandThirdParty(){await thirdParty.locator(':scope > summary').click();}
      async function expandAdvanced(){await advanced.locator(':scope > summary').click();}
      await imageButton.locator('.composer-option-detail').filter({hasText:'Text model'}).waitFor();
      await open('image');await picker.getByText('Using text model · fixture-text',{exact:true}).waitFor();
      assert.equal(await thirdParty.evaluate(el=>(el as HTMLDetailsElement).open),false);
      assert.equal(await picker.locator('[data-media-form=hosted]').count(),0);
      assert.equal(await picker.getByRole('button',{name:/Enable|Disable|Off/}).count(),0,'automatic image generation has no enable/off setup');
      assert.equal(await picker.getByRole('button',{name:'Use text model',exact:true}).count(),0,'the default route needs no setup action');
      assert.equal(writes.length,0,'opening automatic image status never saves configuration');
      assert.equal(catalogReads,0,'automatic image status does not fetch optional catalogs');
      await screenshot(page,folder,'media-automatic-'+entrance+'-desktop.png');await page.keyboard.press('Escape');

      media.hosted_image.model='obsolete-text-model';await open('image');
      await picker.getByText('Saved image model override · obsolete-text-model. Use text model to restore the provider default.',{exact:true}).waitFor();
      assert.equal(await picker.locator('[data-media-form=hosted]').count(),0,'a legacy override exposes only its explicit reset');
      assert.deepEqual(await commit(()=>picker.getByRole('button',{name:'Use text model',exact:true}).click()),{role:'image',provider:null,revision:doc.revision,resourcesRevision:doc.resourcesRevision});
      assert.equal(media.hosted_image.model,null);assert.equal(media.image_route,'text_model');

      for(const role of ['image','speech','transcription'] as const) {
        await open(role);if(role==='image')await expandThirdParty();
        const normal=form.locator('.media-presets'),id=presets[role][0];await normal.getByRole('button',{name:id,exact:true}).waitFor();
        assert.deepEqual(await normal.getByRole('button').allTextContents(),[id],'only exact declared media presets intersect the catalog');
        assert.equal(await normal.getByRole('button',{name:'gpt-6.2-astra',exact:true}).count(),0,'text model IDs are not ordinary image choices');
        assert.equal(await advanced.evaluate(el=>(el as HTMLDetailsElement).open),false);
        assert.ok(await normal.getByRole('button',{name:id,exact:true,pressed:true}).count(),'current connection and eligible default mapping require no extra selections');
        const before:number=writes.length;await normal.getByRole('button',{name:id,exact:true}).click();assert.equal(writes.length,before);
        const edit=await commit(()=>form.getByRole('button',{name:role==='image'?'Use third-party model':'Use this model',exact:true}).click());
        assert.deepEqual(edit,{role,provider:'primary',model:id,capability_mapping:mappings[role],revision:doc.revision,resourcesRevision:doc.resourcesRevision});
      }
      const providers=media.providers,savedSpeech=media.speech;
      media.providers=[providers[1]];media.speech=off();await open('speech');await form.locator('.media-presets button').waitFor();
      assert.equal((await commit(()=>form.getByRole('button',{name:'Use this model',exact:true}).click()) as {provider:string}).provider,'__proto__','a sole eligible API connection is reused when the text connection is not available');
      media.providers=providers;media.speech=savedSpeech;
      await imageButton.locator('.composer-option-detail').filter({hasText:presets.image[0]}).waitFor();
      await open('image');await picker.getByText('Third-party · '+presets.image[0],{exact:true}).waitFor();
      const beforeResetSpeech={...media.speech},beforeResetTranscription={...media.transcription};media.hosted_image.model='obsolete-text-model';
      assert.deepEqual(await commit(()=>picker.getByRole('button',{name:'Use text model',exact:true}).click()),{role:'image',provider:null,revision:doc.revision,resourcesRevision:doc.resourcesRevision});
      assert.deepEqual(media.speech,beforeResetSpeech);assert.deepEqual(media.transcription,beforeResetTranscription);
      await imageButton.locator('.composer-option-detail').filter({hasText:'Text model'}).waitFor();

      await open('image');await expandThirdParty();await expandAdvanced();
      await advanced.getByRole('button',{name:'image-alternate',exact:true}).click();await advanced.getByRole('textbox',{name:'Custom model ID',exact:true}).fill('edit-only-image');
      await commit(()=>form.getByRole('button',{name:'Use third-party model',exact:true}).click());
      await imageButton.locator('.composer-option-detail').filter({hasText:'Edit only'}).waitFor();await open('image');
      await picker.getByText('Third-party · edit-only-image',{exact:true}).waitFor();
      await picker.getByText('This third-party model supports image editing only. New image generation is unavailable.',{exact:true}).waitFor();
      assert.equal(media.hosted_image.available,true);assert.equal(await picker.getByText('Using text model · fixture-text',{exact:true}).count(),0,'edit-only dedicated selection suppresses Hosted generation');
      await screenshot(page,folder,'media-edit-only-'+entrance+'-desktop.png');
      await commit(()=>picker.getByRole('button',{name:'Use text model',exact:true}).click());
      await imageButton.locator('.composer-option-detail').filter({hasText:'Text model'}).waitFor();

      for(const availability of ['shared','undeclared','api_required'] as const) {
        media.image_route='unavailable';media.image_capabilities={generation:false,editing:false};media.hosted_image={model:null,available:false,availability};await open('image');
        await picker.getByText('No image generator is active in this session.',{exact:true}).waitFor();
        await picker.getByText({shared:/shared settings only/,undeclared:/capability mapping/,api_required:/connection has no built-in image route/}[availability]).waitFor();
        assert.equal(await picker.getByRole('button',{name:/Enable|shared capability/}).count(),0,'shared-only capability does not enable the current text model');
        await page.keyboard.press('Escape');
      }
      await open('image');await expandThirdParty();await form.locator('.media-presets button').first().waitFor();
      await commit(()=>form.getByRole('button',{name:'Use third-party model',exact:true}).click());
      assert.equal(media.image_route,'dedicated','third-party configuration works even when text generation is unavailable');
      await open('image');await commit(()=>picker.getByRole('button',{name:'Use text model',exact:true}).click());
      await imageButton.locator('.composer-option-detail').filter({hasText:'Unavailable'}).waitFor();

      media.image_route='text_model';media.image_capabilities={generation:true,editing:true};media.hosted_image={model:null,available:true,availability:'ready'};
      hold=new Promise<void>(resolve=>{release=resolve;});await open('image');await expandThirdParty();await expandAdvanced();
      await advanced.getByRole('button',{name:'__proto__',exact:true}).click();await advanced.getByRole('button',{name:'image-alternate',exact:true}).click();
      const customModel=advanced.getByRole('textbox',{name:'Custom model ID',exact:true});await customModel.fill('unfinished-custom-image');
      await advanced.getByRole('searchbox').fill('opaque-99');await customModel.focus();await customModel.evaluate(input=>(input as HTMLInputElement).setSelectionRange(2,8));
      release();await advanced.getByRole('button',{name:'opaque-99',exact:true}).waitFor();
      assert.equal(await customModel.inputValue(),'unfinished-custom-image');assert.ok(await customModel.evaluate(input=>input===document.activeElement));
      assert.deepEqual(await customModel.evaluate(input=>[(input as HTMLInputElement).selectionStart,(input as HTMLInputElement).selectionEnd]),[2,8]);
      assert.ok(await advanced.getByRole('button',{name:'__proto__',exact:true,pressed:true}).count());assert.ok(await advanced.getByRole('button',{name:'image-alternate',exact:true,pressed:true}).count());
      assert.equal(await advanced.getByRole('searchbox').inputValue(),'opaque-99');
      await advanced.getByRole('searchbox').fill('gpt-6.2-astra');await advanced.getByRole('button',{name:'gpt-6.2-astra',exact:true}).waitFor();
      assert.equal(await form.locator('.media-presets').getByRole('button',{name:'gpt-6.2-astra',exact:true}).count(),0,'unclassified IDs remain Advanced-only');
      await advanced.getByRole('button',{name:'primary',exact:true}).click();fail=true;
      await picker.getByRole('button',{name:'Refresh models',exact:true}).click();await form.getByRole('status').filter({hasText:'Offline catalog unavailable.'}).waitFor();
      assert.equal(await form.locator('.media-presets button').count(),0,'failed refresh removes stale successful candidates');
      assert.equal(await customModel.inputValue(),'unfinished-custom-image');assert.ok(await advanced.getByRole('button',{name:'image-alternate',exact:true,pressed:true}).count());
      assert.ok(refreshes.includes('primary')&&refreshes.includes('__proto__'));
      fail=false;empty=true;await picker.getByRole('button',{name:'Refresh models',exact:true}).click();await form.getByText('This connection advertises no model IDs.',{exact:true}).waitFor();
      empty=false;omitPreset=true;await picker.getByRole('button',{name:'Refresh models',exact:true}).click();await advanced.getByRole('button',{name:'gpt-6.2-astra',exact:true}).waitFor();
      assert.equal(await form.locator('.media-presets button').count(),0,'a known preset absent from the actual catalog is not offered');
      omitPreset=false;await picker.getByRole('button',{name:'Refresh models',exact:true}).click();await form.locator('.media-presets button').waitFor();
      const submit=form.getByRole('button',{name:'Use third-party model',exact:true}),beforeFailure=writes.length;
      await page.route(url=>url.pathname===(entrance==='chat'?'/api/composer':'/api/missions/command'),route=>route.fulfill({status:400,json:{error:'Offline media selection rejected.'}}),{times:1});
      await submit.click();await picker.getByRole('status').filter({hasText:'Offline media selection rejected.'}).waitFor();await page.waitForFunction(()=>!document.querySelector('.picker-fields[inert]'));
      assert.ok(await submit.evaluate(button=>button===document.activeElement));assert.equal(writes.length,beforeFailure);
      assert.equal(await customModel.inputValue(),'unfinished-custom-image');assert.equal(await advanced.getByRole('searchbox').inputValue(),'gpt-6.2-astra');
      assert.equal(await thirdParty.evaluate(el=>(el as HTMLDetailsElement).open),true);assert.equal(await advanced.evaluate(el=>(el as HTMLDetailsElement).open),true);
      assert.equal((await commit(()=>submit.click()) as {model:string}).model,'unfinished-custom-image','manual model IDs remain supported explicitly');
      await open('image');await commit(()=>picker.getByRole('button',{name:'Use text model',exact:true}).click());
      assert.equal(await message.inputValue(),'Preserve the media task draft.');assert.deepEqual(doc.current,{model:'fixture-text',effort:null});

      for(const provider of media.providers)provider.default_mappings.image=null;
      await open('image');await expandThirdParty();await expandAdvanced();await advanced.getByRole('button',{name:'primary',exact:true}).click();
      await form.locator('.media-presets button').waitFor();assert.ok(await form.getByRole('button',{name:'Use third-party model',exact:true}).isDisabled(),'an ambiguous mapping requires an explicit Advanced choice');
      await advanced.getByRole('button',{name:'image-alternate',exact:true}).click();
      assert.deepEqual(await commit(()=>form.getByRole('button',{name:'Use third-party model',exact:true}).click()),{role:'image',provider:'primary',model:presets.image[0],capability_mapping:'image-alternate',revision:doc.revision,resourcesRevision:doc.resourcesRevision});
      await open('image');await commit(()=>picker.getByRole('button',{name:'Use text model',exact:true}).click());
      await open('image');const beforeClose=writes.length;await page.keyboard.press('Escape');assert.equal(writes.length,beforeClose,'closing optional configuration never saves');
      for(const provider of media.providers)provider.default_mappings.image='image-map';

      await page.setViewportSize({width:390,height:640});if(entrance==='chat')await page.getByRole('button',{name:'Expand Conversation',exact:true}).click();
      // Measure the first populated layout before ResizeObserver can mask an overlap.
      const firstLayout=await picker.evaluateHandle(panel=>{
        const sample={bottom:NaN};
        const observer=new MutationObserver(()=>{
          if(!panel.matches(':popover-open')||!panel.querySelector('[data-media-form=dedicated]'))return;
          sample.bottom=panel.getBoundingClientRect().bottom;
          observer.disconnect();
        });
        observer.observe(panel,{childList:true,subtree:true});
        return sample;
      });
      await open('image');const bounds=(await picker.boundingBox())!,controls=(await composer.locator('.composer-options').boundingBox())!;
      const {bottom}=await firstLayout.jsonValue();await firstLayout.dispose();
      assert.ok(bottom<=controls.y,JSON.stringify({entrance,bottom,controls}));
      assert.match(await imageButton.innerText(),/Images/);assert.equal(await imageButton.getAttribute('title'),'Images · Text model');
      await picker.getByText('Using text model · fixture-text',{exact:true}).waitFor();
      assert.ok(bounds.x>=0&&bounds.y>=0&&bounds.x+bounds.width<=390&&bounds.y+bounds.height<=640,JSON.stringify(bounds));
      assert.ok(bounds.y+bounds.height<=controls.y||bounds.y>=controls.y+controls.height,'automatic image panel does not cover role controls');
      await screenshot(page,folder,'media-automatic-'+entrance+'-mobile.png');
      await expandThirdParty();await form.locator('.media-presets button').waitFor();
      await form.getByRole('button',{name:'Use third-party model',exact:true}).scrollIntoViewIfNeeded();
      await screenshot(page,folder,'media-third-party-'+entrance+'-mobile.png');await page.keyboard.press('Escape');
      const beforeCodex=writes.length,beforeCatalogs=catalogReads;
      const bundledCatalogs:string[]=[];
      page.on('request',request=>{
        const url=new URL(request.url());
        if(url.pathname.endsWith('/composer')&&url.searchParams.get('catalogs')==='media')bundledCatalogs.push(url.pathname);
      });
      media.image_route='codex';
      doc.vision.primaryImage=true;doc.vision.route='disabled';doc.vision.mode='disabled';doc.vision.model=null;doc.vision.current=null;
      if(doc.applied)doc.applied.vision={...doc.vision};
      fixture.revision++;
      await page.reload();
      await imageButton.locator('.composer-option-detail').filter({hasText:'Built-in'}).waitFor({state:'attached'});
      for(const width of [390,1440]){
        await page.setViewportSize({width,height:width===390?640:900});
        await open('image');
        await picker.getByText('Built-in · Codex subscription',{exact:true}).waitFor();
        await picker.getByText(/using your Codex plan/).waitFor();
        await picker.getByText(/Vision → Use text model/).waitFor();
        assert.equal(await thirdParty.evaluate(el=>(el as HTMLDetailsElement).open),false);
        assert.equal(await picker.evaluate(el=>el.scrollWidth<=el.clientWidth),true);
        await screenshot(page,folder,'media-codex-'+entrance+'-'+width+'.png');
        assert.equal(catalogReads,beforeCatalogs,'the subscription route does not load third-party catalogs');
        assert.deepEqual(bundledCatalogs,[],'the subscription status does not bundle cached third-party catalogs');
        if(width===1440){
          await expandThirdParty();
          await form.locator('.media-presets button').first().waitFor();
          assert.ok(catalogReads>beforeCatalogs);
        }
        await page.keyboard.press('Escape');
      }
      assert.equal(writes.length,beforeCodex);
      await message.fill('Inspect this screenshot');
      const png=await page.screenshot({clip:{x:0,y:0,width:2,height:2}});
      await composer.locator('input[type=file]').setInputFiles({name:'note.png',mimeType:'image/png',buffer:png});
      const send=composer.locator('button[type=submit]');
      assert.ok(await send.isDisabled());
      await composer.getByRole('button',{name:'Choose vision model'}).click();
      await picker.getByRole('button',{name:'Use text model',exact:true}).waitFor();
      await page.keyboard.press('Escape');
      assert.equal(await message.inputValue(),'Inspect this screenshot');
      if(entrance==='mission'){
        const refresh=async()=>{
          fixture.revision++;
          const reply=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/missions');
          await page.evaluate(()=>document.dispatchEvent(new Event('workspace-page-change')));
          await reply;
        };
        fixture.workers[0].ready=false;
        doc.applied!.vision.route='primary_direct';
        doc.queued=true;doc.update.status='queued';
        await refresh();
        const hint=composer.getByRole('button',{name:'Choose vision model'});
        await hint.waitFor();
        assert.ok(await send.isDisabled(),'queued Off takes effect before delivery');
        doc.applied!.vision.route='disabled';doc.vision.route='primary_direct';doc.update.status='applying';
        await refresh();await hint.waitFor({state:'hidden'});
        assert.ok(await send.isEnabled(),'queued On permits the next image');
        doc.queued=false;doc.pendingReopen=true;doc.update.status='pending_reopen';
        await refresh();await hint.waitFor();
        assert.ok(await send.isDisabled(),'a reopen-only change cannot enable the current Session');
        assert.equal(await message.inputValue(),'Inspect this screenshot');
      }
      await composer.getByRole('button',{name:'Remove image'}).click();
      assert.ok(await send.isEnabled());
      assert.deepEqual(errors,[]);
    }catch(error){await screenshot(page,folder,'media-automatic-'+entrance+'-failure.png');throw error;}
    finally {release();await page.close();}
  }
}
