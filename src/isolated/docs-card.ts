import {
  DOC_CLASSES,
  DOC_DATATYPES,
  DOC_NAMESPACES,
  DOC_ENUMS,
  docGroupOf,
  type DocGroup,
} from "../luau/docs-names.generated";

// Creator Docs hover cards for the API names and deprecation marks code-intel writes.
// Shards ship with the extension, so a hover makes no network request.

const ATTR = "data-dfp-api";

/** A docs page outside the API index, by path; the worker reads its title (no CORS). */
const PAGE_ATTR = "data-dfp-docs";

/** A deprecation mark or a findings chip; code-intel writes both. */
const DEP_SEL = ".dfp-dep, .dfp-code-finding";
/** Marks alone: the only thing a tap opens, since links and chips keep their own tap. */
const MARK_SEL = ".dfp-dep";
const REPLACEMENT_ATTR = "data-dfp-replacement";
const WHY_ATTR = "data-dfp-why";

/** What a mark or chip has for a card to say, or null when it has nothing. */
function depMessage(el: Element): { replacement: string; why: string } | null {
  const replacement = (el.getAttribute(REPLACEMENT_ATTR) ?? "").trim();
  const why = (el.getAttribute(WHY_ATTR) ?? "").trim();
  return replacement || why ? { replacement, why } : null;
}

/** Drops a mark's native tooltip once the card speaks for it, so the two never stack. */
export function dropTitle(el: HTMLElement): void {
  if (el.matches(DEP_SEL) && depMessage(el)) el.removeAttribute("title");
}

/** Everything a pointer or the focus ring can open a card for. */
const HOVER_SEL = `[${ATTR}], [${PAGE_ATTR}], ${DEP_SEL}`;

const targetOf = (t: EventTarget | null, sel: string): HTMLElement | null =>
  ((t as Element | null)?.closest?.(sel) as HTMLElement | null) ?? null;

/** The target a `mouseout`/`focusout` left, or null when the move stayed inside it.
 * A multi-token mark has child spans, and each child edge fires its own mouseout. */
export function targetLeft(from: EventTarget | null, to: EventTarget | null): HTMLElement | null {
  const el = targetOf(from, HOVER_SEL);
  if (!el) return null;
  return targetOf(to, HOVER_SEL) === el ? null : el;
}

/** path → its metadata, or null once known unavailable. */
const pageMeta = new Map<string, { title: string; description: string } | null>();

async function loadPageMeta(path: string) {
  const hit = pageMeta.get(path);
  if (hit !== undefined) return hit;
  let meta: { title: string; description: string } | null = null;
  try {
    meta = (await chrome.runtime.sendMessage({ type: "dfp:docs-page", path })) ?? null;
  } catch {
    // Worker asleep mid-flight, or the extension was reloaded under us.
  }
  pageMeta.set(path, meta);
  return meta;
}

/** A fragment, so each line is a direct child of the card for `describe()` to read. */
function buildPageCard(meta: { title: string; description: string }, path: string): DocumentFragment {
  const wrap = document.createDocumentFragment();
  wrap.appendChild(el("div", "dfp-doc-page__title", meta.title));
  // The section from the path, like "Art / Characters", tells a guide from a reference.
  const section = path
    .replace(/^\/(?:[a-z]{2}-[a-z]{2}\/)?docs\/?/, "")
    .split("/")
    .slice(0, -1)
    .map(crumb)
    .join(" / ");
  if (section) wrap.appendChild(el("div", "dfp-doc-page__section", section));
  if (meta.description) wrap.appendChild(el("div", "dfp-doc-page__desc", meta.description));
  return wrap;
}

/* Slugs that are initialisms, so `ui` reads "UI" and not "Ui". */
const INITIALISMS = new Set(["ui", "gui", "ugc", "vr", "api", "ai", "npc", "3d"]);

