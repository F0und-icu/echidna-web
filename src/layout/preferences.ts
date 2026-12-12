export interface Size { width: number; height: number }
export interface Box extends Size { x: number; y: number }
export type Canvas = Record<string, Box>;
type PanelSizes = Record<string, Partial<Size>>;
export interface Layout {
  order: string[];
  visible: string[];
  columns: [number, number];
  row: number;
  soloWidths: [number, number];
  soloHeight: number;
  sizes: PanelSizes;
  compactSizes: PanelSizes;
  canvas: Canvas;
  compactCanvas: Canvas;
  editing: boolean;
  collapsed: boolean;
  sidebarHidden: boolean;
}

const storageKey = "echidna.workspace.layout.v1";
export const defaultLayout = (names: readonly string[]): Layout => ({
  order: [...names], visible: [...names], columns: [53, 52], row: 51,
  soloWidths: [100, 100], soloHeight: 100, sizes: {}, compactSizes: {}, canvas: {}, compactCanvas: {},
  editing: false, collapsed: false, sidebarHidden: false
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPanelSizes(value: unknown, names: readonly string[]): value is PanelSizes {
  return isRecord(value) && Object.entries(value).every(([id, size]) => names.includes(id) && isRecord(size) &&
    Object.entries(size).every(([key, n]) => (key === "width" || key === "height") &&
      typeof n === "number" && Number.isFinite(n) && n > 0));
}

function isCanvas(value: unknown, names: readonly string[]): value is Canvas {
  return isRecord(value) && Object.entries(value).every(([id, box]) => names.includes(id) && isRecord(box) &&
    [box.x, box.y].every(n => typeof n === "number" && Number.isFinite(n) && n >= 0) &&
    [box.width, box.height].every(n => typeof n === "number" && Number.isFinite(n) && n > 0));
}

export function loadLayout(names: readonly string[], key = storageKey): Layout {
  const raw = localStorage.getItem(key);
  if (!raw) return defaultLayout(names);
  const saved: unknown = JSON.parse(raw);
  if (!isRecord(saved)) throw new Error("Invalid panel list");
  // Older layouts included the Usage card, which now has its own page.
  if (Array.isArray(saved.order) && saved.order.includes("usage")) {
    saved.order = saved.order.filter(id => id !== "usage");
    if (Array.isArray(saved.visible)) saved.visible = saved.visible.filter(id => id !== "usage");
    for (const value of [saved.sizes, saved.compactSizes, saved.mobileHeights]) {
      if (isRecord(value)) delete value.usage;
    }
  }
  const knownIds = (values: unknown): values is string[] => Array.isArray(values) &&
    new Set(values).size === values.length && values.every((id: unknown) => typeof id === "string" && names.includes(id));
  const within = (n: unknown, min: number, max: number): n is number =>
    typeof n === "number" && Number.isFinite(n) && n >= min && n <= max;
  const pair = (values: unknown, min: number, max: number): values is [number, number] =>
    Array.isArray(values) && values.length === 2 && values.every((n: unknown) => within(n, min, max));
  if (!knownIds(saved.order) || saved.order.length !== names.length ||
      !knownIds(saved.visible)) throw new Error("Invalid panel list");
  if (!pair(saved.columns, 25, 75) || !pair(saved.soloWidths, 25, 100) ||
      !within(saved.row, 25, 75) || !within(saved.soloHeight, 25, 100)) throw new Error("Invalid panel dimensions");
  if (typeof saved.editing !== "boolean" || typeof saved.collapsed !== "boolean" ||
      (saved.sidebarHidden !== undefined && typeof saved.sidebarHidden !== "boolean")) throw new Error("Invalid layout controls");
  const sizes = saved.sizes ?? {};
  let compactSizes = saved.compactSizes;
  if (compactSizes == null) {
    const heights = saved.mobileHeights ?? {};
    if (!isRecord(heights)) throw new Error("Invalid mobile panel heights");
    compactSizes = Object.fromEntries(Object.entries(heights).map(([id, height]) => [id, {height}]));
  }
  if (!isPanelSizes(sizes, names) || !isPanelSizes(compactSizes, names)) throw new Error("Invalid panel dimensions");
  const canvas = saved.canvas ?? {}, compactCanvas = saved.compactCanvas ?? {};
  if (!isCanvas(canvas, names) || !isCanvas(compactCanvas, names)) throw new Error("Invalid panel coordinates");
  return {order:saved.order, visible:saved.visible, columns:saved.columns, row:saved.row,
    soloWidths:saved.soloWidths, soloHeight:saved.soloHeight, sizes, compactSizes, canvas, compactCanvas,
    editing:saved.editing, collapsed:saved.collapsed, sidebarHidden:saved.sidebarHidden??false};
}

export function storeLayout(layout: Layout, key = storageKey) {
  localStorage.setItem(key, JSON.stringify(layout));
}
