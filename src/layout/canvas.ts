import type {Box, Canvas} from './preferences.js';

const directions: Record<string, [number, number] | undefined> = {
  ArrowLeft:[-24, 0], ArrowRight:[24, 0], ArrowUp:[0, -24], ArrowDown:[0, 24]
};

function adjust(box: Box, edge: string, dx: number, dy: number): Box {
  if (edge === 'move') return {...box, x:Math.max(0, box.x + dx), y:Math.max(0, box.y + dy)};
  const minWidth = Math.min(180, box.width), minHeight = Math.min(128, box.height);
  const right = box.x + box.width, bottom = box.y + box.height;
  const x = edge.includes('w') ? Math.max(0, Math.min(right - minWidth, box.x + dx)) : box.x;
  const y = edge.includes('n') ? Math.max(0, Math.min(bottom - minHeight, box.y + dy)) : box.y;
  return {x, y, width:edge.includes('e') ? Math.max(minWidth, box.width + dx) : right - x,
    height:edge.includes('s') ? Math.max(minHeight, box.height + dy) : bottom - y};
}

function edgeScroll(pointer: number, start: number, end: number) {
  const distance = pointer < start + 24 ? pointer - start - 24 : Math.max(0, pointer - end + 24);
  return Math.sign(distance) * Math.min(18, Math.ceil(Math.abs(distance) / 2));
}

// Flex lays out untouched workspaces. The first edit captures their actual rectangles;
// from then on movement and resizing only change the active card on this viewport.
export class PanelCanvas {
  private saved: Canvas | null = null;
  private cancel?: () => void;

  constructor(private grid: HTMLElement, private panels: Map<string, HTMLElement>,
              private save: (canvas: Canvas) => void, private announce: (message: string) => void) {}

  show(boxes: Canvas | null) {
    this.cancel?.();
    this.saved = boxes;
    this.draw(boxes);
    if (!boxes || Object.keys(boxes).length === 0) return;
    // A previously hidden panel may never have had a position. Give it a free
    // spot below the other visible cards when the user adds it.
    const gap = parseFloat(getComputedStyle(this.grid).rowGap);
    let bottom = 0;
    for (const [id, box] of Object.entries(boxes)) {
      if (!this.panels.get(id)!.hidden) bottom = Math.max(bottom, box.y + box.height + gap);
    }
    for (const [id, panel] of this.panels) {
      if (panel.hidden || boxes[id]) continue;
      const {width, height} = panel.getBoundingClientRect();
      boxes[id] = {x:0, y:bottom, width, height};
      bottom += height + gap;
      this.draw(boxes);
    }
  }

  private draw(boxes: Canvas | null) {
    const ids = Object.keys(boxes ?? {});
    this.grid.classList.toggle('free-layout', ids.length > 0);
    for (const [id, panel] of this.panels) {
      const box = boxes?.[id];
      panel.classList.toggle('placed', !!box);
      if (!box) continue;
      panel.style.setProperty('--card-x', box.x + 'px');
      panel.style.setProperty('--card-y', box.y + 'px');
      panel.style.setProperty('--card-width', box.width + 'px');
      panel.style.setProperty('--card-height', box.height + 'px');
      panel.style.setProperty('--card-layer', String(ids.indexOf(id) + 1));
    }
  }

  private snapshot(id: string): Canvas {
    const boxes = {...this.saved};
    const grid = this.grid.getBoundingClientRect();
    for (const [name, panel] of this.panels) {
      if (panel.hidden) continue;
      const rect = panel.getBoundingClientRect();
      boxes[name] = {x:Math.max(0, rect.left - grid.left), y:Math.max(0, rect.top - grid.top), width:rect.width, height:rect.height};
    }
    // Object insertion order is the saved back-to-front stacking order.
    const front = boxes[id];
    delete boxes[id];
    boxes[id] = front;
    return boxes;
  }

  private commit(boxes: Canvas) {
    this.saved = boxes;
    this.draw(boxes);
    this.save(boxes);
  }

  raise(id: string) {
    if (this.cancel || !this.saved?.[id] || Object.keys(this.saved).at(-1) === id) return;
    const boxes = {...this.saved};
    delete boxes[id];
    boxes[id] = this.saved[id];
    this.commit(boxes);
  }

