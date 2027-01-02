import type {ComposerEdit, ComposerProvider, ComposerSelection, ComposerSettings, ConfigurationUpdate, VisionSelection,MediaRole} from '../../shared/composer.js';
import {mediaOptions} from './media-options.js';
import type {CatalogModel,ModelCatalogs} from '../../shared/model-catalog.js';
import {effortLabel, effortScale} from '../configuration/fields.js';
import {icon, node, selectControl, waitMark} from '../dom.js';

export type ModelRole = 'text' | 'vision' | MediaRole;
export interface CatalogRead {catalogs:ModelCatalogs; errors:Record<string,string>;pending:Set<string>;loadThirdParty?:()=>void}

// Several saved connections can finish in one frame. Show partial results on
// the next paint, or render the complete directory immediately if it is ready.
export function catalogFrames(render:(state:CatalogRead)=>void) {
  let frame=0;
  return (state:CatalogRead)=>{
    cancelAnimationFrame(frame);
    if(state.pending.size)frame=requestAnimationFrame(()=>render(state));
    else render(state);
  };
}

/** Both conversation entrances describe the same model selection and display state. */
export function renderModelLabels(options:HTMLElement,text:ComposerSelection,vision:VisionSelection|null,update:ConfigurationUpdate,applied:boolean) {
  const prefix=applied?'Active · ':'Saved · ';
  function label(role:ModelRole,name:string,detail:string,title:string) {
    const button=options.querySelector<HTMLButtonElement>(`[data-role=${role}]`)!;
    const caption=button.querySelector('.composer-option-label')!,info=button.querySelector('.composer-option-detail')!;
    if(caption.textContent!==name)caption.textContent=name;
    if(info.textContent!==detail)info.textContent=detail;
    if(button.title!==prefix+title)button.title=prefix+title;
  }
  const effort=text.effort?effortLabel(text.effort):'Default effort';
  label('text',text.model,effort,'Text model · '+text.model+' · '+effort);
  const shared=vision?.route==='primary_direct';
  const detail=shared?'Text model':vision?.route==='unavailable'?'Unavailable':vision?.model?'Vision':'Off';
  label('vision',shared?'Vision':vision?.model??'Vision',detail,
    shared?'Vision · Shared with text model · '+text.model+' · '+effort:'Vision model · '+(vision?.model??detail));
  let status=options.querySelector<HTMLElement>('.composer-configuration-status');
  if(status&&options.dataset.update===update.status&&status.title===update.message)return;
  options.dataset.queued=String(update.status==='queued');
  options.dataset.update=update.status;
  if(!status){status=node('span','composer-configuration-status');status.setAttribute('role','status');options.prepend(status);}
  const labels:Record<ConfigurationUpdate['status'],string>={saved:'Saved only',queued:'Update queued',applying:'Applying…',applied:'Applied',
    rejected:'Not applied',failed:'Update failed',pending_reopen:'Reopen needed'};
  status.textContent=labels[update.status];status.title=update.message;status.hidden=update.status==='applied';
}

export async function readModelCatalogs(doc:ComposerSettings,role:ModelRole,read:(provider:string)=>Promise<CatalogModel[]>,
    changed?:(state:CatalogRead)=>void):Promise<CatalogRead> {
  const primary=doc.providers.filter(p=>p.id===doc.provider);
  const providers=role==='text'?doc.providers:role==='vision'?[...doc.vision.providers,...primary]:
    doc.media?.providers??[];
  const catalogs:ModelCatalogs=Object.assign(Object.create(null),doc.catalogs);
  const ids=[...new Set(providers.filter(p=>p.catalog&&!p.retained&&!Object.hasOwn(catalogs,p.id)).map(p=>p.id))];
  const state:CatalogRead={catalogs,errors:Object.create(null),pending:new Set(ids)};
  changed?.(state);
  await Promise.all(ids.map(async id=>{
    try{state.catalogs[id]=await read(id);}
    catch(error){state.errors[id]=error instanceof Error?error.message:String(error);}
    state.pending.delete(id);changed?.(state);
  }));
  return state;
}

function option(label: string, active: boolean, click: () => void, symbol?: string) {
  const button = node('button', 'picker-choice');
  button.type = 'button';
  button.setAttribute('aria-pressed', String(active));
  if (symbol) button.append(icon(symbol));
  button.append(node('span', '', label));
  button.onclick = click;
  return button;
}

