import type { Diagnostics } from "./bridge/protocol";

// The `?dfp-perf=1` overlay: what the page and each module cost, live on the forum.

interface Vitals {
  ttfb: number | null;
  fcp: number | null;
  lcp: number | null;
  cls: number;
  longTasks: number;
}

const vitals: Vitals = { ttfb: null, fcp: null, lcp: null, cls: 0, longTasks: 0 };

/** Call at document_start, overlay or not, so the observers start before the metrics. */
export function startVitals(): void {
  try {
    const nav = performance.getEntriesByType("navigation")[0] as
      | PerformanceNavigationTiming
      | undefined;
    if (nav) vitals.ttfb = Math.round(nav.responseStart);

    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (e.name === "first-contentful-paint") vitals.fcp = Math.round(e.startTime);
      }
    }).observe({ type: "paint", buffered: true });

    new PerformanceObserver((list) => {
      const entries = list.getEntries();
      const last = entries[entries.length - 1];
      if (last) vitals.lcp = Math.round(last.startTime);
    }).observe({ type: "largest-contentful-paint", buffered: true });

    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        // Shifts right after user input don't count.
        const shift = e as PerformanceEntry & { value: number; hadRecentInput: boolean };
        if (!shift.hadRecentInput) vitals.cls += shift.value;
      }
    }).observe({ type: "layout-shift", buffered: true });

    new PerformanceObserver((list) => {
      vitals.longTasks += list.getEntries().length;
    }).observe({ type: "longtask", buffered: true });
  } catch {
    // An unsupported entry type is not fatal.
  }
}

const row = (label: string, value: string, state?: "ok" | "warn" | "bad") =>
  `<div class="row"><span class="k">${label}</span><span class="v ${state ?? ""}">${value}</span></div>`;

function verdict(actual: number, budget: number): "ok" | "warn" | "bad" {
  if (actual <= budget) return "ok";
  return actual <= budget * 1.5 ? "warn" : "bad";
}

function render(root: ShadowRoot, diag: Diagnostics | null): void {
  // No byte budgets here: content scripts aren't fetched, so resource timing can't see them.
  const subresources = performance.getEntriesByType("resource").length;
  const mem = (performance as { memory?: { usedJSHeapSize: number } }).memory;

  // Graded on `workMs`, the same number the registry strikes on.
  const installed = (diag?.modules ?? []).filter((m) => m.status === "installed");
  const slowest = installed.reduce<(typeof installed)[number] | undefined>(
    (a, b) => (b.workMs > (a?.workMs ?? -1) ? b : a),
    undefined,
  );

  const modules = (diag?.modules ?? [])
    .map((m) => {
      const state =
        m.status === "installed"
          ? verdict(m.budgetWorkMs ?? m.workMs, m.budgetMs)
          : m.status === "failed" || m.status === "auto-disabled"
            ? "bad"
            : undefined;
      const value =
        m.status === "installed"
          ? `${(m.budgetWorkMs ?? m.workMs).toFixed(1)} / ${m.budgetMs} ms${m.budgetWindowMs ? ` · peak ${m.budgetWindowMs / 1000}s` : ""}${m.strikes > 0 ? ` · ${m.strikes}/3` : ""}`
          : m.status;
      return row(m.id, value, state);
    })
    .join("");

  root.querySelector(".body")!.innerHTML = `
    <div class="grp">
      <div class="h">Load — server-bound on this forum</div>
      ${row("TTFB", vitals.ttfb === null ? "—" : `${vitals.ttfb} ms`, vitals.ttfb !== null && vitals.ttfb > 1000 ? "bad" : "ok")}
      ${row("FCP", vitals.fcp === null ? "—" : `${vitals.fcp} ms`)}
      ${row("LCP", vitals.lcp === null ? "—" : `${vitals.lcp} ms`)}
      ${row("CLS", vitals.cls.toFixed(3), vitals.cls < 0.1 ? "ok" : vitals.cls < 0.25 ? "warn" : "bad")}
      ${row("Long tasks", String(vitals.longTasks))}
    </div>
    <div class="grp">
      <div class="h">DFP cost</div>
      ${row("Integration", diag ? diag.rung : "—", diag?.rung === "pre-boot" ? "ok" : diag ? "warn" : undefined)}
      ${row("Boot", diag ? `${diag.bootMs.toFixed(0)} ms` : "—")}
      ${row("Slowest module", slowest ? `${slowest.id} ${slowest.workMs.toFixed(1)} ms` : "—")}
      ${modules}
    </div>
    <div class="grp">
      <div class="h">Page</div>
      ${row("Subresources", String(subresources))}
      ${row("DOM nodes", String(document.getElementsByTagName("*").length))}
      ${row("JS heap", mem ? `${(mem.usedJSHeapSize / 1048576).toFixed(0)} MB` : "n/a")}
    </div>
    <div class="note">Module rows: work last route / budget; a strike re-pushes mid-route. Reload to re-measure load metrics.</div>
  `;
}

