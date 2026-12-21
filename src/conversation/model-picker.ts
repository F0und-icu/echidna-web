import type {ComposerEdit, ComposerSettings} from '../../shared/composer.js';
import {icon,node,waitMark} from '../dom.js';
import {catalogFrames,modelOptions,readModelCatalogs,type ModelRole,type CatalogRead} from './model-options.js';
import type {CatalogModel} from '../../shared/model-catalog.js';
import {mediaLabels} from './media-options.js';

export function setupModelPicker(root: HTMLElement, busy: (value:boolean,target:string) => void, refresh: () => Promise<void>, showError: (error:unknown) => void,
    source: {id:string; read:(target:string,catalogs?:'text'|'vision'|'media')=>Promise<ComposerSettings>; models:(target:string,provider:string,refresh:boolean)=>Promise<CatalogModel[]>; save:(target:string,edit:ComposerEdit)=>Promise<unknown>; configure?:(target:string)=>void}) {
  const panel = node('div', 'composer-picker'), title = node('h3'), fields = node('div', 'picker-fields'), status = node('p');
  const header=node('div','picker-heading'),reload=node('button','picker-refresh');
  reload.type='button';reload.title='Refresh models';reload.setAttribute('aria-label','Refresh models');reload.append(icon('refresh'));
  const dismiss=node('button','picker-refresh');
  dismiss.type='button';dismiss.title='Close';dismiss.setAttribute('aria-label',dismiss.title);
  dismiss.append(icon('close'));dismiss.onclick=()=>panel.hidePopover();
  header.append(title,reload,dismiss);
  panel.popover = 'auto';
  panel.id = source.id;
  panel.tabIndex = -1;
  title.id = source.id+'-title';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-labelledby', title.id);
  status.setAttribute('role', 'status');
  panel.append(header, fields, status);
  root.append(panel);
  let anchor: HTMLButtonElement | undefined, load = 0;

  function position() {
    if (!panel.matches(':popover-open') || !anchor) return;
    // Keep every model/display control reachable when the composer wraps on mobile.
    const rect = (anchor.closest('.composer-options') ?? anchor).getBoundingClientRect();
    // offsetHeight rounds to whole pixels. A rounded-up height would make a full
    // menu miss the 8px top margin and incorrectly move over its own controls.
    panel.style.maxHeight = Math.max(0, Math.floor(Math.max(rect.top, innerHeight - rect.bottom)) - 16) + 'px';
    const height = panel.offsetHeight, width = panel.offsetWidth;
    const above = rect.top - height - 8;
    panel.style.left = Math.max(8, Math.min(rect.left, innerWidth - width - 8)) + 'px';
    panel.style.top = (above >= 8 ? above : Math.max(8, Math.min(rect.bottom + 8, innerHeight - height - 8))) + 'px';
  }
  new ResizeObserver(position).observe(panel);
  window.addEventListener('resize', position);
  document.addEventListener('scroll', event => { if (!(event.target instanceof Node && panel.contains(event.target))) position(); }, true);
  panel.addEventListener('beforetoggle', event => {
    if ((event as ToggleEvent).newState === 'closed') {
      load++;
      anchor?.setAttribute('aria-expanded', 'false');
    }
  });
  fields.onkeydown = event => {
    const current=event.target,key=event.key;
    if(!(current instanceof HTMLButtonElement))return;
    const cardSelector='.picker-library .picker-choice',card=current.matches(cardSelector);
    const vertical=key==='ArrowDown'||key==='ArrowUp';
    const horizontal=card&&(key==='ArrowLeft'||key==='ArrowRight');
    if(!vertical&&!horizontal&&key!=='Home'&&key!=='End')return;
    const controls=[...fields.querySelectorAll<HTMLButtonElement>('button:enabled')].filter(button=>button.checkVisibility());
    // The grid can fold to one column. Up and down stay in the current column until leaving the grid.
    const buttons=card&&vertical?controls.filter(button=>!button.matches(cardSelector)||button.offsetLeft===current.offsetLeft):controls;
    const step=key==='ArrowUp'||key==='ArrowLeft'?-1:1;
    const index=buttons.indexOf(current);
    const next=key==='Home'?0:key==='End'?buttons.length-1:(index+step+buttons.length)%buttons.length;
    event.preventDefault();buttons[next].focus();
  };
  const close = () => panel.hidePopover();
  // Late catalogs replace both the results and their loading notice. Keep
  // the open picker anchored while filtering, even when both get shorter.
  fields.oninput=event=>{
    if((event.target as Element).matches('.picker-search,.picker-filter'))
      panel.style.height ||= getComputedStyle(panel).height;
  };
  async function populate(button:HTMLButtonElement,target:string,role:ModelRole,force:boolean) {
    const request=++load;
    reload.disabled=true;fields.inert=true;
    reload.onclick=()=>{void populate(button,target,role,true);};
    status.replaceChildren(waitMark(),'Reading model settings…');
    try {
      // An image status read needs no third-party catalog, including warm caches.
      const doc = await source.read(target,force||role==='image'?undefined:role==='text'||role==='vision'?role:'media');
      if (request !== load) return;
      let catalogs:CatalogRead,saving=false;
      reload.disabled=false;
      function render(next:CatalogRead) {
        catalogs=next;
        if(request!==load||saving)return;
        const top=panel.scrollTop;
        modelOptions(fields,doc,role,save,close,catalogs,source.configure&&(()=>source.configure!(target)));
        fields.inert=doc.pendingReopen||doc.update.status==='applying';
        status.textContent=doc.update.status!=='applied'&&doc.update.status!=='saved'?doc.update.message:next.pending.size
          ? role==='text'||role==='vision'?'Reading '+next.pending.size+' connection'+(next.pending.size===1?'':'s')+'… Available models can be selected now.':'Reading optional media models…'
          : Object.keys(next.errors).length?role==='image'?'Some third-party catalogs failed to load. Refresh to retry.':'Some catalogs failed to load. Refresh to retry.'
          : doc.update.status==='saved'?doc.update.message:'';
        if(next.pending.size||doc.update.status==='applying')status.prepend(waitMark());
        if(top)panel.scrollTop=top;
        if(!fields.inert&&document.activeElement===panel){
          const search=matchMedia('(pointer:fine)').matches&&fields.querySelector<HTMLInputElement>('.picker-search');
          (search||fields.querySelector<HTMLButtonElement>('button[aria-pressed=true]'))?.focus({preventScroll:true});
        }
      }
      async function save(edit: ComposerEdit) {
        const control = document.activeElement;
        const mediaFocus=control instanceof HTMLElement?control.dataset.mediaFocus:undefined;
        let failure:string|undefined;
        saving=true;reload.disabled=true;
        if(control instanceof HTMLButtonElement&&fields.contains(control))control.ariaBusy='true';
        fields.inert = true;
        status.replaceChildren(waitMark(),'Saving model settings…');
        busy(true,target);
        try {
          await source.save(target,edit);
          if (request === load) close();
        } catch (error) {
          if (request === load) status.textContent = failure = error instanceof Error ? error.message : String(error);
          else showError(error);
        } finally {
          await refresh();
          busy(false,target);
          if (request === load) {
            saving=false;reload.disabled=false;render(catalogs);
            if(failure)status.textContent=failure;
            if(mediaFocus)fields.querySelector<HTMLElement>('[data-media-focus="'+CSS.escape(mediaFocus)+'"]')?.focus({preventScroll:true});
            else if (control instanceof HTMLElement) control.focus({preventScroll:true});
          } else if (anchor===button && button.checkVisibility() && document.activeElement === document.body) button.focus({preventScroll:true});
        }
      }
      const readCatalogs=()=>readModelCatalogs(doc,role,provider=>source.models(target,provider,force),catalogFrames(render));
      if(!force&&role==='image') {
        // Image choices stay collapsed until the user wants a dedicated model.
        render({catalogs:{},errors:{},pending:new Set(),loadThirdParty:()=>{if(request===load)void readCatalogs();}});
      } else await readCatalogs();
    } catch (error) {
      if (request === load) {reload.disabled=false;status.textContent = error instanceof Error ? error.message : String(error);}
    }
  }
  return {close(){close();anchor=undefined;}, async open(button: HTMLButtonElement, target: string, role: ModelRole) {
    if (panel.matches(':popover-open')) {
      close();
      if (anchor === button) return;
    }
    anchor = button;
    panel.style.height = '';
    panel.dataset.role=role;
    title.textContent = role === 'text' ? 'Text model' : role==='vision'?'Vision model':mediaLabels[role];
    title.prepend(icon(role));
    fields.replaceChildren();
    button.setAttribute('aria-expanded', 'true');
    const loaded=populate(button,target,role,false);
    panel.showPopover();
    panel.focus({preventScroll:true});
    position();
    await loaded;
  }};
}
