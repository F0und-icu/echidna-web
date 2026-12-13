import type {WorkspaceState} from '../../shared/workbench.js';
import type {ComposerSettings} from '../../shared/composer.js';
import type {ChildListReply, OutputReply} from '../../shared/conversation.js';
import {createConversationRenderer, restoreTranscriptScroll, transcriptStage, updateSelectionProgress} from './timeline.js';
import {turnClock} from './turn-clock.js';
import {api} from '../api.js';
import {at, icon, node, revealPaperContent, waitMark} from '../dom.js';
import {setupModelPicker} from './model-picker.js';
import {renderModelLabels} from './model-options.js';
import {reasoningDisplayToggle} from './reasoning-display.js';
import {setupAttachment} from './attachment.js';
import {acceptsDraft,setupRecovery} from './recovery.js';
import {mediaButtons,mediaLabelsUpdate} from './media-options.js';
import type {ModelRole} from './model-options.js';
import type {ConversationSource} from './source.js';

export function setupConversation(conversation: HTMLElement, busy: (value:boolean)=>void, refresh: ()=>Promise<void>, showError: (error:unknown)=>void) {
  let state: WorkspaceState | undefined, online = false, acting = false;
  let previewSession:string|null=null;
  conversation.innerHTML = `
    <div class="selection-progress" hidden><span id="selection-label" role="status">Selecting task context…</span>
    <div class="selection-track" role="progressbar" aria-labelledby="selection-label"></div></div>
    <form class="composer"><div class="image-draft" hidden><img alt=""><span></span><button type="button" class="remove-image" aria-label="Remove image" title="Remove image">×</button></div>
    <input type="file" id="image-file" accept="image/png,image/jpeg" hidden>
    <textarea id="message-text" rows="1" aria-label="Message Echidna" placeholder="Message Echidna…" disabled></textarea>
    <div class="composer-row"><button type="button" class="attach-image" aria-label="Attach image" title="Attach image" disabled><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="m8 14 7.5-7.5a2.1 2.1 0 0 1 3 3L9.7 18.3a4 4 0 0 1-5.7-5.6L13 3.8a5.6 5.6 0 0 1 8 7.9l-9 9"/></svg></button>
    <div class="composer-options" hidden>
      <button type="button" class="composer-option" data-role="text" aria-label="Text model" aria-haspopup="dialog" aria-expanded="false" popovertarget="model-picker"><span class="composer-option-label">Text</span><span class="composer-option-detail"></span></button>
      <button type="button" class="composer-option" data-role="vision" aria-label="Vision model" aria-haspopup="dialog" aria-expanded="false" popovertarget="model-picker"><span class="composer-option-label">Vision</span><span class="composer-option-detail"></span></button>
    </div>
    <button type="submit" aria-label="Send message" title="Send message" disabled><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20V4m-7 7 7-7 7 7"/></svg></button></div></form>`;
  const composer = at<HTMLFormElement>('form', conversation);
  const recovery=setupRecovery(composer,async text=>{
    const session=state!.session;
    view.transcript.scrollTop=view.transcript.scrollHeight;
    busy(true);
    try { await api('/api/message','POST',{session,text});await refresh(); }
    finally { busy(false); }
  },showError);
  const timing=turnClock();
  const restoreNotice=node('span','conversation-restore');restoreNotice.hidden=true;restoreNotice.setAttribute('role','status');
  at('#conversation-title').after(timing.button,restoreNotice);
  const selectionProgress = at('.selection-progress', conversation);
  at('#selection-label',selectionProgress).prepend(waitMark());
  const input = at<HTMLTextAreaElement>('#message-text', conversation), send = at<HTMLButtonElement>('[type=submit]', composer);
  const stop=node('button','stop-turn');
  stop.type='button';stop.hidden=true;stop.title='Stop this task';stop.setAttribute('aria-label',stop.title);
  send.before(stop);
  stop.onclick=async()=>{
    busy(true);
    try{await api('/api/session/stop','POST',{session:state!.session});await refresh();}
    catch(error){showError(error);}
    finally{busy(false);}
  };
  const inputDrafts = new Map<string, string>();
  const attachment=setupAttachment(composer,{key:()=>previewSession??state?.session??null,disabled:()=>input.disabled,
    audio:()=>!!state?.media?.transcription.provider,changed:controls,error:showError});
  const options = at('.composer-options', composer);
  const [model, vision] = options.querySelectorAll<HTMLButtonElement>('button');
  options.append(reasoningDisplayToggle(showError));
  model.prepend(icon('text'));
  vision.prepend(icon('vision'));
  const picker=setupModelPicker(conversation,busy,refresh,showError,{
    id:'model-picker',read:session=>api<ComposerSettings>('/api/composer?'+new URLSearchParams({session})),
    models:(session,provider,refresh)=>api('/api/models?'+new URLSearchParams({session,provider,...(refresh?{refresh:'true'}:{})})),
    save:(session,edit)=>api('/api/composer','PUT',{session,...edit}),
  });
  mediaButtons(options,(button,role)=>{void openPicker(button,role);});
  for (const button of [model, vision]) button.onclick = event => {event.preventDefault();void openPicker(button,button===model?'text':'vision');};
  async function openPicker(button:HTMLButtonElement,role:ModelRole) {
    const session = state?.session;
    if(session)await picker.open(button,session,role);
  }
  function createView(session:string|null) {
    const transcript=node('div','conversation-log'),stage=transcriptStage(transcript);
    transcript.dataset.session=session??'';
    const render=createConversationRenderer(transcript,{
      onError:showError,
      mediaSource:(source,blob)=>'/api/media?'+new URLSearchParams({session:session!,source,...(blob?{blob}:{})}),
      onListChildren:call=>api<ChildListReply>('/api/command-output?'+new URLSearchParams({session:session!,call})),
      onReadOutput:(call,child)=>api<OutputReply>('/api/command-output?'+new URLSearchParams({session:session!,call,...(child==null?{}:{child:String(child)})})),
    });
    const saved={session,transcript,stage,render,scrollTop:0,source:undefined as ConversationSource|undefined};
    transcript.onscroll=()=>{if(transcript.checkVisibility())saved.scrollTop=transcript.scrollTop;};
    return saved;
  }
  const emptyView=createView(null),views=new Map<string,ReturnType<typeof createView>>();
  conversation.prepend(emptyView.stage);
  let view=emptyView;
  function pause() {for(const audio of view.transcript.querySelectorAll('audio'))audio.pause();}
  function showView(next:ReturnType<typeof createView>) {
    if(view!==next) {
      if(view.transcript.checkVisibility())view.scrollTop=view.transcript.scrollTop;
      pause();
      view.stage.replaceWith(next.stage);view=next;
      restoreTranscriptScroll(view.transcript,view.scrollTop);
      if(!view.source)revealPaperContent(view.stage);
      input.value=view.session?inputDrafts.get(view.session)||'':'';
      resizeDraft();
    }
    if(next.session) {
      views.delete(next.session);views.set(next.session,next);
      while(views.size>4)views.delete(views.keys().next().value!);
    }
  }
  function visibility() {
    if(!conversation.checkVisibility())pause();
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
    inputDrafts.set(state!.session!, input.value);
    resizeDraft();
    controls();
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
      if (text.trimStart().startsWith('/')) {
        showError(new Error('Send the image with a task message instead of a CLI command.'));
        return;
      }
      body = new FormData();
      body.set('session', id);
      body.set('text', text);
      body.set(image.type.startsWith('audio/')?'audio':'image', image);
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


  function controls() {
    input.disabled = !online || !state?.session || !state.connected || acting || previewSession!==null;
    attachment.render();
    const mode=online&&previewSession===null&&state?.connected?state.recovery:undefined;
    recovery(mode,!input.disabled&&!!state?.ready,view.transcript);
    send.disabled = input.disabled || !state?.ready || !input.value.trim() || !acceptsDraft(mode,input.value);
    send.hidden=!!state?.turnInProgress&&state.connected&&!state.ready&&previewSession===null;
    stop.hidden=!send.hidden;
    stop.disabled=input.disabled;
    model.disabled = vision.disabled = input.disabled;
    for(const button of options.querySelectorAll<HTMLButtonElement>('.composer-media-option'))button.disabled=input.disabled;
    options.hidden=previewSession!==null||!state?.composer;
    input.placeholder = previewSession!==null?'Restoring session…':!state ? 'Connecting…' : !state.session ? 'Start a new session to chat…' : !state.connected
      ? 'Session disconnected' : attachment.file(state.session) ? 'Ask about this attachment…' : 'Message Echidna…';
    if (!online) selectionProgress.hidden = true;
  }
  function pruneViews(next:WorkspaceState) {
    for(const id of views.keys())if(!next.sessions.some(row=>row.id===id&&row.status==='active'))views.delete(id);
  }
  let currentSource:ConversationSource;
  function update(next: WorkspaceState, switched: boolean, live: boolean, source:ConversationSource) {
      if (switched) picker.close();
      state = next;
      currentSource=source;
      pruneViews(next);
      if(previewSession!==null&&views.has(previewSession))return;
      previewSession=null;restoreNotice.hidden=true;
      showView(next.session?views.get(next.session)??createView(next.session):emptyView);
      view.source=source;
      timing.update(next.timings);
      options.hidden = !next.composer;
      if (next.composer) {
        renderModelLabels(options,next.composer,next.vision,next.configurationUpdate!,true);
        mediaLabelsUpdate(options,next.media);
      }
      attachment.render();
      updateSelectionProgress(selectionProgress, next, live);
      view.render(next.messages, {switched:false, ready:next.ready, connected:next.connected, session:next.session});
  }
  return {
    update,
    cachedSource:(session:string)=>views.get(session)?.source,
    restorePreview(session:string|null) {
      if(session===null) {
        if(previewSession===null)return false;
        previewSession=null;restoreNotice.hidden=true;
        if(state)update(state,false,online,currentSource);
        return false;
      }
      const cached=views.get(session);if(!cached)return false;
      previewSession=session;picker.close();showView(cached);timing.update(undefined);
      restoreNotice.textContent='Preview · '+session;
      restoreNotice.title='Restoring session · '+session+'. Showing the last viewed conversation.';
      restoreNotice.hidden=false;selectionProgress.hidden=true;controls();
      return true;
    },
    selection(next: WorkspaceState, live: boolean) { pruneViews(next);if(previewSession===null)updateSelectionProgress(selectionProgress, next, live); },
    availability(live: boolean, locked: boolean) { online = live; acting = locked; controls(); },
    get selecting() { return !selectionProgress.hidden; }
  };
}
