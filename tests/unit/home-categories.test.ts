import {
  categoryListOf,
  categoryPrefs,
  forumOrder,
  homeCategories,
  isCategoriesPath,
  syncList,
} from "../../src/discourse/modules/home-categories";
import { DEFAULT_SETTINGS, normalizeSettings, type DfpSettings } from "../../src/core/settings-schema";
import type { PluginApi } from "../../src/discourse/types";

/** The Classic/Compact category order: the pure fold and the installed module.
 * Every `setObjects` re-renders the category table, so the steady state must make none. */

let pass = 0;
let fail = 0;
const check = (ok: boolean, label: string) => {
  ok ? pass++ : fail++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${label}`);
};
const eq = (got: unknown, want: unknown, label: string) =>
  check(got === want, `${label}  →  ${JSON.stringify(got)}`);

const cat = (id: number) => ({ id, name: `c${id}` });
type Cat = ReturnType<typeof cat>;
const ids = (list: readonly { id: number }[] | null | undefined) => list?.map((c) => c.id).join(" ") ?? null;
const prefs = (order: number[], hidden: number[] = []) => ({ homeCategoryOrder: order, homeHiddenCategories: hidden });
const settingsWith = (over: Record<string, unknown>): DfpSettings => normalizeSettings({ ...DEFAULT_SETTINGS, ...over });

console.log("── isCategoriesPath ──────────────────────────────────────────────");
check(isCategoriesPath("/"), "the homepage");
check(isCategoriesPath("/categories"), "/categories, the same route");
check(isCategoriesPath("/categories/"), "…with a trailing slash");
check(!isCategoriesPath("/latest"), "not /latest");
check(!isCategoriesPath("/c/help-and-feedback/scripting-support/55"), "not a category page");
check(!isCategoriesPath("/c/updates/36/categories"), "not a parent category's subcategory list");

console.log("── categoryPrefs: when the stock list is touched at all ──────────");
eq(categoryPrefs(DEFAULT_SETTINGS), null, "nothing customised: hands off");
check(categoryPrefs(settingsWith({ homeCategoryOrder: [3] })) !== null, "an order on Classic applies");
check(categoryPrefs(settingsWith({ homepage: "compact", homeHiddenCategories: [3] })) !== null, "hiding on Compact applies");
eq(categoryPrefs(settingsWith({ homepage: "feed", homeCategoryOrder: [3] })), null, "Feed draws its own page: the stock list stays the forum's");
eq(categoryPrefs(settingsWith({ homepage: "hub", homeHiddenCategories: [3] })), null, "so does Hub");
eq(categoryPrefs(settingsWith({ enabled: false, homeCategoryOrder: [3] })), null, "DFP switched off: hands off");

console.log("── syncList: one pass ────────────────────────────────────────────");
const forum = [cat(1), cat(2), cat(3), cat(4)];
let pass1 = syncList(forum, undefined, prefs([3, 1]));
eq(ids(pass1.write), "3 1 2 4", "the reader's order first, the rest in the forum's");
eq(pass1.memory.written.join(" "), "3 1 2 4", "and that is what is remembered as written");
eq(ids(pass1.memory.forum), "1 2 3 4", "with the forum's own order beside it");
eq(ids(forum), "1 2 3 4", "the input is not mutated");
const steady = syncList(pass1.write!, pass1.memory, prefs([3, 1]));
eq(steady.write, null, "already in order: nothing to write");
eq(syncList(forum, undefined, null).write, null, "no preferences and nothing remembered: nothing to write");
eq(syncList(forum, undefined, prefs([1, 2, 3, 4])).write, null, "an order equal to the forum's writes nothing");

const hidden = syncList(forum, undefined, prefs([], [2, 4]));
eq(ids(hidden.write), "1 3", "hidden categories leave the list");
eq(ids(hidden.memory.forum), "1 2 3 4", "but stay in the remembered forum order");
const shownAgain = syncList(hidden.write!, hidden.memory, prefs([], [4]));
eq(ids(shownAgain.write), "1 2 3", "showing one again puts it back in its forum place");
const restored = syncList(hidden.write!, hidden.memory, null);
eq(ids(restored.write), "1 2 3 4", "dropping every preference restores the forum's list");
check(restored.write![1] === forum[1], "with the same model objects Discourse gave");
const all = syncList(forum, undefined, prefs([], [1, 2, 3, 4]));
eq(ids(all.write), "", "hiding every category empties the list");
eq(ids(syncList([], all.memory, prefs([], [1, 2, 3]))!.write), "4", "and one can come back from empty");

console.log("── forumOrder: reading the list against the last write ────────────");
const memo = { forum: [cat(1), cat(2), cat(3)], written: [3, 1] };
eq(ids(forumOrder([cat(3), cat(1)], memo)), "1 2 3", "unchanged since the write: the remembered order, hidden ones included");
eq(ids(forumOrder([cat(3), cat(1), cat(5)], memo)), "1 2 3 5", "rows appended after it (lazy-load): remembered order plus the new rows");
eq(ids(forumOrder([cat(3), cat(1), cat(2)], memo)), "1 2 3", "an appended row that was already known is not doubled");
eq(ids(forumOrder([cat(1), cat(2), cat(3)], memo)), "1 2 3", "replaced contents (a re-fetch): what Discourse holds is the forum order");
eq(ids(forumOrder([cat(2), cat(1)], memo)), "2 1", "…even when it is shorter or reordered");
const fresh3 = { id: 3, name: "renamed" };
check(forumOrder([fresh3, cat(1)], memo)[2] === fresh3, "the list's own objects win over remembered ones");
eq(ids(forumOrder([cat(9)], undefined)), "9", "nothing remembered: the list as it is");

console.log("── categoryListOf: the model shapes it accepts ───────────────────");
const native = Object.assign([cat(1), cat(2)], { setObjects() {} });
check(categoryListOf({ categories: native })?.list === native, "model.categories, a native array with Ember's setObjects");
const proxy = { setObjects() {}, toArray: () => [cat(1)] };
eq(ids(categoryListOf(proxy)?.items), "1", "the model itself when it is an ArrayProxy (toArray)");
check(categoryListOf({ categories: native, setObjects() {}, toArray: () => [] })?.list === native, "model.categories is preferred over the model");
eq(categoryListOf({ categories: [cat(1)] }), null, "no setObjects: not an array this can write");
eq(categoryListOf({ categories: Object.assign([cat(1), { name: "no id" }], { setObjects() {} }) }), null, "a row without an id: the shape changed, touch nothing");
eq(categoryListOf({ categories: Object.assign([{ id: "7" }], { setObjects() {} }) }), null, "a string id is not a category id");
eq(categoryListOf(undefined), null, "no model yet");
eq(categoryListOf(null), null, "a null model");

console.log("── categoryListOf: Discourse 2026's CategoryList ──────────────────");
{
  /* The model's rows are `content`; every other way in logs a deprecation. */
  const shimReads: string[] = [];
  const content = Object.assign([cat(1), cat(2), cat(3)], {
    setObjects() {
      shimReads.push("setObjects");
    },
  });
  const model = Object.assign([] as unknown[], { content });
  // Defined, not assigned: Object.assign would read the getter itself.
  Object.defineProperty(model, "categories", {
    get() {
      shimReads.push("categories");
      return content;
    },
  });
  const found = categoryListOf(model);
  check(found?.list === content, "the rows are model.content, the array Discourse renders from");
  eq(ids(found?.items as Cat[]), "1 2 3", "read as they are");
  found!.write([content[2]!, content[0]!]);
  eq(ids(content), "3 1", "the write replaces the contents in place");
  eq(shimReads.join(" "), "", "with a native splice: neither `categories` nor `setObjects` is touched, so nothing is logged");

  const bad = Object.assign([] as unknown[], { content: [cat(1), { name: "no id" }] });
  eq(categoryListOf(bad), null, "a row without an id: the shape changed, touch nothing");

  /* An ArrayProxy's `content` is unwatched, so a proxy is written through its setObjects. */
  let proxied = 0;
  const arrayProxy = { content: [cat(1), cat(2)], toArray: () => [cat(1), cat(2)], setObjects() { proxied++; } };
  categoryListOf(arrayProxy)!.write([cat(2), cat(1)]);
  eq(proxied, 1, "an older ArrayProxy model keeps its own write");
}

// ── The installed module ────────────────────────────────────────────────────

let domCallback: MutationCallback | undefined;
const frames: FrameRequestCallback[] = [];
class ControlledObserver {
  constructor(callback: MutationCallback) {
    domCallback = callback;
  }
  observe() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}
const location = { pathname: "/" };
Object.assign(globalThis, {
  MutationObserver: ControlledObserver,
  requestAnimationFrame: (callback: FrameRequestCallback) => frames.push(callback),
  location,
  document: { documentElement: {} },
});

/** A DOM batch with rows added, flushed the way dom-watch flushes it. */
const rowsAdded = () => {
  domCallback?.([{ addedNodes: [{}] } as unknown as MutationRecord], {} as MutationObserver);
  for (const frame of frames.splice(0)) frame(0);
};
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

type Writable = Cat[] & { setObjects: (next: Cat[]) => void };
let writes = 0;
/** An Ember array: setObjects replaces the contents in place and is counted. */
const emberArray = (list: Cat[]): Writable =>
  Object.assign([...list], {
    setObjects(this: Cat[], next: Cat[]) {
      writes++;
      this.splice(0, this.length, ...next);
    },
  });

const router = { currentRouteName: "discovery.categories" };
const controller: { model: unknown } = { model: { categories: emberArray([cat(1), cat(2), cat(3)]) } };
let controllerLookups = 0;
let throwOnLookup = false;
const container = {
  lookup(key: string) {
    if (key === "service:router") return router;
    if (key === "controller:discovery/categories") {
      controllerLookups++;
      if (throwOnLookup) throw new Error("model shape changed");
      return controller;
    }
    return undefined;
  },
};
const pageChange: (() => void)[] = [];
const settingsChange: ((s: DfpSettings) => void)[] = [];
const api = { container, onPageChange: (fn: () => void) => pageChange.push(fn) } as unknown as PluginApi;
const list = () => (controller.model as { categories: Writable }).categories;

let current = settingsWith({ homeCategoryOrder: [3, 1] });
const push = (over: Record<string, unknown>) => {
  current = settingsWith({ ...current, ...over });
  for (const fn of settingsChange) fn(current);
};

console.log("── the module, installed ─────────────────────────────────────────");
const mod = homeCategories(api, { settings: current, onChange: (fn) => settingsChange.push(fn) });
eq(mod.id, "home-categories", "registers under its module id");
mod.install();
eq(writes, 0, "install itself writes nothing");
await tick();
eq(ids(list()), "3 1 2", "the deferred first pass sorts a list that was already rendered");
eq(writes, 1, "in one write");

rowsAdded();
rowsAdded();
eq(writes, 1, "steady state: the re-render after the write, and later batches, write nothing");

push({ homeHiddenCategories: [2] });
eq(ids(list()), "3 1", "a settings push hides a category at once");
eq(writes, 2, "one write for it");
rowsAdded();
eq(writes, 2, "and the re-render it causes writes nothing");

push({ homeHiddenCategories: [] });
eq(ids(list()), "3 1 2", "showing it again restores it from memory, in the reader's order");

list().splice(0, list().length, cat(1), cat(2), cat(3));
rowsAdded();
eq(ids(list()), "3 1 2", "Discourse re-filling the same array in forum order is sorted again");

controller.model = { categories: emberArray([cat(1), cat(2), cat(3), cat(4)]) };
for (const fn of pageChange) fn();
eq(ids(list()), "3 1 2 4", "a new model on returning to the page is sorted, a new category last");

push({ homepage: "feed" });
eq(ids(list()), "1 2 3 4", "switching to Feed puts the stock list back in the forum's order");
const afterFeed = writes;
rowsAdded();
for (const fn of pageChange) fn();
eq(writes, afterFeed, "and leaves it there");

push({ homepage: "compact", homeHiddenCategories: [4] });
eq(ids(list()), "3 1 2", "Compact applies order and hiding like Classic");

location.pathname = "/latest";
router.currentRouteName = "discovery.latest";
const lookupsBefore = controllerLookups;
const writesBefore = writes;
push({ homeCategoryOrder: [2] });
rowsAdded();
for (const fn of pageChange) fn();
eq(writes, writesBefore, "on another route a settings push writes nothing");
eq(controllerLookups, lookupsBefore, "nor looks the categories controller up");

location.pathname = "/";
router.currentRouteName = "discovery.latest";
for (const fn of pageChange) fn();
eq(controllerLookups, lookupsBefore, "\"/\" routed to Latest (a reader's own homepage choice) is left alone");

router.currentRouteName = "discovery.categories";
for (const fn of pageChange) fn();
eq(ids(list()), "2 1 3", "back on the categories route, the pushed order applies");

push({ enabled: false });
eq(ids(list()), "1 2 3 4", "switching DFP off restores the forum's list");

throwOnLookup = true;
let threw = false;
try {
  for (const fn of pageChange) fn();
  push({ enabled: true });
} catch {
  threw = true;
}
check(!threw, "a lookup that throws never reaches Discourse's page-change hook or the bridge");
throwOnLookup = false;

console.log("── a reader who customised nothing ───────────────────────────────");
let quietLookups = 0;
const quietPageChange: (() => void)[] = [];
const quietSettings: ((s: DfpSettings) => void)[] = [];
const quietApi = {
  container: {
    lookup(key: string) {
      quietLookups++;
      return key === "service:router" ? router : controller;
    },
  },
  onPageChange: (fn: () => void) => quietPageChange.push(fn),
} as unknown as PluginApi;
homeCategories(quietApi, { settings: DEFAULT_SETTINGS, onChange: (fn) => quietSettings.push(fn) }).install();
await tick();
rowsAdded();
for (const fn of quietPageChange) fn();
for (const fn of quietSettings) fn(settingsWith({ homeFeedExcerpts: false }));
eq(quietLookups, 0, "first pass, DOM batches, page changes and unrelated settings: not one lookup");
for (const fn of quietSettings) fn(settingsWith({ homeCategoryOrder: [3] }));
check(quietLookups > 0, "until an order is set");

console.log("");
if (fail > 0) {
  console.log(`FAILED: ${fail} of ${pass + fail} checks`);
  process.exit(1);
}
console.log(`ALL PASS (${pass}/${pass} checks)`);
