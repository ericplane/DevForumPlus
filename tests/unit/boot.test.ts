import { bootstrap, type BootOutcome } from "../../src/discourse/boot";
import type { EmberInitializer, PluginApi } from "../../src/discourse/types";

/** The boot ladder, against a stand-in for Discourse's loader and app start. */

let pass = 0;
let fail = 0;
const check = (ok: boolean, label: string) => {
  ok ? pass++ : fail++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${label}`);
};
const eq = (got: unknown, want: unknown, label: string) =>
  check(got === want, `${label}  →  ${JSON.stringify(got)}`);

type Factory = () => unknown;
interface Entry {
  factory: Factory;
  exports?: unknown;
}
interface Page {
  win: Record<string, unknown> & { define?: (name: string, deps: string[], factory: Factory) => void };
  /** The registry the loader holds now, which `clear()` replaces. */
  entries: () => Record<string, Entry>;
  /** Fires DOMContentLoaded listeners. */
  parsed: () => void;
  /** Whether the app has an owner yet: what `withPluginApi` needs. */
  owner: boolean;
  api: PluginApi;
}

const globals = globalThis as unknown as { window: unknown; document: unknown };

function page(): Page {
  const listeners: (() => void)[] = [];
  const doc = {
    readyState: "loading",
    addEventListener: (type: string, fn: () => void) => {
      if (type === "DOMContentLoaded") listeners.push(fn);
    },
  };
  const state: Page = {
    win: {},
    entries: () => ({}),
    parsed: () => {
      doc.readyState = "interactive";
      for (const fn of listeners.splice(0)) fn();
    },
    owner: false,
    api: { marker: "the plugin api" } as unknown as PluginApi,
  };
  globals.window = state.win;
  globals.document = doc;
  return state;
}

/** The loader as Discourse's bundle sets it up, then every core module in one sync run.
 * `clears` is its `requirejs.clear()`; `layout` picks the names core's initializers use. */
function runBundle(p: Page, opts: { clears?: boolean; layout?: "2026" | "3.5" } = {}): void {
  const { clears = true, layout = "2026" } = opts;
  let registry: Record<string, Entry> = Object.create(null);
  p.entries = () => registry;

  const req = Object.assign(
    (name: string) => {
      const mod = registry[name];
      if (!mod) throw new Error(`Could not find module \`${name}\``);
      return (mod.exports ??= mod.factory());
    },
    { entries: registry, clear: () => {} },
  );
  p.win.requirejs = p.win.require = p.win.requireModule = req;
  // The assignment DFP's trap waits for; define writes to whichever registry is current.
  p.win.define = (name, _deps, factory) => {
    registry[name] = { factory };
  };
  req.clear = () => {
    req.entries = registry = Object.create(null);
  };
  if (clears) req.clear();

  const define = p.win.define;
  define("discourse/lib/plugin-api", [], () => ({
    withPluginApi: (_version: string, callback: (api: PluginApi) => void) => {
      // Discourse's own error while the app has no owner yet.
      if (!p.owner) throw new TypeError("Cannot read properties of undefined (reading 'lookup')");
      callback(p.api);
    },
  }));
  const core = (name: string, init: Omit<EmberInitializer, "initialize">) =>
    define(name, [], () => ({ default: { ...init, initialize() {} } }));
  if (layout === "2026") {
    core("discourse/initializers/discourse-bootstrap", { name: "discourse-bootstrap" });
    core("discourse/initializers/inject-discourse-objects", { name: "inject-discourse-objects", after: "discourse-bootstrap" });
    core("discourse/instance-initializers/inject-objects", { name: "inject-objects" });
    core("discourse/instance-initializers/post-decorations", { name: "post-decorations", after: "inject-objects" });
  } else {
    core("discourse/pre-initializers/discourse-bootstrap", { name: "discourse-bootstrap" });
    core("discourse/initializers/inject-objects", { name: "inject-objects" });
  }
}

