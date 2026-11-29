// Style guardrails: quarantined !important, no @layer, theme-scoped design rules,
// proportional figures, and fixture markup for every .dfp-* class. Run: npm run check:styles

import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const stylesDir = resolve(root, "src/styles");
const quarantine = resolve(stylesDir, "overrides/hard.css");

const MAX_IMPORTANT = 20;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    return statSync(full).isDirectory()
      ? walk(full)
      : full.endsWith(".css")
        ? [full]
        : [];
  });
}

/** Strip comments so prose mentioning `!important` is not counted as code. */
const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

const errors: string[] = [];
let quarantineCount = 0;

for (const file of walk(stylesDir)) {
  const rel = relative(root, file);
  const code = stripComments(readFileSync(file, "utf8"));

  const importants = code.match(/!\s*important/g)?.length ?? 0;

  if (file === quarantine) {
    quarantineCount = importants;
  } else if (importants > 0) {
    errors.push(
      `${rel}: ${importants} !important outside the quarantine. ` +
        `Move them to src/styles/overrides/hard.css with a comment naming what they fight.`,
    );
  }

  // No @layer: Discourse's CSS is unlayered, and unlayered rules always beat layered ones.
  if (/@layer\b/.test(code)) {
    errors.push(
      `${rel}: uses @layer. DFP styles must stay unlayered — Discourse's CSS is ` +
        `unlayered, and unlayered rules always beat layered ones.`,
    );
  }

  // No tabular figures: Builder Sans's tabular digits are so wide numbers look spaced out.
  const tabular = code.match(/font-variant-numeric\s*:[^;}]*tabular-nums|font-feature-settings\s*:[^;}]*["']tnum["']/g)?.length ?? 0;
  if (tabular > 0) {
    errors.push(
      `${rel}: ${tabular} rule(s) ask for tabular figures. Builder Sans sets them 0.70em a digit, ` +
        `which reads as a space between each one; leave figures proportional (tokens.css, beside --dfp-font).`,
    );
  }
}

if (quarantineCount > MAX_IMPORTANT) {
  errors.push(
    `overrides/hard.css: ${quarantineCount} !important declarations exceeds the cap of ${MAX_IMPORTANT}.`,
  );
}

// ── Theme scoping ───────────────────────────────────────────────────────────
// design/ rules must open with html[data-dfp][data-dfp-theme] (themes/<id>/ with its own
// value): that attribute is how they win. A bare root rule may set custom properties only.

