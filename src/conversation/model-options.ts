import type {ComposerEdit, ComposerProvider, ComposerSelection, ComposerSettings, VisionSelection} from '../../shared/composer.js';
import type {CatalogModel,ModelCatalogs} from '../../shared/model-catalog.js';
import {effortLabel, effortLevels, effortScale} from '../configuration/fields.js';
import {icon, node} from '../dom.js';

export type ModelRole = 'text' | 'vision';

/** Both conversation entrances describe the same model selection and display state. */
export function renderModelLabels(options:HTMLElement,text:ComposerSelection,vision:VisionSelection|null,queued:boolean) {
  const prefix=queued?'Next message · ':'';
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
  options.dataset.queued=String(queued);
}

export async function readModelCatalogs(doc:ComposerSettings,role:ModelRole,read:(provider:string)=>Promise<CatalogModel[]>):Promise<ModelCatalogs> {
  const providers=role==='text'?doc.providers:[...doc.vision.providers,...doc.providers.filter(p=>p.id===doc.provider)];
  return Object.fromEntries(await Promise.all(providers.filter(p=>p.catalog&&!p.retained).map(async p=>[p.id,await read(p.id)])));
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

function modelList(providers: ComposerProvider[], selected: string | null, selection:ComposerSelection|null, role: ModelRole,catalogs:ModelCatalogs,choose: (item: ComposerProvider, model: string,effort:string|null) => void) {
  const list = node('div', 'picker-models');
  for (const item of providers) {
    if(item.retained) {
      const row=option(item.model+' · Session only',item.id===selected,()=>{},role);
      row.disabled=true;row.title='This connection is retained by this Session but is no longer available in shared configuration.';
      list.append(row);continue;
    }
    if(item.catalog) {
      const catalog=catalogs[item.id];
      if(!catalog.length)list.append(node('p','picker-note','No models are advertised by '+item.id+'.'));
      for(const model of catalog) {
        const supported=model.supported_reasoning_levels??[];
        const preferred=item.id===selected&&selection?.model===model.slug?selection.effort:item.effort;
        const effort=preferred===null||supported.some(level=>level.effort===preferred)?preferred:model.default_reasoning_level??null;
        const button=option(model.slug+(providers.length>1?' · '+item.id:''),item.id===selected&&selection?.model===model.slug,
          ()=>choose(item,model.slug,effort),role);
        button.title=[model.display_name,model.context_window?model.context_window.toLocaleString()+' token context':null,
          model.input_modalities?.join(' + ')].filter(Boolean).join(' · ');
        if(model.input_modalities&&!model.input_modalities.includes(role==='vision'?'image':'text'))button.disabled=true;
        list.append(button);
      }
    } else {
      const duplicate = providers.some(other => other !== item && other.model === item.model);
      const active=item.id===selected&&item.model===selection?.model;
      list.append(option(item.model + (duplicate ? ' · ' + item.id : ''), active, () => choose(item, item.model,active?selection!.effort:item.effort), role));
    }
  }
  const current = providers.find(item => item.id === selected);
  if (!current||current.catalog||current.retained) return list;
  const custom = node('form', 'picker-custom'), label = node('label', '', 'Model ID'), box = node('input');
  const edit = option('Custom model ID…', false, () => { custom.hidden = false; box.focus(); box.select(); }, 'plus');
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

function effortOptions(current: ComposerProvider,catalogs:ModelCatalogs,choose: (effort: string | null) => void) {
  if(current.retained)return [node('p','picker-note','Choose a shared connection to change this Session’s model settings.')];
  const catalog=current.catalog?catalogs[current.id].find(model=>model.slug===current.model):undefined;
  const levels=current.catalog?catalog?.supported_reasoning_levels?.map(level=>level.effort)??[]:effortLevels;
  return [...new Set([null, ...levels, current.effort])].map(level => {
    const row = option(level ? effortLabel(level) : 'Provider default', level === current.effort, () => choose(level));
    if(current.catalog&&(!catalog||(level!==null&&!levels.includes(level))))row.disabled=true;
    const scale = level && effortScale(level);
    if (scale) row.append(scale);
    return row;
  });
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

export function modelOptions(root: HTMLElement, doc: ComposerSettings, role: ModelRole, save: (edit: ComposerEdit) => void, close: () => void,catalogs:ModelCatalogs,onConfigure?:()=>void) {
  const current = {...doc.providers.find(provider => provider.id === doc.provider)!,...doc.current};
  const {revision,resourcesRevision} = doc;
  if (role === 'text') {
    function choose(item: ComposerProvider, model: string, effort: string | null) {
      save({role:'text', revision, resourcesRevision, provider:item.id, model, effort});
    }
    sections(root, 'Model', () => [node('p','picker-note','Shared connections · selection applies only to this Session.'),
      node('p','picker-note','Current · '+current.model+' · '+(current.effort?effortLabel(current.effort):'Provider default')),
      modelList(doc.providers, doc.provider, current, role,catalogs, choose)],
      () => effortOptions(current,catalogs, effort => choose(current, current.model, effort)));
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
    button.disabled = (mode === 'primary_direct' && !vision.primaryImage) || (mode === 'secondary_tool' && !vision.providers.length);
    modes.append(button);
  }
  const description = vision.route === 'primary_direct' ? 'Images use the text model · ' + vision.model
    : vision.route === 'secondary_tool' ? 'Images use the dedicated model · ' + vision.model
    : vision.route === 'disabled' ? 'Image input is off.' : 'No configured provider can receive images.';
  let link:HTMLElement;
  if(onConfigure){
    const button=node('button','picker-config-link','Configure an image-capable provider');button.type='button';
    button.onclick=()=>{close();onConfigure();};link=button;
  }else{
    const anchor=node('a','picker-config-link','Configure an image-capable provider');anchor.href='/configuration?section=providers';link=anchor;
  }
  const direct = vision.route === 'primary_direct';
  const active = direct ? current : vision.route === 'secondary_tool' ? {...vision.providers.find(item => item.id === vision.provider)!,...vision.current!} : undefined;
  sections(root, 'Image routing', () => [modes, node('p', 'picker-note', description), node('h4', '', 'Dedicated vision providers'),
    vision.providers.length ? list : link], active && (() => [
      node('p', 'picker-note', (direct ? 'Shared with the text model · ' : 'Dedicated vision model · ') + active.model),
      ...effortOptions(active,catalogs, effort => {
        if (direct) save({role:'text', revision, resourcesRevision, provider:current.id, model:current.model, effort});
        else save({role:'vision', revision, resourcesRevision, provider:active.id, mode:vision.mode, model:active.model, effort});
      }),
    ]));
}