/** Discourse's scan and Ember's run; returns the initializer names that ran, in order. */
function startApp(p: Page): string[] {
  const registry = p.entries();
  const req = p.win.require as (name: string) => { default: EmberInitializer };
  const kinds: Record<string, EmberInitializer[]> = { app: [], instance: [] };
  for (const name of Object.keys(registry)) {
    if (name.startsWith("discourse/initializers/")) kinds.app!.push(req(name).default);
    else if (name.startsWith("discourse/instance-initializers/")) kinds.instance!.push(req(name).default);
  }
  const ran: string[] = [];
  const run = (list: EmberInitializer[]) => {
    const byName = new Map(list.map((i) => [i.name, i]));
    const done = new Set<string>();
    const visit = (name: string) => {
      if (done.has(name)) return;
      done.add(name);
      // Ember's DAG keeps a vertex for every name an edge mentions, registered or not…
      const initializer = byName.get(name);
      for (const dep of [initializer?.after ?? []].flat()) visit(dep);
      // …and a production build calls it without asking whether it exists.
      (initializer as EmberInitializer).initialize();
      ran.push(name);
    };
    for (const i of list) visit(i.name);
  };
  run(kinds.app!);
  p.owner = true;
  run(kinds.instance!);
  return ran;
}

const tick = () => new Promise<void>((resolve) => queueMicrotask(resolve));
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const dfpEntries = (p: Page) => Object.keys(p.entries()).filter((name) => name.includes("dfp"));

