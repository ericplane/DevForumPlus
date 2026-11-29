import { charge, type DfpModule } from "../../core/registry";
import type { PluginApi } from "../types";
import { decorateCooked } from "../decorate";
import { looksLikeLuauText } from "../../luau/sniff";
import { exceedsAnalysisLimit } from "../../luau/analysis-limit";
export { exceedsAnalysisLimit } from "../../luau/analysis-limit";
import {
  detect,
  inferLocalTypes,
  isTypePosition,
  isAnnotationColon,
  isFunctionNameSite,
  declaredNames,
  exprTypeBefore,
  GLOBAL_TYPES,
  type Finding,
} from "../../luau/detect";
import {
  DOC_CLASSES,
  DOC_DATATYPES,
  DOC_NAMESPACES,
  DOC_ENUMS,
  DOC_BARE_GLOBALS,
  DOC_GLOBAL_PAGE,
} from "../../luau/docs-names.generated";
import { tokenize, type Token, type TokenKind } from "../../luau/tokenizer";

const DOCS_ROOT = "https://create.roblox.com/docs/reference/engine/";

// Luau in posts: correct highlighting, deprecated API marks and Creator Docs links.
// Findings are only an underline and a hover, since authors can't edit old posts.

const PROCESSED = "data-dfp-code";

/** Fenced blocks carry `lang-lua`; unfenced ones have no class and must look like Luau. */
function isLuauBlock(code: HTMLElement): boolean {
  const cls = code.className;
  if (/lang-(lua|luau)\b/.test(cls)) return true;
  if (cls.trim() !== "") return false;
  return looksLikeLuauText(code.textContent ?? "");
}

const KIND_CLASS: Partial<Record<TokenKind, string>> = {
  keyword: "dfp-tok-kw",
  builtin: "dfp-tok-builtin",
  legacy: "dfp-tok-legacy",
  string: "dfp-tok-str",
  number: "dfp-tok-num",
  comment: "dfp-tok-com",
  operator: "dfp-tok-op",
  punct: "dfp-tok-op",
  // Never emitted by the tokenizer; `styleAt` assigns it by position.
  type: "dfp-tok-type",
};

/** Colours names after `:` as methods and after `.` as fields.
 * Done here, not in the tokenizer, since detect.ts relies on these staying `ident`. */
function memberClass(prevValue: string | undefined, kind: TokenKind): string | undefined {
  if (kind !== "ident" && kind !== "builtin") return undefined;
  if (prevValue === ":") return "dfp-tok-method";
  if (prevValue === ".") return "dfp-tok-prop";
  return undefined;
}

export interface SegmentPart {
  text: string;
  cls?: string;
}

export interface Segment {
  text: string;
  cls?: string;
  finding?: Finding;
  /** `"TweenService"` or `"TweenService.Create"`, resolved against the docs. */
  api?: string;
  /** Set when a finding spans several tokens: the pieces, each with its own colour. */
  parts?: SegmentPart[];
}

/** Index of the next/previous significant token, or -1. */
type Look = (i: number) => number;

/** The docs page the token at `i` names, as `Owner` or `Owner.Member`.
 * Decided by position, never spelling alone, so `local Skin = {}` links nothing. */
