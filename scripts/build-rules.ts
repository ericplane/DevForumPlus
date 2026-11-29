// Copies the declarativeNetRequest rulesets to public/rules/ without their `_comment` keys,
// which Chrome rejects. Run: npm run rules (part of `npm run build`)

import { readdirSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const src = resolve(here, "../rules-src");
const out = resolve(here, "../public/rules");

mkdirSync(out, { recursive: true });

let count = 0;
for (const file of readdirSync(src).filter((f) => f.endsWith(".json"))) {
  const rules = JSON.parse(readFileSync(join(src, file), "utf8")) as Record<string, unknown>[];
  const cleaned = rules.map(({ _comment, ...rule }) => rule);
  writeFileSync(join(out, file), JSON.stringify(cleaned, null, 2) + "\n", "utf8");
  count += cleaned.length;
  console.log(`  rules: ${file} — ${cleaned.length} rule(s)`);
}
console.log(`rules: wrote ${count} rule(s) to public/rules/`);
