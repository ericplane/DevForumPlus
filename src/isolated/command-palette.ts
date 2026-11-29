// The ⌘K palette: search, filter chips, settings commands and recently visited topics.

import { MOD, chord, joinerFor } from "./platform";
import { OLD_AFTER, ageLabel, agoLabel } from "../core/age";
import { getSettings, onSettingsChanged, setSettings } from "../core/settings";
import { DENSITIES, HOMEPAGES, THEMES, WIDTHS, isModuleEnabled, type DfpSettings, type Homepage } from "../core/settings-schema";
import { HOMEPAGE_INFO } from "../core/homepage";
import { showOnboarding } from "./onboarding";
import { decodeEntities, loadSiteCategories, type SiteCategory } from "./site-data";

const HOTKEY = "k";
const DEBOUNCE_MS = 180;
const MAX_LOCAL = 6;
const MAX_REMOTE = 8;
const MAX_COMMANDS = 8;
// Few enough that members never push topics off the first screen; more in "@" mode.
const MAX_MEMBERS = 4;
const MAX_MEMBERS_ONLY = 8;
/** Stored and shown: a dozen is a session's worth; five is what fits above "Go to". */
const MAX_RECENT_STORED = 12;
const MAX_RECENT_SHOWN = 5;
const RECENT_KEY = "dfp:recent";
// Two flags, so the on-device browsing record can be turned off without losing ⌘K.
const MODULE_ID = "command-palette";
const RECENT_MODULE_ID = "recent-topics";

interface SearchTopic {
  id: number;
  title?: string;
  fancy_title?: string;
  slug?: string;
  /** Plain names or `{ name, slug }` objects, depending on forum version. Not drawn. */
  tags?: (string | { name?: string; slug?: string })[];
  posts_count?: number;
  has_accepted_answer?: boolean;
  category_id?: number;
  created_at?: string;
  last_posted_at?: string;
}

interface SearchPost {
  topic_id: number;
  blurb?: string;
  username?: string;
  post_number?: number;
  /** The matched post's date, as /search shows it. */
  created_at?: string;
}

/** One visited topic. `cat` is the category name when the page said it. */
export interface RecentEntry {
  id: number;
  slug: string;
  title: string;
  cat?: string;
  at: number;
}

type Icon =
  | "search" | "close" | "clock" | "list" | "unread" | "trending"
  | "user" | "bookmark" | "grid" | "sliders" | "topic" | "retry";

interface Row {
  kind: "recent" | "action" | "category" | "command" | "user" | "topic" | "search";
  title: string;
  sub?: string;
  /** Where the row goes. Absent on a command, which runs instead. */
  href?: string;
  badge?: string;
  /** Muted trailing text: a category name, "current", "5 min ago". */
  meta?: string;
  /** The two-years-and-older mark, coloured; only topic rows carry one. */
  age?: string;
  /** A URL already vetted by `avatarUrl`; member rows only. */
  avatar?: string;
  /** A colour already vetted by `categoryColor`; category rows only. */
  swatch?: string;
  /** The recent entry its × forgets. */
  recentId?: number;
  /** A line icon other than its kind's default (`rowIcon`). */
  icon?: Icon;
  run?: () => void;
}

/** Sentence case, worded like the Creator Hub search dialog where it has a match. */
export const GROUP: Record<Row["kind"], string> = {
  recent: "Recently visited",
  action: "Go to",
  category: "Categories",
  command: "Settings",
  user: "Members",
  topic: "Topics",
  search: "More results",
};

/** Group order when typed matches of several kinds share the local slots. */
const RANK: Record<Row["kind"], number> = { recent: 0, action: 1, category: 2, command: 3, user: 4, topic: 5, search: 6 };

type SearchFailure = "offline" | "failed" | "rate-limited";
interface SearchResult {
  rows: Row[];
  error: SearchFailure | null;
}

const SEARCH_FAILURE: Record<SearchFailure, string> = {
  offline: "You're offline. Reconnect, then retry search.",
  failed: "Search couldn't load. Retry or open the full search page.",
  "rate-limited": "Too many searches. Wait a moment, then retry.",
};

// Discourse's usernames, 2+ characters; also stops a server username escaping /u/<name>.
const USERNAME = /^[A-Za-z0-9_.\-]{2,60}$/;

/** The query without its `key:value` filter tokens: the words left to match. */
function words(query: string): string {
  return query.replace(/\S+:\S*/g, "").trim();
}

// "@name" searches members only, while what follows "@" can still become a username.
const MEMBERS_ONLY = /^@[A-Za-z0-9_.\-]{0,60}$/;

export function isMembersOnly(query: string): boolean {
  return MEMBERS_ONLY.test(words(query));
}

/** The member search term, or null; outside "@" mode only a single word can be one. */
export function memberTerm(query: string): string | null {
  const rest = words(query);
  const term = rest.startsWith("@") ? rest.slice(1) : rest;
  return USERNAME.test(term) ? term : null;
}

/** Assembles the list: local groups, Members, Topics, then the search actions. */
export function searchRows(
  query: string,
  local: Row[],
  members: SearchResult,
  remote: SearchResult,
  retry: () => void,
): Row[] {
  const q = query.trim();
  const only = isMembersOnly(q);
  const out = [...local, ...members.rows, ...(only ? [] : remote.rows)];
  if (!q) return out;
  if (!only) out.push({ kind: "search", title: "See all results", sub: q, href: `/search?q=${encodeURIComponent(q)}` });
  // A member failure gets no Retry beside topic results; it would read as theirs failing.
  if ((only ? members : remote).error) out.push({ kind: "search", title: "Retry search", icon: "retry", run: retry });
  return out;
}

/** Feedback stays visible even when local navigation or the full-search row exists. */
export function searchFeedback(query: string, pending: boolean, members: SearchResult, remote: SearchResult): string {
  const q = query.trim();
  if (!q) return "";
  if (isMembersOnly(q)) {
    // "@" plus under two characters: no request was made, so say what to type.
    if (memberTerm(q) === null) return "Type at least 2 characters to find a member.";
    if (pending) return "Searching…";
    if (members.error) return SEARCH_FAILURE[members.error];
    return members.rows.length ? "" : "No members found.";
  }
  if (pending) return "Searching…";
  if (remote.error) return SEARCH_FAILURE[remote.error];
  if (q.length < 3) return "Type at least 3 characters for topic suggestions, or see all results.";
  return remote.rows.length || members.rows.length ? "" : "No topics found. Try other words or see all results.";
}

/** Keeps the chosen row, else picks the first non-member so Enter never opens a profile. */
export function selectionAfterUpdate(selected: Row | undefined, next: Row[], membersOnly = false): number {
  const kept = selected
    ? next.findIndex((row) => selected.href
      ? row.href === selected.href
      : row.kind === selected.kind && row.title === selected.title)
    : -1;
  if (kept >= 0) return kept;
  // -1 is an empty list in practice: a typed query always ends in the full-search row.
  return membersOnly ? 0 : Math.max(0, next.findIndex((row) => row.kind !== "user"));
}

