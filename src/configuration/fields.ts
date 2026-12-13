import type {SettingChange, SettingField} from '../../shared/settings.js';
import {icon,node} from '../dom.js';

export type DraftValue = SettingChange['value'];
type Update = (value: DraftValue | undefined) => void;

export function action(label: string, callback: () => void, className = 'config-text-action') {
  const button = node('button', className, label);
  button.type = 'button';
  button.onclick = callback;
  return button;
}

function input(secret = false) {
  const control = node('input');
  control.type = secret ? 'password' : 'text';
  control.autocomplete = secret ? 'new-password' : 'off';
  control.autocapitalize = 'off';
  control.spellcheck = false;
  return control;
}

function listEditor(field: SettingField, draft: DraftValue | undefined, update: Update) {
  const wrap = node('div', 'config-values'), list = node('div', 'config-items');
  const initial = draft === undefined ? field.value : draft;
  let values: string[] = Array.isArray(initial) ? [...initial] : [];
  function draw() {
    list.replaceChildren();
    values.forEach((value, index) => {
      const row = node('div', 'config-value-row'), item = input(field.writeOnly);
      item.setAttribute('aria-label', field.label + ' item ' + (index + 1));
      item.value = value;
      item.oninput = () => { values[index] = item.value; update([...values]); };
      const remove = action('Remove', () => { values.splice(index, 1); update([...values]); draw(); });
      remove.setAttribute('aria-label', 'Remove ' + field.label + ' item ' + (index + 1));
      row.append(item, remove);
      list.append(row);
    });
  }
  const add = action('Add item', () => {
    values.push('');
    update([...values]);
    draw();
    list.lastElementChild!.querySelector('input')!.focus();
  });
  if (field.writeOnly && field.configured) {
    wrap.append(node('small', '', 'Stored arguments are hidden. Adding an item replaces the list.'));
  }
  wrap.append(list, add);
  draw();
  return wrap;
}

function mapEditor(field: SettingField, draft: DraftValue | undefined, update: Update) {
  const wrap = node('div', 'config-values'), list = node('div', 'config-items');
  const stored = new Set(field.keys);
  const edits = new Map(Object.entries(draft && typeof draft === 'object' && !Array.isArray(draft) ? draft : {}));
  if (draft === null) for (const name of stored) edits.set(name, null);
  const publish = () => update(edits.size ? Object.fromEntries(edits) : undefined);
  function draw() {
    list.replaceChildren();
    for (const name of new Set([...stored, ...edits.keys()])) {
      const row = node('div', 'config-variable'), label = node('label', '', name);
      const value = input(true), replacement = edits.get(name);
      value.value = replacement ?? '';
      value.disabled = replacement === null;
      value.placeholder = value.disabled ? 'Marked for removal' : stored.has(name) ? 'Keep stored value' : 'Value';
      value.oninput = () => {
        if (!value.value && stored.has(name)) edits.delete(name);
        else edits.set(name, value.value);
        publish();
      };
      label.append(value);
      row.append(label, action(value.disabled ? 'Undo' : 'Remove', () => {
        if (stored.has(name) && replacement !== null) edits.set(name, null);
        else edits.delete(name);
        publish();
        draw();
      }));
      list.append(row);
    }
  }
  const composer = node('div', 'config-value-row'), name = input();
  name.setAttribute('aria-label', 'New environment variable name');
  name.placeholder = 'Variable name';
  name.oninput = () => name.setCustomValidity('');
  const add = action('Add variable', () => {
    if (!name.value || stored.has(name.value) || edits.has(name.value)) {
      name.setCustomValidity('Enter a new variable name.');
      name.reportValidity();
      return;
    }
    edits.set(name.value, '');
    name.value = '';
    publish();
    draw();
    list.lastElementChild!.querySelector('input')!.focus();
  });
  composer.append(name, add);
  wrap.append(list, composer);
  draw();
  return wrap;
}

export const effortLevels: readonly string[] = ['low', 'medium', 'high', 'xhigh', 'max'];
export const effortLabel = (level: string) => level === 'xhigh' ? 'Extra high' : level[0].toUpperCase() + level.slice(1);

export function effortScale(level: string) {
  const rank = effortLevels.indexOf(level);
  if (rank < 0) return;
  const scale = node('span', 'effort-scale');
  scale.setAttribute('aria-hidden', 'true');
  effortLevels.forEach((_, i) => {
    const bar = node('i', i <= rank ? 'on' : '');
    bar.style.height = (4 + i * 2.5) + 'px';
    scale.append(bar);
  });
  return scale;
}

