import type { DfpModule } from "../../core/registry";
import type { AmdRequire, PluginApi } from "../types";
import { acceptedAnswers, getTopic, topicIdFromPath, type TopicPayload, type TopicPost } from "../topic-data";
import { onDomChange } from "../dom-watch";
import { closeReadingPanel, mountReadingSection, refreshReadingPanel, unmountReadingSection } from "../topic-toggles";

// Staff and solution ticks on the timeline rail, at the handle's height for each post.
// Staff beyond the loaded window come from one `username_filters` request per topic.

const LAYER = "dfp-timeline-marks";
const TICK = "dfp-timeline-mark";
const KEY_REPLIES = "dfp-key-replies";
/** Read by timeline-marks.css as the tick's vertical position, 0..1. */
const PCT_VAR = "--dfp-tl-pct";
const ARTICLE = "article[id^='post_']";
/** Records per batch above which one document query beats walking the batch. */
const ADDED_CAP = 200;

export type MarkKind = "solved" | "staff";

export interface Mark {
  /** Post number, or the 1-based stream position for a projected mark. */
  n: number;
  /** Set on a position-only mark: the database id, which the href goes by. */
  id?: number;
  /** Strongest first, and the first is the colour the tick takes. */
  kinds: MarkKind[];
  who: string | null;
}

/** A staff post placed by stream position, before its article has rendered. */
export interface Projected {
  pos: number;
  who: string;
}

/** Solution outranks staff, as in post.css. */
const STRENGTH: readonly MarkKind[] = ["solved", "staff"];

const KIND_LABEL: Record<MarkKind, string> = {
  solved: "solution",
  staff: "staff",
};

// ── Position math ───────────────────────────────────────────────────────────

/** Post `n`'s rail position, 0..1, as Discourse's `_percentFor` places the handle. */
export function tickPercent(n: number, total: number): number {
  if (!(total > 1) || !(n > 1)) return 0;
  if (n >= total) return 1;
  return (n - 1) / total;
}

/** The total from the scrubber's "82 / 83" readout, ignoring thousands separators. */
export function counterTotal(text: string | null | undefined): number | null {
  if (!text) return null;
  const slash = text.indexOf("/");
  if (slash < 0) return null;
  const digits = text.slice(slash + 1).replace(/\D/g, "");
  if (!digits) return null;
  const total = Number(digits);
  return Number.isFinite(total) && total > 0 ? total : null;
}

/** Discourse redirects the slug-less `/t/id/n` to the full permalink. */
export function postHref(slug: string | null | undefined, id: number, n: number): string {
  return slug ? `/t/${slug}/${id}/${n}` : `/t/${id}/${n}`;
}

/** `/p/{id}` for a position-only mark; the server redirects it to the post's permalink. */
export function tickHref(slug: string | null | undefined, topicId: number, mark: Mark): string {
  return mark.id !== undefined ? `/p/${mark.id}` : postHref(slug, topicId, mark.n);
}

// ── The model ───────────────────────────────────────────────────────────────

export interface MarkSource {
  solved: number | null;
  /** Staff post number to username, "" when unknown. */
  staff: ReadonlyMap<number, string>;
  /** Usernames by post number, for the solution tick's title. */
  names?: ReadonlyMap<number, string>;
  /** Staff posts placed by stream position only, keyed by database id. */
  projected?: ReadonlyMap<number, Projected>;
}

/** One mark per post, ascending; a projected position on a known number merges into it. */
export function marksFrom(src: MarkSource): Mark[] {
  const kinds = new Map<number, Set<MarkKind>>();
  const add = (n: number, kind: MarkKind) => {
    if (!Number.isFinite(n) || n < 1) return;
    let set = kinds.get(n);
    if (!set) kinds.set(n, (set = new Set()));
    set.add(kind);
  };
  if (src.solved !== null) add(src.solved, "solved");
  for (const n of src.staff.keys()) add(n, "staff");

  const byNumber = new Map<number, Mark>();
  for (const [n, set] of kinds) {
    byNumber.set(n, {
      n,
      kinds: STRENGTH.filter((k) => set.has(k)),
      who: src.staff.get(n) || src.names?.get(n) || null,
    });
  }

  const marks = [...byNumber.values()];
  for (const [id, { pos, who }] of src.projected ?? []) {
    if (!Number.isFinite(pos) || pos < 1) continue;
    const same = byNumber.get(pos);
    if (same) {
      if (!same.kinds.includes("staff")) same.kinds.push("staff");
      if (!same.who && who) same.who = who;
    } else {
      marks.push({ n: pos, id, kinds: ["staff"], who: who || null });
    }
  }
  return marks.sort((a, b) => a.n - b.n);
}

