import { measure } from "./perf";
import type { ModuleId } from "./settings-schema";

export type ModuleStatus =
  | "installed"
  | "disabled-by-user"
  | "auto-disabled"
  | "failed"
  | "unavailable";

export interface ModuleRecord {
  id: ModuleId;
  status: ModuleStatus;
  /** Cost of install() in ms; near zero by design, so nothing grades on it. */
  installMs: number;
  /** Main-thread ms charged to the module this route, filled by `snapshot()`. */
  workMs: number;
  /** Compare with budgetWorkMs when present, or the whole-route workMs otherwise. */
  budgetMs: number;
  /** Optional rolling window; workMs remains the whole-route diagnostic total. */
  budgetWindowMs?: number;
  budgetWorkMs?: number;
  /** Consecutive routes over budget, mirroring the persisted counter. */
  strikes: number;
  error?: string;
}

export interface DfpModule {
  id: ModuleId;
  /** Main-thread ms per route (or per budgetWindowMs); three routes over it disable the module.
   * Keep it loose: a strike costs the user a feature. */
  budgetMs: number;
  /** Grade bursts of work instead of accumulating an entire long reading visit. */
  budgetWindowMs?: number;
  /** False when the module can't run here; it reports `unavailable`, not an error. */
  isAvailable?: () => boolean;
  install: () => void;
}

export interface RegistryOptions {
  /** Persisted strike counts, supplied by the isolated world at boot. */
  strikes: Partial<Record<ModuleId, number>>;
  /** True if the user has explicitly switched the module off. */
  isEnabled: (id: ModuleId) => boolean;
  /** Fired when a module goes over budget, so the strike can be persisted. */
  onStrike: (id: ModuleId, workMs: number, windowMs?: number) => void;
  /** Called at route end for a module with strikes that stayed under budget. */
  onClearStrike?: (id: ModuleId) => void;
  /** Fired on any status change; `snapshot()` has the live work and strikes. */
  onRecord?: (record: ModuleRecord) => void;
}

const STRIKES_TO_DISABLE = 3;

// ── Work accounting ─────────────────────────────────────────────────────────
// Module-level so decorate.ts and dom-watch.ts can charge time without a registry.

/** Set only while a module's `install()` is on the stack. */
let installing: ModuleId | null = null;

/** ms of main-thread time charged to each module during the current route. */
const spent = new Map<ModuleId, number>();
const budgets = new Map<ModuleId, number>();
interface WorkWindow {
  span: number;
  samples: Array<{ at: number; ms: number }>;
  head: number;
  total: number;
  peak: number;
}
const windows = new Map<ModuleId, WorkWindow>();
/** One strike per route: a module over budget stays over budget until the route ends. */
const struck = new Set<ModuleId>();
// Set by the registry instance.
let report: ((id: ModuleId, ms: number) => void) | null = null;
let routeEnd: (() => void) | null = null;

/** Read it at registration time; it is null once install() returns. */
export function installingModule(): ModuleId | null {
  return installing;
}

/** Charge `ms` to a module, striking once if that takes it over budget. */
export function charge(id: string | null, ms: number): void {
  if (id === null || !Number.isFinite(ms) || ms < 0) return;
  const key = id as ModuleId;
  const total = (spent.get(key) ?? 0) + ms;
  spent.set(key, total);

  let graded = total;
  const window = windows.get(key);
  if (window) {
    const at = performance.now();
    while (window.head < window.samples.length && window.samples[window.head]!.at <= at - window.span) {
      window.total -= window.samples[window.head++]!.ms;
    }
    if (window.head > 64 && window.head * 2 > window.samples.length) {
      window.samples = window.samples.slice(window.head);
      window.head = 0;
    }
    window.samples.push({ at, ms });
    window.total = Math.max(0, window.total) + ms;
    window.peak = Math.max(window.peak, window.total);
    graded = window.total;
  }

  const budget = budgets.get(key);
  if (budget === undefined || struck.has(key) || graded <= budget) return;
  struck.add(key);
  report?.(key, graded);
}

