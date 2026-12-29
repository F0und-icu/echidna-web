import {PanelCanvas} from './layout/canvas.js';
import {expandFrom, fadeInPanels, icon, revealPaperContent} from './dom.js';
import {setupQuickSwitch} from './layout/quick-switch.js';
import {defaultLayout, loadLayout, storeLayout, type Layout} from './layout/preferences.js';
import {installResizeHandles} from './layout/resize.js';

const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const grid = byId("panel-grid");
const main = document.querySelector("main")!;
const panels = new Map([...grid.querySelectorAll<HTMLElement>("[data-panel]")].map(panel => [panel.dataset.panel!, panel] as const));
const pages = new Map([...document.querySelectorAll<HTMLElement>("[data-workspace-page]")].map(page => [page.dataset.workspacePage!, page] as const));
const names = [...panels.keys()];
const title = (id: string) => panels.get(id)!.querySelector("h2")!.textContent!;
const compact = matchMedia("(max-width: 960px)");
const drawer = matchMedia("(max-width: 760px)");
const sidebarToggle=byId<HTMLButtonElement>('show-sidebar');
const sidebarShortcut=/Mac|iPhone|iPad/.test(navigator.platform)?'⌘B':'Ctrl+B';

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
function pageFor(view: string | null) {
  return view !== null && pages.has(view) ? view : null;
}
function locationView(): string | null {
  if (location.pathname.startsWith('/missions/')) return 'missions';
  const page = pageFor(location.pathname.slice(1));
  if (page) return page;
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
  if (iconName) button.append(icon(iconName));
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

function sidebarControls() {
  const visible=drawer.matches?document.body.classList.contains('sidebar-open'):!layout.sidebarHidden;
  const label=visible?'Hide sidebar':drawer.matches?'Open sidebar':'Show sidebar';
  sidebarToggle.title=label+' ('+sidebarShortcut+')';
  sidebarToggle.setAttribute('aria-label',label);
  sidebarToggle.setAttribute('aria-expanded',String(visible));
  byId('sidebar').inert=!visible;
  byId('collapse-sidebar').setAttribute('aria-expanded',String(drawer.matches?visible:!layout.collapsed));
}

function setDrawer(open: boolean) {
  const sidebar = byId("sidebar");
  const focusWasInSidebar = sidebar.contains(document.activeElement);
  if (open) document.body.classList.add("drawer-interacted");
  document.body.classList.toggle("sidebar-open", open);
  main.inert = open;
  byId("drawer-scrim").hidden = !open;
  sidebarControls();
  if (!open && drawer.matches && focusWasInSidebar) byId("show-sidebar").focus();
}

function render() {
  const active = document.activeElement;
  for (const [index, id] of layout.order.entries()) {
    const panel = panels.get(id)!;
    if (grid.children[index] !== panel) grid.insertBefore(panel, grid.children[index]);
  }
  if (active instanceof HTMLElement && grid.contains(active) && document.activeElement !== active) active.focus({ preventScroll: true });
  const page = pageFor(focusView);
  const shown = page ? [] : focusView ? [focusView] : visiblePanels();
  const split = shown.length === 3 ? 1 : 2;
  const rows = [shown.slice(0, split), shown.slice(split)];
  const editing = !focusView && layout.editing;
  document.body.classList.toggle("editing", editing);
  document.body.classList.toggle("focused-view", Boolean(focusView) && !page);
  byId("workspace-panels").hidden = Boolean(page);
  for (const [name, surface] of pages) surface.hidden = page !== name;
  document.body.classList.toggle("sidebar-collapsed", layout.collapsed);
  document.body.classList.toggle("sidebar-hidden", layout.sidebarHidden);
  sidebarControls();
  const pageTitle = page ? byId("sidebar").querySelector<HTMLElement>(`[data-view="${page}"]`)!.title :
    focusView ? title(focusView) : "Session workspace";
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
  collapseButton.querySelector("span")!.textContent = collapseLabel;
  document.querySelectorAll<HTMLElement>(".workspace-nav > [data-view]").forEach(button => {
    if(button.dataset.missionView)return;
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
  if (!page) {
    const front = boxes && Object.keys(boxes).findLast(id => shown.includes(id));
    selectPanel(front || (selected && shown.includes(selected) ? selected : shown[0]));
  }
}

function view(id: string | null, origin?: HTMLElement, fromHistory = false, destination?: string) {
  const changed = id !== focusView;
  const previousPage = pageFor(focusView), page = pageFor(id);
  const opening=!focusView&&id&&!page?panels.get(id):undefined;
  const originBox=opening?.getBoundingClientRect();
  const pathChanged = destination !== undefined && destination !== location.pathname + location.search;
  if (!fromHistory) {
    if (page !== previousPage || pathChanged) history.pushState({panel:id}, "", destination ?? "/" + (page ?? ""));
    else if (!page) history.replaceState({panel:id}, "");
  }
  setPicker(false);
  setDrawer(false);
  if (id) focusReturn = origin ?? null;
  focusView = id;
  render();
  if(opening)expandFrom(opening,originBox!);
  else if(changed&&!page)fadeInPanels(grid);
  // Billing already animates the receipt while keeping its rows stationary.
  else if(changed&&page==='missions')fadeInPanels(pages.get(page)!);
  else if(changed&&page&&page!=='billing')revealPaperContent(pages.get(page)!);
  if (page !== previousPage || pathChanged) document.dispatchEvent(new Event("workspace-page-change"));
  const target = page || (previousPage && !id) ? byId("workspace-title") :
    id ? panels.get(id)!.querySelector<HTMLButtonElement>(".expand-panel")! : focusReturn;
  if (target?.checkVisibility()) target.focus({preventScroll:target.id === "workspace-title"});
  else if (!id) (drawer.matches || layout.sidebarHidden ? sidebarToggle : byId("overview-link")).focus();
}

export function workspaceLink(page:'knowledge'|'missions',label:string,query:Record<string,string>={}) {
  const link=document.createElement('a'),params=new URLSearchParams(query);
  link.href='/'+page+(params.size?'?'+params:'');
  link.textContent=label;
  link.onclick=event=>{
    if(event.button||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
    event.preventDefault();
    view(page,link,false,link.pathname+link.search);
  };
  return link;
}

export function showConversation() {
  if(focusView!=='conversation')view('conversation');
  else if(drawer.matches)setDrawer(false);
}

for (const [id, panel] of panels) {
  const head = panel.querySelector<HTMLElement>(".panel-head")!;
  const move = iconButton("move-panel", null, "Move " + title(id));
  move.setAttribute("aria-describedby", "move-help");
  head.prepend(move);
  const enabled = () => layout.editing && !focusView;
  move.addEventListener("keydown", event => { if (enabled()) canvas.keyboard(event, id, "move"); });
  head.addEventListener("pointerdown", event => {
    if (enabled() && !(event.target instanceof Element && event.target.closest("button:not(.move-panel)"))) canvas.pointer(event, id, "move");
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
    if(checkbox.checked)fadeInPanels(panel);
    saveLayout();
  });
  const caption = document.createElement("span");
  caption.textContent = title(id);
  option.append(icon(id === "conversation" ? "chat" : id), checkbox, caption);
  byId("panel-options").append(option);
}

byId("edit-layout").addEventListener("click", () => {
  layout.editing = !layout.editing;
  setPicker(false);
  render();
  saveLayout();
});
byId("add-panel").addEventListener("click", event => {
  const open = byId("panel-picker").hidden;
  setPicker(open);
  if (open && event.detail === 0) byId("panel-options").querySelector("input")!.focus();
});
byId("empty-add").addEventListener("click", () => {
  setPicker(true);
  byId("panel-options").querySelector("input")!.focus();
});
byId("reset-layout").addEventListener("click", () => {
  layout = { ...defaultLayout(names), collapsed: layout.collapsed, sidebarHidden: layout.sidebarHidden, editing: layout.editing };
  selected = names[0];
  setPicker(false);
  render();
  saveLayout();
  byId("add-panel").focus();
});
byId("return-overview").addEventListener("click", () => view(null));
byId('sidebar').querySelector<HTMLElement>('.workspace-nav')!.addEventListener("click", event => {
    const item = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-view]') : null;
    if (!item) return;
    if (item instanceof HTMLAnchorElement) {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
    }
    const destination = item.dataset.view === 'missions' && item instanceof HTMLAnchorElement
      ? new URL(item.href).pathname + new URL(item.href).search : undefined;
    view(item.dataset.view === "overview" ? null : item.dataset.view!, item, false, destination);
});
window.addEventListener("popstate", () => view(locationView(), undefined, true));
function changeSidebar(key:'collapsed'|'sidebarHidden') {
  const left=main.getBoundingClientRect().left;
  if(byId('sidebar').contains(document.activeElement)&&key==='sidebarHidden')sidebarToggle.focus();
  layout[key]=!layout[key];
  render();
  // Lay out text and the map once at the new width, then move only the surface.
  if(!matchMedia('(prefers-reduced-motion: reduce)').matches){
    main.animate({translate:[(left-main.offsetLeft)+'px 0','0 0'],zIndex:['6','6']},
      {duration:215,easing:'cubic-bezier(.2,.8,.2,1)'});
  }
  saveLayout();
}
byId("collapse-sidebar").addEventListener("click", () => {
  if (drawer.matches) setDrawer(false);
  else changeSidebar('collapsed');
});
function toggleSidebar() {
  if(!drawer.matches)return changeSidebar('sidebarHidden');
  const open=!document.body.classList.contains('sidebar-open');
  setDrawer(open);
  if(open)(byId('sidebar').querySelector<HTMLElement>('.workspace-nav [aria-current="page"]')??byId('overview-link')).focus();
}
sidebarToggle.onclick=toggleSidebar;
byId("drawer-scrim").addEventListener("click", () => {
  setDrawer(false);
  byId("show-sidebar").focus();
});
byId("sidebar").addEventListener("click", event => {
  const control = event.target instanceof Element && event.target.closest("#new-session, .recent-session");
  if (control) {
    if (control.id === "new-session" && ((focusView && !pageFor(focusView)) || focusView === "billing")) view(null);
    setDrawer(false);
  }
});
document.addEventListener("pointerdown", event => {
  if (event.target instanceof Element && !event.target.closest(".panel-picker-wrap, #empty-add")) setPicker(false);
});
document.addEventListener("keydown", event => {
  if((event.ctrlKey||event.metaKey)&&!event.altKey&&!event.shiftKey&&event.key.toLowerCase()==='b'){
    if(event.isComposing||event.keyCode===229||event.defaultPrevented||document.querySelector('dialog:modal,:popover-open'))return;
    event.preventDefault();
    if(!event.repeat)toggleSidebar();
    return;
  }
  if (event.key === "Escape") {
    if (document.querySelector(":popover-open, dialog:modal")) return;
    if (!byId("panel-picker").hidden) { setPicker(false); byId("add-panel").focus(); }
    else if (document.body.classList.contains("sidebar-open")) { setDrawer(false); byId("show-sidebar").focus(); }
    else if (focusView && !pageFor(focusView)) view(null);
  }
});
compact.addEventListener("change", render);
drawer.addEventListener("change", () => {
  document.body.classList.remove("drawer-interacted");
  setDrawer(false);
  render();
});
setDrawer(false);
render();
setupQuickSwitch();

// Capture before a click disables the control. The action itself never waits.
document.addEventListener('click',event=>{
  if(!(event.target instanceof Element)||matchMedia('(prefers-reduced-motion: reduce)').matches)return;
  const button=event.target.closest('button:enabled:not(.resize-panel,.move-panel,#drawer-scrim),.workspace-nav a,.billing-views a');
  if(!button)return;
  // Keep hit targets and popup anchors stationary, including Copy → Copied.
  button.animate({boxShadow:['inset 0 0 0 1.5px #428e7873','inset 0 0 0 1px #428e7800']},{duration:260,easing:'ease-out'});
  button.querySelector(':scope > svg')?.animate({scale:[.82,1.1,1]},{duration:220,easing:'cubic-bezier(.2,.7,.35,1)'});
},true);