/** "#42 · Bluff_006 · staff", or "#17 · solution, staff" when the name is unknown. */
export function tickTitle(mark: Mark): string {
  const parts = [`#${mark.n}`];
  if (mark.who) parts.push(mark.who);
  parts.push(mark.kinds.map((k) => KIND_LABEL[k]).join(", "));
  return parts.join(" · ");
}

/** Staff by any flag; small actions (type 3) and `system`, seeded admin, never count. */
export function isStaffPost(p: TopicPost): boolean {
  const type = (p as TopicPost & { post_type?: unknown }).post_type;
  if (type === 3 || p.username === "system") return false;
  return !!(p.staff || p.admin || p.moderator || p.primary_group_name === "Roblox_Staff");
}

// ── Reading the payload ─────────────────────────────────────────────────────

/** The fields of a `details.participants` entry read here; all optional on the wire. */
export interface Participant {
  username?: unknown;
  admin?: unknown;
  moderator?: unknown;
  primary_group_name?: unknown;
}

/** Names to filter by: staff participants plus window staff (participants is capped). */
export function staffNames(participants: unknown, windowPosts: readonly TopicPost[]): string[] {
  const out = new Set<string>();
  if (Array.isArray(participants)) {
    for (const raw of participants as Participant[]) {
      const name = raw?.username;
      if (typeof name !== "string" || !name || name === "system") continue;
      if (raw.admin === true || raw.moderator === true || raw.primary_group_name === "Roblox_Staff") {
        out.add(name);
      }
    }
  }
  for (const p of windowPosts) {
    if (p.username && isStaffPost(p)) out.add(p.username);
  }
  return [...out];
}

export interface PayloadFacts {
  slug: string | null;
  /** The counter's total: the stream length, or `posts_count` without a stream. */
  total: number;
  solved: number | null;
  names: Map<number, string>;
  staff: Map<number, string>;
  /** Database ids of the window's posts, placed by number and never projected. */
  ids: Set<number>;
  stream: number[];
  /** True when the window is not the whole topic, so a filter can find more. */
  partial: boolean;
  filterNames: string[];
}

/** Everything a payload says about which posts matter, in one pure read. */
export function fromPayload(topic: TopicPayload): PayloadFacts {
  const extra = topic as TopicPayload & { slug?: unknown; details?: { participants?: unknown } };
  const rawSlug = extra.slug;
  const stream = Array.isArray(topic.post_stream.stream) ? topic.post_stream.stream : [];
  const posts = topic.post_stream.posts;
  const names = new Map<number, string>();
  const staff = new Map<number, string>();
  const ids = new Set<number>();
  for (const p of posts) {
    ids.add(p.id);
    if (p.username) names.set(p.post_number, p.username);
    if (isStaffPost(p)) staff.set(p.post_number, p.username ?? "");
  }
  // Discourse can send several accepted answers; the rail shows the first.
  const answer = acceptedAnswers(topic)[0];
  const solved = answer?.post_number ?? null;
  const solver = answer?.username;
  if (solved !== null && solver && !names.has(solved)) names.set(solved, solver);
  const total = stream.length || topic.posts_count || 0;
  return {
    slug: typeof rawSlug === "string" && rawSlug ? rawSlug : null,
    total,
    solved,
    names,
    staff,
    ids,
    stream,
    partial: total > posts.length,
    filterNames: staffNames(extra.details?.participants, posts),
  };
}