const compactTokens = new Intl.NumberFormat('en',{notation:'compact',maximumFractionDigits:1});
const pageSize=48;
type ChooseModel=(item:ComposerProvider,model:string,effort:string|null,manual?:true)=>void;

function connectionPicker(providers:ComposerProvider[],label:string,key:string) {
  const menu=selectControl();
  menu.setAttribute('aria-label',label);menu.dataset.modelChoice=key;
  for(const item of providers)menu.add(new Option(item.id,item.id));
  return menu;
}

function modelList(root:HTMLElement,providers:ComposerProvider[],selected:string|null,selection:ComposerSelection|null,role:ModelRole,
                   {catalogs,errors,pending}:CatalogRead,choose:ChooseModel) {
  const library=node('div','picker-library'),tools=node('div','picker-toolbar'),list=node('div','picker-models');
  const search=node('input','picker-search'),filter=connectionPicker(providers,'Filter by connection','filter');
  search.type='search';search.autocomplete='off';search.spellcheck=false;search.placeholder='Find a model';
  search.setAttribute('aria-label','Search models');search.dataset.modelChoice='search';
  search.value=root.querySelector<HTMLInputElement>('.picker-search')?.value??'';
  const field=node('label','picker-find'),count=node('small','picker-match-count');
  count.setAttribute('aria-live','polite');
  field.append(icon('search'),search,count);tools.append(field);
  filter.className='picker-filter';
  filter.add(new Option('All providers','',true,true),0);
  const lastFilter=root.querySelector<HTMLSelectElement>('.picker-filter')?.value;
  if(lastFilter&&providers.some(item=>item.id===lastFilter))filter.value=lastFilter;
  if(providers.length>1)tools.append(filter);
  library.append(tools);
  const manual=providers.filter(p=>!p.retained&&(p.manual||(!p.catalog&&p.id===selected)));
  if(manual.length) {
    const edit=node('button','picker-add-id','ID'),form=node('form','picker-custom');
    const provider=connectionPicker(manual,'API connection','manual-connection'),box=node('input'),use=node('button','picker-use','Use ID'),hint=node('small');
    const old=root.querySelector<HTMLFormElement>('.picker-custom');
    edit.type='button';edit.prepend(icon('plus'));edit.title='Custom model ID…';edit.setAttribute('aria-label',edit.title);
    edit.dataset.modelChoice='manual';tools.append(edit);
    form.hidden=!old||old.hidden;edit.setAttribute('aria-expanded',String(!form.hidden));
    const previous=old?.querySelector('select')?.value;
    const selectedAPI=manual.find(p=>p.id===(previous??selected))??manual[0];
    provider.value=selectedAPI.id;
    box.type='text';box.setAttribute('aria-label','Model ID');box.placeholder='Model or deployment ID';
    box.autocomplete='off';box.spellcheck=false;box.required=true;box.enterKeyHint='go';box.dataset.modelChoice='manual-id';
    box.value=old?.querySelector('input')?.value??'';
    box.oninput=()=>box.setCustomValidity('');
    box.onkeydown=e=>{if(e.key==='Enter'&&(e.isComposing||e.keyCode===229))e.preventDefault();};
    const describe=()=>{
      const item=manual[provider.selectedIndex];
      provider.title=item.id;
      hint.textContent='Uses '+item.id+' capabilities · '+(item.effort?effortLabel(item.effort)+' effort':'Provider default');
    };
    provider.onchange=describe;describe();
    edit.onclick=()=>{
      form.hidden=!form.hidden;edit.setAttribute('aria-expanded',String(!form.hidden));
      if(form.hidden)return;
      if(manual.some(item=>item.id===filter.value))provider.value=filter.value;
      if(!box.value)box.value=search.value.trim();
      describe();box.focus();box.select();
    };
    form.onsubmit=e=>{
      e.preventDefault();
      const model=box.value.trim(),item=manual[provider.selectedIndex];
      if(!model){box.setCustomValidity('Enter a model ID.');box.reportValidity();return;}
      if(item.manual)choose(item,model,null,true);
      else choose(item,model,selection?.effort??item.effort);
    };
    provider.hidden=manual.length===1;
    form.append(provider,box,use,hint);library.append(form);
  }
  const previousList=root.querySelector<HTMLElement>('.picker-models');
  let limit=Number(previousList?.dataset.limit??pageSize);
  const modality=role==='vision'?'image':'text';
  type Candidate={item:ComposerProvider;model:CatalogModel;active:boolean;compatible:boolean;terms:string;card?:HTMLButtonElement};
  const candidates:Candidate[]=[];
  for(const item of providers) {
    const models:CatalogModel[]=item.catalog?catalogs[item.id]??[]:[{slug:item.model,display_name:item.model}];
    for(const model of models) {
      const active=item.id===selected&&selection?.model===model.slug;
      const compatible=!model.input_modalities||model.input_modalities.includes(modality);
      candidates.push({item,model,active,compatible,terms:[item.id,model.slug,model.display_name].join(' ').toLocaleLowerCase()});
    }
  }
  const longList=candidates.length>5;
  candidates.sort((a,b)=>Number(b.active)-Number(a.active)||Number(b.compatible)-Number(a.compatible)||
    Number(b.item.id===selected)-Number(a.item.id===selected)||
    Number(b.item.model===b.model.slug)-Number(a.item.model===a.model.slug));
  function render() {
    filter.title=filter.selectedOptions[0].text;
    const words=search.value.trim().toLocaleLowerCase().split(/\s+/);
    const visible=(id:string)=>!filter.value||filter.value===id;
    const matches=candidates.filter(row=>visible(row.item.id)&&words.every(word=>row.terms.includes(word)));
    count.hidden=!longList;
    count.textContent=String(matches.length);
    count.title=matches.length===1?'1 matching model':matches.length+' matching models';
    list.dataset.limit=String(limit);
    const content=document.createDocumentFragment();
    for(const item of providers)if(visible(item.id)&&item.catalog&&!catalogs[item.id]?.length) {
      const text=pending.has(item.id)?'Reading models…':errors[item.id]??'No models advertised.';
      const note=node('p','picker-note',item.id+' · '+text);
      note.setAttribute('role','status');if(pending.has(item.id))note.prepend(waitMark());
      content.append(note);
    }
    // A catalogue read owns its cards and their selection handlers. Only
    // materialize visible matches and keep them while this directory is open.
    for(const row of matches.slice(0,limit)) {
      if(row.card){content.append(row.card);continue;}
      const {item,model,active,compatible}=row;
      const levels=model.supported_reasoning_levels??[];
      const preferred=active?selection!.effort:item.effort;
      const effort=!item.catalog||preferred===null||levels.some(level=>level.effort===preferred)?preferred:
        levels.some(level=>level.effort===model.default_reasoning_level)?model.default_reasoning_level!:null;
      const button=option(model.slug,active,()=>choose(item,model.slug,effort));
      button.setAttribute('aria-label',model.slug+(providers.length>1?' · '+item.id:''));
      button.dataset.modelChoice=JSON.stringify(['model',item.id,model.slug]);
      button.title=[model.display_name,item.id,model.context_window?model.context_window.toLocaleString()+' token context':null,
        model.input_modalities?.join(' + ')].filter(Boolean).join(' · ');
      if(active)button.prepend(icon('check'));
      const meta=node('small');
      if(providers.length>1)meta.append(node('span','picker-owner',item.id));
      if(model.input_modalities?.includes('image'))meta.append(icon('vision'));
      if(model.context_window)meta.append(node('span','picker-window',compactTokens.format(model.context_window)));
      if(item.retained){meta.append('Session only');button.disabled=true;button.title='This connection is retained only in this Session.';}
      if(!compatible){button.disabled=true;button.title='This model does not accept '+modality+' input.';}
      if(meta.hasChildNodes())button.append(meta);
      row.card=button;
      content.append(button);
    }
    if(matches.length>limit) {
      const more=node('button','picker-more','Show more · '+(matches.length-limit)+' remaining');
      more.type='button';more.onclick=()=>{
        const before=limit;limit+=pageSize;render();
        list.querySelectorAll<HTMLButtonElement>('.picker-choice')[before].focus();
      };
      content.append(more);
    }
    if(!content.childNodes.length)content.append(node('p','picker-note','No matching models.'));
    list.replaceChildren(content);
  }
  search.oninput=filter.onchange=()=>{
    // The picker opens above the composer. Keep the toolbar in place as results shrink.
    if(!filter.value&&!search.value)list.style.height='';
    else list.style.height ||= getComputedStyle(list).height;
    limit=pageSize;render();list.scrollTop=0;
  };
  search.onkeydown=event=>{
    if(event.isComposing||event.keyCode===229)return;
    if(event.key==='ArrowDown'||event.key==='Enter'){
      event.preventDefault();
      const first=list.querySelector<HTMLButtonElement>('button:enabled');
      if(event.key==='Enter')first?.click();else first?.focus();
    }
  };
  render();library.append(list);
  return library;
}

