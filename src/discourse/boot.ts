import type { BootRung } from "../core/bridge/protocol";
import type {
  AmdDefine,
  AmdRequire,
  EmberInitializer,
  PluginApi,
  PluginApiModule,
} from "./types";

const PLUGIN_API_MODULE = "discourse/lib/plugin-api";
const REQUIRED_API_VERSION = "2.1.1";

// An instance initializer, ordered after the one that wires Discourse's objects.
// Filed only if the marker exists: an `after` that names nothing breaks the forum's own boot.
const INITIALIZER_AFTER = "inject-objects";
const INITIALIZER_MODULE = "discourse/instance-initializers/dfp-boot";
const INITIALIZER_MARKER = `discourse/instance-initializers/${INITIALIZER_AFTER}`;

export interface BootOutcome {
  rung: BootRung;
  api: PluginApi | null;
  pluginApiVersion: string | null;
  bootMs: number;
  notes: string[];
}

export interface BootOptions {
  /** Called exactly once, as soon as a usable plugin API exists. */
  onReady: (outcome: BootOutcome) => void;
  /** How long to keep trying before declaring CSS-only mode. */
  timeoutMs?: number;
}

/** Gets the plugin API. Rung 1, an initializer before boot, catches the first render; rung 2
 * polls after boot and misses only the first paint; rung 3 is CSS only. */
export function bootstrap(opts: BootOptions): void {
  const t0 = performance.now();
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const notes: string[] = [];
  // Skips repeats: the 150ms poll fails the same way until the app is up.
  const note = (text: string) => {
    if (notes[notes.length - 1] !== text) notes.push(text);
  };

  let settled = false;
  const settle = (rung: BootRung, api: PluginApi | null, version: string | null) => {
    if (settled) return;
    settled = true;
    clearInterval(poll);
    clearTimeout(giveUp);
    opts.onReady({
      rung,
      api,
      pluginApiVersion: version,
      bootMs: performance.now() - t0,
      notes,
    });
  };

  const enter = (rung: Exclude<BootRung, "css-only">): boolean => {
    const mod = readPluginApiModule();
    if (!mod) return false;
    let entered = false;
    try {
      mod.withPluginApi(REQUIRED_API_VERSION, (api) => {
        entered = true;
        settle(rung, api, mod.PLUGIN_API_VERSION ?? null);
      });
    } catch (err) {
      note(`withPluginApi threw on ${rung}: ${describe(err)}`);
      return false;
    }
    if (!entered) note(`withPluginApi callback never fired on ${rung}`);
    return entered;
  };

  // ── Rung 1 ────────────────────────────────────────────────────────────────
  const initializer: EmberInitializer = {
    name: "dfp-boot",
    // After Discourse wires its objects, before the first render.
    after: INITIALIZER_AFTER,
    initialize() {
      if (!enter("pre-boot")) {
        note("pre-boot initializer ran but the plugin API was not ready");
      }
    },
  };

  let filed = false;
  /** Files the initializer, if the registry is the shape it was written for. */
  const file = (define: AmdDefine): boolean => {
    if (filed || settled) return true;
    const entries = (window.require as AmdRequire | undefined)?.entries;
    if (!entries || !(INITIALIZER_MARKER in entries)) return false;
    try {
      define(INITIALIZER_MODULE, [], () => ({ default: initializer }));
      filed = true;
    } catch (err) {
      note(`define(${INITIALIZER_MODULE}) failed: ${describe(err)}`);
    }
    return filed;
  };

  whenDefined((define, fresh) => {
    const attempt = () => {
      if (file(define)) return;
      // Try again after parsing, for a build that defines modules in a later script.
      const late = () => {
        if (!file(define) && !settled) note(`no ${INITIALIZER_MARKER} in the module registry`);
      };
      if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", late, { capture: true, once: true });
      } else {
        late();
      }
    };
    // Fresh from the trap: wait out the loader's own `requirejs.clear()`.
    if (fresh) queueMicrotask(attempt);
    else attempt();
  }, notes);

  // ── Rung 2 ────────────────────────────────────────────────────────────────
  // Polls rather than trusting rung 1, so a silent failure self-heals.
  const poll = setInterval(() => {
    if (settled) return;
    if (enter("post-boot")) {
      note("pre-boot hook did not fire; recovered post-boot");
    }
  }, 150);

  // ── Rung 3 ────────────────────────────────────────────────────────────────
  const giveUp = setTimeout(() => {
    note(`no plugin API after ${timeoutMs}ms`);
    settle("css-only", null, null);
  }, timeoutMs);
}

function readPluginApiModule(): PluginApiModule | null {
  const req = window.require as AmdRequire | undefined;
  if (typeof req !== "function") return null;
  try {
    const mod = req(PLUGIN_API_MODULE) as PluginApiModule | undefined;
    return mod && typeof mod.withPluginApi === "function" ? mod : null;
  } catch {
    // Not registered yet; normal early in boot.
    return null;
  }
}

/** Calls `fn` with AMD `define` once it exists; `fresh` means the loader is still mid-script. */
function whenDefined(fn: (define: AmdDefine, fresh: boolean) => void, notes: string[]): void {
  const existing = window.define;
  if (typeof existing === "function") {
    fn(existing, false);
    return;
  }

  try {
    let stored: AmdDefine | undefined;
    Object.defineProperty(window, "define", {
      configurable: true,
      enumerable: true,
      get: () => stored,
      set(value: AmdDefine) {
        stored = value;
        // Remove the trap first, so it's gone even if `fn` throws.
        Object.defineProperty(window, "define", {
          value,
          writable: true,
          configurable: true,
          enumerable: true,
        });
        if (typeof value === "function") {
          try {
            fn(value, true);
          } catch (err) {
            notes.push(`define trap callback failed: ${describe(err)}`);
          }
        }
      },
    });
  } catch (err) {
    // Some other extension may have already made `define` non-configurable.
    notes.push(`could not trap window.define: ${describe(err)}`);
  }
}

function describe(err: unknown): string {
  return err instanceof Error ? `${err.name}: ${err.message}` : String(err).slice(0, 200);
}
