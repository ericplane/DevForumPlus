import { parseHTML } from "linkedom";
import {
  DEFAULT_SETTINGS,
  HOMEPAGES,
  HUB_SECTIONS,
  MAX_HOME_CATEGORIES,
  MODULE_IDS,
  isCategoryId,
  normalizeSettings,
} from "../../src/core/settings-schema";
import {
  HOMEPAGE_INFO,
  HUB_SECTION_LABEL,
  applyCategoryOrder,
  categoryHidden,
  defaultHubSections,
  feedFilterFor,
  homeCategoryList,
  moveCategory,
  moveHubSection,
  placeCategory,
  setCategoryHidden,
  setHubSectionVisible,
  visibleCategories,
  visibleHubSections,
} from "../../src/core/homepage";
import { attrsFor, stampRoot } from "../../src/core/root-attrs";
import { readBootSnapshot, writeBootSnapshot } from "../../src/core/boot-snapshot";
import { getSettings, setSettings } from "../../src/core/settings";
import { commandMatches, homepageCommands } from "../../src/isolated/command-palette";

/** The homepage settings: normalization, the shared list operations, and the
 * layout's <html> stamp, boot snapshot and palette commands. */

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

console.log("── defaults ──────────────────────────────────────────────────────");
const fresh = normalizeSettings({});
eq(fresh.homepage, "classic", "Classic is the default layout");
eq(DEFAULT_SETTINGS.homepage, "classic", "…in DEFAULT_SETTINGS too");
same(fresh.homeCategoryOrder, [], "no order: the forum's");
same(fresh.homeHiddenCategories, [], "nothing hidden");
same(fresh.homeHubSections.map((s) => `${s.id}:${s.visible}`), HUB_SECTIONS.map((id) => `${id}:true`), "every Hub section, default order, shown");
eq(fresh.homeFeedExcerpts, true, "Feed excerpts on");
eq(fresh.homeFeedFilter, null, "no Feed filter");
eq(fresh.homeCompactSubcategories, true, "Compact subcategories on");
same(normalizeSettings(DEFAULT_SETTINGS), fresh, "DEFAULT_SETTINGS is its own normal form");
same(normalizeSettings(normalizeSettings({ homepage: "hub", homeCategoryOrder: [5, 2], homeHubSections: [{ id: "browse", visible: false }] })),
  normalizeSettings({ homepage: "hub", homeCategoryOrder: [5, 2], homeHubSections: [{ id: "browse", visible: false }] }),
  "normalizing twice changes nothing, as a re-read does");
check(fresh.homeCategoryOrder !== normalizeSettings({}).homeCategoryOrder, "each read gets its own order array");
check(fresh.homeHubSections !== DEFAULT_SETTINGS.homeHubSections, "and its own section list, never the default's");
(fresh.homeCategoryOrder as number[]).push(9);
eq(DEFAULT_SETTINGS.homeCategoryOrder.length, 0, "mutating a read does not reach the defaults");
eq(MODULE_IDS.includes("home-categories"), true, "the MAIN-world module has its own id");

console.log("── homepage: an enum like the others ─────────────────────────────");
for (const h of HOMEPAGES) eq(normalizeSettings({ homepage: h }).homepage, h, `"${h}" survives`);
eq(normalizeSettings({ homepage: "Feed" }).homepage, "classic", "a label-cased value falls back");
eq(normalizeSettings({ homepage: "magazine" }).homepage, "classic", "an unknown layout falls back");
eq(normalizeSettings({ homepage: 2 }).homepage, "classic", "a number falls back");
eq(normalizeSettings({ homepage: null }).homepage, "classic", "null falls back");

