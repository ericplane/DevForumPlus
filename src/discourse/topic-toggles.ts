/** The Topic tools disclosure. It moves whole between rail and pill so buttons keep their state;
 * observer passes must write nothing when nothing changed. */
export const TOGGLE_CLUSTER = "dfp-topic-toggles";
const PANEL = "dfp-reading-panel";
const CONTROLS = "dfp-reading-controls";
const TRIGGER = "dfp-reading-trigger";
const watched = new WeakSet<Document>();

function placePanel(cluster: Element): void {
  const panel = cluster.querySelector<HTMLElement>(`.${PANEL}`);
  const trigger = cluster.querySelector<HTMLElement>(`.${TRIGGER}`);
  if (!panel || panel.hidden || !trigger) return;
  const anchor = trigger.getBoundingClientRect();
  const composer = document.querySelector<HTMLElement>("#reply-control.open, #reply-control.fullscreen");
  const bottom = Math.min(window.innerHeight, composer?.getBoundingClientRect().top ?? window.innerHeight);
  panel.style.maxHeight = `${Math.max(96, Math.min(440, bottom - 24))}px`;
  // Offset size, not the rect: the entrance animation scales the panel on its first frame.
  // Tests have no layout, so the rect is the fallback.
  const box = panel.getBoundingClientRect();
  const width = panel.offsetWidth || box.width;
  const height = panel.offsetHeight || box.height;
  panel.style.left = `${Math.max(12, Math.min(anchor.right - width, window.innerWidth - width - 12))}px`;
  panel.style.top = `${anchor.bottom + height + 20 <= bottom
    ? anchor.bottom + 8 : Math.max(12, anchor.top - height - 8)}px`;
}

/** Switches first, then links, so keyboard order matches the panel. No-op when already sorted.
 * Mount defers it a microtask, until modules have stamped `aria-pressed`. */
function sortControls(controls: Element): void {
  const rows = [...controls.children];
  const toggle = (row: Element) => row.hasAttribute("aria-pressed");
  const ordered = [...rows.filter(toggle), ...rows.filter((row) => !toggle(row))];
  if (ordered.every((row, index) => row === rows[index])) return;
  const focused = document.activeElement as HTMLElement | null;
  controls.append(...ordered);
  if (focused && controls.contains(focused)) focused.focus();
}

function setOpen(cluster: Element, open: boolean, restoreFocus = false): void {
  const panel = cluster.querySelector<HTMLElement>(`.${PANEL}`);
  const trigger = cluster.querySelector<HTMLButtonElement>(`.${TRIGGER}`);
  if (!panel || !trigger || panel.hidden === !open) return;
  panel.hidden = !open;
  trigger.setAttribute("aria-expanded", String(open));
  if (open) {
    const controls = panel.querySelector(`.${CONTROLS}`);
    if (controls) sortControls(controls);
    placePanel(cluster);
  } else if (restoreFocus) trigger.focus();
}

