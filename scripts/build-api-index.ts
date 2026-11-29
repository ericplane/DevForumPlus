// Builds the shipped deprecation index from Roblox's API dump, with replacements from
// data/curated-deprecations.json since the dump has none. Run: npm run api-index

import { writeFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DUMP_URL =
  "https://raw.githubusercontent.com/MaximumADHD/Roblox-Client-Tracker/roblox/API-Dump.json";
const VERSION_URL = "https://setup.rbxcdn.com/versionQTStudio";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const outFile = resolve(root, "src/luau/api-index.generated.ts");
const cacheFile = resolve(root, "node_modules/.cache/dfp-api-dump.json");

type Severity = "error" | "warn" | "info";

interface Entry {
  /** null means "removed, no replacement". */
  replacement: string | null;
  severity: Severity;
  why: string;
  /** Only flag when the receiver looks like one of these. */
  onlyAfter?: string[];
  /** Which access form counts, so legacy `event:wait()` is told apart from `task.wait()`. */
  access?: "method" | "property";
}

interface Dump {
  Version: number;
  Classes: {
    Name: string;
    Superclass?: string;
    Tags?: string[];
    Members?: { Name: string; MemberType: string; Tags?: string[] }[];
  }[];
}

interface Curated {
  globals: Record<string, Entry>;
  members: Record<string, Entry>;
  classes: Record<string, Entry>;
  patterns: Record<string, Omit<Entry, "replacement"> & { replacement: string }>;
}

async function loadDump(): Promise<Dump> {
  // Cached so rebuilds skip the 7 MB download.
  if (existsSync(cacheFile)) {
    console.log("  api-index: using cached dump");
    return JSON.parse(readFileSync(cacheFile, "utf8")) as Dump;
  }
  console.log("  api-index: downloading API dump…");
  const res = await fetch(DUMP_URL);
  if (!res.ok) throw new Error(`API dump fetch failed: ${res.status}`);
  const text = await res.text();
  mkdirSync(dirname(cacheFile), { recursive: true });
  writeFileSync(cacheFile, text, "utf8");
  return JSON.parse(text) as Dump;
}

async function studioVersion(): Promise<string> {
  try {
    const res = await fetch(VERSION_URL);
    return res.ok ? (await res.text()).trim() : "unknown";
  } catch {
    return "unknown";
  }
}

// Dump names so common in user code that matching them would mostly be false positives.
const TOO_GENERIC = new Set([
  "add", "get", "set", "new", "run", "load", "size", "value", "name", "data",
  "part", "item", "type", "text", "time", "step", "play", "stop", "reset",
]);

function build(dump: Dump, curated: Curated) {
  const classes: Record<string, Entry> = {};

  const fallback = (what: string): Entry => ({
    replacement: null,
    severity: "info",
    why: `${what} is marked deprecated in Roblox's API dump.`,
  });

  // Deprecated member names per declaring class, space-joined. A name can be fine on another
  // class (Velocity on BodyVelocity), so the detector resolves the receiver first.
  const classMembers: Record<string, string> = {};
  const superclass: Record<string, string> = {};

  for (const cls of dump.Classes) {
    if ((cls.Tags ?? []).includes("Deprecated")) {
      classes[cls.Name] = curated.classes[cls.Name] ?? fallback(cls.Name);
    }
    if (cls.Superclass && cls.Superclass !== "<<<ROOT>>>") {
      superclass[cls.Name] = cls.Superclass;
    }
    const dep = (cls.Members ?? [])
      .filter((m) => (m.Tags ?? []).includes("Deprecated"))
      .map((m) => m.Name)
      .filter((n) => !TOO_GENERIC.has(n.toLowerCase()));
    if (dep.length) classMembers[cls.Name] = dep.join(" ");
  }

  // Keep only inheritance links that can reach a deprecated member.
  const useful = new Set<string>();
  for (const name of Object.keys(superclass)) {
    let cur: string | undefined = name;
    const seen: string[] = [];
    while (cur) {
      seen.push(cur);
      if (classMembers[cur]) {
        for (const s of seen) useful.add(s);
        break;
      }
      cur = superclass[cur];
    }
  }
  for (const name of Object.keys(superclass)) {
    if (!useful.has(name)) delete superclass[name];
  }

  // Curated entries the dump does not know about at all.
  for (const [name, entry] of Object.entries(curated.classes)) classes[name] = entry;

  // Every class name, for linking identifiers to Creator Docs.
  const known = dump.Classes.map((c) => c.Name).sort();

  const memberCount = Object.values(classMembers).reduce(
    (n, m) => n + m.split(" ").length,
    0,
  );

  return {
    classes,
    classMembers,
    superclass,
    memberCount,
    // Matched by bare name on any receiver, so only curated legacy aliases go here.
    members: curated.members,
    globals: curated.globals,
    patterns: curated.patterns,
    known,
  };
}

const curated = JSON.parse(
  readFileSync(resolve(root, "data/curated-deprecations.json"), "utf8"),
) as Curated & { _comment?: unknown };
delete curated._comment;

const dump = await loadDump();
const version = await studioVersion();
const index = build(dump, curated);

const counts = {
  classes: Object.keys(index.classes).length,
  members: Object.keys(index.members).length,
  globals: Object.keys(index.globals).length,
  known: index.known.length,
};

const out = `/* GENERATED by scripts/build-api-index.ts from the Roblox API dump and
 * data/curated-deprecations.json (Studio ${version}). Do not edit. */

export type Severity = "error" | "warn" | "info";

export interface ApiEntry {
  replacement: string | null;
  severity: Severity;
  why: string;
  /* readonly because API_INDEX is \`as const\`; a mutable array breaks lookup casts. */
  readonly onlyAfter?: readonly string[];
  readonly access?: "method" | "property";
}

export const API_INDEX = ${JSON.stringify(
  {
    version,
    classes: index.classes,
    members: index.members,
    classMembers: index.classMembers,
    superclass: index.superclass,
    globals: index.globals,
    patterns: index.patterns,
  },
  null,
  2,
)} as const;

/** Is \`member\` deprecated on \`className\` or a superclass? Curated entries come first. */
const memberSets = new Map<string, Set<string>>();

export function deprecatedOn(className: string, member: string): ApiEntry | null {
  const owners = API_INDEX.classMembers as Record<string, string>;
  const parents = API_INDEX.superclass as Record<string, string>;
  const curated = API_INDEX.members as Record<string, ApiEntry>;

  let cls: string | undefined = className;
  // Bounded so a malformed index cannot spin: the real chain is ~6 deep.
  for (let depth = 0; cls && depth < 24; depth++) {
    const packed = owners[cls];
    if (packed) {
      let set = memberSets.get(cls);
      if (!set) {
        set = new Set(packed.split(" "));
        memberSets.set(cls, set);
      }
      if (set.has(member)) {
        return (
          curated[member] ?? {
            replacement: null,
            severity: "info",
            why: \`\${cls}.\${member} is marked deprecated in Roblox's API dump.\`,
          }
        );
      }
    }
    cls = parents[cls];
  }
  return null;
}

/** Class names that resolve to a Creator Docs page. */
export const KNOWN_CLASSES: ReadonlySet<string> = new Set(${JSON.stringify(index.known)});

export const DOCS_BASE = "https://create.roblox.com/docs/reference/engine/classes/";
`;

mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, out, "utf8");

const kb = (out.length / 1024).toFixed(1);
console.log(
  `api-index: ${counts.classes} classes, ${counts.members} members, ` +
    `${counts.globals} globals, ${counts.known} known names → ${kb} kB`,
);
