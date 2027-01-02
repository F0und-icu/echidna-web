import type {WorkspaceState} from '../../shared/workbench.js';
import type {ComposerSettings} from '../../shared/composer.js';
import type {ChildListReply, Message, OutputReply} from '../../shared/conversation.js';
import {createConversationRenderer, restoreTranscriptScroll, transcriptStage, updateSelectionProgress} from './timeline.js';
import {commandAccess} from './command-output.js';
import {turnClock} from './turn-clock.js';
import {api} from '../api.js';
import {at, icon, loadingPreview, node, revealPaperContent, waitMark} from '../dom.js';
import {setupModelPicker} from './model-picker.js';
import {renderModelLabels} from './model-options.js';
import {reasoningDisplayToggle} from './reasoning-display.js';
import {contextSwitch} from './context-switch.js';
import {contextCapacity} from './capacity.js';
import {setupAttachment} from './attachment.js';
import {acceptsDraft,setupRecovery} from './recovery.js';
import {mediaButtons,mediaLabelsUpdate} from './media-options.js';
import type {ModelRole} from './model-options.js';
import type {ConversationSource} from './source.js';

export function setupConversation(conversation: HTMLElement, busy: (value:boolean)=>void, refresh: ()=>Promise<void>,
    showError: (error:unknown)=>void,openCapabilities:(command:string)=>void) {
  let state: WorkspaceState | undefined, online = false, acting = false;
  let previewSession:string|null=null;
  conversation.innerHTML = `
    <div class="selection-progress" hidden><span id="selection-label" role="status">Selecting task context…</span>
    <div class="selection-track" role="progressbar" aria-labelledby="selection-label"></div></div>
    <form class="composer"><div class="image-draft" hidden><img alt=""><span></span><button type="button" class="remove-image" aria-label="Remove image" title="Remove image">×</button></div>
    <input type="file" id="image-file" accept="image/png,image/jpeg" hidden>
    <div class="composer-draft"><textarea id="message-text" rows="1" aria-label="Message Echidna" placeholder="Message Echidna…" disabled></textarea></div>
    <div class="composer-row"><button type="button" class="attach-image" aria-label="Attach image" title="Attach image" disabled><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="m8 14 7.5-7.5a2.1 2.1 0 0 1 3 3L9.7 18.3a4 4 0 0 1-5.7-5.6L13 3.8a5.6 5.6 0 0 1 8 7.9l-9 9"/></svg></button>
    <div class="composer-options" hidden>
      <button type="button" class="composer-option" data-role="text" aria-label="Text model" aria-haspopup="dialog" aria-expanded="false" popovertarget="model-picker"><span class="composer-option-label">Text</span><span class="composer-option-detail"></span></button>
      <button type="button" class="composer-option" data-role="vision" aria-label="Vision model" aria-haspopup="dialog" aria-expanded="false" popovertarget="model-picker"><span class="composer-option-label">Vision</span><span class="composer-option-detail"></span></button>
    </div>
    <button type="submit" aria-label="Send message" title="Send message" disabled><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20V4m-7 7 7-7 7 7"/></svg></button></div></form>`;
  const composer = at<HTMLFormElement>('form', conversation);
  const sendControl=async(session:string,text:string)=>{
    view.transcript.scrollTop=view.transcript.scrollHeight;
    busy(true);
    try { await api('/api/message','POST',{session,text});await refresh(); }
    finally { busy(false); }
  };
  const recovery=setupRecovery(composer,text=>sendControl(state!.session!,text),showError);
  const capacity=contextCapacity(refresh,showError,sendControl);
  const timing=turnClock();
  const restoreNotice=node('span','conversation-restore');restoreNotice.hidden=true;restoreNotice.setAttribute('role','status');
  const subject=node('h2','conversation-subject');
  at('#conversation-title').after(subject,timing.button,restoreNotice);
  const selectionProgress = at('.selection-progress', conversation);
  at('#selection-label',selectionProgress).prepend(waitMark());
  const input = at<HTMLTextAreaElement>('#message-text', conversation), send = at<HTMLButtonElement>('[type=submit]', composer);
  const stop=node('button','stop-turn');
  stop.type='button';stop.hidden=true;stop.setAttribute('aria-label','Stop this task');
  stop.title='Stop this turn only. Direct commands may be interrupted. Agent terminals, background jobs and file changes can remain.';
  send.before(stop);
  stop.onclick=async()=>{
    busy(true);
    try{await api('/api/session/stop','POST',{session:state!.session});await refresh();}
    catch(error){showError(error);}
    finally{busy(false);}
  };
  const inputDrafts = new Map<string, string>();
  const attachment=setupAttachment(composer,{key:()=>previewSession??state?.session??null,disabled:()=>input.disabled||previewSession!==null,
    audio:()=>!!state?.media?.transcription.provider,changed:controls,error:showError});
  const options = at('.composer-options', composer);
  const [model, vision] = options.querySelectorAll<HTMLButtonElement>('button');
  const selection=contextSwitch(refresh,showError);
  input.after(selection.button,capacity.element);
  options.append(reasoningDisplayToggle(showError));
  model.prepend(icon('text'));
  vision.prepend(icon('vision'));
  const savingModels=new Set<string>();
  // This fixed popover has its own layout. Keeping it outside the workspace
  // prevents focusing its search field from laying out the whole panel grid.
  const picker=setupModelPicker(document.body,(saving,session)=>{
    if(saving)savingModels.add(session);else savingModels.delete(session);
    if(state?.session===session)controls();
  },refresh,showError,{
    id:'model-picker',read:(session,catalogs)=>api<ComposerSettings>('/api/composer?'+new URLSearchParams({session,...(catalogs?{catalogs}:{})})),
    models:(session,provider,refresh)=>api('/api/models?'+new URLSearchParams({session,provider,...(refresh?{refresh:'true'}:{})})),
    save:async(session,edit)=>{
      const saved=await api<ComposerSettings>('/api/composer','PUT',{session,...edit});
      if(!previewSession&&state?.session===session&&state.configurationUpdate?.revision===edit.revision
        &&saved.update.status==='applied'&&saved.applied)
        renderModelLabels(options,saved.applied.current,saved.applied.vision,saved.update,true);
    },
  });
  mediaButtons(options,(button,role)=>{void openPicker(button,role);});
  const mediaControls=options.querySelectorAll<HTMLButtonElement>('.composer-media-option');
  for (const button of [model, vision]) button.onclick = event => {event.preventDefault();void openPicker(button,button===model?'text':'vision');};
  async function openPicker(button:HTMLButtonElement,role:ModelRole) {
    const session = state?.session;
    if(session)await picker.open(button,session,role);
  }
  function createView(session:string|null) {
    const transcript=node('div','conversation-log'),stage=transcriptStage(transcript);
    transcript.dataset.session=session??'';
    const access=commandAccess(transcript,'/api/command-receipts?'+new URLSearchParams({session:session!,check:'1'}));
    const render=createConversationRenderer(transcript,{
      onError:showError,
      inspectCommand:access.inspectCommand,
      mediaSource:(source,blob)=>'/api/media?'+new URLSearchParams({session:session!,source,...(blob?{blob}:{})}),
      onListChildren:call=>api<ChildListReply>('/api/command-output?'+new URLSearchParams({session:session!,call,preview:'1'})),
      onReadOutput:(call,child)=>api<OutputReply>('/api/command-output?'+new URLSearchParams({session:session!,call,preview:'1',...(child==null?{}:{child:String(child)})})),
    });
    const saved={session,transcript,stage,render,access,scrollTop:0,source:undefined as ConversationSource|undefined};
    transcript.onscroll=()=>{if(saved===view&&!conversation.closest('[hidden]'))saved.scrollTop=transcript.scrollTop;};
    return saved;
  }
  const emptyView=createView(null),views=new Map<string,ReturnType<typeof createView>>();
  conversation.prepend(emptyView.stage);
  let view=emptyView;
  function pause() {
    view.access.clear();
    for(const audio of view.transcript.querySelectorAll('audio'))audio.pause();
  }
  function showView(next:ReturnType<typeof createView>) {
    // Read the old offset before changing the header or the draft size.
    if(view!==next&&!conversation.closest('[hidden]'))view.scrollTop=view.transcript.scrollTop;
    const title=state?.sessions.find(row=>row.id===next.session)?.title??'';
    if(subject.textContent!==title)subject.textContent=subject.title=title;
    if(view!==next) {
      pause();
      view.stage.replaceWith(next.stage);view=next;
      if(!view.source)revealPaperContent(view.stage);
      input.value=view.session?inputDrafts.get(view.session)||'':'';
      resizeDraft();
      if(view.scrollTop&&!previewSession)restoreTranscriptScroll(view.transcript,view.scrollTop);
    }
    if(next.session&&(next.source||!previewSession)) {
      views.delete(next.session);views.set(next.session,next);
      while(views.size>8)views.delete(views.keys().next().value!);
    }
  }
  function visibility() {
    if(!conversation.checkVisibility()){pause();picker.close();}
    else view.transcript.scrollTop=view.scrollTop;
  }
  new MutationObserver(visibility)
    .observe(conversation.closest('[data-panel]')!,{attributes:true,attributeFilter:['hidden']});
  document.addEventListener('workspace-page-change',visibility);

  const autoSizes=CSS.supports('field-sizing','content');
  function resizeDraft() {
    if(autoSizes)return;
    input.style.height = '';
    if(input.value)input.style.height=input.scrollHeight+'px';
  }
  input.oninput = () => {
    inputDrafts.set(previewSession??state!.session!, input.value);
    resizeDraft();
    updateSend();
  };
  input.onkeydown = event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      if (!send.disabled) composer.requestSubmit();
    }
  };
  composer.onsubmit = async event => {
    event.preventDefault();
    if (send.disabled) return;
    const id = state!.session!, text = input.value;
    // Recovery prompts accept only controls. Keep a draft attachment for the next task.
    const image = state!.recovery ? undefined : attachment.file(id);
    let body: FormData | {text:string; session:string} = {text, session: id};
    if (image) {
      body = new FormData();
      body.set('session', id);
      body.set('text', text);
      body.set(image.type.startsWith('audio/')?'audio':'image', image);
    }
    if(/^\/capabilities(?:\s|$)/.test(text.trim())){
      try{openCapabilities(text.trim());}catch(error){showError(error);return;}
      inputDrafts.delete(id);
      input.value='';
      resizeDraft();
      updateSend();
      return;
    }
    if(!matchMedia('(prefers-reduced-motion: reduce)').matches){
      send.querySelector('svg')!.animate([{translate:'0 0'},{translate:'0 -8px',opacity:0,offset:.44},
        {translate:'0 7px',opacity:0,offset:.45},{translate:'0 0',opacity:1}],{duration:290,easing:'ease-out'});
    }
    busy(true);
    try {
      await api('/api/message', 'POST', body);
      inputDrafts.delete(id);
      if(image)attachment.clear(id);
      if (state?.session === id) {
        input.value = '';
        resizeDraft();
        attachment.render();
      }
      await refresh();
    } catch (err) {
      showError(err);
    } finally {
      busy(false);
      if (!input.disabled && state?.session === id) input.focus();
    }
  };


  // Keystrokes change only the draft. The session and attachment controls
  // own the other send conditions, including the preview acknowledgement.
  let canSend=false,visionBlocked=false;
  function updateSend() {
    const text=input.value.trim();
    const disabled=!canSend||!text||!acceptsDraft(state?.recovery,input.value)
      ||visionBlocked&&!/^\/capabilities(?:\s|$)/.test(text);
    if(send.disabled!==disabled)send.disabled=disabled;
  }
  function controls() {
    // A preview owns only the target's local draft. Sending, attachments
    // and model changes still need the selected driver's acknowledgement.
    input.disabled = !online || (previewSession===null&&(!state?.session || !state.connected || acting));
    const saving=!!state?.session&&savingModels.has(state.session);
    if(options.ariaBusy!==String(saving))options.ariaBusy=String(saving);
    attachment.render();
    const mode=online&&previewSession===null&&state?.connected?state.recovery:undefined;
    recovery(mode,!input.disabled&&!!state?.ready,view.transcript,state?.capacity);
    visionBlocked=attachment.needsVision(previewSession===null&&!mode?state?.vision?.route:undefined,input.disabled||saving);
    canSend=previewSession===null&&!input.disabled&&!saving&&!!state?.ready;
    updateSend();
    const stopping=!!state?.turnInProgress&&state.connected&&!state.ready&&previewSession===null;
    if(send.hidden!==stopping){
      send.hidden=stopping;
      stop.hidden=!stopping;
    }
    stop.disabled=input.disabled;
    model.disabled = vision.disabled = input.disabled || saving || previewSession!==null;
    if(state)selection.update(previewSession===null?state.session:null,state.taskSelection,state.configurationUpdate,model.disabled||!!state.recovery);
    if(state)capacity.update({session:previewSession===null&&state.connected?state.session:null,capacity:state.capacity,
      enabled:state.autoCompact,change:state.configurationUpdate,ready:state.ready,recovery:state.recovery,locked:model.disabled});
    for(const button of mediaControls)button.disabled=model.disabled;
    options.hidden=!state?.composer;
    options.toggleAttribute('data-preview',previewSession!==null);
    const placeholder = previewSession!==null?'Write a draft while this session opens…':!state ? 'Connecting…' : !state.session ? 'Start a new session to chat…' : !state.connected
      ? 'Session disconnected' : attachment.file(state.session) ? 'Ask about this attachment…' : 'Message Echidna…';
    if(input.placeholder!==placeholder)input.placeholder=placeholder;
    if (!online) selectionProgress.hidden = true;
  }
  function pruneViews(next:WorkspaceState) {
    for(const id of views.keys())if(!next.sessions.some(row=>row.id===id&&row.status==='active'))views.delete(id);
  }
  async function readPreview(session:string,target:ReturnType<typeof createView>) {
    try {
      const preview=await api<{session:string;messages:Message[]|null}>('/api/session/preview?'+new URLSearchParams({session}));
      if(view!==target||previewSession!==session||!preview.messages?.length)return;
      if(preview.session!==session)throw new Error('The saved preview belongs to a different Session.');
      target.render(preview.messages,{session,connected:false,ready:false,switched:true});
      restoreNotice.hidden=false;
    } catch(error) {
      if(view===target&&previewSession===session)showError(error);
    }
  }
  let currentSource:ConversationSource;
  function update(next: WorkspaceState, switched: boolean, live: boolean, source:ConversationSource) {
      if (switched) picker.close();
      state = next;
      currentSource=source;
      pruneViews(next);
      if(previewSession!==null&&next.sessions.some(row=>row.id===previewSession&&row.status==='active'))return;
      previewSession=null;restoreNotice.hidden=true;
      showView(next.session===view.session?view:next.session?views.get(next.session)??createView(next.session):emptyView);
      view.source=source;
      timing.update(next.timings);
      if (next.composer) {
        renderModelLabels(options,next.composer,next.vision,next.configurationUpdate!,true);
        mediaLabelsUpdate(options,next.media);
      }
      updateSelectionProgress(selectionProgress, next, live);
      view.render(next.messages, {switched:false, ready:next.ready, connected:next.connected, session:next.session});
  }
  return {
    update,
    cachedSource:(session:string)=>views.get(session)?.source,
    restorePreview(session:string|null) {
      if(session===null) {
        if(previewSession===null)return;
        previewSession=null;restoreNotice.hidden=true;
        if(state)update(state,false,online,currentSource);
        return;
      }
      const cached=views.get(session);
      previewSession=session;picker.close();
      const next=cached??createView(session);
      showView(next);timing.update(undefined);
      if(!cached){
        next.transcript.append(loadingPreview('Restoring “'+(subject.title||session)+'” · You can write a draft now.'));
        void readPreview(session,next);
      }
      restoreNotice.textContent='Preview · '+session;
      restoreNotice.title='Restoring session · '+session+'. Showing the last viewed conversation.';
      restoreNotice.hidden=!cached;selectionProgress.hidden=true;
      // Preview controls settle synchronously in the caller. Restore once
      // at their final size, before paint and only for the selected view.
      if(next.scrollTop)queueMicrotask(()=>{
        if(view===next)restoreTranscriptScroll(next.transcript,next.scrollTop);
      });
    },
    selection(next: WorkspaceState, live: boolean) { pruneViews(next);if(previewSession===null)updateSelectionProgress(selectionProgress, next, live); },
    availability(live: boolean, locked: boolean) { online = live; acting = locked; controls(); },
    get selecting() { return !selectionProgress.hidden; }
  };
}
