import {PanelCanvas} from './layout/canvas.js';
import {defaultLayout, loadLayout, storeLayout, type Layout} from './layout/preferences.js';
import {installResizeHandles} from './layout/resize.js';

const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const grid = byId("panel-grid");
const panels = new Map([...grid.querySelectorAll<HTMLElement>("[data-panel]")].map(panel => [panel.dataset.panel!, panel] as const));
const names = [...panels.keys()];
const title = (id: string) => panels.get(id)!.querySelector("h2")!.textContent!;
const compact = matchMedia("(max-width: 960px)");
const drawer = matchMedia("(max-width: 760px)");

function announce(message: string, visible = false) {
  const feedback = byId("layout-feedback");
  feedback.className = visible ? "layout-notice" : "sr-only";
  feedback.textContent = message;
}

let layout: Layout;
try { layout = loadLayout(names); }
catch (error) {
  announce("Could not load saved layout. " + (error instanceof Error ? error.message : String(error)), true);
  layout = defaultLayout(names);
}
function locationView(): string | null {
  if (location.pathname === '/billing') return 'billing';
  return panels.has(history.state?.panel) ? history.state.panel : null;
}
let focusView = locationView();
let selected = layout.order.find(id => layout.visible.includes(id));
let focusReturn: HTMLElement | null = null;
const visiblePanels = () => layout.order.filter(id => layout.visible.includes(id));

function saveLayout() {
  try {
    storeLayout(layout);
  } catch (error) {
    announce("Could not save this layout locally. " + (error instanceof Error ? error.message : String(error)), true);
  }
}

const canvas = new PanelCanvas(grid, panels, boxes => {
  if (compact.matches) layout.compactCanvas = boxes;
  else layout.canvas = boxes;
  saveLayout();
}, announce);

function iconButton(className: string, iconName: string | null, label: string) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.title = label;
  button.setAttribute("aria-label", label);
  if (iconName) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.classList.add("icon");
    svg.setAttribute("aria-hidden", "true");
    const use = document.createElementNS(svg.namespaceURI, "use");
    use.setAttribute("href", "#i-" + iconName);
    svg.append(use);
    button.append(svg);
  }
  return button;
}

function selectPanel(id: string | undefined) {
  selected = id;
  for (const [name, panel] of panels) panel.classList.toggle("is-selected", name === id);
}

function setPicker(open: boolean) {
  byId("panel-picker").hidden = !open;
  byId("add-panel").setAttribute("aria-expanded", String(open));
}

function setDrawer(open: boolean) {
  const focusWasInSidebar = byId("sidebar").contains(document.activeElement);
  document.body.classList.toggle("sidebar-open", open);
  document.querySelector("main")!.inert = open;
  byId("drawer-scrim").hidden = !open;
  byId("show-sidebar").setAttribute("aria-expanded", String(open));
  byId("collapse-sidebar").setAttribute("aria-expanded", String(drawer.matches ? open : !layout.collapsed));
  if (!open && drawer.matches && focusWasInSidebar) byId("show-sidebar").focus();
}