/** Each module's cost this route, for diagnostics. */
export function moduleWork(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [id, ms] of spent) out[id] = Math.round(ms * 10) / 10;
  return out;
}

/** Ends a route: settles strikes, runs `onClosed` while the totals remain, then zeroes them. */
export function resetRouteWork(onClosed?: () => void): void {
  routeEnd?.();
  try {
    onClosed?.();
  } finally {
    spent.clear();
    struck.clear();
    for (const window of windows.values()) {
      window.samples = [];
      window.head = window.total = window.peak = 0;
    }
  }
}

/** Module lifecycle: a broken or slow feature turns itself off instead of hurting the forum. */
export class ModuleRegistry {
  private readonly records = new Map<ModuleId, ModuleRecord>();

  constructor(private readonly opts: RegistryOptions) {
    report =(id, ms) => this.strike(id, ms);
    routeEnd = () => this.endRoute();
  }

  install(mod: DfpModule): void {
    const strikes = this.opts.strikes[mod.id] ?? 0;
    const base = { id: mod.id, installMs: 0, workMs: 0, budgetMs: mod.budgetMs, strikes };
    const windowMs = mod.budgetWindowMs;

    if (!this.opts.isEnabled(mod.id)) {
      this.record({ ...base, status: "disabled-by-user" });
      return;
    }

    if (strikes >= STRIKES_TO_DISABLE) {
      this.record({ ...base, status: "auto-disabled" });
      return;
    }

    try {
      if (mod.isAvailable && !mod.isAvailable()) {
        this.record({ ...base, status: "unavailable" });
        return;
      }
    } catch (err) {
      this.record({ ...base, status: "unavailable", error: describe(err) });
      return;
    }

    try {
      budgets.set(mod.id, mod.budgetMs);
      windows.delete(mod.id);
      if (windowMs && Number.isFinite(windowMs) && windowMs > 0) {
        windows.set(mod.id, { span: windowMs, samples: [], head: 0, total: 0, peak: 0 });
      }

      installing = mod.id;
      const { ms } = measure(`install:${mod.id}`, mod.install);
      installing = null;

      // Strikes clear only in endRoute(), after a clean route, never at install.
      this.record({ ...base, status: "installed", installMs: ms });
    } catch (err) {
      installing = null;
      // A throwing module is off for this page load; the error never reaches Discourse.
      this.record({ ...base, status: "failed", error: describe(err) });
    }
  }

  private strike(id: ModuleId, ms: number): void {
    // Count first, so a snapshot taken inside onStrike has the new count.
    const rec = this.records.get(id);
    if (rec) rec.strikes += 1;
    this.opts.onStrike(id, ms, windows.get(id)?.span);
  }

  private endRoute(): void {
    for (const rec of this.records.values()) {
      // Only a module that ran can earn a clear; an auto-disabled one was never measured.
      if (rec.status !== "installed" || rec.strikes === 0 || struck.has(rec.id)) continue;
      rec.strikes = 0;
      this.opts.onClearStrike?.(rec.id);
    }
  }

  private record(record: ModuleRecord): void {
    this.records.set(record.id, record);
    this.opts.onRecord?.(record);
  }

  /** The live picture: status and strikes as recorded, work as charged so far this route. */
  snapshot(): ModuleRecord[] {
    return [...this.records.values()].map((rec) => ({
      ...rec,
      workMs: Math.round((spent.get(rec.id) ?? 0) * 10) / 10,
      ...(rec.status === "installed" && windows.has(rec.id) ? {
        budgetWindowMs: windows.get(rec.id)!.span,
        budgetWorkMs: Math.round(windows.get(rec.id)!.peak * 10) / 10,
      } : {}),
    }));
  }
}

function describe(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message}`;
  return String(err).slice(0, 300);
}