function apiRefAt(
  tokens: Token[],
  i: number,
  localTypes: Map<string, string>,
  declared: Set<string>,
  after: Look,
  before: Look,
): string | undefined {
  const t = tokens[i]!;

  // ── A class name inside a string the engine treats as a class name ───────
  if (t.kind === "string") {
    const openIdx = before(i);
    const fnIdx = openIdx >= 0 && tokens[openIdx]!.value === "(" ? before(openIdx) : -1;
    if (fnIdx >= 0 && CLASS_STRING_FNS.has(tokens[fnIdx]!.value)) {
      const name = t.value.slice(1, -1);
      if (DOC_CLASSES.has(name)) return name;
    }
    return undefined;
  }

  if (t.kind !== "ident" && t.kind !== "builtin" && t.kind !== "legacy") return undefined;

  const prevIdx = before(i);
  const nextIdx = after(i);
  const prev = prevIdx >= 0 ? tokens[prevIdx]! : null;
  const next = nextIdx >= 0 ? tokens[nextIdx]! : null;
  const afterDot = prev?.value === "." || prev?.value === ":";
  // The `:` in `local hum: Humanoid` is an annotation, not a method call.
  const isReceiver =
    next?.value === "." || (next?.value === ":" && !isAnnotationColon(tokens, nextIdx));

  // ── Member of something whose owner is known ─────────────────────────────
  if (afterDot) {
    // `exprTypeBefore` first, as it also resolves call receivers like `:GetService("X").Y`.
    const recvIdx = before(prevIdx);
    const owner =
      exprTypeBefore(tokens, prevIdx, localTypes) ??
      (recvIdx >= 0 ? ownerOf(tokens[recvIdx]!, localTypes, declared) : undefined);
    if (!owner) return undefined;

    // `Enum.KeyCode`: the enum's own page, not a member of `Enum`.
    if (owner === "Enum" && DOC_ENUMS.has(t.value)) return t.value;

    // `game.Players` names the Players service, not a DataModel member.
    if (owner === "DataModel" && DOC_CLASSES.has(t.value)) return t.value;

    return `${owner}.${t.value}`;
  }

  // ── A namespace or class used as a receiver ──────────────────────────────
  if (isReceiver) {
    // An inferred local type outranks spelling: `part.Anchored` links `part` to Part.
    const local = localTypes.get(t.value);
    if (local) return DOC_CLASSES.has(local) ? local : undefined;
    // A name the snippet declares itself is never resolved by spelling.
    if (declared.has(t.value)) return undefined;
    if (DOC_CLASSES.has(t.value) || DOC_DATATYPES.has(t.value) || DOC_NAMESPACES.has(t.value)) {
      return t.value;
    }
    // `game`, `workspace` and `script` are objects: link the class they are.
    const g = GLOBAL_TYPES[t.value];
    if (g && DOC_CLASSES.has(g)) return g;
    return undefined;
  }

  // ── A bare global: `print`, `pcall`, `tick`, `warn`, `require` ───────────
  // Never where it is assigned, nor once the block declares the name.
  if (DOC_BARE_GLOBALS.has(t.value) && !declared.has(t.value)) {
    const assigned = next?.kind === "operator" && next.value === "=";
    if (!assigned) return `globals.${t.value}`;
  }

  return undefined;
}

/** The Creator Docs URL for an API reference, which must work without the hover card. */
export function docsUrl(api: string): string {
  const [owner, member] = api.split(".") as [string, string?];
  const hash = member ? `#${member}` : "";
  if (owner === "globals" && member) {
    const page = DOC_GLOBAL_PAGE[member] ?? "RobloxGlobals";
    return `${DOCS_ROOT}globals/${page}#${member}`;
  }
  if (DOC_CLASSES.has(owner)) return `${DOCS_ROOT}classes/${owner}${hash}`;
  if (DOC_DATATYPES.has(owner)) return `${DOCS_ROOT}datatypes/${owner}${hash}`;
  if (DOC_NAMESPACES.has(owner)) return `${DOCS_ROOT}libraries/${owner}${hash}`;
  if (DOC_ENUMS.has(owner)) return `${DOCS_ROOT}enums/${owner}${hash}`;
  return `${DOCS_ROOT}classes/${owner}${hash}`;
}

/** Functions whose string argument is a class name. */
const CLASS_STRING_FNS = new Set([
  "new",
  "GetService",
  "IsA",
  "FindFirstChildOfClass",
  "FindFirstChildWhichIsA",
  "FindFirstAncestorOfClass",
  "FindFirstAncestorWhichIsA",
  "GetPropertyChangedSignal",
]);

/** What class, datatype, namespace or enum does this receiver denote? */
function ownerOf(
  recv: Token,
  localTypes: Map<string, string>,
  declared: Set<string>,
): string | undefined {
  if (recv.kind !== "ident" && recv.kind !== "builtin" && recv.kind !== "legacy") return undefined;
  const v = recv.value;
  // `Enum` is a marker, not a page; the caller reads the next part.
  if (v === "Enum") return "Enum";
  const local = localTypes.get(v);
  if (local && DOC_CLASSES.has(local)) return local;
  // A name the snippet declared is its own, not the engine class of that name.
  if (declared.has(v)) return undefined;
  if (DOC_NAMESPACES.has(v) || DOC_DATATYPES.has(v) || DOC_CLASSES.has(v)) return v;
  // `KeyCode` as the receiver in `Enum.KeyCode.Space`.
  if (DOC_ENUMS.has(v)) return v;
  const g = GLOBAL_TYPES[v];
  if (g && DOC_CLASSES.has(g)) return g;
  return undefined;
}

