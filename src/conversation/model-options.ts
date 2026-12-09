import type {ComposerEdit, ComposerProvider, ComposerSelection, ComposerSettings, ConfigurationUpdate, VisionSelection,MediaRole} from '../../shared/composer.js';
import {mediaOptions} from './media-options.js';
import type {CatalogModel,ModelCatalogs} from '../../shared/model-catalog.js';
import {effortLabel, effortScale} from '../configuration/fields.js';
import {icon, node} from '../dom.js';

export type ModelRole = 'text' | 'vision' | MediaRole;
export interface CatalogRead {catalogs:ModelCatalogs; errors:Record<string,string>;pending:Set<string>}

/** Both conversation entrances describe the same model selection and display state. */
export function renderModelLabels(options:HTMLElement,text:ComposerSelection,vision:VisionSelection|null,update:ConfigurationUpdate,applied:boolean) {
  const prefix=applied?'Active · ':'Saved · ';
  function label(role:ModelRole,name:string,detail:string,title:string) {
    const button=options.querySelector<HTMLButtonElement>(`[data-role=${role}]`)!;
    button.querySelector('.composer-option-label')!.textContent=name;
    button.querySelector('.composer-option-detail')!.textContent=detail;
    button.title=prefix+title;
  }
  const effort=text.effort?effortLabel(text.effort):'Default effort';
  label('text',text.model,effort,'Text model · '+text.model+' · '+effort);
  const shared=vision?.route==='primary_direct';
  const detail=shared?'Text model':vision?.route==='unavailable'?'Unavailable':vision?.model?'Vision':'Off';
  label('vision',shared?'Vision':vision?.model??'Vision',detail,
    shared?'Vision · Shared with text model · '+text.model+' · '+effort:'Vision model · '+(vision?.model??detail));
  options.dataset.queued=String(update.status==='queued');
  options.dataset.update=update.status;
  let status=options.querySelector<HTMLElement>('.composer-configuration-status');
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
  const ids=[...new Set(providers.filter(p=>p.catalog&&!p.retained).map(p=>p.id))];
  const state:CatalogRead={catalogs:Object.create(null),errors:Object.create(null),pending:new Set(ids)};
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

function modelList(providers: ComposerProvider[], selected: string | null, selection:ComposerSelection|null, role: ModelRole,{catalogs,errors,pending}:CatalogRead,choose: (item: ComposerProvider, model: string,effort:string|null) => void) {
  const list = node('div', 'picker-models');
  for (const item of providers) {
    if(item.retained) {
      const row=option(item.model+' · Session only',item.id===selected,()=>{},role);
      row.disabled=true;row.title='This connection is retained by this Session but is no longer available in shared configuration.';
      list.append(row);continue;
    }
    if(item.catalog) {
      if(pending.has(item.id)) {
        const notice=node('p','picker-note',item.id+' · Reading models…');notice.setAttribute('role','status');
        list.append(notice);continue;
      }
      if(Object.hasOwn(errors,item.id)) {
        const notice=node('p','picker-note',item.id+' · '+errors[item.id]);notice.setAttribute('role','status');
        list.append(notice);continue;
      }
      const catalog=catalogs[item.id];
      if(!catalog.length)list.append(node('p','picker-note','No models are advertised by '+item.id+'.'));
      for(const model of catalog) {
        const supported=model.supported_reasoning_levels??[];
        const preferred=item.id===selected&&selection?.model===model.slug?selection.effort:item.effort;
        const effort=preferred===null||supported.some(level=>level.effort===preferred)?preferred:
          supported.some(level=>level.effort===model.default_reasoning_level)?model.default_reasoning_level!:null;
        const button=option(model.slug+(providers.length>1?' · '+item.id:''),item.id===selected&&selection?.model===model.slug,
          ()=>choose(item,model.slug,effort),role);
        button.dataset.modelChoice=JSON.stringify(['model',item.id,model.slug]);
        button.title=[model.display_name,model.context_window?model.context_window.toLocaleString()+' token context':null,
          model.input_modalities?.join(' + ')].filter(Boolean).join(' · ');
        if(model.input_modalities&&!model.input_modalities.includes(role==='vision'?'image':'text'))button.disabled=true;
        list.append(button);
      }
    } else {
      const duplicate = providers.some(other => other !== item && other.model === item.model);
      const active=item.id===selected&&item.model===selection?.model;
      const button=option(item.model + (duplicate ? ' · ' + item.id : ''), active, () => choose(item, item.model,active?selection!.effort:item.effort), role);
      button.dataset.modelChoice=JSON.stringify(['model',item.id,item.model]);list.append(button);
    }
  }
  const current = providers.find(item => item.id === selected);
  if (!current||current.catalog||current.retained) return list;
  const custom = node('form', 'picker-custom'), label = node('label', '', 'Model ID'), box = node('input');
  custom.dataset.provider=current.id;
  const edit = option('Custom model ID…', false, () => { custom.hidden = false; box.focus(); box.select(); }, 'plus');
  edit.dataset.modelChoice=JSON.stringify(['custom',current.id]);
  custom.hidden = true;
  box.value = selection?.model??current.model;
  box.autocomplete = 'off';
  box.spellcheck = false;
  box.enterKeyHint = 'go';
  box.required = true;
  box.oninput = () => box.setCustomValidity('');
  box.onkeydown = event => {
    if (event.key === 'Enter' && (event.isComposing || event.keyCode === 229)) event.preventDefault();
  };
  custom.onsubmit = event => {
    event.preventDefault();
    const model = box.value.trim();
    if (model) choose(current, model,selection?selection.effort:current.effort);
    else { box.setCustomValidity('Enter a model ID.'); box.reportValidity(); }
  };
  label.append(box);
  custom.append(label, node('small', '', 'Uses the selected connection. Press Enter to select.'));
  list.append(edit, custom);
  return list;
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
  if(catalog?.default_reasoning_level)notes.push(node('p','picker-note','Provider default · '+effortLabel(catalog.default_reasoning_level)));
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
    root.append(node('h4', 'picker-effort-title', 'Reasoning effort'), levels);
  }
}

