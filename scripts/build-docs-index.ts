// Compiles Roblox's Creator Docs into JSON shards under public/docs/, shipped so cards work
// offline and no request reveals what someone reads. Run: npm run docs-index

import {
  writeFileSync,
  mkdirSync,
  readFileSync,
  existsSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { dirname, resolve, join, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { parse } from "yaml";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");

// ── The upstream snapshot ───────────────────────────────────────────────────
// Pinned in creator-docs.lock.json so CI and local runs generate from the same commit.
// Move it with `npm run docs-index:update`, then review and commit both.
const lockFile = resolve(root, "scripts/creator-docs.lock.json");

interface Lock {
  sha: string;
  pinned: string;
}

function readLock(): Lock {
  const raw = JSON.parse(readFileSync(lockFile, "utf8")) as Partial<Lock>;
  if (!/^[0-9a-f]{40}$/.test(raw.sha ?? "")) {
    throw new Error(`${lockFile}: expected a 40-character commit "sha"`);
  }
  return { sha: raw.sha!, pinned: raw.pinned ?? "" };
}

function updateLock(): Lock {
  const out = execFileSync(
    "git",
    ["ls-remote", "https://github.com/Roblox/creator-docs.git", "refs/heads/main"],
    { encoding: "utf8" },
  );
  const sha = out.split(/\s+/)[0] ?? "";
  if (!/^[0-9a-f]{40}$/.test(sha)) {
    throw new Error(`could not resolve Roblox/creator-docs main: ${out.trim() || "(empty)"}`);
  }
  const lock: Lock = { sha, pinned: new Date().toISOString().slice(0, 10) };
  writeFileSync(lockFile, JSON.stringify(lock, null, 2) + "\n", "utf8");
  console.log(`  docs-index: pinned Roblox/creator-docs@${sha.slice(0, 7)} (${lock.pinned})`);
  return lock;
}

const lock = process.argv.includes("--update") ? updateLock() : readLock();
const SHA = lock.sha;
const TARBALL = `https://codeload.github.com/Roblox/creator-docs/tar.gz/${SHA}`;
/* Cache paths carry the pin, so moving it can never reuse a stale extraction. */
const cacheTar = resolve(root, `node_modules/.cache/creator-docs-${SHA.slice(0, 12)}.tar.gz`);
const cacheDir = resolve(root, `node_modules/.cache/creator-docs-${SHA.slice(0, 12)}`);
const outDir = resolve(root, "public/docs");
const namesOut = resolve(root, "src/luau/docs-names.generated.ts");

// Kind codes are numbers because one repeats on every member; the card maps them to labels.
const KIND = {
  property: 0,
  method: 1,
  event: 2,
  callback: 3,
  function: 4,
  constructor: 5,
  constant: 6,
  mathop: 7,
} as const;

/* Flag bits, same reasoning. */
const F_DEPRECATED = 1;
const F_YIELDS = 2;
const F_SECURITY = 4; // needs elevated security context; not callable from a normal script
const F_READONLY = 8;

interface RawMember {
  name?: string;
  summary?: string;
  /** Properties and constants carry their value type here, not in `returns`. */
  type?: string;
  parameters?: { name?: string; type?: string; default?: unknown }[];
  returns?: { type?: string }[];
  tags?: string[];
  deprecation_message?: string;
  security?: unknown;
}

interface RawDoc {
  name?: string;
  type?: string;
  summary?: string;
  inherits?: string[];
  tags?: string[];
  deprecation_message?: string;
  properties?: RawMember[];
  methods?: RawMember[];
  events?: RawMember[];
  callbacks?: RawMember[];
  functions?: RawMember[];
  constructors?: RawMember[];
  constants?: RawMember[];
  math_operations?: RawMember[];
  items?: { name?: string; value?: number; summary?: string }[];
}

function ensureSource(): string {
  if (existsSync(cacheDir)) {
    console.log("  docs-index: using cached checkout");
    return cacheDir;
  }
  if (!existsSync(cacheTar)) {
    console.log(`  docs-index: downloading creator-docs@${SHA.slice(0, 7)}…`);
    mkdirSync(dirname(cacheTar), { recursive: true });
    execFileSync("curl", ["-sfL", TARBALL, "-o", cacheTar]);
  }
  console.log("  docs-index: extracting…");
  mkdirSync(cacheDir, { recursive: true });
  // The archive's root folder is named after the ref, so read it from the archive.
  const rootDir = execFileSync("tar", ["-tzf", basename(cacheTar)], {
    cwd: dirname(cacheTar),
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\n")[0]
    ?.split("/")[0];
  if (!rootDir) throw new Error(`${cacheTar}: empty archive`);
  // Relative paths on purpose: GNU tar reads `C:\…` as a remote host, and bsdtar rejects
  // --force-local, so no absolute path works with both.
  execFileSync(
    "tar",
    ["-xzf", basename(cacheTar), "-C", basename(cacheDir), "--strip-components=1",
     `${rootDir}/content/en-us/reference/engine`],
    { cwd: dirname(cacheTar), stdio: "pipe" },
  );
  return cacheDir;
}

/** Flattens docs markdown and `Class.X` cross-references to plain text for a card. */
function plain(md: string | undefined, limit = 220): string {
  if (!md) return "";
  let s = md
    // `Class.Foo.Bar|Display` → Display, else the last path segment.
    .replace(/`(?:Class|Datatype|Enum|Library|Global)\.([^`|]+)\|([^`]+)`/g, "$2")
    .replace(/`(?:Class|Datatype|Enum|Library|Global)\.([^`]+)`/g, (_m, p: string) => {
      const parts = p.split(/[.:]/);
      return parts[parts.length - 1] ?? p;
    })
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

  if (s.length <= limit) return s;
  // Prefer a sentence boundary so the card never ends mid-clause.
  const cut = s.lastIndexOf(". ", limit);
  s = cut > limit * 0.5 ? s.slice(0, cut + 1) : s.slice(0, limit).trimEnd() + "…";
  return s;
}

/** `GlobalDataStore:GetAsync` / `Vector3.new` / `task.wait` → `GetAsync`. */
function shortName(full: string | undefined): string {
  if (!full) return "";
  const m = /[.:]([^.:]+)$/.exec(full);
  return m ? m[1]! : full;
}

function flagsOf(m: RawMember): number {
  const tags = (m.tags ?? []).map((t) => String(t).toLowerCase());
  let f = 0;
  if (tags.includes("deprecated") || (m.deprecation_message ?? "").trim()) f |= F_DEPRECATED;
  if (tags.includes("yields")) f |= F_YIELDS;
  if (tags.includes("readonly")) f |= F_READONLY;
  // `security` is either a string or {read,write}; anything but None is gated.
  const sec = m.security;
  const secStr =
    typeof sec === "string"
      ? sec
      : sec && typeof sec === "object"
        ? Object.values(sec as Record<string, unknown>).join(" ")
        : "";
  if (secStr && !/^\s*(None\s*)+$/i.test(secStr)) f |= F_SECURITY;
  return f;
}

/** One member, packed positionally. Trailing empties are trimmed by the caller. */
type PackedMember = [
  kind: number,
  params: [string, string, string?][],
  returns: string[],
  summary: string,
  flags: number,
];

function packMember(m: RawMember, kind: number): [string, PackedMember] | null {
  const name = shortName(m.name);
  if (!name) return null;
  const params = (m.parameters ?? []).map((p) => {
    const d = p.default;
    const def = d === undefined || d === null || d === "" ? undefined : String(d);
    return def !== undefined
      ? ([p.name ?? "", p.type ?? "any", def] as [string, string, string])
      : ([p.name ?? "", p.type ?? "any"] as unknown as [string, string, string?]);
  });
  // Properties and constants keep their value type in `type`; it goes in the returns slot.
  const returns =
    kind === KIND.property || kind === KIND.constant
      ? m.type
        ? [m.type]
        : []
      : (m.returns ?? [])
          .map((r) => r.type ?? "any")
          // `void` and `()` both mean "returns nothing".
          .filter((t) => t !== "void" && t !== "()");
  return [name, [kind, params, returns, plain(m.summary), flagsOf(m)]];
}

interface Shard {
  /** Owner summary. */
  s: string;
  /** Superclass, for the card's "inherited from" line. */
  i?: string;
  /** Owner-level flags (deprecated class). */
  f?: number;
  /** Members by short name. */
  m: Record<string, PackedMember>;
}

const MEMBER_KEYS: [keyof RawDoc, number][] = [
  ["properties", KIND.property],
  ["methods", KIND.method],
  ["events", KIND.event],
  ["callbacks", KIND.callback],
  ["functions", KIND.function],
  ["constructors", KIND.constructor],
  ["constants", KIND.constant],
  ["math_operations", KIND.mathop],
];

function buildShard(doc: RawDoc): Shard {
  const shard: Shard = { s: plain(doc.summary), m: {} };
  const inherit = doc.inherits?.[0];
  if (inherit) shard.i = inherit;
  const tags = (doc.tags ?? []).map((t) => String(t).toLowerCase());
  if (tags.includes("deprecated") || (doc.deprecation_message ?? "").trim()) {
    shard.f = F_DEPRECATED;
  }

  for (const [key, kind] of MEMBER_KEYS) {
    const list = doc[key] as RawMember[] | undefined;
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      const packed = packMember(raw, kind);
      if (!packed) continue;
      // A name can be both a constant and a property (Vector3.zero); the first one wins.
      shard.m[packed[0]] ??= packed[1];
    }
  }

  // Enums carry `items` rather than members.
  if (Array.isArray(doc.items)) {
    for (const it of doc.items) {
      const name = shortName(it.name) || it.name;
      if (!name) continue;
      shard.m[name] ??= [KIND.constant, [], [], plain(it.summary, 140), 0];
    }
  }
  return shard;
}

/** Strips trailing empty slots so members do not each carry `,"",0`. */
function trim(p: PackedMember): unknown[] {
  const a: unknown[] = [...p];
  while (a.length > 1) {
    const last = a[a.length - 1];
    const empty =
      last === 0 || last === "" || (Array.isArray(last) && last.length === 0);
    if (!empty) break;
    a.pop();
  }
  return a;
}

function writeShard(dir: string, name: string, shard: Shard): number {
  const out: Record<string, unknown> = { s: shard.s, m: {} };
  if (shard.i) out["i"] = shard.i;
  if (shard.f) out["f"] = shard.f;
  const m = out["m"] as Record<string, unknown>;
  for (const [k, v] of Object.entries(shard.m)) m[k] = trim(v);
  const json = JSON.stringify(out);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}.json`), json, "utf8");
  return json.length;
}

// ── Build ───────────────────────────────────────────────────────────────────

const src = ensureSource();
const engine = join(src, "content/en-us/reference/engine");

if (existsSync(outDir)) rmSync(outDir, { recursive: true });

/** Directory in the source → subdirectory in the output. */
const GROUPS: { from: string; to: string; label: string }[] = [
  { from: "classes", to: "c", label: "classes" },
  { from: "datatypes", to: "d", label: "datatypes" },
  { from: "libraries", to: "g", label: "libraries" },
  { from: "globals", to: "g", label: "globals" },
  { from: "enums", to: "e", label: "enums" },
];

const stats: Record<string, { files: number; bytes: number; members: number }> = {};
/** Names the runtime is allowed to request. Doubles as the path allow-list. */
const names: Record<string, string[]> = { c: [], d: [], g: [], e: [] };

// Type tables for the main world; see "Type propagation tables" below.
const memberTypes: Record<string, Record<string, string>> = {};
const eventParams: Record<string, Record<string, string[]>> = {};

/** Bare globals like `print`, in one shard since their YAML names are not identifiers. */
const bareGlobals: Shard = { s: "Luau and Roblox globals", m: {} };
/** Which docs page each bare global lives on, so links land on the right one. */
const bareGlobalPage: Record<string, "LuaGlobals" | "RobloxGlobals"> = {};

/** Deprecated `library.member` pairs, for the main world, which never reads shards. */
const deprecatedLibMembers: string[] = [];

for (const g of GROUPS) {
  const dir = join(engine, g.from);
  if (!existsSync(dir)) continue;
  const st = (stats[g.label] ??= { files: 0, bytes: 0, members: 0 });

  // Sorted: readdirSync order varies by filesystem, and the output must be reproducible.
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith(".yaml")) continue;
    let doc: RawDoc;
    try {
      doc = parse(readFileSync(join(dir, file), "utf8")) as RawDoc;
    } catch (err) {
      console.warn(`  docs-index: skipped ${g.from}/${file}: ${(err as Error).message}`);
      continue;
    }
    if (!doc || typeof doc !== "object") continue;

    const shard = buildShard(doc);

    if (g.from === "globals") {
      const page = file.startsWith("Roblox") ? "RobloxGlobals" : "LuaGlobals";
      for (const [k, v] of Object.entries(shard.m)) {
        if (bareGlobals.m[k]) continue;
        bareGlobals.m[k] = v;
        bareGlobalPage[k] = page;
      }
      st.members += Object.keys(shard.m).length;
      continue;
    }

    const name = doc.name ?? basename(file, ".yaml");
    // The runtime builds a path from this name, so only plain identifiers are allowed.
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      console.warn(`  docs-index: skipped non-identifier name ${JSON.stringify(name)}`);
      continue;
    }

    // Member and event-parameter types for the main world, filtered at emit time.
    if (g.to === "c") {
      for (const [member, packed] of Object.entries(shard.m)) {
        const [kind, params, returns] = packed;
        if (kind === KIND.event) {
          if (params.length) (eventParams[name] ??= {})[member] = params.map((p) => p[1]);
        } else if (returns.length === 1 && returns[0]) {
          (memberTypes[name] ??= {})[member] = returns[0];
        }
      }
    }

    if (g.from === "libraries") {
      for (const [member, packed] of Object.entries(shard.m)) {
        if (packed[4] & F_DEPRECATED) deprecatedLibMembers.push(`${name}.${member}`);
      }
    }

    st.bytes += writeShard(join(outDir, g.to), name, shard);
    st.files++;
    st.members += Object.keys(shard.m).length;
    names[g.to]!.push(name);
  }
}