function render() {
  const active = document.activeElement;
  for (const [index, id] of layout.order.entries()) {
    const panel = panels.get(id)!;
    if (grid.children[index] !== panel) grid.insertBefore(panel, grid.children[index]);
  }
  if (active instanceof HTMLElement && grid.contains(active) && document.activeElement !== active) active.focus({ preventScroll: true });
  const billing = focusView === 'billing';
  const shown = billing ? [] : focusView ? [focusView] : visiblePanels();
  const split = shown.length === 3 ? 1 : 2;
  const rows = [shown.slice(0, split), shown.slice(split)];
  const editing = !focusView && layout.editing;
  document.body.classList.toggle("editing", editing);
  document.body.classList.toggle("focused-view", Boolean(focusView) && !billing);
  byId("workspace-panels").hidden = billing;
  byId("billing-page").hidden = !billing;
  document.body.classList.toggle("sidebar-collapsed", layout.collapsed);
  const pageTitle = billing ? "Billing" : focusView ? title(focusView) : "Session workspace";
  byId("workspace-title").textContent = pageTitle;
  document.title = "Echidna · " + pageTitle;
  byId("return-overview").hidden = !focusView;
  byId("edit-layout").hidden = Boolean(focusView);
  byId("add-panel").hidden = Boolean(focusView);
  byId("edit-layout").setAttribute("aria-pressed", String(layout.editing));
  byId("edit-layout").querySelector("span")!.textContent = layout.editing ? "Done editing" : "Edit layout";
  const collapseButton = byId("collapse-sidebar");
  const collapseLabel = drawer.matches ? "Close sidebar" : layout.collapsed ? "Expand sidebar" : "Collapse sidebar";
  collapseButton.title = collapseLabel;
  collapseButton.setAttribute("aria-label", collapseLabel);
  collapseButton.setAttribute("aria-expanded", String(drawer.matches ? document.body.classList.contains("sidebar-open") : !layout.collapsed));
  collapseButton.querySelector("span")!.textContent = collapseLabel;
  document.querySelectorAll<HTMLElement>("[data-view]").forEach(button => {
    if (button.dataset.view === (focusView || "overview")) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
  grid.hidden = !shown.length;
  byId("empty-layout").hidden = Boolean(shown.length);
  for (const [id, panel] of panels) {
    const index = shown.indexOf(id);
    panel.hidden = index < 0;
    byId<HTMLInputElement>("show-" + id).checked = layout.visible.includes(id);
    if (index < 0) continue;
    const row = index < split ? 0 : 1;
    const share = id === rows[row][1] ? 100 - layout.columns[row] : layout.columns[row];
    const defaultWidth = rows[row].length === 2 ? `calc(${share}% - var(--gap) / 2)` : layout.soloWidths[row] + "%";
    const heightShare = row === 0 ? layout.row : 100 - layout.row;
    const defaultHeight = rows[1].length ? `calc(${heightShare}% - var(--gap) * ${heightShare / 100})` : layout.soloHeight + "%";
    const size = layout.sizes[id], small = layout.compactSizes[id];
    panel.style.setProperty("--panel-width", size?.width ? size.width + "px" : defaultWidth);
    panel.style.setProperty("--panel-height", size?.height ? size.height + "px" : defaultHeight);
    panel.style.setProperty("--compact-width", small?.width ? small.width + "px" : "");
    panel.style.setProperty("--compact-height", small?.height ? small.height + "px" : "");
    const expand = panel.querySelector<HTMLButtonElement>(".expand-panel")!;
    expand.title = focusView ? "Restore overview" : "Expand " + title(id);
    expand.setAttribute("aria-label", expand.title);
    expand.querySelector("use")!.setAttribute("href", focusView ? "#i-restore" : "#i-expand");
  }
  const boxes = focusView ? null : compact.matches ? layout.compactCanvas : layout.canvas;
  canvas.show(boxes);
  if (!billing) {
    const front = boxes && Object.keys(boxes).findLast(id => shown.includes(id));
    selectPanel(front || (selected && shown.includes(selected) ? selected : shown[0]));
  }
}

function view(id: string | null, origin?: HTMLElement, fromHistory = false) {
  const wasBilling = focusView === "billing";
  const billing = id === "billing";
  if (!fromHistory) {
    if (billing !== wasBilling) history.pushState({panel:id}, "", billing ? "/billing" : "/");
    else if (!billing) history.replaceState({panel:id}, "");
  }
  setPicker(false);
  setDrawer(false);
  if (id) focusReturn = origin ?? null;
  focusView = id;
  render();
  if (billing !== wasBilling) byId("billing-page").dispatchEvent(new Event("billing-visibility"));
  const target = billing || (wasBilling && !id) ? byId("workspace-title") :
    id ? panels.get(id)!.querySelector<HTMLButtonElement>(".expand-panel")! : focusReturn;
  if (target?.checkVisibility()) target.focus({preventScroll:target.id === "workspace-title"});
  else if (!id) (drawer.matches ? byId("show-sidebar") : byId("overview-link")).focus();
}

for (const [id, panel] of panels) {
  const head = panel.querySelector<HTMLElement>(".panel-head")!;
  const move = iconButton("move-panel", null, "Move " + title(id));
  move.setAttribute("aria-describedby", "move-help");
  head.prepend(move);
  const enabled = () => layout.editing && !focusView;
  move.addEventListener("keydown", event => { if (enabled()) canvas.keyboard(event, id, "move"); });
  head.addEventListener("pointerdown", event => {
    if (enabled() && !(event.target instanceof Element && event.target.closest(".expand-panel"))) canvas.pointer(event, id, "move");
  });
  const activate = () => { selectPanel(id); canvas.raise(id); };
  panel.addEventListener("pointerdown", activate, true);
  panel.addEventListener("focusin", activate);
  const expand = iconButton("icon-button expand-panel", "expand", "Expand " + title(id));
  expand.addEventListener("click", () => view(focusView ? null : id, expand));
  head.append(expand);
  installResizeHandles(panel, title(id),
    (event, edge) => { if (enabled()) canvas.pointer(event, id, edge); },
    event => { if (enabled()) canvas.keyboard(event, id, "se"); });
  const option = document.createElement("label");
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.id = "show-" + id;
  checkbox.addEventListener("change", () => {
    layout.visible = checkbox.checked ? [...layout.visible, id] : layout.visible.filter(name => name !== id);
    render();
    saveLayout();
  });
  option.append(checkbox, title(id));
  byId("panel-options").append(option);
}

byId("edit-layout").addEventListener("click", () => {
  layout.editing = !layout.editing;
  setPicker(false);
  render();
  saveLayout();
});
byId("add-panel").addEventListener("click", () => setPicker(byId("panel-picker").hidden));
byId("empty-add").addEventListener("click", () => {
  setPicker(true);
  byId("panel-options").querySelector("input")!.focus();
});
byId("reset-layout").addEventListener("click", () => {
  layout = { ...defaultLayout(names), collapsed: layout.collapsed };
  selected = names[0];
  setPicker(false);
  render();
  saveLayout();
  byId("add-panel").focus();
});
byId("return-overview").addEventListener("click", () => view(null));
document.querySelectorAll<HTMLElement>("[data-view]").forEach(item => {
  item.addEventListener("click", event => {
    if (item instanceof HTMLAnchorElement) {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
    }
    view(item.dataset.view === "overview" ? null : item.dataset.view!, item);
  });
});
window.addEventListener("popstate", () => view(locationView(), undefined, true));
byId("collapse-sidebar").addEventListener("click", () => {
  if (drawer.matches) {
    setDrawer(false);
    byId("show-sidebar").focus();
  } else {
    layout.collapsed = !layout.collapsed;
    render();
    saveLayout();
  }
});
byId("show-sidebar").addEventListener("click", () => {
  setDrawer(true);
  byId("new-session").focus();
});
byId("drawer-scrim").addEventListener("click", () => {
  setDrawer(false);
  byId("show-sidebar").focus();
});
byId("sidebar").addEventListener("click", event => {
  const control = event.target instanceof Element && event.target.closest("#new-session, .recent-session");
  if (control) {
    if (focusView && (focusView !== "billing" || control.id === "new-session")) view(null);
    setDrawer(false);
  }
});
document.addEventListener("pointerdown", event => {
  if (event.target instanceof Element && !event.target.closest(".panel-picker-wrap, #empty-add")) setPicker(false);
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape") {
    if (!byId("panel-picker").hidden) { setPicker(false); byId("add-panel").focus(); }
    else if (document.body.classList.contains("sidebar-open")) { setDrawer(false); byId("show-sidebar").focus(); }
    else if (focusView && focusView !== "billing") view(null);
  }
});
compact.addEventListener("change", render);
drawer.addEventListener("change", () => { setDrawer(false); render(); });
render();
