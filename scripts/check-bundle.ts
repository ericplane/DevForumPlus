// Gzip budgets for the content scripts; runs after the build since it reads the output.
// Budgets only ratchet down. Run: npm run check:bundle

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const outDir = resolve(root, ".output");

const KB = 1024;

// Gzipped bytes allowed per content script, in every target (KB = 1024 B). Each sits a
// little above its measurement because zlib versions differ by a few bytes.
const BUDGETS: Record<string, number> = {
  // Runs at document_start on every forum page; set just above the last build.
  "main-world.js": 59 * KB,

  // Includes the homepage renderer, kept in the bundle so Feed never waits on a second fetch.
  "isolated.js": 56 * KB,

  // Set just above the last build; most growth came from the roblox theme and homepage styles.
  "isolated.css": 40 * KB,
};

// wxt output folders. Unbuilt targets are skipped; it fails only if none was built.
const TARGETS = ["chrome-mv3", "firefox-mv3"];

const kb = (bytes: number) => `${(bytes / KB).toFixed(1)} KB`;

const errors: string[] = [];
const lines: string[] = [];
let checked = 0;

for (const target of TARGETS) {
  const dir = resolve(outDir, target, "content-scripts");
  if (!existsSync(dir)) continue;

  for (const [file, budget] of Object.entries(BUDGETS)) {
    const rel = `${target}/content-scripts/${file}`;
    const full = resolve(dir, file);

    if (!existsSync(full)) {
      // A broken build or a renamed entrypoint; either way, stop rather than check nothing.
      errors.push(
        `${rel} is missing. Renamed the entrypoint? Update BUDGETS in scripts/check-bundle.ts.`,
      );
      continue;
    }

    const raw = readFileSync(full);
    const gz = gzipSync(raw).length;
    const pct = Math.round((gz / budget) * 100);
    checked++;

    lines.push(
      `  ${gz > budget ? "OVER" : " ok "} ${rel.padEnd(42)} ${kb(gz).padStart(8)} gzip of ${kb(budget)} ` +
        `(${pct}%, ${kb(raw.length)} raw)`,
    );

    if (gz > budget) {
      errors.push(
        `${rel}: ${kb(gz)} gzipped exceeds its ${kb(budget)} budget by ${kb(gz - budget)}.\n` +
          `         Shed the bytes, or raise the budget in scripts/check-bundle.ts in the same ` +
          `diff with the reason. This number only ratchets down.`,
      );
    }
  }
}

if (checked === 0 && errors.length === 0) {
  errors.push(
    `nothing built under .output/{${TARGETS.join(",")}}/content-scripts.\n         Run: npm run build`,
  );
}

// ── Web-accessible resources ────────────────────────────────────────────────
// Page code can only fetch files the manifest lists, and failed loads are swallowed, so each
// getURL() path must match a listed pattern. Read from source: minifying rewrites templates.
const PAGE_SOURCE_ROOT = resolve(root, "src");
const EXTENSION_PAGES = ["entrypoints/options", "entrypoints/popup", "entrypoints/background.ts"];
const FORUM_ORIGIN = "https://devforum.roblox.com/";

function pageSources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name);
    const rel = relative(PAGE_SOURCE_ROOT, full).replace(/\\/g, "/");
    if (EXTENSION_PAGES.some((skip) => rel === skip || rel.startsWith(`${skip}/`))) continue;
    if (entry.isDirectory()) pageSources(full, out);
    else if (/\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

interface Fetched {
  /** The argument as written, for the message. */
  written: string;
  /** The same path with each `${…}` filled by a stand-in segment. */
  sample: string;
  literal: boolean;
  where: string;
}

const fetched: Fetched[] = [];
for (const file of pageSources(PAGE_SOURCE_ROOT)) {
  const text = readFileSync(file, "utf8");
  const where = relative(root, file).replace(/\\/g, "/");
  for (const call of text.matchAll(/\bgetURL\(\s*/g)) {
    const rest = text.slice(call.index + call[0].length);
    const arg = /^(["'`])((?:\\.|(?!\1)[^\\])*)\1\s*\)/.exec(rest);
    if (!arg) {
      errors.push(
        `${where}: a getURL() argument is not a string or a template, so it cannot be held to ` +
          `web_accessible_resources: ${rest.slice(0, 60).split("\n")[0]}`,
      );
      continue;
    }
    const written = arg[2]!;
    fetched.push({
      written,
      sample: written.replace(/\$\{[^}]*\}/g, "x"),
      literal: !written.includes("${"),
      where,
    });
  }
}

const patternToRegExp = (pattern: string): RegExp =>
  new RegExp(`^${pattern.replace(/^\//, "").split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);

let warChecked = 0;
for (const target of TARGETS) {
  const manifestPath = resolve(outDir, target, "manifest.json");
  if (!existsSync(manifestPath)) continue;
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    web_accessible_resources?: { resources?: string[]; matches?: string[] }[];
  };
  const listed = (manifest.web_accessible_resources ?? [])
    .filter((entry) => (entry.matches ?? []).some((m) => m.startsWith(FORUM_ORIGIN)))
    .flatMap((entry) => entry.resources ?? []);
  const patterns = listed.map(patternToRegExp);

  for (const path of fetched) {
    warChecked++;
    if (!patterns.some((p) => p.test(path.sample))) {
      errors.push(
        `${target}: ${path.where} fetches "${path.written}", which no web_accessible_resources pattern ` +
          `covers (${listed.join(", ") || "none listed"}).\n         The browser refuses that load from a ` +
          `content script. List it in wxt.config.ts.`,
      );
    } else if (path.literal && !existsSync(resolve(outDir, target, path.sample))) {
      errors.push(`${target}: ${path.where} fetches "${path.written}", which is not in the build.`);
    }
  }
}
if (fetched.length > 0) {
  lines.push(`   ok  ${fetched.length} getURL() path(s) covered by web_accessible_resources (${warChecked} checks)`);
}

for (const l of lines) console.log(l);

if (errors.length > 0) {
  for (const e of errors) console.error(`  FAIL ${e}`);
  process.exit(1);
}

console.log(`check:bundle: ok — ${checked} content-script file(s) within their gzip budgets`);
