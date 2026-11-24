import type {ComposerEdit, ComposerProvider, ComposerSettings} from '../../shared/composer.js';
import {effortLabel, effortLevels, effortScale} from '../configuration/fields.js';
import {icon, node} from '../dom.js';

export type ModelRole = 'text' | 'vision';

function option(label: string, active: boolean, click: () => void, symbol?: string) {
  const button = node('button', 'picker-choice');
  button.type = 'button';
  button.setAttribute('aria-pressed', String(active));
  if (symbol) button.append(icon(symbol));
  button.append(node('span', '', label));
  button.onclick = click;
  return button;
}

function modelList(providers: ComposerProvider[], selected: string | null, role: ModelRole, choose: (item: ComposerProvider, model: string) => void) {
  const list = node('div', 'picker-models');
  for (const item of providers) {
    const duplicate = providers.some(other => other !== item && other.model === item.model);
    list.append(option(item.model + (duplicate ? ' · ' + item.id : ''), item.id === selected, () => choose(item, item.model), role));
  }
  const current = providers.find(item => item.id === selected);
  if (!current) return list;
  const custom = node('form', 'picker-custom'), label = node('label', '', 'Model ID'), box = node('input');
  const edit = option('Custom model ID…', false, () => { custom.hidden = false; box.focus(); box.select(); }, 'plus');
  custom.hidden = true;
  box.value = current.model;
  box.autocomplete = 'off';
  box.spellcheck = false;
  box.enterKeyHint = 'go';
  box.required = true;
  box.oninput = () => box.setCustomValidity('');
  box.onkeydown = event => {
    if (event.key === 'Enter' && (event.isComposing || event.keyCode === 229)) event.preventDefault();
  };
  custom.onsubmit = event => {
    event.preventDefault();
    const model = box.value.trim();
    if (model) choose(current, model);
    else { box.setCustomValidity('Enter a model ID.'); box.reportValidity(); }
  };
  label.append(box);
  custom.append(label, node('small', '', 'Uses the selected connection. Press Enter to select.'));
  list.append(edit, custom);
  return list;
}

function effortOptions(current: ComposerProvider, choose: (effort: string | null) => void) {
  return [...new Set([null, ...effortLevels, current.effort])].map(level => {
    const row = option(level ? effortLabel(level) : 'Provider default', level === current.effort, () => choose(level));
    const scale = level && effortScale(level);
    if (scale) row.append(scale);
    return row;
  });
}

function sections(root: HTMLElement, label: string, main: () => Node[], effort?: () => Node[]) {
  root.replaceChildren(node('h4', '', label), ...main());
  if (effort) {
    const levels = node('div', 'picker-effort');
    levels.setAttribute('role', 'group');
    levels.setAttribute('aria-label', 'Reasoning effort');
    levels.append(...effort());
    root.append(node('h4', 'picker-effort-title', 'Reasoning effort'), levels);
  }
}

export function modelOptions(root: HTMLElement, doc: ComposerSettings, role: ModelRole, save: (edit: ComposerEdit) => void, close: () => void) {
  const current = doc.providers.find(provider => provider.id === doc.provider)!;
  const revision = doc.revision;
  if (role === 'text') {
    function choose(item: ComposerProvider, model: string, effort: string | null) {
      if (item.id === current.id && model === current.model && effort === current.effort) close();
      else save({role:'text', revision, provider:item.id, model, effort});
    }
    sections(root, 'Model', () => [modelList(doc.providers, doc.provider, role, (item, model) => choose(item, model, item.effort))],
      () => effortOptions(current, effort => choose(current, current.model, effort)));
    return;
  }

  const vision = doc.vision;
  const modes = node('div', 'picker-routing');
  const list = modelList(vision.providers, vision.provider, role, (item, model) => {
    if (vision.mode === 'secondary_tool' && item.id === vision.provider && model === item.model) close();
    else save({role:'vision', revision, mode:'secondary_tool', provider:item.id, model});
  });
  const routes = [
    ['auto', 'Automatic', 'settings'], ['primary_direct', 'Use text model', 'text'],
    ['secondary_tool', 'Dedicated model', 'vision'], ['disabled', 'Off', 'close'],
  ] as const;
  for (const [mode, label, symbol] of routes) {
    const button = option(label, mode === vision.mode, () => {
      if (mode === vision.mode) { close(); return; }
      let provider = vision.provider;
      if (mode === 'secondary_tool' && !provider) {
        if (vision.providers.length !== 1) { list.querySelector('button')?.focus(); return; }
        provider = vision.providers[0].id;
      }
      save({role:'vision', revision, mode, provider});
    }, symbol);
    button.disabled = (mode === 'primary_direct' && !vision.primaryImage) || (mode === 'secondary_tool' && !vision.providers.length);
    modes.append(button);
  }
  const description = vision.route === 'primary_direct' ? 'Images use the text model · ' + vision.model
    : vision.route === 'secondary_tool' ? 'Images use the dedicated model · ' + vision.model
    : vision.route === 'disabled' ? 'Image input is off.' : 'No configured provider can receive images.';
  const link = node('a', 'picker-config-link', 'Configure an image-capable provider');
  link.href = '/configuration?section=providers';
  const direct = vision.route === 'primary_direct';
  const active = direct ? current : vision.route === 'secondary_tool' ? vision.providers.find(item => item.id === vision.provider) : undefined;
  sections(root, 'Image routing', () => [modes, node('p', 'picker-note', description), node('h4', '', 'Dedicated vision providers'),
    vision.providers.length ? list : link], active && (() => [
      node('p', 'picker-note', (direct ? 'Shared with the text model · ' : 'Dedicated vision model · ') + active.model),
      ...effortOptions(active, effort => {
        if (active.effort === effort) close();
        else if (direct) save({role:'text', revision, provider:current.id, model:current.model, effort});
        else save({role:'vision', revision, provider:active.id, mode:vision.mode, effort});
      }),
    ]));
}
