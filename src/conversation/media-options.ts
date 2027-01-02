import type {ComposerEdit,ComposerSettings,MediaRole,MediaSettings} from '../../shared/composer.js';
import type {CatalogRead} from './model-options.js';
import {icon,node} from '../dom.js';

export const mediaLabels={image:'Images',speech:'Generate speech',transcription:'Transcribe audio'};
export function mediaButtons(options:HTMLElement,open:(button:HTMLButtonElement,role:MediaRole)=>void) {
  for(const role of ['image','speech','transcription'] as const) {
    const button=node('button','composer-option composer-media-option');button.type='button';button.dataset.role=role;
    button.setAttribute('aria-label',mediaLabels[role]);button.setAttribute('aria-haspopup','dialog');button.setAttribute('aria-expanded','false');
    button.append(icon(role));
    if(role==='image')button.append(node('span','composer-option-label','Images'),node('span','composer-option-detail','Unavailable'));
    button.onclick=()=>open(button,role);options.append(button);
  }
}
export function mediaLabelsUpdate(options:HTMLElement,settings:MediaSettings|undefined) {
  for(const role of ['image','speech','transcription'] as const) {
    const button=options.querySelector<HTMLButtonElement>(`[data-role=${role}]`);if(!button)continue;
    const detail=role!=='image'?settings?.[role].model??'Off':
      !settings?.image_capabilities.generation?settings?.image_capabilities.editing?'Edit only':'Unavailable':
      settings.image_route==='codex'?'Built-in':settings.image_route==='text_model'?'Text model':settings.image.model!;
    const active=String(role==='image'?!!settings&&settings.image_route!=='unavailable':!!settings?.[role].model);
    if(button.dataset.active!==active)button.dataset.active=active;
    const title=mediaLabels[role]+' · '+detail;
    if(button.title!==title){
      button.title=title;
      if(role==='image')button.querySelector('.composer-option-detail')!.textContent=detail;
    }
  }
}

function choice(label:string,active:boolean,key:string,click:()=>void,symbol:string) {
  const button=node('button','picker-choice');button.type='button';button.setAttribute('aria-pressed',String(active));
  button.value=label;button.append(icon(symbol),node('span','',label));
  button.dataset.mediaFocus=key;button.onclick=click;return button;
}

