import type {GuidanceCatalog, GuidanceDocument, GuidanceEntry, GuidanceGroup, OperatingGuide} from '../../shared/guidance.js';
import type {AgentReload} from '../../shared/workbench.js';
import {api} from '../api.js';
import {at, icon, node, revealPaperContent, waitMark} from '../dom.js';
import {renderMarkdown} from './markdown.js';

const sections = {persona:'Persona', work:'Work', methods:'Methods', domains:'Domains', phases:'Phases', rules:'Rules'} satisfies Record<GuidanceGroup, string>;
const fileUrl = (id: string) => '/api/guidance/' + encodeURIComponent(id);
const normalize = (text: string) => text.replace(/\r\n?/g, '\n');

export function setupGuidance(root: HTMLElement) {
  root.className = 'guidance-stage';
  root.innerHTML = `
    <div class="guidance-layout">
      <aside class="guidance-directory">
        <h2 id="guidance-name">Agent definition</h2>
        <fieldset class="guidance-files"><legend class="sr-only">Instruction files</legend>
          <div class="guidance-groups" role="group" aria-label="File categories"></div>
          <div class="guidance-entries" role="group" aria-label="Files in this category" hidden></div>
        </fieldset>
        <p class="guidance-availability"></p>
        <p class="guidance-reload-state" role="status" hidden></p>
        <details class="guidance-rsi" hidden><summary></summary><p></p></details>
      </aside>
      <article class="guidance-document" id="guidance-document" aria-labelledby="guidance-title">
        <header><div><h2 id="guidance-title">Instructions</h2><p class="guidance-path"></p></div>
          <div class="guidance-actions"><button type="button" class="action-button guidance-edit" hidden>Edit</button>
          <button type="button" class="action-button guidance-reload">Refresh source</button></div></header>
        <div class="guidance-preview markdown-body" hidden></div>
        <label for="guidance-text" class="sr-only">Instruction text</label>
        <textarea id="guidance-text" spellcheck="false" hidden disabled></textarea>
        <footer><span role="status" class="guidance-status"></span>
          <button type="button" class="action-button guidance-save" aria-keyshortcuts="Control+S Meta+S" hidden disabled>Save changes</button></footer>
      </article>
    </div>`;
  const find = <T extends HTMLElement>(selector: string) => at<T>(selector, root);
  const menu = find<HTMLFieldSetElement>('.guidance-files');
  const groups = find('.guidance-groups'), entries = find('.guidance-entries');
  const title = find('#guidance-title'), path = find('.guidance-path'), status = find('.guidance-status');
  const text = find<HTMLTextAreaElement>('textarea'), save = find<HTMLButtonElement>('.guidance-save');
  const reload = find<HTMLButtonElement>('.guidance-reload');
  const edit = find<HTMLButtonElement>('.guidance-edit'), preview = find('.guidance-preview');
  const availability = find('.guidance-availability'), rsi = find<HTMLDetailsElement>('.guidance-rsi');
  const reloadState = find('.guidance-reload-state');
  const drafts = new Map<string, {base: GuidanceDocument; value: string}>();
  const selected = new Map<string, string>();
  let session: string | null = null, editing = false, operating = false, operatingLoaded = false;
  let catalog: GuidanceCatalog | undefined, current: GuidanceEntry | undefined, base: GuidanceDocument | undefined;
  let load = 0, saving = false, previewTop = 0;
  const draftKey = (id: string) => session + '\0' + id;

  function controls() {
    const dirty = !!base && drafts.has(draftKey(base.id));
    text.hidden = !editing || !base;
    text.disabled = text.hidden;
    text.readOnly = saving;
    preview.hidden = (operating ? !operatingLoaded : !base) || editing;
    edit.hidden = !base || catalog?.builtin === true;
    edit.disabled = saving;
    edit.textContent = editing ? 'Preview' : 'Edit';
    save.hidden = !base || catalog?.builtin === true || (!editing && !dirty);
    save.disabled = saving || !dirty;
    reload.disabled = saving || !session;
    reload.textContent = operating ? 'Refresh guide' : 'Refresh source';
    menu.disabled = saving || !session;
  }

  function fileMenu() {
    const focused = menu.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.choice : undefined;
    groups.replaceChildren();
    entries.replaceChildren();
    const guide = node('button', 'guidance-icon');
    guide.type = 'button';
    guide.dataset.choice = 'operating';
    guide.setAttribute('aria-pressed', String(operating));
    guide.setAttribute('aria-controls', 'guidance-document');
    guide.title = 'Current platform operating guide · read only';
    guide.append(icon('guidance'), node('span', '', 'Operating guide'));
    guide.onclick = () => { if (!operating || !operatingLoaded) void openOperating(true); };
    groups.append(guide);
    for (const group of Object.keys(sections) as GuidanceGroup[]) {
      const files = catalog?.documents.filter(file => file.group === group) ?? [];
      if (!files.length) continue;
      const active = current?.group === group;
      const button = node('button', 'guidance-icon');
      button.type = 'button';
      button.dataset.choice = group;
      button.setAttribute('aria-pressed', String(active));
      button.setAttribute('aria-controls', 'guidance-document');
      button.title = sections[group] + (files.length === 1 ? ' · ' + files[0].path : ' · ' + files.length + ' files');
      button.append(icon(group), node('span', '', sections[group]));
      if (files.some(file => drafts.has(draftKey(file.id)))) {
        button.classList.add('has-draft');
        button.append(node('span', 'sr-only', ' (draft)'));
      }
      button.onclick = () => {
        const file = files.find(file => file.id === selected.get(draftKey(group))) ?? files[0];
        if (current?.id !== file.id || !base) void select(file, true);
      };
      groups.append(button);
      if (active && files.length > 1) for (const file of files) {
        const choice = node('button', 'guidance-entry', file.label);
        choice.type = 'button';
        choice.dataset.choice = file.id;
        choice.title = file.path;
        choice.setAttribute('aria-controls', 'guidance-document');
        choice.setAttribute('aria-pressed', String(file.id === current?.id));
        if (drafts.has(draftKey(file.id))) choice.append(node('span', '', ' (draft)'));
        choice.onclick = () => { if (current?.id !== file.id || !base) void select(file, true); };
        entries.append(choice);
      }
    }
    entries.hidden = !entries.childElementCount;
    menu.hidden = !session;
    if (focused) menu.querySelector<HTMLButtonElement>('[data-choice="' + CSS.escape(focused) + '"]')?.focus({preventScroll:true});
  }

  async function openOperating(fromPicker = false, top = 0) {
    if (!session) return;
    const turn = ++load;
    operating = true;
    operatingLoaded = false;
    current = base = undefined;
    editing = false;
    text.value = '';
    selected.set(session, 'operating');
    title.textContent = 'Operating guide';
    path.textContent = 'Current platform guidance · not a historical request or loaded Agent instructions.';
    status.classList.remove('editor-saved');
    status.replaceChildren(waitMark(),'Reading platform guidance…');
    fileMenu();
    controls();
    try {
      const guide = await api<OperatingGuide>('/api/guidance/operating?session=' + encodeURIComponent(session));
      if (turn !== load) return;
      renderMarkdown(preview, guide.text);
      operatingLoaded = true;
      status.textContent = 'Read only · included with the next non-command message.';
    } catch (error) {
      if (turn === load) status.textContent = 'Could not read platform guidance. ' + (error instanceof Error ? error.message : String(error));
    } finally {
      if (turn === load) {
        controls();
        root.scrollTop = top;
        if (fromPicker && operatingLoaded) revealPaperContent(preview);
      }
    }
  }

  async function select(file: GuidanceEntry, fromPicker = false, top = 0) {
    if (!session) return;
    const turn = ++load;
    previewTop = top;
    operating = operatingLoaded = false;
    current = file;
    selected.set(session, file.id);
    selected.set(draftKey(file.group), file.id);
    base = undefined;
    editing = false;
    text.value = '';
    title.textContent = file.label;
    path.textContent = file.path;
    fileMenu();
    status.classList.remove('editor-saved');
    status.replaceChildren(waitMark(),'Reading file…');
    controls();
    try {
      const draft = drafts.get(draftKey(file.id));
      const doc = draft?.base ?? await api<GuidanceDocument>(fileUrl(file.id) + '?session=' + encodeURIComponent(session));
      if (turn !== load) return;
      base = doc;
      text.value = draft?.value ?? doc.text;
      renderMarkdown(preview, text.value);
      status.textContent = draft ? 'Unsaved changes' : catalog!.builtin ? 'Built-in · Read only' : 'Saved on disk';
    } catch (error) {
      if (turn === load) status.textContent = 'Could not open ' + file.label + '. ' + (error instanceof Error ? error.message : String(error));
    } finally {
      if (turn === load) {
        controls();
        root.scrollTop = top;
        if (fromPicker && base) revealPaperContent(preview);
      }
    }
  }

  function clearDocument(message: string) {
    current = undefined;
    base = undefined;
    operating = operatingLoaded = false;
    editing = false;
    preview.replaceChildren();
    title.textContent = 'Instructions';
    path.textContent = text.value = '';
    status.classList.remove('editor-saved');
    status.textContent = message;
    fileMenu();
    controls();
  }

  async function show(force = false) {
    if (saving) return;
    if (!session) {
      clearDocument('Open a session to view its instructions.');
      return;
    }
    const turn = ++load;
    const previous = base?.id, top = root.scrollTop;
    if (force || !base || (!editing && !drafts.has(draftKey(base.id)))) {
      base = undefined;
      controls();
      status.classList.remove('editor-saved');
      status.replaceChildren(waitMark(),'Reading agent definition…');
    }
    try {
      const next = await api<GuidanceCatalog>('/api/guidance?session=' + encodeURIComponent(session));
      if (turn !== load) return;
      catalog = next;
      find('#guidance-name').textContent = next.name;
      const research = next.research.enabled;
      availability.textContent = (research
        ? 'Research source enabled · source defaults: '+next.research.domain+' / '+next.research.phase+'. '
        : 'Research is not enabled in this source definition; no domain or phase files are declared. ')+(next.builtin
        ? 'These instructions ship with Echidna. Select an external agent definition in Configuration to edit its files.'
        : 'This page shows source files on disk. Compatible edits reach the running Session after a successful /agent reload.');
      rsi.hidden = false;
      rsi.querySelector('summary')!.textContent = 'Source RSI ' + (next.rsi.enabled ? 'enabled' : 'disabled');
      rsi.querySelector('p')!.textContent = 'Persona: ' + (next.rsi.persona ? 'enabled' : 'disabled')
        + ' · Methods: ' + (next.rsi.methods ? 'enabled' : 'disabled')
        + ' · Active improvement: ' + (next.rsi.improvement ? 'enabled' : 'disabled')
        + '. Source settings only; the current Session binding may differ. Changing RSI availability or active improvement requires a new Session.'
        + (next.builtin ? ' To enable RSI, use an external Agent definition and start a new Session.' : '');
      const last = selected.get(session);
      if (last === 'operating') { await openOperating(false, top); return; }
      const file = next.documents.find(file => file.id === last) ?? next.documents[0];
      if (file && base?.id === file.id) {
        fileMenu();
        return;
      }
      if (file) await select(file, false, previous === file.id ? top : 0);
      else clearDocument('No Markdown instruction files are declared in this definition.');
    } catch (error) {
      if (turn !== load) return;
      const message = error instanceof Error ? error.message : String(error);
      availability.textContent = 'Could not read Agent sources. ' + message;
      rsi.hidden = true;
      if (base) status.textContent = message;
      else { catalog = undefined; clearDocument(message); }
      if (selected.get(session) === 'operating') await openOperating(false, top);
    }
  }

  function setSession(id: string | null) {
    if (id === session) return;
    session = id;
    ++load;
    saving = false;
    catalog = undefined;
    find('#guidance-name').textContent = 'Agent definition';
    availability.textContent = '';
    reloadState.hidden = true;
    rsi.hidden = true;
    rsi.open = false;
    clearDocument('');
    if (!root.hidden) void show();
  }

  function setReload(value: AgentReload | null) {
    if (!value || value.session !== session) { reloadState.hidden = true; return; }
    reloadState.hidden = false;
    const labels = {queued:'Queued until the turn finishes', applying:'Applying', applied:'Applied',
      rejected:'Rejected', cancelled:'Cancelled', failed:'Failed'};
    reloadState.textContent = 'Last reload: ' + labels[value.status]
      + (value.status === 'applied' ? ' · Later source edits need another reload.'
        : ['rejected', 'cancelled', 'failed'].includes(value.status) ? ' · ' + value.message : '');
    reloadState.title = value.message;
  }

  edit.onclick = () => {
    if (!editing) previewTop = root.scrollTop;
    editing = !editing;
    if (!editing) renderMarkdown(preview, text.value);
    controls();
    if (editing) text.focus({preventScroll:true});
    else root.scrollTop = previewTop;
    revealPaperContent(editing ? text : preview);
  };
  text.oninput = () => {
    if (!base) return;
    const key = draftKey(base.id), wasDirty = drafts.has(key);
    if (text.value === normalize(base.text)) drafts.delete(key);
    else drafts.set(key, {base, value:text.value});
    if (wasDirty !== drafts.has(key)) fileMenu();
    status.classList.remove('editor-saved');
    const label = drafts.has(key) ? 'Unsaved changes' : 'Saved on disk';
    if (status.textContent !== label) status.textContent = label;
    controls();
  };
  reload.onclick = () => {
    if (current && drafts.has(draftKey(current.id))) {
      if (!window.confirm('Discard the unsaved edits to this file and reload it from disk?')) return;
      drafts.delete(draftKey(current.id));
    }
    void show(true);
  };
  save.onclick = async () => {
    if (!base) return;
    const turn = ++load, key = draftKey(base.id), draft = drafts.get(key)!;
    const newline = base.text.match(/\r\n|\r|\n/)?.[0] ?? '\n';
    const startedOnSave = document.activeElement === save;
    let focusEdit = false;
    saving = true;
    controls();
    status.replaceChildren(waitMark(),'Saving…');
    try {
      const saved = await api<GuidanceDocument>(fileUrl(base.id), 'PUT', {session, text:draft.value.replaceAll('\n', newline), revision:base.revision});
      if (drafts.get(key) === draft) drafts.delete(key);
      if (turn !== load) return;
      focusEdit = document.activeElement === text || document.activeElement === save
        || (startedOnSave && document.activeElement === document.body);
      base = saved;
      editing = false;
      text.value = saved.text;
      renderMarkdown(preview, text.value);
      fileMenu();
      status.textContent = 'Saved on disk. To update a session using this definition, enter /agent reload.';
      status.classList.add('editor-saved');
      revealPaperContent(status);
    } catch (error) {
      if (turn === load) status.textContent = error instanceof Error ? error.message : String(error);
    } finally {
      if (turn === load) {
        saving = false;
        controls();
        if (!editing) root.scrollTop = previewTop;
        if (focusEdit && !root.hidden) edit.focus({preventScroll:true});
      }
    }
  };
  window.addEventListener('keydown', e => {
    if (!root.hidden && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      if (!save.hidden && !save.disabled) save.click();
    }
  });
  window.addEventListener('beforeunload', e => {
    if (drafts.size) { e.preventDefault(); e.returnValue = ''; }
  });
  return {show, setSession, setReload};
}