/** Discourse's search syntax as one-click chips, since nobody reads search docs. */
export function filters(): { chip: string; token: string; hint: string }[] {
  // Computed, so "This year" stays this year.
  const year = new Date().getFullYear();
  return [
    { chip: "Solved", token: "status:solved", hint: "Has an accepted answer" },
    { chip: "Unsolved", token: "status:unsolved", hint: "No accepted answer yet" },
    { chip: "This year", token: `after:${year}-01-01`, hint: `Posted since January ${year}` },
    { chip: "In title", token: "in:title", hint: "Match the title only" },
    { chip: "My posts", token: "in:posted", hint: "Topics you posted in" },
    { chip: "10+ replies", token: "min_posts:10", hint: "Substantial threads" },
  ];
}

/** Exact token match, for the pressed state; toggling matches by key (tokenKey). */
function hasToken(query: string, token: string): boolean {
  return query.split(/\s+/).some((w) => w === token);
}

/** The key half, so `status:solved` and `status:unsolved` can't coexist. */
function tokenKey(token: string): string {
  return token.split(":")[0] ?? token;
}

// ── Pure helpers (tests/unit/command-palette.test.ts) ───────────────────────

/** Ranks by where the match lands (prefix, word start, anywhere), not fuzzy similarity. */
export function score(haystack: string, needle: string): number {
  const h = haystack.toLowerCase();
  const n = needle.toLowerCase();
  if (!n) return 0;
  const i = h.indexOf(n);
  if (i === -1) return -1;
  if (i === 0) return 3;
  if (/\s|[-/]/.test(h[i - 1] ?? "")) return 2;
  return 1;
}