export function mediaOptions(root:HTMLElement,doc:ComposerSettings,role:MediaRole,save:(edit:ComposerEdit)=>void,catalogs:CatalogRead) {
  const settings=doc.media;
  if(!settings){root.replaceChildren(node('p','picker-note','Media configuration is unavailable.'));return;}
  const drafts=new Map([...root.querySelectorAll<HTMLInputElement>('input[data-media-focus]')].map(input=>[input.dataset.mediaFocus!,input.value]));
  const previous=root.querySelector<HTMLFormElement>('[data-media-form=dedicated]');
  const details=new Map([...root.querySelectorAll<HTMLDetailsElement>('details[data-media-details]')].map(item=>[item.dataset.mediaDetails!,item.open]));
  const active=root.contains(document.activeElement)?document.activeElement as HTMLElement:null;
  const focus=active?.dataset.mediaFocus,selection=active instanceof HTMLInputElement?[active.selectionStart,active.selectionEnd] as const:null;
  const selected=settings[role],{revision,resourcesRevision}=doc;
  const defaultProviders=settings.providers.filter(item=>item.default_mappings[role]!==null);
  const initialProvider=selected.provider??defaultProviders.find(item=>item.id===doc.provider)?.id??(defaultProviders.length===1?defaultProviders[0].id:'');
  let provider=previous?previous.dataset.provider!:initialProvider;
  let mapping=previous?previous.dataset.mapping!:selected.capability_mapping??settings.providers.find(item=>item.id===provider)?.default_mappings[role]??'';
  let mappingChosen=previous?.dataset.mappingChosen==='true',modelChosen=previous?previous.dataset.modelChosen==='true':selected.model!==null;
  const form=node('form','media-selection'),connections=node('div','picker-models'),mappings=node('div','picker-routing'),normal=node('div','picker-models media-presets'),custom=node('div','picker-models media-model-candidates');
  form.setAttribute('aria-label',role==='image'?'Third-party image model':mediaLabels[role]);form.dataset.mediaForm='dedicated';
  const connection=node('p','picker-note'),chosen=node('p','media-model-selection');
  const modelLabel=node('label','','Custom model ID'),model=node('input');model.dataset.mediaFocus='dedicated-model';
  model.value=drafts.get('dedicated-model')??selected.model??'';model.autocomplete='off';model.spellcheck=false;modelLabel.append(model);
  const searchLabel=node('label','','Search all model IDs'),search=node('input');search.type='search';search.dataset.mediaFocus='dedicated-search';search.value=drafts.get('dedicated-search')??'';searchLabel.append(search);
  const advanced=node('details','media-advanced');advanced.dataset.mediaDetails='advanced';advanced.open=details.get('advanced')??false;
  const advancedSummary=node('summary','','Advanced');advancedSummary.prepend(icon('settings'));advancedSummary.dataset.mediaFocus='advanced';advanced.append(advancedSummary);
  const mappingChoices=settings.mappings.filter(item=>item[role]);
  const submit=node('button','small-button',role==='image'?'Use third-party model':'Use this model');submit.type='submit';submit.dataset.mediaFocus='dedicated-submit';
  function updateSelection() {
    form.dataset.provider=provider;form.dataset.mapping=mapping;form.dataset.mappingChosen=String(mappingChosen);form.dataset.modelChosen=String(modelChosen);
    connection.textContent=provider?'Connection · '+provider:'Choose a connection in Advanced.';
    chosen.textContent=model.value?(settings!.presets[role].includes(model.value)?'Model · ':'Custom model · ')+model.value:'Choose a model.';
    for(const button of connections.querySelectorAll('button'))button.setAttribute('aria-pressed',String(button.value===provider));
    for(const button of mappings.querySelectorAll('button'))button.setAttribute('aria-pressed',String(button.value===mapping));
    for(const list of [normal,custom])for(const button of list.querySelectorAll('button'))button.setAttribute('aria-pressed',String(button.value===model.value));
    submit.disabled=!provider||!mapping||!model.value.trim();
  }
  function renderModels() {
    normal.replaceChildren();custom.replaceChildren();
    advanced.ontoggle=search.oninput=null;
    const current=settings!.providers.find(item=>item.id===provider);
    search.disabled=!current?.catalog;
    if(!current){updateSelection();return;}
    const notice=!current.catalog?'Enter a custom model ID in Advanced.':catalogs.pending.has(current.id)?'Reading models…':Object.hasOwn(catalogs.errors,current.id)?catalogs.errors[current.id]:undefined;
    if(notice!==undefined){const status=node('p','picker-note',notice);status.setAttribute('role','status');normal.append(status);updateSelection();return;}
    const entries=catalogs.catalogs[current.id],presets=entries.filter(item=>settings!.presets[role].includes(item.slug));
    if(!modelChosen&&!model.value)model.value=presets[0]?.slug??'';
    const button=(item:typeof entries[number],kind:string)=>{const row=choice(item.slug,model.value===item.slug,JSON.stringify([kind,provider,item.slug]),()=>{model.value=item.slug;modelChosen=true;updateSelection();},role);row.title=item.display_name;return row;};
    normal.append(...presets.map(item=>button(item,'preset')));
    if(!presets.length)normal.append(node('p','picker-note','No preset models are advertised for this operation. Use a custom model in Advanced.'));
    function candidates(){
      if(!advanced.open)return;
      const query=search.value.trim().toLocaleLowerCase();
      custom.replaceChildren(...entries.filter(item=>[item.slug,item.display_name].some(value=>value.toLocaleLowerCase().includes(query))).map(item=>button(item,'custom')));
      if(!custom.childElementCount)custom.append(node('p','picker-note',entries.length?'No matching model IDs.':'This connection advertises no model IDs.'));
    }
    search.oninput=advanced.ontoggle=candidates;
    candidates();
    updateSelection();
  }
  model.oninput=()=>{modelChosen=true;updateSelection();};
  connections.append(...settings.providers.map(item=>choice(item.id,provider===item.id,'provider-'+item.id,()=>{
    provider=item.id;if(!mappingChosen)mapping=item.default_mappings[role]??'';if(!modelChosen)model.value='';renderModels();
  },'domains')));
  mappings.append(...mappingChoices.map(item=>choice(item.id,mapping===item.id,'mapping-'+item.id,()=>{mapping=item.id;mappingChosen=true;updateSelection();},'grid')));
  advanced.append(node('h4','','Connection'),connections,modelLabel,searchLabel,node('p','picker-note','All catalog IDs are shown below. Custom models must support this media operation.'),custom,node('h4','','Capability mapping'),mappings);
  if(!mappingChoices.length){const link=node('a','picker-config-link','Configuration → Capabilities');link.href='/configuration?section=capabilities';advanced.append(node('p','picker-note','No compatible capability mapping is configured.'),link);}
  form.append(connection,normal,chosen,submit,advanced);
  form.onsubmit=event=>{event.preventDefault();if(!submit.disabled)save({role,provider,model:model.value.trim(),capability_mapping:mapping,revision,resourcesRevision});};
  root.replaceChildren();
  if(role==='image') {
    const route=settings.image_route;
    const status=node('p','media-route',route==='codex'?'Built-in · Codex subscription':
      route==='text_model'?'Using text model · '+doc.current.model:route==='dedicated'?'Third-party · '+settings.image.model:'No image generator is active in this session.');
    status.setAttribute('role','status');
    if(route==='codex') {
      const card=node('div','media-built-in');
      status.prepend(icon('check'));
      const action=settings.image_capabilities.editing?'Generate or edit images':'Generate images';
      card.append(status,node('p','picker-note',action+' in chat using your Codex plan.'));
      if(doc.vision.route==='disabled'&&doc.vision.primaryImage) {
        const hint=node('p','picker-note','For references, choose Vision → Use text model.');
        hint.prepend(icon('vision'));card.append(hint);
      }
      root.append(card);
    } else root.append(status);
    if(route==='unavailable') {
      const reason=settings.hosted_image.availability==='api_required'?'This connection has no built-in image route.':
        settings.hosted_image.availability==='shared'?'Image generation is enabled in shared settings only.':
        'Image generation is off in this session’s capability mapping.';
      root.append(node('p','picker-note',reason+' Choose a compatible connection or a third-party image model.'));
    }
    if(settings.image_capabilities.editing&&!settings.image_capabilities.generation)root.append(node('p','picker-note','This third-party model supports image editing only. New image generation is unavailable.'));
    if(settings.image_route==='text_model'&&settings.hosted_image.model!==null)root.append(node('p','picker-note','Saved image model override · '+settings.hosted_image.model+'. Use text model to restore the provider default.'));
    if(selected.provider||settings.hosted_image.model!==null)root.append(choice('Use text model',false,'image-reset',()=>save({role:'image',provider:null,revision,resourcesRevision}),'text'));
    const thirdParty=node('details','media-third-party');thirdParty.dataset.mediaDetails='third-party';thirdParty.open=details.get('third-party')??false;
    const summary=node('summary','','Third-party image model');summary.prepend(icon('image'));summary.dataset.mediaFocus='third-party';thirdParty.append(summary,form);root.append(thirdParty);
    if(catalogs.loadThirdParty) {
      updateSelection();
      thirdParty.addEventListener('toggle',catalogs.loadThirdParty,{once:true});
      return;
    }
  }else root.append(form,choice('Off',!selected.provider,'dedicated-off',()=>save({role,provider:null,revision,resourcesRevision}),'close'));
  renderModels();
  if(focus){const next=root.querySelector<HTMLElement>('[data-media-focus="'+CSS.escape(focus)+'"]');next?.focus({preventScroll:true});
    if(selection&&next instanceof HTMLInputElement)next.setSelectionRange(...selection);}
}