export function modelOptions(root: HTMLElement, doc: ComposerSettings, role: ModelRole, save: (edit: ComposerEdit) => void, close: () => void,catalogs:CatalogRead,onConfigure?:()=>void) {
  if(role!=='text'&&role!=='vision'){mediaOptions(root,doc,role,save,catalogs);return;}
  const focus=root.contains(document.activeElement)?(document.activeElement as HTMLElement).dataset.modelChoice:undefined;
  const form=root.querySelector<HTMLFormElement>('.picker-custom'),input=form?.querySelector('input');
  const draft=form&&!form.hidden&&input?{provider:form.dataset.provider,value:input.value,start:input.selectionStart,end:input.selectionEnd,focused:input===document.activeElement}:null;
  function restore() {
    const next=root.querySelector<HTMLFormElement>('.picker-custom');
    if(draft&&next&&next.dataset.provider===draft.provider){
      const input=next.querySelector('input')!;next.hidden=false;input.value=draft.value;input.setSelectionRange(draft.start,draft.end);
      if(draft.focused)input.focus({preventScroll:true});
    }
    if(focus)root.querySelector<HTMLElement>('[data-model-choice="'+CSS.escape(focus)+'"]')?.focus({preventScroll:true});
  }
  const current = {...doc.providers.find(provider => provider.id === doc.provider)!,...doc.current};
  const {revision,resourcesRevision} = doc;
  if (role === 'text') {
    function choose(item: ComposerProvider, model: string, effort: string | null) {
      save({role:'text', revision, resourcesRevision, provider:item.id, model, effort});
    }
    sections(root, 'Model', () => [node('p','picker-note','Shared connections · selection applies only to this Session.'),
      node('p','picker-note','Selected · '+current.model+' · '+(current.effort?effortLabel(current.effort):'Provider default')),
      ...(doc.applied&&doc.update.status!=='applied'?[node('p','picker-note','Active · '+doc.applied.current.model+' · '+
        (doc.applied.current.effort?effortLabel(doc.applied.current.effort):'Provider default'))]:[]),
      modelList(doc.providers, doc.provider, current, role,catalogs, choose)],
      () => effortOptions(current,catalogs, effort => choose(current, current.model, effort)));
    restore();
    return;
  }

  const vision = doc.vision;
  const modes = node('div', 'picker-routing');
  const list = modelList(vision.providers, vision.provider, vision.current, role,catalogs, (item, model,effort) => {
    save({role:'vision', revision, resourcesRevision, mode:'secondary_tool', provider:item.id, model,effort});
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
        if (vision.providers.length !== 1) { list.querySelector('button')?.focus(); return; }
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
    : vision.route === 'disabled' ? 'Image input is off.' : vision.providers.length?'Choose a dedicated vision model below.':'No configured provider can receive images.';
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