// A copy of topic-data.ts's TOPIC_HREF, which lives in the MAIN bundle. The lookahead
// stops `/t/4301387/12` reading the id as a slug.
const TOPIC_PATH = /^\/t\/(?:(?!\d+(?:\/|$))([^/]+)\/)?(\d+)(?:\/(\d+))?(?:[/?#]|$)/;

export function topicFromPath(pathname: string): { id: number; slug: string } | null {
  const m = TOPIC_PATH.exec(pathname);
  if (!m) return null;
  const id = Number(m[2]);
  if (!Number.isFinite(id) || id <= 0) return null;
  return { id, slug: m[1] ?? "" };
}

/** Parses "(3) Title - Category - Site"; only the tail is cut, so a title's dashes stay. */
export function parseTitle(
  docTitle: string,
  siteName: string | null,
  categories: Iterable<string>,
): { title: string; cat?: string } {
  const parts = docTitle
    .trim()
    .replace(/^\(\d+\)\s*/, "")
    .split(" - ");
  const tail = () => parts[parts.length - 1] ?? "";
  if (parts.length > 1 && ((siteName && tail() === siteName) || /\|/.test(tail()))) parts.pop();
  let cat: string | undefined;
  if (parts.length > 1) {
    const names = new Set(categories);
    if (names.has(tail())) {
      cat = parts.pop();
    }
  }
  const title = parts.join(" - ").trim();
  return cat ? { title, cat } : { title };
}

export function pushRecent(list: RecentEntry[], entry: RecentEntry, cap: number): RecentEntry[] {
  return [entry, ...list.filter((e) => e.id !== entry.id)].slice(0, cap);
}

export function removeRecent(list: RecentEntry[], id: number): RecentEntry[] {
  return list.filter((e) => e.id !== id);
}

/** A bare-hex category colour as CSS, else undefined; nothing else reaches a style. */
export function categoryColor(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const hex = raw.trim().replace(/^#/, "");
  return /^(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(hex) ? `#${hex.toLowerCase()}` : undefined;
}

/** The kinds' default line icons. Members and categories draw a picture instead. */
const KIND_ICON: Record<Row["kind"], Icon | null> = {
  recent: "clock",
  action: "list",
  category: null,
  command: "sliders",
  user: null,
  topic: "topic",
  search: "search",
};

export function rowIcon(row: Pick<Row, "kind" | "icon">): Icon | null {
  return row.icon ?? KIND_ICON[row.kind];
}

/** Storage is shared with other builds, so entries are checked and bad ones dropped. */
export function sanitizeRecent(raw: unknown, cap = MAX_RECENT_STORED): RecentEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: RecentEntry[] = [];
  for (const v of raw) {
    if (typeof v !== "object" || v === null) continue;
    const r = v as Record<string, unknown>;
    if (typeof r["id"] !== "number" || !Number.isFinite(r["id"]) || r["id"] <= 0) continue;
    if (typeof r["title"] !== "string" || !r["title"].trim()) continue;
    if (typeof r["at"] !== "number" || !Number.isFinite(r["at"])) continue;
    const entry: RecentEntry = {
      id: r["id"],
      slug: typeof r["slug"] === "string" ? r["slug"] : "",
      title: r["title"].trim().slice(0, 200),
      at: r["at"],
    };
    if (typeof r["cat"] === "string" && r["cat"].trim()) entry.cat = r["cat"].trim().slice(0, 80);
    if (out.some((e) => e.id === entry.id)) continue;
    out.push(entry);
    if (out.length >= cap) break;
  }
  return out;
}

/** Gated on the master switch too, since DFP's styles stand down when it is off. */
export function paletteEnabled(settings: DfpSettings): boolean {
  return settings.enabled && isModuleEnabled(settings, MODULE_ID);
}

export function recentEnabled(settings: DfpSettings): boolean {
  return paletteEnabled(settings) && isModuleEnabled(settings, RECENT_MODULE_ID);
}

/** Two characters at least, so a first keystroke doesn't list every Theme row. */
export function commandMatches(title: string, q: string): boolean {
  return q.length >= 2 && score(title, q) >= 2;
}

// ── State ───────────────────────────────────────────────────────────────────

export interface PaletteDeps {
  /** Routes in-app; false if the bridge never answered, and the caller loads the page. */
  route?: (href: string) => boolean;
}

let deps: PaletteDeps = {};
let settings: DfpSettings | null = null;
// The palette and recorder attach separately, since recent-topics can be off alone.
let attached = false;
let recording = false;
const detachFns: (() => void)[] = [];
const recorderFns: (() => void)[] = [];

let host: HTMLDivElement | null = null;
let shadow: ShadowRoot | null = null;
let input: HTMLInputElement | null = null;
let closeButton: HTMLButtonElement | null = null;
let list: HTMLDivElement | null = null;
let chipRow: HTMLDivElement | null = null;
let status: HTMLDivElement | null = null;
let open = false;
let rows: Row[] = [];
let active = 0;
let selectionMoved = false;
let debounce = 0;
/** Bumped per keystroke so a slow response cannot overwrite a newer one. */
let generation = 0;
/** True while a topic or member request is outstanding, so the empty state can say so. */
let pending = false;
/** Whether the last query's search finished, so a reopen knows if it must search again. */
let settled = true;
/** The settled remote rows, so a reopen can rebuild the local rows without refetching. */
let remoteCache: SearchResult = { rows: [], error: null };
/** The member half, kept for the same reason and reset with it. */
let memberCache: SearchResult = { rows: [], error: null };
let categories: Promise<SiteCategory[]> | null = null;
/** The resolved categories, for the recorder, which cannot wait on a promise. */
let categoriesNow: SiteCategory[] | null = null;
let recent: RecentEntry[] | null = null;
let restoreFocus: Element | null = null;

function loadCategories(): Promise<SiteCategory[]> {
  categories ??= loadSiteCategories()
    .then((cats) => (categoriesNow = cats))
    .catch(() => (categoriesNow = []));
  return categories;
}

function loadRecent(): Promise<RecentEntry[]> {
  if (recent) return Promise.resolve(recent);
  return chrome.storage.local
    .get(RECENT_KEY)
    .then((store) => (recent = sanitizeRecent(store[RECENT_KEY])))
    .catch(() => (recent = []));
}

function saveRecent(next: RecentEntry[]): void {
  recent = next;
  void chrome.storage.local.set({ [RECENT_KEY]: next }).catch(() => {});
}

function clearRecent(): void {
  recent = [];
  void chrome.storage.local.remove(RECENT_KEY).catch(() => {});
}

export const ACTIONS: readonly Row[] = [
  { kind: "action", title: "Latest", sub: "All recent topics", href: "/latest", icon: "list" },
  { kind: "action", title: "Unread", sub: "Topics you follow", href: "/unread", icon: "unread" },
  { kind: "action", title: "Top", sub: "Most active", href: "/top", icon: "trending" },
  { kind: "action", title: "My posts", sub: "Topics you posted in", href: "/my/activity", icon: "user" },
  { kind: "action", title: "Bookmarks", sub: "Saved topics", href: "/my/activity/bookmarks", icon: "bookmark" },
  { kind: "action", title: "Categories", sub: "Browse the tree", href: "/categories", icon: "grid" },
];

// ── Matching ────────────────────────────────────────────────────────────────

function recentRow(e: RecentEntry): Row {
  return {
    kind: "recent",
    title: e.title,
    sub: e.cat ?? "Topic",
    meta: agoLabel(Date.now() - e.at),
    href: `/t/${e.slug || "topic"}/${e.id}`,
    recentId: e.id,
  };
}

function localRows(query: string, cats: SiteCategory[], recents: RecentEntry[]): Row[] {
  const q = words(query);
  // Not the open topic, and none at all with the recorder off; another tab may still write.
  const here = topicFromPath(location.pathname)?.id;
  const visible = recording ? recents.filter((e) => e.id !== here) : [];

  if (!q) return [...visible.slice(0, MAX_RECENT_SHOWN).map(recentRow), ...ACTIONS.slice(0, MAX_LOCAL)];

  const scored: { row: Row; s: number }[] = [];
  for (const e of visible) {
    const s = score(e.title, q);
    if (s > 0) scored.push({ row: recentRow(e), s });
  }
  for (const a of ACTIONS) {
    const s = score(a.title, q);
    if (s > 0) scored.push({ row: a, s });
  }
  for (const c of cats) {
    if (!c.name || !c.slug) continue;
    const s = score(c.name, q);
    if (s <= 0) continue;
    const row: Row = {
      kind: "category",
      title: c.name,
      sub: c.description_text?.slice(0, 70) || "Category",
      href: `/c/${c.slug}/${c.id}`,
    };
    const swatch = categoryColor(c.color);
    if (swatch) row.swatch = swatch;
    scored.push({ row, s });
  }
  scored.sort((a, b) => b.s - a.s || a.row.title.length - b.row.title.length);
  // Re-grouped after ranking so a group header never prints twice; the sort is stable.
  const top = scored.slice(0, MAX_LOCAL).sort((a, b) => RANK[a.row.kind] - RANK[b.row.kind]);
  return [...top.map((x) => x.row), ...commandRows(q, recording && recents.length > 0)];
}

/** "Homepage: Feed" and the rest, labelled and worded like the Options page. */
export function homepageCommands(current: Homepage | undefined): {
  title: string;
  sub: string;
  patch: Partial<DfpSettings>;
  current: boolean;
}[] {
  return HOMEPAGES.map((h) => ({
    title: `Homepage: ${HOMEPAGE_INFO[h].label}`,
    sub: HOMEPAGE_INFO[h].note,
    patch: { homepage: h },
    current: current === h,
  }));
}

/** DFP's own settings rows, matched by prefix or word start; never on an empty query. */
function commandRows(q: string, hasRecent: boolean): Row[] {
  const out: Row[] = [];
  const setting = (title: string, sub: string, patch: Partial<DfpSettings>, current: boolean) =>
    out.push({
      kind: "command",
      title,
      sub,
      meta: current ? "current" : undefined,
      run: () => {
        close();
        // The stamp follows through onSettingsChanged in isolated.content.ts.
        void setSettings(patch).catch(() => {});
      },
    });

  for (const t of THEMES) {
    setting(`Theme: ${t}`, t === "auto" ? "Follow the system" : "Colour theme", { theme: t }, settings?.theme === t);
  }
  for (const d of DENSITIES) setting(`Density: ${d}`, "Row and post spacing", { density: d }, settings?.density === d);
  for (const w of WIDTHS) setting(`Width: ${w}`, "Content column width", { width: w }, settings?.width === w);
  for (const h of homepageCommands(settings?.homepage)) setting(h.title, h.sub, h.patch, h.current);

  out.push({
    kind: "command",
    title: "Open settings",
    sub: "Every DevForum Plus option, in its own tab",
    run: () => {
      close();
      // `openOptionsPage` is background-only; onboarding.ts asks the same way.
      void chrome.runtime.sendMessage({ t: "dfp:open-options" }).catch(() => {});
    },
  });
  out.push({
    kind: "command",
    title: "Show welcome card again",
    sub: "The first-run tips",
    run: () => {
      close();
      showOnboarding();
    },
  });

  if (hasRecent) {
    out.push({
      kind: "command",
      title: "Clear recently visited",
      sub: "Forget every topic in the list",
      run: () => {
        clearRecent();
        refresh();
      },
    });
  }

  // thread-view.ts owns this toggle; its light-DOM button is the way in from this world.
  const toggle = document.querySelector<HTMLElement>(".dfp-thread-toggle");
  if (toggle) {
    const on = toggle.getAttribute("aria-pressed") === "true";
    out.push({
      kind: "command",
      title: "Toggle thread view",
      sub: on ? "On for this topic — turn it off" : "Indent replies by depth on this topic",
      run: () => {
        close();
        toggle.click();
      },
    });
  }

  return out.filter((r) => commandMatches(r.title, q)).slice(0, MAX_COMMANDS);
}

const offline = () => typeof navigator !== "undefined" && navigator.onLine === false;

export async function remoteRows(query: string, cats: SiteCategory[]): Promise<SearchResult> {
  const q = query.trim();
  if (q.length < 3) return { rows: [], error: null };
  if (offline()) return { rows: [], error: "offline" };
  const url = `/search.json?q=${encodeURIComponent(q)}`;
  const res = await fetch(url, {
    headers: { Accept: "application/json" },
    credentials: "same-origin",
  }).catch(() => null);
  if (!res) return { rows: [], error: offline() ? "offline" : "failed" };
  if (!res.ok) return { rows: [], error: res.status === 429 ? "rate-limited" : "failed" };
  const data = (await res.json().catch(() => null)) as {
    topics?: SearchTopic[];
    posts?: SearchPost[];
  } | null;
  if (!Array.isArray(data?.topics) || (data.posts !== undefined && !Array.isArray(data.posts))) {
    return { rows: [], error: "failed" };
  }

  // Blurbs come from the parallel `posts` list; a topic without one still renders.
  const blurbs = new Map<number, SearchPost>();
  for (const p of data.posts ?? []) if (!blurbs.has(p.topic_id)) blurbs.set(p.topic_id, p);

  const byId = new Map<number, SiteCategory>();
  for (const c of cats) byId.set(c.id, c);
  const now = Date.now();

  // Keeps Discourse's relevance order; the age mark flags old answers instead.
  const found = data.topics.slice(0, MAX_REMOTE).map((t) => {
    const post = blurbs.get(t.id);
    const postNumber = post?.post_number;
    const suffix = typeof postNumber === "number" && Number.isSafeInteger(postNumber) && postNumber > 0
      ? `/${postNumber}` : "";
    const decoded = decodeEntities(t.fancy_title || t.title || "");
    // The matched post's date, as /search shows; the topic's only when no post came back.
    const when = Date.parse(post?.created_at ?? t.created_at ?? "");
    const age = Number.isFinite(when) && now - when >= OLD_AFTER ? ageLabel(now - when) : undefined;
    const cat = t.category_id === undefined ? undefined : byId.get(t.category_id)?.name;
    return {
      kind: "topic" as const,
      title: decoded,
      sub: decodeEntities(post?.blurb ?? "").slice(0, 110),
      href: `/t/${t.slug ?? "topic"}/${t.id}${suffix}`,
      badge: t.has_accepted_answer ? "Solved" : undefined,
      meta: cat,
      age,
    };
  });
  return { rows: found, error: null };
}

// A site path or an https URL, else nothing. A path is joined as a string, since parsing
// it as a relative URL can yield another host (`//x`, `/\x`, a tab after the slash).
function avatarUrl(template: unknown): string | undefined {
  if (typeof template !== "string") return undefined;
  const t = template.replace(/\{size\}/g, "48");
  if (/^\/(?![/\\])/.test(t)) return location.origin + t;
  return t.startsWith("https://") ? t : undefined;
}

/** Members by username prefix. Its own request: /search.json returns no users for this. */
export async function memberRows(term: string, limit: number): Promise<SearchResult> {
  if (!USERNAME.test(term)) return { rows: [], error: null };
  if (offline()) return { rows: [], error: "offline" };
  const url = `/u/search/users.json?term=${encodeURIComponent(term)}&include_groups=false&limit=${limit}`;
  const res = await fetch(url, {
    // The header Discourse's own client sends with this lookup.
    headers: { Accept: "application/json", "X-Requested-With": "XMLHttpRequest" },
    credentials: "same-origin",
  }).catch(() => null);
  if (!res) return { rows: [], error: offline() ? "offline" : "failed" };
  if (!res.ok) return { rows: [], error: res.status === 429 ? "rate-limited" : "failed" };
  const data = (await res.json().catch(() => null)) as { users?: unknown } | null;
  if (!Array.isArray(data?.users)) return { rows: [], error: "failed" };

  const found: Row[] = [];
  for (const entry of data.users as unknown[]) {
    if (found.length >= limit) break;
    if (typeof entry !== "object" || entry === null) continue;
    const u = entry as Record<string, unknown>;
    const username = u["username"];
    if (typeof username !== "string" || !USERNAME.test(username)) continue;
    const row: Row = { kind: "user", title: username, href: `/u/${username}` };
    // The display name is skipped when it just repeats the username.
    const name = typeof u["name"] === "string" ? u["name"].trim().slice(0, 60) : "";
    if (name && name.toLowerCase() !== username.toLowerCase()) row.sub = name;
    const avatar = avatarUrl(u["avatar_template"]);
    if (avatar) row.avatar = avatar;
    found.push(row);
  }
  return { rows: found, error: null };
}

// ── Rendering ───────────────────────────────────────────────────────────────

const SVG_NS = "http://www.w3.org/2000/svg";

/** A circle as a path, so every glyph is built from one element type. */
const ring = (cx: number, cy: number, r: number): string =>
  `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;

/** A square of side `s` at (x, y) with corner radius `r`. */
const tile = (x: number, y: number, s: number, r: number): string =>
  `M${x + r} ${y}h${s - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${s - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}` +
  `h${2 * r - s}a${r} ${r} 0 0 1 ${-r} ${-r}v${2 * r - s}a${r} ${r} 0 0 1 ${r} ${-r}z`;

/** Line icons on a 24-unit grid; the forum's sprite is outside this shadow root. */
const GLYPHS: Record<Icon, { line: readonly string[]; solid?: readonly string[] }> = {
  search: { line: [ring(11, 11, 7), "M16 16l4.5 4.5"] },
  close: { line: ["M6 6l12 12", "M18 6L6 18"] },
  clock: { line: [ring(12, 12, 9), "M12 7.5V12l3 2"] },
  list: {
    line: ["M9 6h11", "M9 12h11", "M9 18h11"],
    solid: [ring(4.5, 6, 1.25), ring(4.5, 12, 1.25), ring(4.5, 18, 1.25)],
  },
  unread: { line: [ring(12, 12, 9)], solid: [ring(12, 12, 3.5)] },
  trending: { line: ["M3 17l6-6 4 4 8-8", "M15 7h6v6"] },
  user: { line: [ring(12, 8, 4), "M4.5 20.5a7.5 7.5 0 0 1 15 0"] },
  bookmark: { line: ["M7 3.5h10a1 1 0 0 1 1 1v16l-6-4.25-6 4.25v-16a1 1 0 0 1 1-1z"] },
  grid: { line: [tile(4, 4, 6.5, 1.5), tile(13.5, 4, 6.5, 1.5), tile(4, 13.5, 6.5, 1.5), tile(13.5, 13.5, 6.5, 1.5)] },
  sliders: { line: ["M4 8h9", "M17 8h3", "M4 16h3", "M11 16h9", ring(15, 8, 2), ring(9, 16, 2)] },
  topic: { line: ["M7 17H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-7l-5 4z"] },
  retry: { line: ["M20 12a8 8 0 1 1-2.34-5.66L20 9", "M20 4v5h-5"] },
};

function glyph(name: Icon, size: number): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "i");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const { line, solid = [] } = GLYPHS[name];
  const add = (d: string, filled: boolean) => {
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    if (filled) p.setAttribute("class", "f");
    svg.appendChild(p);
  };
  line.forEach((d) => add(d, false));
  solid.forEach((d) => add(d, true));
  return svg;
}

// Styled like the Creator Hub search dialog. Custom properties pass through
// "all: initial", so the theme tokens on <html> reach this sheet.
export const CSS = `
:host { all: initial; }
.scrim {
  position: fixed; inset: 0; z-index: 2147483001;
  box-sizing: border-box;
  background: var(--dfp-scrim, rgb(0 0 0 / 0.5));
  display: flex; align-items: flex-start; justify-content: center;
  padding: 64px 16px 16px;
  /* "all: initial" resets the font to the browser's serif. */
  font-family: var(--dfp-font, BuilderSans, "Builder Sans", system-ui, sans-serif);
}
.panel {
  box-sizing: border-box;
  /* 100%, not 100vw, which counts a classic scrollbar the fixed scrim doesn't cover. */
  width: min(800px, 100%);
  max-height: calc(100dvh - 128px);
  display: flex; flex-direction: column;
  background: var(--dfp-palette-bg, var(--dfp-surface-2, #1c1f25));
  border: 1px solid var(--dfp-palette-edge, var(--dfp-border, #2b2e34));
  border-radius: var(--dfp-r-sm, 8px);
  box-shadow: 0 6px 20px rgb(0 0 0 / 0.16), 0 4px 16px rgb(0 0 0 / 0.12);
  overflow: hidden;
  color: var(--dfp-text, #eff4fc);
  /* Every type size here is multiplied by --dfp-font-scale, the Text size setting. */
  font-size: calc(14px * var(--dfp-font-scale, 1));
  line-height: calc(20px * var(--dfp-font-scale, 1));
  animation: rise 200ms var(--dfp-ease, cubic-bezier(0.2, 0, 0, 1));
}
@keyframes rise { from { opacity: 0; transform: translateY(-4px) } to { opacity: 1; transform: none } }
@media (prefers-reduced-motion: reduce) { .panel { animation: none } }

.i {
  flex: none;
  fill: none; stroke: currentColor; stroke-width: 1.75;
  stroke-linecap: round; stroke-linejoin: round;
}
.i path { vector-effect: non-scaling-stroke; }
.i .f { fill: currentColor; stroke: none; }

.head {
  flex: none;
  display: flex; align-items: center; gap: 8px;
  box-sizing: border-box;
  min-height: 44px; padding: 0 16px;
  border-block-end: 1px solid var(--dfp-divider, var(--dfp-border, #2b2e34));
}
.head > .i { color: var(--dfp-text, #eff4fc); }
input {
  all: unset;
  box-sizing: border-box;
  flex: 1 1 auto; min-width: 0; align-self: stretch;
  color: var(--dfp-text, #eff4fc);
}
input::placeholder { color: var(--dfp-text-3, #8e9299); opacity: 1; }
input::selection { background: var(--dfp-selection-bg, #00527d); color: var(--dfp-selection-fg, #ffffff); }

.x, .rm {
  all: unset;
  box-sizing: border-box;
  flex: none;
  display: grid; place-items: center;
  width: 24px; height: 24px; border-radius: 50%;
  color: var(--dfp-text-2, #b4b8c0);
  cursor: pointer;
}
.x:hover {
  color: var(--dfp-text, #eff4fc);
  background: var(--dfp-shift-200, color-mix(in oklab, var(--dfp-text, #eff4fc) 8%, transparent));
}
/* A step above the hover wash of the row under it. */
.rm:hover {
  color: var(--dfp-text, #eff4fc);
  background: var(--dfp-shift-300, color-mix(in oklab, var(--dfp-text, #eff4fc) 12%, transparent));
}
/* Focus is a ring, not a colour: colour is how a chip says it is on. */
.x:focus-visible, .chip:focus-visible {
  outline: 2px solid var(--dfp-accent, #37b3ff);
  outline-offset: 2px;
}

.list { flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 8px 0; }
.group {
  padding: 0 16px;
  font-weight: 700;
  line-height: calc(30px * var(--dfp-font-scale, 1));
  color: var(--dfp-text, #eff4fc);
}
.group:not(:first-child) { margin-block-start: 8px; }
.row {
  display: flex; align-items: center; gap: 16px;
  box-sizing: border-box;
  min-height: 44px; padding: 8px 16px;
  cursor: pointer;
}
/* Hover and the keyboard highlight are one state: a neutral wash, never the accent. */
.row[data-active="1"] {
  background: var(--dfp-shift-200, color-mix(in oklab, var(--dfp-text, #eff4fc) 8%, transparent));
}
.ic {
  flex: none;
  display: grid; place-items: center;
  width: 28px; height: 28px;
  color: var(--dfp-text-2, #b4b8c0);
}
/* The ring keeps any site.json colour visible; no contrast check sees it. */
.sw {
  width: 10px; height: 10px; border-radius: 50%;
  background: var(--dfp-text-3, #8e9299);
  box-shadow: inset 0 0 0 1px var(--dfp-swatch-ring, color-mix(in srgb, var(--dfp-text, #eff4fc) 28%, transparent));
}
.a {
  width: 20px; height: 20px; border-radius: 50%; object-fit: cover;
  background: color-mix(in oklab, var(--dfp-text-3, #8e9299) 30%, transparent);
}
.tx { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; }
.t, .s { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.t { color: var(--dfp-text, #eff4fc); }
.s { color: var(--dfp-text-2, #b4b8c0); }
/* Never shrinks, only capped, so the blurb gives way first. */
.m {
  flex: none; max-width: 40%;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  color: var(--dfp-text-3, #8e9299);
  font-size: calc(12px * var(--dfp-font-scale, 1));
  line-height: calc(16px * var(--dfp-font-scale, 1));
}
.b {
  flex: none;
  display: inline-flex; align-items: center;
  box-sizing: border-box;
  min-height: 20px; padding: 0 8px; border-radius: 999px;
  font-size: calc(12px * var(--dfp-font-scale, 1));
  font-weight: 600; line-height: 1;
  color: var(--dfp-solved-on-tint, var(--dfp-solved, #1ac972));
  background: var(--dfp-solved-soft, #11331e);
}
.b.warn {
  color: var(--dfp-warning-on-tint, var(--dfp-warning, #e19900));
  background: var(--dfp-warning-soft, #3b2706);
}
.empty { padding: 8px 16px; color: var(--dfp-text-2, #b4b8c0); }
.feedback { flex: none; padding: 8px 16px; color: var(--dfp-text-2, #b4b8c0); }

.filters {
  flex: none;
  border-block-start: 1px solid var(--dfp-divider, var(--dfp-border, #2b2e34));
}
.fh { padding: 8px 16px; font-weight: 700; color: var(--dfp-text-2, #b4b8c0); }
.chips { display: flex; flex-wrap: wrap; gap: 8px; padding: 8px 16px; }
/* Hover stays neutral, so only a pressed chip ever looks on. */
.chip {
  all: unset;
  box-sizing: border-box;
  display: inline-flex; align-items: center;
  min-height: 24px; padding: 0 8px; border-radius: 16px;
  font-weight: 700; white-space: nowrap;
  color: var(--dfp-text, #eff4fc);
  background: var(--dfp-shift-300, color-mix(in oklab, var(--dfp-text, #eff4fc) 12%, transparent));
  cursor: pointer;
}
.chip:hover {
  background: var(--dfp-shift-400, color-mix(in oklab, var(--dfp-text, #eff4fc) 16%, transparent));
}
.chip[aria-pressed="true"] {
  color: var(--dfp-sub-emphasis-fg, var(--dfp-bg, #0c0e14));
  background: var(--dfp-sub-emphasis-bg, var(--dfp-text, #eff4fc));
}
.chip[aria-pressed="true"]:hover {
  background: color-mix(in oklab, var(--dfp-sub-emphasis-bg, var(--dfp-text, #eff4fc)) 88%, transparent);
}

/* Forced colours drop backgrounds, which is all the highlight and a pressed chip have. */
@media (forced-colors: active) {
  .row[data-active="1"] { outline: 2px solid Highlight; outline-offset: -2px; }
  .chip[aria-pressed="true"] { outline: 2px solid Highlight; }
}

/* Phones: start at the gutter for the keyboard; a row with a pill drops its category. */
@media (max-width: 600px) {
  .scrim { padding-block-start: 16px; }
  .panel { max-height: calc(100dvh - 32px); }
  .row { gap: 12px; }
  .m { max-width: 30%; }
  .row:has(.b) .m { display: none; }
}

.sr {
  position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0;
  overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0;
}
`;

function query(): string {
  return (input?.value ?? "").trim();
}

function el(tag: string, cls?: string, text?: string): HTMLElement {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function ensureHost(): void {
  if (host?.isConnected) return;
  host = document.createElement("div");
  host.id = "dfp-palette";
  shadow = host.attachShadow({ mode: "open" });

  const style = document.createElement("style");
  style.textContent = CSS;

  const scrim = el("div", "scrim");
  scrim.addEventListener("mousedown", (e) => {
    if (e.target === scrim) close();
  });

  const panel = el("div", "panel");
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-modal", "true");
  panel.setAttribute("aria-label", "Search and commands");

  // A combobox: aria-activedescendant points at the highlighted row, so each move is read.
  input = document.createElement("input");
  input.type = "text";
  input.placeholder = "Search";
  input.setAttribute("aria-label", "Search topics, members, categories and DevForum Plus commands");
  input.setAttribute("aria-describedby", "dfp-k-keys");
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-expanded", "false");
  input.setAttribute("aria-haspopup", "listbox");
  input.setAttribute("aria-controls", "dfp-k-list");
  input.setAttribute("aria-autocomplete", "list");
  input.autocomplete = "off";
  input.spellcheck = false;
  input.addEventListener("input", () => schedule());

  closeButton = el("button", "x") as HTMLButtonElement;
  closeButton.type = "button";
  closeButton.setAttribute("aria-label", "Close");
  closeButton.title = "Close (Esc)";
  closeButton.append(glyph("close", 16));
  closeButton.addEventListener("click", () => close());

  const head = el("div", "head");
  head.append(glyph("search", 20), input, closeButton);

  list = el("div", "list") as HTMLDivElement;
  list.id = "dfp-k-list";
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "Results");

  status = el("div", "sr") as HTMLDivElement;
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");

  const filterHeading = el("div", "fh", "Filter results");
  filterHeading.id = "dfp-k-filters";
  chipRow = el("div", "chips") as HTMLDivElement;
  chipRow.setAttribute("role", "group");
  chipRow.setAttribute("aria-labelledby", filterHeading.id);
  const footer = el("div", "filters");
  footer.append(filterHeading, chipRow);

  // Shortcut help for screen readers, in words: ⌘ and ⏎ are read out as symbol names.
  const keys = el(
    "div",
    "sr",
    "Up and down arrows move through the results. Enter opens the highlighted one, " +
      `${MOD === "⌘" ? "Command" : "Control"}+Enter opens it in a new tab, ` +
      "Shift+Delete removes a recently visited topic, and Escape closes.",
  );
  keys.id = "dfp-k-keys";

  // Focus stays in the field on any press, except on the list's own box (its scrollbar).
  panel.addEventListener("mousedown", (e) => {
    if (e.target !== input && e.target !== list) e.preventDefault();
  });

  panel.append(head, list, status, footer, keys);
  scrim.appendChild(panel);
  shadow.append(style, scrim);
  document.body.appendChild(host);
}

function announce(text: string): void {
  if (status && status.textContent !== text) status.textContent = text;
}

function renderChips(): void {
  if (!chipRow || !input) return;
  chipRow.replaceChildren();
  const q = input.value;
  for (const f of filters()) {
    const b = el("button", "chip", f.chip) as HTMLButtonElement;
    b.type = "button";
    b.title = f.hint;
    const on = hasToken(q, f.token);
    b.setAttribute("aria-pressed", String(on));
    b.addEventListener("click", () => {
      if (!input) return;
      // Drops tokens with the same key, so only one `status:` filter is in the query.
      const key = tokenKey(f.token);
      const kept = input.value.split(/\s+/).filter((w) => w && tokenKey(w) !== key);
      input.value = (on ? kept : [...kept, f.token]).join(" ").trim();
      input.focus();
      schedule(0);
    });
    chipRow.appendChild(b);
  }
}

/** No referrer, since the avatar may be on another host; a failed load shows a blank disc. */
function avatarCell(src: string | undefined): HTMLElement {
  if (!src) return el("span", "a");
  const img = document.createElement("img");
  img.className = "a";
  img.alt = "";
  img.width = 20;
  img.height = 20;
  // Before `src`: a lazy image whose source is already set has started loading.
  img.loading = "lazy";
  img.decoding = "async";
  img.referrerPolicy = "no-referrer";
  img.addEventListener("error", () => img.replaceWith(el("span", "a")), { once: true });
  img.src = src;
  return img;
}

function leadCell(r: Row): HTMLElement {
  const box = el("span", "ic");
  if (r.kind === "user") {
    box.append(avatarCell(r.avatar));
  } else if (r.kind === "category") {
    const dot = el("span", "sw");
    // A vetted hex (categoryColor), set as a property.
    if (r.swatch) dot.style.backgroundColor = r.swatch;
    box.append(dot);
  } else {
    const name = rowIcon(r);
    if (name) box.append(glyph(name, 20));
  }
  return box;
}

/** A recent row's ×, out of the Tab ring; Shift+Delete is the keyboard's way. */
function forgetButton(id: number, index: number): HTMLButtonElement {
  const b = el("button", "rm") as HTMLButtonElement;
  b.type = "button";
  b.tabIndex = -1;
  b.setAttribute("aria-label", "Remove from recently visited");
  b.title = "Remove from recently visited";
  b.append(glyph("close", 16));
  b.addEventListener("click", (e) => {
    // Not the row's click, which would open the topic being forgotten.
    e.stopPropagation();
    forget(id, index);
  });
  return b;
}

/** Forgets one topic and redraws in place, keeping the highlight at the same index. */
function forget(id: number, index: number): void {
  if (!recent) return;
  saveRecent(removeRecent(recent, id));
  const gen = generation;
  const q = input?.value ?? "";
  void Promise.all([loadCategories(), loadRecent()]).then(([cats, recents]) => {
    if (gen !== generation) return;
    updateRows(q, cats, recents);
    active = Math.max(0, Math.min(index, rows.length - 1));
    selectionMoved = true;
    paintActive();
    announce("Removed from recently visited.");
  });
}

function renderRows(): void {
  if (!list) return;
  list.replaceChildren();
  const feedback = searchFeedback(query(), pending, memberCache, remoteCache);
  // The empty state prints the feedback itself, so don't show it twice.
  if (status) status.className = feedback && rows.length ? "feedback" : "sr";
  list.setAttribute("aria-busy", String(pending));
  if (!rows.length) {
    // Not "No matches" while a request is out; the feedback says what is happening.
    const msg = feedback || (query() ? "No matches" : "Type to search");
    list.appendChild(el("div", "empty", msg));
    input?.removeAttribute("aria-activedescendant");
    announce(msg);
    return;
  }
  let lastKind: string | null = null;
  rows.forEach((r, i) => {
    if (r.kind !== lastKind) {
      lastKind = r.kind;
      const g = el("div", "group", GROUP[r.kind]);
      g.setAttribute("role", "presentation");
      list!.appendChild(g);
    }
    const row = el("div", "row");
    row.id = `dfp-k-${i}`;
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", String(i === active));
    row.dataset["active"] = i === active ? "1" : "0";
    const text = el("span", "tx");
    const said: HTMLElement[] = [el("span", "t", r.title)];
    if (r.sub) said.push(el("span", "s", r.sub));
    text.append(...said);
    row.append(leadCell(r), text);
    if (r.meta) said.push(row.appendChild(el("span", "m", r.meta)));
    if (r.age) said.push(row.appendChild(el("span", "b warn", r.age)));
    if (r.badge) said.push(row.appendChild(el("span", "b", r.badge)));
    // Named by its text only; otherwise the × button's label joins the name.
    said.forEach((s, n) => (s.id = `${row.id}-${n}`));
    row.setAttribute("aria-labelledby", said.map((s) => s.id).join(" "));
    if (r.recentId !== undefined) row.append(forgetButton(r.recentId, i));
    row.addEventListener("mouseenter", () => {
      selectionMoved = true;
      active = i;
      paintActive();
    });
    row.addEventListener("click", (e) => go(r, e.metaKey || e.ctrlKey));
    list!.appendChild(row);
  });
  paintActive();
  const n = rows.length;
  announce(feedback || `${n} option${n === 1 ? "" : "s"}`);
}

function paintActive(): void {
  if (!list) return;
  const els = list.querySelectorAll<HTMLElement>(".row");
  els.forEach((e, i) => {
    const on = i === active;
    e.dataset["active"] = on ? "1" : "0";
    e.setAttribute("aria-selected", String(on));
  });
  const current = els[active];
  if (current) {
    input?.setAttribute("aria-activedescendant", current.id);
    current.scrollIntoView({ block: "nearest" });
  } else {
    input?.removeAttribute("aria-activedescendant");
  }
}

function schedule(delay = DEBOUNCE_MS): void {
  clearTimeout(debounce);
  renderChips();
  const gen = ++generation;
  const q = input?.value ?? "";
  const only = isMembersOnly(q);
  const term = memberTerm(q);
  const topics = !only && q.trim().length >= 3;
  let inFlight = (topics ? 1 : 0) + (term === null ? 0 : 1);
  pending = inFlight > 0;
  settled = !pending;
  remoteCache = { rows: [], error: null };
  memberCache = { rows: [], error: null };
  selectionMoved = false;

  // Redraw now, so the old query's links go and a full-search row for this one shows.
  updateRows(q, categoriesNow ?? [], recent ?? []);

  // Local matches need no network once the caches are warm, so the list never sits empty.
  void Promise.all([loadCategories(), loadRecent()]).then(([cats, recents]) => {
    if (gen !== generation) return;
    updateRows(q, cats, recents);
  });

  // Pending only when a request goes out, or short input would read "Searching…".
  if (!pending) return;

  // Each answer shows as it lands; members usually answer well before topics.
  const land = (store: () => void, cats: SiteCategory[], recents: RecentEntry[]) => {
    if (gen !== generation) return;
    store();
    pending = --inFlight > 0;
    settled = !pending;
    updateRows(q, cats, recents);
  };
  const failed: SearchResult = { rows: [], error: "failed" };

  debounce = window.setTimeout(() => {
    if (term !== null) {
      // Not behind loadCategories(): a member row needs nothing from /site.json.
      void memberRows(term, only ? MAX_MEMBERS_ONLY : MAX_MEMBERS)
        .catch(() => failed)
        .then((members) => land(() => (memberCache = members), categoriesNow ?? [], recent ?? []));
    }
    if (!topics) return;
    void loadCategories()
      .then((cats) => Promise.all([cats, loadRecent(), remoteRows(q, cats)] as const))
      .then(
        ([cats, recents, remote]) => land(() => (remoteCache = remote), cats, recents),
        // A second argument, not .catch(), so a render error can't land the request twice.
        () => land(() => (remoteCache = failed), categoriesNow ?? [], recent ?? []),
      );
  }, delay);
}

function updateRows(q: string, cats: SiteCategory[], recents: RecentEntry[], keepSelection = selectionMoved): void {
  const next = searchRows(q, localRows(q, cats, recents), memberCache, remoteCache, () => schedule(0));
  active = selectionAfterUpdate(keepSelection ? rows[active] : undefined, next, isMembersOnly(q));
  rows = next;
  renderRows();
}

/** Rebuilds the local rows over the settled remote ones: no debounce, no request. */
function refresh(): void {
  const gen = generation;
  const q = input?.value ?? "";
  renderChips();
  void Promise.all([loadCategories(), loadRecent()]).then(([cats, recents]) => {
    if (gen !== generation) return;
    updateRows(q, cats, recents, true);
  });
}

function go(row: Row, newTab: boolean): void {
  if (row.run) {
    row.run();
    return;
  }
  if (!row.href) return;
  if (newTab) {
    window.open(row.href, "_blank", "noopener");
    return;
  }
  close();
  navigate(row.href);
}

/** In-app when the bridge can carry it; a document load when nothing can. */
function navigate(href: string): void {
  if (deps.route?.(href)) return;
  location.assign(href);
}

// ── Open / close ────────────────────────────────────────────────────────────

/** Keeps the last query, selected. Unfinished searches run again; finished ones refresh. */
function show(): void {
  if (open) return;
  ensureHost();
  open = true;
  restoreFocus = document.activeElement;
  if (host) host.style.display = "";
  input?.setAttribute("aria-expanded", "true");
  if (!query() || !settled) schedule(0);
  else refresh();
  input?.focus();
  input?.select();
}

function close(): void {
  if (!open) return;
  open = false;
  clearTimeout(debounce);
  generation++;
  if (host) host.style.display = "none";
  input?.setAttribute("aria-expanded", "false");
  // Put the caret back where it was, or the page becomes unnavigable by keyboard.
  if (restoreFocus instanceof HTMLElement) restoreFocus.focus();
  restoreFocus = null;
}

/** Only the composer's textarea: the editor binds the same key to Insert link. */
function inEditor(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("textarea.d-editor-input") !== null;
}

function focusedInPanel(): HTMLElement | null {
  const a = shadow?.activeElement;
  return a instanceof HTMLElement ? a : null;
}

function onKeydown(e: KeyboardEvent): void {
  // preventDefault is what stops Chrome giving Ctrl+K to the omnibox.
  if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === HOTKEY) {
    // Falls through untouched, so the editor's own handler sees it next.
    if (!open && inEditor(e.target)) return;
    e.preventDefault();
    open ? close() : show();
    return;
  }
  if (!open) return;

  if (e.key === "Escape") {
    e.preventDefault();
    close();
    return;
  }
  // Tab wraps within the panel, as aria-modal promises. The page isn't made inert, since
  // a throw or route before close() would leave it that way.
  if (e.key === "Tab") {
    e.preventDefault();
    if (!input || !chipRow) return;
    const ring: HTMLElement[] = [
      input,
      ...(closeButton ? [closeButton] : []),
      ...chipRow.querySelectorAll<HTMLElement>(".chip"),
    ];
    const cur = focusedInPanel();
    const i = cur ? ring.indexOf(cur) : -1;
    const next = i < 0 ? input : ring[(i + (e.shiftKey ? -1 : 1) + ring.length) % ring.length];
    next?.focus();
    return;
  }
  // Enter and Space on a focused chip are its click, not a row selection.
  const focused = focusedInPanel();
  if (focused && focused !== input && (e.key === "Enter" || e.key === " ")) return;

  // Shift+Delete forgets the highlighted recent row, only with the caret at the end.
  if (e.key === "Delete" && e.shiftKey && input && focused === input) {
    const end = input.value.length;
    const id = rows[active]?.recentId;
    if (id !== undefined && input.selectionStart === end && input.selectionEnd === end) {
      e.preventDefault();
      forget(id, active);
      return;
    }
  }

  if (e.key === "ArrowDown" || (e.key === "n" && e.ctrlKey)) {
    e.preventDefault();
    selectionMoved = true;
    active = rows.length ? (active + 1) % rows.length : 0;
    paintActive();
    return;
  }
  if (e.key === "ArrowUp" || (e.key === "p" && e.ctrlKey)) {
    e.preventDefault();
    selectionMoved = true;
    active = rows.length ? (active - 1 + rows.length) % rows.length : 0;
    paintActive();
    return;
  }
  if (e.key === "Enter") {
    e.preventDefault();
    const row = rows[active];
    if (row) go(row, e.metaKey || e.ctrlKey);
    else if (input?.value.trim() && !isMembersOnly(input.value)) {
      // No match: open the full search, except in "@" mode, which has no topic search.
      const q = input.value.trim();
      close();
      navigate(`/search?q=${encodeURIComponent(q)}`);
    }
    return;
  }
  // Everything else belongs to the input, which already has focus.
}

// ── Recents recorder ────────────────────────────────────────────────────────

function topicHeading(id: number): HTMLElement | null {
  return document.querySelector<HTMLElement>(`#topic-title h1[data-topic-id="${id}"]`);
}

// Records the open topic from its rendered heading; returns false to be retried until it
// renders. Only the final try settles for `document.title`.
function recordVisit(final: boolean): boolean {
  const t = topicFromPath(location.pathname);
  if (!t) return true;

  const h1 = topicHeading(t.id);
  const fromDom = h1?.querySelector(".fancy-title")?.textContent?.trim();
  if (!fromDom && !final) return false;

  const site = document.querySelector<HTMLMetaElement>('meta[property="og:site_name"]')?.content ?? null;
  const parsed = parseTitle(
    document.title,
    site,
    (categoriesNow ?? []).map((c) => c.name ?? "").filter(Boolean),
  );
  const title = fromDom || parsed.title || t.slug.replace(/-/g, " ");
  if (!title) return true;

  const badges = document.querySelectorAll<HTMLElement>("#topic-title .badge-category__name");
  const cat = badges[badges.length - 1]?.textContent?.trim() || parsed.cat;

  void loadRecent().then((current) => {
    const top = current[0];
    if (top && top.id === t.id && top.title === title && Date.now() - top.at < 60_000) return;
    const entry: RecentEntry = { id: t.id, slug: t.slug, title, at: Date.now() };
    if (cat) entry.cat = cat;
    saveRecent(pushRecent(current, entry, MAX_RECENT_STORED));
  });
  return true;
}

// Retry delays while waiting for the heading (~8s in all): a hard load can take seconds.
const HEADING_RETRY_MS = [250, 500, 1000, 2000, 4000];

// Watches <head> for title changes, the one route signal in this world. The key includes
// whether the heading has rendered, since the forum sets the same title twice per route.
function watchRoutes(): () => void {
  let last = "";
  let timer = 0;
  let retry = 0;
  let step = 0;

  const attempt = () => {
    if (recordVisit(step >= HEADING_RETRY_MS.length)) return;
    retry = window.setTimeout(attempt, HEADING_RETRY_MS[step++] ?? 0);
  };
  const check = () => {
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      const id = topicFromPath(location.pathname)?.id;
      const key = `${location.pathname}|${document.title}|${id !== undefined && !!topicHeading(id)}`;
      if (key === last) return;
      last = key;
      clearTimeout(retry);
      step = 0;
      attempt();
    }, 60);
  };
  let observer: MutationObserver | null = null;
  const start = () => {
    const head = document.head;
    if (!head) return;
    observer = new MutationObserver(check);
    observer.observe(head, { childList: true, subtree: true, characterData: true });
    check();
  };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
  return () => {
    document.removeEventListener("DOMContentLoaded", start);
    observer?.disconnect();
    clearTimeout(timer);
    clearTimeout(retry);
  };
}

// ── Header trigger ──────────────────────────────────────────────────────────

// A DFP button before the forum's search icon, showing the chord as a hint. It is
// re-placed whenever the header re-renders without it.
function mountTrigger(): () => void {
  let item: HTMLLIElement | null = null;

  const build = (): HTMLLIElement => {
    const li = document.createElement("li");
    li.className = "dfp-palette-item";
    const b = document.createElement("button");
    b.type = "button";
    b.className = "dfp-palette-btn";
    // Touch gets "Go to" and no chord; the visible label must be in the name (WCAG 2.5.3).
    const coarse = matchMedia("(pointer: coarse) and (hover: none)").matches;
    const label = coarse ? "Go to: search and commands" : `Search and commands (${chord("K")})`;
    b.setAttribute("aria-label", label);
    b.title = coarse ? "Search and commands" : label;
    if (coarse) {
      b.textContent = "Go to";
    } else {
      // The joiner is plain text between the key caps, and absent on a Mac.
      const plus = joinerFor(MOD);
      b.append(el("kbd", undefined, MOD), ...(plus ? [plus] : []), el("kbd", undefined, "K"));
    }
    b.addEventListener("click", () => show());
    li.appendChild(b);
    return li;
  };

  const place = () => {
    if (item?.isConnected) return;
    const search = document.querySelector<HTMLElement>(".d-header .icons .search-dropdown");
    const icons = search?.parentElement ?? document.querySelector<HTMLElement>(".d-header .icons");
    if (!icons) return;
    item ??= build();
    if (search) search.before(item);
    else icons.prepend(item);
  };

  const observer = new MutationObserver(place);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  place();

  return () => {
    observer.disconnect();
    item?.remove();
    item = null;
  };
}

// ── Mount ───────────────────────────────────────────────────────────────────

function attach(): void {
  attached = true;
  // Capture, so Discourse's own shortcut handlers do not see ⌘K first.
  addEventListener("keydown", onKeydown, { capture: true });
  detachFns.push(() => removeEventListener("keydown", onKeydown, { capture: true }));
  detachFns.push(mountTrigger());
}

function detach(): void {
  attached = false;
  close();
  for (const fn of detachFns.splice(0)) fn();
}

function startRecorder(): void {
  recording = true;
  recorderFns.push(watchRoutes());

  // Another tab's visits, so the list is one list.
  const onStore = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area === "local" && changes[RECENT_KEY]) recent = sanitizeRecent(changes[RECENT_KEY].newValue);
  };
  chrome.storage.onChanged.addListener(onStore);
  recorderFns.push(() => chrome.storage.onChanged.removeListener(onStore));
}

/** Also clears the record: an "off" recorder shouldn't keep a list of what you read. */
function stopRecorder(): void {
  recording = false;
  for (const fn of recorderFns.splice(0)) fn();
  clearRecent();
}

function sync(): void {
  if (!settings) return;
  const on = paletteEnabled(settings);
  const rec = recentEnabled(settings);
  try {
    if (on && !attached) attach();
    else if (!on && attached) detach();
    if (rec && !recording) startRecorder();
    else if (!rec && recording) stopRecorder();
  } catch (err) {
    // Inside a settings promise, so a throw must not become an unhandled rejection.
    console.warn("[DFP] command-palette failed to attach", err);
  }
}

/** Attaches when settings resolve (getSettings never rejects) and follows every change. */
export function mountCommandPalette(d: PaletteDeps = {}): void {
  deps = d;
  void getSettings().then((s) => {
    settings = s;
    sync();
  });
  onSettingsChanged((s) => {
    settings = s;
    sync();
  });
}