/** One path segment as a sentence-case label: `cloud-services` → "Cloud services". */
function crumb(slug: string): string {
  const words = slug.split("-").map((w) => (INITIALISMS.has(w) ? w.toUpperCase() : w));
  const text = words.join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const OPEN_DELAY = 220;
const CLOSE_DELAY = 140;

/** Mirrors the kind codes in scripts/build-docs-index.ts, in the same order. */
const KIND_LABEL = [
  "Property",
  "Method",
  "Event",
  "Callback",
  "Function",
  "Constructor",
  "Constant",
  "Operator",
] as const;

const F_DEPRECATED = 1;
const F_YIELDS = 2;
const F_SECURITY = 4;
const F_READONLY = 8;

type Param = [name: string, type: string, def?: string];
type Member = [
  kind?: number,
  params?: Param[],
  returns?: string[],
  summary?: string,
  flags?: number,
];

interface Shard {
  s: string;
  i?: string;
  f?: number;
  m: Record<string, Member>;
}

const DOCS_ROOT = "https://create.roblox.com/docs/reference/engine/";

/** Shards are immutable build output, so one fetch per owner is enough. */
const cache = new Map<string, Promise<Shard | null>>();

function loadShard(group: DocGroup, name: string): Promise<Shard | null> {
  const key = `${group}/${name}`;
  let hit = cache.get(key);
  if (!hit) {
    hit = fetch(chrome.runtime.getURL(`docs/${group}/${name}.json`))
      .then((r) => (r.ok ? (r.json() as Promise<Shard>) : null))
      .catch(() => null);
    cache.set(key, hit);
  }
  return hit;
}

/** Every group that documents this name; a few, like `Instance`, are in two. */
function groupsFor(owner: string): DocGroup[] {
  const out: DocGroup[] = [];
  if (DOC_CLASSES.has(owner)) out.push("c");
  if (DOC_DATATYPES.has(owner)) out.push("d");
  if (DOC_NAMESPACES.has(owner)) out.push("g");
  if (DOC_ENUMS.has(owner)) out.push("e");
  return out;
}

async function resolve(
  owner: string,
  member: string | null,
): Promise<{ shard: Shard; member?: Member; from?: string } | null> {
  const groups = owner === "globals" ? (["g"] as DocGroup[]) : groupsFor(owner);
  if (!groups.length) return null;

  let first: Shard | null = null;
  for (const group of groups) {
    const shard = await loadShard(group, owner);
    if (!shard) continue;
    first ??= shard;
    if (!member) return { shard };

    // Creator Docs doesn't repeat inherited members, so walk the inheritance chain.
    let cur: Shard | null = shard;
    let curName = owner;
    for (let depth = 0; cur && depth < 24; depth++) {
      const hit = cur.m[member];
      if (hit) {
        return { shard, member: hit, from: curName === owner ? undefined : curName };
      }
      const parent: string | undefined = cur.i;
      if (!parent || !DOC_CLASSES.has(parent)) break;
      curName = parent;
      cur = await loadShard("c", parent);
    }
  }

  // A real owner with an unknown member (likely the author's own field): show the owner.
  return first ? { shard: first } : null;
}

// ── Rendering ───────────────────────────────────────────────────────────────

let host: HTMLDivElement | null = null;
let shadow: ShadowRoot | null = null;
let card: HTMLDivElement | null = null;
let openFor: Element | null = null;
/** The element currently carrying the card's `aria-description`. */
let described: Element | null = null;
let openTimer = 0;
let closeTimer = 0;
/** Bumped on every hover so a slow shard cannot render over a newer one. */
let generation = 0;

// Custom properties cross the shadow root, so DFP tokens apply; fallbacks are dark theme.
// Fill stays surface-2: build-tokens.ts checks the signature colours against it.
// Comments inside this sheet ship in isolated.js, which has a gzip budget.
const CARD_CSS = `
:host { all: initial; }
.card {
  position: fixed;
  z-index: 2147483000;
  max-width: min(26rem, calc(100vw - 16px));
  padding: 12px 16px;
  border-radius: var(--dfp-r-sm, 8px);
  border: 1px solid var(--dfp-stroke-default, var(--dfp-border, #2b2e34));
  background: var(--dfp-surface-2, #1c1f25);
  color: var(--dfp-text, #eff4fc);
  box-shadow: 0 6px 20px rgb(0 0 0 / 0.16), 0 4px 16px rgb(0 0 0 / 0.12);
  font-family: var(--dfp-font, BuilderSans, "Builder Sans", system-ui, sans-serif);
  font-size: calc(14px * var(--dfp-font-scale, 1));
  line-height: 1.4;
  opacity: 0;
  transform: translateY(-2px);
  transition:
    opacity var(--dfp-dur-1, 120ms) var(--dfp-ease, ease),
    transform var(--dfp-dur-1, 120ms) var(--dfp-ease, ease);
  pointer-events: auto;
}
.card[data-shown="1"] { opacity: 1; transform: none; }
.head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.name {
  font-size: calc(16px * var(--dfp-font-scale, 1));
  font-weight: 700;
  color: var(--dfp-text, #eff4fc);
  word-break: break-word;
}
.owner { color: var(--dfp-text-2, #b4b8c0); font-weight: 400; }
/* The forum loads Builder Mono at 400 only, so bold would be synthesised. */
.name .use { font-weight: 400; color: var(--dfp-text-2, #b4b8c0); }
.name code {
  font-family: var(--dfp-mono, ui-monospace, monospace);
  font-size: 0.875em;
  font-weight: 400;
}
.kind, .flag {
  display: inline-block;
  padding: 4px 8px;
  border-radius: 999px;
  background: var(--dfp-shift-300, color-mix(in oklab, var(--dfp-text, #eff4fc) 12%, transparent));
  color: var(--dfp-text, #eff4fc);
  font-size: calc(12px * var(--dfp-font-scale, 1));
  font-weight: 600;
  line-height: calc(16px * var(--dfp-font-scale, 1));
  white-space: nowrap;
}
.flag.dep {
  background: var(--dfp-deprecated-soft, #422018);
  color: color-mix(in oklab, var(--dfp-deprecated, #ffc4b5) 80%, var(--dfp-text, #eff4fc));
}
.flag.yield {
  background: var(--dfp-warning-soft, #3b2706);
  color: var(--dfp-warning-on-tint, color-mix(in oklab, var(--dfp-warning, #e19900) 80%, var(--dfp-text, #eff4fc)));
}
.sig {
  margin-top: 8px;
  padding: 8px 12px;
  border: 1px solid var(--dfp-stroke-default, var(--dfp-border, #2b2e34));
  border-radius: 4px;
  font-family: var(--dfp-mono, ui-monospace, monospace);
  font-size: calc(13px * var(--dfp-font-scale, 1));
  color: var(--dfp-text, #eff4fc);
  word-break: break-word;
}
/* Code colours, not status ones, so names match the code block under the card. */
.sig .p { color: var(--dfp-code-prop, #56eeff); }
.sig .t { color: var(--dfp-code-type, #25bfd5); }
.sum { margin-top: 8px; color: var(--dfp-text-2, #b4b8c0); }
.sum code {
  font-family: var(--dfp-mono, ui-monospace, monospace);
  font-size: 0.875em;
  color: var(--dfp-text, #eff4fc);
  background: var(--dfp-shift-400, color-mix(in oklab, var(--dfp-text, #eff4fc) 16%, transparent));
  border-radius: 4px;
  padding: 0 4px;
}
.flags { display: flex; gap: 8px; margin-top: 12px; flex-wrap: wrap; }
.foot {
  display: flex; justify-content: space-between; align-items: center;
  gap: 12px; margin-top: 12px; padding-top: 8px;
  border-top: 1px solid var(--dfp-stroke-default, var(--dfp-border, #2b2e34));
}
.inh {
  color: var(--dfp-text-2, #b4b8c0);
  font-size: calc(12px * var(--dfp-font-scale, 1));
  font-weight: 600;
}
a.more {
  color: var(--dfp-accent, #37b3ff);
  text-decoration: none;
  font-weight: 500;
  white-space: nowrap;
}
a.more:hover { text-decoration: underline; text-underline-offset: 4px; }

.dfp-doc-page__title {
  color: var(--dfp-text, #eff4fc);
  font-size: calc(16px * var(--dfp-font-scale, 1));
  font-weight: 700;
}
.dfp-doc-page__section {
  margin-top: 4px;
  color: var(--dfp-text-2, #b4b8c0);
  font-size: calc(12px * var(--dfp-font-scale, 1));
  font-weight: 600;
}
.dfp-doc-page__desc {
  margin-top: 8px;
  color: var(--dfp-text-2, #b4b8c0);
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 4;
  overflow: hidden;
}
/* Repeats tokens.css on purpose, so this sheet honours the motion setting on its own. */
:host([data-motion="off"]) .card { transition: none; }
@media (prefers-reduced-motion: reduce) {
  .card { transition: none; }
}
`;

function ensureHost(): HTMLDivElement {
  if (host?.isConnected) return host;
  host = document.createElement("div");
  host.id = "dfp-docs-card";
  // A shadow root keeps the forum's styles out and the card's styles in.
  shadow = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = CARD_CSS;
  card = document.createElement("div");
  card.className = "card";
  card.setAttribute("role", "tooltip");
  card.addEventListener("mouseenter", () => clearTimeout(closeTimer));
  card.addEventListener("mouseleave", scheduleClose);
  shadow.append(style, card);
  document.body.appendChild(host);
  return host;
}

function el(tag: string, cls?: string, text?: string): HTMLElement {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** `Create(tweenInfo: TweenInfo, propertyTable: table): Tween` */
function signature(name: string, m: Member): HTMLElement {
  const sig = el("div", "sig");
  const kind = m[0] ?? 0;
  const params = m[1] ?? [];
  const returns = m[2] ?? [];
  // Events count: their parameters are what the connected callback receives.
  const callable = kind === 1 || kind === 2 || kind === 3 || kind === 4 || kind === 5;

  sig.append(document.createTextNode(name));
  if (callable) {
    sig.append(document.createTextNode("("));
    params.forEach((p, i) => {
      if (i) sig.append(document.createTextNode(", "));
      sig.append(el("span", "p", p[0]));
      sig.append(document.createTextNode(": "));
      sig.append(el("span", "t", p[1]));
      if (p[2] !== undefined) sig.append(document.createTextNode(` = ${p[2]}`));
    });
    sig.append(document.createTextNode(")"));
  }
  if (returns.length) {
    sig.append(document.createTextNode(": "));
    sig.append(el("span", "t", returns.join(", ")));
  }
  return sig;
}

/** The signature line, or null when it would just repeat the title (`KeyCode.Space`). */
function signatureFor(name: string, m: Member): HTMLElement | null {
  const kind = m[0] ?? 0;
  const bare = (kind === 0 || kind === 6) && !(m[2] ?? []).length;
  return bare ? null : signature(name, m);
}

// The " " between flex children doesn't render, but keeps describe()'s words apart.
function flagRow(flags: number): HTMLElement | null {
  const row = el("div", "flags");
  if (flags & F_DEPRECATED) row.append(el("span", "flag dep", "Deprecated"), " ");
  if (flags & F_YIELDS) row.append(el("span", "flag yield", "Yields"), " ");
  if (flags & F_SECURITY) row.append(el("span", "flag sec", "Restricted"), " ");
  if (flags & F_READONLY) row.append(el("span", "flag ro", "Read-only"), " ");
  return row.childElementCount ? row : null;
}

function build(api: string, owner: string, member: string | null, r: {
  shard: Shard;
  member?: Member;
  from?: string;
}): DocumentFragment {
  const frag = document.createDocumentFragment();

  const head = el("div", "head");
  const name = el("div", "name");
  if (member && r.member) {
    name.append(el("span", "owner", `${owner}.`));
    name.append(document.createTextNode(member));
  } else {
    name.append(document.createTextNode(owner));
  }
  head.append(name);

  const kind = r.member ? KIND_LABEL[r.member[0] ?? 0] : shardKind(owner);
  if (kind) head.append(" ", el("span", "kind", kind));
  frag.append(head);

  if (r.member) {
    const sig = signatureFor(member!, r.member);
    if (sig) frag.append(sig);
    const sum = r.member[3];
    if (sum) frag.append(el("div", "sum", sum));
    const flags = flagRow((r.member[4] ?? 0) | (r.shard.f ?? 0));
    if (flags) frag.append(flags);
  } else {
    if (r.shard.s) frag.append(el("div", "sum", r.shard.s));
    const flags = flagRow(r.shard.f ?? 0);
    if (flags) frag.append(flags);
  }

  frag.append(footer(urlFor(api, owner, member), r.from ? `Inherited from ${r.from}` : ""));
  return frag;
}

/** The card's last line: a note on the left, the docs link on the right. */
function footer(href: string, note: string): HTMLElement {
  const foot = el("div", "foot");
  foot.append(el("span", "inh", note), " ");
  const link = document.createElement("a");
  link.className = "more";
  link.href = href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = "Creator Docs ↗";
  foot.append(link);
  return foot;
}

// ── Deprecation cards ───────────────────────────────────────────────────────

/** `data-dfp-why` split at backtick pairs into code and prose; text only, never markup. */
export function whyParts(why: string): { code: boolean; text: string }[] {
  const out: { code: boolean; text: string }[] = [];
  // Captured groups land at the odd indices of a split.
  why.split(/`([^`]+)`/).forEach((text, i) => {
    if (text) out.push({ code: i % 2 === 1, text });
  });
  return out;
}

/** Heads with the replacement, not the mark's text (which can be just `, workspace`). */
function buildDepCard(replacement: string, why: string, docs: DepDocs | null): DocumentFragment {
  const frag = document.createDocumentFragment();

  const head = el("div", "head");
  head.append(el("span", "flag dep", "Deprecated"));
  // Strip stray backticks so they don't show inside the code.
  const rep = replacement.replace(/^`|`$/g, "");
  if (rep) {
    const name = el("div", "name");
    name.append(el("span", "use", "Use "), el("code", undefined, rep));
    head.append(" ", name);
  }
  frag.append(head);

  // The full `Owner.Member`: this head names the replacement, not whose call it is.
  const sig = docs?.member ? signatureFor(docs.name, docs.member) : null;
  if (sig) frag.append(sig);

  const sum = el("div", "sum");
  for (const part of whyParts(why)) {
    sum.append(part.code ? el("code", undefined, part.text) : document.createTextNode(part.text));
  }
  if (sum.hasChildNodes()) frag.append(sum);

  if (docs) frag.append(footer(docs.href, ""));
  return frag;
}

/** `Owner.Member` → its parts, or null when the owner is not in the packaged index.
 * Posts can carry this attribute too, so check before anything becomes a path. */
function parseApi(api: string): { owner: string; member: string | null } | null {
  const dot = api.indexOf(".");
  const owner = dot === -1 ? api : api.slice(0, dot);
  const member = dot === -1 ? null : api.slice(dot + 1);
  if (owner !== "globals" && !docGroupOf(owner)) return null;
  if (member && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(member)) return null;
  return { owner, member };
}

/** What a mark's `data-dfp-api` resolved to; the dep card's footer and signature. */
interface DepDocs {
  href: string;
  /** The name the signature leads with: `Instance.new`, or `wait` for a global. */
  name: string;
  member: Member | null;
}

/** Docs link and member entry for a mark's API; an unknown member links the owner page. */
async function docsFor(api: string): Promise<DepDocs | null> {
  const parsed = parseApi(api);
  if (!parsed) return null;
  const r = await resolve(parsed.owner, parsed.member);
  if (!r) return null;
  const member = r.member ? parsed.member : null;
  // `wait`, not `globals.wait`: the namespace is an index detail, as in build().
  const name = !member ? parsed.owner : parsed.owner === "globals" ? member : `${parsed.owner}.${member}`;
  return { href: urlFor(api, parsed.owner, member), name, member: r.member ?? null };
}

function shardKind(owner: string): string | null {
  if (DOC_CLASSES.has(owner)) return "Class";
  if (DOC_DATATYPES.has(owner)) return "Data type";
  if (DOC_NAMESPACES.has(owner)) return "Library";
  if (DOC_ENUMS.has(owner)) return "Enum";
  return null;
}

function urlFor(api: string, owner: string, member: string | null): string {
  const hash = member ? `#${member}` : "";
  if (api.startsWith("globals.")) return `${DOCS_ROOT}globals/RobloxGlobals${hash}`;
  if (DOC_CLASSES.has(owner)) return `${DOCS_ROOT}classes/${owner}${hash}`;
  if (DOC_DATATYPES.has(owner)) return `${DOCS_ROOT}datatypes/${owner}${hash}`;
  if (DOC_NAMESPACES.has(owner)) return `${DOCS_ROOT}libraries/${owner}${hash}`;
  if (DOC_ENUMS.has(owner)) return `${DOCS_ROOT}enums/${owner}${hash}`;
  return DOCS_ROOT;
}

/** Keep the card on screen and beside its token, preferring below. */
function place(target: Element): void {
  if (!card) return;
  const t = target.getBoundingClientRect();
  card.style.visibility = "hidden";
  card.style.left = "0px";
  card.style.top = "0px";
  const c = card.getBoundingClientRect();
  const margin = 8;

  let left = t.left;
  if (left + c.width > innerWidth - margin) left = innerWidth - c.width - margin;
  if (left < margin) left = margin;

  let top = t.bottom + 6;
  if (top + c.height > innerHeight - margin) {
    const above = t.top - c.height - 6;
    // Flip up only if it fits there.
    if (above > margin) top = above;
    else top = Math.max(margin, innerHeight - c.height - margin);
  }

  card.style.left = `${Math.round(left)}px`;
  card.style.top = `${Math.round(top)}px`;
  card.style.visibility = "";
}

/** Put `content` in the card beside `target`, and tell the screen reader. */
function show(target: HTMLElement, content: Node): void {
  ensureHost();
  if (!card || !host) return;
  syncMotion(host);
  host.style.display = "";
  card.replaceChildren(content);
  place(target);
  card.dataset["shown"] = "1";
  describe(target);
}

/** Mirrors <html data-dfp-motion> onto the host, since Firefox lacks `:host-context()`. */
function syncMotion(h: HTMLElement): void {
  const motion = document.documentElement.dataset["dfpMotion"];
  if (motion) h.dataset["motion"] = motion;
  else delete h.dataset["motion"];
}

/** Card text goes in `aria-description`, as ID references can't cross the shadow root. */
function describe(target: Element): void {
  undescribe();
  if (!card) return;
  const lines: string[] = [];
  for (const line of card.children) {
    const raw = line.classList.contains("foot")
      ? line.querySelector(".inh")?.textContent
      : line.textContent;
    const text = (raw ?? "").replace(/\s+/g, " ").trim();
    if (text) lines.push(text);
  }
  if (!lines.length) return;
  target.setAttribute("aria-description", lines.join(". "));
  described = target;
}

function undescribe(): void {
  described?.removeAttribute("aria-description");
  described = null;
}

function close(): void {
  clearTimeout(openTimer);
  clearTimeout(closeTimer);
  generation++;
  openFor = null;
  undescribe();
  if (card) {
    card.dataset["shown"] = "0";
    card.replaceChildren();
  }
  if (host) host.style.display = "none";
}

function scheduleClose(): void {
  clearTimeout(closeTimer);
  closeTimer = window.setTimeout(close, CLOSE_DELAY);
}

async function open(target: HTMLElement): Promise<void> {
  // Marks first: on a mark, `data-dfp-api` is only the footer link.
  if (target.matches(DEP_SEL)) return openDep(target);

  const path = target.getAttribute(PAGE_ATTR);
  if (path) {
    const gen = ++generation;
    const meta = await loadPageMeta(path);
    // No metadata means no card; the link still works.
    if (!meta || gen !== generation || openFor !== target) return;
    show(target, buildPageCard(meta, path));
    return;
  }

  const api = target.getAttribute(ATTR);
  if (!api) return;
  const parsed = parseApi(api);
  if (!parsed) return;
  const { owner, member } = parsed;

  const gen = ++generation;
  const r = await resolve(owner, member);
  // A newer hover started, or the pointer left, while the shard was loading.
  if (gen !== generation || openFor !== target || !r) return;
  show(target, build(api, owner === "globals" ? (member ?? owner) : owner, member, r));
}

// Without `data-dfp-api` there is no await, so show() runs within the focus task.
async function openDep(target: HTMLElement): Promise<void> {
  const msg = depMessage(target);
  if (!msg) return;

  const api = target.getAttribute(ATTR);
  const gen = ++generation;
  const docs = api ? await docsFor(api) : null;
  if (gen !== generation || openFor !== target) return;
  show(target, buildDepCard(msg.replacement, msg.why, docs));
}

// ── Confirming member-level references ──────────────────────────────────────

interface VerifyEntry {
  i?: string;
  m: string;
}

let verifyIndex: Promise<Record<string, VerifyEntry> | null> | null = null;

/** The member index, fetched at most once and only on a page that needs it. */
function loadVerifyIndex(): Promise<Record<string, VerifyEntry> | null> {
  verifyIndex ??= fetch(chrome.runtime.getURL("docs/members.json"))
    .then((r) => (r.ok ? (r.json() as Promise<Record<string, VerifyEntry>>) : null))
    .catch(() => null);
  return verifyIndex;
}

/** Does `member` exist on `owner`, or anything it inherits from? */
function memberExists(
  index: Record<string, VerifyEntry>,
  owner: string,
  member: string,
): boolean {
  let cur: string | undefined = owner;
  for (let depth = 0; cur && depth < 24; depth++) {
    const entry: VerifyEntry | undefined = index[cur];
    if (!entry) return false;
    // A padded `includes` is cheaper than building a Set for an owner checked once.
    if (entry.m && (` ${entry.m} ` as string).includes(` ${member} `)) return true;
    cur = entry.i;
  }
  return false;
}

let verifyScheduled = false;

/** Confirms main-world references as links; an unconfirmed one goes back to plain code. */
function verifyPending(): void {
  verifyScheduled = false;
  const pending = document.querySelectorAll<HTMLAnchorElement>(
    `a[${ATTR}]:not([href])`,
  );
  if (!pending.length) return;

  void loadVerifyIndex().then((index) => {
    for (const a of pending) {
      const api = a.getAttribute(ATTR);
      // Another pass may have handled it while the index was loading.
      if (!api || a.hasAttribute("href")) continue;
      const dot = api.indexOf(".");
      if (dot === -1) continue;
      const owner = api.slice(0, dot);
      const member = api.slice(dot + 1);

      const confirmed =
        !!index &&
        (owner === "globals"
          ? memberExists(index, "globals", member)
          : memberExists(index, owner, member));

      if (!confirmed) {
        // Not an engine member: the author's own child or field.
        a.removeAttribute(ATTR);
        continue;
      }
      a.classList.add("dfp-doc-link");
      a.href = urlFor(api, owner, member);
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      // No `title`: a native tooltip would stack on top of the card.
    }
  });
}

function scheduleVerify(): void {
  if (verifyScheduled) return;
  verifyScheduled = true;

  // Call it on `window`: Firefox throws if `requestIdleCallback` is detached from it.
  const w = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  };
  if (typeof w.requestIdleCallback === "function") {
    w.requestIdleCallback(() => verifyPending(), { timeout: 500 });
  } else {
    setTimeout(verifyPending, 50);
  }
}

