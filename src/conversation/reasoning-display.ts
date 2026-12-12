import {icon, node} from '../dom.js';
import type {OnError} from './types.js';

const storageKey = 'echidna.show-reasoning';
let visible = localStorage.getItem(storageKey) !== 'false';
document.documentElement.dataset.showReasoning = String(visible);

export function showActivityReasoning(box: HTMLDetailsElement, hasReasoning: boolean) {
  if(box.dataset.hasReasoning!==String(hasReasoning))box.dataset.hasReasoning = String(hasReasoning);
  if (hasReasoning && visible && !box.open && !box.dataset.manualDisclosure) box.open = true;
}

function updateButton(button: HTMLButtonElement) {
  button.setAttribute('aria-pressed', String(visible));
  button.querySelector('.composer-option-detail')!.textContent = visible ? 'On' : 'Off';
}

export function reasoningDisplayToggle(onError: OnError) {
  const button = node('button', 'composer-option reasoning-toggle');
  button.type = 'button';
  button.setAttribute('aria-label', 'Show thinking');
  button.title = 'Show model-provided reasoning and summaries. This does not change the model’s reasoning effort.';
  button.append(icon('guidance'), node('span','composer-option-label','Show thinking'), node('span','composer-option-detail'));
  updateButton(button);
  button.onclick = () => {
    try {
      localStorage.setItem(storageKey, String(!visible));
      visible = !visible;
      document.documentElement.dataset.showReasoning = String(visible);
      for (const control of document.querySelectorAll<HTMLButtonElement>('.reasoning-toggle')) updateButton(control);
      for (const activity of document.querySelectorAll<HTMLDetailsElement>('.chat-activity[data-has-reasoning=true]')) showActivityReasoning(activity, true);
      for(const log of document.querySelectorAll('.conversation-log'))log.dispatchEvent(new Event('reasoning-visibility-change'));
    } catch (error) { onError(error instanceof Error ? error : new Error(String(error))); }
  };
  return button;
}
