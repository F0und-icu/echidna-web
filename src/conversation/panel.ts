import type {WorkspaceState} from '../../shared/workbench.js';
import type {ComposerSettings} from '../../shared/composer.js';
import type {ChildListReply, OutputReply} from '../../shared/conversation.js';
import {createConversationRenderer, updateSelectionProgress} from './timeline.js';
import {api} from '../api.js';
import {at, icon} from '../dom.js';
import {effortLabel} from '../configuration/fields.js';
import {reasoningDisplayToggle} from './reasoning-display.js';

export function setupConversation(conversation: HTMLElement, busy: (value:boolean)=>void, refresh: ()=>Promise<void>, showError: (error:unknown)=>void) {
  let state: WorkspaceState | undefined, online = false, acting = false;
  conversation.innerHTML = `
    <div class="conversation-log" aria-label="Session transcript" tabindex="0"></div>
    <div class="selection-progress" hidden><span id="selection-label" role="status">Selecting task context…</span>
    <div class="selection-track" role="progressbar" aria-labelledby="selection-label"></div></div>
    <form class="composer"><div class="image-draft" hidden><img alt=""><span></span><button type="button" class="remove-image" aria-label="Remove image" title="Remove image">×</button></div>
    <input type="file" id="image-file" accept="image/png,image/jpeg" hidden>
    <textarea id="message-text" rows="1" aria-label="Message Echidna" placeholder="Message Echidna…" disabled></textarea>
    <div class="composer-row"><button type="button" class="attach-image" aria-label="Attach image" title="Attach image" disabled><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="m8 14 7.5-7.5a2.1 2.1 0 0 1 3 3L9.7 18.3a4 4 0 0 1-5.7-5.6L13 3.8a5.6 5.6 0 0 1 8 7.9l-9 9"/></svg></button>
    <div class="composer-options" hidden>
      <button type="button" class="composer-option" aria-label="Text model" aria-haspopup="dialog" aria-expanded="false" popovertarget="model-picker"><span>Text</span></button>
      <button type="button" class="composer-option" aria-label="Vision model" aria-haspopup="dialog" aria-expanded="false" popovertarget="model-picker"><span>Vision</span></button>
    </div>
    <button type="submit" aria-label="Send message" title="Send message" disabled><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 3 19 9-19 9 3-8 10-1-10-1z" fill="currentColor"/></svg></button></div></form>`;
  const transcript = at('.conversation-log', conversation), composer = at<HTMLFormElement>('form', conversation);
  const selectionProgress = at('.selection-progress', conversation);
  const input = at<HTMLTextAreaElement>('#message-text', conversation), send = at<HTMLButtonElement>('[type=submit]', composer);
  const inputDrafts = new Map<string, string>();
  const images = new Map<string, {file:File; url:string}>(), fileInput = at<HTMLInputElement>('#image-file', conversation);
  const attach = at<HTMLButtonElement>('.attach-image', composer), draft = at('.image-draft', composer);
  const removeImage = at<HTMLButtonElement>('button', draft);
  const options = at('.composer-options', composer);
  const [model, vision] = options.querySelectorAll<HTMLButtonElement>('button');
  options.append(reasoningDisplayToggle(showError));
  model.prepend(icon('text'));
  vision.prepend(icon('vision'));
  let picker: ReturnType<typeof import('./model-picker.js').setupModelPicker> | undefined;
  for (const button of [model, vision]) button.onclick = async event => {
    event.preventDefault();
    const session = state?.session;
    if (!session) return;
    try {
      if (!picker) {
        const {setupModelPicker} = await import('./model-picker.js');
        picker ??= setupModelPicker(conversation, busy, refresh, showError, {
          id:'model-picker', read:session=>api<ComposerSettings>('/api/composer?'+new URLSearchParams({session})),
          models:(session,provider)=>api('/api/models?'+new URLSearchParams({session,provider})),
          save:(session,edit)=>api('/api/composer','PUT',{session,...edit}),
        });
      }
      if (state?.session === session && !button.disabled) await picker.open(button, session, button === model ? 'text' : 'vision');
    } catch (error) { showError(error); }
  };
  const renderConversation = createConversationRenderer(transcript, {
    onError: showError,
    onListChildren: call => api<ChildListReply>('/api/command-output?' + new URLSearchParams({session: state!.session!, call})),
    onReadOutput: (call, child) => {
      const query = new URLSearchParams({session: state!.session!, call});
      if (child != null) query.set('child', String(child));
      return api<OutputReply>('/api/command-output?' + query);
    },
  });

  function renderImage() {
    const image = state?.session ? images.get(state.session) : undefined;
    draft.hidden = !image;
    const thumbnail = at<HTMLImageElement>('img', draft);
    if (image) thumbnail.src = image.url;
    else thumbnail.removeAttribute('src');
    at('span', draft).textContent = image?.file.name || '';
  }
  function clearImage(id: string) {
    const image = images.get(id);
    if (image) URL.revokeObjectURL(image.url);
    images.delete(id);
  }
  function chooseImage(files: FileList | null | undefined) {
    if (input.disabled || !files?.length) return;
    const file = files[0];
    if (files.length !== 1 || !['image/png', 'image/jpeg'].includes(file.type) || !file.size || file.size > 32 * 1024 * 1024) {
      showError(new Error('Choose one PNG or JPEG image up to 32 MiB.'));
      return;
    }
    clearImage(state!.session!);
    images.set(state!.session!, {file, url: URL.createObjectURL(file)});
    renderImage();
    controls();
    input.focus();
  }
  attach.onclick = () => fileInput.click();
  fileInput.onchange = () => { chooseImage(fileInput.files); fileInput.value = ''; };
  removeImage.onclick = () => { clearImage(state!.session!); renderImage(); controls(); input.focus(); };
  composer.onpaste = event => {
    if (event.clipboardData?.files.length) {
      event.preventDefault();
      chooseImage(event.clipboardData.files);
    }
  };
  composer.ondragover = event => {
    if (event.dataTransfer?.types.includes('Files')) {
      event.preventDefault();
      composer.classList.toggle('drag-image', !input.disabled);
    }
  };
  composer.ondragleave = event => {
    if (!(event.relatedTarget instanceof Node && composer.contains(event.relatedTarget))) composer.classList.remove('drag-image');
  };
  composer.ondrop = event => {
    composer.classList.remove('drag-image');
    if (!event.dataTransfer?.files.length) return;
    event.preventDefault();
    chooseImage(event.dataTransfer.files);
  };

  input.oninput = () => {
    inputDrafts.set(state!.session!, input.value);
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 106) + 'px';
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
    const image = images.get(id);
    let body: FormData | {text:string; session:string} = {text, session: id};
    if (image) {
      if (text.trimStart().startsWith('/')) {
        showError(new Error('Send the image with a task message instead of a CLI command.'));
        return;
      }
      body = new FormData();
      body.set('session', id);
      body.set('text', text);
      body.set('image', image.file);
    }
    busy(true);
    try {
      await api('/api/message', 'POST', body);
      inputDrafts.delete(id);
      clearImage(id);
      if (state?.session === id) {
        input.value = '';
        input.style.height = '';
        renderImage();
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
    input.disabled = !online || !state?.session || !state.connected || acting;
    attach.disabled = removeImage.disabled = input.disabled;
    send.disabled = input.disabled || !state?.ready || !input.value.trim();
    model.disabled = vision.disabled = input.disabled;
    input.placeholder = !state ? 'Connecting…' : !state.session ? 'Start a new session to chat…' : !state.connected
      ? 'Session disconnected' : images.has(state.session) ? 'Ask about this image…' : 'Message Echidna…';
    if (!online) selectionProgress.hidden = true;
  }
  return {
    update(next: WorkspaceState, switched: boolean, live: boolean) {
      if (switched) picker?.close();
      state = next;
      options.hidden = !next.composer;
      if (next.composer) {
        const queued = next.queuedComposer;
        const {model:id, effort:level} = queued ? queued.providers.find(item => item.id === queued.provider)! : next.composer;
        const label = level ? effortLabel(level) : 'Default effort';
        const image = queued?.vision ?? next.vision;
        const prefix = queued ? 'Next message · ' : '';
        model.title = prefix + 'Text model · ' + id + ' · ' + label;
        vision.title = prefix + 'Vision model · ' + (image?.model ?? 'No active image route');
        model.querySelector('span')!.textContent = id + ' · ' + label;
        vision.querySelector('span')!.textContent = image?.route === 'primary_direct' ? 'Vision · Text model' : image?.model ?? 'Vision · Off';
        options.dataset.queued = String(!!queued);
      }
      if (switched) {
        input.value = next.session ? inputDrafts.get(next.session) || '' : '';
        input.style.height = '';
        renderImage();
      }
      updateSelectionProgress(selectionProgress, next, live);
      renderConversation(next.messages, {switched, ready:next.ready, connected:next.connected, session:next.session});
    },
    selection(next: WorkspaceState, live: boolean) { updateSelectionProgress(selectionProgress, next, live); },
    availability(live: boolean, locked: boolean) { online = live; acting = locked; controls(); },
    get selecting() { return !selectionProgress.hidden; }
  };
}