console.log("── category id lists ─────────────────────────────────────────────");
for (const key of ["homeCategoryOrder", "homeHiddenCategories"] as const) {
  same(normalizeSettings({ [key]: [7, 3, 7, 5, 3] })[key], [7, 3, 5], `${key}: a repeat keeps its first place`);
  same(normalizeSettings({ [key]: [4, "4", 0, -2, 1.5, NaN, Infinity, null, {}, [6], 2 ** 53, 9] })[key], [4, 9],
    `${key}: only positive safe integers are ids`);
  for (const bad of [null, undefined, "1,2", 3, { 0: 1 }, true]) {
    same(normalizeSettings({ [key]: bad })[key], [], `${key}: ${JSON.stringify(bad) ?? "undefined"} is not a list`);
  }
  const many = Array.from({ length: MAX_HOME_CATEGORIES + 20 }, (_, i) => i + 1);
  const capped = normalizeSettings({ [key]: many })[key];
  eq(capped.length, MAX_HOME_CATEGORIES, `${key}: capped at ${MAX_HOME_CATEGORIES}`);
  eq(capped[capped.length - 1], MAX_HOME_CATEGORIES, `${key}: the first ${MAX_HOME_CATEGORIES} are the ones kept`);
  const dupes = [...Array(MAX_HOME_CATEGORIES).fill(1), 2];
  same(normalizeSettings({ [key]: dupes })[key], [1, 2], `${key}: repeats do not use up the cap`);
}
eq(isCategoryId(36), true, "isCategoryId: the Announcements id");
eq(isCategoryId(0), false, "isCategoryId: zero is not an id");

console.log("── Hub sections ──────────────────────────────────────────────────");
const hub = (raw: unknown) => normalizeSettings({ homeHubSections: raw }).homeHubSections.map((s) => `${s.id}${s.visible ? "" : "(hidden)"}`).join(" ");
eq(hub([{ id: "browse", visible: true }, { id: "trending", visible: false }, { id: "announcements", visible: true }, { id: "continue", visible: true }]),
  "browse trending(hidden) announcements continue", "a full list keeps its order and visibility");
eq(hub([{ id: "trending", visible: false }]), "trending(hidden) announcements continue browse", "missing sections follow, shown, in default order");
eq(hub([{ id: "trending" }, { id: "browse", visible: "no" }]), "trending browse announcements continue", "a missing or non-boolean visibility reads as shown");
eq(hub([{ id: "podcasts", visible: true }, { id: "browse", visible: false }]), "browse(hidden) announcements continue trending", "an unknown section id is dropped");
eq(hub([{ id: "browse", visible: false }, { id: "browse", visible: true }]), "browse(hidden) announcements continue trending", "a repeated section keeps its first entry");
eq(hub(["browse", null, 4, { visible: false }]), "announcements continue trending browse", "entries that are not {id, visible} are dropped");
for (const bad of [null, "browse", { browse: true }, 3]) {
  eq(hub(bad), "announcements continue trending browse", `${JSON.stringify(bad)} is not a section list`);
}
const extra = normalizeSettings({ homeHubSections: [{ id: "browse", visible: false, extra: 1 }] }).homeHubSections[0]!;
eq("extra" in extra, false, "unknown keys on a section are not kept");

console.log("── Feed and Compact options ──────────────────────────────────────");
eq(normalizeSettings({ homeFeedExcerpts: false }).homeFeedExcerpts, false, "excerpts can be switched off");
eq(normalizeSettings({ homeFeedExcerpts: "false" }).homeFeedExcerpts, true, "a string is not a boolean: default");
eq(normalizeSettings({ homeCompactSubcategories: false }).homeCompactSubcategories, false, "subcategories can be switched off");
eq(normalizeSettings({ homeCompactSubcategories: 0 }).homeCompactSubcategories, true, "0 is not false: default");
eq(normalizeSettings({ homeFeedFilter: 55 }).homeFeedFilter, 55, "a category id is a filter");
for (const bad of ["55", 0, -1, 5.5, NaN, Infinity, [55], { id: 55 }, true]) {
  eq(normalizeSettings({ homeFeedFilter: bad }).homeFeedFilter, null, `filter ${JSON.stringify(bad)} reads as all categories`);
}