/** A block's styled segments; a finding wins over a token's colour where they overlap. */
export function segment(source: string): Segment[] {
  const tokens = tokenize(source);
  const findings = detect(source);
  const localTypes = inferLocalTypes(tokens);
  const declared = declaredNames(tokens);
  const findingAt = new Map<number, Finding>();
  for (const f of findings) findingAt.set(f.start, f);

  // Indices, not tokens, so no walk needs a slow `tokens.indexOf()`.
  const after: Look = (i) => {
    for (let j = i + 1; j < tokens.length; j++) {
      const k = tokens[j]!.kind;
      if (k !== "whitespace" && k !== "comment") return j;
    }
    return -1;
  };
  const before: Look = (i) => {
    for (let j = i - 1; j >= 0; j--) {
      const k = tokens[j]!.kind;
      if (k !== "whitespace" && k !== "comment") return j;
    }
    return -1;
  };

  /** A token's colour class and docs reference, worked out together. */
  const styleAt = (i: number): { cls?: string; ref?: string } => {
    const t = tokens[i]!;
    const prevIdx = before(i);

    // A function's own name is a declaration: one colour, and never a docs link.
    if (isFunctionNameSite(tokens, i)) return { cls: "dfp-tok-fn" };

    // Names in a type annotation, like `Humanoid` in `local h: Humanoid`, link the type.
    const isNameKind = t.kind === "ident" || t.kind === "builtin" || t.kind === "legacy";
    if (isNameKind && isTypePosition(tokens, i, prevIdx)) {
      return { cls: "dfp-tok-type", ref: typeRef(t, declared) };
    }

    // A legacy name the block declares itself, like `local stats`, is an ordinary name.
    const kind: TokenKind = t.kind === "legacy" && declared.has(t.value) ? "ident" : t.kind;
    return {
      cls: memberClass(prevIdx >= 0 ? tokens[prevIdx]!.value : undefined, kind) ?? KIND_CLASS[kind],
      ref: apiRefAt(tokens, i, localTypes, declared, after, before),
    };
  };

  const out: Segment[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    const finding = findingAt.get(t.start);
    if (finding && finding.end >= t.end) {
      // A finding can span tokens, like the `, workspace` in `Instance.new("Part", workspace)`:
      // one segment for one underline, with each token keeping its colour.
      const first = styleAt(i);
      const parts: SegmentPart[] = [{ text: t.value, cls: first.cls }];
      let text = t.value;
      while (i + 1 < tokens.length && tokens[i + 1]!.end <= finding.end) {
        i++;
        text += tokens[i]!.value;
        parts.push({ text: tokens[i]!.value, cls: styleAt(i).cls });
      }
      // A single-token finding keeps its docs reference; a multi-token one names no API.
      out.push(
        parts.length === 1
          ? { text, cls: first.cls, finding, api: first.ref }
          : { text, finding, parts },
      );
      continue;
    }

    const { cls, ref } = styleAt(i);
    out.push({ text: t.value, cls, api: ref });
  }

  return out;
}

/** The docs page for a name used as a type, unless the snippet declares that name. */
function typeRef(t: Token, declared: Set<string>): string | undefined {
  const v = t.value;
  if (declared.has(v)) return undefined;
  if (DOC_CLASSES.has(v) || DOC_DATATYPES.has(v) || DOC_ENUMS.has(v)) return v;
  return undefined;
}

/** A mark the renderer placed, with the docs reference its token resolved to. */
export interface Mark {
  finding: Finding;
  api?: string;
}

interface RenderOptions {
  /** Emit docs anchors; off in the composer preview, where each re-cook would redo them. */
  anchors: boolean;
}

/** The native tooltip on a mark, and the no-JS fallback on a note chip. */
function markTitle(replacement: string | null, why: string): string {
  return replacement ? `Deprecated — use ${replacement}. ${why}` : `Deprecated. ${why}`;
}