/** Unplaced filtered ids, by their 1-based position in the full stream. */
export function projectIds(
  filtered: readonly number[],
  stream: readonly number[],
  skip: ReadonlySet<number>,
  who: string,
): Map<number, Projected> {
  const wanted = new Set<number>();
  for (const id of filtered) if (!skip.has(id)) wanted.add(id);
  const out = new Map<number, Projected>();
  for (let i = 0; i < stream.length && out.size < wanted.size; i++) {
    const id = stream[i];
    if (id !== undefined && wanted.has(id)) out.set(id, { pos: i + 1, who });
  }
  return out;
}

// ── Reading the DOM ─────────────────────────────────────────────────────────

/** The post's own byline; embedded replies inside the article have bylines too. */
function ownByline(article: Element): Element | null {
  return (
    article.querySelector(":scope > .row > .topic-body > .topic-meta-data") ??
    article.querySelector(".topic-meta-data:not(.embedded-reply)")
  );
}

/** The markers post.css keys the staff rail on, applied to one byline. */
const STAFF_IN_BYLINE = [
  ".names .staff",
  ".names .admin",
  ".names .moderator",
  ".names [class*='group--Roblox_Staff']",
  ".user-title--roblox-staff",
  "a.user-group[href='/g/Roblox_Staff']",
].join(", ");

function articleIsStaff(article: Element, byline: Element | null): boolean {
  if (article.closest(".topic-post")?.classList.contains("group-Roblox_Staff")) return true;
  const cl = article.classList;
  if (cl.contains("staff") || cl.contains("admin") || cl.contains("moderator")) return true;
  return !!byline?.querySelector(STAFF_IN_BYLINE);
}

function usernameOf(byline: Element | null): string {
  if (!byline) return "";
  const card = byline.querySelector(".names a[data-user-card]");
  const fromCard = card?.getAttribute("data-user-card")?.trim();
  if (fromCard) return fromCard;
  return byline.querySelector(".names a")?.textContent?.trim() ?? "";
}

function postNumberOfArticle(article: Element): number | null {
  const m = /^post_(\d+)$/.exec(article.id);
  return m ? Number(m[1]) : null;
}

// ── State, per topic ────────────────────────────────────────────────────────

let currentTopic: number | null = null;
/** Bumped on reset; a load checks it after each await (A → B → A keeps the same id). */
let generation = 0;
let slug: string | null = null;
/** The stream length from the payload; the counter overrides it at render time. */
let payloadTotal = 0;
let solved: number | null = null;
const staff = new Map<number, string>();
const names = new Map<number, string>();
const projected = new Map<number, Projected>();
/** Post numbers of articles already read. */
const seen = new Set<number>();
/** The same articles by database id, so a filtered answer never re-places one. */
const seenIds = new Set<number>();

/** The model changed since the layer was last built. */
let dirty = true;
/** The total the current layer was scaled to. */
let renderedTotal = 0;
let renderedMenu: HTMLElement | null = null;
let partial = false;
let loading = true;

function reset(): void {
  generation++;
  slug = null;
  payloadTotal = 0;
  solved = null;
  staff.clear();
  names.clear();
  projected.clear();
  seen.clear();
  seenIds.clear();
  dirty = true;
  renderedTotal = 0;
  renderedMenu = null;
  partial = false;
  loading = true;
  document.querySelector(`.${LAYER}`)?.remove();
  unmountReadingSection(KEY_REPLIES);
}

/** Resets on a new topic; run per batch too, since one can beat onPageChange. */
function claimTopic(): boolean {
  const id = topicIdFromPath(location.pathname);
  if (id === currentTopic) return false;
  currentTopic = id;
  reset();
  if (id !== null) void loadTopic(id, generation);
  return true;
}

async function loadTopic(id: number, gen: number): Promise<void> {
  const topic = await getTopic(id);
  if (generation !== gen) return;
  loading = false;
  if (!topic) { dirty = true; render(); return; }

  const facts = fromPayload(topic);
  slug = facts.slug;
  payloadTotal = facts.total;
  partial = facts.partial;
  solved = facts.solved;
  for (const [n, who] of facts.names) if (!names.has(n)) names.set(n, who);
  for (const [n, who] of facts.staff) staff.set(n, who);
  dirty = true;
  render();

  if (facts.partial && facts.filterNames.length) await loadFiltered(id, gen, facts);
}