// The bare globals' shard; no library is called `globals`, so the name is free.
const bareBytes = writeShard(join(outDir, "g"), "globals", bareGlobals);
const bareNames = Object.keys(bareGlobals.m).sort();
// The docs' deprecated globals, so the tokenizer and detect.ts agree with the card.
const deprecatedGlobals = bareNames.filter((k) => (bareGlobals.m[k]![4] & F_DEPRECATED) !== 0);
deprecatedLibMembers.sort();
(stats["globals"] ??= { files: 0, bytes: 0, members: 0 }).files = 1;
stats["globals"]!.bytes = bareBytes;

for (const k of Object.keys(names)) names[k]!.sort();

// Names-only index the isolated world fetches to confirm member links the main world marks
// provisional: `Workspace.Ignore` may be the author's folder, not an engine member.
const verify: Record<string, { i?: string; m: string }> = {};

/** Merges rather than overwrites, since `Instance` is both a class and a datatype. */
function addVerify(name: string, shard: { i?: string; m: Record<string, unknown> }): void {
  const members = Object.keys(shard.m);
  if (!members.length && !shard.i) return;
  const existing = verify[name];
  if (!existing) {
    verify[name] = shard.i ? { i: shard.i, m: members.join(" ") } : { m: members.join(" ") };
    return;
  }
  const merged = new Set([...existing.m.split(" ").filter(Boolean), ...members]);
  existing.m = [...merged].join(" ");
  existing.i ??= shard.i;
}