export function segments(id: string, label: string, options: [string,string][], current: string, change: (value: string) => void,
                         graphic?: (value: string) => Element | undefined) {
  const group = node('div', 'config-segments');
  group.id = id;
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', label);
  for (const [value, text] of options) {
    const item = node('label'), radio = node('input');
    radio.type = 'radio';
    radio.name = id;
    radio.value = value;
    radio.checked = value === current;
    radio.onchange = () => change(value);
    const caption = node('span', '', text), mark = graphic?.(value);
    if (mark) caption.prepend(mark);
    item.append(radio, caption);
    group.append(item);
  }
  return group;
}

function reasoningField(field: SettingField, current: string, id: string, update: Update) {
  const wrap = node('div', 'config-efforts'), box = input();
  const custom = !!current && !effortLevels.includes(current);
  box.setAttribute('aria-label', 'Custom ' + field.label);
  box.placeholder = 'Provider effort ID';
  box.hidden = !custom;
  box.value = current;
  box.oninput = () => update(box.value || null);
  const options: [string,string][] = [['', 'Default'], ...effortLevels.map((s): [string,string] => [s,effortLabel(s)]), ['custom','Custom']];
  wrap.append(segments(id + '-levels', field.label, options, custom ? 'custom' : current, value => {
    box.hidden = value !== 'custom';
    if (box.hidden) update(value || null);
    else { update(box.value || null); box.focus(); box.select(); }
  }, effortScale), box);
  return wrap;
}

function basisPoints(text: string) {
  if (!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(text)) return undefined;
  const [whole, fraction = ''] = text.split('.');
  // Convert the decimal digits directly. A floating-point multiply can turn 0.29% into 28.999… bps.
  const value = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return value >= 1 && value <= 10000 ? value : undefined;
}

function integerEditor(field: SettingField, box: HTMLInputElement, update: Update) {
  const wrap = node('div', 'config-stepper');
  box.inputMode = 'numeric';
  const step = (delta: bigint) => {
    const button = action(delta < 0n ? '−' : '+', () => {
      const value = BigInt(box.value || field.defaultValue?.toString() || '0');
      box.value = String(value + delta);
      box.dispatchEvent(new Event('input', {bubbles:true}));
    }, 'config-step');
    button.setAttribute('aria-label', (delta < 0n ? 'Decrease ' : 'Increase ') + field.label);
    return button;
  };
  const less = step(-1n), more = step(1n);
  function reflect() {
    const value = box.value || String(field.defaultValue ?? 0);
    more.disabled = !/^\d+$/.test(value);
    less.disabled = more.disabled || /^0+$/.test(value);
  }
  box.oninput = () => {
    reflect();
    const value = box.value;
    if (!value) update(null);
    else if (!more.disabled && Number.isSafeInteger(Number(value))) update(Number(value));
    else update(value);
  };
  reflect();
  wrap.append(less, box, more);
  return wrap;
}

function percentEditor(field: SettingField, draft: DraftValue | undefined, update: Update, id: string) {
  const wrap = node('div', 'config-percent'), track = node('input', 'config-percent-range');
  const number = node('div', 'config-percent-number'), box = input(), unit = node('span', '', '%');
  const meta = node('div', 'config-percent-meta'), source = node('span'), error = node('small', 'config-percent-error');
  const defaultPercent = String(Number(field.defaultValue) / 100);
  const guidance = 'Enter 0.01% to 100% with up to two decimal places.';
  box.id = id;
  box.inputMode = 'decimal';
  box.placeholder = defaultPercent;
  track.type = 'range';
  track.min = track.step = '0.01';
  track.max = '100';
  track.setAttribute('aria-labelledby', id + '-label');
  unit.setAttribute('aria-hidden', 'true');
  error.id = id + '-error';
  const info = (field.description ? id + '-hint ' : '') + id + '-source';
  source.id = id + '-source';
  track.setAttribute('aria-describedby', info);
  const reset = action('Reset', () => {
    update(null);
    box.value = defaultPercent;
    reflect(null);
    box.focus();
  });
  reset.setAttribute('aria-label', 'Reset ' + field.label + ' to default');

  function reflect(value: string | number | null) {
    const invalid = typeof value === 'string';
    if (typeof value !== 'string') {
      const percent = value === null ? defaultPercent : String(value / 100);
      track.value = percent;
      track.setAttribute('aria-valuetext', percent + '%');
    }
    box.setCustomValidity(invalid ? guidance : '');
    box.setAttribute('aria-invalid', String(invalid));
    box.setAttribute('aria-describedby', invalid ? info + ' ' + error.id : info);
    source.textContent = value === null ? 'Default' : 'Custom · Default ' + defaultPercent + '%';
    error.hidden = !invalid;
    reset.hidden = value === null;
  }
  error.textContent = guidance;
  const stored = field.configured ? Number(field.value) : null;
  const current = draft === undefined ? stored : draft as string | number | null;
  box.value = typeof current === 'string' ? current : current === null ? defaultPercent : String(current / 100);
  track.value = stored === null ? defaultPercent : String(stored / 100);
  track.setAttribute('aria-valuetext', track.value + '%');
  reflect(current);
  function entered() {
    const text = box.value.trim();
    const value = text ? basisPoints(text) ?? box.value : null;
    reflect(value);
    update(value);
  }
  box.oninput = entered;
  track.oninput = () => {
    box.value = track.value;
    entered();
  };
  number.append(box, unit);
  meta.append(source, reset);
  wrap.append(track, number, meta, error);
  return wrap;
}

