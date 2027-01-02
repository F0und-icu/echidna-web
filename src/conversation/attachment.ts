import {node} from '../dom.js';
import type {VisionSelection} from '../../shared/composer.js';

/** One attachment draft owner for Chat and Command Map. */
export function setupAttachment(form:HTMLFormElement,options:{key:()=>string|null;disabled:()=>boolean;audio:()=>boolean;changed:()=>void;error:(error:Error)=>void}) {
  const drafts=new Map<string,{file:File;url:string}>();
  const draft=form.querySelector<HTMLElement>('.image-draft')??node('div','image-draft');
  const input=form.querySelector<HTMLInputElement>('input[type=file]')??node('input');input.type='file';input.hidden=true;
  const button=form.querySelector<HTMLButtonElement>('.attach-image')??node('button','attach-image','＋');button.type='button';button.setAttribute('aria-label','Attach image or audio');button.title='Attach image or audio';
  const image=node('img'),audio=node('audio'),name=node('span'),remove=node('button','remove-image','×');
  const hint=node('div','attachment-route'),reason=node('span'),chooseVision=node('button','','Choose vision model');
  hint.hidden=true;hint.setAttribute('role','status');chooseVision.type='button';
  chooseVision.onclick=()=>form.querySelector<HTMLButtonElement>('button[data-role=vision]')!.click();
  hint.append(reason,chooseVision);
  image.alt='Attachment preview';audio.controls=true;audio.preload='metadata';remove.type='button';remove.setAttribute('aria-label','Remove image');
  image.onload=()=>{image.className='';};
  draft.replaceChildren(image,audio,name,remove);draft.hidden=true;form.prepend(draft,hint,input);
  function needsVision(route:VisionSelection['route']|undefined,locked:boolean) {
    const blocked=!draft.hidden&&!image.hidden&&(route==='disabled'||route==='unavailable');
    if(hint.hidden===blocked)hint.hidden=!blocked;
    if(blocked){
      const message=route==='disabled'?'Vision is off for this Session. Enable image input here to send this attachment.':'Image input is unavailable with this model.';
      if(reason.textContent!==message)reason.textContent=message;
      chooseVision.disabled=locked;
    }
    return blocked;
  }
  if(!button.parentElement)(form.querySelector('.composer-row,.mission-compose-input')??form).prepend(button);
  let renderedUrl:string|undefined;
  function render() {
    const key=options.key(),current=key?drafts.get(key):undefined;
    button.disabled=options.disabled();
    const accept='image/png,image/jpeg'+(options.audio()?',audio/mpeg,audio/wav,audio/x-wav,audio/mp4,audio/ogg,audio/flac,audio/webm':'');
    if(input.accept!==accept)input.accept=accept;
    if(renderedUrl===current?.url)return;
    renderedUrl=current?.url;
    draft.hidden=!current;
    const isAudio=!!current?.file.type.startsWith('audio/');image.hidden=isAudio;audio.hidden=!isAudio;
    const preview=isAudio?audio:image,other=isAudio?image:audio;
    if(current){
      if(!isAudio){
        image.className='image-pending';
        image.onerror=()=>{image.className='';name.textContent='Preview unavailable · '+current.file.name;};
      }
      name.textContent=current.file.name;
      preview.setAttribute('src',current.url);
    }
    if(!current||isAudio)image.onerror=null;
    if(!current)preview.removeAttribute('src');
    other.removeAttribute('src');
    remove.setAttribute('aria-label',isAudio?'Remove audio':'Remove image');
  }
  function clear(key:string){const current=drafts.get(key);if(current)URL.revokeObjectURL(current.url);drafts.delete(key);render();}
  function choose(files:FileList|null|undefined) {
    if(options.disabled()||!files?.length)return;
    const file=files[0],isAudio=file.type.startsWith('audio/'),valid=['image/png','image/jpeg'].includes(file.type)||options.audio()&&isAudio;
    if(files.length!==1||!valid||!file.size||file.size>(isAudio?25:32)*1024*1024){options.error(new Error(options.audio()?'Choose one PNG or JPEG up to 32 MiB, or one audio file up to 25 MiB.':'Choose one PNG or JPEG up to 32 MiB.'));return;}
    const key=options.key()!;clear(key);drafts.set(key,{file,url:URL.createObjectURL(file)});render();options.changed();
    form.querySelector('textarea')?.focus();
  }
  button.onclick=()=>{render();input.click();};input.onchange=()=>{choose(input.files);input.value='';};
  remove.onclick=()=>{clear(options.key()!);options.changed();};
  form.onpaste=event=>{if(event.clipboardData?.files.length){event.preventDefault();choose(event.clipboardData.files);}};
  form.ondragover=event=>{if(event.dataTransfer?.types.includes('Files')){event.preventDefault();form.classList.toggle('drag-image',!options.disabled());}};
  form.ondragleave=event=>{if(!(event.relatedTarget instanceof Node&&form.contains(event.relatedTarget)))form.classList.remove('drag-image');};
  form.ondrop=event=>{form.classList.remove('drag-image');if(event.dataTransfer?.files.length){event.preventDefault();choose(event.dataTransfer.files);}};
  render();
  return {render,clear,needsVision,file:(key:string)=>drafts.get(key)?.file,dispose(){for(const key of drafts.keys())clear(key);}};
}
