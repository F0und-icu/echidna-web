import type {MemoryDoc, MemoryScope, MemoryWrite} from '../../shared/workbench.js';
import {icon,loadingPreview,revealPaperContent,waitMark} from '../dom.js';
import {renderMarkdown} from '../guidance/markdown.js';
import {memoryDocuments} from './documents.js';

type MemoryApi = (path: string, method?: 'PUT', data?: MemoryWrite) => Promise<MemoryDoc>;

interface EditorDocument {
  base: MemoryDoc | null;
  draft: string;
  remote: MemoryDoc | null;
  busy: 'read' | 'save' | null;
  refreshQueued: boolean;
  error: string;
  editing: boolean;
  previewTop: number;
  cursor?: {start: number; end: number; direction: 'forward' | 'backward' | 'none'; top: number; left: number};
}

const newDocument = (): EditorDocument => ({
  base: null, draft: '', remote: null, busy: null, refreshQueued: false, error: '', editing: false, previewTop: 0
});
const newDocuments = (): Record<MemoryScope, EditorDocument> => ({project: newDocument(), agent: newDocument()});
const textareaText = (text: string) => text.replace(/\r\n?/g, '\n');

function dirty(doc: EditorDocument): doc is EditorDocument & {base: MemoryDoc} {
  return !!doc.base?.available && doc.draft !== doc.base.text;
}