function effortOptions(current: ComposerProvider,{catalogs,errors,pending}:CatalogRead,choose: (effort: string | null) => void) {
  if(current.retained)return [node('p','picker-note','Choose a shared connection to change this Session’s model settings.')];
  if(pending.has(current.id))return [node('p','picker-note','Reading this model’s advertised reasoning levels…')];
  if(Object.hasOwn(errors,current.id))return [node('p','picker-note','Refresh models to retry this connection before changing reasoning effort.')];
  const catalog=current.catalog?catalogs[current.id].find(model=>model.slug===current.model):undefined;
  const levels=catalog?.supported_reasoning_levels?.map(level=>level.effort)??[];
  const notes:HTMLElement[]=[];
  if(current.catalog&&!catalog)notes.push(node('p','picker-note','The current model is not in this catalog. Choose an available model to change reasoning effort.'));
  else if(!catalog?.supported_reasoning_levels)notes.push(node('p','picker-note','This model does not advertise reasoning levels. Only the provider default can be selected here.'));
  else if(!levels.length)notes.push(node('p','picker-note','This model advertises no configurable reasoning levels.'));
  if(current.effort!==null&&!levels.includes(current.effort))notes.push(node('p','picker-note','Saved effort '+effortLabel(current.effort)+' is not advertised for this model. Choose a supported level or provider default.'));
  if(catalog?.default_reasoning_level)notes.push(node('small','picker-default','Default · '+effortLabel(catalog.default_reasoning_level)));
  return [...notes,...[...new Set([null, ...levels, current.effort])].map(level => {
    const row = option(level ? effortLabel(level) : 'Provider default', level === current.effort, () => choose(level));
    row.dataset.modelChoice=JSON.stringify(['effort',current.id,level]);
    row.disabled=!!current.catalog&&!catalog||level!==null&&!levels.includes(level);
    if(row.disabled)row.title='Not advertised by the current model catalog.';
    else if(level)row.title=catalog?.supported_reasoning_levels?.find(item=>item.effort===level)?.description??'';
    const scale = level && effortScale(level);
    if (scale) row.append(scale);
    return row;
  })];
}