function renderBlock(code: HTMLElement, opts: RenderOptions = { anchors: true }): Mark[] {
  const source = code.textContent ?? "";
  const segments = segment(source);
  const frag = document.createDocumentFragment();
  const found: Mark[] = [];

  for (const seg of segments) {
    const link = opts.anchors ? seg.api : undefined;
    if (!seg.finding && !seg.cls && link === undefined) {
      frag.appendChild(document.createTextNode(seg.text));
      continue;
    }

    if (seg.finding) {
      found.push({ finding: seg.finding, api: seg.api });
      const mark = document.createElement("span");
      mark.className = `dfp-dep dfp-dep--${seg.finding.entry.severity}`;
      if (seg.cls) mark.classList.add(seg.cls);
      if (seg.parts) {
        // Nested spans keep each token's colour under the underline.
        // Elements and text nodes only, never innerHTML: this is post content.
        for (const part of seg.parts) {
          if (!part.cls) {
            mark.appendChild(document.createTextNode(part.text));
            continue;
          }
          const piece = document.createElement("span");
          piece.className = part.cls;
          piece.textContent = part.text;
          mark.appendChild(piece);
        }
      } else {
        mark.textContent = seg.text;
      }
      const { replacement, why } = seg.finding.entry;
      // docs-card.ts reads these; `title` is the no-JS fallback.
      // `dfpGroup` is the chip label, which can differ from the mark's own text.
      mark.setAttribute("title", markTitle(replacement, why));
      mark.dataset["dfpReplacement"] = replacement ?? "";
      mark.dataset["dfpWhy"] = why;
      mark.dataset["dfpGroup"] = seg.finding.text;
      if (seg.api) mark.dataset["dfpApi"] = seg.api;
      frag.appendChild(mark);
      continue;
    }

    if (link !== undefined) {
      const a = document.createElement("a");
      a.textContent = seg.text;
      if (seg.cls) a.className = seg.cls;
      // The isolated world's hover card finds these by attribute, through the shared DOM.
      a.dataset["dfpApi"] = link;

      // Only owner-level references are linked here. Member ones ship without an href
      // until the isolated world confirms them against the member index.
      if (!link.includes(".")) {
        a.className = `dfp-doc-link${seg.cls ? ` ${seg.cls}` : ""}`;
        a.href = docsUrl(link);
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.title = `${link} — Creator Docs`;
      }
      frag.appendChild(a);
      continue;
    }

    const span = document.createElement("span");
    span.className = seg.cls!;
    span.textContent = seg.text;
    frag.appendChild(span);
  }

  code.replaceChildren(frag);
  return found;
}

/** One distinct issue in a block, and how often it occurs. */
export interface FindingGroup {
  /** The chip text, like `wait`; also each mark's `data-dfp-group`. */
  label: string;
  count: number;
  replacement: string | null;
  why: string;
  /** From the first mark in the group that resolved, like `globals.wait`. */
  api?: string;
}

/** Groups marks by what they name, most frequent first; ties keep first-seen order. */
export function groupMarks(marks: readonly Mark[]): FindingGroup[] {
  const groups = new Map<string, FindingGroup>();
  for (const m of marks) {
    const label = m.finding.text;
    const g = groups.get(label);
    if (g) {
      g.count++;
      g.api ??= m.api;
      continue;
    }
    groups.set(label, {
      label,
      count: 1,
      replacement: m.finding.entry.replacement,
      why: m.finding.entry.why,
      api: m.api,
    });
  }
  return [...groups.values()].sort((a, b) => b.count - a.count);
}

/** Chips shown before the note folds the rest into `+N more`. */
const NOTE_LIMIT = 3;

/** On the mark a chip scrolled to, briefly. code-marks.css draws it. */
const FLASH = "dfp-dep--flash";
const FLASH_MS = 1400;

/** A note above the block with a chip per finding; one tab stop, arrow keys between chips.
 * Before the `<pre>`, not inside, so Discourse's copy and fullscreen leave it out. */
