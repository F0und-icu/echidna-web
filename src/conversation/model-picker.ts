import type {ComposerEdit, ComposerSettings} from '../../shared/composer.js';
import {api} from '../api.js';
import {node} from '../dom.js';
import {modelOptions, type ModelRole} from './model-options.js';

export function setupModelPicker(root: HTMLElement, busy: (value:boolean) => void, refresh: () => Promise<void>, showError: (error:unknown) => void) {
  const panel = node('div', 'composer-picker'), title = node('h3'), fields = node('div', 'picker-fields'), status = node('p');
  panel.popover = 'auto';
  panel.id = 'model-picker';
  panel.tabIndex = -1;
  title.id = 'model-picker-title';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-labelledby', title.id);
  status.setAttribute('role', 'status');
  panel.append(title, fields, status);
  root.append(panel);
  let anchor: HTMLButtonElement | undefined, load = 0;

  function position() {
    if (!panel.matches(':popover-open') || !anchor) return;
    const rect = anchor.getBoundingClientRect();
    panel.style.left = Math.max(8, Math.min(rect.left, innerWidth - panel.offsetWidth - 8)) + 'px';
    const above = rect.top - panel.offsetHeight - 8;
    panel.style.top = (above >= 8 ? above : Math.max(8, Math.min(rect.bottom + 8, innerHeight - panel.offsetHeight - 8))) + 'px';
  }
  new ResizeObserver(position).observe(panel);
  window.addEventListener('resize', position);
  document.addEventListener('scroll', event => { if (!(event.target instanceof Node && panel.contains(event.target))) position(); }, true);
  panel.addEventListener('beforetoggle', event => {
    if ((event as ToggleEvent).newState === 'closed') {
      load++;
      anchor?.setAttribute('aria-expanded', 'false');
    }
  });
  fields.onkeydown = event => {
    const buttons = [...fields.querySelectorAll<HTMLButtonElement>('button:enabled')];
    const index = buttons.indexOf(event.target as HTMLButtonElement);
    if (index < 0) return;
    const keys: Record<string, number> = {ArrowDown:(index + 1) % buttons.length, ArrowUp:(index + buttons.length - 1) % buttons.length, Home:0, End:buttons.length - 1};
    if (Object.hasOwn(keys, event.key)) { event.preventDefault(); buttons[keys[event.key]].focus(); }
  };
  const close = () => panel.hidePopover();
  return {close, async open(button: HTMLButtonElement, session: string, role: ModelRole) {
    if (panel.matches(':popover-open')) {
      close();
      if (anchor === button) return;
    }
    const request = ++load;
    anchor = button;
    title.textContent = role === 'text' ? 'Text model' : 'Vision model';
    fields.replaceChildren();
    status.textContent = 'Reading model settings…';
    button.setAttribute('aria-expanded', 'true');
    panel.showPopover();
    panel.focus({preventScroll:true});
    position();
    try {
      const doc = await api<ComposerSettings>('/api/composer?' + new URLSearchParams({session}));
      if (request !== load) return;
      async function save(edit: ComposerEdit) {
        const control = document.activeElement;
        fields.inert = true;
        status.textContent = 'Saving model settings…';
        busy(true);
        try {
          await api('/api/composer', 'PUT', {session, ...edit});
          if (request === load) close();
        } catch (error) {
          if (request === load) status.textContent = error instanceof Error ? error.message : String(error);
          else showError(error);
        } finally {
          await refresh();
          busy(false);
          if (request === load) {
            fields.inert = false;
            if (control instanceof HTMLElement) control.focus({preventScroll:true});
          } else if (button.checkVisibility() && document.activeElement === document.body) button.focus({preventScroll:true});
        }
      }
      modelOptions(fields, doc, role, save, close);
      fields.inert = doc.pendingReopen;
      status.textContent = doc.pendingReopen ? 'Open Configuration to apply your saved settings first.'
        : doc.queued ? 'Saved for your next message. The current task keeps its models.' : 'Changes during a task apply to your next message.';
      position();
      if (!fields.inert) fields.querySelector<HTMLButtonElement>('button[aria-pressed=true]')?.focus({preventScroll:true});
    } catch (error) {
      if (request === load) status.textContent = error instanceof Error ? error.message : String(error);
    }
  }};
}
