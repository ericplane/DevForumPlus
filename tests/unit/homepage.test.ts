// Pinned before any Date is made: grouping uses local days, and New York has DST.
process.env.TZ = "America/New_York";

import { parseHTML } from "linkedom";
import { normalizeSettings, type DfpSettings } from "../../src/core/settings-schema";
import { attrsFor } from "../../src/core/root-attrs";
import { readBootSnapshot, writeBootSnapshot } from "../../src/core/boot-snapshot";
import { decodeEntities } from "../../src/isolated/site-data";
import {
  announcementsCategory, categoryHref, categoryPath, dateGroup, formatCount, homeSwap, latestPath, mountHomepage,
  normalizeCategories, normalizeTopic, normalizeTopicPage, plural, pruneCategories, pruneTopicPage, shortAge, topicHref,
  unreadHref, vetImageUrl, viewerOf, type HomeCategory,
} from "../../src/isolated/homepage";

/** The homepage: Feed and Hub rendering, the Home pill and the Customize panel.
 * The module is mounted on a linkedom page, with storage and the network faked. */

let pass = 0;
let fail = 0;
const check = (ok: boolean, label: string) => {
  ok ? pass++ : fail++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${label}`);
};
const eq = (got: unknown, want: unknown, label: string) =>
  check(got === want, `${label}  →  ${JSON.stringify(got)}`);
const same = (got: unknown, want: unknown, label: string) =>
  check(JSON.stringify(got) === JSON.stringify(want), `${label}  →  ${JSON.stringify(got)}`);

const at = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m, d, h, min).getTime();

console.log("── decodeEntities ────────────────────────────────────────────────");
eq(decodeEntities("Tom &amp; Jerry"), "Tom & Jerry", "&amp;");
eq(decodeEntities("&lt;b&gt;bold&lt;/b&gt;"), "<b>bold</b>", "escaped markup becomes its characters, as text");
eq(decodeEntities("&ldquo;Early&rdquo; &ndash; &hellip;"), "“Early” – …", "HtmlPrettify's quotes, dash, ellipsis");
eq(decodeEntities("it&#39;s &#x27;x&#x27;"), "it's 'x'", "numeric references, decimal and hex");
eq(decodeEntities("&amp;lt;"), "&lt;", "one pass: an escaped entity stays an entity");
eq(decodeEntities("&bogus; &constructor;"), "&bogus; &constructor;", "unknown names are left as written");
eq(decodeEntities("&#0;&#xD800;&#x110000;"), "���", "NUL, a surrogate and past Unicode become U+FFFD");
eq(decodeEntities("no entities"), "no entities", "plain text untouched");

console.log("── vetImageUrl ───────────────────────────────────────────────────");
eq(vetImageUrl("/uploads/default/x.png"), "https://devforum.roblox.com/uploads/default/x.png", "same-origin path");
eq(vetImageUrl("https://cdn.example.com/a.png"), "https://cdn.example.com/a.png", "https elsewhere");
eq(vetImageUrl("//cdn.example.com/a.png"), "https://cdn.example.com/a.png", "protocol-relative resolves to https");
eq(vetImageUrl("http://evil.example/a.png"), null, "plain http elsewhere");
eq(vetImageUrl("http://devforum.roblox.com/a.png"), null, "plain http is not this origin");
eq(vetImageUrl("javascript:alert(1)"), null, "javascript:");
eq(vetImageUrl("data:image/png;base64,AAAA"), null, "data:");
eq(vetImageUrl("https://user:pw@cdn.example.com/a.png"), null, "credentials");
eq(vetImageUrl(42), null, "not a string");
eq(vetImageUrl("   "), null, "blank");

console.log("── numbers, words, ages ──────────────────────────────────────────");
same([999, 1000, 1234, 31_000, 99_999, 312_345, 1_400_000].map(formatCount),
  ["999", "1.0k", "1.2k", "31.0k", "100.0k", "312k", "1.4m"], "Discourse's number formatter");
eq(plural(1, "reply", "replies"), "1 reply", "one");
eq(plural(12, "reply", "replies"), "12 replies", "many");
eq(plural(1200, "view", "views"), "1.2k views", "abbreviated count, plural word");
eq(plural(0, "like", "likes"), "0 likes", "zero is plural");
const now = at(2026, 9, 1, 22);
eq(shortAge(now - 20_000, now), "< 1m", "under a minute");
eq(shortAge(now - 36 * 60_000, now), "36m", "minutes");
eq(shortAge(now - 50 * 60_000, now), "1h", "45 minutes on reads 1h");
eq(shortAge(now - 2 * 3_600_000, now), "2h", "hours");
eq(shortAge(now - 1420 * 60_000, now), "1d", "1410 minutes on reads 1d");
eq(shortAge(now - 3 * 86_400_000, now), "3d", "days");
eq(shortAge(at(2026, 8, 21, 9), now), "Sep 21", "past a week: the date");
eq(shortAge(at(2024, 8, 12), now), "Sep 2024", "another year: month and year");
eq(shortAge(now + 60_000, now), "< 1m", "a future time (clock skew) is now");

console.log("── dateGroup ─────────────────────────────────────────────────────");
const midnight = at(2026, 9, 2, 0, 1);
eq(dateGroup(at(2026, 9, 2, 0, 0), midnight), "today", "00:00 today, read at 00:01");
eq(dateGroup(at(2026, 9, 1, 23, 59), midnight), "yesterday", "23:59 yesterday is yesterday, two minutes on");
eq(dateGroup(at(2026, 8, 30, 23, 59), midnight), "week", "two calendar days back");
eq(dateGroup(at(2026, 8, 26, 0, 0), midnight), "week", "six days back is still this week");
eq(dateGroup(at(2026, 8, 25, 23, 59), midnight), "older", "seven days back is older");
// 8 March 2026 is 23 hours long in New York: 23h45m elapsed spans two dates.
eq(dateGroup(at(2026, 2, 7, 23, 45), at(2026, 2, 9, 0, 30)), "week", "across the spring-forward day: two days, not one");
// 1 November 2026 is 25 hours long: 24h40m elapsed is still one date back.
eq(dateGroup(at(2026, 9, 31, 23, 50), at(2026, 10, 1, 23, 30)), "yesterday", "across the fall-back day: one day");
eq(dateGroup(now + 3_600_000, now), "today", "the future is today");
eq(dateGroup(0, now), "older", "an unknown time is older");

console.log("── payloads ──────────────────────────────────────────────────────");
const SITE = [
  { id: 24, name: "Help and Feedback", slug: "help-and-feedback", color: "0E76BD", position: 2 },
  { id: 45, name: "Updates", slug: "updates", color: "E2231A", position: 1 },
  { id: 36, name: "Announcements", slug: "announcements", color: "E2231A", parent_category_id: 45, position: 1 },
  { id: 46, name: "Release Notes", slug: "release-notes", color: "02B757", parent_category_id: 45, position: 3 },
  { id: 25, name: "Scripting Support", slug: "scripting-support", color: "0E76BD", parent_category_id: 24, position: 1 },
  { id: 65, name: "Platform Feedback", slug: "platform-feedback", color: "F7941D", position: 3 },
  { id: 77, name: "Kategorie auf Deutsch", slug: "kategorie-auf-deutsch", color: "FFD200", read_restricted: true, position: 4 },
  { id: 63, name: "Bulletin Board", slug: "bulletin-board", color: "url(javascript:alert(1))", position: 5 },
  { id: 99, name: "<b>Bold</b> & co", slug: "bold", color: "abc", position: 6 },
  { id: 200, name: "Off Topic", slug: "../evil", color: "231F20", position: 7 },
  { id: 201, name: "Child of evil", slug: "child", parent_category_id: 200, position: 1 },
  { id: 45, name: "Duplicate id", slug: "dup", position: 0 },
  { id: "8", name: "String id" },
  { id: 9, name: "   " },
];
const cats = normalizeCategories(SITE);
const byId = new Map<number, HomeCategory>(cats.map((c) => [c.id, c]));
same(cats.filter((c) => c.parentId === null).map((c) => c.id), [45, 24, 65, 77, 63, 99, 200], "top level in position order, first of a repeated id kept");
eq(cats.length, 11, "bad ids, blank names and repeats dropped");
eq(byId.get(45)?.color, "#e2231a", "bare hex becomes a colour");
eq(byId.get(99)?.color, "#abc", "three-digit hex");
eq(byId.get(63)?.color, undefined, "anything else never reaches a style");
eq(byId.get(77)?.restricted, true, "read_restricted");
eq(byId.get(99)?.name, "<b>Bold</b> & co", "a name is kept as the text it is");
eq(byId.get(200)?.slug, null, "a slug that could leave its path segment is refused");
eq(categoryPath(byId.get(36)!, byId), "updates/announcements/36", "a subcategory's slug path");
eq(categoryHref(byId.get(45)!, byId), "/c/updates/45", "a top-level href");
eq(categoryHref(byId.get(200)!, byId), "/c/200", "no trusted slug: the id alone");
eq(categoryHref(byId.get(201)!, byId), "/c/201", "nor under an untrusted parent");
eq(latestPath(null, byId, 0), "/latest.json", "the forum's latest");
eq(latestPath(byId.get(45)!, byId, 2), "/c/updates/45/l/latest.json?page=2", "a category's latest, page 2");
eq(announcementsCategory(cats)?.id, 36, "Announcements is found by slug under Updates");
eq(announcementsCategory(normalizeCategories([{ id: 7, name: "Announcements", slug: "news" }]))?.id, 7, "or by name");
eq(announcementsCategory(normalizeCategories([{ id: 7, name: "News", slug: "news" }])), null, "absent: null, the section hides");
same(
  normalizeCategories([
    { id: 1, name: "Uncategorized", slug: "uncategorized", topic_count: 0, uncategorized: true, position: 28 },
    { id: 45, name: "Updates", slug: "updates", topic_count: 900, position: 1 },
  ]).map((c) => c.id),
  [45],
  "an empty Uncategorized is left out, as the categories page leaves it out",
);
same(
  normalizeCategories([{ id: 1, name: "Uncategorized", slug: "uncategorized", topic_count: 12, uncategorized: true }]).map((c) => c.id),
  [1],
  "one that holds topics stays",
);
same(
  normalizeCategories([{ id: 1, name: "Uncategorized", slug: "uncategorized", topic_count: 0 }]).map((c) => c.id),
  [1],
  "only the category site.json names is Uncategorized, never a slug or a name",
);
{
  // Through the step production caches, then back out of JSON.
  const stored = JSON.parse(JSON.stringify(pruneCategories([
    { id: 1, name: "Uncategorized", slug: "uncategorized", topic_count: 12, uncategorized: true, position: 28 },
    { id: 8, name: "Development Discussion", slug: "development-discussion", topic_count: 25160, position: 3, description_text: "x" },
  ]))) as Record<string, unknown>[];
  same(normalizeCategories(stored).map((c) => c.id), [8, 1], "a cached Uncategorized that holds topics stays");
  eq(stored[1]?.topic_count, undefined, "no other category's count is cached: they move by the minute");
  eq(stored[1]?.description_text, undefined, "nor anything else the homepage does not read");
  same(
    normalizeCategories(JSON.parse(JSON.stringify(pruneCategories([{ id: 1, name: "Uncategorized", topic_count: 0, uncategorized: true }])))).map((c) => c.id),
    [],
    "and an empty one is still left out after the round trip",
  );
}
eq(homeSwap("/categories", "/"), "/categories", "\"/\" to /categories is a document load: Discourse would only refresh");
eq(homeSwap("/", "/categories"), "/", "and back");
eq(homeSwap("https://devforum.roblox.com/categories", "/"), "/categories", "an absolute same-origin link too");
eq(homeSwap("/categories", "/latest"), null, "from any other page Discourse routes it");
eq(homeSwap("/categories?order=x", "/"), null, "with a query it is not the homepage, and routes");
eq(homeSwap("https://example.com/", "/categories"), null, "another origin is never ours");
eq(homeSwap("/", "/"), null, "Home on Home");
eq(homeSwap(null, "/"), null, "no href");

const raw = {
  id: 5, title: "Raw &amp; title", fancy_title: "Fancy &amp; &lt;title&gt;", slug: "fancy", excerpt: "One &hellip;\n  two",
  category_id: 25, tags: ["luau", { name: "studio" }, "has space", "a/b", 7], posts_count: 13, views: 1200, like_count: 4,
  created_at: "2026-09-01T10:00:00Z", bumped_at: "2026-10-01T10:00:00Z", image_url: "javascript:x", pinned: true, unpinned: true,
  unread: 2, new_posts: 3, last_read_post_number: 9, highest_post_number: 20, has_accepted_answer: true, secret: "drop me",
};
const topic = normalizeTopic(raw)!;
eq(topic.title, "Fancy & <title>", "fancy_title is decoded to text");
eq(normalizeTopic({ ...raw, fancy_title: undefined })!.title, "Raw &amp; title", "a raw title is never decoded");
eq(topic.excerpt, "One … two", "the excerpt decoded, whitespace folded");
same(topic.tags, ["luau", "studio"], "string and object tags; spaces, slashes and non-strings dropped");
eq(topic.replies, 12, "replies are posts after the first");
eq(topic.image, null, "image_url goes through vetting");
eq(topic.pinned, false, "unpinned by the reader is not pinned");
eq(topic.unread, 5, "older payloads: unread + new_posts");
eq(normalizeTopic({ ...raw, unread_posts: 7 })!.unread, 7, "3.5: unread_posts");
eq(topic.slug, "fancy", "a plain slug");
eq(normalizeTopic({ ...raw, slug: "../x" })!.slug, "topic", "an unsafe slug falls back");
eq(normalizeTopic({ ...raw, id: 1.5 }), null, "a fractional id");
eq(normalizeTopic({ ...raw, id: "5" }), null, "a string id");
eq(normalizeTopic({ id: 6 }), null, "no title");
eq(topicHref(topic), "/t/fancy/5", "topic href");
eq(unreadHref(topic), "/t/fancy/5/10", "Continue reading opens the first unread post");
eq(unreadHref({ ...topic, lastRead: 20 }), "/t/fancy/5/20", "…clamped to the last post");
eq(unreadHref({ ...topic, lastRead: null }), "/t/fancy/5", "…or the topic when nothing was read");
const page = { topic_list: { topics: [raw, { ...raw }, { id: 0 }], more_topics_url: "/latest?page=1" }, users: [{ id: 1 }] };
same(normalizeTopicPage(page)?.topics.map((t) => t.id), [5], "repeats and invalid rows dropped");
eq(normalizeTopicPage(page)?.more, true, "more_topics_url means another page");
eq(normalizeTopicPage({ topics: [] }), null, "not a topic list");
const pruned = pruneTopicPage(page)!;
eq(JSON.stringify(pruned).includes("drop me"), false, "pruning keeps only the drawn keys");
eq(JSON.stringify(pruned).includes("users"), false, "and not the users wall");
same(normalizeTopicPage(pruned), normalizeTopicPage(page), "a pruned copy reads exactly as the payload");

console.log("── whose cache: the preloaded store ──────────────────────────────");
// In Discourse's preload store, each value is itself JSON text.
const preload = (store: Record<string, unknown>) => JSON.stringify(store);
eq(viewerOf(preload({ site: "{}", currentUser: JSON.stringify({ id: 4187, username: "someone" }) })), "u4187", "a signed-in store names the account");
eq(viewerOf(preload({ site: "{}", topic_list: "{}" })), "anon", "a store with no current user is the signed-out one");
eq(viewerOf(preload({ currentUser: { id: 12 } })), "u12", "a current user given as an object is read too");
eq(viewerOf(preload({ currentUser: JSON.stringify({ id: "12" }) })), "anon", "an id that is not a number names nobody");
eq(viewerOf("<div>not a store</div>"), null, "text that is not a store decides nothing");
eq(viewerOf(""), null, "an empty element decides nothing");
eq(viewerOf(null), null, "no element decides nothing");

console.log("── root attribute and boot snapshot ──────────────────────────────");
eq(attrsFor(normalizeSettings({}))?.["data-dfp-home-subcats"], "on", "subcategories on by default");
eq(attrsFor(normalizeSettings({ homeCompactSubcategories: false }))?.["data-dfp-home-subcats"], "off", "off when switched off");
const local = new Map<string, string>();
(globalThis as Record<string, unknown>).localStorage = {
  getItem: (k: string) => local.get(k) ?? null,
  setItem: (k: string, v: string) => void local.set(k, v),
};
writeBootSnapshot(normalizeSettings({ homepage: "compact", homeCompactSubcategories: false }));
eq(readBootSnapshot().homeCompactSubcategories, false, "the switch survives to the next document_start");

// ── The mounted module ──────────────────────────────────────────────────────

const ORIGIN = "https://devforum.roblox.com";
const NOW = Date.now();
const today = new Date(NOW);
const daysAgo = (n: number) => new Date(today.getFullYear(), today.getMonth(), today.getDate() - n, 12).getTime();
const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
const todayAt = Math.max(startOfToday + 1000, NOW - 60_000);
const iso = (t: number) => new Date(t).toISOString();
const t = (id: number, over: Record<string, unknown> = {}) => ({
  id, title: `Topic ${id}`, fancy_title: `Topic ${id}`, slug: `topic-${id}`, posts_count: 3, views: 10, like_count: 2,
  created_at: iso(daysAgo(30)), bumped_at: iso(todayAt), category_id: 65, excerpt: `Excerpt ${id}`,
  posters: [{ user_id: 1 }], ...over,
});
const list = (topics: unknown[], more = false) => ({ topic_list: { topics, ...(more ? { more_topics_url: "/x?page=1" } : {}) }, users: [] });

const LATEST = list([
  t(101, { pinned: true, category_id: 24, fancy_title: "Forum rules", slug: "forum-rules" }),
  t(102, { category_id: 36, unseen: true, fancy_title: "Experiments: &ldquo;Early&rdquo; Harm", slug: "experiments",
    excerpt: "A &amp; B &hellip;", tags: ["datastore", "bad tag"], posts_count: 49, views: 3100, image_url: "https://cdn.example.com/a.png" }),
  t(103, { category_id: 25, unread_posts: 7, has_accepted_answer: true, last_read_post_number: 3, highest_post_number: 10, slug: "throttle" }),
  t(108, { category_id: 99, fancy_title: "&lt;img src=x onerror=alert(1)&gt;", excerpt: "<script>alert(1)</script>",
    image_url: "javascript:alert(1)", tags: ["<i>"], slug: "../../evil" }),
  t(104, { category_id: 77, bumped_at: iso(daysAgo(1)), posts_count: 2, views: 96 }),
  t(105, { category_id: 25, bumped_at: iso(daysAgo(1)), last_read_post_number: 5, highest_post_number: 5 }),
  t(106, { category_id: 46, bumped_at: iso(daysAgo(3)) }),
  t(107, { category_id: 63, bumped_at: iso(daysAgo(20)) }),
  { id: "bad", title: "x" }, { id: -1, title: "x" }, { id: 109 },
], true);
const ANN = list([
  t(160, { category_id: 36, created_at: iso(NOW - 86_400_000), image_url: "https://cdn.example.com/a.png" }),
  t(161, { category_id: 36, created_at: iso(NOW - 2 * 86_400_000), image_url: "http://evil.example/x.png" }),
  t(162, { category_id: 36, created_at: iso(NOW - 3 * 3_600_000), image_url: "/uploads/default/original/x.png" }),
  t(163, { category_id: 36, created_at: iso(NOW - 3 * 86_400_000), image_url: "data:image/png;base64,AAAA" }),
  t(164, { category_id: 36, created_at: iso(NOW - 4 * 86_400_000), image_url: "//cdn.example.com/y.png" }),
  ...[5, 6, 7, 8, 9].map((n) => t(160 + n, { category_id: 36, created_at: iso(NOW - n * 86_400_000), excerpt: "" })),
]);
const TOP = list([140, 141, 142, 143, 144, 145, 146, 147, 148, 149].map((id, i) =>
  t(id, { category_id: [36, 25, 65, 77, 63][i % 5], posts_count: 100 - i, like_count: 1500 - i * 100 })));
const UNREAD = list([
  t(150, { category_id: 25, unread_posts: 12, last_read_post_number: 57, highest_post_number: 70 }),
  t(151, { category_id: 65, unread_posts: 3, last_read_post_number: 1, highest_post_number: 4 }),
  t(152, { category_id: 77, unread_posts: 1, last_read_post_number: 8, highest_post_number: 9 }),
  t(153, { category_id: 65, unread_posts: 0 }),
  ...[154, 155, 156, 157].map((id) => t(id, { category_id: 63, unread_posts: 2, last_read_post_number: 1, highest_post_number: 3 })),
]);

const routes = new Map<string, () => unknown>([
  // With the forum's empty Uncategorized, which no chip, Browse heading or panel row may show.
  ["/site.json", () => ({
    categories: [...SITE, { id: 1, name: "Uncategorized", slug: "uncategorized", topic_count: 0, position: 28 }],
    uncategorized_category_id: 1,
  })],
  ["/latest.json", () => LATEST],
  ["/latest.json?page=1", () => list([t(110, { bumped_at: iso(daysAgo(30)) }), t(111, { bumped_at: iso(daysAgo(31)) }), t(102)])],
  ["/c/updates/45/l/latest.json", () => list([t(120, { category_id: 36 }), t(121, { category_id: 46 })], true)],
  ["/c/updates/45/l/latest.json?page=1", () => 500],
  ["/c/help-and-feedback/24/l/latest.json", () => 500],
  ["/c/platform-feedback/65/l/latest.json", () => list([])],
  ["/top.json?period=weekly", () => 500],
  ["/unread.json", () => UNREAD],
  ["/c/updates/announcements/36/l/latest.json", () => ANN],
]);
const held = new Set<string>();
const calls: { url: string; signal?: AbortSignal | null }[] = [];
const fakeFetch = (input: unknown, init?: RequestInit): Promise<Response> => {
  const url = String(input);
  calls.push({ url, signal: init?.signal ?? null });
  if (held.has(url)) {
    return new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
  }
  const route = routes.get(url);
  if (!route) return Promise.reject(new Error(`Unexpected request ${url}`));
  const body = route();
  return Promise.resolve(typeof body === "number" ? new Response("", { status: body }) : new Response(JSON.stringify(body)));
};

let stored: DfpSettings = normalizeSettings({ homepage: "feed" });
let settingsWrites = 0;
const settingsListeners = new Set<(changes: Record<string, { newValue: unknown }>, area: string) => void>();
let releaseGate: () => void = () => {};
let gate: Promise<void> | null = new Promise((resolve) => { releaseGate = resolve; });
const session = new Map<string, string>();
const PAGE = `<!doctype html><html data-dfp data-dfp-theme="dark"><head><title>DevForum</title></head><body>
  <header><div class="title"><a href="/">DevForum</a></div><div class="header-dropdown-toggle current-user"><button id="toggle-current-user">Me</button></div></header>
  <div id="main-outlet">
    <div class="list-controls"><div class="container"><section class="navigation-container">
      <ul id="navigation-bar" class="nav nav-pills"><li class="nav-item_categories active"><a href="/categories" class="active">Categories</a></li><li><a href="/latest">Latest</a></li></ul>
      <div class="navigation-controls"><button id="create-topic" type="button">New Topic</button></div>
    </section></div></div>
    <div class="container list-container"><table class="category-list"><tbody><tr><td>Stock</td></tr></tbody></table></div>
  </div></body></html>`;
const { document, window } = parseHTML(PAGE);
let focused: Element = document.body;
Object.defineProperty(document, "activeElement", { configurable: true, get: () => focused });
window.HTMLElement.prototype.focus = function (this: Element) { focused = this; };
const assigned: string[] = [];
const location = { pathname: "/", search: "", origin: ORIGIN, assign: (href: string) => void assigned.push(href) };
const frames: (() => void)[] = [];
const realSetTimeout = setTimeout;
let rafUsed = false;
const windowListeners = new Map<string, Set<() => void>>();
const saved = new Map<string, PropertyDescriptor | undefined>();
const putGlobal = (key: string, value: unknown) => {
  if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
};
putGlobal("document", document);
putGlobal("window", {
  scrollY: 0, innerWidth: 1280,
  addEventListener: (type: string, fn: () => void) => {
    windowListeners.set(type, (windowListeners.get(type) ?? new Set()).add(fn));
  },
  removeEventListener: (type: string, fn: () => void) => void windowListeners.get(type)?.delete(fn),
});
putGlobal("location", location);
for (const name of ["Element", "HTMLElement", "Node", "MutationObserver"]) putGlobal(name, (window as unknown as Record<string, unknown>)[name]);
putGlobal("requestAnimationFrame", () => { rafUsed = true; });
putGlobal("setTimeout", (fn: () => void) => frames.push(fn));
putGlobal("fetch", fakeFetch);
putGlobal("sessionStorage", {
  getItem: (k: string) => session.get(k) ?? null,
  setItem: (k: string, v: string) => void session.set(k, v),
  removeItem: (k: string) => void session.delete(k),
});
putGlobal("chrome", {
  storage: {
    sync: {
      get: async () => {
        if (gate) await gate;
        return { settings: structuredClone(stored) };
      },
      set: async (values: { settings: DfpSettings }) => {
        settingsWrites++;
        stored = normalizeSettings(values.settings);
        const newValue = structuredClone(stored);
        queueMicrotask(() => { for (const fn of settingsListeners) fn({ settings: { newValue } }, "sync"); });
      },
    },
    onChanged: {
      addListener: (fn: never) => settingsListeners.add(fn),
      removeListener: (fn: never) => settingsListeners.delete(fn),
    },
  },
});

/** Every fetch and storage chain settles, then the module's coalesced passes run. */
const flush = async () => {
  for (let i = 0; i < 40; i++) {
    await new Promise((resolve) => realSetTimeout(resolve, 0));
    for (const fn of frames.splice(0)) fn();
  }
};
const microtasks = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
/** Another surface (popup, options, another tab) changes the settings. */
const push = (over: Record<string, unknown>) => {
  stored = normalizeSettings({ ...stored, ...over });
  const newValue = structuredClone(stored);
  for (const fn of settingsListeners) fn({ settings: { newValue } }, "sync");
};
const $ = <T extends Element = HTMLElement>(sel: string, from: ParentNode = document) => from.querySelector(sel) as T | null;
const $$ = <T extends Element = HTMLElement>(sel: string, from: ParentNode = document) => [...from.querySelectorAll(sel)] as T[];
const texts = (sel: string, from: ParentNode = document) => $$(sel, from).map((n) => n.textContent);
/** A Browse heading's visible name, without the screen-reader "(restricted)". */
const browseName = (group: ParentNode) => {
  const link = $(".dfp-home-browse__link", group);
  if (!link) return undefined;
  const copy = link.cloneNode(true) as HTMLElement;
  for (const sr of $$(".dfp-home-sr", copy)) sr.remove();
  return copy.textContent;
};
const root = () => $(".dfp-home");
const stockList = () => $("#main-outlet > .list-container")!;
const urls = () => calls.map((c) => c.url);
const routed: string[] = [];
const click = (node: Element, mods: Partial<Record<"ctrlKey" | "metaKey" | "shiftKey" | "altKey", boolean>> = {}) => {
  const event = new window.Event("click", { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    button: { value: 0 }, ctrlKey: { value: !!mods.ctrlKey }, metaKey: { value: !!mods.metaKey },
    shiftKey: { value: !!mods.shiftKey }, altKey: { value: !!mods.altKey },
  });
  node.dispatchEvent(event);
  return event;
};
const press = (node: Element) => { focused = node; (node as HTMLElement).click(); };
const fire = (node: EventTarget, type: string, props: Record<string, unknown> = {}) => {
  const event = new window.Event(type, { bubbles: true, cancelable: true });
  for (const [k, v] of Object.entries(props)) Object.defineProperty(event, k, { value: v });
  node.dispatchEvent(event as unknown as Event);
  return event;
};
/** Ember re-rendering the outlet's list: a new .list-container where the old one was. */
const rerenderList = () => {
  const fresh = document.createElement("div");
  fresh.className = "container list-container";
  fresh.innerHTML = "<table class='category-list'><tbody><tr><td>Stock</td></tr></tbody></table>";
  stockList().replaceWith(fresh);
};
const go = async (path: string) => {
  location.pathname = path;
  rerenderList();
  await microtasks();
};

try {
  console.log("── first paint, before storage answers ───────────────────────────");
  mountHomepage({ route: (href) => routed.push(href), boot: normalizeSettings({ homepage: "feed" }) });
  rerenderList();
  await microtasks();
  check(!!root(), "the boot snapshot's Feed root is in on the observer's microtask, before any timer");
  eq(root()?.nextElementSibling, stockList(), "…as the list's previous sibling, which home.css hides it by");
  eq(root()?.getAttribute("aria-busy"), "true", "busy");
  eq($$(".dfp-home-chips .dfp-home-skel--chip").length, 6, "skeleton chips while the tree is unknown");
  eq($$(".dfp-home-skeleton .dfp-home-skel-item").length, 4, "skeleton items in the shape of the feed");
  eq($(".dfp-home-chips")?.getAttribute("aria-hidden"), "true", "the skeleton is hidden from assistive tech");
  eq($(".dfp-home > [role=status]")?.textContent, "Loading topics", "the live region says what is happening");
  eq(calls.length, 0, "nothing is fetched on the snapshot's word alone");
  releaseGate();
  gate = null;
  await flush();
  check(!rafUsed, "requestAnimationFrame is never used");
  same(urls().sort(), ["/latest.json", "/site.json"], "real settings: the tree and the latest list, nothing else");
  eq(calls.find((c) => c.url === "/latest.json")?.signal instanceof AbortSignal, true, "the list request can be aborted");

  console.log("── Feed ──────────────────────────────────────────────────────────");
  const feedRoot = root()!;
  eq(feedRoot.className, "dfp-home dfp-home--feed", "root classes");
  eq(feedRoot.getAttribute("data-dfp-home-ui"), "", "owned marker");
  eq(feedRoot.getAttribute("aria-busy"), "false", "settled");
  const h1 = feedRoot.firstElementChild!;
  same([h1.tagName, h1.className, h1.getAttribute("tabindex"), h1.textContent, h1.attributes.length],
    ["H1", "dfp-home-sr", "-1", "Home", 2], "one visually hidden h1, focusable by script");
  const chips = $(".dfp-home-chips")!;
  eq(chips.getAttribute("role"), "group", "chips are a group");
  eq(chips.getAttribute("aria-label"), "Filter topics by category", "named");
  same(texts(".dfp-home-chip"), ["All", "Updates", "Help and Feedback", "Platform Feedback", "Kategorie auf Deutsch", "Bulletin Board", "<b>Bold</b> & co", "Off Topic"],
    "All, then the top level in the forum's order, names as text");
  same($$(".dfp-home-chip").map((c) => c.getAttribute("aria-pressed")), ["true", "false", "false", "false", "false", "false", "false", "false"], "All pressed");
  eq($$(".dfp-home-chip")[1]?.getAttribute("data-category-id"), "45", "chips carry their id");
  eq($$(".dfp-home-chip svg, .dfp-home-chip .dfp-home-sr").length, 0, "chips carry no dot and no lock");
  const pinned = $(".dfp-home-pinned")!;
  eq(pinned.getAttribute("aria-label"), "Pinned topics", "pinned topics fold into one section");
  const toggle = $(".dfp-home-pinned__toggle")!;
  eq(toggle.getAttribute("aria-expanded"), "false", "collapsed by default");
  eq(toggle.getAttribute("aria-controls"), "dfp-home-pinned-list", "controls its list");
  eq($(".dfp-home-pinned__count")?.textContent, "1 topic", "counted");
  eq($(".dfp-home-pinned__list")?.hasAttribute("hidden"), true, "list hidden");
  eq($(".dfp-home-pinned__link")?.getAttribute("href"), "/t/forum-rules/101", "pinned link");
  eq($(".dfp-home-pinned__item .dfp-home-cat .dfp-home-cat__name")?.textContent, "Help and Feedback", "pinned item names its category");
  same($$(".dfp-home-group__title").map((h) => [h.id, h.textContent]),
    [["dfp-home-group-today", "Today"], ["dfp-home-group-yesterday", "Yesterday"], ["dfp-home-group-week", "Earlier this week"], ["dfp-home-group-older", "Older"]],
    "date groups in order, fixed ids");
  eq($(".dfp-home-group")?.getAttribute("aria-labelledby"), "dfp-home-group-today", "sections are labelled by their heading");
  same($$(".dfp-home-group").map((g) => $$(".dfp-home-topic", g).map((li) => li.getAttribute("data-topic-id"))),
    [["102", "103", "108"], ["104", "105"], ["106"], ["107"]], "topics under their activity day, server order kept, pinned and invalid rows out");
  const t102 = $('[data-topic-id="102"]')!;
  const cat102 = $("a.dfp-home-cat", t102)!;
  eq(cat102.getAttribute("href"), "/c/updates/announcements/36", "the category link");
  eq(cat102.getAttribute("style"), "--category-badge-color:#e2231a", "its colour as the custom property");
  eq($(".dfp-home-cat__name", cat102)?.textContent, "Announcements", "its name");
  eq($(".dfp-home-tags", t102)?.getAttribute("aria-label"), "Tags", "tags are a labelled list");
  same($$(".dfp-home-tag", t102).map((a) => [a.textContent, a.getAttribute("href")]), [["datastore", "/tag/datastore"]], "a tag with a space is dropped");
  const link102 = $(".dfp-home-topic__title > a.dfp-home-topic__link", t102)!;
  eq(link102.textContent, "Experiments: “Early” Harm", "the decoded title");
  eq(link102.getAttribute("href"), "/t/experiments/102", "topic href");
  eq($(".dfp-home-new .dfp-home-sr", t102)?.textContent, "New topic", "the new-topic dot names itself");
  eq($(".dfp-home-topic__excerpt", t102)?.textContent, "A & B …", "excerpt decoded");
  same(texts(".dfp-home-stats > *", t102), ["48 replies", "3.1k views", shortAge(todayAt, Date.now())], "replies, views, last activity");
  const time = $("time", t102)!;
  eq(time.getAttribute("datetime"), iso(todayAt), "datetime is the ISO time");
  check(!!time.getAttribute("title"), "and a full date as its title");
  const t103 = $('[data-topic-id="103"]')!;
  eq($(".dfp-home-count", t103)?.textContent, "7 unread replies", "the unread count with its words");
  eq($(".dfp-home-count .dfp-home-sr", t103)?.textContent, " unread replies", "the words are visually hidden");
  eq($(".dfp-home-stats", t103)?.firstElementChild?.className, "dfp-home-solved", "Solved leads the stats");
  eq($("a.dfp-home-cat", t103)?.getAttribute("href"), "/c/help-and-feedback/scripting-support/25", "subcategory path");
  const cat104 = $('[data-topic-id="104"] a.dfp-home-cat')!;
  same([...cat104.children].map((c) => c.getAttribute("class")), ["dfp-home-cat__name", "dfp-home-icon dfp-home-icon--solid dfp-home-lock", "dfp-home-sr"],
    "a restricted category: name, then the lock, then its words");
  eq($("svg", cat104)?.getAttribute("viewBox"), "0 0 448 512", "the lock's own viewBox");
  eq($(".dfp-home-sr", cat104)?.textContent, "(restricted)", "(restricted)");
  eq($('[data-topic-id="104"] .dfp-home-stat')?.textContent, "1 reply", "singular");
  check($('[data-topic-id="105"]')!.classList.contains("dfp-home-topic--read"), "read to the end: --read");
  check(!t103.classList.contains("dfp-home-topic--read"), "unread replies: not read");
  eq($('[data-topic-id="107"] a.dfp-home-cat')?.hasAttribute("style"), false, "an untrusted colour leaves the dot neutral");
  const t108 = $('[data-topic-id="108"]')!;
  eq($(".dfp-home-topic__link", t108)?.textContent, "<img src=x onerror=alert(1)>", "escaped markup in a title is text");
  eq($(".dfp-home-topic__link", t108)?.getAttribute("href"), "/t/topic/108", "an unsafe slug never reaches the href");
  eq($(".dfp-home-topic__excerpt", t108)?.textContent, "<script>alert(1)</script>", "raw markup in an excerpt is text");
  eq($(".dfp-home-cat__name", t108)?.textContent, "<b>Bold</b> & co", "a category name is text");
  eq($(".dfp-home-tag", t108)?.getAttribute("href"), "/tag/%3Ci%3E", "a tag is encoded into its href");
  eq($$("img, script, b, i", feedRoot).length, 0, "no server string became an element");
  eq($(".dfp-home-more > button.dfp-home-btn.dfp-home-more__btn")?.textContent, "Show more", "Show more");
  eq($(".dfp-home > p.dfp-home-sr[role=status]")?.getAttribute("aria-live"), "polite", "a polite live region");
  eq(session.has("dfp:home:latest:all"), true, "the list is cached for this tab");
  eq(JSON.parse(session.get("dfp:home:latest:all")!).who, "user", "…marked with whose list it is");

  console.log("── steady state ──────────────────────────────────────────────────");
  const before = [...feedRoot.children];
  const callsBefore = calls.length;
  let rootMutations = 0;
  new window.MutationObserver((records: unknown[]) => { rootMutations += records.length; }).observe(feedRoot, { childList: true, subtree: true });
  document.body.append(document.createElement("div"));
  $("#navigation-bar")!.append(document.createElement("li"));
  await flush();
  check(before.every((node, i) => feedRoot.children[i] === node), "unrelated page changes rebuild nothing");
  eq(rootMutations, 0, "not one mutation inside the root");
  eq(calls.length, callsBefore, "and fetch nothing");
  eq(settingsWrites, 0, "and write no setting");
  eq($("#navigation-bar")?.firstElementChild?.className, "dfp-home-pill", "the Home pill leads the nav row");
  const pillLink = $("#navigation-bar > .dfp-home-pill > a")!;
  same([$(".dfp-home-pill")?.getAttribute("data-dfp-home-ui"), pillLink.className, pillLink.getAttribute("href"), pillLink.getAttribute("aria-current"), pillLink.textContent],
    ["", "active", "/", "page", "Home"], "the pill's markup");
  eq($(".navigation-controls")?.firstElementChild?.className, "dfp-home-customize", "Customize leads the controls");
  const customize = $<HTMLButtonElement>(".dfp-home-customize")!;
  same(["type", "aria-haspopup", "aria-expanded", "aria-controls", "data-dfp-home-ui"].map((a) => customize.getAttribute(a)),
    ["button", "dialog", "false", "dfp-home-panel", ""], "the button's attributes");
  eq($(".dfp-home-customize__label", customize)?.textContent, "Customize", "labelled");
  eq(customize.getAttribute("title"), "Customize home", "an icon button, so the pointer gets its name too");

  console.log("── links and toggles ─────────────────────────────────────────────");
  const routedEvent = click(link102);
  same(routed, ["/t/experiments/102"], "a plain click routes in-app");
  check(routedEvent.defaultPrevented, "…and the document load is prevented");
  const modified = click(link102, { ctrlKey: true });
  eq(routed.length, 1, "a modified click is the browser's");
  check(!modified.defaultPrevented, "…untouched");
  click($(".dfp-home-tag", t102)!);
  eq(routed.at(-1), "/tag/datastore", "tags route too");
  const pillClick = click($(".dfp-home-pill a")!);
  check(pillClick.defaultPrevented && routed.length === 2, "Home on Home goes nowhere");
  press(toggle);
  eq(toggle.getAttribute("aria-expanded"), "true", "the pinned toggle opens");
  eq($(".dfp-home-pinned__list")?.hasAttribute("hidden"), false, "…its list");
  check(before.every((node, i) => feedRoot.children[i] === node), "in place, without a render");

  console.log("── filter, show more, errors ─────────────────────────────────────");
  const updatesChip = $<HTMLButtonElement>('.dfp-home-chip[data-category-id="45"]')!;
  press(updatesChip);
  eq(root()?.getAttribute("aria-busy"), "true", "a new filter with nothing cached is loading");
  check(!!$(".dfp-home-skeleton"), "…under its skeleton");
  await flush();
  check(urls().includes("/c/updates/45/l/latest.json"), "the filter asks for the category's latest");
  same($$(".dfp-home-chip").map((c) => c.getAttribute("aria-pressed")).slice(0, 2), ["false", "true"], "Updates pressed, All not");
  eq(focused.getAttribute("data-category-id"), "45", "focus stays on the chip across the render");
  check(focused.isConnected, "…on the live one");
  same($$(".dfp-home-topic").map((li) => li.getAttribute("data-topic-id")), ["120", "121"], "the category's topics");
  eq($(".dfp-home > [role=status]")?.textContent, "Showing Updates", "announced");
  eq(stored.homeFeedFilter, 45, "the filter is remembered");
  eq(settingsWrites, 1, "one write for it");
  const more = $<HTMLButtonElement>(".dfp-home-more__btn")!;
  press(more);
  const loadingMore = $<HTMLButtonElement>(".dfp-home-more__btn")!;
  eq(loadingMore.textContent, "Loading", "Show more says it is loading");
  eq(loadingMore.getAttribute("aria-disabled"), "true", "aria-disabled");
  eq(loadingMore.hasAttribute("disabled"), false, "never disabled, so focus stays");
  eq(focused, loadingMore, "focus moved to the replacement button");
  await flush();
  const failed = $(".dfp-home-more > .dfp-home-error")!;
  eq(failed.getAttribute("role"), "status", "a failed Show more is a status, not an alert");
  eq($(".dfp-home-error__text", failed)?.textContent, "Couldn't load more topics.", "in sentence case");
  eq($$(".dfp-home-topic").length, 2, "the list it had stays");
  eq(focused, $(".dfp-home-more button"), "focus is on Retry in its place");
  routes.set("/c/updates/45/l/latest.json?page=1", () => list([t(122, { category_id: 46 })]));
  press($(".dfp-home-more button")!);
  await flush();
  same($$(".dfp-home-topic").map((li) => li.getAttribute("data-topic-id")), ["120", "121", "122"], "Retry loads the page");
  eq($(".dfp-home > [role=status]")?.textContent, "1 more topic loaded", "and says so");
  eq($(".dfp-home-more"), null, "no more pages, no button");
  eq(focused.closest("[data-topic-id]")?.getAttribute("data-topic-id"), "122", "focus goes to the first new topic");

  // A fresh entry another account wrote in this tab before a logout's reload.
  session.set("dfp:home:latest:24", JSON.stringify({ at: Date.now(), who: "u999", data: JSON.stringify(list([t(997, { category_id: 25 })])) }));
  press($('.dfp-home-chip[data-category-id="24"]')!);
  await flush();
  const error = $(".dfp-home-error")!;
  eq(error.getAttribute("role"), "alert", "a failed first load is an alert");
  eq($('[data-topic-id="997"]'), null, "another account's cached list is never painted, even with the forum unreachable");
  eq($(".dfp-home-error__text", error)?.textContent, "Couldn't load the latest topics.", "calm words");
  eq(root()?.getAttribute("aria-busy"), "false", "not busy");
  routes.set("/c/help-and-feedback/24/l/latest.json", () => list([t(130, { category_id: 25 })]));
  press($(".dfp-home-error button")!);
  eq(focused, root()!.firstElementChild, "Retry gives way to the skeleton, and focus to the h1, not <body>");
  await flush();
  same($$(".dfp-home-topic").map((li) => li.getAttribute("data-topic-id")), ["130"], "Retry draws the list");
  check(focused === root()!.firstElementChild && focused.isConnected, "…with focus still on the h1");
  press($('.dfp-home-chip[data-category-id="65"]')!);
  await flush();
  eq($(".dfp-home-empty")?.textContent, "No topics in Platform Feedback yet.", "an empty category says so");

  const allCalls = calls.length;
  press($(".dfp-home-chip")!);
  eq(root()?.getAttribute("aria-busy"), "false", "back to All paints from the cache at once");
  const cachedNodes = [...root()!.children];
  await flush();
  eq(calls.length, allCalls + 1, "…then asks the forum again, quietly");
  check(cachedNodes.every((node, i) => root()!.children[i] === node), "the same answer re-renders nothing");
  press($(".dfp-home-more__btn")!);
  await flush();
  same($$(".dfp-home-group").at(-1)!.querySelectorAll(".dfp-home-topic").length, 3, "page 1 joins Older, its repeat of 102 dropped");
  eq($(".dfp-home > [role=status]")?.textContent, "2 more topics loaded", "counted");

  console.log("── settings re-render ────────────────────────────────────────────");
  push({ homeFeedExcerpts: false });
  await flush();
  eq($$(".dfp-home-topic__excerpt").length, 0, "excerpts off: no empty paragraphs either");
  press($('.dfp-home-chip[data-category-id="24"]')!);
  await flush();
  push({ homeHiddenCategories: [24] });
  await flush();
  eq($('.dfp-home-chip[data-category-id="24"]'), null, "a hidden category loses its chip");
  eq($(".dfp-home-chip[aria-pressed=true]")?.textContent, "All", "the shown filter was hidden: back to All");
  eq($('[data-topic-id="103"]'), null, "its subcategories' topics are gone");
  eq($(".dfp-home-pinned"), null, "and its pinned topic, so no pinned line");
  check(!!$('[data-topic-id="102"]'), "everything else stays");

  console.log("── leaving and coming back ───────────────────────────────────────");
  held.add("/c/platform-feedback/65/l/latest.json");
  session.delete("dfp:home:latest:65");
  press($('.dfp-home-chip[data-category-id="65"]')!);
  const inflight = calls.at(-1)!;
  eq(inflight.url, "/c/platform-feedback/65/l/latest.json", "a request in flight");
  const leftRoot = root();
  await go("/latest");
  eq(root(), null, "off \"/\" the root is gone on the observer's microtask");
  eq(stockList().previousElementSibling?.classList.contains("dfp-home"), false, "the forum's list is shown");
  check(!!leftRoot && !leftRoot.isConnected, "removed, not hidden");
  check(inflight.signal?.aborted === true, "the request in flight is aborted");
  await flush();
  eq($$("[data-dfp-home-ui]").length, 0, "pill and button go too");
  const offCalls = calls.length;
  document.body.append(document.createElement("div"));
  rerenderList();
  await flush();
  eq(calls.length, offCalls, "no request off \"/\"");
  held.clear();
  push({ homeHiddenCategories: [] });
  await flush();
  await go("/");
  eq(root()?.getAttribute("aria-busy"), "false", "back on \"/\": painted from memory in the same microtask");
  eq($(".dfp-home-chip[aria-pressed=true]")?.getAttribute("data-category-id"), "65", "with the remembered filter");
  await flush();
  const kept = root()!;
  $("#main-outlet")!.replaceChildren($(".list-controls")!, stockList());
  await microtasks();
  check(root() === kept, "Ember dropping the root: the same root is put back");
  eq(kept.nextElementSibling, stockList(), "in front of the list");
  const oldNav = $("#navigation-bar")!;
  const nav = document.createElement("ul");
  nav.id = "navigation-bar";
  nav.className = "nav nav-pills";
  nav.innerHTML = '<li><a href="/categories" class="active">Categories</a></li>';
  oldNav.replaceWith(nav);
  await flush();
  eq(nav.firstElementChild?.className, "dfp-home-pill", "a re-rendered nav row gets the pill back");

  console.log("── Hub ───────────────────────────────────────────────────────────");
  session.set("dfp:home:top:weekly", JSON.stringify({ at: Date.now() - 3 * 60_000, who: "user", data: JSON.stringify(list([t(999, { fancy_title: "Stale" })])) }));
  push({ homepage: "hub", homeFeedExcerpts: true });
  await microtasks();
  eq(root()?.className, "dfp-home dfp-home--hub", "the layout swaps in place");
  await flush();
  check(["/top.json?period=weekly", "/unread.json", "/c/updates/announcements/36/l/latest.json"].every((u) => urls().includes(u)), "each section asks for its own list");
  eq(urls().filter((u) => u === "/site.json").length, 1, "the tree is fetched once for the page");
  same($$(".dfp-home-section").map((s) => s.className), [
    "dfp-home-section dfp-home-section--announcements", "dfp-home-section dfp-home-section--continue",
    "dfp-home-section dfp-home-section--trending", "dfp-home-section dfp-home-section--browse",
  ], "sections in the default order");
  same(texts(".dfp-home-section__title"), ["Announcements", "Continue reading", "Trending this week", "Browse"], "headed by their labels");
  eq($(".dfp-home-section--trending")?.getAttribute("aria-labelledby"), "dfp-home-trending", "labelled by id");
  check(!texts(".dfp-home-row__link").includes("Stale"), "an expired cache entry is never painted");
  const trendError = $(".dfp-home-section--trending .dfp-home-error")!;
  eq(trendError.getAttribute("role"), "status", "one failed section is a status");
  eq($(".dfp-home-error__text", trendError)?.textContent, "Couldn't load trending topics.", "naming what failed");
  check(!!$(".dfp-home-section--trending .dfp-home-section__head"), "the section keeps its head");
  routes.set("/top.json?period=weekly", () => TOP);
  press($("button", trendError)!);
  eq(focused.id, "dfp-home-trending", "Retry hands focus to its section's heading");
  eq(focused.getAttribute("tabindex"), "-1", "…which takes it from script only");
  await flush();
  const trending = $(".dfp-home-section--trending ol.dfp-home-rows.dfp-home-rows--ranked")!;
  eq($$(".dfp-home-row", trending).length, 8, "Retry: eight trending rows");
  check(focused.id === "dfp-home-trending" && focused.isConnected, "focus stays on the live heading as the rows arrive");
  eq(session.has("dfp:home:unread"), false, "the reader's unread list never reaches sessionStorage");
  eq($(".dfp-home-section--trending .dfp-home-section__more")?.getAttribute("href"), "/top?period=weekly", "View all");
  const firstTrend = $(".dfp-home-row", trending)!;
  eq($(".dfp-home-row__link", firstTrend)?.getAttribute("href"), "/t/topic-140/140", "row link");
  same(texts(".dfp-home-row__meta > *", firstTrend), ["Announcements", "99 replies", "1.5k likes"], "category, replies, likes");
  same([...firstTrend.children].map((c) => c.className), ["dfp-home-row__body"], "…and no rank written: the counter draws it");

  const cards = $<HTMLUListElement>("ul.dfp-home-cards#dfp-home-cards")!;
  same($$(".dfp-home-card", cards).map((c) => $(".dfp-home-card__link", c)?.getAttribute("href")?.split("/").pop()),
    ["162", "160", "161", "163", "164", "165", "166", "167"], "eight newest announcements, newest first");
  const imgs = $$<HTMLImageElement>(".dfp-home-card__img", cards);
  same(imgs.map((i) => i.getAttribute("src")), [
    "https://devforum.roblox.com/uploads/default/original/x.png", "https://cdn.example.com/a.png", "https://cdn.example.com/y.png",
  ], "only same-origin and https thumbnails load");
  same(["alt", "loading", "decoding", "referrerpolicy"].map((a) => imgs[0]!.getAttribute(a)), ["", "lazy", "async", "no-referrer"], "lazy, async, no referrer");
  eq($$(".dfp-home-card__thumb--empty", cards).length, 5, "the rest get the quiet tile");
  const tile = $(".dfp-home-card__thumb--empty", cards)!;
  eq(tile.getAttribute("aria-hidden"), "true", "the tile is decoration");
  eq(tile.getAttribute("style"), "--category-badge-color:#e2231a", "in the category's colour");
  eq($(".dfp-home-card__mark", tile)?.textContent, "Announcements", "with its name");
  eq($$(".dfp-home-card__desc", cards).length, 5, "an empty excerpt leaves no description");
  same(texts(".dfp-home-card__source > *", $(".dfp-home-card", cards)!), ["3h", "2 replies"], "date, then replies");
  fire(imgs[0]!, "error");
  eq($$(".dfp-home-card__img", cards).length, 2, "a thumbnail that fails to load…");
  eq($(".dfp-home-card__thumb", cards)?.classList.contains("dfp-home-card__thumb--empty"), true, "…becomes the tile");
  eq($(".dfp-home-section--announcements .dfp-home-section__more")?.getAttribute("href"), "/c/updates/announcements/36", "View all announcements");
  eq($$(".dfp-home-nav-btn").length, 0, "every card fits: no carousel buttons");
  Object.defineProperties(cards, {
    scrollWidth: { configurable: true, value: 2100 }, clientWidth: { configurable: true, value: 1000 },
    scrollLeft: { configurable: true, writable: true, value: 0 },
  });
  const scrolled: unknown[] = [];
  (cards as unknown as { scrollBy: (o: unknown) => void }).scrollBy = (o) => scrolled.push(o);
  fire(cards, "scroll");
  const [prev, next] = $$(".dfp-home-section--announcements .dfp-home-nav-btn");
  same([prev?.getAttribute("aria-label"), next?.getAttribute("aria-label")], ["Previous announcements", "Next announcements"], "they come back when the row overflows");
  same([prev?.getAttribute("aria-disabled"), next?.getAttribute("aria-disabled")], ["true", null], "at the start, Previous is unavailable");
  eq(prev?.getAttribute("aria-controls"), "dfp-home-cards", "they control the row");
  press(prev!);
  eq(scrolled.length, 0, "an unavailable button does nothing");
  press(next!);
  same(scrolled, [{ left: 1000, behavior: "smooth" }], "Next pages by the row's width");
  (cards as unknown as { scrollLeft: number }).scrollLeft = 1100;
  fire(cards, "scroll");
  same([prev?.getAttribute("aria-disabled"), next?.getAttribute("aria-disabled")], [null, "true"], "at the end, Next is unavailable");

  const rows = $$(".dfp-home-section--continue .dfp-home-row");
  eq(rows.length, 5, "Continue reading: at most five");
  eq($(".dfp-home-row__link", rows[0]!)?.getAttribute("href"), "/t/topic-150/150/58", "to the first unread post");
  eq($(".dfp-home-count", rows[0]!)?.textContent, "12 unread replies", "with the count after the body");
  eq(rows[0]!.lastElementChild?.className, "dfp-home-count", "the count is the row's last child");
  same(texts(".dfp-home-row__meta > *", rows[0]!).length, 2, "category and time");
  check(!$$(".dfp-home-section--continue [href]").some((a) => a.getAttribute("href")?.includes("/153")), "a topic with nothing unread is not offered");
  const kategorie = rows[2]!;
  check(!!$(".dfp-home-lock", kategorie), "a restricted category keeps its lock in a row");

  const groups = $$(".dfp-home-browse__group");
  same(groups.map((g) => browseName(g)), ["Updates", "Help and Feedback", "Platform Feedback", "Kategorie auf Deutsch", "Bulletin Board", "<b>Bold</b> & co", "Off Topic"], "Browse: every top-level category");
  same($$(".dfp-home-browse__list a", groups[0]!).map((a) => [a.textContent, a.getAttribute("href")]),
    [["Announcements", "/c/updates/announcements/36"], ["Release Notes", "/c/updates/release-notes/46"]], "its subcategories, linked");
  eq($(".dfp-home-browse__list", groups[2]!), null, "no subcategories, no list");
  eq($(".dfp-home-browse__link", groups[0]!)?.getAttribute("style"), "--category-badge-color:#e2231a", "the heading carries the colour");
  check(!!$(".dfp-home-browse__link .dfp-home-lock", groups[3]!), "a restricted heading has its lock after the name");
  eq($(".dfp-home-browse__link .dfp-home-nowrap", groups[3]!)?.firstChild?.textContent, "Deutsch", "bound to the last word, so a wrap cannot strand it");
  check(!!$(".dfp-home-browse__link .dfp-home-nowrap > .dfp-home-lock", groups[3]!), "the lock is inside that unbreakable tail");
  check(!!$(".dfp-home-browse__link .dfp-home-nowrap > .dfp-home-sr", groups[3]!), "with its words for screen readers");
  eq($(".dfp-home-browse__link .dfp-home-nowrap", groups[0]!), null, "an open category's name is plain text");
  eq($(".dfp-home-all")?.getAttribute("href"), "/categories", "All categories");
  const routedBeforeAll = routed.length;
  const allClick = click($(".dfp-home-all")!);
  same(assigned, ["/categories"], "All categories is a document load: routed in-app, Discourse keeps the address at \"/\"");
  check(allClick.defaultPrevented && routed.length === routedBeforeAll, "…not a route");
  const tabClick = click($('#navigation-bar a[href="/categories"]')!);
  check(tabClick.defaultPrevented && assigned.at(-1) === "/categories" && assigned.length === 2, "the forum's own Categories tab, too");
  check(!click($("#navigation-bar a[href=\"/categories\"]")!, { metaKey: true }).defaultPrevented && assigned.length === 2, "a modified click is the browser's");
  await go("/categories");
  eq(root(), null, "/categories is the forum's own page");
  const logoClick = click($("header .title a")!);
  check(logoClick.defaultPrevented && assigned.at(-1) === "/", "its logo loads \"/\", where the Hub is drawn");
  await go("/");
  await flush();

  const hubRoot = root()!;
  const hubBefore = [...hubRoot.children];
  const hubCalls = calls.length;
  document.body.append(document.createElement("div"));
  await flush();
  check(hubBefore.every((node, i) => hubRoot.children[i] === node) && calls.length === hubCalls, "Hub's steady state: nothing rebuilt, nothing fetched");

  push({ homeHubSections: [{ id: "browse", visible: true }, { id: "trending", visible: true }, { id: "announcements", visible: true }, { id: "continue", visible: false }] });
  await flush();
  same($$(".dfp-home-section").map((s) => s.className.split("--")[1]), ["browse", "trending", "announcements"], "the reader's order, a hidden section left out");
  push({ homeHiddenCategories: [65, 45] });
  await flush();
  eq($(".dfp-home-section--announcements"), null, "Updates hidden: its announcements go with it");
  same($$(".dfp-home-browse__group").map((g) => browseName(g)), ["Help and Feedback", "Kategorie auf Deutsch", "Bulletin Board", "<b>Bold</b> & co", "Off Topic"], "hidden categories leave Browse");
  check($$(".dfp-home-section--trending .dfp-home-row .dfp-home-cat__name").every((n) => !["Platform Feedback", "Announcements"].includes(n.textContent!)), "and Trending");
  eq($$(".dfp-home-section--trending .dfp-home-row").length, 6, "what is left of the ten");
  push({ homeHiddenCategories: [], homeHubSections: [{ id: "announcements", visible: true }, { id: "continue", visible: true }, { id: "trending", visible: true }, { id: "browse", visible: true }] });
  await flush();

  console.log("── Customize panel ───────────────────────────────────────────────");
  const writesBeforePanel = settingsWrites;
  press($(".dfp-home-customize")!);
  const panel = $("body > .dfp-home-panel")!;
  check(!!panel, "the panel is appended to <body>");
  same(["id", "role", "aria-modal", "aria-labelledby", "data-dfp-home-ui"].map((a) => panel.getAttribute(a)),
    ["dfp-home-panel", "dialog", "false", "dfp-home-panel-title", ""], "a non-modal dialog");
  check(!!panel.style.getPropertyValue?.("--dfp-home-panel-top") || (panel.getAttribute("style") ?? "").includes("--dfp-home-panel-top"), "placed under its button");
  eq($(".dfp-home-customize")?.getAttribute("aria-expanded"), "true", "the button says it is open");
  eq($("#dfp-home-panel-title")?.textContent, "Customize home", "titled");
  eq((focused as HTMLInputElement).getAttribute?.("value"), "hub", "focus starts on the checked layout");
  same($$(".dfp-home-layout__name", panel).map((n) => n.textContent), ["Classic", "Compact", "Feed", "Hub"], "four layouts");
  same(texts(".dfp-home-layout__note", panel).length, 4, "each with its sentence");
  const catRows = () => $$<HTMLLIElement>('.dfp-home-order__item[data-category-id]', panel);
  same(catRows().map((r) => r.getAttribute("data-category-id")), ["45", "24", "65", "77", "63", "99", "200"], "every top-level category, forum order");
  const row = (id: string) => $(`.dfp-home-order__item[data-category-id="${id}"]`, panel)!;
  const btn = (id: string, label: string) => $<HTMLButtonElement>(`[aria-label="${label}"]`, row(id))!;
  eq(btn("45", "Move Updates up").getAttribute("aria-disabled"), "true", "the first row cannot move up");
  eq(btn("200", "Move Off Topic down").getAttribute("aria-disabled"), "true", "the last cannot move down");
  eq($(".dfp-home-order__name", row("45"))?.className, "dfp-home-order__name dfp-home-cat", "a category row is its dot and name");
  check(!!$(".dfp-home-lock", row("77")), "the restricted one shows its lock");
  eq($(".dfp-home-order__handle", row("45"))?.getAttribute("aria-hidden"), "true", "the handle is pointer-only");
  eq($(".dfp-home-link-btn", panel)?.getAttribute("aria-disabled"), "true", "nothing to reset");
  eq($("#dfp-home-panel-options")?.textContent, "Hub sections", "Hub's options are its sections");
  same($$(".dfp-home-order__item[data-section-id]", panel).map((r) => r.getAttribute("data-section-id")), ["announcements", "continue", "trending", "browse"], "in order");

  press(btn("45", "Move Updates up"));
  eq(settingsWrites, writesBeforePanel, "an unavailable arrow writes nothing");
  press(btn("45", "Move Updates down"));
  same(stored.homeCategoryOrder, [], "the write is in flight…");
  same(catRows().map((r) => r.getAttribute("data-category-id")).slice(0, 2), ["24", "45"], "…while the panel already shows it");
  eq(focused.getAttribute("aria-label"), "Move Updates down", "focus stays on the pressed arrow");
  check(focused.isConnected && row("45").contains(focused), "…in the moved row");
  eq($("[role=status]", panel)?.textContent, "Updates moved to position 2 of 7.", "announced");
  await flush();
  same(stored.homeCategoryOrder, [24, 45, 65, 77, 63, 99, 200], "the whole arrangement is stored");
  same($$(".dfp-home-browse__group").slice(0, 2).map((g) => browseName(g)), ["Help and Feedback", "Updates"], "the page behind follows");
  press(btn("45", "Move Updates up"));
  press(btn("45", "Move Updates up"));
  eq(focused.getAttribute("aria-disabled"), "true", "keyboard: back at the top, the arrow under focus is now unavailable");
  eq(row("45").previousElementSibling, null, "Updates first again");
  await flush();
  same(stored.homeCategoryOrder.slice(0, 2), [45, 24], "two quick moves both land");

  press(btn("65", "Show Platform Feedback on the homepage"));
  eq(btn("65", "Show Platform Feedback on the homepage").getAttribute("aria-checked"), "false", "the switch turns off");
  check(row("65").classList.contains("dfp-home-order__item--hidden"), "the row is dimmed, still listed");
  eq($("[role=status]", panel)?.textContent, "Platform Feedback hidden from the homepage.", "announced");
  await flush();
  same(stored.homeHiddenCategories, [65], "stored");
  check(!texts(".dfp-home-browse__link").includes("Platform Feedback"), "gone from Browse");
  const reset = $<HTMLButtonElement>("#dfp-home-reset-order", panel)!;
  eq(reset.getAttribute("aria-disabled"), null, "Reset is offered");
  same(texts(".dfp-home-panel__row-head .dfp-home-link-btn", panel), ["Show all", "Reset to forum order"], "with one hidden, Show all beside it");
  eq($("#dfp-home-show-all", panel)?.getAttribute("aria-label"), "Show all categories", "…named in full");
  press(reset);
  await flush();
  same([stored.homeCategoryOrder, stored.homeHiddenCategories], [[], [65]], "Reset clears the order and only the order");
  eq($("[role=status]", panel)?.textContent, "Categories reset to the forum's order.", "announced");
  eq($("#dfp-home-reset-order", panel)?.getAttribute("aria-disabled"), "true", "and is unavailable again, with a category still hidden");
  eq(focused, $("#dfp-home-reset-order", panel), "focus stays on it");
  press($("#dfp-home-show-all", panel)!);
  eq($("#dfp-home-show-all", panel), null, "Show all goes once nothing is hidden…");
  eq(focused, $("#dfp-home-reset-order", panel), "…and hands focus to Reset beside it");
  eq($("[role=status]", panel)?.textContent, "Every category is on the homepage again.", "announced");
  await flush();
  same(stored.homeHiddenCategories, [], "the hidden list is cleared");
  check(texts(".dfp-home-browse__link").includes("Platform Feedback"), "back in Browse");

  const sectionBtn = (label: string) => $<HTMLButtonElement>(`.dfp-home-order__item[data-section-id] [aria-label="${label}"]`, panel)!;
  press(sectionBtn("Move Browse up"));
  await flush();
  same(stored.homeHubSections.map((s) => s.id), ["announcements", "continue", "browse", "trending"], "a section moves");
  eq($("[role=status]", panel)?.textContent, "Browse moved to position 3 of 4.", "announced");
  same($$(".dfp-home-section").map((s) => s.className.split("--")[1]), ["announcements", "continue", "browse", "trending"], "the Hub follows");
  press(sectionBtn("Show Continue reading"));
  await flush();
  eq(stored.homeHubSections.find((s) => s.id === "continue")?.visible, false, "a section hides");
  eq($(".dfp-home-section--continue"), null, "and leaves the Hub");

  const handle = (id: string) => $(".dfp-home-order__handle", row(id))!;
  catRows().forEach((r, i) => { (r as unknown as { getBoundingClientRect: () => unknown }).getBoundingClientRect = () => ({ top: i * 40, height: 40, bottom: i * 40 + 40 }); });
  fire(handle("45"), "pointerdown", { button: 0, pointerId: 1, clientY: 20 });
  check(row("45").classList.contains("dfp-home-order__item--dragging"), "drag: the row lifts");
  fire(handle("45"), "pointermove", { clientY: 110 });
  same(catRows().map((r) => r.className.includes("drop") ? r.getAttribute("data-category-id") + ":" + r.className.split("--").pop() : "").filter(Boolean), ["77:drop-before"], "one row marks where it lands");
  fire(handle("45"), "pointermove", { clientY: 900 });
  same(catRows().filter((r) => r.className.includes("drop")).map((r) => r.className.split("--").pop()), ["drop-after"], "past the end: the last row, after");
  fire(handle("45"), "pointermove", { clientY: 110 });
  fire(handle("45"), "pointerup", { clientY: 110 });
  same(stored.homeCategoryOrder, [], "not yet stored…");
  same(catRows().map((r) => r.getAttribute("data-category-id")).slice(0, 3), ["24", "65", "45"], "dropped third");
  eq($$(".dfp-home-order__item--dragging, [class*=drop-]", panel).length, 0, "the drag states are cleared");
  await flush();
  same(stored.homeCategoryOrder.slice(0, 3), [24, 65, 45], "stored");
  catRows().forEach((r, i) => { (r as unknown as { getBoundingClientRect: () => unknown }).getBoundingClientRect = () => ({ top: i * 40, height: 40, bottom: i * 40 + 40 }); });
  const dragWrites = settingsWrites;
  fire(handle("24"), "pointerdown", { button: 0, pointerId: 1, clientY: 20 });
  fire(handle("24"), "pointermove", { clientY: 250 });
  fire(document, "keydown", { key: "Escape" });
  eq($$(".dfp-home-order__item--dragging, [class*=drop-]", panel).length, 0, "Escape cancels a drag");
  check(panel.isConnected, "…without closing the panel");
  fire(handle("24"), "pointerup", { clientY: 250 });
  await flush();
  eq(settingsWrites, dragWrites, "and nothing is written");

  const feedRadio = $<HTMLInputElement>('.dfp-home-layout__input[value="feed"]', panel)!;
  focused = feedRadio;
  (feedRadio as unknown as { checked: boolean }).checked = true;
  fire(feedRadio, "change");
  eq(root()?.className, "dfp-home dfp-home--feed", "the layout radio switches the page live");
  eq($("[role=status]", panel)?.textContent, "Layout: Feed.", "announced");
  eq(focused.getAttribute("value"), "feed", "focus stays on the chosen radio");
  check(focused.isConnected, "…the live one");
  eq($("#dfp-home-panel-options")?.textContent, "Feed options", "the panel shows Feed's options");
  const option = $<HTMLButtonElement>(".dfp-home-option", panel)!;
  same([option.getAttribute("role"), option.getAttribute("aria-checked")], ["switch", "true"], "Show excerpts, on");
  press(option);
  await flush();
  eq(stored.homepage, "feed", "stored layout");
  eq(stored.homeFeedExcerpts, false, "excerpts off");
  eq($$(".dfp-home-topic__excerpt").length, 0, "applied");
  fire(document, "keydown", { key: "Escape" });
  eq($(".dfp-home-panel"), null, "Escape closes");
  eq(focused, $(".dfp-home-customize"), "and focus returns to the button");
  eq($(".dfp-home-customize")?.getAttribute("aria-expanded"), "false", "which says so");
  press($(".dfp-home-customize")!);
  fire($(".dfp-home-panel")!, "pointerdown");
  check(!!$(".dfp-home-panel"), "a press inside keeps it");
  fire(document.body, "pointerdown");
  eq($(".dfp-home-panel"), null, "a press outside closes it");

  console.log("── Compact, Classic, disabled ────────────────────────────────────");
  const compactCalls = calls.length;
  push({ homepage: "compact" });
  await flush();
  eq(root(), null, "Compact draws no root");
  check(!!$(".dfp-home-pill"), "but keeps the Home pill");
  push({ homepage: "classic" });
  await flush();
  eq($(".dfp-home-pill"), null, "Classic: no pill");
  check(!click($('#navigation-bar a[href="/categories"]')!).defaultPrevented && assigned.length === 3, "Classic: the Categories tab is Discourse's to route");
  check(!!$(".dfp-home-customize"), "the Customize button is there on every layout");
  eq(calls.length, compactCalls, "neither fetches anything");
  press($(".dfp-home-customize")!);
  eq($(".dfp-home-panel #dfp-home-panel-options"), null, "Classic has no options section");
  same($$('.dfp-home-panel .dfp-home-order__item[data-category-id]').length, 7, "but its categories can be arranged");
  push({ enabled: false });
  await flush();
  eq($$("[data-dfp-home-ui]").length, 0, "disabled: every DFP node is gone, the panel too");
  push({ enabled: true, homepage: "hub" });
  await flush();
  $("#toggle-current-user")!.parentElement!.remove();
  await go("/latest");
  await go("/");
  await flush();
  eq($(".dfp-home-section--continue"), null, "signed out: no Continue reading");
  check(!!$(".dfp-home-section--trending"), "the rest of the Hub stands");
} finally {
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
}

console.log("");
if (fail > 0) {
  console.log(`${fail} FAILED, ${pass} passed`);
  process.exit(1);
}
console.log(`ALL PASS (${pass} checks: homepage payloads, Feed, Hub, the Home pill and the Customize panel)`);
