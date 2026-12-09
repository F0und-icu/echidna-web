import type {MediaReference} from '../../shared/media.js';
import {node} from '../dom.js';

export type MediaSource = (source:string, blob?:string) => string;
type LegacyMediaReference={artifact_id:string;kind:'image'|'audio'};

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
    const status=node('span','media-load-status');status.setAttribute('role','status');status.hidden=true;
    if(kind==='image') {
      const link=node('a','chat-media-image'),image=node('img');
      link.href=url;link.target='_blank';link.rel='noopener';link.setAttribute('aria-label','Open '+name);
      image.src=url;image.alt=name;image.loading='lazy';image.decoding='async';
      image.onerror=()=>{card!.classList.add('media-unavailable');status.hidden=false;status.textContent='Could not load this image. Open or download the original.';};
      link.append(image);card.append(link);
    } else {
      const audio=node('audio');audio.controls=true;audio.preload='metadata';audio.src=url;
      audio.setAttribute('aria-label',name);card.append(audio);
      audio.onerror=()=>{status.hidden=false;status.textContent='This audio could not be played. Download the original audio.';};
    }
    const caption=node('figcaption'),label=node('span','',name),download=node('a','media-download','Download');
    download.href=url;download.download=known?name:'';
    caption.append(label);if(known)caption.append(node('small','',new Intl.NumberFormat().format(media.size_bytes)+' bytes'));
    caption.append(download,status);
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
