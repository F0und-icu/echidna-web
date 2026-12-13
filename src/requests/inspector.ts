import type {WorkspaceState, RequestDetail} from '../../shared/workbench.js';
import {promptMessages, responseMessages, responseText, type PromptMessage} from './prompt.js';
import {at, icon, node, readable, revealPaperContent, waitMark, loadingPreview} from '../dom.js';
import {api} from '../api.js';
import {renderMarkdown} from '../guidance/markdown.js';

const clock = new Intl.DateTimeFormat('en-GB', {hour:'2-digit', minute:'2-digit', second:'2-digit'});
const timeLabel = (value:string) => value ? clock.format(new Date(value)) : '—';

type RequestState = Pick<WorkspaceState,'session'|'requests'>;
interface RequestSource {
  read:(id:string)=>Promise<RequestDetail>;
  missingBody?:string;
}

export function setupRequests(requests:HTMLElement, showError:(error:unknown)=>void,source?:RequestSource) {
  let state: RequestState;
  requests.innerHTML = `
    <div class="request-sidebar">
      <div class="request-controls"><label><input type="search" placeholder="Filter requests" aria-label="Filter requests" title="Find by number, role, status or ID"></label>
      <button type="button" class="request-latest" aria-label="Follow latest request" title="Follow latest request" aria-pressed="true">Latest</button></div>
      <div class="request-list" aria-label="Requests, newest first"><p class="panel-hint">No requests yet.</p></div></div>
    <div class="request-detail"><div class="request-toolbar"><div class="request-tabs" role="tablist" aria-label="Captured request and response">
    <button type="button" role="tab" data-view="sent" aria-selected="true">Sent</button><button type="button" role="tab" data-view="response" aria-selected="false">Response</button></div>
    <button type="button" class="small-button request-copy" disabled><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" aria-hidden="true"><path d="M7 4H4v13h10v-3M7 2h6l3 3v9H7z"/><path class="copy-check" d="m3.5 10 4.25 4.25 8.75-9"/></svg><span aria-live="polite">Copy</span></button></div>
    <div class="request-data" tabindex="0"><div class="request-error" hidden></div><div class="request-sent-view" role="tabpanel" aria-label="Captured sent content"></div><div class="request-response-view" role="tabpanel" aria-label="Captured response" hidden></div></div></div>`;
  const reqList = at('.request-list', requests), reqData = at('.request-data', requests);
  let sentView=at('.request-sent-view',requests),responseView=at('.request-response-view',requests);
  const requestError=at('.request-error',requests);
  const emptyRequests = at('.panel-hint', reqList);
  emptyRequests.hidden=true;
  const filter=at<HTMLInputElement>('.request-controls input',requests),latest=at<HTMLButtonElement>('.request-latest',requests);
  filter.parentElement!.prepend(icon('search'));
  for(const tab of requests.querySelectorAll('[role=tab]'))tab.prepend(icon('down'));
  const rows=new Map<string,HTMLButtonElement>();
  const copyBtn = at<HTMLButtonElement>('.request-copy', requests), copyLabel = at('span', copyBtn);
  let selectedId: string | undefined, followLatest = true, requestKey = '', detailSerial = 0;
  let detail:RequestDetail|undefined,view:'sent'|'response'='sent',copyTimer:number|undefined;
  let scroll={sent:0,response:0};
  let rendered=new Map<string,{element:HTMLElement;body:HTMLElement;text:string}>();
  type DetailView={detail:RequestDetail;sent:HTMLElement;response:HTMLElement;scroll:typeof scroll;rendered:typeof rendered};
  const retained=new Map<string,DetailView>();
  const keyFor=(request:RequestState['requests'][number]|undefined)=>JSON.stringify([state.session,request?.id,request?.detail_revision,request?.state]);

  function resetCopy() {
    window.clearTimeout(copyTimer);
    copyTimer=undefined;
    copyBtn.classList.remove('copied');
    copyLabel.textContent='Copy';
  }
  function copyText() {return detail?(view==='sent'?detail.body??'':detail.operation?JSON.stringify({phase:detail.operation.phase,response:detail.operation.response,error:detail.operation.error},null,2):responseText(detail.responses)):'';}
  function updateCopy() {
    copyBtn.disabled=!detail||(view==='sent'?!detail.body:!responseView.querySelector('.prompt-message'));
    resetCopy();
  }

  // Markdown nodes change while deltas arrive. Retain text offsets in the same
  // observation so a streamed revision does not discard the user's selection.
  function selectionPoint(target:Node|null,offset:number) {
    const element=target instanceof Element?target:target?.parentElement;
    const body=element?.closest<HTMLElement>('.observation-body');
    if(!body||!reqData.contains(body))return;
    const range=document.createRange();range.selectNodeContents(body);range.setEnd(target!,offset);
    return {key:body.parentElement!.dataset.observationKey!,offset:range.toString().length};
  }
  function restorePoint(point:{key:string;offset:number}) {
    const body=rendered.get(point.key)!.body,walker=document.createTreeWalker(body,NodeFilter.SHOW_TEXT);
    let remaining=point.offset,current=walker.nextNode();
    while(current){if(remaining<=current.textContent!.length)return {node:current,offset:remaining};remaining-=current.textContent!.length;current=walker.nextNode();}
    return {node:body as Node,offset:body.childNodes.length};
  }
  function renderBlocks(root:HTMLElement,messages:PromptMessage[],prefix:string) {
    const selection=getSelection(),anchor=selectionPoint(selection?.anchorNode??null,selection?.anchorOffset??0),focus=selectionPoint(selection?.focusNode??null,selection?.focusOffset??0);
    const top=reqData.scrollTop,keys=new Set<string>();
    for(const message of messages){
      const key=prefix+message.key;keys.add(key);
      let entry=rendered.get(key);
      if(!entry){
        const element=message.folded?node('details','prompt-message observation-fold'):node('section','prompt-message');
        element.dataset.observationKey=key;
        element.append(node(message.folded?'summary':'h4','',readable(message.role)));
        const body=node('div','observation-body '+(message.format==='markdown'?'markdown-body':'observation-structured'));
        element.append(body);root.append(element);entry={element,body,text:''};rendered.set(key,entry);
      }
      if(entry.text!==message.text||!entry.body.childNodes.length){
        if(message.format==='markdown')renderMarkdown(entry.body,message.text);
        else{const pre=node('pre'),code=node('code','',message.text);pre.append(code);entry.body.replaceChildren(pre);}
        entry.text=message.text;
      }
    }
    for(const [key,entry] of rendered)if(key.startsWith(prefix)&&!keys.has(key)){entry.element.remove();rendered.delete(key);}
    if(anchor&&focus&&rendered.has(anchor.key)&&rendered.has(focus.key)){
      const start=restorePoint(anchor),end=restorePoint(focus);selection!.setBaseAndExtent(start.node,start.offset,end.node,end.offset);
    }
    reqData.scrollTop=top;
  }
  function clearDetail(loading=false) {
    requestError.hidden=true;requestError.replaceChildren();
    detail=undefined;rendered.clear();
    for(const target of [sentView,responseView]){
      const select=target===sentView?'Select a request to inspect its captured content.':'Select a request to inspect its captured response.';
      target.replaceChildren(loading?loadingPreview('Reading captured request…'):node('p','panel-hint',select));
    }
    scroll.sent=scroll.response=0;reqData.scrollTop=0;updateCopy();
  }
  function renderDetail(next:RequestDetail) {
    const first=!detail,bodyChanged=detail?.body!==next.body;detail=next;
    if(first){sentView.replaceChildren();responseView.replaceChildren();}
    let metadata=sentView.querySelector<HTMLElement>('.request-capture');
    if(!metadata){metadata=node('div','request-capture');sentView.prepend(metadata);}
    const capture=next.capture;
    const operation=next.operation;
    const note=operation?'Native media operation · '+operation.operation+' · Tool call '+operation.call_id+'. Actual operation observations; remote execution is not inferred from a request alone.':capture
      ? 'Prepared for send (prepared_for_send) · '+capture.model+' · '+capture.delivery+' input. Readable native capture; preparation alone does not confirm network delivery.\nOmitted: '+(capture.omitted.length?capture.omitted.join(', '):'none')+'.'
      : next.body===null?(source?.missingBody??'The CLI recorded this sample without captured sent content. Conversation text is not used to reconstruct it.')
      : 'Historical captured request body. Native capture metadata and response observations are unavailable.';
    if(metadata.textContent!==note)metadata.textContent=note;
    // Streaming response revisions usually share the entire sent prompt.
    if(bodyChanged)renderBlocks(sentView,operation?[{key:'operation-request',role:'Operation request',text:next.body??'No request observation was retained.',format:next.body?'json':'text',folded:false}]:promptMessages(next.body),'sent:');
    let status=responseView.querySelector<HTMLElement>('.request-response-status');
    if(!status){status=node('p','panel-hint request-response-status');responseView.prepend(status);}
    const responseState='Recorded sample state: '+next.state+'. '+(next.state==='unknown'
      ?'Sample outcome unavailable: the turn or CLI ended without a terminal sample event. ':'');
    const responseNote=operation?'Operation state: '+operation.phase+'. '+(operation.phase==='unknown'?'Remote effect is unknown; no automatic retry.':'Only returned response fields are shown.'):
      next.responses.length?responseState+'Observed response events only; tool calls do not establish execution or committed history.':
      responseState+(next.state==='started'?'Waiting for response observations; none recorded yet.':'No response was observed for this sample.');
    if(status.textContent!==responseNote){
      status.textContent=responseNote;
      if(!operation&&next.state==='started'&&!next.responses.length)status.prepend(waitMark());
    }
    const operationBlocks:PromptMessage[]=operation?[
      ...(operation.error?[{key:'operation-error',role:'Operation error',text:operation.error,format:'text' as const,folded:false}]:[]),
      {key:'operation-response',role:'Operation response',text:operation.response===null?'No response was observed.':JSON.stringify(operation.response,null,2),format:operation.response?'json':'text',folded:false}]:[];
    renderBlocks(responseView,operation?operationBlocks:responseMessages(next.responses),'response:');updateCopy();
  }
  function filterRows() {
    const words=filter.value.toLocaleLowerCase().trim().split(/\s+/);
    let count=0;
    for(const button of rows.values()){
      const text=(button.title+' '+button.firstElementChild!.textContent).toLocaleLowerCase();
      const match=words.every(word=>text.includes(word));
      if(button.hidden===match)button.hidden=!match;
      if(match)count++;
    }
    emptyRequests.hidden=count>0;
    if(!count)emptyRequests.textContent=rows.size?'No matching requests.':'No requests yet.';
  }
  function rememberSentSizes() {
    if(sentView.hidden||!reqData.checkVisibility())return;
    // Detached content-visibility nodes lose their remembered size. Preserve
    // the current content-box sizes so a retained scroll offset cannot clamp.
    const sizes=[...sentView.querySelectorAll<HTMLElement>(':scope > .prompt-message:not(:first-of-type)')].map(element=>{
      const style=getComputedStyle(element);
      return {element,height:element.getBoundingClientRect().height-parseFloat(style.paddingTop)-parseFloat(style.paddingBottom)
        -parseFloat(style.borderTopWidth)-parseFloat(style.borderBottomWidth)};
    });
    for(const {element,height} of sizes)element.style.containIntrinsicBlockSize='auto '+height+'px';
  }
  function selectViews(cached?:DetailView) {
    rememberSentSizes();
    scroll[view]=reqData.scrollTop;
    sentView=cached?.sent??sentView.cloneNode(false) as HTMLElement;
    responseView=cached?.response??responseView.cloneNode(false) as HTMLElement;
    scroll=cached?.scroll??{sent:0,response:0};
    rendered=cached?.rendered??new Map();detail=cached?.detail;
    requestError.hidden=true;requestError.replaceChildren();
    sentView.hidden=view!=='sent';responseView.hidden=view!=='response';
    reqData.replaceChildren(requestError,sentView,responseView);
    reqData.scrollTop=scroll[view];updateCopy();
  }
  async function selectRequest(id: string | undefined) {
    const changed=selectedId!==id;
    if(changed){
      if(selectedId)rows.get(selectedId)?.setAttribute('aria-pressed','false');
      selectedId=id;
      if(id)rows.get(id)!.setAttribute('aria-pressed','true');
    }
    const req = state.requests.find(r => r.id === id);
    const key = keyFor(req);
    if (requestKey === key) return;
    requestKey = key;
    const serial = ++detailSerial;
    const cached=retained.get(key);
    if(cached){
      retained.delete(key);retained.set(key,cached);selectViews(cached);
      if(changed)revealPaperContent(view==='sent'?sentView:responseView);
      return;
    }
    if(retained.size===4)retained.delete(retained.keys().next().value!);
    if(changed||!detail){selectViews();clearDetail(!!req);}
    if (!req) return;
    try {
      const next = await (source ? source.read(req.id) : api<RequestDetail>('/api/request?id=' + encodeURIComponent(req.id)));
      if (serial !== detailSerial) return;
      renderDetail(next);
      if(changed)revealPaperContent(view==='sent'?sentView:responseView);
      // A response may be newer than the list that initiated it. Only retain
      // the exact listed revision; the next list observation revalidates it.
      if(keyFor(next)===key){
        retained.set(key,{detail:next,sent:sentView,response:responseView,scroll,rendered});
      }
    } catch (err) {
      if(serial!==detailSerial)return;
      selectViews();
      const button=node('button','small-button request-retry','Retry');
      button.onclick=()=>{requestKey='';void selectRequest(selectedId);};
      requestError.hidden=false;requestError.append(node('p','panel-hint',err instanceof Error?err.message:String(err)),button);
    }
  }
  function renderRequests(next: RequestState, switched:boolean, changed:boolean) {
    state = next;
    if (!changed) return;
    // A source/Session switch discards its views, including worker-local IDs.
    if (switched) {
      retained.clear();rows.clear();reqList.replaceChildren(emptyRequests);filter.value='';
      followLatest=true;selectedId=undefined;requestKey='';clearDetail();
    }
    const current=new Set(state.requests.map(keyFor));
    for(const key of retained.keys())if(!current.has(key))retained.delete(key);
    const removed = new Set(rows.keys());
    let listChanged=switched;
    let nextRow = emptyRequests;
    for (const [i, req] of state.requests.entries()) {
      removed.delete(req.id);
      let btn = rows.get(req.id);
      if (!btn) {
        btn = node('button', 'request-item');btn.type = 'button';btn.dataset.id = req.id;
        btn.setAttribute('aria-pressed','false');
        btn.append(node('code'), node('span', '', readable(req.role)), node('time', '', timeLabel(req.time)));
        rows.set(req.id,btn);
      }
      const number='#'+String(i+1).padStart(3,'0');
      if(btn.firstElementChild!.textContent!==number){btn.firstElementChild!.textContent=number;listChanged=true;}
      if(btn.dataset.state!==req.state){
        btn.dataset.state=req.state;
        btn.title = [req.id, readable(req.role), req.state].filter(Boolean).join(' · ');
        listChanged=true;
      }
      if (btn.nextElementSibling !== nextRow) reqList.insertBefore(btn, nextRow);
      nextRow = btn;
    }
    for (const id of removed){rows.get(id)!.remove();rows.delete(id);}
    if(listChanged||removed.size)filterRows();
    if(!selectedId||!rows.has(selectedId))followLatest=true;
    latest.disabled=!rows.size;
    latest.setAttribute('aria-pressed',String(followLatest));
    void selectRequest(followLatest?state.requests.at(-1)?.id:selectedId);
  }
  latest.disabled=true;
  latest.onclick=()=>{
    followLatest=filter.value!==''||!followLatest;
    latest.setAttribute('aria-pressed',String(followLatest));
    if(!followLatest)return;
    filter.value='';filterRows();reqList.scrollTo(0,0);
    void selectRequest(state.requests.at(-1)!.id);
  };
  filter.oninput=filterRows;
  filter.onkeydown=event=>{
    if(event.isComposing||event.keyCode===229)return;
    if(event.key==='Escape'&&filter.value){
      event.stopPropagation();event.preventDefault();filter.value='';filterRows();
    }else if(event.key==='Enter'||event.key==='ArrowDown'){
      event.preventDefault();
      const first=reqList.querySelector<HTMLButtonElement>('button:not([hidden])');
      first?.focus();
      if(event.key==='Enter')first?.click();
    }
  };
  reqList.onclick = event => {
    const btn = event.target instanceof Element && event.target.closest('button');
    if (!btn) return;
    followLatest = false;latest.setAttribute('aria-pressed','false');void selectRequest(btn.dataset.id);
  };
  for(const tab of requests.querySelectorAll<HTMLButtonElement>('[data-view]'))tab.onclick=()=>{
    if(tab.dataset.view===view)return;
    rememberSentSizes();scroll[view]=reqData.scrollTop;view=tab.dataset.view as typeof view;
    sentView.hidden=view!=='sent';responseView.hidden=view!=='response';reqData.scrollTop=scroll[view];
    for(const button of requests.querySelectorAll('[data-view]'))button.setAttribute('aria-selected',String(button===tab));
    revealPaperContent(view==='sent'?sentView:responseView);
    updateCopy();
  };
  at('.request-tabs',requests).onkeydown=event=>{
    if(event.key!=='ArrowLeft'&&event.key!=='ArrowRight')return;
    event.preventDefault();
    const tab=at<HTMLButtonElement>('[role=tab][aria-selected=false]',requests);
    tab.focus();tab.click();
  };
  copyBtn.onclick = async () => {
    const current=copyText();
    try {
      await navigator.clipboard.writeText(current);
      if(copyText()===current){window.clearTimeout(copyTimer);copyBtn.classList.add('copied');copyLabel.textContent='Copied';copyTimer=window.setTimeout(resetCopy,1800);}
    } catch (err) {showError(err);}
  };
  clearDetail(true);
  return Object.assign(renderRequests,{hide(){rememberSentSizes();scroll[view]=reqData.scrollTop;detailSerial++;requestKey='';resetCopy();}});
}
