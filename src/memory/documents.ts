import {icon,node} from '../dom.js';

export function memoryDocuments(paths:string[],selected:string,choose:(path:string)=>void) {
  const nav=node('nav','memory-documents');
  nav.setAttribute('aria-label','Memory documents');
  const documents=new Set(['core.md',...paths,selected]);
  nav.hidden=documents.size===1;
  for(const path of documents) {
    const button=node('button','memory-document');
    button.type='button';button.dataset.path=path;button.title=path;
    button.setAttribute('aria-pressed',String(path===selected));
    button.append(icon(path.startsWith('notes/')?'methods':'guidance'),node('span','',path));
    button.onclick=()=>choose(path);
    nav.append(button);
  }
  return nav;
}