  private report(id: string, edge: string, box: Box) {
    const title = this.panels.get(id)!.querySelector('h2')!.textContent;
    this.announce(edge === 'move' ? `${title} moved to ${Math.round(box.x)}, ${Math.round(box.y)}.` :
      `${title} resized to ${Math.round(box.width)} by ${Math.round(box.height)} pixels.`);
  }

  keyboard(event: KeyboardEvent, id: string, edge: string) {
    const delta = directions[event.key];
    if (!delta || this.cancel || !this.saved) return;
    event.preventDefault();
    const boxes = this.snapshot(id);
    boxes[id] = adjust(boxes[id], edge, ...delta);
    this.commit(boxes);
    (event.currentTarget as HTMLElement).scrollIntoView({block:'nearest', inline:'nearest'});
    this.report(id, edge, boxes[id]);
  }

  pointer(event: PointerEvent, id: string, edge: string) {
    if (!event.isPrimary || event.button !== 0 || this.cancel || !this.saved) return;
    const handle = event.currentTarget as HTMLElement, panel = this.panels.get(id)!;
    const stage = this.grid.parentElement!, initialScroll = {x:stage.scrollLeft, y:stage.scrollTop};
    const boxes = this.snapshot(id), initial = boxes[id];
    const grid = this.grid.getBoundingClientRect();
    const startX = event.clientX - grid.left, startY = event.clientY - grid.top;
    const listeners = new AbortController(), options = {signal:listeners.signal};
    let last = event, active = false, frame = 0;
    const className = edge === 'move' ? 'is-moving' : 'is-resizing';
    const paint = () => {
      const origin = this.grid.getBoundingClientRect();
      const box = adjust(initial, edge, last.clientX - origin.left - startX, last.clientY - origin.top - startY);
      boxes[id] = box;
      this.draw(boxes);
      // A handle at the canvas edge needs space to continue a drag while scrolling.
      this.grid.style.setProperty('--drag-right', box.x + box.width + 32 + 'px');
      this.grid.style.setProperty('--drag-bottom', box.y + box.height + 32 + 'px');
      if (edge !== 'move') panel.dataset.dimensions = Math.round(box.width) + ' × ' + Math.round(box.height);
    };
    const pan = () => {
      frame = 0;
      const rect = stage.getBoundingClientRect(), x = stage.scrollLeft, y = stage.scrollTop;
      stage.scrollBy(edgeScroll(last.clientX, rect.left, rect.right), edgeScroll(last.clientY, rect.top, rect.bottom));
      if (x === stage.scrollLeft && y === stage.scrollTop) return;
      paint();
      frame = requestAnimationFrame(pan);
    };
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== event.pointerId) return;
      last = ev;
      if (!active && Math.hypot(ev.clientX - event.clientX, ev.clientY - event.clientY) < 3) return;
      active = true;
      panel.classList.add(className);
      this.grid.classList.add('adjusting');
      paint();
      if (!frame) frame = requestAnimationFrame(pan);
    };
    const finish = (accept: boolean) => {
      listeners.abort();
      cancelAnimationFrame(frame);
      if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
      delete panel.dataset.dimensions;
      panel.classList.remove(className);
      this.grid.classList.remove('adjusting');
      this.cancel = undefined;
      if (!active) return;
      if (accept) {
        this.commit(boxes);
        this.report(id, edge, boxes[id]);
      } else {
        this.draw(this.saved);
        stage.scrollTo(initialScroll.x, initialScroll.y);
      }
    };
    this.cancel = () => finish(false);
    handle.setPointerCapture(event.pointerId);
    handle.addEventListener('pointermove', move, options);
    handle.addEventListener('pointerup', ev => {
      if (ev.pointerId !== event.pointerId) return;
      move(ev);
      finish(true);
    }, options);
    for (const type of ['pointercancel','lostpointercapture'] as const) {
      handle.addEventListener(type, ev => { if (ev.pointerId === event.pointerId) finish(false); }, options);
    }
    stage.addEventListener('scroll', () => { if (active) paint(); }, {...options, passive:true});
    window.addEventListener('keydown', ev => {
      if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); finish(false); }
    }, {...options, capture:true});
  }
}