function addSummary(pre: HTMLElement, marks: readonly Mark[]): void {
  if (marks.length === 0) return;

  const groups = groupMarks(marks);
  const shown = groups.slice(0, NOTE_LIMIT);
  const hidden = groups.length - shown.length;

  const bar = document.createElement("div");
  bar.className = "dfp-code-note";
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", "Deprecated API findings in this code block");

  shown.forEach((g, i) => {
    if (i > 0) bar.appendChild(document.createTextNode(" · "));
    bar.appendChild(findingChip(pre, g, i === 0));
  });
  if (hidden > 0) bar.appendChild(document.createTextNode(` · +${hidden} more`));
  bar.appendChild(document.createTextNode(" — hover or Tab for details"));

  bar.addEventListener("keydown", (e) => roveChips(bar, e));
  bar.addEventListener("pointerenter", () => syncFold(bar, pre));
  bar.addEventListener("focusin", () => syncFold(bar, pre));

  pre.parentElement?.insertBefore(bar, pre);
}

function findingChip(pre: HTMLElement, g: FindingGroup, first: boolean): HTMLButtonElement {
  const chip = document.createElement("button");
  chip.type = "button";
  chip.className = "dfp-code-finding";
  chip.textContent = g.count > 1 ? `${g.label} ×${g.count}` : g.label;
  chip.tabIndex = first ? 0 : -1;
  chip.title = markTitle(g.replacement, g.why);
  chip.dataset["dfpGroup"] = g.label;
  chip.dataset["dfpReplacement"] = g.replacement ?? "";
  chip.dataset["dfpWhy"] = g.why;
  if (g.api) chip.dataset["dfpApi"] = g.api;
  chip.addEventListener("click", () => revealMark(pre, g.label));
  return chip;
}

/** Arrow keys move between chips; Tab leaves the note. */
function roveChips(bar: HTMLElement, e: KeyboardEvent): void {
  const chips = [...bar.querySelectorAll<HTMLElement>(".dfp-code-finding")];
  const from = chips.indexOf(e.target as HTMLElement);
  if (from < 0 || chips.length < 2) return;
  let to: number;
  switch (e.key) {
    case "ArrowRight":
    case "ArrowDown":
      to = (from + 1) % chips.length;
      break;
    case "ArrowLeft":
    case "ArrowUp":
      to = (from - 1 + chips.length) % chips.length;
      break;
    case "Home":
      to = 0;
      break;
    case "End":
      to = chips.length - 1;
      break;
    default:
      return;
  }
  e.preventDefault();
  chips[from]!.tabIndex = -1;
  chips[to]!.tabIndex = 0;
  chips[to]!.focus();
}

/** Bring the first mark of a group on screen, through the collapse if need be. */
function revealMark(pre: HTMLElement, label: string): void {
  let mark: HTMLElement | null = null;
  for (const m of pre.querySelectorAll<HTMLElement>(".dfp-dep")) {
    if (m.dataset["dfpGroup"] === label) {
      mark = m;
      break;
    }
  }
  if (!mark) return;

  // Expand through code-chrome's button, so its label stays right.
  if (pre.classList.contains("dfp-code--clipped")) {
    const expand = pre.nextElementSibling as HTMLElement | null;
    if (expand?.classList.contains("dfp-code-expand")) expand.click();
  }

  mark.scrollIntoView({ block: "center" });
  const target = mark;
  target.classList.add(FLASH);
  setTimeout(() => target.classList.remove(FLASH), FLASH_MS);
}

/** "N below the fold", counted on each hover or focus; layout reads 0 in the decorator. */
function syncFold(bar: HTMLElement, pre: HTMLElement): void {
  let fold = bar.querySelector<HTMLElement>(".dfp-code-note__fold");
  if (!pre.classList.contains("dfp-code--clipped")) {
    fold?.remove();
    return;
  }
  const limit = pre.clientHeight;
  let below = 0;
  for (const m of pre.querySelectorAll<HTMLElement>(".dfp-dep")) {
    if (m.offsetTop + m.offsetHeight > limit) below++;
  }
  if (below === 0) {
    fold?.remove();
    return;
  }
  if (!fold) {
    fold = document.createElement("span");
    fold.className = "dfp-code-note__fold";
    bar.appendChild(fold);
  }
  fold.textContent = `${below} below the fold`;
}