/** Splits a selector list on its top-level commas: `:where(h1, h2)` is one selector. */
function splitSelectors(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = "";
  let start = 0;
  for (let i = 0; i < list.length; i++) {
    const c = list[i]!;
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (c === "," && depth === 0) {
      parts.push(list.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(list.slice(start));
  return parts.map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
}

/** What may follow the root compound: the end, a combinator, or more of the same compound. */
const CONTINUES = /^(?:$|[\s>+~.:[#])/;

/** A valued theme attribute anywhere in a selector; the prefix test alone would miss it. */
const NAMES_A_THEME = /\[\s*data-dfp-theme\s*[~|^$*]?=/;

// Reports selectors not opening with `prefix`, non-custom properties on the bare prefix,
// and global at-rules like @keyframes. Returns the number of rules checked.
function checkThemeScope(rel: string, code: string, prefix: string, out: string[]): number {
  type Frame = { kind: "group" | "rule" | "other"; bare: boolean; line: number; selector: string };
  const stack: Frame[] = [];
  let buf = "";
  let bufLine = 1;
  let line = 1;
  let quote = "";
  let rules = 0;

  for (let i = 0; i < code.length; i++) {
    const c = code[i]!;
    if (c === "\n") line++;
    if (quote) {
      buf += c;
      if (c === "\\") buf += code[++i] ?? "";
      else if (c === quote) quote = "";
      continue;
    }
    if (c === '"' || c === "'") {
      if (!buf.trim()) bufLine = line;
      quote = c;
      buf += c;
      continue;
    }
    if (c === "{") {
      const prelude = buf.replace(/\s+/g, " ").trim();
      const at = bufLine;
      const parent = stack[stack.length - 1];
      if (parent?.kind === "other") {
        // Inside a block already reported (a keyframe's `from`): not a selector.
        stack.push({ kind: "other", bare: false, line: at, selector: prelude });
      } else if (parent?.kind === "rule") {
        out.push(`${rel}:${at}: nested rule "${prelude}" inside "${parent.selector}"; the scoping check reads flat rules only`);
        stack.push({ kind: "other", bare: false, line: at, selector: prelude });
      } else if (prelude.startsWith("@")) {
        const group = /^@(?:media|supports|container)\b/.test(prelude);
        if (!group) out.push(`${rel}:${at}: "${prelude}" is global and cannot be scoped to the theme`);
        stack.push({ kind: group ? "group" : "other", bare: false, line: at, selector: prelude });
      } else {
        rules++;
        const selectors = splitSelectors(prelude);
        for (const sel of selectors) {
          if (!sel.startsWith(prefix) || !CONTINUES.test(sel.slice(prefix.length))) {
            out.push(`${rel}:${at}: selector "${sel}" does not start with ${prefix}`);
          } else if (prefix.endsWith("[data-dfp-theme]") && NAMES_A_THEME.test(sel)) {
            out.push(
              `${rel}:${at}: selector "${sel}" names a theme; design/ rules reach every theme ` +
                `(theme-only values belong in tokens.css)`,
            );
          }
        }
        stack.push({ kind: "rule", bare: selectors.length > 0 && selectors.every((s) => s === prefix), line: at, selector: prelude });
      }
      buf = "";
      continue;
    }
    if (c === "}") {
      const frame = stack.pop();
      if (frame?.kind === "rule" && frame.bare) {
        for (const decl of buf.split(";")) {
          const prop = decl.split(":")[0]!.trim();
          if (prop && !prop.startsWith("--")) {
            out.push(
              `${rel}:${frame.line}: "${prop}" declared on the bare ${prefix}; a root rule here sets custom properties only, ` +
                `or it paints the page itself`,
            );
          }
        }
      }
      buf = "";
      continue;
    }
    if (c === ";" && stack[stack.length - 1]?.kind !== "rule") {
      buf = ""; // a statement at-rule (@import, @charset) between blocks
      continue;
    }
    if (!buf.trim()) bufLine = line;
    buf += c;
  }
  if (stack.length > 0) out.push(`${rel}: ${stack.length} unclosed block(s), from line ${stack[0]!.line}`);
  return rules;
}

/** Comments blanked to their newlines, so a reported line is the file's. */
const blankComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ""));

const themeRules: string[] = [];

const designDir = resolve(stylesDir, "design");
if (existsSync(designDir)) {
  let count = 0;
  for (const file of walk(designDir)) {
    count += checkThemeScope(relative(root, file).replace(/\\/g, "/"), blankComments(readFileSync(file, "utf8")), "html[data-dfp][data-dfp-theme]", errors);
  }
  themeRules.push(`${count} design rules scoped`);
} else {
  errors.push("src/styles/design/ is missing; the design layer and its scoping check have nowhere to run");
}

const themesDir = resolve(stylesDir, "themes");
if (existsSync(themesDir)) {
  for (const theme of readdirSync(themesDir).sort()) {
    const dir = join(themesDir, theme);
    if (!statSync(dir).isDirectory()) continue;
    const prefix = `html[data-dfp][data-dfp-theme="${theme}"]`;
    let count = 0;
    for (const file of walk(dir)) {
      count += checkThemeScope(relative(root, file).replace(/\\/g, "/"), blankComments(readFileSync(file, "utf8")), prefix, errors);
    }
    themeRules.push(`${count} ${theme} theme rules scoped`);
  }
}

// ── Fixture coverage ────────────────────────────────────────────────────────
// Every styled .dfp-* class needs fixture markup, or the harness never shows it.
// tests/visual/uncovered.json lists known gaps; only new ones fail.

const fixturePath = resolve(root, "tests/visual/fixture.html");
const baselinePath = resolve(root, "tests/visual/uncovered.json");

/** Every `.dfp-…` class the stylesheet actually styles. */
const styled = new Set<string>();
for (const file of walk(stylesDir)) {
  const code = stripComments(readFileSync(file, "utf8"));
  for (const m of code.matchAll(/\.(dfp-[a-z0-9_-]+)/gi)) styled.add(m[1]!);
}

/** Every class the fixture can actually render. */
const rendered = new Set<string>();
const fixture = readFileSync(fixturePath, "utf8");
for (const m of fixture.matchAll(/class="([^"]*)"/g)) {
  for (const cls of m[1]!.trim().split(/\s+/)) if (cls) rendered.add(cls);
}

const uncovered = [...styled].filter((c) => !rendered.has(c)).sort();

if (!existsSync(baselinePath)) {
  // The first run records existing gaps instead of failing.
  writeFileSync(baselinePath, JSON.stringify(uncovered, null, 2) + "\n", "utf8");
  console.log(
    `check:styles: wrote ${relative(root, baselinePath)} with ${uncovered.length} ` +
      `pre-existing uncovered classes. Shrink it, do not grow it.`,
  );
} else {
  const baseline = new Set<string>(JSON.parse(readFileSync(baselinePath, "utf8")) as string[]);
  const regressions = uncovered.filter((c) => !baseline.has(c));
  const fixed = [...baseline].filter((c) => !uncovered.includes(c)).sort();

  if (regressions.length > 0) {
    errors.push(
      `fixture coverage: ${regressions.length} newly-styled class(es) have no markup in ` +
        `tests/visual/fixture.html, so nothing renders them in the harness:\n` +
        regressions.map((c) => `           .${c}`).join("\n") +
        `\n         Add markup that uses them, or append them to ${relative(root, baselinePath)} ` +
        `with a reason.`,
    );
  }
  if (fixed.length > 0) {
    // Not an error, but the baseline should shrink as gaps are fixed.
    console.log(
      `check:styles: ${fixed.length} class(es) are now covered and can be removed from ` +
        `${relative(root, baselinePath)}: ${fixed.slice(0, 8).join(", ")}` +
        (fixed.length > 8 ? ` (+${fixed.length - 8} more)` : ""),
    );
  }
}

if (errors.length > 0) {
  for (const e of errors) console.error(`  FAIL ${e}`);
  process.exit(1);
}

console.log(
  `check:styles: ok — ${quarantineCount}/${MAX_IMPORTANT} quarantined !important, no cascade layers` +
    themeRules.map((t) => `, ${t}`).join(""),
);
