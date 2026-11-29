import { getSettings, onSettingsChanged, setSettings, type SettingsPatch } from "../core/settings";
import { HOMEPAGES, isCategoryId, normalizeSettings, type DfpSettings, type HubSectionId } from "../core/settings-schema";
import {
  HOMEPAGE_INFO, HUB_SECTION_LABEL, applyCategoryOrder, categoryHidden, feedFilterFor, homeCategoryList,
  moveCategory, moveHubSection, placeCategory, setCategoryHidden, setHubSectionVisible, visibleHubSections,
} from "../core/homepage";
import { categoryColor } from "./command-palette";
import { decodeEntities, loadSiteCategories } from "./site-data";

// The Feed and Hub homepages, the "Home" nav pill and the Customize panel.
// CSS alone hides the forum's list, so removing the root gives the page back.

const ORIGIN = "https://devforum.roblox.com";
const OWN = "data-dfp-home-ui";
const SVG_NS = "http://www.w3.org/2000/svg";
const CACHE_PREFIX = "dfp:home:";
// Long enough to read a topic and come back; short enough that a later reload is fresh.
const CACHE_MS = 2 * 60_000;
// Ascii or percent-encoded slugs, never "/", "?" or "#", so a slug stays in its segment.
const SLUG = /^[\w%-]{1,200}$/;
const TAG = /^[^\s/?#]{1,100}$/u;
const MAX_TAGS = 5;
const MAX_CARDS = 8;
const MAX_CONTINUE = 5;
const MAX_TRENDING = 8;
const DAY = 86_400_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// ── Payloads ────────────────────────────────────────────────────────────────

export interface HomeCategory {
  readonly id: number;
  readonly name: string;
  /** Null when the slug isn't safe in a path; links then use the id alone. */
  readonly slug: string | null;
  readonly color?: string;
  readonly parentId: number | null;
  readonly restricted: boolean;
}

export interface HomeTopic {
  readonly id: number;
  readonly title: string;
  readonly slug: string;
  readonly excerpt: string;
  readonly categoryId: number | null;
  readonly tags: readonly string[];
  readonly replies: number;
  readonly views: number;
  readonly likes: number;
  readonly createdAt: number;
  /** bumped_at: what Discourse's Activity column shows, and what Feed groups by. */
  readonly activityAt: number;
  readonly image: string | null;
  readonly pinned: boolean;
  readonly unseen: boolean;
  readonly unread: number;
  readonly lastRead: number | null;
  readonly highest: number;
  readonly solved: boolean;
}

export interface TopicPage {
  readonly topics: readonly HomeTopic[];
  readonly more: boolean;
}

type Raw = Record<string, unknown>;
const record = (v: unknown): Raw => (v && typeof v === "object" && !Array.isArray(v) ? (v as Raw) : {});
const whole = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
const words = (v: unknown, max: number): string =>
  typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "";
const when = (v: unknown): number => {
  const t = typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : 0;
};
const pick = (r: Raw, keys: readonly string[]): Raw =>
  Object.fromEntries(keys.filter((k) => r[k] !== undefined).map((k) => [k, r[k]]));

const CATEGORY_KEYS = ["id", "name", "slug", "color", "parent_category_id", "read_restricted", "position"];
// Only Uncategorized keeps its count; changing counts would make each refresh look new.
const UNCATEGORIZED_KEYS = [...CATEGORY_KEYS, "topic_count", "uncategorized"];
const TOPIC_KEYS = [
  "id", "title", "fancy_title", "slug", "excerpt", "category_id", "tags", "posts_count", "views", "like_count",
  "created_at", "bumped_at", "last_posted_at", "image_url", "pinned", "unpinned", "unseen", "unread_posts", "unread",
  "new_posts", "last_read_post_number", "highest_post_number", "has_accepted_answer",
];

/** Checked, in forum order. An empty Uncategorized is dropped, as the forum's page does. */
export function normalizeCategories(raw: unknown): HomeCategory[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<number>();
  const rows: { cat: HomeCategory; at: number }[] = [];
  for (const item of raw) {
    const r = record(item);
    const name = words(r.name, 100);
    if (!isCategoryId(r.id) || !name || seen.has(r.id)) continue;
    seen.add(r.id);
    if (r.uncategorized === true && whole(r.topic_count) === 0) continue;
    const color = categoryColor(r.color);
    rows.push({
      at: typeof r.position === "number" && Number.isFinite(r.position) ? r.position : Infinity,
      cat: {
        id: r.id,
        name,
        slug: typeof r.slug === "string" && SLUG.test(r.slug) ? r.slug : null,
        ...(color ? { color } : {}),
        parentId: isCategoryId(r.parent_category_id) ? r.parent_category_id : null,
        restricted: r.read_restricted === true,
      },
    });
  }
  return rows.sort((a, b) => a.at - b.at || a.cat.id - b.cat.id).map((r) => r.cat);
}

/** Only the keys the homepage reads, for caching. */
export function pruneCategories(list: readonly unknown[]): Raw[] {
  return list.map((c) => {
    const r = record(c);
    return pick(r, r.uncategorized === true ? UNCATEGORIZED_KEYS : CATEGORY_KEYS);
  });
}

/** A same-origin or https URL without credentials, else null. */
export function vetImageUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim() || raw.length > 2048) return null;
  try {
    const url = new URL(raw.trim(), ORIGIN);
    if (url.username || url.password) return null;
    return url.origin === ORIGIN || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

/** One checked topic row. `fancy_title` and `excerpt` arrive escaped; `title` arrives raw. */
export function normalizeTopic(raw: unknown): HomeTopic | null {
  const r = record(raw);
  const id = whole(r.id);
  const title = typeof r.fancy_title === "string" && r.fancy_title.trim()
    ? words(decodeEntities(r.fancy_title), 300) : words(r.title, 300);
  if (!id || id !== r.id || !title) return null;
  const tags = (Array.isArray(r.tags) ? r.tags : [])
    .map((t) => (typeof t === "string" ? t : record(t).name))
    .filter((t): t is string => typeof t === "string" && TAG.test(t))
    .slice(0, MAX_TAGS);
  const createdAt = when(r.created_at);
  return {
    id,
    title,
    slug: typeof r.slug === "string" && SLUG.test(r.slug) ? r.slug : "topic",
    excerpt: typeof r.excerpt === "string" ? words(decodeEntities(r.excerpt), 500) : "",
    categoryId: isCategoryId(r.category_id) ? r.category_id : null,
    tags,
    replies: Math.max(0, whole(r.posts_count) - 1),
    views: whole(r.views),
    likes: whole(r.like_count),
    createdAt,
    activityAt: when(r.bumped_at) || when(r.last_posted_at) || createdAt,
    image: vetImageUrl(r.image_url),
    pinned: r.pinned === true && r.unpinned !== true,
    unseen: r.unseen === true,
    unread: typeof r.unread_posts === "number" ? whole(r.unread_posts) : whole(r.unread) + whole(r.new_posts),
    lastRead: typeof r.last_read_post_number === "number" ? whole(r.last_read_post_number) : null,
    highest: whole(r.highest_post_number),
    solved: r.has_accepted_answer === true,
  };
}

export function normalizeTopicPage(raw: unknown): TopicPage | null {
  const list = record(record(raw).topic_list);
  if (!Array.isArray(list.topics)) return null;
  const seen = new Set<number>();
  const topics: HomeTopic[] = [];
  for (const item of list.topics) {
    const topic = normalizeTopic(item);
    if (topic && !seen.has(topic.id)) {
      seen.add(topic.id);
      topics.push(topic);
    }
  }
  return { topics, more: typeof list.more_topics_url === "string" && list.more_topics_url.length > 0 };
}

/** Drawn keys only, in server shape, so the cache goes through the same checks. */
export function pruneTopicPage(raw: unknown): Raw | null {
  const list = record(record(raw).topic_list);
  if (!Array.isArray(list.topics)) return null;
  return {
    topic_list: {
      topics: list.topics.slice(0, 100).map((t) => pick(record(t), TOPIC_KEYS)),
      ...(typeof list.more_topics_url === "string" && list.more_topics_url ? { more_topics_url: "1" } : {}),
    },
  };
}

// ── Words, numbers, dates, paths ────────────────────────────────────────────

/** Discourse's `number` formatter: 999, 1.2k, 31.0k, 312k, 1.4m. */
export function formatCount(n: number): string {
  if (n > 999_999) return `${(n / 1_000_000).toFixed(1)}m`;
  if (n > 99_999) return `${Math.floor(n / 1000)}k`;
  if (n > 999) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

export const plural = (n: number, one: string, other: string): string =>
  `${formatCount(n)} ${n === 1 ? one : other}`;

/** The topic list's short age ("36m", "2h", "Sep 12"), with formatter.js's steps. */
export function shortAge(at: number, now: number): string {
  const minutes = Math.round(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return "< 1m";
  if (minutes < 45) return `${minutes}m`;
  if (minutes < 90) return "1h";
  if (minutes < 1410) return `${Math.round(minutes / 60)}h`;
  if (minutes < 2520) return "1d";
  if (minutes < 7 * 1440) return `${Math.round(minutes / 1440)}d`;
  const date = new Date(at);
  const month = MONTHS[date.getMonth()]!;
  return date.getFullYear() === new Date(now).getFullYear() ? `${month} ${date.getDate()}` : `${month} ${date.getFullYear()}`;
}

export type DateGroup = "today" | "yesterday" | "week" | "older";
export const GROUP_LABEL: Record<DateGroup, string> = {
  today: "Today", yesterday: "Yesterday", week: "Earlier this week", older: "Older",
};

/** The Feed heading for a time, by calendar day (DST-safe), not elapsed hours. */
export function dateGroup(at: number, now: number): DateGroup {
  if (!at) return "older";
  const day = (t: number) => {
    const d = new Date(t);
    return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY);
  };
  const diff = day(now) - day(at);
  return diff <= 0 ? "today" : diff === 1 ? "yesterday" : diff < 7 ? "week" : "older";
}

/** The slug path Discourse routes a category by, or the bare id when a slug is missing. */
export function categoryPath(cat: HomeCategory, byId: ReadonlyMap<number, HomeCategory>): string {
  const parent = cat.parentId === null ? null : byId.get(cat.parentId);
  if (!cat.slug || (cat.parentId !== null && !parent?.slug)) return String(cat.id);
  return parent ? `${parent.slug}/${cat.slug}/${cat.id}` : `${cat.slug}/${cat.id}`;
}

export const categoryHref = (cat: HomeCategory, byId: ReadonlyMap<number, HomeCategory>): string =>
  `/c/${categoryPath(cat, byId)}`;
export const topicHref = (t: HomeTopic): string => `/t/${t.slug}/${t.id}`;
export const tagHref = (tag: string): string => `/tag/${encodeURIComponent(tag)}`;

/** The first unread post: what Discourse's own unread link opens. */
export function unreadHref(t: HomeTopic): string {
  if (!t.lastRead) return topicHref(t);
  return `${topicHref(t)}/${t.highest ? Math.min(t.lastRead + 1, t.highest) : t.lastRead + 1}`;
}

/** The latest list for the forum or one category, subcategories included. */
export function latestPath(cat: HomeCategory | null, byId: ReadonlyMap<number, HomeCategory>, page: number): string {
  const base = cat ? `/c/${categoryPath(cat, byId)}/l/latest.json` : "/latest.json";
  return page > 0 ? `${base}?page=${page}` : base;
}

/** Updates → Announcements by slug and name, not id; null hides the section. */
export function announcementsCategory(cats: readonly HomeCategory[]): HomeCategory | null {
  const byId = new Map(cats.map((c) => [c.id, c]));
  const named = cats.filter((c) => c.slug === "announcements" || c.name.toLowerCase() === "announcements");
  return named.find((c) => c.parentId !== null && byId.get(c.parentId)?.slug === "updates") ?? named[0] ?? null;
}

// ── Storage ─────────────────────────────────────────────────────────────────

const SIGNED_IN = "#toggle-current-user, .header-dropdown-toggle.current-user";

// The reader's unread list stays in memory: sessionStorage outlives a logout's reload.
const MEMORY_ONLY = new Set(["unread"]);

let viewerKey: string | null = null;

/** "u<id>" for a member, "anon" with no current user, null if the text isn't a store. */
export function viewerOf(preloaded: string | null | undefined): string | null {
  if (!preloaded) return null;
  try {
    const store = record(JSON.parse(preloaded));
    const user = typeof store.currentUser === "string" ? record(JSON.parse(store.currentUser)) : record(store.currentUser);
    return whole(user.id) ? `u${whole(user.id)}` : "anon";
  } catch {
    return null;
  }
}

/** The cache owner, since a logout reloads "/" with sessionStorage intact. */
function viewer(): string {
  if (viewerKey) return viewerKey;
  const node = document.getElementById("data-preloaded");
  // The store is an attribute or the element's text; unparsable means the header decides.
  const known = viewerOf(node?.getAttribute("data-preloaded") || node?.textContent);
  if (known) return (viewerKey = known);
  const toggle = document.querySelector(SIGNED_IN);
  if (!toggle) return "anon";
  const avatar = toggle.querySelector("img.avatar")?.getAttribute("src") ?? "";
  const name = /\/user_avatar\/[^/]+\/([^/]+)\//.exec(avatar)?.[1];
  return name ? `@${name.toLowerCase()}` : "user";
}

// Lives as long as the page and never expires: an in-app return to "/" is what it's for.
const memory = new Map<string, string>();

function readCache(key: string): unknown {
  const who = viewer();
  let text = memory.get(`${who}|${key}`);
  if (text === undefined && !MEMORY_ONLY.has(key)) {
    try {
      const stored = record(JSON.parse(sessionStorage.getItem(CACHE_PREFIX + key) ?? "null"));
      if (typeof stored.at === "number" && Date.now() - stored.at < CACHE_MS && stored.who === who &&
        typeof stored.data === "string") {
        text = stored.data;
        // Primed, so the refresh that follows compares against what was painted.
        memory.set(`${who}|${key}`, text);
      }
    } catch {
      // Storage blocked or a malformed entry: a miss, never an error.
    }
  }
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Stores `value`, returning whether it changed. One session entry per list. */
function writeCache(key: string, value: unknown): boolean {
  const who = viewer();
  const text = JSON.stringify(value);
  const changed = memory.get(`${who}|${key}`) !== text;
  memory.set(`${who}|${key}`, text);
  if (MEMORY_ONLY.has(key)) return changed;
  try {
    sessionStorage.setItem(CACHE_PREFIX + key, JSON.stringify({ at: Date.now(), who, data: text }));
  } catch {
    // Quota or a blocked store: the memory copy still serves this page.
  }
  return changed;
}

async function fetchJson(path: string, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(path, {
    credentials: "same-origin", signal,
    headers: { Accept: "application/json", "X-Requested-With": "XMLHttpRequest" },
  });
  if (!response.ok) throw new Error(`${path} answered ${response.status}`);
  return response.json();
}

// ── Elements ────────────────────────────────────────────────────────────────

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function attrs<T extends Element>(node: T, values: Record<string, string>): T {
  for (const [name, value] of Object.entries(values)) node.setAttribute(name, value);
  return node;
}

function button(cls: string, text?: string): HTMLButtonElement {
  const node = h("button", cls, text);
  node.type = "button";
  return node;
}

/** Touches aria-disabled only when it changes, so scrolling writes nothing needlessly. */
function setDisabled(node: Element, off: boolean): void {
  if (off !== (node.getAttribute("aria-disabled") === "true")) {
    if (off) node.setAttribute("aria-disabled", "true");
    else node.removeAttribute("aria-disabled");
  }
}

const disabled = (node: Element): boolean => node.getAttribute("aria-disabled") === "true";

type IconName = "sliders" | "left" | "right" | "up" | "down" | "pin" | "close" | "grip" | "lock";
/* "p" is a path's d, "c" a circle's cx,cy,r. */
const ICONS: Record<IconName, string> = {
  sliders: "p:M2 4.5h6M12 4.5h2M2 11.5h2M8 11.5h6|c:10,4.5,2|c:6,11.5,2",
  left: "p:M10 3.5 5.5 8l4.5 4.5",
  right: "p:M6 3.5 10.5 8 6 12.5",
  up: "p:M3.5 10 8 5.5l4.5 4.5",
  down: "p:M3.5 6 8 10.5 12.5 6",
  pin: "p:M5.5 2.5h5M6.5 2.5v4L4.5 9h7l-2-2.5v-4M8 9v4.5",
  close: "p:M4 4l8 8M12 4l-8 8",
  grip: "c:6,4,1.25|c:10,4,1.25|c:6,8,1.25|c:10,8,1.25|c:6,12,1.25|c:10,12,1.25",
  lock: "p:M144 144v48h160v-48c0-44.2-35.8-80-80-80s-80 35.8-80 80zm-64 48v-48C80 64.5 144.5 0 224 0s144 64.5 144 144v48h16c35.3 0 64 28.7 64 64v192c0 35.3-28.7 64-64 64H64c-35.3 0-64-28.7-64-64V256c0-35.3 28.7-64 64-64h16z",
};

function icon(name: IconName, extra?: string): SVGSVGElement {
  const solid = name === "grip" || name === "lock";
  const svg = document.createElementNS(SVG_NS, "svg");
  attrs(svg, {
    class: `dfp-home-icon${solid ? " dfp-home-icon--solid" : ""}${name === "lock" ? " dfp-home-lock" : ""}${extra ? ` ${extra}` : ""}`,
    viewBox: name === "lock" ? "0 0 448 512" : "0 0 16 16",
    "aria-hidden": "true",
    focusable: "false",
  });
  for (const part of ICONS[name].split("|")) {
    const value = part.slice(2);
    if (part[0] === "p") svg.append(attrs(document.createElementNS(SVG_NS, "path"), { d: value }));
    else {
      const [cx = "", cy = "", r = ""] = value.split(",");
      svg.append(attrs(document.createElementNS(SVG_NS, "circle"), { cx, cy, r }));
    }
  }
  return svg;
}

function paint<T extends HTMLElement>(node: T, cat: HomeCategory | undefined): T {
  if (cat?.color) node.style.setProperty("--category-badge-color", cat.color);
  return node;
}

function lock(node: HTMLElement, cat: HomeCategory | undefined): void {
  if (cat?.restricted) node.append(icon("lock"), h("span", "dfp-home-sr", "(restricted)"));
}

/** Binds the lock to the name's last word, so wrapping never leaves it alone on a line. */
function nameThenLock(node: HTMLElement, cat: HomeCategory): void {
  if (!cat.restricted) {
    node.append(cat.name);
    return;
  }
  const cut = cat.name.lastIndexOf(" ") + 1;
  const tail = h("span", "dfp-home-nowrap", cat.name.slice(cut));
  node.append(cat.name.slice(0, cut), tail);
  lock(tail, cat);
}

function categoryMark(cat: HomeCategory, href: string | null, extra = ""): HTMLElement {
  const node = href ? h("a", `${extra}dfp-home-cat`) : h("span", `${extra}dfp-home-cat`);
  if (href) node.setAttribute("href", href);
  paint(node, cat).append(h("span", "dfp-home-cat__name", cat.name));
  lock(node, cat);
  return node;
}

function stat(text: string): HTMLElement {
  return h("span", "dfp-home-stat", text);
}

function timeStat(at: number, now: number): HTMLElement | null {
  if (!at) return null;
  const date = new Date(at);
  const node = h("time", undefined, shortAge(at, now));
  node.setAttribute("datetime", date.toISOString());
  node.setAttribute("title", date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }));
  const wrap = h("span", "dfp-home-stat");
  wrap.append(node);
  return wrap;
}

function unreadCount(n: number): HTMLElement {
  const node = h("span", "dfp-home-count", formatCount(n));
  node.append(h("span", "dfp-home-sr", n === 1 ? " unread reply" : " unread replies"));
  return node;
}

function skel(kind: string): HTMLElement {
  return h("span", `dfp-skel dfp-home-skel dfp-home-skel--${kind}`);
}

function hiddenFromAT<T extends Element>(node: T): T {
  node.setAttribute("aria-hidden", "true");
  return node;
}

function skelCards(n: number): HTMLElement {
  const box = hiddenFromAT(h("div", "dfp-home-skel-cards"));
  for (let i = 0; i < n; i++) {
    const item = h("div", "dfp-home-skel-item");
    item.append(skel("thumb"), skel("title"), skel("line"));
    box.append(item);
  }
  return box;
}

function skelRows(n: number): HTMLElement {
  const box = hiddenFromAT(h("div", "dfp-home-skel-rows"));
  for (let i = 0; i < n; i++) box.append(skel("row"));
  return box;
}

const plainClick = (event: MouseEvent): boolean =>
  !event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

// A link between "/" and "/categories" must load as a document: the forum routes
// between them without changing the address, so the layout would never swap.
export function homeSwap(href: string | null | undefined, here: string): string | null {
  if (!href) return null;
  let url: URL;
  try {
    url = new URL(href, ORIGIN);
  } catch {
    return null;
  }
  if (url.origin !== ORIGIN) return null;
  const path = url.pathname + url.search + url.hash;
  return (path === "/categories" && here === "/") || (path === "/" && here === "/categories") ? path : null;
}

/** What identifies a control across re-renders, ignoring state, so focus can follow it. */
function focusKeyOf(node: Element): string {
  if (node.closest(".dfp-home-more")) return "more";
  return [
    node.tagName, node.id, node.getAttribute("class"), node.getAttribute("href"), node.getAttribute("aria-label"),
    node.getAttribute("value"), node.getAttribute("data-category-id"),
    node.closest("section, fieldset")?.getAttribute("aria-labelledby") ?? "",
  ].join("|");
}

/* `[tabindex]`: the h1 and the Hub's h2s, which take focus from a Retry. */
const FOCUSABLE = "a[href], button, input, [tabindex]";

// ── The module ──────────────────────────────────────────────────────────────

type Layout = "feed" | "hub";
type Status = "idle" | "loading" | "ready" | "error";
interface Slot { status: Status; topics: readonly HomeTopic[]; token: number }
interface Visit {
  layout: Layout;
  root: HTMLElement;
  heading: HTMLElement;
  status: HTMLElement;
  controller: AbortController;
  /** False while running on the boot snapshot: skeleton shown, nothing fetched yet. */
  ready: boolean;
}

export interface HomepageDeps {
  /** Route in-app (the bridge), falling back to a document load. */
  route: (href: string) => void;
  /** The boot snapshot: enough to put the loading root in before storage answers. */
  boot?: DfpSettings;
}

export function mountHomepage(opts: HomepageDeps): void {
  let settings: DfpSettings | null = opts.boot?.enabled ? opts.boot : null;
  let provisional = settings !== null;
  let scheduled = false;

  let cats: HomeCategory[] | null = null;
  let catsState: Status = "idle";
  let catsWaiters: (() => void)[] = [];

  let visit: Visit | null = null;
  const feed = {
    filter: null as number | null,
    topics: [] as readonly HomeTopic[],
    page: 0,
    more: false,
    status: "idle" as Status,
    moreStatus: "idle" as "idle" | "loading" | "error",
    pinnedOpen: false,
    token: 0,
    controller: null as AbortController | null,
    /** The first topic a Show more added, where focus goes when the button is gone. */
    firstNew: 0,
  };
  const newSlot = (): Slot => ({ status: "idle", topics: [], token: 0 });
  let hub = { announcements: newSlot(), continue: newSlot(), trending: newSlot() };
  const carousel: { observer: ResizeObserver | null } = { observer: null };

  let pill: HTMLLIElement | null = null;
  let customize: HTMLButtonElement | null = null;
  let panel: HTMLElement | null = null;
  let panelHead: HTMLElement | null = null;
  let panelStatus: HTMLElement | null = null;
  let panelCleanup: (() => void) | null = null;
  let drag: { cancel: () => void } | null = null;

  let writing = 0;
  let parked: DfpSettings | null = null;

  const onHome = () => location.pathname === "/";
  const active = () => !!settings?.enabled && onHome();
  const layoutOf = (s: DfpSettings): Layout | null => (s.homepage === "feed" || s.homepage === "hub" ? s.homepage : null);
  const listContainer = () =>
    document.querySelector<HTMLElement>("#main-outlet > .list-container") ??
    document.querySelector<HTMLElement>("#main-outlet .list-container");
  const signedIn = () => !!document.querySelector(SIGNED_IN);
  const byId = () => new Map((cats ?? []).map((c) => [c.id, c]));
  const topLevel = () => (cats ?? []).filter((c) => c.parentId === null);
  const settled = () => catsState === "ready" || catsState === "error";
  const reduced = () => settings?.motion !== "full" ||
    (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches);
  const isHidden = (id: number | null, map: ReadonlyMap<number, HomeCategory>) =>
    !!settings && categoryHidden(id, settings.homeHiddenCategories, (c) => map.get(c)?.parentId);

  // ── Categories ──
  function withCategories(then: () => void): void {
    if (settled()) { then(); return; }
    catsWaiters.push(then);
    if (catsState === "loading") return;
    catsState = "loading";
    const hit = normalizeCategories(readCache("site"));
    const done = () => {
      const waiting = catsWaiters;
      catsWaiters = [];
      for (const fn of waiting) fn();
    };
    if (hit.length) {
      cats = hit;
      catsState = "ready";
      done();
    }
    loadSiteCategories().then((list) => {
      const pruned = pruneCategories(list);
      const changed = writeCache("site", pruned) && hit.length > 0;
      cats = normalizeCategories(pruned);
      catsState = "ready";
      done();
      // The cached tree was painted and the forum's differs: redraw.
      if (changed) { renderRoot(); renderPanel(); }
    }).catch(() => {
      if (catsState === "loading") catsState = "error";
      done();
    });
  }

  // ── Loading ──
  /** Paints any cached copy at once, re-rendering only if the forum's answer differs.
   * `fail` runs only when nothing was shown, so a failed refresh stays quiet. */
  function load(key: string, path: string, signal: AbortSignal, current: () => boolean,
    apply: (page: TopicPage) => void, fail: () => void): boolean {
    const cached = normalizeTopicPage(readCache(key));
    if (cached) apply(cached);
    void fetchJson(path, signal).then((raw) => {
      const pruned = pruneTopicPage(raw);
      const page = pruned && normalizeTopicPage(pruned);
      if (!page) throw new Error(`${path} is not a topic list`);
      if (writeCache(key, pruned) && current()) apply(page);
      else if (!cached && current()) apply(page);
    }).catch(() => {
      if (!cached && current() && !signal.aborted) fail();
    });
    return !!cached;
  }

  function startVisit(layout: Layout, list: HTMLElement): void {
    const root = attrs(h("div", `dfp-home dfp-home--${layout}`), { [OWN]: "", "aria-busy": "true" });
    const heading = attrs(h("h1", "dfp-home-sr", "Home"), { tabindex: "-1" });
    const status = attrs(h("p", "dfp-home-sr"), { role: "status", "aria-live": "polite" });
    root.append(heading, status);
    root.addEventListener("click", (event) => {
      const link = (event.target as Element | null)?.closest?.("a[href]");
      const href = link?.getAttribute("href");
      if (!href || !href.startsWith("/") || href.startsWith("//") || !plainClick(event)) return;
      event.preventDefault();
      // "All categories": in-app, Discourse would keep the address at "/".
      const load = homeSwap(href, location.pathname);
      if (load) location.assign(load);
      else opts.route(href);
    });
    visit = { layout, root, heading, status, controller: new AbortController(), ready: !provisional };
    feed.filter = null;
    feed.topics = [];
    feed.status = "idle";
    feed.moreStatus = "idle";
    feed.pinnedOpen = false;
    hub = { announcements: newSlot(), continue: newSlot(), trending: newSlot() };
    list.before(root);
    if (visit.ready) begin();
    else renderRoot();
  }

  function endVisit(): void {
    if (!visit) return;
    visit.controller.abort();
    feed.controller?.abort();
    feed.controller = null;
    feed.token++;
    carousel.observer?.disconnect();
    carousel.observer = null;
    visit.root.remove();
    visit = null;
  }

  /** Starts the visit's requests, once real settings are in hand. */
  function begin(): void {
    const v = visit;
    if (!v || !settings) return;
    v.ready = true;
    if (v.layout === "feed") {
      // A remembered filter waits for the category tree; "All" can start right away.
      if (settings.homeFeedFilter === null) startFeed(null);
      withCategories(() => {
        if (visit !== v || !settings) return;
        if (settings.homeFeedFilter !== null) startFeed(feedFilterFor(settings, topLevel().map((c) => c.id)));
        else renderRoot();
      });
      if (settings.homeFeedFilter !== null) renderRoot();
    } else {
      startHub();
      withCategories(() => {
        if (visit !== v) return;
        startHub();
        renderRoot();
      });
      renderRoot();
    }
  }

  // ── Feed ──
  function startFeed(filter: number | null): void {
    const v = visit;
    if (!v) return;
    feed.controller?.abort();
    const controller = new AbortController();
    v.controller.signal.addEventListener("abort", () => controller.abort(), { once: true });
    feed.controller = controller;
    const token = ++feed.token;
    Object.assign(feed, { filter, topics: [], page: 0, more: false, status: "loading", moreStatus: "idle", firstNew: 0 });
    const map = byId();
    const cat = filter === null ? null : map.get(filter) ?? null;
    const had = load(`latest:${filter ?? "all"}`, latestPath(cat, map, 0), controller.signal,
      () => visit === v && feed.token === token && feed.page === 0,
      (page) => {
        Object.assign(feed, { topics: page.topics, more: page.more, status: "ready" });
        renderRoot();
      },
      () => {
        feed.status = "error";
        renderRoot();
      });
    if (!had) renderRoot();
  }

  function loadMore(): void {
    const v = visit;
    if (!v || !feed.more || feed.moreStatus === "loading" || !feed.controller) return;
    const token = feed.token;
    const next = feed.page + 1;
    const map = byId();
    const cat = feed.filter === null ? null : map.get(feed.filter) ?? null;
    feed.moreStatus = "loading";
    renderRoot();
    void fetchJson(latestPath(cat, map, next), feed.controller.signal).then((raw) => {
      const page = normalizeTopicPage(raw);
      if (!page) throw new Error("Not a topic list");
      if (visit !== v || feed.token !== token) return;
      const known = new Set(feed.topics.map((t) => t.id));
      const added = page.topics.filter((t) => !known.has(t.id));
      const shown = added.filter((t) => !t.pinned && !isHidden(t.categoryId, map));
      Object.assign(feed, {
        topics: [...feed.topics, ...added], page: next, more: page.more && page.topics.length > 0,
        moreStatus: "idle", firstNew: shown[0]?.id ?? 0,
      });
      announce(v.status, `${plural(shown.length, "more topic", "more topics")} loaded`);
      renderRoot();
    }).catch(() => {
      if (visit !== v || feed.token !== token || feed.controller?.signal.aborted) return;
      feed.moreStatus = "error";
      renderRoot();
    });
  }

  function chooseFilter(id: number | null): void {
    const v = visit;
    if (!v || id === feed.filter) return;
    startFeed(id);
    const name = id === null ? "all categories" : byId().get(id)?.name ?? "";
    announce(v.status, `Showing ${name}`);
    write({ homeFeedFilter: id });
  }

  function feedNodes(): Node[] {
    const s = settings!;
    const out: Node[] = [];
    const map = byId();
    const listed = homeCategoryList(topLevel(), s);
    if (cats && settled()) {
      const chips = attrs(h("div", "dfp-home-chips"), { role: "group", "aria-label": "Filter topics by category" });
      const chip = (id: number | null, name: string) => {
        const node = attrs(button("dfp-home-chip", name), { "aria-pressed": String(feed.filter === id) });
        if (id !== null) node.setAttribute("data-category-id", String(id));
        node.addEventListener("click", () => chooseFilter(id));
        chips.append(node);
      };
      chip(null, "All");
      for (const cat of listed) chip(cat.id, cat.name);
      out.push(chips);
    }
    const loading = feed.status === "loading" || feed.status === "idle" || !settled();
    if (loading) {
      if (!out.length) {
        const chips = hiddenFromAT(h("div", "dfp-home-chips"));
        for (let i = 0; i < 6; i++) chips.append(skel("chip"));
        out.push(chips);
      }
      const box = hiddenFromAT(h("div", "dfp-home-skeleton"));
      box.append(skel("heading"));
      for (let i = 0; i < 4; i++) {
        const item = h("div", "dfp-home-skel-item");
        item.append(skel("meta"), skel("title"), skel("line"), skel("line dfp-home-skel--short"));
        box.append(item);
      }
      out.push(box);
      return out;
    }
    if (feed.status === "error") {
      out.push(errorBox("Couldn't load the latest topics.", "alert", () => startFeed(feed.filter)));
      return out;
    }
    const now = Date.now();
    const visible = feed.topics.filter((t) => !isHidden(t.categoryId, map));
    const pinned = visible.filter((t) => t.pinned);
    const rest = visible.filter((t) => !t.pinned);
    if (pinned.length) out.push(pinnedNode(pinned, map));
    const groups = new Map<DateGroup, HomeTopic[]>();
    for (const t of rest) {
      const group = dateGroup(t.activityAt, now);
      groups.set(group, [...(groups.get(group) ?? []), t]);
    }
    for (const group of ["today", "yesterday", "week", "older"] as const) {
      const topics = groups.get(group);
      if (!topics) continue;
      const section = attrs(h("section", "dfp-home-group"), { "aria-labelledby": `dfp-home-group-${group}` });
      const title = h("h2", "dfp-home-group__title", GROUP_LABEL[group]);
      title.id = `dfp-home-group-${group}`;
      const list = h("ul", "dfp-home-topics");
      for (const t of topics) list.append(topicNode(t, map, now));
      section.append(title, list);
      out.push(section);
    }
    if (!rest.length) {
      const cat = feed.filter === null ? null : map.get(feed.filter);
      out.push(h("p", "dfp-home-empty", cat ? `No topics in ${cat.name} yet.` : "No topics yet."));
    }
    if (feed.more) {
      const more = h("div", "dfp-home-more");
      if (feed.moreStatus === "error") more.append(errorBox("Couldn't load more topics.", "status", loadMore));
      else {
        const next = button("dfp-home-btn dfp-home-more__btn", feed.moreStatus === "loading" ? "Loading" : "Show more");
        if (feed.moreStatus === "loading") next.setAttribute("aria-disabled", "true");
        next.addEventListener("click", () => { if (!disabled(next)) loadMore(); });
        more.append(next);
      }
      out.push(more);
    }
    return out;
  }

  function pinnedNode(topics: readonly HomeTopic[], map: ReadonlyMap<number, HomeCategory>): HTMLElement {
    const section = attrs(h("section", "dfp-home-pinned"), { "aria-label": "Pinned topics" });
    const toggle = attrs(button("dfp-home-pinned__toggle"), {
      "aria-expanded": String(feed.pinnedOpen), "aria-controls": "dfp-home-pinned-list",
    });
    toggle.append(icon("pin"), h("span", "dfp-home-pinned__label", "Pinned"),
      h("span", "dfp-home-pinned__count", plural(topics.length, "topic", "topics")), icon("down", "dfp-home-pinned__chevron"));
    const list = h("ul", "dfp-home-pinned__list");
    list.id = "dfp-home-pinned-list";
    list.hidden = !feed.pinnedOpen;
    for (const t of topics) {
      const item = h("li", "dfp-home-pinned__item");
      const link = h("a", "dfp-home-pinned__link", t.title);
      link.setAttribute("href", topicHref(t));
      item.append(link);
      const cat = t.categoryId === null ? undefined : map.get(t.categoryId);
      if (cat) item.append(categoryMark(cat, null));
      list.append(item);
    }
    // Toggled in place: a full render would rebuild the list it is opening.
    toggle.addEventListener("click", () => {
      feed.pinnedOpen = !feed.pinnedOpen;
      toggle.setAttribute("aria-expanded", String(feed.pinnedOpen));
      list.hidden = !feed.pinnedOpen;
    });
    section.append(toggle, list);
    return section;
  }

  function topicNode(t: HomeTopic, map: ReadonlyMap<number, HomeCategory>, now: number): HTMLElement {
    const read = t.lastRead !== null && t.highest > 0 && t.lastRead >= t.highest && !t.unseen && t.unread === 0;
    const item = attrs(h("li", `dfp-home-topic${read ? " dfp-home-topic--read" : ""}`), { "data-topic-id": String(t.id) });
    const context = h("div", "dfp-home-topic__context");
    const cat = t.categoryId === null ? undefined : map.get(t.categoryId);
    if (cat) context.append(categoryMark(cat, categoryHref(cat, map)));
    if (t.tags.length) {
      const tags = attrs(h("ul", "dfp-home-tags"), { "aria-label": "Tags" });
      for (const tag of t.tags) {
        const li = h("li");
        const link = h("a", "dfp-home-tag", tag);
        link.setAttribute("href", tagHref(tag));
        li.append(link);
        tags.append(li);
      }
      context.append(tags);
    }
    const title = h("h3", "dfp-home-topic__title");
    const link = h("a", "dfp-home-topic__link", t.title);
    link.setAttribute("href", topicHref(t));
    title.append(link);
    if (t.unseen) {
      const dot = h("span", "dfp-home-new");
      dot.append(h("span", "dfp-home-sr", "New topic"));
      title.append(dot);
    }
    if (t.unread > 0) title.append(unreadCount(t.unread));
    item.append(context, title);
    if (settings!.homeFeedExcerpts && t.excerpt) item.append(h("p", "dfp-home-topic__excerpt", t.excerpt));
    const stats = h("p", "dfp-home-stats");
    if (t.solved) stats.append(h("span", "dfp-home-solved", "Solved"));
    stats.append(stat(plural(t.replies, "reply", "replies")), stat(plural(t.views, "view", "views")));
    const age = timeStat(t.activityAt, now);
    if (age) stats.append(age);
    item.append(stats);
    return item;
  }

  function errorBox(text: string, role: "alert" | "status", retry: () => void): HTMLElement {
    const box = attrs(h("div", "dfp-home-error"), { role });
    const again = button("dfp-home-btn", "Retry");
    again.addEventListener("click", retry);
    box.append(h("p", "dfp-home-error__text", text), again);
    return box;
  }

  // ── Hub ──
  function loadSlot(id: "announcements" | "continue" | "trending", key: string, path: string): void {
    const v = visit;
    if (!v) return;
    const slot = hub[id];
    const token = ++slot.token;
    slot.status = "loading";
    load(key, path, v.controller.signal, () => visit === v && hub[id].token === token,
      (page) => {
        Object.assign(slot, { status: "ready", topics: page.topics });
        renderRoot();
      },
      () => {
        slot.status = "error";
        renderRoot();
      });
  }

  /** Asks for every shown section's payload that has not been asked for yet. */
  function startHub(): void {
    if (!visit?.ready || visit.layout !== "hub" || !settings) return;
    const shown = visibleHubSections(settings.homeHubSections);
    if (shown.includes("trending") && hub.trending.status === "idle") loadSlot("trending", "top:weekly", "/top.json?period=weekly");
    if (shown.includes("continue") && hub.continue.status === "idle" && signedIn()) loadSlot("continue", "unread", "/unread.json");
    const ann = settled() && cats ? announcementsCategory(cats) : null;
    if (shown.includes("announcements") && hub.announcements.status === "idle" && ann && !isHidden(ann.id, byId())) {
      loadSlot("announcements", `announcements:${ann.id}`, latestPath(ann, byId(), 0));
    }
  }

  function retrySlot(id: "announcements" | "continue" | "trending"): void {
    hub[id].status = "idle";
    if (id === "announcements" && catsState === "error") catsState = "idle";
    startHub();
    withCategories(() => { startHub(); renderRoot(); });
    renderRoot();
  }

  function sectionShell(id: HubSectionId): [HTMLElement, HTMLElement] {
    const section = attrs(h("section", `dfp-home-section dfp-home-section--${id}`), { "aria-labelledby": `dfp-home-${id}` });
    const head = h("div", "dfp-home-section__head");
    const title = attrs(h("h2", "dfp-home-section__title", HUB_SECTION_LABEL[id]), { tabindex: "-1" });
    title.id = `dfp-home-${id}`;
    head.append(title);
    section.append(head);
    return [section, head];
  }

  function viewAll(href: string): HTMLAnchorElement {
    const link = h("a", "dfp-home-section__more", "View all");
    link.setAttribute("href", href);
    return link;
  }

  function hubNodes(): Node[] {
    if (!settled() || !visit?.ready) {
      const box = hiddenFromAT(h("div", "dfp-home-skeleton"));
      box.append(skel("heading"), skelCards(4), skel("heading"), skelRows(4));
      return [box];
    }
    const map = byId();
    const now = Date.now();
    const out: Node[] = [];
    for (const id of visibleHubSections(settings!.homeHubSections)) {
      const node = id === "announcements" ? announcementsNode(map, now)
        : id === "continue" ? continueNode(map, now)
        : id === "trending" ? trendingNode(map)
        : browseNode(map);
      if (node) out.push(node);
    }
    return out;
  }

  function slotBody(id: "announcements" | "continue" | "trending", loading: () => HTMLElement, failure: string): HTMLElement | null {
    const slot = hub[id];
    if (slot.status === "error") return errorBox(failure, "status", () => retrySlot(id));
    if (slot.status !== "ready") return loading();
    return null;
  }

  function announcementsNode(map: ReadonlyMap<number, HomeCategory>, now: number): HTMLElement | null {
    const ann = cats ? announcementsCategory(cats) : null;
    if (catsState === "error") {
      const [section] = sectionShell("announcements");
      section.append(errorBox("Couldn't load announcements.", "status", () => retrySlot("announcements")));
      return section;
    }
    if (!ann || isHidden(ann.id, map)) return null;
    const [section, head] = sectionShell("announcements");
    const tools = h("div", "dfp-home-section__tools");
    tools.append(viewAll(categoryHref(ann, map)));
    head.append(tools);
    const pending = slotBody("announcements", () => skelCards(4), "Couldn't load announcements.");
    if (pending) { section.append(pending); return section; }
    const topics = [...hub.announcements.topics]
      .filter((t) => !isHidden(t.categoryId, map))
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, MAX_CARDS);
    if (!topics.length) {
      section.append(h("p", "dfp-home-empty", "No announcements yet."));
      return section;
    }
    const list = h("ul", "dfp-home-cards");
    list.id = "dfp-home-cards";
    for (const t of topics) list.append(cardNode(t, map.get(t.categoryId ?? 0) ?? ann, now));
    const prev = attrs(button("dfp-home-nav-btn"), { "aria-label": "Previous announcements", "aria-controls": "dfp-home-cards", "aria-disabled": "true" });
    const next = attrs(button("dfp-home-nav-btn"), { "aria-label": "Next announcements", "aria-controls": "dfp-home-cards" });
    prev.append(icon("left"));
    next.append(icon("right"));
    tools.append(prev, next);
    section.append(list);
    wireCarousel(list, tools, prev, next);
    return section;
  }

  function emptyThumb(cat: HomeCategory): HTMLElement {
    const thumb = hiddenFromAT(paint(h("div", "dfp-home-card__thumb dfp-home-card__thumb--empty"), cat));
    thumb.append(h("span", "dfp-home-card__mark", cat.name));
    return thumb;
  }

  function cardNode(t: HomeTopic, cat: HomeCategory, now: number): HTMLElement {
    const card = h("li", "dfp-home-card");
    let thumb: HTMLElement;
    if (t.image) {
      thumb = hiddenFromAT(h("div", "dfp-home-card__thumb"));
      // Set before src: an <img> fetches as soon as it has one, attached or not.
      const img = attrs(h("img", "dfp-home-card__img"), { alt: "", loading: "lazy", decoding: "async", referrerpolicy: "no-referrer" });
      img.addEventListener("error", () => thumb.replaceWith(emptyThumb(cat)), { once: true });
      img.setAttribute("src", t.image);
      thumb.append(img);
    } else thumb = emptyThumb(cat);
    const title = h("h3", "dfp-home-card__title");
    const link = h("a", "dfp-home-card__link", t.title);
    link.setAttribute("href", topicHref(t));
    title.append(link);
    card.append(thumb, title);
    if (t.excerpt) card.append(h("p", "dfp-home-card__desc", t.excerpt));
    const source = h("p", "dfp-home-card__source");
    const age = timeStat(t.createdAt, now);
    if (age) source.append(age);
    source.append(stat(plural(t.replies, "reply", "replies")));
    card.append(source);
    return card;
  }

  /** Prev/next page the row; gone when all cards fit, aria-disabled at either end. */
  function wireCarousel(list: HTMLElement, tools: HTMLElement, prev: HTMLButtonElement, next: HTMLButtonElement): void {
    const update = () => {
      const width = list.clientWidth || 0;
      const fits = (list.scrollWidth || 0) <= width + 1;
      for (const nav of [prev, next]) {
        if (fits) nav.remove();
        else if (!nav.isConnected && list.isConnected) tools.append(nav);
      }
      if (fits) return;
      setDisabled(prev, list.scrollLeft <= 1);
      setDisabled(next, list.scrollLeft + width >= list.scrollWidth - 1);
    };
    const page = (dir: number, nav: HTMLButtonElement) => nav.addEventListener("click", () => {
      if (!disabled(nav)) list.scrollBy({ left: dir * list.clientWidth, behavior: reduced() ? "auto" : "smooth" });
    });
    page(-1, prev);
    page(1, next);
    list.addEventListener("scroll", update, { passive: true });
    carousel.observer?.disconnect();
    carousel.observer = typeof ResizeObserver === "function" ? new ResizeObserver(update) : null;
    carousel.observer?.observe(list);
    queueMicrotask(update);
  }

  function rowNode(t: HomeTopic, href: string, cat: HomeCategory | undefined, facts: (HTMLElement | null)[]): HTMLElement {
    const row = h("li", "dfp-home-row");
    const body = h("div", "dfp-home-row__body");
    const link = h("a", "dfp-home-row__link", t.title);
    link.setAttribute("href", href);
    const meta = h("p", "dfp-home-row__meta");
    if (cat) meta.append(categoryMark(cat, null));
    for (const fact of facts) if (fact) meta.append(fact);
    body.append(link, meta);
    row.append(body);
    return row;
  }

  function continueNode(map: ReadonlyMap<number, HomeCategory>, now: number): HTMLElement | null {
    if (!signedIn() || hub.continue.status === "idle") return null;
    const pending = slotBody("continue", () => skelRows(2), "Couldn't load your unread topics.");
    const topics = hub.continue.topics.filter((t) => t.unread > 0 && !isHidden(t.categoryId, map)).slice(0, MAX_CONTINUE);
    if (!pending && !topics.length) return null;
    const [section] = sectionShell("continue");
    if (pending) { section.append(pending); return section; }
    const list = h("ul", "dfp-home-rows");
    for (const t of topics) {
      const row = rowNode(t, unreadHref(t), map.get(t.categoryId ?? 0), [timeStat(t.activityAt, now)]);
      row.append(unreadCount(t.unread));
      list.append(row);
    }
    section.append(list);
    return section;
  }

  function trendingNode(map: ReadonlyMap<number, HomeCategory>): HTMLElement {
    const [section, head] = sectionShell("trending");
    const tools = h("div", "dfp-home-section__tools");
    tools.append(viewAll("/top?period=weekly"));
    head.append(tools);
    const pending = slotBody("trending", () => skelRows(4), "Couldn't load trending topics.");
    if (pending) { section.append(pending); return section; }
    const topics = hub.trending.topics.filter((t) => !isHidden(t.categoryId, map)).slice(0, MAX_TRENDING);
    if (!topics.length) {
      section.append(h("p", "dfp-home-empty", "Nothing trending this week."));
      return section;
    }
    const list = h("ol", "dfp-home-rows dfp-home-rows--ranked");
    for (const t of topics) {
      list.append(rowNode(t, topicHref(t), map.get(t.categoryId ?? 0),
        [stat(plural(t.replies, "reply", "replies")), stat(plural(t.likes, "like", "likes"))]));
    }
    section.append(list);
    return section;
  }

  function browseNode(map: ReadonlyMap<number, HomeCategory>): HTMLElement {
    const [section] = sectionShell("browse");
    if (catsState === "error" || !cats) {
      section.append(errorBox("Couldn't load categories.", "status", () => {
        catsState = "idle";
        withCategories(() => { startHub(); renderRoot(); });
        renderRoot();
      }));
      return section;
    }
    const browse = h("div", "dfp-home-browse");
    for (const top of homeCategoryList(topLevel(), settings!)) {
      const group = h("div", "dfp-home-browse__group");
      const title = h("h3", "dfp-home-browse__title");
      const link = paint(h("a", "dfp-home-browse__link"), top);
      link.setAttribute("href", categoryHref(top, map));
      nameThenLock(link, top);
      title.append(link);
      group.append(title);
      const subs = cats.filter((c) => c.parentId === top.id);
      if (subs.length) {
        const list = h("ul", "dfp-home-browse__list");
        for (const sub of subs) {
          const li = h("li");
          const a = h("a", undefined, sub.name);
          a.setAttribute("href", categoryHref(sub, map));
          li.append(a);
          list.append(li);
        }
        group.append(list);
      }
      browse.append(group);
    }
    const all = h("a", "dfp-home-all", "All categories");
    all.setAttribute("href", "/categories");
    section.append(browse, all);
    return section;
  }

  // ── Rendering the root ──
  function renderRoot(): void {
    const v = visit;
    if (!v || !settings) return;
    const focused = document.activeElement && v.root.contains(document.activeElement) ? document.activeElement : null;
    const key = focused ? focusKeyOf(focused) : null;
    // A Retry won't survive the render: focus moves to its section's heading, else the h1.
    const retryIn = focused?.closest(".dfp-home-error") ? focused.closest("section")?.getAttribute("aria-labelledby") ?? "" : null;
    carousel.observer?.disconnect();
    carousel.observer = null;
    const nodes = v.layout === "feed" ? feedNodes() : hubNodes();
    for (const node of [...v.root.children]) if (node !== v.heading && node !== v.status) node.remove();
    v.status.before(...nodes);
    const busy = v.layout === "feed" ? feed.status !== "ready" && feed.status !== "error" || !settled() : !settled() || !v.ready;
    if (v.root.getAttribute("aria-busy") !== String(busy)) v.root.setAttribute("aria-busy", String(busy));
    const loadingText = v.layout === "feed" ? "Loading topics" : "Loading";
    if (busy && !v.status.textContent) v.status.textContent = loadingText;
    else if (!busy && v.status.textContent === loadingText) v.status.textContent = "";
    if (key) {
      restoreFocus(v.root, key, retryIn === null ? null
        : (retryIn && v.root.querySelector<HTMLElement>(`[id="${retryIn}"][tabindex]`)) || v.heading);
    }
  }

  function restoreFocus(container: HTMLElement, key: string, fallback: HTMLElement | null = null): void {
    const target = [...container.querySelectorAll<HTMLElement>(FOCUSABLE)].find((node) => focusKeyOf(node) === key)
      ?? (key === "more" && feed.firstNew
        ? container.querySelector<HTMLElement>(`[data-topic-id="${feed.firstNew}"] .dfp-home-topic__link`) : null)
      ?? fallback;
    target?.focus({ preventScroll: true });
  }

  /** Repeated words get a trailing space so screen readers announce them again. */
  function announce(region: HTMLElement | null, message: string): void {
    if (region) region.textContent = region.textContent === message ? `${message} ` : message;
  }

  // ── Pill and button ──
  function placeChrome(): void {
    const s = settings!;
    const nav = document.querySelector<HTMLElement>("ul#navigation-bar.nav-pills, #navigation-bar");
    if (s.homepage !== "classic" && nav) {
      if (!pill) {
        pill = attrs(h("li", "dfp-home-pill"), { [OWN]: "" });
        const link = attrs(h("a", "active", "Home"), { href: "/", "aria-current": "page" });
        // It is the page being shown: a plain click on it goes nowhere.
        link.addEventListener("click", (event) => { if (plainClick(event)) event.preventDefault(); });
        pill.append(link);
      }
      if (nav.firstElementChild !== pill) nav.prepend(pill);
    } else pill?.remove();
    const controls = document.querySelector<HTMLElement>(".list-controls .navigation-controls, .navigation-controls");
    if (controls) {
      if (!customize) {
        // An icon button: the label is for screen readers, the title for the pointer.
        customize = attrs(button("dfp-home-customize"), {
          [OWN]: "", "aria-haspopup": "dialog", "aria-expanded": "false", "aria-controls": "dfp-home-panel",
          title: "Customize home",
        });
        customize.append(icon("sliders"), h("span", "dfp-home-customize__label", "Customize"));
        customize.addEventListener("click", () => (panel ? closePanel(false) : openPanel()));
      }
      if (controls.firstElementChild !== customize) controls.prepend(customize);
    }
  }

  // ── Customize panel ──
  function openPanel(): void {
    if (panel || !customize || !settings) return;
    panel = attrs(h("div", "dfp-home-panel"), {
      id: "dfp-home-panel", [OWN]: "", role: "dialog", "aria-modal": "false", "aria-labelledby": "dfp-home-panel-title",
    });
    panelHead = h("div", "dfp-home-panel__head");
    const title = h("h2", "dfp-home-panel__title", "Customize home");
    title.id = "dfp-home-panel-title";
    const close = attrs(button("dfp-home-icon-btn dfp-home-panel__close"), { "aria-label": "Close" });
    close.append(icon("close"));
    close.addEventListener("click", () => closePanel(true));
    panelHead.append(title, close);
    panelStatus = attrs(h("p", "dfp-home-sr"), { role: "status", "aria-live": "polite" });
    panel.append(panelHead, panelStatus);
    document.body.append(panel);
    positionPanel();
    customize.setAttribute("aria-expanded", "true");
    renderPanel();
    panel.querySelector<HTMLElement>(".dfp-home-layout__input[checked]")?.focus();

    const onPointer = (event: Event) => {
      const target = event.target as Node | null;
      if (target && !panel?.contains(target) && !customize?.contains(target)) closePanel(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (drag) drag.cancel();
      else closePanel(true);
    };
    const onResize = () => positionPanel();
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onResize);
    panelCleanup = () => {
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
    };
    withCategories(() => renderPanel());
  }

  function closePanel(returnFocus: boolean): void {
    if (!panel) return;
    drag?.cancel();
    panelCleanup?.();
    panelCleanup = null;
    panel.remove();
    panel = panelHead = panelStatus = null;
    customize?.setAttribute("aria-expanded", "false");
    if (returnFocus && customize?.isConnected) customize.focus();
  }

  /** Under its button, in page coordinates, so it scrolls with its row. */
  function positionPanel(): void {
    const rect = panel && customize?.isConnected ? customize.getBoundingClientRect?.() : null;
    if (!panel || !rect) return;
    const width = document.documentElement.clientWidth || window.innerWidth || 0;
    panel.style.setProperty("--dfp-home-panel-top", `${Math.round(rect.bottom + (window.scrollY || 0) + 8)}px`);
    panel.style.setProperty("--dfp-home-panel-right", `${Math.max(0, Math.round(width - rect.right))}px`);
  }

  function renderPanel(): void {
    if (!panel || !panelHead || !panelStatus || !settings) return;
    drag?.cancel();
    const key = document.activeElement && panel.contains(document.activeElement) ? focusKeyOf(document.activeElement) : null;
    const nodes = [layoutSection(), categorySection(), optionsSection()].filter((n): n is HTMLElement => n !== null);
    for (const node of [...panel.children]) if (node !== panelHead && node !== panelStatus) node.remove();
    panelStatus.before(...nodes);
    if (key) restoreFocus(panel, key);
  }

  function layoutSection(): HTMLElement {
    const fieldset = h("fieldset", "dfp-home-panel__section dfp-home-layouts");
    fieldset.append(h("legend", "dfp-home-panel__label", "Layout"));
    for (const layout of HOMEPAGES) {
      const label = h("label", "dfp-home-layout");
      const input = attrs(h("input", "dfp-home-layout__input"), { type: "radio", name: "dfp-home-layout", value: layout });
      if (settings!.homepage === layout) input.setAttribute("checked", "");
      input.checked = settings!.homepage === layout;
      input.addEventListener("change", () => {
        if (input.checked && settings?.homepage !== layout) write({ homepage: layout }, `Layout: ${HOMEPAGE_INFO[layout].label}.`);
      });
      const text = h("span", "dfp-home-layout__text");
      text.append(h("span", "dfp-home-layout__name", HOMEPAGE_INFO[layout].label), h("span", "dfp-home-layout__note", HOMEPAGE_INFO[layout].note));
      label.append(input, text);
      fieldset.append(label);
    }
    return fieldset;
  }

  function categorySection(): HTMLElement {
    const s = settings!;
    const section = attrs(h("section", "dfp-home-panel__section"), { "aria-labelledby": "dfp-home-panel-categories" });
    const head = h("div", "dfp-home-panel__row-head");
    const title = h("h3", "dfp-home-panel__label", "Categories");
    title.id = "dfp-home-panel-categories";
    // Reset restores the order only, so undoing a drag never unhides anything.
    const reset = attrs(button("dfp-home-link-btn", "Reset to forum order"), { id: "dfp-home-reset-order" });
    setDisabled(reset, !s.homeCategoryOrder.length);
    reset.addEventListener("click", () => {
      if (!disabled(reset)) write({ homeCategoryOrder: [] }, "Categories reset to the forum's order.");
    });
    head.append(title);
    if (s.homeHiddenCategories.length) {
      // Short on screen to fit the row; the aria-label keeps the full phrase.
      const showAll = attrs(button("dfp-home-link-btn", "Show all"), { id: "dfp-home-show-all", "aria-label": "Show all categories" });
      showAll.addEventListener("click", () => {
        write({ homeHiddenCategories: [] }, "Every category is on the homepage again.");
        // This button is about to go, so focus moves to Reset beside it.
        panel?.querySelector<HTMLElement>("#dfp-home-reset-order")?.focus({ preventScroll: true });
      });
      head.append(showAll);
    }
    head.append(reset);
    section.append(head);
    if (catsState !== "ready" || !cats) {
      const failed = catsState === "error";
      section.append(h("p", "dfp-home-panel__note", failed ? "Couldn't load the categories." : "Loading categories."));
      if (failed) {
        const again = button("dfp-home-link-btn", "Retry");
        again.addEventListener("click", () => {
          catsState = "idle";
          withCategories(() => { renderPanel(); renderRoot(); });
          renderPanel();
        });
        section.append(again);
      }
      return section;
    }
    section.append(h("p", "dfp-home-panel__note", "Drag a row, or use its arrows, to reorder. Hidden categories stay listed here."));
    const forum = topLevel().map((c) => c.id);
    const map = byId();
    const shown = applyCategoryOrder(topLevel(), s.homeCategoryOrder);
    const list = attrs(h("ol", "dfp-home-order"), { "aria-labelledby": "dfp-home-panel-categories" });
    shown.forEach((cat, index) => {
      const hidden = s.homeHiddenCategories.includes(cat.id);
      list.append(orderRow({
        attr: "data-category-id", id: String(cat.id), name: cat.name, cat: map.get(cat.id), hidden,
        first: index === 0, last: index === shown.length - 1,
        toggleLabel: `Show ${cat.name} on the homepage`,
        move: (delta) => {
          const next = moveCategory(forum, settings!.homeCategoryOrder, cat.id, delta);
          if (next !== settings!.homeCategoryOrder) moved(cat.name, next, index + delta, shown.length);
        },
        place: (to) => {
          const next = placeCategory(forum, settings!.homeCategoryOrder, cat.id, to);
          if (next !== settings!.homeCategoryOrder) moved(cat.name, next, to, shown.length);
        },
        toggle: () => write(
          { homeHiddenCategories: setCategoryHidden(settings!.homeHiddenCategories, cat.id, !hidden) },
          `${cat.name} ${hidden ? "shown on" : "hidden from"} the homepage.`),
      }));
    });
    section.append(list);
    return section;
  }

  function moved(name: string, order: readonly number[], index: number, total: number): void {
    write({ homeCategoryOrder: [...order] }, `${name} moved to position ${index + 1} of ${total}.`);
  }

  function optionsSection(): HTMLElement | null {
    const s = settings!;
    if (s.homepage === "classic") return null;
    const section = attrs(h("section", "dfp-home-panel__section"), { "aria-labelledby": "dfp-home-panel-options" });
    const title = h("h3", "dfp-home-panel__label",
      s.homepage === "hub" ? "Hub sections" : s.homepage === "feed" ? "Feed options" : "Compact options");
    title.id = "dfp-home-panel-options";
    section.append(title);
    if (s.homepage === "hub") {
      const list = attrs(h("ol", "dfp-home-order"), { "aria-labelledby": "dfp-home-panel-options" });
      const total = s.homeHubSections.length;
      s.homeHubSections.forEach((entry, index) => {
        const label = HUB_SECTION_LABEL[entry.id];
        const step = (from: number, to: number) => {
          let next = settings!.homeHubSections;
          for (let at = from; at !== to; at += to > at ? 1 : -1) next = moveHubSection(next, entry.id, to > at ? 1 : -1);
          if (next !== settings!.homeHubSections) {
            write({ homeHubSections: next }, `${label} moved to position ${to + 1} of ${total}.`);
          }
        };
        list.append(orderRow({
          attr: "data-section-id", id: entry.id, name: label, hidden: !entry.visible,
          first: index === 0, last: index === total - 1, toggleLabel: `Show ${label}`,
          move: (delta) => step(index, index + delta),
          place: (to) => step(index, to),
          toggle: () => write({ homeHubSections: setHubSectionVisible(settings!.homeHubSections, entry.id, !entry.visible) },
            `${label} ${entry.visible ? "hidden" : "shown"}.`),
        }));
      });
      section.append(list);
      return section;
    }
    const feedOption = s.homepage === "feed";
    const on = feedOption ? s.homeFeedExcerpts : s.homeCompactSubcategories;
    const option = attrs(button("dfp-home-option"), { role: "switch", "aria-checked": String(on) });
    const text = h("span", "dfp-home-option__text");
    text.append(
      h("span", "dfp-home-option__name", feedOption ? "Show excerpts" : "Show subcategories"),
      h("span", "dfp-home-option__note", feedOption ? "Two lines of each topic under its title." : "The subcategory links under each category."),
    );
    option.append(text, hiddenFromAT(h("span", "dfp-home-switch")));
    option.addEventListener("click", () => write(
      feedOption ? { homeFeedExcerpts: !on } : { homeCompactSubcategories: !on },
      `${feedOption ? "Excerpts" : "Subcategories"} ${on ? "hidden" : "shown"}.`));
    section.append(option);
    return section;
  }

  interface RowSpec {
    attr: "data-category-id" | "data-section-id";
    id: string;
    name: string;
    cat?: HomeCategory | undefined;
    hidden: boolean;
    first: boolean;
    last: boolean;
    toggleLabel: string;
    move: (delta: -1 | 1) => void;
    place: (to: number) => void;
    toggle: () => void;
  }

  function orderRow(spec: RowSpec): HTMLLIElement {
    const row = attrs(h("li", `dfp-home-order__item${spec.hidden ? " dfp-home-order__item--hidden" : ""}`), { [spec.attr]: spec.id });
    const handle = hiddenFromAT(h("span", "dfp-home-order__handle"));
    handle.append(icon("grip"));
    handle.addEventListener("pointerdown", (event) => startDrag(event as PointerEvent, row, handle, spec.place));
    const name = spec.cat ? categoryMark(spec.cat, null, "dfp-home-order__name ") : h("span", "dfp-home-order__name", spec.name);
    const tools = h("span", "dfp-home-order__tools");
    const arrow = (delta: -1 | 1, end: boolean) => {
      const node = attrs(button("dfp-home-icon-btn"), { "aria-label": `Move ${spec.name} ${delta < 0 ? "up" : "down"}` });
      if (end) node.setAttribute("aria-disabled", "true");
      node.append(icon(delta < 0 ? "up" : "down"));
      node.addEventListener("click", () => { if (!disabled(node)) spec.move(delta); });
      return node;
    };
    const toggle = attrs(button("dfp-home-switch"), { role: "switch", "aria-checked": String(!spec.hidden), "aria-label": spec.toggleLabel });
    toggle.addEventListener("click", spec.toggle);
    tools.append(arrow(-1, spec.first), arrow(1, spec.last), toggle);
    row.append(handle, name, tools);
    return row;
  }

  /** Pointer events rather than HTML5 drag and drop, whose ghost ignores the theme. */
  function startDrag(event: PointerEvent, row: HTMLElement, handle: HTMLElement, place: (to: number) => void): void {
    if (event.button !== 0 || drag || !row.parentElement) return;
    event.preventDefault();
    const items = [...row.parentElement.children] as HTMLElement[];
    const from = items.indexOf(row);
    let to = from;
    let marked: HTMLElement | null = null;
    try { handle.setPointerCapture(event.pointerId); } catch { /* not every pointer can be captured; moves still arrive */ }
    row.classList.add("dfp-home-order__item--dragging");
    const unmark = () => marked?.classList.remove("dfp-home-order__item--drop-before", "dfp-home-order__item--drop-after");
    const move = (e: Event) => {
      const y = (e as PointerEvent).clientY;
      let before = items.findIndex((item) => {
        const r = item.getBoundingClientRect();
        return y < r.top + r.height / 2;
      });
      if (before < 0) before = items.length;
      to = before > from ? before - 1 : before;
      unmark();
      marked = null;
      if (to === from) return;
      marked = before < items.length ? items[before]! : items[items.length - 1]!;
      marked.classList.add(before < items.length ? "dfp-home-order__item--drop-before" : "dfp-home-order__item--drop-after");
    };
    const end = (commit: boolean) => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", cancel);
      row.classList.remove("dfp-home-order__item--dragging");
      unmark();
      drag = null;
      if (commit && to !== from) place(to);
    };
    const up = () => end(true);
    const cancel = () => end(false);
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", cancel);
    drag = { cancel };
  }

  // ── Settings ──
  /** Applies at once, then saves. Echoes are parked while writes are in flight, or the
   * echo of the first of two quick moves would briefly undo the second. */
  function write(patch: SettingsPatch, message?: string): void {
    if (!settings) return;
    writing++;
    update(normalizeSettings({ ...settings, ...patch }));
    if (message) announce(panelStatus, message);
    void setSettings(patch)
      .catch(() => announce(panelStatus, "Couldn't save that change."))
      .finally(() => {
        writing--;
        if (!writing && parked) {
          const latest = parked;
          parked = null;
          update(latest);
        }
      });
  }

  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

  function update(next: DfpSettings): void {
    const prev = settings;
    settings = next;
    provisional = false;
    if (!active()) { leave(); return; }
    const changed = (k: keyof DfpSettings) => !prev || !same(prev[k], next[k]);
    const lists = changed("homeCategoryOrder") || changed("homeHiddenCategories");
    if (visit && layoutOf(next) !== visit.layout) endVisit();
    if (panel && (lists || changed("homepage") || changed("homeHubSections") || changed("homeFeedExcerpts") || changed("homeCompactSubcategories"))) renderPanel();
    if (visit) {
      if (!visit.ready) begin();
      else if (visit.layout === "feed") {
        // The filtered category was just hidden, so fall back to All.
        if (feed.filter !== null && isHidden(feed.filter, byId())) startFeed(null);
        else if (lists || changed("homeFeedExcerpts")) renderRoot();
      } else if (lists || changed("homeHubSections")) {
        startHub();
        renderRoot();
      }
    }
    place();
    schedule();
  }

  // ── Placement ──
  /** Also runs from the observer, before paint, so the forum's list never flashes. */
  function place(): void {
    if (!active()) {
      if (visit) endVisit();
      return;
    }
    const layout = layoutOf(settings!);
    if (!layout) {
      if (visit) endVisit();
      return;
    }
    const list = listContainer();
    if (!list) return;
    if (!visit) startVisit(layout, list);
    else if (visit.root.nextElementSibling !== list) list.before(visit.root);
  }

  function leave(): void {
    endVisit();
    closePanel(false);
    pill?.remove();
    customize?.remove();
  }

  // setTimeout, not requestAnimationFrame, which never fires in a background tab.
  function schedule(): void {
    if (scheduled) return;
    scheduled = true;
    setTimeout(() => {
      scheduled = false;
      if (!active()) { leave(); return; }
      place();
      placeChrome();
      if (visit?.layout === "hub" && hub.continue.status === "idle") {
        startHub();
        if (hub.continue.status !== "idle") renderRoot();
      }
    }, 0);
  }

  const observer = new MutationObserver((records) => {
    const foreign = records.some((record) => {
      const target = record.target instanceof Element ? record.target : record.target.parentElement;
      if (target?.closest(`[${OWN}]`)) return false;
      const changed = [...record.addedNodes, ...record.removedNodes];
      return !changed.length || changed.some((node) => !(node instanceof Element && node.hasAttribute(OWN)));
    });
    if (!foreign) return;
    if (active()) place();
    else if (visit || pill?.isConnected || customize?.isConnected || panel) leave();
    schedule();
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener("popstate", schedule);

  // The forum's links between "/" and "/categories" (see homeSwap). Capture runs this
  // before Discourse, and stopping propagation keeps it from routing the page too.
  document.addEventListener("click", (event) => {
    if (!settings?.enabled || !layoutOf(settings) || !plainClick(event)) return;
    const link = (event.target as Element | null)?.closest?.("a[href]");
    if (!link || (link.getAttribute("target") ?? "_self") !== "_self") return;
    const path = homeSwap(link.getAttribute("href"), location.pathname);
    if (!path) return;
    event.preventDefault();
    event.stopPropagation();
    location.assign(path);
  }, true);

  onSettingsChanged((next) => {
    if (writing) parked = next;
    else update(next);
  });
  void getSettings().then((stored) => {
    if (provisional || !settings) update(stored);
  });
}
