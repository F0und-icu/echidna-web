const byId = id => document.getElementById(id);
const grid = byId("panel-grid");
const panels = new Map([...grid.querySelectorAll("[data-panel]")].map(panel => [panel.dataset.panel, panel]));
const names = [...panels.keys()];
const title = id => panels.get(id).querySelector("h2").textContent;
const compact = matchMedia("(max-width: 960px)");
const drawer = matchMedia("(max-width: 760px)");
const storageKey = "echidna.workspace.layout.v1";
const defaults = () => ({
  order: [...names], visible: [...names], columns: [53, 52], row: 51,
  soloWidths: [100, 100], soloHeight: 100, mobileHeights: {},
  editing: true, collapsed: false
});
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

function announce(message, visible = false) {
  const feedback = byId("layout-feedback");
  feedback.className = visible ? "layout-notice" : "sr-only";
  feedback.textContent = message;
}

function loadLayout() {
  const result = defaults();
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return result;
    const saved = JSON.parse(raw);
    const knownIds = values => Array.isArray(values) && new Set(values).size === values.length && values.every(id => panels.has(id));
    if (!knownIds(saved.order) || saved.order.length !== names.length || !knownIds(saved.visible)) throw new Error("Invalid panel list");
    const within = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
    const pair = (values, min, max) => Array.isArray(values) && values.length === 2 && values.every(n => within(n, min, max));
    if (!pair(saved.columns, 25, 75) || !pair(saved.soloWidths, 25, 100) || !within(saved.row, 25, 75) || !within(saved.soloHeight, 25, 100)) throw new Error("Invalid panel dimensions");
    if (typeof saved.editing !== "boolean" || typeof saved.collapsed !== "boolean") throw new Error("Invalid layout controls");
    for (const [id, height] of Object.entries(saved.mobileHeights)) {
      if (!panels.has(id) || !within(height, 220, 1200)) throw new Error("Invalid mobile panel dimensions");
    }
    return saved;
  } catch (error) {
    announce("Could not load saved layout. " + error.message, true);
    return result;
  }
}

let layout = loadLayout();
let focusView = null;
let selected = layout.order.find(id => layout.visible.includes(id));
let focusReturn = null;
const visiblePanels = () => layout.order.filter(id => layout.visible.includes(id));

function saveLayout() {
  try {
    localStorage.setItem(storageKey, JSON.stringify(layout));
  } catch (error) {
    announce("Could not save this layout locally. " + error.message, true);
  }
}

