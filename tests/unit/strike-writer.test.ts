import { build } from "esbuild";
import { createContext, runInContext } from "node:vm";
import { isStrikeWrite } from "../../src/core/strike-writer";

let pass = 0;
let fail = 0;
const check = (ok: boolean, label: string) => {
  ok ? pass++ : fail++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${label}`);
};
const eq = (got: unknown, want: unknown, label: string) => check(got === want, `${label} → ${JSON.stringify(got)}`);
type Store = Record<string, unknown>;
type Listener = (message: unknown, sender: { id?: string }, respond: (value: unknown) => void) => unknown;
let data: Store = {};
let readFailure = false;
let writeFailure = false;
let writes = 0;
let reads = 0;
const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const local = {
  async get(keys: string | string[]) {
    reads++;
    if (readFailure) throw new Error("Storage read failed");
    // Snapshot before yielding, so racing writers would see the same stale map.
    const result = structuredClone(Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(key => [key, data[key]])));
    await tick();
    return result;
  },
  async set(items: Store) {
    if (writeFailure) throw new Error("Storage write failed");
    await tick();
    writes++;
    Object.assign(data, structuredClone(items));
  },
  async remove(keys: string[]) {
    if (writeFailure) throw new Error("Storage remove failed");
    await tick();
    writes++;
    for (const key of keys) delete data[key];
  },
};
const listeners: Listener[] = [];
const installed: ((details: { reason: string }) => Promise<void>)[] = [];
const runtimeId = "dfp-test-extension";
const chrome = {
  runtime: {
    id: runtimeId, getManifest: () => ({ version: "1.4.0" }),
    onMessage: { addListener(listener: Listener) { listeners.push(listener); } },
    onInstalled: { addListener(listener: (details: { reason: string }) => Promise<void>) { installed.push(listener); } },
    openOptionsPage: async () => {},
  },
  storage: {
    local, session: { setAccessLevel: async () => {} },
    sync: { get: async () => ({}), set: async () => {} },
    onChanged: { addListener() {} },
  },
  declarativeNetRequest: { updateEnabledRulesets: async () => {} },
};
Object.assign(globalThis, { chrome, defineBackground: (start: () => void) => start() });
await import("../../src/entrypoints/background");
const send = (message: unknown, sender: { id?: string } = { id: runtimeId }): Promise<any> =>
  new Promise(resolve => {
    let pending = false;
    for (const listener of listeners) if (listener(message, sender, resolve) === true) pending = true;
    if (!pending) resolve(undefined);
  });

// isolated.ts loaded twice with separate state; only the runtime channel is shared.
const bundle = await build({ entryPoints: ["src/core/bridge/isolated.ts"], bundle: true, write: false, format: "iife", globalName: "Client", platform: "browser" });
let transport: "ok" | "unavailable" | "empty" = "ok";
const forwarded: unknown[] = [];
const client = () => {
  const context = createContext({ chrome: {
    runtime: { async sendMessage(message: unknown) {
      forwarded.push(message);
      if (transport === "unavailable") throw new Error("Worker unavailable");
      if (transport === "empty") return undefined;
      return send(structuredClone(message));
    } },
    storage: { local },
  } });
  runInContext(bundle.outputFiles[0]!.text, context);
  return runInContext("Client", context) as { clearStrikes(module?: string): Promise<void>; readStrikes(): Promise<Record<string, number>>; readStrikeDetails(): Promise<Record<string, unknown>> };
};
const options = client();
const forum = client();
const seed = () => {
  data = {
    moduleStrikes: { "code-intel": 3, facepile: 2 },
    moduleStrikeDetails: {
      "code-intel": { at: Date.now() - 1000, ms: 260, version: "1.3.0", windowMs: 1000 },
      facepile: { at: Date.now() - 1000, ms: 80, version: "1.3.0" },
    },
    drafts: { body: "Keep this draft" },
  };
};

console.log("── independent Options and forum clients share one writer ─────");
seed();
await Promise.all([options.clearStrikes("code-intel"), forum.clearStrikes("facepile")]);
eq(JSON.stringify(data.moduleStrikes), "{}", "concurrent per-feature clears cannot restore another paused feature");
eq(JSON.stringify(data.moduleStrikeDetails), "{}", "matching explanation maps also retain both clears");
eq(JSON.stringify(data.drafts), '{"body":"Keep this draft"}', "performance updates leave unrelated user data intact");
eq(forwarded.length, 2, "both independent clients write through the runtime channel");
check(forwarded.every(message => (message as { type: string }).type === "dfp:strikes"), "clients use the validated worker contract");

seed();
const bump = (module: string, ms = 60) => ({ type: "dfp:strikes", action: "bump", module, ms, windowMs: 1000 });
const [first, second] = await Promise.all([send(bump("code-intel")), send(bump("code-intel", 61))]);
check(first.ok && second.ok, "independent concurrent bumps are acknowledged");
eq((data.moduleStrikes as Record<string, number>)["code-intel"], 5, "concurrent bumps both increment the existing legacy count");
const detail = (data.moduleStrikeDetails as Record<string, { ms: number; version: string; windowMs: number }>)["code-intel"]!;
eq(detail.ms, 61, "the later serialized bump retains its measurement");
eq(detail.version, "1.4.0", "worker records its own extension version");
eq(detail.windowMs, 1000, "burst duration survives the runtime contract");
await Promise.all([send(bump("facepile")), options.clearStrikes("facepile")]);
check(!("facepile" in (data.moduleStrikes as Store)), "clear sent after a bump wins without disturbing other modules");
eq((data.moduleStrikes as Record<string, number>)["code-intel"], 5, "another module's count survives the clear/bump race");

console.log("\n── failed reads and failed transport never overwrite saved maps ─");
seed();
let snapshot = JSON.stringify(data);
let before = writes;
readFailure = true;
const failedBump = await send(bump("code-intel"));
check(!failedBump.ok, "worker reports a read failure for bumps");
let rejected = false;
try { await options.clearStrikes("code-intel"); } catch { rejected = true; }
check(rejected, "Options clear reports the failed read instead of claiming recovery");
eq(writes, before, "failed reads issue zero writes");
eq(JSON.stringify(data), snapshot, "failed reads cannot turn existing maps into empty defaults");
readFailure = false;
await forum.clearStrikes("facepile");
eq((data.moduleStrikes as Record<string, number>)["code-intel"], 3, "queue recovers after read failure and preserves other counters");
for (const mode of ["unavailable", "empty"] as const) {
  transport = mode;
  before = writes;
  snapshot = JSON.stringify(data);
  rejected = false;
  try { await options.clearStrikes("code-intel"); } catch { rejected = true; }
  check(rejected, `${mode} worker response rejects recovery`);
  eq(writes, before, "client never falls back to its own map writer");
  eq(JSON.stringify(data), snapshot, "transport failure leaves saved records unchanged");
}
transport = "ok";
writeFailure = true;
check(!(await send(bump("code-intel"))).ok, "worker write failure is reported");
writeFailure = false;
check((await send(bump("code-intel"))).ok, "failed write does not wedge later queue entries");

console.log("\n── messages are narrow, validated and extension-owned ──────────");
for (const value of [null, {}, { type: "dfp:strikes", action: "unknown" }, bump("__proto__"), bump("code-intel", -1), bump("code-intel", Infinity), { ...bump("facepile"), windowMs: 0 }, { type: "dfp:strikes", action: "clear", module: "not-a-module" }]) {
  check(!isStrikeWrite(value), `invalid write is refused: ${JSON.stringify(value)}`);
}
check(isStrikeWrite({ type: "dfp:strikes", action: "clear" }), "explicit clear action permits resetting all history");
check(isStrikeWrite(bump("code-intel", 0)), "finite nonnegative measurements remain compatible");
before = reads;
const badShape = await send({ type: "dfp:strikes", action: "bump", module: "code-intel", ms: "60" });
check(!badShape.ok, "real background listener rejects malformed payload");
const badSender = await send(bump("code-intel"), { id: "another-extension" });
check(!badSender.ok, "real background listener rejects a foreign sender");
const missingSender = await send(bump("code-intel"), {});
check(!missingSender.ok, "missing extension identity is rejected");
eq(reads, before, "invalid shape and sender cannot touch saved maps");

console.log("\n── legacy reads, reset and worker lifecycle ─────────────────────");
data.moduleStrikes = { "code-intel": 3, fake: 99, facepile: -1 };
eq(JSON.stringify(await options.readStrikes()), '{"code-intel":3}', "existing numeric map format remains readable across independent clients");
await Promise.all([options.clearStrikes(), send(bump("facepile"))]);
eq(JSON.stringify(data.moduleStrikes), '{"facepile":1}', "bump queued after reset starts from cleared history");
eq(Object.keys(data.moduleStrikeDetails as Store).join(","), "facepile", "reset removes old explanations before a new bump");
eq(JSON.stringify(data.drafts), '{"body":"Keep this draft"}', "Reset all still preserves user data");
await installed[0]!({ reason: "install" });
check(data.moduleStrikes === undefined && data.moduleStrikeDetails === undefined, "fresh install also resets both maps through the same writer");
eq(JSON.stringify(data.drafts), '{"body":"Keep this draft"}', "installation performance cleanup is limited to its two keys");

console.log(`\n${fail ? "FAILED" : "ALL PASS"} (${pass}/${pass + fail} checks)`);
process.exit(fail ? 1 : 0);
