import type { DfpModule } from "../../core/registry";
import type { PluginApi } from "../types";
import { decorateCooked } from "../decorate";
import { detect, declaredNames, type Finding } from "../../luau/detect";
import { tokenize } from "../../luau/tokenizer";
import { API_INDEX } from "../../luau/api-index.generated";
import { exceedsAnalysisLimit } from "../../luau/analysis-limit";

// Code block controls: a language label, wrap, collapse, and two extra copy buttons.
// They join Discourse's own `.codeblock-button-wrapper` rather than a second bar.

const PROCESSED = "data-dfp-chrome";

/** Blocks longer than this collapse by default. */
const COLLAPSE_LINES = 28;

/** Discourse tags the language on the <code> element as `lang-xxx`. */
function languageOf(code: HTMLElement): string | null {
  const m = /(?:^|\s)lang-([\w+#-]+)/.exec(code.className);
  if (!m) return null;
  const raw = m[1]!.toLowerCase();
  // The forum tags Luau as `lua`; `.dfp-luau` is code-intel's mark for real Luau.
  if (code.classList.contains("dfp-luau")) return "luau";
  const pretty: Record<string, string> = {
    lua: "lua",
    js: "javascript",
    ts: "typescript",
    py: "python",
    sh: "shell",
    bash: "shell",
  };
  return pretty[raw] ?? raw;
}

function button(label: string, title: string, cls: string): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = `btn btn-flat nohighlight dfp-code-btn ${cls}`;
  b.textContent = label;
  b.title = title;
  return b;
}

/** Removes Luau comments, block comments included, for "copy without comments". */
export function stripComments(source: string): string {
  // Each comment leaves a NUL on every line it covered; page text never contains NUL.
  let marked = "";
  let at = 0;
  for (const t of tokenize(source)) {
    if (t.kind !== "comment") continue;
    marked += source.slice(at, t.start) + "\0" + t.value.replace(/[^\n]/g, "").replace(/\n/g, "\n\0");
    at = t.end;
  }
  marked += source.slice(at);
  const out: string[] = [];
  for (const line of marked.split("\n")) {
    const kept = line.includes("\0") ? line.replace(/[ \t]*\0/g, "").trimEnd() : line;
    // A line that held only comments is dropped, not left blank.
    if (kept !== line && !kept.trim()) continue;
    out.push(kept);
  }
  return out.join("\n");
}

// ── Copy with fixes ──────────────────────────────────────────────────────────
// Only same-API renames apply, like `:connect()` → `:Connect()` or `wait` → `task.wait`.
// `:remove()` → `:Destroy()` or a new class would change what the code does.

/** A replacement this module is willing to make, and the span it applies to. */
export interface CodeFix {
  start: number;
  end: number;
  /** The characters at `[start, end)` today. */
  from: string;
  /** What they become. */
  to: string;
}

/** Cheap pre-check for `detect()`: every fixable finding is one of these names.
 * Class names are left out: never fixable, and in nearly every snippet. */
const FIXABLE_NAME = new RegExp(
  `\\b(?:${[...Object.keys(API_INDEX.globals), ...Object.keys(API_INDEX.members)].join("|")})\\b`,
);

/** The same identifier in any casing: an alias, not a different API. */
function sameName(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** The span's new text, or null if it isn't a safe rename.
 * `shadows` flags names the snippet declares itself, like `local wait`. */
function fixText(f: Finding, shadows: (name: string) => boolean): string | null {
  const replacement = f.entry.replacement;
  if (!replacement) return null;

  if (f.kind === "member") {
    // The replacement must fit the slot: `:Name()` for a method, `.Name` for a property.
    const shape =
      f.entry.access === "method"
        ? /^:([A-Za-z_]\w*)\(\)$/.exec(replacement)
        : f.entry.access === "property"
          ? /^\.([A-Za-z_]\w*)$/.exec(replacement)
          : null;
    const name = shape?.[1];
    return name && sameName(name, f.text) ? name : null;
  }

  if (f.kind === "global") {
    // A dotted path like `task.wait`, optionally written as a call.
    const path = /^([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)(?:\(\))?$/.exec(replacement)?.[1];
    if (!path) return null;
    const segments = path.split(".");
    if (!sameName(segments[segments.length - 1]!, f.text)) return null;
    if (shadows(f.text) || shadows(segments[0]!)) return null;
    return path;
  }

  // "class" and "pattern" findings are migrations, not renames.
  return null;
}

/** Every safely-applicable fix in a Luau snippet, in source order. */
export function luauFixes(source: string): CodeFix[] {
  if (!FIXABLE_NAME.test(source)) return [];

  // Lazy: `declaredNames` costs a tokenizer pass, and only global findings need it.
  let declared: Set<string> | null = null;
  const shadows = (name: string): boolean => {
    if (!declared) declared = declaredNames(tokenize(source));
    return declared.has(name);
  };

  const fixes: CodeFix[] = [];
  for (const finding of detect(source)) {
    const to = fixText(finding, shadows);
    if (to === null) continue;
    // `from` comes from the source, since the span is what actually gets replaced.
    fixes.push({
      start: finding.start,
      end: finding.end,
      from: source.slice(finding.start, finding.end),
      to,
    });
  }
  return fixes;
}

/** Applies sorted, non-overlapping fixes back to front, so each offset stays valid. */
export function applyFixes(source: string, fixes: readonly CodeFix[]): string {
  let out = source;
  for (let i = fixes.length - 1; i >= 0; i--) {
    const fix = fixes[i]!;
    out = out.slice(0, fix.start) + fix.to + out.slice(fix.end);
  }
  return out;
}

/** The top three substitutions for the tooltip, like `wait → task.wait ×3`. */
function summarise(fixes: readonly CodeFix[]): string {
  const groups = new Map<string, number>();
  for (const fix of fixes) {
    const label = `${fix.from} → ${fix.to}`;
    groups.set(label, (groups.get(label) ?? 0) + 1);
  }
  const parts = [...groups]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([label, n]) => (n > 1 ? `${label} ×${n}` : label));
  const hidden = groups.size - parts.length;
  if (hidden > 0) parts.push(`+${hidden} more`);
  return parts.join(", ");
}

/** code-intel's `.dfp-luau`, else a lua/luau fence, since code-intel may not have run yet.
 * An unfenced block it hasn't reached gets no fix button, the safe way to fail. */
function looksLuau(code: HTMLElement): boolean {
  if (code.classList.contains("dfp-luau")) return true;
  return /(?:^|\s)lang-(?:lua|luau)\b/.test(code.className);
}

/** Lua, or untagged: the forum leaves an unfenced block with no `lang-` class. */
function commentsAreLua(code: HTMLElement): boolean {
  return looksLuau(code) || !/(?:^|\s)lang-/.test(code.className);
}

async function copy(text: string, btn: HTMLButtonElement, done: string): Promise<void> {
  const original = btn.textContent;
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = done;
  } catch {
    // The clipboard can be denied by permissions policy.
    btn.textContent = "failed";
  }
  setTimeout(() => {
    btn.textContent = original;
  }, 1400);
}

function enhance(root: HTMLElement): void {
  for (const pre of root.querySelectorAll<HTMLElement>("pre")) {
    if (pre.hasAttribute(PROCESSED)) continue;
    const code = pre.querySelector<HTMLElement>("code");
    if (!code) continue;

    const wrapper = pre.querySelector<HTMLElement>(".codeblock-button-wrapper");
    // No wrapper yet: Discourse's own decorator adds it later, so skip without marking.
    if (!wrapper) continue;

    pre.setAttribute(PROCESSED, "1");

    const source = code.textContent ?? "";
    const lines = source.split("\n").length;

    // Order: label, ours, then Discourse's. Each insert goes before `lead` to keep it.
    let lead: ChildNode | null = wrapper.firstChild;
    const prepend = (el: HTMLElement) => wrapper.insertBefore(el, lead);

    // ── Language label ───────────────────────────────────────────────────
    const lang = languageOf(code);
    if (lang) {
      const tag = document.createElement("span");
      tag.className = "dfp-code-lang";
      tag.textContent = lang;
      prepend(tag);
    }

    // ── Wrap ─────────────────────────────────────────────────────────────
    // Only for long lines, measured from the source as layout may not exist yet.
    const longest = source.split("\n").reduce((n, l) => Math.max(n, l.length), 0);
    if (longest > 96) {
      const wrap = button("wrap", "Toggle soft wrapping", "dfp-code-wrap");
      wrap.setAttribute("aria-pressed", "false");
      wrap.addEventListener("click", () => {
        const on = pre.classList.toggle("dfp-code--wrapped");
        wrap.setAttribute("aria-pressed", String(on));
      });
      prepend(wrap);
    }

    // ── Copy without comments ────────────────────────────────────────────
    // `--` is a comment only in Lua, so blocks tagged as another language are skipped.
    const stripped = source.includes("--") && commentsAreLua(code) ? stripComments(source) : source;
    if (stripped !== source && stripped.trim() !== "") {
      const bare = button(
        "copy without comments",
        "Copy the code with comment lines removed",
        "dfp-code-bare",
      );
      bare.addEventListener("click", () => void copy(stripped, bare, "copied"));
      prepend(bare);
    }

    // ── Copy with fixes ──────────────────────────────────────────────────
    // Huge pastes skip the detector, as in code-intel. No safe fixes, no button.
    const fixes = !exceedsAnalysisLimit(source) && looksLuau(code) ? luauFixes(source) : [];
    if (fixes.length > 0) {
      const n = fixes.length;
      const fixed = button(
        `copy with ${n} fix${n === 1 ? "" : "es"}`,
        `Copy with deprecated APIs replaced — ${summarise(fixes)}`,
        "dfp-code-fix",
      );
      fixed.addEventListener("click", () =>
        void copy(applyFixes(source, fixes), fixed, `copied · ${n} replaced`),
      );
      prepend(fixed);
    }

    // ── Collapse long blocks ─────────────────────────────────────────────
    if (lines > COLLAPSE_LINES) {
      pre.classList.add("dfp-code--clipped");
      const expand = document.createElement("button");
      expand.type = "button";
      expand.className = "dfp-code-expand";
      expand.textContent = `Show all ${lines} lines`;
      expand.addEventListener("click", () => {
        const clipped = pre.classList.toggle("dfp-code--clipped");
        expand.textContent = clipped ? `Show all ${lines} lines` : "Collapse";
        if (clipped) pre.scrollIntoView({ block: "nearest" });
      });
      pre.after(expand);
    }
  }
}

export function codeChrome(api: PluginApi): DfpModule {
  return {
    id: "code-chrome",
    budgetMs: 120,

    install() {
      decorateCooked(api, (element) => enhance(element), {
        id: "dfp-code-chrome",
        onlyStream: true,
      });
    },
  };
}