/** Listeners are installed once, even when framework renders replace the rail. */
function watchDismissal(): void {
  if (watched.has(document)) return;
  watched.add(document);
  const current = () => document.querySelector(`.${TOGGLE_CLUSTER}`);
  document.addEventListener("pointerdown", (event) => {
    const cluster = current();
    if (cluster && event.target instanceof Node && !cluster.contains(event.target)) setOpen(cluster, false);
  });
  document.addEventListener("focusin", (event) => {
    const cluster = current();
    if (cluster && event.target instanceof Node && !cluster.contains(event.target)) setOpen(cluster, false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    const cluster = current();
    if (!cluster || cluster.querySelector<HTMLElement>(`.${PANEL}`)?.hidden !== false) return;
    event.preventDefault();
    event.stopPropagation();
    setOpen(cluster, false, true);
  });
  document.addEventListener("scroll", () => { const cluster = current(); if (cluster) placePanel(cluster); }, true);
  window.addEventListener("resize", () => { const cluster = current(); if (cluster) placePanel(cluster); });
}

function ensureHome(): HTMLElement | null {
  const rail = document.querySelector(".timeline-footer-controls");
  const pill = rail ? null : document.querySelector("#topic-progress-wrapper");
  const home = rail ?? pill?.parentElement ?? document.querySelector(".topic-footer-main-buttons") ?? document.querySelector("#topic-footer-buttons");
  if (!home) return null;
  let cluster = document.querySelector<HTMLElement>(`.${TOGGLE_CLUSTER}`);
  if (!cluster) {
    cluster = document.createElement("div");
    cluster.className = TOGGLE_CLUSTER;
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = `btn btn-default ${TRIGGER}`;
    trigger.textContent = "Topic tools";
    trigger.title = "Reply layout, original post and key replies";
    trigger.setAttribute("aria-label", "Topic tools");
    trigger.setAttribute("aria-expanded", "false");
    trigger.setAttribute("aria-controls", PANEL);
    const panel = document.createElement("div");
    panel.className = PANEL;
    panel.id = PANEL;
    panel.hidden = true;
    panel.setAttribute("role", "group");
    panel.setAttribute("aria-label", "Topic tools and key replies");
    const controls = document.createElement("div");
    controls.className = CONTROLS;
    panel.appendChild(controls);
    cluster.append(trigger, panel);
    const owner = cluster;
    trigger.addEventListener("click", () => setOpen(owner, panel.hidden !== false));
    trigger.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowDown") return;
      event.preventDefault();
      setOpen(owner, true);
      panel.querySelector<HTMLElement>("button:not(:disabled), a[href]")?.focus();
    });
    watchDismissal();
  }
  if (cluster.parentElement !== home) {
    const focused = document.activeElement as HTMLElement | null;
    const keepFocus = !!focused && cluster.contains(focused);
    if (pill) pill.insertAdjacentElement("beforebegin", cluster);
    else home.appendChild(cluster);
    if (keepFocus) focused?.focus();
    placePanel(cluster);
  }
  return cluster.querySelector<HTMLElement>(`.${PANEL}`);
}

/** Remove the wrapper only after its last control or reading section is gone. */
function sweepCluster(): void {
  const cluster = document.querySelector(`.${TOGGLE_CLUSTER}`);
  const panel = cluster?.querySelector(`.${PANEL}`);
  const controls = panel?.querySelector(`.${CONTROLS}`);
  if (cluster && panel?.childElementCount === 1 && controls?.childElementCount === 0) cluster.remove();
}

export function mountTopicToggle(className: string, label: string, onClick: () => void): HTMLButtonElement | null {
  const existing = document.querySelector<HTMLButtonElement>(`.${className}`);
  const home = ensureHome()?.querySelector(`.${CONTROLS}`);
  if (!home) return existing;
  if (existing) {
    if (existing.parentElement !== home) home.appendChild(existing);
    return existing;
  }
  const button = document.createElement("button");
  button.type = "button";
  button.className = `btn btn-default ${className}`;
  button.textContent = label;
  button.addEventListener("click", onClick);
  home.appendChild(button);
  queueMicrotask(() => sortControls(home));
  return button;
}

export function unmountTopicToggle(className: string): void {
  document.querySelector(`.${className}`)?.remove();
  sweepCluster();
}

/** Sections share the disclosure without adding another trigger to the rail. */
export function mountReadingSection(className: string): HTMLElement | null {
  const panel = ensureHome();
  if (!panel) return null;
  let section = panel.querySelector<HTMLElement>(`.${className}`);
  if (!section) {
    section = document.createElement("section");
    section.className = className;
    panel.appendChild(section);
  }
  return section;
}

export function unmountReadingSection(className: string): void {
  document.querySelector(`.${className}`)?.remove();
  sweepCluster();
}

export function refreshReadingPanel(): void {
  const cluster = document.querySelector(`.${TOGGLE_CLUSTER}`);
  if (cluster) placePanel(cluster);
}

export function closeReadingPanel(): void {
  const cluster = document.querySelector(`.${TOGGLE_CLUSTER}`);
  if (cluster) setOpen(cluster, false, true);
}