function enhance(root: HTMLElement): void {
  const blocks = root.querySelectorAll<HTMLElement>("pre > code");
  for (const code of blocks) {
    if (code.hasAttribute(PROCESSED)) continue;
    code.setAttribute(PROCESSED, "1");
    if (!isLuauBlock(code)) continue;

    if (exceedsAnalysisLimit(code.textContent ?? "")) {
      const pre = code.parentElement;
      if (pre?.tagName === "PRE") {
        const note = document.createElement("div");
        note.className = "dfp-code-note dfp-code-limit";
        note.textContent = "This large code block keeps the forum’s highlighting to keep scrolling responsive. The original code remains available.";
        pre.after(note);
      }
      continue;
    }

    // Rendered from the text, so any highlight.js markup is replaced, not nested.
    const marks = renderBlock(code);
    code.classList.add("dfp-luau");

    const pre = code.parentElement;
    if (pre?.tagName === "PRE") addSummary(pre, marks);
  }
}

// ── Composer preview ─────────────────────────────────────────────────────────
// Highlight and marks only, debounced. Its own hook, not `decorateCooked`: no sweeps,
// no budget strikes while the author types, and a guard that survives hljs rewrites.

const PREVIEW = ".d-editor-preview";
const PREVIEW_DEBOUNCE_MS = 300;
const PREVIEW_MAX_LINES = 400;
/** Accounting key for preview work: reported by `moduleWork()`, never budgeted. */
const PREVIEW_OWNER = "code-intel:preview";

const previewTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();
const previewObservers = new WeakMap<HTMLElement, MutationObserver>();

function onPreviewCooked(element: HTMLElement): void {
  const preview = element.closest<HTMLElement>(PREVIEW);
  if (!preview) return;
  watchPreview(preview);
  schedulePreview(preview);
}

function watchPreview(preview: HTMLElement): void {
  if (previewObservers.has(preview)) return;
  const observer = new MutationObserver(() => schedulePreview(preview));
  observer.observe(preview, { childList: true, subtree: true });
  previewObservers.set(preview, observer);
}

/** Called from the timer, since an observer never hears of its target's removal.
 * One left behind does not leak: observers hold their targets weakly. */
function unwatchPreview(preview: HTMLElement): void {
  previewObservers.get(preview)?.disconnect();
  previewObservers.delete(preview);
}

function schedulePreview(preview: HTMLElement): void {
  const pending = previewTimers.get(preview);
  if (pending !== undefined) clearTimeout(pending);
  previewTimers.set(
    preview,
    setTimeout(() => {
      previewTimers.delete(preview);
      if (!preview.isConnected) {
        unwatchPreview(preview);
        return;
      }
      const t0 = performance.now();
      try {
        enhancePreview(preview);
      } catch {
        // A half-typed snippet must never break the composer.
      } finally {
        // Drop the records our own render made, or each pass would schedule another.
        // Safe: nothing else writes to the preview during this task.
        previewObservers.get(preview)?.takeRecords();
        charge(PREVIEW_OWNER, performance.now() - t0);
      }
    }, PREVIEW_DEBOUNCE_MS),
  );
}

/** Still ours: every element child has a `dfp-` class, so text-only renders pass too. */
function isRendered(code: HTMLElement): boolean {
  if (!code.classList.contains("dfp-luau")) return false;
  for (const child of code.children) {
    if (!child.className.includes("dfp-")) return false;
  }
  return true;
}

/** One pass over a composer preview, returning the blocks rendered. Exported for the test. */
export function enhancePreview(root: HTMLElement): number {
  let rendered = 0;
  for (const code of root.querySelectorAll<HTMLElement>("pre > code")) {
    if (isRendered(code) || !isLuauBlock(code)) continue;
    if (exceedsAnalysisLimit(code.textContent ?? "", PREVIEW_MAX_LINES)) continue;
    renderBlock(code, { anchors: false });
    code.classList.add("dfp-luau");
    rendered++;
  }
  return rendered;
}

export function codeIntel(api: PluginApi): DfpModule {
  return {
    id: "code-intel",
    // Budgeted per second, so a long topic's many small snippets don't add up to a strike.
    budgetMs: 250,
    budgetWindowMs: 1_000,

    install() {
      // decorateCooked also covers posts rendered before install, like a refresh's first screen.
      decorateCooked(api, (element) => enhance(element), {
        id: "dfp-code-intel",
        onlyStream: true,
      });

      // Without `onlyStream`, the raw hook also reaches the composer preview.
      api.decorateCookedElement((element) => onPreviewCooked(element), {
        id: "dfp-code-intel-preview",
      });
    },
  };
}