export function mountPerfOverlay(getDiagnostics: () => Diagnostics | null): void {
  if (!new URLSearchParams(location.search).has("dfp-perf")) return;

  const host = document.createElement("div");
  host.id = "dfp-perf-overlay";
  const root = host.attachShadow({ mode: "closed" });

  // Styled as a Creator Hub popover in DFP tokens, with dark-theme fallbacks.
  // The fill stays surface-2, the only surface build-tokens.ts checks the verdict colours on.
  root.innerHTML = `
    <style>
      :host { all: initial; }
      .panel {
        position: fixed; inset-block-start: 12px; inset-inline-end: 12px; z-index: 2147483647;
        inline-size: 280px; max-block-size: 82vh; overflow: auto;
        font-family: var(--dfp-font, BuilderSans, "Builder Sans", system-ui, sans-serif);
        font-size: 12px; line-height: 1.4;
        background: var(--dfp-surface-2, #1c1f25); color: var(--dfp-text, #eff4fc);
        border: 1px solid var(--dfp-stroke-default, var(--dfp-border, #2b2e34));
        border-radius: 8px;
        box-shadow: 0 6px 20px rgb(0 0 0 / 0.16), 0 4px 16px rgb(0 0 0 / 0.12);
      }
      .bar {
        display: flex; align-items: center; justify-content: space-between; gap: 8px;
        padding: 8px 8px 8px 12px;
        border-bottom: 1px solid var(--dfp-stroke-default, var(--dfp-border, #2b2e34));
        position: sticky; inset-block-start: 0; background: inherit;
      }
      .title { font-size: 14px; font-weight: 700; }
      button {
        all: unset; box-sizing: border-box; cursor: pointer;
        display: grid; place-items: center; flex: none;
        inline-size: 24px; block-size: 24px; border-radius: 50%;
        color: var(--dfp-text-2, #b4b8c0);
      }
      button:hover {
        color: var(--dfp-text, #eff4fc);
        background: var(--dfp-shift-200, color-mix(in oklab, var(--dfp-text, #eff4fc) 8%, transparent));
      }
      button:focus-visible { outline: 2px solid var(--dfp-accent, #37b3ff); outline-offset: 2px; }
      .body { padding: 0 12px 12px; }
      .grp { margin-block-start: 12px; }
      .h { font-weight: 700; margin-block-end: 4px; }
      .row { display: flex; justify-content: space-between; gap: 8px; padding: 2px 0; }
      .k { color: var(--dfp-text-2, #b4b8c0); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .v { font-variant-numeric: tabular-nums; flex: 0 0 auto; }
      .v.ok { color: var(--dfp-success, #1ac972); }
      .v.warn { color: var(--dfp-warning, #e19900); }
      .v.bad { color: var(--dfp-danger, #ff7b72); }
      .note { color: var(--dfp-text-3, #8e9299); margin-block-start: 12px; }
    </style>
    <div class="panel">
      <div class="bar">
        <span class="title">DFP performance</span>
        <button title="Close" aria-label="Close">
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" fill="none"/>
          </svg>
        </button>
      </div>
      <div class="body"></div>
    </div>
  `;

  root.querySelector("button")!.addEventListener("click", () => host.remove());

  const attach = () => {
    document.body?.appendChild(host);
    render(root, getDiagnostics());
    // Cheap enough to keep live; the overlay is opt-in and dev-only.
    setInterval(() => render(root, getDiagnostics()), 1000);
  };

  if (document.body) attach();
  else document.addEventListener("DOMContentLoaded", attach, { once: true });
}