// Enums too, or the confirmation pass would strip every `Enum.X.Y` link.
for (const [group, list] of Object.entries(names)) {
  for (const n of list) {
    addVerify(
      n,
      JSON.parse(readFileSync(join(outDir, group, `${n}.json`), "utf8")) as {
        i?: string;
        m: Record<string, unknown>;
      },
    );
  }
}
// Added by hand: DOC_NAMESPACES leaves out `globals` so a variable of that name won't link.
addVerify("globals", bareGlobals as unknown as { i?: string; m: Record<string, unknown> });
const verifyJson = JSON.stringify(verify);
writeFileSync(join(outDir, "members.json"), verifyJson, "utf8");

const studioVersion = existsSync(join(engine, "STUDIO_VERSION"))
  ? readFileSync(join(engine, "STUDIO_VERSION"), "utf8").trim()
  : "unknown";

// Shipped in the bundle: decides what to link and which shard paths are allowed.
const nameFile = `/* GENERATED by scripts/build-docs-index.ts. Do not edit.
 * Names with a docs shard; also the allow-list for shard paths.
 * Creator Docs ${studioVersion} */

export const DOC_CLASSES: ReadonlySet<string> = new Set(${JSON.stringify(names["c"])});
export const DOC_DATATYPES: ReadonlySet<string> = new Set(${JSON.stringify(names["d"])});
export const DOC_NAMESPACES: ReadonlySet<string> = new Set(${JSON.stringify(names["g"])});
export const DOC_ENUMS: ReadonlySet<string> = new Set(${JSON.stringify(names["e"])});

/** Bare globals such as \`print\`, \`game\` and \`workspace\`. */
export const DOC_BARE_GLOBALS: ReadonlySet<string> = new Set(${JSON.stringify(bareNames)});

/** Which of the two globals pages each one documents. */
export const DOC_GLOBAL_PAGE: Readonly<Record<string, string>> = ${JSON.stringify(bareGlobalPage)};

/** Bare globals the docs flag deprecated, such as \`wait\` and \`getfenv\`. */
export const DOC_DEPRECATED_GLOBALS: ReadonlySet<string> = new Set(${JSON.stringify(deprecatedGlobals)});

/** \`library.member\` pairs the docs flag deprecated, such as \`table.getn\`. */
export const DOC_DEPRECATED_LIB_MEMBERS: ReadonlySet<string> = new Set(${JSON.stringify(deprecatedLibMembers)});

export type DocGroup = "c" | "d" | "g" | "e";

/** Which shard directory owns \`name\`, or null if it has no docs. */
export function docGroupOf(name: string): DocGroup | null {
  if (DOC_CLASSES.has(name)) return "c";
  if (DOC_DATATYPES.has(name)) return "d";
  if (DOC_NAMESPACES.has(name)) return "g";
  if (DOC_ENUMS.has(name)) return "e";
  return null;
}
`;
mkdirSync(dirname(namesOut), { recursive: true });
writeFileSync(namesOut, nameFile, "utf8");