console.log("── saving: arrays replace, and are normalized on the way in ───────");
let stored: unknown = { homeCategoryOrder: [1, 2], homeHiddenCategories: [9] };
(globalThis as Record<string, unknown>).chrome = { storage: { sync: {
  async get() { return { settings: stored }; },
  async set(value: { settings: unknown }) { stored = structuredClone(value.settings); },
} } };
await setSettings({ homeCategoryOrder: [3, 3, 1] });
let saved = await getSettings();
same(saved.homeCategoryOrder, [3, 1], "a patch replaces the order and is deduplicated on write");
same(saved.homeHiddenCategories, [9], "an untouched list keeps its value");
await setSettings({ homeHubSections: setHubSectionVisible(saved.homeHubSections, "continue", false), homepage: "hub" });
saved = await getSettings();
eq(saved.homepage, "hub", "the layout saves");
eq(saved.homeHubSections.find((s) => s.id === "continue")?.visible, false, "a section's visibility saves");
await setSettings({ homeCategoryOrder: [] });
same((await getSettings()).homeCategoryOrder, [], "Reset category order is an empty list");

console.log("── applyCategoryOrder ────────────────────────────────────────────");
const forumIds = [10, 20, 30, 40];
same(applyCategoryOrder(forumIds, []), forumIds, "no order: the forum's");
same(applyCategoryOrder(forumIds, [30, 10]), [30, 10, 20, 40], "placed first, the rest after in forum order");
same(applyCategoryOrder(forumIds, [99, 30]), [30, 10, 20, 40], "a stale id in the order is skipped");
same(applyCategoryOrder([...forumIds, 50], [40, 30, 20, 10]), [40, 30, 20, 10, 50], "a category created later lands after every placed one");
same(applyCategoryOrder(forumIds, [30, 10, 30]), [30, 10, 20, 40], "a repeat in the order keeps its first rank");
const rows = forumIds.map((id) => ({ id, name: `c${id}` }));
const sorted = applyCategoryOrder(rows, [20]);
same(sorted.map((r) => r.id), [20, 10, 30, 40], "objects with ids sort the same way");
check(sorted[0] === rows[1], "and come back as the same objects");
same(forumIds, [10, 20, 30, 40], "the input is not mutated");
check(applyCategoryOrder(forumIds, []) !== forumIds, "a new array even when nothing moves");

console.log("── visibleCategories / homeCategoryList ──────────────────────────");
same(visibleCategories(forumIds, [20, 99]), [10, 30, 40], "hidden ones leave, unknown hidden ids are harmless");
same(visibleCategories(rows, []).map((r) => r.id), forumIds, "nothing hidden: everything");
same(homeCategoryList(forumIds, { homeCategoryOrder: [40, 20], homeHiddenCategories: [20] }), [40, 10, 30], "order then hiding");

console.log("── categoryHidden: walks up to the hidden parent ─────────────────");
const parents: Record<number, number | undefined> = { 55: 10, 56: 55, 10: undefined, 77: 78, 78: 77 };
const parentOf = (id: number) => parents[id];
eq(categoryHidden(10, [10], parentOf), true, "the hidden category itself");
eq(categoryHidden(55, [10], parentOf), true, "a subcategory of a hidden one");
eq(categoryHidden(56, [10], parentOf), true, "a sub-subcategory");
eq(categoryHidden(55, [20], parentOf), false, "under a shown parent");
eq(categoryHidden(55, [10]), false, "without parentOf only the id itself counts");
eq(categoryHidden(77, [5], parentOf), false, "a parent cycle in bad data ends the walk");
eq(categoryHidden(undefined, [10], parentOf), false, "a topic with no category");
eq(categoryHidden(55, [], parentOf), false, "nothing hidden");