export function setupMemory(root: HTMLElement, api: MemoryApi) {
  root.innerHTML = `
    <div class="memory-toolbar">
      <div class="panel-tabs" role="group" aria-label="Memory scope"><button type="button" data-scope="project" aria-pressed="true">Project</button><button type="button" data-scope="agent" aria-pressed="false">Agent</button></div>
      <button type="button" class="small-button memory-refresh" aria-label="Refresh memory" title="Refresh memory"></button>
    </div>
    <div class="memory-document-list"></div>
    <div class="memory-file"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" aria-hidden="true"><path d="M4 1.5h7l5 5v12H4zM11 1.5v5h5M7 10h6m-6 3h6"/></svg><span class="memory-path">core.md</span>
      <button type="button" class="small-button memory-mode" hidden>Edit</button></div>
    <article class="markdown-body memory-preview" aria-label="Project memory" tabindex="0" hidden></article>
    <div class="memory-editor" hidden><pre class="memory-lines" aria-hidden="true"></pre><div class="memory-page"><pre class="memory-paint" aria-hidden="true"></pre><textarea aria-label="Project memory Markdown" spellcheck="false" wrap="off" readonly></textarea></div></div>
    <p class="panel-hint memory-hint" hidden></p>
    <details class="memory-conflict" hidden><summary>Review changes on disk</summary>
      <pre aria-label="Latest disk version"></pre><div><button class="small-button" type="button" data-resolve="disk">Use disk version</button>
      <button class="small-button" type="button" data-resolve="draft">Keep my draft</button></div></details>
    <div class="memory-footer"><span>Markdown</span><span class="memory-status" role="status">Loading…</span>
      <button type="button" class="small-button memory-reload" hidden>Retry</button><button type="button" class="small-button memory-save" hidden>Save</button></div>`;
  const at = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const edit = at<HTMLTextAreaElement>('textarea');
  const editor = at('.memory-editor'), hint = at('.memory-hint'), paint = at('.memory-paint'), lines = at('.memory-lines');
  const loading=loadingPreview('Loading memory…');
  hint.before(loading);
  const status = at('.memory-status'), save = at<HTMLButtonElement>('.memory-save');
  const preview = at('.memory-preview'), mode = at<HTMLButtonElement>('.memory-mode');
  const documentList = at('.memory-document-list'), filePath = at('.memory-path'), refresh = at<HTMLButtonElement>('.memory-refresh');
  refresh.append(icon('refresh'));
  const reload = at<HTMLButtonElement>('.memory-reload'), conflict = at<HTMLDetailsElement>('details');
  let scope: MemoryScope = 'project';
  const draftsByIdentity = new Map<string | null, EditorDocument>();
  let session: string | null = null, binding: string | undefined, docs = newDocuments();
  let paths: Record<MemoryScope,string[]> = {project:[],agent:[]};
  let selected: Record<MemoryScope,string> = {project:'core.md',agent:'core.md'};
  let notes: Record<MemoryScope,Map<string,EditorDocument>> = {project:new Map(),agent:new Map()};
  let documentListKey = '';
  let shown: EditorDocument | undefined, previewText: string | undefined;
  function documentFor(key:MemoryScope,path=selected[key]):EditorDocument {
    if(path==='core.md')return docs[key];
    let doc=notes[key].get(path);
    if(!doc){doc=newDocument();notes[key].set(path,doc);}
    return doc;
  }
  function remember(doc: EditorDocument) {
    if (dirty(doc)) draftsByIdentity.set(doc.base.identity, doc);
  }

  function colorLines() {
    const rows = edit.value.split('\n');
    const colored = document.createDocumentFragment();
    rows.forEach((line, i) => {
      if (/^\s{0,3}#{1,6}(?:\s|$)/.test(line)) {
        const heading = document.createElement('b');
        heading.textContent = line;
        colored.append(heading);
      } else {
        colored.append(line);
      }
      if (i < rows.length - 1 || line === '') colored.append('\n');
    });
    paint.replaceChildren(colored);
    lines.textContent = rows.map((_, i) => i + 1).join('\n');
    syncScroll();
  }
  function syncScroll() {
    lines.scrollTop = paint.scrollTop = edit.scrollTop;
    paint.scrollLeft = edit.scrollLeft;
  }
  function render() {
    const doc = documentFor(scope), changed = dirty(doc);
    const listKey=JSON.stringify([scope,selected[scope],paths[scope]]);
    if(documentListKey!==listKey) {
      documentListKey=listKey;
      const focused=documentList.contains(document.activeElement),scroll=documentList.firstElementChild?.scrollLeft??0;
      const chooser=memoryDocuments(paths[scope],selected[scope],path=>{
        selected[scope]=path;render();void read(scope);
      });
      documentList.replaceChildren(chooser);chooser.scrollLeft=scroll;
      if(focused)chooser.querySelector<HTMLButtonElement>('[aria-pressed=true]')!.focus({preventScroll:true});
    }
    filePath.textContent=selected[scope];
    filePath.title=selected[scope];
    refresh.disabled=!!doc.busy;
    const available = doc.base?.available;
    const writable = (doc.remote || doc.base)?.writable;
    const editing = !!available && !!writable && doc.editing;
    const enterEdit = editing && (editor.hidden || shown !== doc);
    const enterPreview = available && !editing && (preview.hidden || shown !== doc);
    if (shown && !editor.hidden && (!editing || shown !== doc)) {
      shown.cursor = {start:edit.selectionStart, end:edit.selectionEnd, direction:edit.selectionDirection,
        top:edit.scrollTop, left:edit.scrollLeft};
    }
    if (shown && !preview.hidden && (editing || !available || shown !== doc)) shown.previewTop = preview.scrollTop;
    if (shown !== doc) {
      preview.replaceChildren();
      previewText = undefined;
      shown = doc;
    }
    edit.readOnly = !editing || doc.busy === 'save';
    editor.hidden = !editing;
    preview.hidden = !available || editing;
    mode.hidden = !available || !writable;
    const modeLabel = editing ? 'Preview' : 'Edit';
    if (mode.textContent !== modeLabel) mode.textContent = modeLabel;
    if (!preview.hidden && previewText !== doc.draft) {
      if(doc.draft.trim())renderMarkdown(preview, doc.draft);
      else preview.textContent='This memory document is empty.';
      previewText = doc.draft;
    }
    if (enterPreview) preview.scrollTop = doc.previewTop;
    loading.hidden=!!doc.base||!!doc.error;
    hint.hidden=!!available||!loading.hidden;
    hint.textContent=doc.base?.reason||doc.error;
    let label = 'Loading…';
    if (doc.busy === 'save') label = 'Saving…';
    else if (doc.base) {
      if (doc.remote) label = writable ? 'Changed on disk' : 'Draft retained · read only';
      else if (changed) label = 'Unsaved changes';
      else if (!available) label = 'Unavailable';
      else if (!writable) label = 'Read only';
      else label = doc.base.present ? '✓  Saved locally' : 'New file · not saved';
    }
    if (status.textContent !== (doc.error || label)) {
      status.textContent=doc.error||label;
      if(doc.busy==='save')status.prepend(waitMark());
    }
    status.title = (doc.remote || doc.base)?.reason || '';
    status.classList.toggle('saved', label.startsWith('✓') && !doc.error);
    status.classList.toggle('error', !!doc.error || !!doc.remote);
    save.hidden = !writable || !changed || !!doc.remote;
    save.disabled = !!doc.busy;
    reload.hidden = !doc.error;
    reload.disabled = !!doc.busy;
    conflict.hidden = !doc.remote;
    if (doc.remote) {
      at('details pre').textContent = doc.remote.available ? doc.remote.text : (doc.remote.reason ?? null);
      at<HTMLButtonElement>('[data-resolve=draft]').disabled = !doc.remote.writable;
    } else {
      conflict.open = false;
    }
    if (edit.value !== textareaText(doc.draft)) {
      edit.value = doc.draft;
      colorLines();
    }
    if (enterEdit) {
      const cursor = doc.cursor;
      edit.setSelectionRange(cursor?.start ?? 0, cursor?.end ?? 0, cursor?.direction);
      edit.scrollTop = cursor?.top ?? 0;
      edit.scrollLeft = cursor?.left ?? 0;
      syncScroll();
    }
  }

  async function read(key: MemoryScope, writeError = '', path = selected[key]) {
    let doc = documentFor(key,path);
    if (doc.busy) {
      doc.refreshQueued = true;
      return;
    }
    doc.busy = 'read';
    doc.error = '';
    if (scope === key) render();
    try {
      const disk = await api('/api/memory?' + new URLSearchParams({scope:key,path}));
      if (doc !== documentFor(key,path)) return;
      paths[key]=disk.documents;
      if (doc.base?.identity !== disk.identity) {
        const refreshQueued = doc.refreshQueued;
        remember(doc);
        doc = (path==='core.md'&&draftsByIdentity.get(disk.identity)) || newDocument();
        doc.refreshQueued ||= refreshQueued;
        if(path==='core.md') {
          draftsByIdentity.delete(disk.identity);
          docs[key] = doc;
        } else notes[key].set(path,doc);
      }
      if (dirty(doc)) {
        doc.remote = doc.base.revision !== disk.revision || !disk.writable ? disk : null;
        if (!doc.remote) doc.error = writeError;
      } else {
        doc.base = disk;
        doc.draft = disk.text;
        doc.remote = null;
      }
    } catch (err) {
      doc.error = err instanceof Error ? err.message : String(err);
    } finally {
      doc.busy = null;
      if (doc === documentFor(scope)) render();
      if (doc.refreshQueued && doc === documentFor(key,path)) {
        doc.refreshQueued = false;
        void read(key,'',path);
      }
    }
  }

  for (const nextScope of ['project', 'agent'] as const) {
    const tab = at<HTMLButtonElement>('[data-scope=' + nextScope + ']');
    tab.prepend(icon(nextScope==='project'?'project':'persona'));
    tab.onclick = () => {
      const switched=scope!==nextScope;
      scope = nextScope;
      for (const btn of root.querySelectorAll('[data-scope]')) btn.setAttribute('aria-pressed', String(btn === tab));
      edit.setAttribute('aria-label', tab.textContent + ' memory Markdown');
      preview.setAttribute('aria-label', tab.textContent + ' memory');
      render();
      if(switched)revealPaperContent(documentFor(scope).editing?edit:preview);
      void read(scope);
    };
  }
  mode.onclick = () => {
    const doc = documentFor(scope);
    doc.editing = !doc.editing;
    render();
    const target = doc.editing ? edit : preview;
    target.focus({preventScroll:true});
    revealPaperContent(target);
  };
  edit.oninput = () => {
    const doc = documentFor(scope), base = doc.base!.text;
    // A textarea uses LF even when the file uses CRLF. Preserve the file's line endings on save.
    doc.draft = edit.value === textareaText(base) ? base : edit.value.replaceAll('\n', base.match(/\r\n|\r|\n/)?.[0] ?? '\n');
    colorLines();
    render();
  };
  edit.onscroll = syncScroll;
  root.onkeydown = event => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      if (!save.hidden && !save.disabled) save.click();
    }
  };
  save.onclick = async () => {
    const key = scope, doc = docs[key];
    const startedOnSave = document.activeElement === save;
    doc.busy = 'save';
    doc.error = '';
    render();
    let stale = false;
    try {
      const disk = await api('/api/memory', 'PUT', { scope: key, text: doc.draft, revision: doc.base!.revision, session });
      doc.base = disk;
      if(doc===docs[key])paths[key] = disk.documents;
      doc.draft = disk.text;
      doc.editing = false;
    } catch (err) {
      stale = err instanceof Error && 'status' in err && err.status === 409;
      doc.error = err instanceof Error ? err.message : String(err);
    } finally {
      doc.busy = null;
      if ((stale || doc.refreshQueued) && doc === docs[key]) {
        doc.refreshQueued = false;
        await read(key, doc.error, 'core.md');
      }
      if (doc === documentFor(scope)) {
        const returnFocus = document.activeElement === edit || document.activeElement === save
          || (startedOnSave && document.activeElement === document.body);
        render();
        if (!doc.editing && !dirty(doc) && returnFocus) mode.focus({preventScroll:true});
      }
    }
  };
  reload.onclick = () => read(scope);
  refresh.onclick = () => read(scope);
  for (const btn of root.querySelectorAll<HTMLButtonElement>('[data-resolve]')) {
    btn.onclick = () => {
      const doc = documentFor(scope);
      doc.base = doc.remote;
      doc.editing = btn.dataset.resolve === 'draft';
      if (!doc.editing) doc.draft = doc.remote!.text;
      doc.remote = null;
      doc.error = '';
      render();
      (doc.editing ? edit : preview).focus({preventScroll:true});
    };
  }
  function hasDraft() {
    return Object.values(docs).some(dirty)||[...draftsByIdentity.values()].some(dirty);
  }
  window.addEventListener('beforeunload', event => {
    if (hasDraft()) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
  colorLines();
  function load(nextSession: string | null, nextBinding: string) {
    if (session !== nextSession || binding !== nextBinding) {
      for (const doc of Object.values(docs)) remember(doc);
      session = nextSession;
      binding = nextBinding;
      docs = newDocuments();
      paths={project:[],agent:[]};
      selected={project:'core.md',agent:'core.md'};
      notes={project:new Map(),agent:new Map()};
      render();
    }
    return read(scope);
  }
  return {load,hasDraft};
}