// ── Type propagation tables ─────────────────────────────────────────────────
// Small tables so the main world can resolve chains like `player.Character.Humanoid`.
// Class types only: enums and datatypes are leaves, so they would add bytes but no links.
const knownType = new Set([...names["c"]!]);

const pickTypes: Record<string, Record<string, string>> = {};
for (const [cls, members] of Object.entries(memberTypes)) {
  const kept: Record<string, string> = {};
  for (const [member, type] of Object.entries(members)) {
    if (knownType.has(type)) kept[member] = type;
  }
  if (Object.keys(kept).length) pickTypes[cls] = kept;
}

const pickEvents: Record<string, Record<string, string[]>> = {};
for (const [cls, events] of Object.entries(eventParams)) {
  const kept: Record<string, string[]> = {};
  for (const [event, types] of Object.entries(events)) {
    // The whole list, since position matters, when any parameter could be a receiver.
    if (types.some((t) => knownType.has(t))) kept[event] = types;
  }
  if (Object.keys(kept).length) pickEvents[cls] = kept;
}

const typeCount = Object.values(pickTypes).reduce((n, m) => n + Object.keys(m).length, 0);
const eventCount = Object.values(pickEvents).reduce((n, m) => n + Object.keys(m).length, 0);

/** JSON with keys sorted at every level, so the output is the same on every platform. */
function sortedJson(value: unknown): string {
  return JSON.stringify(value, (_k, v) => {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      return Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) =>
        a < b ? -1 : a > b ? 1 : 0));
    }
    return v;
  }, 0);
}