console.log("── moveCategory / placeCategory ──────────────────────────────────");
same(moveCategory(forumIds, [], 30, -1), [10, 30, 20, 40], "Move up from the forum order pins the whole list");
same(moveCategory(forumIds, [30, 10], 10, 1), [30, 20, 10, 40], "Move down within a saved order");
const order = [30, 10];
check(moveCategory(forumIds, order, 30, -1) === order, "moving the first one up returns the order unchanged");
check(moveCategory(forumIds, order, 40, 1) === order, "moving the last one down returns it unchanged");
check(moveCategory(forumIds, order, 99, 1) === order, "an unknown id returns it unchanged");
same(placeCategory(forumIds, [], 40, 0), [40, 10, 20, 30], "a drag to the top");
same(placeCategory(forumIds, [], 10, 3), [20, 30, 40, 10], "a drag to the bottom");
check(placeCategory(forumIds, order, 30, 0) === order, "a drop where it already is changes nothing");
check(placeCategory(forumIds, order, 30, 9) === order, "a drop past the end changes nothing");
same(moveCategory([...forumIds, 50], [40, 30, 20, 10], 50, -1), [40, 30, 20, 50, 10], "a new category can be moved like any other");
same(moveCategory(forumIds, [20], 20, 1), [10, 20, 30, 40], "moving one back to its forum place stores the whole list, not an empty order");
// 77 and 88 are categories another account placed and this session cannot read.
same(moveCategory(forumIds, [77, 30, 10, 88], 40, -1), [77, 30, 10, 88, 40, 20], "ids this session cannot see keep their places");
same(placeCategory(forumIds, [77, 30, 10], 20, 0), [77, 20, 30, 10, 40], "…through a drag too, the unseen one still first");

console.log("── setCategoryHidden ─────────────────────────────────────────────");
same(setCategoryHidden([], 20, true), [20], "hide one");
same(setCategoryHidden([20], 20, true), [20], "hiding twice keeps one entry");
same(setCategoryHidden([20, 30], 20, false), [30], "show one again");
same(setCategoryHidden([99, 30], 20, true), [99, 30, 20], "an id this session does not list stays hidden: another account may read it");

console.log("── Hub sections helpers ──────────────────────────────────────────");
const sections = defaultHubSections();
same(visibleHubSections(sections), [...HUB_SECTIONS], "all shown by default");
const noTrend = setHubSectionVisible(sections, "trending", false);
same(visibleHubSections(noTrend), ["announcements", "continue", "browse"], "a hidden section is not drawn");
eq(sections[2]!.visible, true, "the input is not mutated");
same(moveHubSection(sections, "browse", -1).map((s) => s.id), ["announcements", "continue", "browse", "trending"], "move a section up");
check(moveHubSection(sections, "announcements", -1) === sections, "the first cannot move up");
check(moveHubSection(sections, "browse", 1) === sections, "the last cannot move down");
same(normalizeSettings({ homeHubSections: moveHubSection(noTrend, "trending", 1) }).homeHubSections, moveHubSection(noTrend, "trending", 1),
  "what the helpers produce is already normal");

console.log("── feedFilterFor ─────────────────────────────────────────────────");
eq(feedFilterFor({ homeFeedFilter: 20, homeHiddenCategories: [] }, forumIds), 20, "a listed category is the filter");
eq(feedFilterFor({ homeFeedFilter: 99, homeHiddenCategories: [] }, forumIds), null, "a category no longer listed: all");
eq(feedFilterFor({ homeFeedFilter: 20, homeHiddenCategories: [20] }, forumIds), null, "a category since hidden: all");
eq(feedFilterFor({ homeFeedFilter: null, homeHiddenCategories: [] }, forumIds), null, "no filter: all");