/** Uses delegated document listeners, not one per token: a thread can hold thousands. */
export function mountDocsCards(): void {
  scheduleVerify();

  // The forum streams posts in and swaps pages in place, so watch for new references.
  const observer = new MutationObserver((records) => {
    for (const r of records) {
      for (const node of r.addedNodes) {
        if (node.nodeType !== 1) continue;
        const el = node as Element;
        if (el.matches?.(`a[${ATTR}]`) || el.querySelector?.(`a[${ATTR}]`)) {
          scheduleVerify();
          return;
        }
      }
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });

  mountHoverCards();
}

function mountHoverCards(): void {
  // The pointer waits a dwell so crossings don't flash cards. Focus and taps open at once:
  // screen readers only read a description that is set during the focus task.
  const begin = (el: HTMLElement, now: boolean): void => {
    dropTitle(el);
    clearTimeout(closeTimer);
    if (openFor === el) return;
    clearTimeout(openTimer);
    openFor = el;
    if (now) void open(el);
    else openTimer = window.setTimeout(() => void open(el), OPEN_DELAY);
  };
  const arm = (t: EventTarget | null): void => {
    const el = targetOf(t, HOVER_SEL);
    if (el) begin(el, false);
  };
  // Leaving before the card shows clears `openFor`, so coming back starts a fresh dwell.
  const disarm = (t: EventTarget | null, to: EventTarget | null): void => {
    if (!targetLeft(t, to)) return;
    clearTimeout(openTimer);
    if (card?.dataset["shown"] !== "1") openFor = null;
    scheduleClose();
  };

  document.addEventListener("mouseover", (e) => arm(e.target), { passive: true });
  document.addEventListener("mouseout", (e) => disarm(e.target, e.relatedTarget), {
    passive: true,
  });

  // A focusin right after the window's focus is the browser restoring focus, not a Tab.
  let windowFocusedAt = -Infinity;
  addEventListener("focus", () => {
    windowFocusedAt = performance.now();
  });
  // focusin/focusout rather than focus/blur: only the former pair bubbles.
  document.addEventListener("focusin", (e) => {
    if (performance.now() - windowFocusedAt < 50) return;
    const t = e.target as Element | null;
    if (!t?.matches?.(":focus-visible")) return;
    const el = targetOf(t, HOVER_SEL);
    if (el) begin(el, true);
  });
  document.addEventListener("focusout", (e) => {
    const to = e.relatedTarget;
    const intoCard = !!host && to instanceof Node && host.contains(to);
    // Focus leaving the card's own link is retargeted to the host, so close it here.
    if (e.target === host) {
      if (!intoCard) scheduleClose();
      return;
    }
    // Focus moving into the card (a click on its link) must not close it mid-click.
    if (intoCard) return;
    disarm(e.target, to);
  });

  // Touch, marks only: links must keep navigating and a chip's tap scrolls to its mark.
  // `matches` is read per tap, since a convertible gains and loses its pointer.
  const coarse = matchMedia("(hover: none)");
  document.addEventListener("click", (e) => {
    if (!coarse.matches) return;
    const el = targetOf(e.target, MARK_SEL);
    if (!el) return;
    // The same mark again is a toggle; there is no pointer to move away.
    if (openFor === el && card?.dataset["shown"] === "1") {
      close();
      return;
    }
    begin(el, true);
  });
  // A tap outside closes the card. Capture runs this first, and a tap that starts a
  // scroll never becomes a `click`.
  document.addEventListener(
    "pointerdown",
    (e) => {
      if (!openFor) return;
      const t = e.target as Node | null;
      if (t && (openFor.contains(t) || host?.contains(t))) return;
      close();
    },
    { capture: true, passive: true },
  );

  // A card anchored with `fixed` would otherwise float away from its token.
  addEventListener("scroll", close, { passive: true, capture: true });
  addEventListener("resize", close, { passive: true });
  addEventListener("keydown", (e) => {
    if (e.key === "Escape") close();
  });
}