function sections(root: HTMLElement, label: string, main: () => Node[], effort?: () => Node[]) {
  root.replaceChildren(node('h4', '', label), ...main());
  if (effort) {
    const levels = node('div', 'picker-effort');
    levels.setAttribute('role', 'group');
    levels.setAttribute('aria-label', 'Reasoning effort');
    levels.append(...effort());
    const heading=node('h4','picker-effort-title','Reasoning effort'),note=levels.querySelector('.picker-default');
    if(note){note.setAttribute('aria-hidden','true');heading.append(note);}
    root.append(heading,levels);
  }
}

export function modelOptions(root: HTMLElement, doc: ComposerSettings, role: ModelRole, save: (edit: ComposerEdit) => void, close: () => void,catalogs:CatalogRead,onConfigure?:()=>void) {
  if(role!=='text'&&role!=='vision'){mediaOptions(root,doc,role,save,catalogs);return;}
  const control=document.activeElement as HTMLElement;
  const focus=root.contains(control)?control.dataset.modelChoice:undefined;
  const scrollTop=root.querySelector('.picker-models')?.scrollTop??0;
  function restore() {
    const list=root.querySelector('.picker-models');
    if(list&&scrollTop)list.scrollTop=scrollTop;
    if(!focus)return;
    const next=root.querySelector<HTMLElement>('[data-model-choice="'+CSS.escape(focus)+'"]');
    next?.focus({preventScroll:true});
    if(control instanceof HTMLInputElement&&next instanceof HTMLInputElement)next.setSelectionRange(control.selectionStart,control.selectionEnd);
  }
  const current = {...doc.providers.find(provider => provider.id === doc.provider)!,...doc.current};
  const {revision,resourcesRevision} = doc;
  if (role === 'text') {
    const choose:ChooseModel=(item,model,effort,manual)=>save({role:'text',revision,resourcesRevision,provider:item.id,model,effort,manual});
    sections(root, 'Model', () => [
      node('p','picker-note picker-selected','Selected · '+current.model+' · '+(current.effort?effortLabel(current.effort):'Provider default')),
      ...(doc.applied&&doc.update.status!=='applied'?[node('p','picker-note','Active · '+doc.applied.current.model+' · '+
        (doc.applied.current.effort?effortLabel(doc.applied.current.effort):'Provider default'))]:[]),
      ...(doc.textOnlyProviders?[node('p','picker-note','Set Vision to Automatic to use text-only connections · '+doc.textOnlyProviders.join(', '))]:[]),
      modelList(root,doc.providers,doc.provider,current,role,catalogs,choose)],
      () => effortOptions(current,catalogs, effort => choose(current, current.model, effort)));
    restore();
    return;
  }

  const vision = doc.vision;
  const modes = node('div', 'picker-routing');
  const list = modelList(root,vision.providers,vision.provider,vision.route==='secondary_tool'?vision.current:null,role,catalogs,(item,model,effort,manual)=>{
    save({role:'vision', revision, resourcesRevision, mode:'secondary_tool', provider:item.id,model,effort,manual});
  });
  const routes = [
    ['auto', 'Automatic', 'settings'], ['primary_direct', 'Use text model', 'text'],
    ['secondary_tool', 'Dedicated model', 'vision'], ['disabled', 'Off', 'close'],
  ] as const;
  for (const [mode, label, symbol] of routes) {
    const button = option(label, mode === vision.mode, () => {
      if (mode === vision.mode) { close(); return; }
      let provider = vision.provider;
      if (mode === 'secondary_tool' && !provider) {
        if (vision.providers.length !== 1) { list.querySelector('input')?.focus(); return; }
        provider = vision.providers[0].id;
      }
      save({role:'vision', revision, resourcesRevision, mode, provider});
    }, symbol);
    button.dataset.modelChoice=JSON.stringify(['route',mode]);
    button.disabled = (mode === 'primary_direct' && !vision.primaryImage) || (mode === 'secondary_tool' && !vision.providers.length);
    modes.append(button);
  }
  const description = vision.route === 'primary_direct' ? 'Images use the text model · ' + vision.model
    : vision.route === 'secondary_tool' ? 'Images use the dedicated model · ' + vision.model
    : vision.route === 'disabled' ? 'Image input is off for this Session.' : vision.providers.length?'Choose a dedicated vision model below.':'No configured provider can receive images.';
  let link:HTMLElement;
  if(onConfigure){
    const button=node('button','picker-config-link','Configure an image-capable provider');button.type='button';
    button.onclick=()=>{close();onConfigure();};link=button;
  }else{
    const anchor=node('a','picker-config-link','Configure an image-capable provider');anchor.href='/configuration?section=providers';link=anchor;
  }
  const direct = vision.route === 'primary_direct';
  const active = direct ? current : vision.route === 'secondary_tool' ? {...vision.providers.find(item => item.id === vision.provider)!,...vision.current!} : undefined;
  sections(root, 'Image routing', () => [modes, node('p', 'picker-note', description),
    ...(doc.applied&&doc.update.status!=='applied'?[node('p','picker-note','Active vision · '+(doc.applied.vision.model??'Off')+' · '+
      (doc.applied.vision.current?.effort?effortLabel(doc.applied.vision.current.effort):'Provider default'))]:[]),
    node('h4', '', 'Dedicated vision providers'),
    vision.providers.length ? list : link], active && (() => [
      node('p', 'picker-note', (direct ? 'Shared with the text model · ' : 'Dedicated vision model · ') + active.model),
      ...effortOptions(active,catalogs, effort => {
        if (direct) save({role:'text', revision, resourcesRevision, provider:current.id, model:current.model, effort});
        else save({role:'vision', revision, resourcesRevision, provider:active.id, mode:vision.mode, model:active.model, effort});
      }),
    ]));
  restore();
}
