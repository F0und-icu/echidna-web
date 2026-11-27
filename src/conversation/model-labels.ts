import type {ComposerSelection, VisionSelection} from '../../shared/composer.js';
import {effortLabel} from '../configuration/fields.js';

/** Both conversation entrances describe the same model selection and display state. */
export function renderModelLabels(options:HTMLElement,text:ComposerSelection,vision:VisionSelection|null,queued:boolean) {
  const prefix=queued?'Next message · ':'';
  function label(role:string,name:string,detail:string,title:string) {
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