async function loadFiltered(id: number, gen: number, facts: PayloadFacts): Promise<void> {
  const qs = facts.filterNames.map(encodeURIComponent).join(",");
  // fetch, not XHR: the prefetch transport patches XHR and must not see a topic load.
  const res = await fetch(`/t/${id}.json?username_filters=${qs}`, {
    headers: { Accept: "application/json" },
    credentials: "same-origin",
  }).catch(() => null);
  if (!res?.ok || generation !== gen) return;
  const data = (await res.json().catch(() => null)) as {
    post_stream?: { posts?: TopicPost[]; stream?: number[] };
  } | null;
  if (generation !== gen) return;
  const posts = data?.post_stream?.posts;
  if (!Array.isArray(posts)) return;

  // The filter also returns post 1 and small actions, so isStaffPost still decides.
  const known = new Set(facts.ids);
  for (const p of posts) {
    known.add(p.id);
    if (p.username && !names.has(p.post_number)) names.set(p.post_number, p.username);
    if (isStaffPost(p)) staff.set(p.post_number, p.username ?? "");
  }

  const filtered = data?.post_stream?.stream;
  if (Array.isArray(filtered) && facts.stream.length) {
    for (const sid of seenIds) known.add(sid);
    // The filtered stream does not say which of several names wrote which id.
    const who = facts.filterNames.length === 1 ? (facts.filterNames[0] ?? "") : "";
    for (const [pid, entry] of projectIds(filtered, facts.stream, known, who)) projected.set(pid, entry);
  }
  dirty = true;
  render();
}

/** Reads one unseen article; mid-route, a batch can still hold the old topic's posts. */
function readArticle(article: Element): void {
  const n = postNumberOfArticle(article);
  if (n === null || seen.has(n)) return;
  const byline = ownByline(article);
  const link = byline?.querySelector<HTMLAnchorElement>(".post-infos a.post-date");
  if (link?.getAttribute("href") && topicIdFromPath(link.pathname) !== currentTopic) return;
  seen.add(n);

  // The article replaces any projection made for its id.
  const id = Number(article.getAttribute("data-post-id"));
  if (id > 0) {
    seenIds.add(id);
    if (projected.delete(id)) dirty = true;
  }

  // Small actions are articles too, wrapped in the actor's group class; never staff.
  if (article.classList.contains("small-action")) return;

  const who = usernameOf(byline);
  if (who && !names.has(n)) names.set(n, who);
  if (articleIsStaff(article, byline) && !staff.has(n)) {
    staff.set(n, who);
    dirty = true;
  }
}

function scanAll(): void {
  for (const article of document.querySelectorAll(ARTICLE)) readArticle(article);
}

function scanAdded(records: MutationRecord[]): void {
  for (const r of records) {
    for (const node of r.addedNodes) {
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      const el = node as Element;
      if (el.matches(ARTICLE)) readArticle(el);
      else for (const article of el.querySelectorAll(ARTICLE)) readArticle(article);
    }
  }
}

// ── Rendering ───────────────────────────────────────────────────────────────

function routeTo(href: string): boolean {
  const req = window.require as AmdRequire | undefined;
  if (typeof req !== "function") return false;
  try {
    const mod = req("discourse/lib/url") as
      | { default?: { routeTo?: (url: string) => unknown } }
      | undefined;
    const url = mod?.default;
    if (typeof url?.routeTo !== "function") return false;
    url.routeTo(href);
    return true;
  } catch {
    return false;
  }
}

function onTickClick(e: MouseEvent): void {
  // The scrollarea jumps on its own click, so stop it or the page jumps twice.
  e.stopPropagation();
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  closeReadingPanel();
  const href = (e.currentTarget as HTMLAnchorElement).getAttribute("href");
  // Ember has no route for `/p/{id}`, so only `/t/` paths route in-app.
  if (href?.startsWith("/t/") && routeTo(href)) e.preventDefault();
}

function stopTouch(e: Event): void {
  e.stopPropagation();
}

