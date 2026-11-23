export function installResizeHandles(panel: HTMLElement, title: string, start: (event: PointerEvent, edge: string) => void,
                                     nudge: (event: KeyboardEvent) => void) {
  for (const edge of ["se", "e", "s", "w", "n", "ne", "nw", "sw"]) {
    const resize = document.createElement("button");
    resize.type = "button";
    resize.className = "resize-panel";
    resize.title = "Resize " + title;
    resize.setAttribute("aria-label", resize.title);
    resize.dataset.edge = edge;
    resize.addEventListener("pointerdown", event => start(event, edge));
    if (edge === "se") {
      resize.setAttribute("aria-describedby", "resize-help");
      resize.addEventListener("keydown", nudge);
    } else {
      resize.tabIndex = -1;
      resize.setAttribute("aria-hidden", "true");
    }
    panel.append(resize);
  }
}
