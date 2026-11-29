// Stops a build that lacks generated runtime assets, like the gitignored docs shards,
// which `npm run build` does not regenerate (a large download). Run: npm run check:assets

import { existsSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");

interface Asset {
  dir: string;
  /** Below this, treat it as a failed or half-finished generation. */
  min: number;
  fix: string;
  why: string;
}

const ASSETS: Asset[] = [
  {
    dir: "public/docs",
    // Catches an empty or half-finished run without tracking Roblox's class count.
    min: 200,
    fix: "npm run docs-index",
    why: "Creator Docs hover cards render nothing without these shards.",
  },
  {
    dir: "public/rules",
    min: 1,
    fix: "npm run rules",
    why: "declarativeNetRequest rulesets named in the manifest must exist.",
  },
];

const errors: string[] = [];

for (const asset of ASSETS) {
  const full = resolve(root, asset.dir);
  if (!existsSync(full)) {
    errors.push(`${asset.dir} is missing. ${asset.why}\n         Run: ${asset.fix}`);
    continue;
  }
  const count = countJson(full);
  if (count < asset.min) {
    errors.push(
      `${asset.dir} has ${count} files, expected at least ${asset.min}. ` +
        `${asset.why}\n         Run: ${asset.fix}`,
    );
  }
}

function countJson(dir: string): number {
  let n = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) n += countJson(resolve(dir, entry.name));
    else if (entry.name.endsWith(".json")) n++;
  }
  return n;
}

if (errors.length > 0) {
  for (const e of errors) console.error(`  FAIL ${e}`);
  process.exit(1);
}

console.log(`check:assets: ok — ${ASSETS.map((a) => a.dir).join(", ")} present`);