export function fieldRow(field: SettingField, draft: DraftValue | undefined, update: Update, redraw: () => void,
                         optionLabels?: ReadonlyMap<string,string>,scope='') {
  const row = node('div', 'config-row'), caption = node('div', 'config-caption');
  row.dataset.setting = JSON.stringify(field.path);
  const id = scope+'setting-' + field.path.map(encodeURIComponent).join('/');
  const label = node('label', '', field.label);
  label.htmlFor = id;
  caption.append(label);
  if (field.description) {
    const note = node('small', '', field.description);
    note.id = id + '-hint';
    caption.append(note);
  }
  const edit = node('div', 'config-control');
  if (field.unit === 'bps') {
    label.id = id + '-label';
    label.append(node('span', 'sr-only', ' (percent)'));
    edit.append(percentEditor(field, draft, update, id));
    row.append(caption, edit);
    return row;
  }
  const current = draft === undefined ? field.value : draft;
  const placeholder = field.defaultValue !== undefined ? 'Default (' + field.defaultValue + ')' : 'Not set';
  let control: HTMLElement;
  let widget: HTMLElement | undefined;
  if (field.kind === 'text' && field.path.at(-1)!.endsWith('reasoning_effort')) {
    label.removeAttribute('for');
    control = reasoningField(field, current == null ? '' : String(current), id, update);
  } else if (field.kind === 'list' || field.kind === 'secretMap') {
    control = field.kind === 'list' ? listEditor(field, draft, update) : mapEditor(field, draft, update);
    label.removeAttribute('for');
    control.setAttribute('role', 'group');
    control.setAttribute('aria-label', field.label);
  } else if (field.kind === 'select' || field.kind === 'boolean') {
    const options: [string,string][] = field.kind === 'boolean' ? [['true','Enabled'], ['false','Disabled']]
      : field.options!.map(value => [value, optionLabels?.get(value) ?? value]);
    if (field.optional) options.unshift(['', optionLabels?.get('') ?? placeholder]);
    label.removeAttribute('for');
    const name=field.path.at(-1);
    control = segments(id, field.label, options, current == null ? '' : String(current),
      value => update(value === '' ? null : field.kind === 'boolean' ? value === 'true' : value),
      value=>{
        if(!value)return icon('settings');
        if(field.kind==='boolean')return icon('toggle');
        if(name==='wire_api')return icon(value==='responses'?'text':'chat');
        if(name==='capability_mapping')return icon('grid');
      });
  } else {
    const secret = field.kind === 'secret', box = input(secret);
    box.value = current == null ? '' : String(current);
    box.placeholder = secret && field.configured && draft !== null ? 'Stored key · enter a replacement' : placeholder;
    if (field.kind === 'number') widget = integerEditor(field, box, update);
    else box.oninput = () => update(box.value || (secret ? undefined : null));
    control = box;
  }
  control.id = id;
  if (field.description) control.setAttribute('aria-describedby', id + '-hint');
  edit.append(widget ?? control);
  // Blank write-only controls preserve the stored value. Removal is a distinct edit.
  if (field.optional && (field.kind === 'secret' || field.kind === 'list' || field.kind === 'secretMap') && field.configured) {
    edit.append(action(draft === null ? 'Undo removal' : 'Unset', () => {
      update(draft === null ? undefined : null);
      redraw();
    }));
  }
  row.append(caption, edit);
  return row;
}