console.log("── wording ───────────────────────────────────────────────────────");
for (const h of HOMEPAGES) {
  const { label, note } = HOMEPAGE_INFO[h];
  check(label.length > 0 && label[0] === label[0]!.toUpperCase() && label.slice(1) === label.slice(1).toLowerCase(), `${h}: "${label}" is one sentence-case word`);
  check(note.endsWith(".") && note.length <= 100, `${h}: one sentence of at most 100 characters (${note.length})`);
}
for (const id of HUB_SECTIONS) {
  const l = HUB_SECTION_LABEL[id];
  check(l === l[0] + l.slice(1).toLowerCase(), `"${l}" is sentence case`);
}

console.log("── the <html> stamp ──────────────────────────────────────────────");
eq(attrsFor(normalizeSettings({ homepage: "compact" }))?.["data-dfp-home"], "compact", "attrsFor carries the layout");
eq(attrsFor(normalizeSettings({}))?.["data-dfp-home"], "classic", "classic is stamped too, so CSS can tell it from no DFP at all");
eq(attrsFor(normalizeSettings({ homepage: "feed", theme: "off" }))?.["data-dfp-home"], "feed", "theme off still stamps it, like density");
eq(attrsFor(normalizeSettings({ enabled: false, homepage: "hub" })), null, "disabled: nothing to stamp");
const { document } = parseHTML("<!doctype html><html><body></body></html>");
(globalThis as Record<string, unknown>).document = document;
stampRoot(attrsFor(normalizeSettings({ homepage: "hub" })));
eq(document.documentElement.getAttribute("data-dfp-home"), "hub", "stampRoot writes it on <html>");
stampRoot(attrsFor(normalizeSettings({ homepage: "compact" })));
eq(document.documentElement.getAttribute("data-dfp-home"), "compact", "and follows a change");
stampRoot(attrsFor(normalizeSettings({ enabled: false })));
eq(document.documentElement.hasAttribute("data-dfp-home"), false, "switching DFP off removes it");
eq(document.documentElement.hasAttribute("data-dfp"), false, "with the rest of the stamp");

console.log("── the boot snapshot ─────────────────────────────────────────────");
const local = new Map<string, string>();
(globalThis as Record<string, unknown>).localStorage = {
  getItem: (k: string) => local.get(k) ?? null,
  setItem: (k: string, v: string) => void local.set(k, v),
};
writeBootSnapshot(normalizeSettings({ homepage: "compact", homeCategoryOrder: [3, 1] }));
eq(readBootSnapshot().homepage, "compact", "the layout survives to the next document_start");
same(JSON.parse(local.get("dfp:boot") ?? "{}").homeCategoryOrder, undefined, "the category order is not paint-affecting and stays out");
local.set("dfp:boot", JSON.stringify({ homepage: "carousel" }));
eq(readBootSnapshot().homepage, "classic", "a snapshot from a newer build falls back");

console.log("── the palette's commands ────────────────────────────────────────");
const cmds = homepageCommands("feed");
same(cmds.map((c) => c.title), ["Homepage: Classic", "Homepage: Compact", "Homepage: Feed", "Homepage: Hub"], "one per layout, in the schema's order");
same(cmds.filter((c) => c.current).map((c) => c.title), ["Homepage: Feed"], "the current layout is marked, and only it");
eq(cmds[3]!.patch.homepage, "hub", "each row writes its own layout");
eq(cmds[1]!.sub, HOMEPAGE_INFO.compact.note, "the subtitle is the shared sentence");
eq(homepageCommands(undefined).some((c) => c.current), false, "before settings load nothing is marked");
check(commandMatches("Homepage: Hub", "hub"), "\"hub\" finds Hub");
check(commandMatches("Homepage: Feed", "home"), "\"home\" finds the group");
check(commandMatches("Homepage: Compact", "compact"), "\"compact\" finds Compact (beside Density: compact)");

console.log("");
if (fail > 0) {
  console.log(`FAILED: ${fail} of ${pass + fail} checks`);
  process.exit(1);
}
console.log(`ALL PASS (${pass}/${pass} checks)`);
