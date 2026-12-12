import type {MediaReference} from '../../shared/media.js';
import {icon,node} from '../dom.js';

export type MediaSource = (source:string, blob?:string) => string;
type LegacyMediaReference={artifact_id:string;kind:'image'|'audio'};

// Keep lazy loading native. Calling decode() before load would fetch offscreen images.
export function imagePreview(url:string,name:string) {
  const frame=node('span','image-preview'),link=node('a','markdown-image-link'),image=node('img','markdown-image');
  const status=node('span','image-status'),retry=node('button','small-button','Retry');
  link.href=url;link.target='_blank';link.rel='noopener';link.setAttribute('aria-label','Open '+(name||'image'));
  image.alt=name;image.loading='lazy';image.decoding='async';
  retry.type='button';retry.setAttribute('aria-label','Retry image: '+name);
  status.setAttribute('role','status');
  link.append(image);frame.append(link,status);
  function load(){
    frame.dataset.state='loading';
    status.replaceChildren(icon('picture'),'Loading image…');
    image.src=url;
  }
  function failed(){
    frame.dataset.state='failed';
    status.replaceChildren(icon('picture'),'Could not load image',retry);
  }
  image.onerror=failed;
  image.onload=async()=>{
    try {await image.decode();}
    catch {failed();return;}
    frame.dispatchEvent(new Event('image-preview-resize',{bubbles:true}));
    frame.dataset.state='ready';
    status.replaceChildren();
    // Appending more prose may reattach this same node. Reveal only on decode.
    if(!matchMedia('(prefers-reduced-motion: reduce)').matches)
      image.animate({opacity:[0,1],scale:[1.015,1]},{duration:280,easing:'ease-out'});
  };
  retry.onclick=load;
  load();
  return frame;
}

/** Keep media elements mounted across polling, text deltas and usage updates. */
export function renderMedia(target:HTMLElement, references:readonly (MediaReference|LegacyMediaReference)[], source:MediaSource) {
  const existing=new Map([...target.children].map(child=>[(child as HTMLElement).dataset.media,child]));
  for(const media of references) {
    const known='blob_id' in media,kind=known?(media.media_type.startsWith('image/')?'image':'audio'):media.kind;
    const key=media.artifact_id+':'+(known?media.blob_id:'legacy');
    let card=existing.get(key) as HTMLElement|undefined;
    existing.delete(key);
    if(card)continue;
    const url=source('artifact:'+media.artifact_id,known?media.blob_id:undefined),name=known?media.name??(kind==='audio'?'Audio':'Image'):(kind==='audio'?'Audio attachment':'Image attachment');
    card=node('figure','chat-media-card');card.dataset.media=key;
    if(kind==='image')card.append(imagePreview(url,name));
    else {
      const status=node('span','media-load-status');status.setAttribute('role','status');status.hidden=true;
      const audio=node('audio');audio.controls=true;audio.preload='metadata';audio.src=url;
      audio.setAttribute('aria-label',name);card.append(audio,status);
      audio.onerror=()=>{status.hidden=false;status.textContent='This audio could not be played. Download the original audio.';};
    }
    const caption=node('figcaption'),label=node('span','',name),download=node('a','media-download','Download');
    download.href=url;download.download=known?name:'';
    caption.append(label);if(known)caption.append(node('small','',new Intl.NumberFormat().format(media.size_bytes)+' bytes'));
    caption.append(download);
    card.append(caption);target.append(card);
  }
  for(const stale of existing.values())stale.remove();
  target.hidden=!references.length;
}

export function mediaURL(source:string,resolve?:MediaSource):string|undefined {
  if(/^https?:\/\//i.test(source))return source;
  if(source.startsWith('blob:'))return source;
  if(/^[a-z][a-z\d+.-]*:/i.test(source)&&!source.startsWith('artifact:'))return;
  return resolve?.(source);
}
