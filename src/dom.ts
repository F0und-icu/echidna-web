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

// Only the closed label truncates. The native picker still shows the full option.
export function selectControl(cls = '') {
  const menu = node('select', cls);
  if (CSS.supports('appearance', 'base-select')) {
    const face = node('button');
    face.type = 'button';
    face.append(document.createElement('selectedcontent'));
    menu.append(face);
  }
  return menu;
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

// Fixed particle count. CSS moves the dots only while the wait is visible.
export function waitMark() {
  const mark=node('span','wait-mark');
  mark.setAttribute('aria-hidden','true');
  for(let i=0;i<12;i++) {
    const dot=node('i');
    dot.style.animationDelay=-i*180+'ms';
    mark.append(dot);
  }
  return mark;
}

export function loadingPreview(message:string) {
  const hint=node('div','loading-preview');
  hint.setAttribute('role','status');
  hint.append(waitMark(),message);
  return hint;
}

export function revealPaperContent(element: HTMLElement) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  element.animate([{opacity:.55, translate:'0 6px'}, {opacity:1, translate:'0 0'}],
    {duration:190, easing:'cubic-bezier(.2,.8,.2,1)'});
}

// PanelCanvas reads current screen coordinates when a drag starts.
// Keep the grid and its draggable cards stationary during the reveal.
export function fadeInPanels(element:HTMLElement) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  element.animate({opacity:[.55,1]},{duration:175,easing:'ease-out'});
}

// Reveal the expanded surface from its old bounds without stretching text,
// changing pointer coordinates or animating layout during a drag.
export function expandFrom(panel:HTMLElement,from:DOMRect) {
  if(!from.width)return fadeInPanels(panel);
  if(matchMedia('(prefers-reduced-motion: reduce)').matches)return;
  const to=panel.getBoundingClientRect();
  const inset=[from.top-to.top,to.right-from.right,to.bottom-from.bottom,from.left-to.left]
    .map(side=>Math.max(0,side)+'px').join(' ');
  panel.animate([{opacity:.75,clipPath:'inset('+inset+' round 14px)'},{opacity:1,clipPath:'inset(0 round 14px)'}],
    {duration:245,easing:'cubic-bezier(.2,.8,.2,1)'});
}
