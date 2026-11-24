// These selectors refer to required nodes in the workbench's own templates.
export function at<T extends HTMLElement = HTMLElement>(selector: string, root: ParentNode = document): T {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error('Missing workspace element ' + selector);
  return element;
}

export function node<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  element.className = cls;
  element.textContent = text;
  return element;
}

export function readable(name: string): string {
  return name.replaceAll('_', ' ').replace(/^./, c => c.toUpperCase());
}

export function icon(id: string): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.classList.add('icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', '#i-' + id);
  svg.append(use);
  return svg;
}

export function revealPaperContent(element: HTMLElement) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  element.animate([{opacity:.68, translate:'0 4px'}, {opacity:1, translate:'0 0'}],
    {duration:200, easing:'ease-out'});
}
