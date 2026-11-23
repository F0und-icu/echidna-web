import {node as el} from '../dom.js';
import type { OnError } from './types.js';

const proseSources = new WeakMap<Element, string>();

function prose(text: string) {
  const span = el('div', 'chat-prose');
  // Match an entire delimiter run so an unmatched single tick stays literal.
  let cursor = 0;
  for (const m of text.matchAll(/(?<!`)(`+)(?!`)([^\n]*?)(?<!`)\1(?!`)/g)) {
    span.append(text.slice(cursor, m.index), el('code', 'chat-inline-code', m[2]));
    cursor = m.index + m[0].length;
  }
  span.append(text.slice(cursor));
  return span;
}

function codeBlock(language: string, source: string, onError: OnError) {
  const box = el('div', 'chat-code-block'), head = el('header', 'code-tools');
  const copy = el('button', 'code-copy', 'Copy');
  copy.type = 'button';
  copy.setAttribute('aria-label', 'Copy code');
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(code.textContent || '');
      copy.textContent = 'Copied';
    } catch (err) { onError(err instanceof Error ? err : new Error(String(err))); }
  };
  head.append(el('span', 'code-language', language || 'Code'), copy);
  const pre = el('pre', '');
  pre.tabIndex = 0;
  const code = el('code', '', source);
  pre.append(code);
  box.append(head, pre);
  return box;
}

export function richText(target: Element, source: string, onError: OnError) {
  let index = 0;
  function renderPart(isCode: boolean, language: string, text: string) {
    const previous = target.children[index++];
    if (previous && isCode && previous.classList.contains('chat-code-block') &&
        previous.querySelector('.code-language')!.textContent === (language || 'Code')) {
      const code = previous.querySelector('pre code')!;
      if (code.textContent !== text) {
        code.textContent = text;
        previous.querySelector('.code-copy')!.textContent = 'Copy';
      }
      return;
    }
    if (previous && !isCode && proseSources.get(previous) === text) return;
    const part = isCode ? codeBlock(language, text, onError) : prose(text);
    if (!isCode) proseSources.set(part, text);
    if (previous) previous.replaceWith(part);
    else target.append(part);
  }
  let buffer = '', marker = '', language = '';
  for (const line of source.match(/[^\n]*\n|[^\n]+$/g) || []) {
    const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line.replace(/\r?\n$/, ''));
    if (marker) {
      if (fence && fence[1][0] === marker[0] && fence[1].length >= marker.length && !fence[2].trim()) {
        renderPart(true, language, buffer);
        marker = buffer = '';
      } else buffer += line;
    } else if (fence && !(fence[1][0] === '`' && fence[2].includes('`'))) {
      if (buffer) renderPart(false, '', buffer);
      marker = fence[1];
      language = fence[2].trim().split(/\s+/, 1)[0];
      buffer = '';
    } else buffer += line;
  }
  if (marker) renderPart(true, language, buffer);
  else if (buffer) renderPart(false, '', buffer);
  while (target.children.length > index) target.lastElementChild!.remove();
}
