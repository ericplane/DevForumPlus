/** The ISOLATED bridge's request handler, via a real MessageChannel and a chrome stub.
 * diag:push must reach the handler before storage; strike writes must not lose updates. */

import type { Diagnostics, Response } from "../../src/core/bridge/protocol";
import { createStrikeWriter } from "../../src/core/strike-writer";

let pass = 0;
let fail = 0;
const check = (ok: boolean, label: string) => {
  ok ? pass++ : fail++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${label}`);
};

// ── Stubs ───────────────────────────────────────────────────────────────────

type Store = Record<string, unknown>;

interface AreaOptions {
  /** Every call throws, the way storage.session does from a Firefox content script. */
  unavailable?: boolean;
  /** Yield between calls, so two handlers can genuinely interleave. */
  slow?: boolean;
}

/* One log for every storage area and the handler, so a test can see which ran first. */
const timeline: string[] = [];

function area(name: string, opts: AreaOptions = {}) {
  const data: Store = {};
  const tick = () => new Promise<void>((r) => setTimeout(r, 0));
  return {
    data,
    async get(key: string | string[]): Promise<Store> {
      if (opts.unavailable) throw new Error("storage area unavailable");
      if (opts.slow) await tick();
      return Object.fromEntries((Array.isArray(key) ? key : [key]).filter((k) => k in data).map((k) => [k, data[k]]));
    },
    async set(items: Store): Promise<void> {
      timeline.push(`${name}.set:${Object.keys(items).join(",")}`);
      if (opts.unavailable) throw new Error("storage area unavailable");
      if (opts.slow) await tick();
      Object.assign(data, items);
    },
    async remove(key: string | string[]): Promise<void> {
      if (opts.unavailable) throw new Error("storage area unavailable");
      for (const k of Array.isArray(key) ? key : [key]) delete data[k];
    },
  };
}

let session = area("session");
let local = area("local");
let offered: MessagePort | null = null;
// The worker's one strike queue; the adapter reads whichever `local` is current.
const workerWrite = createStrikeWriter({
  get: keys => local.get(keys), set: items => local.set(items), remove: keys => local.remove(keys),
}, () => "1.4.0");
const runtimeMessages: unknown[] = [];

const g = globalThis as Record<string, unknown>;
g["chrome"] = {
  runtime: {
    getManifest: () => ({ version: "1.4.0" }),
    sendMessage(message: unknown) { runtimeMessages.push(message); return workerWrite(message); },
  },
  storage: {
    get session() {
      return session;
    },
    get local() {
      return local;
    },
    onChanged: { addListener() {}, removeListener() {} },
  },
};
/** Every port offered, in order, and the newest bridge's window listener. */
const offers: MessagePort[] = [];
let windowListener: ((event: unknown) => void) | null = null;
g["window"] = {
  location: { origin: "https://devforum.roblox.com" },
  addEventListener(type: string, fn: (event: unknown) => void) {
    if (type === "message") windowListener = fn;
  },
  postMessage(_msg: unknown, _origin: string, transfer?: MessagePort[]) {
    offered = transfer?.[0] ?? null;
    if (offered) offers.push(offered);
  },
};

/* Imported after the stubs: the constructor reads `window` and `chrome` at once. */
const { IsolatedBridge, MAX_OFFERS, readDiagnostics, readStrikeDetails, readStrikes, clearStrikes } = await import("../../src/core/bridge/isolated");

const diagnostics: Diagnostics = {
  rung: "pre-boot",
  pluginApiVersion: "2.1.1",
  bootMs: 40,
  modules: [
    { id: "code-intel", status: "installed", installMs: 0.1, workMs: 7.2, budgetMs: 100, strikes: 0 },
  ],
  notes: [],
};

/** A bridge whose MAIN-side port we hold; its handler logs to `timeline`. */
function bridge() {
  offered = null;
  timeline.length = 0;
  const instance = new IsolatedBridge({
    onDiagnostics: () => timeline.push("handler"),
  });
  const port = offered as MessagePort | null;
  if (!port) throw new Error("the bridge offered no port");
  port.start();
  let nextId = 1;
  const send = (req: Record<string, unknown>): Promise<Response> =>
    new Promise((resolve) => {
      const id = nextId++;
      const onMessage = (ev: MessageEvent) => {
        const res = ev.data as Response;
        if (res.id !== id) return;
        port.removeEventListener("message", onMessage as EventListener);
        resolve(res);
      };
      port.addEventListener("message", onMessage as EventListener);
      port.postMessage({ ...req, id });
    });
  /** The next unsolicited message MAIN's end would see, by verb. */
  const nextPush = (t: string): Promise<Record<string, unknown>> =>
    new Promise((resolve) => {
      const onMessage = (ev: MessageEvent) => {
        const msg = ev.data as Record<string, unknown>;
        if (msg["t"] !== t) return;
        port.removeEventListener("message", onMessage as EventListener);
        resolve(msg);
      };
      port.addEventListener("message", onMessage as EventListener);
    });
  return { send, port, instance, nextPush };
}

console.log("── diag:push reaches the handler even when storage.session throws ────");

{
  session = area("session", { unavailable: true });
  local = area("local");
  const b = bridge();
  const res = await b.send({ t: "diag:push", diagnostics });

  check(timeline.includes("handler"), "the handler ran");
  check(res.ok, "the reply is ok:true — a storage failure is not a request failure");
  check(
    timeline[0] === "handler" && timeline.length === 3,
    `the handler ran BEFORE storage was touched (${timeline.join(" → ")})`,
  );
  const stored = local.data["diagnostics"] as { at?: unknown; diagnostics?: unknown } | undefined;
  check(typeof stored?.at === "number", "the local fallback is timestamped");
  check(
    JSON.stringify(stored?.diagnostics) === JSON.stringify(diagnostics),
    "the local fallback holds the diagnostics that were pushed",
  );
  b.port.close();
}

{
  session = area("session");
  local = area("local");
  const b = bridge();
  const res = await b.send({ t: "diag:push", diagnostics });
  check(res.ok && timeline[0] === "handler", "with session available the handler still runs first");
  check(session.data["diagnostics"] !== undefined, "…and session is the home");
  check(!timeline.some((e) => e.startsWith("local.")), "…and local is not written at all");
  b.port.close();
}

{
  session = area("session", { unavailable: true });
  local = area("local", { unavailable: true });
  const b = bridge();
  const res = await b.send({ t: "diag:push", diagnostics });
  check(res.ok && timeline.includes("handler"), "with no storage at all the in-page handler is still served");
  b.port.close();
}

console.log("\n── readDiagnostics: session first, then a local entry that is not stale ──");

{
  session = area("session", { unavailable: true });
  local = area("local");
  local.data["diagnostics"] = { at: Date.now() - 60_000, diagnostics };
  const d = await readDiagnostics();
  check(d !== null && d.rung === "pre-boot", "a minute-old local entry is served when session is unreachable");

  local.data["diagnostics"] = { at: Date.now() - 11 * 60_000, diagnostics };
  check((await readDiagnostics()) === null, "an eleven-minute-old local entry is not");

  local.data["diagnostics"] = { at: Date.now(), diagnostics: { ...diagnostics, modules: [{ id: "code-intel" }] } };
  check((await readDiagnostics()) === null, "a local entry of an older shape is not");

  session = area("session");
  session.data["diagnostics"] = { ...diagnostics, rung: "post-boot" };
  local.data["diagnostics"] = { at: Date.now(), diagnostics };
  const fromSession = await readDiagnostics();
  check(fromSession?.rung === "post-boot", "session wins over local when both are readable");
}

console.log("\n── strike writes are serialised ──────────────────────────────────────");

{
  session = area("session");
  local = area("local", { slow: true });
  const b = bridge();
  // Both in flight at once, as two watchers striking in one frame would be.
  const [r1, r2] = await Promise.all([
    b.send({ t: "strikes:bump", module: "code-intel", ms: 60 }),
    b.send({ t: "strikes:bump", module: "code-intel", ms: 61 }),
  ]);
  const strikes = local.data["moduleStrikes"] as Record<string, number>;
  check(r1.ok && r2.ok, "both bumps are acknowledged");
  check(strikes["code-intel"] === 2, "two concurrent bumps count two, not one");
  check(runtimeMessages.some(message => (message as { type?: string }).type === "dfp:strikes"), "performance mutations reach the central worker");
  const detail = (await readStrikeDetails())["code-intel"];
  check(detail?.version === "1.4.0" && detail.ms === 61 && detail.at <= Date.now(), "latest slow run retains its time, measurement and extension version");

  const [r3, r4] = await Promise.all([
    b.send({ t: "strikes:bump", module: "facepile", ms: 20 }),
    b.send({ t: "strikes:clear", module: "facepile" }),
  ]);
  const after = local.data["moduleStrikes"] as Record<string, number>;
  check(r3.ok && r4.ok, "a bump and a clear in flight together are both acknowledged");
  check(after["facepile"] === undefined, "…and the clear, sent second, is what stands");
  check(after["code-intel"] === 2, "…without disturbing another module's count");
  b.port.close();
}

console.log("\n── per-feature recovery preserves other features and user data ──────");
{
  local = area("local");
  const b = bridge();
  await b.send({ t: "strikes:bump", module: "code-intel", ms: 260, windowMs: 1000 });
  await b.send({ t: "strikes:bump", module: "facepile", ms: 20 });
  local.data["drafts"] = { body: "keep this" };
  check((await readStrikeDetails())["code-intel"]?.windowMs === 1000, "burst measurement keeps its time window");
  await clearStrikes("code-intel");
  check((await readStrikes())["code-intel"] === undefined, "retry clears the selected feature");
  check((await readStrikeDetails())["code-intel"] === undefined, "retry clears its old explanation too");
  check((await readStrikes()).facepile === 1 && (await readStrikeDetails()).facepile?.ms === 20, "retry preserves another feature's warning and details");
  check(JSON.stringify(local.data["drafts"]) === '{"body":"keep this"}', "retry does not touch user data");
  await clearStrikes();
  check(Object.keys(await readStrikes()).length === 0 && Object.keys(await readStrikeDetails()).length === 0, "reset all clears both performance records");
  local.data["moduleStrikes"] = { "code-intel": 3, fake: 4, facepile: -1, "op-pin": Infinity };
  check((await readStrikes())["code-intel"] === 3 && Object.keys(await readStrikes()).length === 1, "legacy numeric strikes remain readable; unknown and invalid counters are ignored");
  local.data["moduleStrikeDetails"] = { "code-intel": { at: Date.now() + 10_000, ms: 260, version: "1.3.0" } };
  check(Object.keys(await readStrikeDetails()).length === 0, "malformed or future details cannot become a misleading explanation");
  local = area("local", { unavailable: true });
  let rejected = false;
  try { await clearStrikes("code-intel"); } catch { rejected = true; }
  check(rejected, "failed storage makes retry report failure instead of pretending to recover");
  b.port.close();
}

/* A sent port proves no listener, so route() declines until MAIN has sent a request. */
console.log("\n── route(): declined until MAIN has spoken, then a push ──────────────");

{
  session = area("session");
  local = area("local");
  const b = bridge();
  let heard = 0;
  b.port.addEventListener("message", ((ev: MessageEvent) => {
    if ((ev.data as { t?: unknown }).t === "nav:route") heard++;
  }) as EventListener);

  check(b.instance.route("/latest") === false, "before any request, route() declines");
  await new Promise((r) => setTimeout(r, 0));
  check(heard === 0, "…and nothing was sent");

  await b.send({ t: "strikes:get" });
  const push = b.nextPush("nav:route");
  check(b.instance.route("/t/some-slug/4301387") === true, "after a request, route() sends");
  const msg = await push;
  check(msg["href"] === "/t/some-slug/4301387", `…and the push carries the path (${JSON.stringify(msg)})`);

  check(b.instance.route("https://evil.example/") === false, "an absolute URL is refused at the sender");
  check(b.instance.route("//evil.example") === false, "…so is a protocol-relative one");
  await new Promise((r) => setTimeout(r, 0));
  check(heard === 1, "…and neither reached the port");
  b.port.close();
}

console.log("── a MAIN that loads after the first offer still connects ───────────");

{
  session = area("session");
  local = area("local");
  offers.length = 0;
  const instance = new IsolatedBridge();
  const announce = () =>
    windowListener?.({ source: g["window"], origin: "https://devforum.roblox.com", data: { type: "__dfp_main_ready__" } });
  check(offers.length === 1, "the bridge offers a port at once");

  // Nobody took that port: MAIN had not loaded. Now it loads and announces itself.
  announce();
  check(offers.length === 2, "MAIN_READY brings a fresh port on a new channel");
  const port = offers[1]!;
  port.start();
  const reply = new Promise<Response>((resolve) => {
    port.addEventListener("message", ((ev: MessageEvent) => resolve(ev.data as Response)) as EventListener, { once: true });
  });
  port.postMessage({ t: "strikes:get", id: 1 });
  const res = await reply;
  check(res.id === 1 && res.ok === true, `the request is answered on the port MAIN took (${JSON.stringify(res)})`);

  const pushed = new Promise<Record<string, unknown>>((resolve) => {
    port.addEventListener("message", ((ev: MessageEvent) => resolve(ev.data as Record<string, unknown>)) as EventListener, { once: true });
  });
  check(instance.route("/latest") === true, "route() works over the second port");
  check((await pushed)["href"] === "/latest", "…and the push reaches it");

  announce();
  check(offers.length === 2, "once MAIN is connected, MAIN_READY offers nothing more");
  for (const p of offers) p.close();
}

{
  offers.length = 0;
  new IsolatedBridge();
  for (let i = 0; i < 10; i++) {
    windowListener?.({ source: g["window"], origin: "https://devforum.roblox.com", data: { type: "__dfp_main_ready__" } });
  }
  check(offers.length === MAX_OFFERS, `offers stop at ${MAX_OFFERS}, since the page can post MAIN_READY too (${offers.length})`);
  windowListener?.({ source: {}, origin: "https://devforum.roblox.com", data: { type: "__dfp_main_ready__" } });
  check(offers.length === MAX_OFFERS, "…and a message from another window is ignored");
  for (const p of offers) p.close();
}

console.log(`\n${fail === 0 ? "ALL PASS" : fail + " FAILING"} (${pass}/${pass + fail} checks)`);
process.exit(fail === 0 ? 0 : 1);