const typesOut = resolve(root, "src/luau/member-types.generated.ts");
const typeFile = `/* GENERATED by scripts/build-docs-index.ts. Do not edit.
 * ${typeCount} members and ${eventCount} events whose types are classes. */

/** Owner class → member → the class that member evaluates to. */
export const MEMBER_TYPE: Readonly<Record<string, Readonly<Record<string, string>>>> =
${sortedJson(pickTypes)};

/** Owner class → event → parameter types, in order. */
export const EVENT_PARAMS: Readonly<Record<string, readonly (readonly string[])[] | Readonly<Record<string, readonly string[]>>>> =
${sortedJson(pickEvents)};

/** The declared type of \`Owner.member\`, when it is one this bundle knows. */
export function memberType(owner: string, member: string): string | undefined {
  return MEMBER_TYPE[owner]?.[member];
}

/** Parameter types of \`Owner.event\`, in order. */
export function eventParamTypes(owner: string, event: string): readonly string[] | undefined {
  const byClass = EVENT_PARAMS[owner] as Readonly<Record<string, readonly string[]>> | undefined;
  return byClass?.[event];
}
`;
writeFileSync(typesOut, typeFile, "utf8");
console.log(
  `  docs-index: member types ${typeCount} members, ${eventCount} events ` +
    `(${(typeFile.length / 1024).toFixed(0)} kB source)`,
);

let totalBytes = 0;
let totalFiles = 0;
let totalMembers = 0;
for (const [label, s] of Object.entries(stats)) {
  totalBytes += s.bytes;
  totalFiles += s.files;
  totalMembers += s.members;
  console.log(
    `  docs-index: ${label.padEnd(10)} ${String(s.files).padStart(4)} shards, ` +
      `${String(s.members).padStart(6)} members, ${(s.bytes / 1024).toFixed(0)} kB`,
  );
}
console.log(
  `  docs-index: members.json ${(verifyJson.length / 1024).toFixed(0)} kB ` +
    `(${Object.keys(verify).length} owners, fetched lazily)`,
);
console.log(
  `docs-index: ${totalFiles} shards, ${totalMembers} members, ` +
    `${(totalBytes / 1024 / 1024).toFixed(2)} MB on disk, ` +
    `${(nameFile.length / 1024).toFixed(1)} kB of names in the bundle ` +
    `(Creator Docs ${studioVersion})`,
);
