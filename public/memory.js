export function setupMemory(root, api) {
  root.innerHTML = `
    <div class="panel-tabs" aria-label="Memory scope"><button type="button" data-scope="project" aria-pressed="true">Project</button><button type="button" data-scope="agent" aria-pressed="false">Agent</button></div>
    <div class="memory-file"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" aria-hidden="true"><path d="M4 1.5h7l5 5v12H4zM11 1.5v5h5M7 10h6m-6 3h6"/></svg>core.md</div>
    <div class="memory-editor"><pre class="memory-lines" aria-hidden="true"></pre><div class="memory-page"><pre class="memory-paint" aria-hidden="true"></pre><textarea aria-label="Project memory Markdown" spellcheck="false" wrap="off" readonly></textarea></div></div>
    <p class="panel-hint memory-hint" hidden></p>
    <details class="memory-conflict" hidden><summary>Review changes on disk</summary>
      <pre aria-label="Latest disk version"></pre><div><button class="small-button" type="button" data-resolve="disk">Use disk version</button>
      <button class="small-button" type="button" data-resolve="draft">Keep my draft</button></div></details>
    <div class="memory-footer"><span>Markdown</span><span class="memory-status" role="status">Loading…</span>
      <button type="button" class="small-button memory-reload" hidden>Retry</button><button type="button" class="small-button memory-save" hidden>Save</button></div>`;
  const at = sel => root.querySelector(sel), edit = at('textarea');
  const editor = at('.memory-editor'), hint = at('.memory-hint'), paint = at('.memory-paint'), lines = at('.memory-lines');
  const status = at('.memory-status'), save = at('.memory-save'), reload = at('.memory-reload'), conflict = at('details');
  let scope = 'project';
  const newDocument = () => ({ base: null, draft: '', remote: null, busy: false, error: '' });
  const newDocuments = () => new Map(['project', 'agent'].map(s => [s, newDocument()]));
  const draftsByIdentity = new Map();
  let session, binding, docs = newDocuments();
  const dirty = doc => doc.base?.available && doc.draft !== doc.base.text;
  function remember(doc) {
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
    const doc = docs.get(scope), changed = dirty(doc);
    const available = doc.base?.available;
    const writable = (doc.remote || doc.base)?.writable;
    edit.readOnly = !writable || doc.busy;
    editor.hidden = !available;
    hint.hidden = !!available;
    hint.textContent = doc.base?.reason || doc.error || 'Loading memory…';
    let label = 'Loading…';
    if (!doc.busy && doc.base) {
      if (doc.remote) label = writable ? 'Changed on disk' : 'Draft retained · read only';
      else if (changed) label = 'Unsaved changes';
      else if (!available) label = 'Unavailable';
      else if (!writable) label = 'Read only';
      else label = doc.base.present ? '✓  Saved locally' : 'New file · not saved';
    }
    status.textContent = doc.error || label;
    status.title = (doc.remote || doc.base)?.reason || '';
    status.classList.toggle('saved', label.startsWith('✓') && !doc.error);
    status.classList.toggle('error', !!doc.error || !!doc.remote);
    save.hidden = !writable || !changed || !!doc.remote;
    save.disabled = doc.busy;
    reload.hidden = !doc.error;
    reload.disabled = doc.busy;
    conflict.hidden = !doc.remote;
    if (doc.remote) {
      at('details pre').textContent = doc.remote.available ? doc.remote.text : doc.remote.reason;
      at('[data-resolve=draft]').disabled = !doc.remote.writable;
    } else {
      conflict.open = false;
    }
    if (edit.value !== doc.draft) {
      edit.value = doc.draft;
      colorLines();
    }
  }

  async function read(key, writeError = '') {
    let doc = docs.get(key);
    if (doc.busy) {
      doc.refreshQueued = true;
      return;
    }
    doc.busy = true;
    doc.error = '';
    if (scope === key) render();
    try {
      const disk = await api('/api/memory?scope=' + key);
      if (doc !== docs.get(key)) return;
      if (doc.base?.identity !== disk.identity) {
        const refreshQueued = doc.refreshQueued;
        remember(doc);
        doc = draftsByIdentity.get(disk.identity) || newDocument();
        doc.refreshQueued ||= refreshQueued;
        draftsByIdentity.delete(disk.identity);
        docs.set(key, doc);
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
      doc.error = err.message;
    } finally {
      doc.busy = false;
      if (doc === docs.get(scope)) render();
      if (doc.refreshQueued && doc === docs.get(key)) {
        doc.refreshQueued = false;
        void read(key);
      }
    }
  }

  for (const tab of root.querySelectorAll('[data-scope]')) {
    tab.onclick = () => {
      scope = tab.dataset.scope;
      for (const btn of root.querySelectorAll('[data-scope]')) btn.setAttribute('aria-pressed', String(btn === tab));
      edit.setAttribute('aria-label', tab.textContent + ' memory Markdown');
      render();
      void read(scope);
    };
  }
  edit.oninput = () => {
    docs.get(scope).draft = edit.value;
    colorLines();
    render();
  };
  edit.onscroll = syncScroll;
  edit.onkeydown = event => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      if (!save.hidden && !save.disabled) save.click();
    }
  };
  save.onclick = async () => {
    const key = scope, doc = docs.get(key);
    doc.busy = true;
    doc.error = '';
    render();
    status.textContent = 'Saving…';
    let stale = false;
    try {
      const disk = await api('/api/memory', 'PUT', { scope: key, text: doc.draft, revision: doc.base.revision, session });
      doc.base = disk;
      doc.draft = disk.text;
    } catch (err) {
      stale = err.status === 409;
      doc.error = err.message;
    } finally {
      doc.busy = false;
      if ((stale || doc.refreshQueued) && doc === docs.get(key)) {
        doc.refreshQueued = false;
        await read(key, doc.error);
      }
      if (doc === docs.get(scope)) render();
    }
  };
  reload.onclick = () => read(scope);
  for (const btn of root.querySelectorAll('[data-resolve]')) {
    btn.onclick = () => {
      const doc = docs.get(scope);
      doc.base = doc.remote;
      if (btn.dataset.resolve === 'disk') doc.draft = doc.remote.text;
      doc.remote = null;
      doc.error = '';
      render();
      edit.focus();
    };
  }
  window.addEventListener('beforeunload', event => {
    if ([...docs.values(), ...draftsByIdentity.values()].some(dirty)) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
  colorLines();
  return (nextSession, nextBinding) => {
    if (session !== nextSession || binding !== nextBinding) {
      for (const doc of docs.values()) remember(doc);
      session = nextSession;
      binding = nextBinding;
      docs = newDocuments();
      render();
    }
    return read(scope);
  };
}