function iconButton(className, iconName, label) {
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

function selectPanel(id) {
  selected = id;
  for (const [name, panel] of panels) panel.classList.toggle("is-selected", name === id);
}

function setPicker(open) {
  byId("panel-picker").hidden = !open;
  byId("add-panel").setAttribute("aria-expanded", String(open));
}

function setDrawer(open) {
  const focusWasInSidebar = byId("sidebar").contains(document.activeElement);
  document.body.classList.toggle("sidebar-open", open);
  document.querySelector("main").inert = open;
  byId("drawer-scrim").hidden = !open;
  byId("show-sidebar").setAttribute("aria-expanded", String(open));
  byId("collapse-sidebar").setAttribute("aria-expanded", String(drawer.matches ? open : !layout.collapsed));
  if (!open && drawer.matches && focusWasInSidebar) byId("show-sidebar").focus();
}

function render() {
  const active = document.activeElement;
  for (const [index, id] of layout.order.entries()) {
    const panel = panels.get(id);
    if (grid.children[index] !== panel) grid.insertBefore(panel, grid.children[index]);
  }
  if (grid.contains(active) && document.activeElement !== active) active.focus({ preventScroll: true });
  const shown = focusView ? [focusView] : visiblePanels();
  const pairedRows = shown.length > 2;
  const editing = !focusView && layout.editing;
  document.body.classList.toggle("editing", editing);
  document.body.classList.toggle("focused-view", Boolean(focusView));
  document.body.classList.toggle("sidebar-collapsed", layout.collapsed);
  byId("workspace-title").textContent = focusView ? title(focusView) : "Session workspace";
  byId("return-overview").hidden = !focusView;
  byId("edit-layout").hidden = Boolean(focusView);
  byId("add-panel").hidden = Boolean(focusView);
  byId("edit-layout").setAttribute("aria-pressed", String(layout.editing));
  byId("edit-layout").querySelector("span").textContent = layout.editing ? "Done editing" : "Edit layout";
  const collapseButton = byId("collapse-sidebar");
  const collapseLabel = drawer.matches ? "Close sidebar" : layout.collapsed ? "Expand sidebar" : "Collapse sidebar";
  collapseButton.title = collapseLabel;
  collapseButton.setAttribute("aria-label", collapseLabel);
  collapseButton.setAttribute("aria-expanded", String(drawer.matches ? document.body.classList.contains("sidebar-open") : !layout.collapsed));
  collapseButton.querySelector("span").textContent = collapseLabel;
  document.querySelectorAll("[data-view]").forEach(button => {
    if (button.dataset.view === (focusView || "overview")) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
  grid.hidden = !shown.length;
  byId("empty-layout").hidden = Boolean(shown.length);
  grid.style.gridTemplateRows = pairedRows
    ? "minmax(0, " + layout.row + "fr) minmax(0, " + (100 - layout.row) + "fr)"
    : (focusView ? 100 : layout.soloHeight) + "%";
  for (const [id, panel] of panels) {
    const index = shown.indexOf(id);
    panel.hidden = index < 0;
    byId("show-" + id).checked = layout.visible.includes(id);
    if (index < 0) continue;
    const row = Math.floor(index / 2);
    const right = index % 2 === 1;
    const paired = right || index + 1 < shown.length;
    const width = focusView ? 100 : paired ? layout.columns[row] : layout.soloWidths[row];
    panel.dataset.side = paired ? right ? "right" : "left" : "single";
    panel.style.gridColumn = right ? (width + 1) + " / -1" : "1 / span " + width;
    panel.style.gridRow = String(row + 1);
    panel.style.order = String(index);
    if (layout.mobileHeights[id]) panel.style.setProperty("--mobile-height", layout.mobileHeights[id] + "px");
    else panel.style.removeProperty("--mobile-height");
    const expand = panel.querySelector(".expand-panel");
    expand.title = focusView ? "Restore overview" : "Expand " + title(id);
    expand.setAttribute("aria-label", expand.title);
    expand.querySelector("use").setAttribute("href", focusView ? "#i-restore" : "#i-expand");
  }
  selectPanel(shown.includes(selected) ? selected : shown[0]);
}

function view(id, origin) {
  setPicker(false);
  setDrawer(false);
  if (id) focusReturn = origin;
  focusView = id;
  render();
  const target = id ? panels.get(id).querySelector(".expand-panel") : focusReturn;
  if (target?.checkVisibility()) target.focus();
  else if (!id) (drawer.matches ? byId("show-sidebar") : document.querySelector('[data-view="overview"]')).focus();
}

function swapPanels(id, other) {
  const from = layout.order.indexOf(id);
  const to = layout.order.indexOf(other);
  [layout.order[from], layout.order[to]] = [layout.order[to], layout.order[from]];
  selectPanel(id);
  render();
  saveLayout();
  announce(title(id) + " moved to position " + (visiblePanels().indexOf(id) + 1));
}

function moveWithKey(event, id) {
  const steps = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: compact.matches ? -1 : -2, ArrowDown: compact.matches ? 1 : 2 };
  if (!(event.key in steps)) return;
  event.preventDefault();
  const shown = visiblePanels();
  const other = shown[shown.indexOf(id) + steps[event.key]];
  if (other) swapPanels(id, other);
}

function dragPanel(event, id) {
  if (!event.isPrimary || event.button !== 0 || !layout.editing || focusView || event.target.closest(".expand-panel")) return;
  const head = event.currentTarget;
  const origin = panels.get(id);
  let target = null;
  let moved = false;
  head.setPointerCapture(event.pointerId);
  function move(ev) {
    if (ev.pointerId !== event.pointerId) return;
    if (!moved && Math.hypot(ev.clientX - event.clientX, ev.clientY - event.clientY) < 5) return;
    moved = true;
    origin.classList.add("is-moving");
    target?.classList.remove("drop-target");
    const hit = document.elementFromPoint(ev.clientX, ev.clientY)?.closest("[data-panel]");
    target = hit && hit !== origin ? hit : null;
    target?.classList.add("drop-target");
  }
  function finish(ev) {
    if (ev.pointerId !== event.pointerId) return;
    head.removeEventListener("pointermove", move);
    head.removeEventListener("lostpointercapture", finish);
    head.removeEventListener("pointerup", finish);
    origin.classList.remove("is-moving");
    target?.classList.remove("drop-target");
    if (ev.type === "pointerup" && target) swapPanels(id, target.dataset.panel);
  }
  head.addEventListener("pointermove", move);
  head.addEventListener("lostpointercapture", finish);
  head.addEventListener("pointerup", finish);
}

function sizeChange(id) {
  const shown = visiblePanels();
  const index = shown.indexOf(id);
  const row = Math.floor(index / 2);
  const paired = index % 2 === 1 || index + 1 < shown.length;
  const widths = paired ? layout.columns : layout.soloWidths;
  const width = widths[row];
  const twoRows = shown.length > 2;
  const height = twoRows ? layout.row : layout.soloHeight;
  const mobile = compact.matches;
  const mobileHeight = panels.get(id).getBoundingClientRect().height;
  const bounds = grid.getBoundingClientRect();
  return (dx, dy) => {
    if (mobile) {
      layout.mobileHeights[id] = clamp(Math.round(mobileHeight + dy), 220, 1200);
    } else {
      const horizontal = Math.round(dx / bounds.width * 100);
      const vertical = Math.round(dy / bounds.height * 100);
      widths[row] = clamp(width + (index % 2 ? -horizontal : horizontal), 25, paired ? 75 : 100);
      if (twoRows) layout.row = clamp(height + (row ? -vertical : vertical), 25, 75);
      else layout.soloHeight = clamp(height + vertical, 25, 100);
    }
    render();
  };
}

function dragResize(event, id) {
  if (!event.isPrimary || event.button !== 0) return;
  const handle = event.currentTarget;
  const resize = sizeChange(id);
  handle.setPointerCapture(event.pointerId);
  function move(ev) {
    if (ev.pointerId === event.pointerId) resize(ev.clientX - event.clientX, ev.clientY - event.clientY);
  }
  function finish(ev) {
    if (ev.pointerId !== event.pointerId) return;
    handle.removeEventListener("pointermove", move);
    handle.removeEventListener("lostpointercapture", finish);
    saveLayout();
  }
  handle.addEventListener("pointermove", move);
  handle.addEventListener("lostpointercapture", finish);
}

for (const [id, panel] of panels) {
  const head = panel.querySelector(".panel-head");
  const move = iconButton("move-panel", null, "Move " + title(id));
  move.setAttribute("aria-describedby", "move-help");
  head.prepend(move);
  move.addEventListener("keydown", event => moveWithKey(event, id));
  head.addEventListener("pointerdown", event => dragPanel(event, id));
  panel.addEventListener("pointerdown", () => selectPanel(id), true);
  panel.addEventListener("focusin", () => selectPanel(id));
  const expand = iconButton("icon-button expand-panel", "expand", "Expand " + title(id));
  expand.addEventListener("click", () => view(focusView ? null : id, expand));
  head.append(expand);
  const resize = iconButton("resize-panel", null, "Resize " + title(id));
  resize.setAttribute("aria-describedby", "resize-help");
  resize.addEventListener("pointerdown", event => dragResize(event, id));
  resize.addEventListener("keydown", event => {
    const delta = { ArrowLeft: [-24, 0], ArrowRight: [24, 0], ArrowUp: [0, -24], ArrowDown: [0, 24] }[event.key];
    if (!delta) return;
    event.preventDefault();
    sizeChange(id)(...delta);
    saveLayout();
  });
  panel.append(resize);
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
  byId("panel-options").querySelector("input").focus();
});
byId("reset-layout").addEventListener("click", () => {
  layout = { ...defaults(), collapsed: layout.collapsed };
  selected = names[0];
  setPicker(false);
  render();
  saveLayout();
  byId("add-panel").focus();
});
byId("return-overview").addEventListener("click", () => view(null));
document.querySelectorAll("[data-view]").forEach(button => {
  button.addEventListener("click", () => view(button.dataset.view === "overview" ? null : button.dataset.view, button));
});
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
  if (event.target.closest("#new-session, .recent-session")) {
    if (focusView) view(null);
    setDrawer(false);
  }
});
document.addEventListener("pointerdown", event => {
  if (!event.target.closest(".panel-picker-wrap, #empty-add")) setPicker(false);
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape") {
    if (!byId("panel-picker").hidden) { setPicker(false); byId("add-panel").focus(); }
    else if (document.body.classList.contains("sidebar-open")) { setDrawer(false); byId("show-sidebar").focus(); }
    else if (focusView) view(null);
  }
});
drawer.addEventListener("change", () => { setDrawer(false); render(); });
render();