async function main(): Promise<void> {
  console.log("── Discourse 2026: the loader wipes its registry, then defines core ─");
  {
    const p = page();
    const outcomes: BootOutcome[] = [];
    bootstrap({ onReady: (o) => outcomes.push(o), timeoutMs: 2000 });
    runBundle(p);
    eq(dfpEntries(p).join(" "), "", "nothing of ours in the registry while the bundle is still running");
    eq(Object.getOwnPropertyDescriptor(p.win, "define")?.get, undefined, "the trap is gone from window.define once it has fired");
    await tick();
    eq(dfpEntries(p).join(" "), "discourse/instance-initializers/dfp-boot", "one microtask later: filed as an instance initializer, after the wipe");
    let ran: string[] = [];
    let threw: unknown = null;
    try {
      ran = startApp(p);
    } catch (err) {
      threw = err;
    }
    eq(threw, null, "the forum boots: every edge names an initializer of its own kind");
    check(ran.indexOf("dfp-boot") > ran.indexOf("inject-objects"), `it runs after inject-objects  →  ${ran.join(" ")}`);
    eq(outcomes.length, 1, "onReady fires once");
    eq(outcomes[0]?.rung, "pre-boot", "on the pre-boot rung");
    eq(outcomes[0]?.api, p.api, "with the plugin API");
    eq(outcomes[0]?.pluginApiVersion, null, "and no version, which the 2026 module no longer exports");
    eq(outcomes[0]?.notes.join(" | "), "", "nothing to note");
    await wait(200);
    eq(outcomes.length, 1, "the post-boot poll stands down once the ladder has settled");
  }

  console.log("── The old filing, as it was, on the 2026 bundle ───────────────────");
  {
    /* Both names defined from inside the assignment, which the wipe erases. */
    const p = page();
    let stored: Page["win"]["define"];
    Object.defineProperty(p.win, "define", {
      configurable: true,
      get: () => stored,
      set(value: NonNullable<Page["win"]["define"]>) {
        stored = value;
        for (const name of ["discourse/pre-initializers/dfp-boot", "discourse/initializers/dfp-boot"]) {
          value(name, [], () => ({ default: { name: "dfp-boot", after: "inject-objects", initialize() {} } }));
        }
      },
    });
    runBundle(p);
    eq(dfpEntries(p).join(" "), "", "defined at the assignment: wiped by requirejs.clear()");

    const q = page();
    runBundle(q, { clears: false });
    q.win.define!("discourse/initializers/dfp-boot", [], () => ({ default: { name: "dfp-boot", after: "inject-objects", initialize() {} } }));
    let threw = false;
    try {
      startApp(q);
    } catch {
      threw = true;
    }
    check(threw, "and had it survived, an application initializer ordered after an instance one takes the forum's boot down");
  }

  console.log("── A registry that is not the shape this was written for ───────────");
  {
    const p = page();
    const outcomes: BootOutcome[] = [];
    bootstrap({ onReady: (o) => outcomes.push(o), timeoutMs: 2000 });
    runBundle(p, { layout: "3.5" });
    await tick();
    eq(dfpEntries(p).join(" "), "", "no instance-initializers/inject-objects: nothing is defined");
    p.parsed();
    eq(dfpEntries(p).join(" "), "", "still nothing after the document has parsed");
    await wait(200);
    eq(outcomes.length, 0, "and no app yet, so nothing has settled");
    p.owner = true;
    await wait(200);
    eq(outcomes[0]?.rung, "post-boot", "the app comes up: rung 2 takes it");
    eq(outcomes[0]?.api, p.api, "with the plugin API");
    const notes = outcomes[0]?.notes ?? [];
    check(notes.includes("no discourse/instance-initializers/inject-objects in the module registry"), "the missing marker is on record");
    eq(notes.filter((n) => n.startsWith("withPluginApi threw on post-boot")).length, 1, "two failed polls, one note");
    eq(notes[notes.length - 1], "pre-boot hook did not fire; recovered post-boot", "and the recovery says so");
  }

  console.log("── Modules defined by a later script than the loader's ─────────────");
  {
    const p = page();
    const outcomes: BootOutcome[] = [];
    bootstrap({ onReady: (o) => outcomes.push(o), timeoutMs: 2000 });
    // The loader alone, as its own script: the registry is empty when the microtask looks.
    const registry: Record<string, Entry> = Object.create(null);
    p.entries = () => registry;
    const req = Object.assign((name: string) => (registry[name]!.exports ??= registry[name]!.factory()), { entries: registry });
    p.win.requirejs = p.win.require = req;
    p.win.define = (name, _deps, factory) => {
      registry[name] = { factory };
    };
    await tick();
    eq(dfpEntries(p).join(" "), "", "an empty registry: not filed yet");
    p.win.define("discourse/lib/plugin-api", [], () => ({ withPluginApi: (_v: string, cb: (api: PluginApi) => void) => cb(p.api) }));
    p.win.define("discourse/instance-initializers/inject-objects", [], () => ({ default: { name: "inject-objects", initialize() {} } }));
    p.parsed();
    eq(dfpEntries(p).join(" "), "discourse/instance-initializers/dfp-boot", "filed at DOMContentLoaded, once the modules are there");
    startApp(p);
    eq(outcomes[0]?.rung, "pre-boot", "and it boots on rung 1");
  }

  console.log("── Injected after the loader ────────────────────────────────────────");
  {
    const p = page();
    runBundle(p);
    const outcomes: BootOutcome[] = [];
    bootstrap({ onReady: (o) => outcomes.push(o), timeoutMs: 2000 });
    eq(dfpEntries(p).join(" "), "discourse/instance-initializers/dfp-boot", "define already there: filed at once, no trap");
    startApp(p);
    eq(outcomes[0]?.rung, "pre-boot", "the app had not started: rung 1");
  }

  console.log("── No plugin API at all ─────────────────────────────────────────────");
  {
    const p = page();
    const outcomes: BootOutcome[] = [];
    bootstrap({ onReady: (o) => outcomes.push(o), timeoutMs: 250 });
    await wait(400);
    eq(outcomes.length, 1, "the ladder gives up once");
    eq(outcomes[0]?.rung, "css-only", "on the CSS-only rung");
    eq(outcomes[0]?.api, null, "with no api");
    eq(outcomes[0]?.notes.join(" | "), "no plugin API after 250ms", "and says how long it waited");
    eq(Object.keys(p.win).join(" "), "define", "leaving only its trap on the window");
  }

  console.log("");
  if (fail > 0) {
    console.log(`FAILED: ${fail} of ${pass + fail} checks`);
    process.exit(1);
  }
  console.log(`ALL PASS (${pass}/${pass} checks)`);
}

void main();