function buildTick(topicId: number, mark: Mark, total: number): HTMLAnchorElement {
  const a = document.createElement("a");
  a.className = `${TICK} ${TICK}--${mark.kinds[0]}`;
  a.href = tickHref(slug, topicId, mark);
  const title = tickTitle(mark);
  a.title = title;
  a.setAttribute("aria-label", title);
  a.style.setProperty(PCT_VAR, tickPercent(mark.n, total).toFixed(4));
  a.addEventListener("click", onTickClick);
  a.addEventListener("touchend", stopTouch);
  return a;
}

/** A projection is a stream position, not a verified post number. */
export function keyReplyLabel(mark: Mark): string {
  const kind = mark.kinds.includes("solved") ? "Solution" : "Staff reply";
  const place = mark.id === undefined ? `#${mark.n}` : `position ${mark.n}`;
  return `${kind} · ${place}${mark.who ? ` · ${mark.who}` : ""}`;
}

function renderKeyReplies(section: HTMLElement, topicId: number, marks: Mark[]): void {
  const heading = document.createElement("h3");
  heading.textContent = "Key replies";
  const content: HTMLElement[] = [heading];
  const message = loading ? "Finding key replies…" : !marks.length
    ? "No key replies found so far." : partial ? "Staff list may be incomplete." : null;
  if (message) {
    const note = document.createElement("p");
    note.textContent = message;
    content.push(note);
  }
  const list = document.createElement("ul");
  for (const mark of marks) {
    const item = document.createElement("li");
    const link = document.createElement("a");
    link.className = "dfp-key-reply";
    link.href = tickHref(slug, topicId, mark);
    link.textContent = keyReplyLabel(mark);
    link.setAttribute("aria-label", link.textContent);
    link.addEventListener("click", onTickClick);
    item.appendChild(link);
    list.appendChild(item);
  }
  if (marks.length) content.push(list);
  // Keep focus on the same link across rebuilds.
  const focused = section.contains(document.activeElement)
    ? document.activeElement?.getAttribute("href") : null;
  section.replaceChildren(...content);
  if (focused) [...section.querySelectorAll<HTMLAnchorElement>("a")]
    .find((link) => link.getAttribute("href") === focused)?.focus();
  refreshReadingPanel();
}

/** Redraws the menu and ticks when needed; runs per DOM batch, so it exits early. */
function render(): void {
  const topicId = currentTopic;
  if (topicId === null) return;
  const menu = mountReadingSection(KEY_REPLIES);
  const area = document.querySelector<HTMLElement>(".topic-timeline .timeline-scrollarea");
  const total = counterTotal(area?.querySelector(".timeline-replies")?.textContent) ?? payloadTotal;
  let layer = area?.querySelector<HTMLElement>(`:scope > .${LAYER}`);
  const drawMenu = menu && (dirty || menu !== renderedMenu);
  const drawTicks = area && (dirty || !layer || total !== renderedTotal);
  if (!drawMenu && !drawTicks) return;
  const marks = marksFrom({ solved, staff, names, projected });
  if (drawMenu) {
    renderKeyReplies(menu, topicId, marks);
    renderedMenu = menu;
  }
  dirty = false;

  if (total < 1 || !area) {
    // No total to scale by yet; better no ticks than guessed ones.
    layer?.remove();
    return;
  }

  if (!drawTicks) return;
  if (!layer) {
    layer = document.createElement("div");
    layer.className = LAYER;
    // Prepended, so the scroller wins the pointer where a tick overlaps the handle.
    area.prepend(layer);
  }
  const ticks = marks.map((m) => buildTick(topicId, m, total));
  layer.replaceChildren(...ticks);
  dirty = false;
  renderedTotal = total;
}

function pass(records?: MutationRecord[]): void {
  const changed = claimTopic();
  if (currentTopic === null) return;
  if (changed || !records || records.length > ADDED_CAP) scanAll();
  else scanAdded(records);
  render();
}

export function timelineMarks(api: PluginApi): DfpModule {
  return {
    id: "timeline-marks",
    // An alarm, well above a normal pass.
    budgetMs: 80,

    install() {
      api.onPageChange(() => pass());

      // Posts load and the rail is rebuilt without a route change.
      onDomChange((records) => pass(records));

      pass();
    },
  };
}
