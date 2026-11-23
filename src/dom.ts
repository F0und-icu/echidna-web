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
