import { strict as assert } from "node:assert";
import { parseHTML } from "linkedom";
import {
  bookmarkMatchesFilter, changeCollections, collectionsKey, normalizeCollections,
  readCollections, updateCollections,
} from "../../src/core/bookmark-collections";
import {
  bookmarkAccount, bookmarkMatchesPost, matchBookmark, mountBookmarkCollections, nativeBookmark, ownBookmarksPath,
} from "../../src/isolated/bookmark-collections";
import { DEFAULT_SETTINGS } from "../../src/core/settings-schema";

const store: Record<string, unknown> = {};
const listeners = new Set<(changes: Record<string, { newValue: unknown }>, area: string) => void>();
let storageFails = false;
let settings = { ...DEFAULT_SETTINGS, enabled: false, modules: { "bookmark-collections": true } };
const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
const putGlobal = (key: string, value: unknown) => {
  if (!savedGlobals.has(key)) savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
};
putGlobal("chrome", {
  storage: {
    sync: { get: async () => ({ settings }) },
    local: {
      get: async (key: string) => { if (storageFails) throw new Error("Storage unavailable"); return { [key]: store[key] }; },
      set: async (changes: Record<string, unknown>) => {
        if (storageFails) throw new Error("Storage unavailable");
        Object.assign(store, structuredClone(changes));
        for (const [key, newValue] of Object.entries(changes)) {
          for (const listener of listeners) listener({ [key]: { newValue } }, "local");
        }
      },
    },
    onChanged: { addListener: (fn: (typeof listeners extends Set<infer T> ? T : never)) => listeners.add(fn),
      removeListener: (fn: (typeof listeners extends Set<infer T> ? T : never)) => listeners.delete(fn) },
  },
});

try {
  assert.throws(() => collectionsKey(0));
  assert.notEqual(collectionsKey(1), collectionsKey(2));
  const malformed = normalizeCollections({
    collections: [{ id: "a", name: "  Engine   notes " }, { id: "a", name: "Duplicate id" },
      { id: "b", name: "engine notes" }, { id: "all", name: "Reserved" }, { id: "bad/id", name: "No" }, null],
    memberships: { "5": ["a", "a", "missing", 3], "6": ["missing"], "-1": ["a"], "constructor": ["a"] },
    bookmarks: [{ id: 5, reminder_at: "2027-01-01" }],
  });
  assert.deepEqual(malformed.collections, [{ id: "a", name: "Engine notes" }]);
  assert.deepEqual(malformed.memberships["5"], ["a"]);
  assert.equal(Object.keys(malformed.memberships).length, 1);
  assert.equal("bookmarks" in malformed, false, "native bookmark/reminder data is never persisted");
  assert.deepEqual(normalizeCollections(null).collections, []);

  await Promise.all([
    updateCollections(1, { type: "create", id: "a", name: "Engine" }),
    updateCollections(1, { type: "create", id: "b", name: "UI" }),
  ]);
  assert.equal((await readCollections(1)).collections.length, 2, "concurrent local changes are merged");
  assert.equal((await readCollections(2)).collections.length, 0, "another account cannot inherit these labels");
  await updateCollections(1, { type: "assign", bookmarkId: 11, collectionId: "a", assigned: true });
  await updateCollections(1, { type: "assign", bookmarkId: 11, collectionId: "b", assigned: true });
  await updateCollections(1, { type: "assign", bookmarkId: 44, collectionId: "a", assigned: true });
  const before = await readCollections(1);
  assert.deepEqual(before.memberships["11"], ["a", "b"], "one native bookmark can have multiple collection labels");
  assert.equal(bookmarkMatchesFilter(before, 11, "a"), true);
  assert.equal(bookmarkMatchesFilter(before, 11, "unfiled"), false);
  assert.equal(bookmarkMatchesFilter(before, 12, "unfiled"), true);
  assert.equal(bookmarkMatchesFilter(before, 12, "all"), true);
  const deleted = changeCollections(before, { type: "delete", id: "a" });
  assert.deepEqual(deleted.memberships["11"], ["b"], "deleting a collection preserves other assignments");
  assert.deepEqual(before.memberships["11"], ["a", "b"], "changes never mutate an earlier snapshot");
  await updateCollections(1, { type: "rename", id: "b", name: "Interfaces" });
  assert.equal((await readCollections(1)).collections[1]?.name, "Interfaces");
  assert.throws(() => changeCollections(before, { type: "rename", id: "b", name: "engine" }), /already exists/);
  storageFails = true;
  await assert.rejects(updateCollections(1, { type: "delete", id: "a" }), /Storage unavailable/);
  storageFails = false;
  assert.equal((await readCollections(1)).collections.length, 2, "failed saves retain the previous collection data");

  assert.equal(bookmarkAccount({ current_user: { id: 1, username: "Builder" } })?.id, 1);
  assert.equal(bookmarkAccount({ current_user: { id: "1", username: "Builder" } }), null);
  assert.equal(ownBookmarksPath("/my/activity/bookmarks", "Builder"), true);
  assert.equal(ownBookmarksPath("/u/builder/activity/bookmarks", "Builder"), true);
  assert.equal(ownBookmarksPath("/u/SomeoneElse/activity/bookmarks", "Builder"), false);
  assert.equal(ownBookmarksPath("/u/%ZZ/activity/bookmarks", "Builder"), false);
  const post = nativeBookmark({ id: 11, topic_id: 900, linked_post_number: 50, bookmarkable_type: "Post", bookmarkable_id: 5000 })!;
  const topic = nativeBookmark({ id: 12, topic_id: 900, linked_post_number: 1, bookmarkable_type: "Topic", bookmarkable_id: 900 })!;
  assert.equal(post.previewHref, "/t/900/50", "preview targets the saved reply");
  assert.equal(topic.previewHref, "/t/900/1", "topic bookmark previews explicitly use the opening post");
  assert.equal(post.bookmarkableId, 5000, "a Post bookmark keeps the post id its menu is matched by");
  assert.equal(nativeBookmark({ id: 13, topic_id: 900, bookmarkable_type: "ChatMessage", bookmarkable_id: 1 }), null);
  assert.equal(nativeBookmark({ id: 14, topic_id: 900, linked_post_number: 0, bookmarkable_type: "Post", bookmarkable_id: 5000 }), null);
  assert.equal(nativeBookmark({ id: 15, topic_id: 900, linked_post_number: 2, bookmarkable_type: "Post", bookmarkable_id: "5000" }), null,
    "a bookmark without a usable bookmarkable id is never matched to a post");
  assert.equal(bookmarkMatchesPost(post, { postId: 5000, topicId: 900, postNumber: 50 }), true);
  assert.equal(bookmarkMatchesPost(post, { postId: 5000, topicId: 901, postNumber: 50 }), false, "a post bookmark must agree on the topic too");
  assert.equal(bookmarkMatchesPost(topic, { postId: 5000, topicId: 900, postNumber: 1 }), true);
  assert.equal(bookmarkMatchesPost(topic, { postId: 5001, topicId: 900, postNumber: 2 }), false, "a topic bookmark belongs to post 1 only");

  const { document, window } = parseHTML(`<!doctype html><html data-dfp><head><title>Bookmarks</title></head><body>
    <div class="user-content"><form class="bookmark-search-form"><input id="bookmark-search"></form>
    <div class="bookmark-list-wrapper"><table class="bookmark-list"><tbody>
      <tr class="bookmark-list-item"><td class="main-link"><a class="title" href="/t/example/900/50">A saved answer</a><div class="bookmark-metadata">Native reminder tomorrow</div></td><td><button class="native-actions">Native bookmark menu</button></td></tr>
      <tr class="bookmark-list-item"><td class="main-link"><a class="title" href="/t/example/901/70">Another saved answer</a></td><td><button class="native-actions">Native bookmark menu</button></td></tr>
      <tr class="bookmark-list-item"><td class="main-link"><a class="title" href="/chat/c/channel/1">A chat bookmark</a></td></tr>
    </tbody></table></div></div></body></html>`);
  const row = document.querySelector(".bookmark-list-item")! as unknown as HTMLElement;
  assert.equal(matchBookmark(row, [post])?.id, 11);
  assert.equal(matchBookmark(row, [post, topic]), null, "same-target topic/post ambiguity is never guessed");
  row.insertAdjacentHTML("beforeend", '<td><input class="bulk-select" data-id="11" type="checkbox"></td>');
  assert.equal(matchBookmark(row, [post, topic])?.id, 11, "an explicit native bookmark id resolves ambiguity");
  row.lastElementChild!.remove();
  const originalNativeMenu = row.querySelector(".native-actions");
  const originalTitle = row.querySelector("a.title");
  let focused = document.body;
  Object.defineProperty(document, "activeElement", { configurable: true, get: () => focused });
  window.HTMLElement.prototype.focus = function () { focused = this; };
  const frames: (() => void)[] = [];
  const realSetTimeout = setTimeout;
  const windowListeners = new Map<string, (() => void)[]>();
  const location = { pathname: "/u/builder/activity/bookmarks", search: "", origin: "https://devforum.roblox.com" };
  const fetched: { url: string; method: string }[] = [];
  const routed: string[] = [];
  type MenuList = { bookmarks: unknown[]; more?: boolean };
  let menuList: MenuList | ((url: string) => MenuList) | null = null;
  // rAF never fires in a hidden tab, so the module must settle on timers alone.
  Object.defineProperty(document, "hidden", { configurable: true, value: true });
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
  putGlobal("document", document);
  putGlobal("window", { addEventListener: (type: string, fn: () => void) => {
    const handlers = windowListeners.get(type) ?? []; handlers.push(fn); windowListeners.set(type, handlers);
  } });
  putGlobal("location", location);
  putGlobal("Element", window.Element);
  putGlobal("HTMLElement", window.HTMLElement);
  putGlobal("HTMLInputElement", window.HTMLInputElement);
  putGlobal("Node", window.Node);
  putGlobal("MutationObserver", window.MutationObserver);
  putGlobal("requestAnimationFrame", () => {
    assert.fail("requestAnimationFrame never fires in a hidden document; scheduling must not depend on it");
  });
  putGlobal("setTimeout", (fn: () => void) => frames.push(fn));
  putGlobal("fetch", async (input: string, init?: RequestInit) => {
    fetched.push({ url: String(input), method: init?.method ?? "GET" });
    if (String(input) === "/session/current.json") return new Response(JSON.stringify({ current_user: { id: 1, username: "Builder" } }));
    if (String(input).startsWith("/u/Builder/bookmarks.json")) {
      const list = typeof menuList === "function" ? menuList(String(input)) : menuList;
      if (list) return new Response(JSON.stringify({ user_bookmark_list: {
        bookmarks: list.bookmarks, ...(list.more ? { more_bookmarks_url: "/u/Builder/bookmarks.json?page=99" } : {}),
      } }));
      if (String(input).includes("page=1")) return new Response(JSON.stringify({ user_bookmark_list: { bookmarks: [
        { id: 44, topic_id: 902, linked_post_number: 12, bookmarkable_type: "Post", bookmarkable_id: 4400, title: "Answer on a later page" },
      ] } }));
      return new Response(JSON.stringify({ user_bookmark_list: { more_bookmarks_url: "/u/Builder/bookmarks.json?page=1", bookmarks: [
      { id: 11, topic_id: 900, linked_post_number: 50, bookmarkable_type: "Post", bookmarkable_id: 5000, reminder_at: "2027-01-01" },
      { id: 22, topic_id: 901, linked_post_number: 70, bookmarkable_type: "Post", bookmarkable_id: 2200 },
      { id: 33, bookmarkable_type: "ChatMessage", bookmarkable_id: 3300 },
      ] } }));
    }
    throw new Error(`Unexpected network request: ${input}`);
  });
  // Each turn is a macrotask, so microtask chains settle before the coalesced timers run.
  const flush = async () => {
    for (let i = 0; i < 30; i++) {
      await new Promise((resolve) => realSetTimeout(resolve, 0));
      for (const fn of frames.splice(0)) fn();
    }
    assert.equal(frames.length, 0, "the UI converges without an observer loop");
  };
  const setEnabled = (enabled: boolean) => {
    settings = { ...settings, enabled };
    for (const listener of listeners) listener({ settings: { newValue: settings } }, "sync");
  };
  mountBookmarkCollections({ route: (href) => routed.push(href) });
  await flush();
  assert.equal(fetched.length, 0, "master off performs no account or bookmark requests");
  setEnabled(true);
  await flush();
  assert.ok(document.querySelector(".dfp-bookmark-collections"));
  assert.equal(document.querySelectorAll(".dfp-bookmark-tools").length, 2);
  assert.equal(fetched.length, 2, "no preview request happens before an explicit preview click");
  const unfiled = [...document.querySelectorAll<HTMLButtonElement>(".dfp-bookmark-filters button")].find((node) => node.textContent?.startsWith("Unfiled"))!;
  unfiled.click();
  await flush();
  assert.equal(row.classList.contains("dfp-bookmark-hidden"), true, "filed bookmark is filtered out of Unfiled");
  assert.equal(document.querySelectorAll(".dfp-bookmark-hidden").length, 2, "unknown native bookmark is not guessed to be unfiled");
  assert.equal(row.querySelector(".native-actions"), originalNativeMenu, "native reminder/action controls keep their identity");
  assert.equal(row.querySelector("a.title"), originalTitle, "native links are never replaced or reparented");
  assert.ok(row.querySelector(".bookmark-metadata")?.textContent?.includes("Native reminder"));
  assert.equal(fetched.every((call) => call.method === "GET"), true, "collection actions never issue native bookmark writes");

  const draftName = document.querySelector<HTMLInputElement>('[data-dfp-bookmark-focus="create-name"]')!;
  draftName.value = "An unfinished collection name";
  const engine = document.querySelector<HTMLButtonElement>('[data-dfp-bookmark-focus="filter-a"]')!;
  engine.focus();
  engine.click();
  await flush();
  assert.equal(document.querySelector<HTMLInputElement>('[data-dfp-bookmark-focus="create-name"]')!.value,
    "An unfinished collection name", "filter renders preserve input drafts");
  assert.equal(document.activeElement, document.querySelector('[data-dfp-bookmark-focus="filter-a"]'),
    "filter renders restore keyboard focus to the replacement control");
  assert.ok(document.querySelector(".dfp-bookmark-collections")!.textContent!.includes("1 loaded matches · 2 locally filed"),
    "a collection distinguishes loaded matches from local assignments on later pages");
  const more = document.querySelector<HTMLButtonElement>('[data-dfp-bookmark-focus="load-more"]')!;
  assert.equal(more.textContent, "Continue looking");
  more.focus();
  more.click();
  await flush();
  assert.ok(fetched.some((call) => call.url.includes("page=1")), "Continue looking reads the next native bookmark page");
  const extra = document.querySelector(".dfp-bookmark-extra")!;
  assert.ok(extra?.textContent?.includes("Answer on a later page"), "matching later-page bookmarks render in extension-owned rows");
  assert.equal(extra.querySelector("a")!.getAttribute("href"), "/t/902/12", "a later-page match opens its exact saved reply");
  assert.equal(document.querySelectorAll(".bookmark-list .bookmark-list-item").length, 3,
    "loading further matches does not replace or reparent native list rows");
  assert.equal(document.activeElement, document.querySelector('[data-dfp-bookmark-focus="filter-a"]'),
    "when the final load-more button disappears, focus returns to the selected collection");
  document.querySelector<HTMLInputElement>('[data-dfp-bookmark-focus="create-name"]')!.value = "Draft typed after the last render";
  row.querySelector(".bookmark-metadata")!.append(document.createTextNode(" — reminder changed"));
  await flush();
  assert.ok(document.querySelector(".dfp-bookmark-extra")?.textContent?.includes("Answer on a later page"),
    "native live edits refresh already-loaded pages without dropping later collection matches");
  assert.equal(document.querySelector<HTMLInputElement>('[data-dfp-bookmark-focus="create-name"]')!.value,
    "Draft typed after the last render", "a live native edit preserves a draft typed since the previous render");
  assert.equal(row.querySelector("a.title"), originalTitle, "live refresh preserves the native title node");
  document.querySelector<HTMLButtonElement>('[data-dfp-bookmark-focus="filter-unfiled"]')!.click();
  await flush();

  await updateCollections(1, { type: "assign", bookmarkId: 22, collectionId: "a", assigned: true });
  await flush();
  assert.equal(document.querySelectorAll(".dfp-bookmark-hidden").length, 3, "storage changes update active filters");
  document.querySelector<HTMLButtonElement>('[data-dfp-bookmark-focus="filter-a"]')!.click();
  await updateCollections(1, { type: "delete", id: "a" });
  await flush();
  assert.equal(document.querySelector('[data-dfp-bookmark-focus="filter-all"]')!.getAttribute("aria-pressed"), "true",
    "an external deletion of the selected collection restores All");
  assert.ok(document.querySelector(".dfp-bookmark-extra")?.textContent?.includes("Answer on a later page"),
    "an external collection deletion immediately restores additional loaded rows");
  setEnabled(false);
  await flush();
  assert.equal(document.querySelectorAll("[data-dfp-bookmark-ui]").length, 0, "disable removes all module UI");
  assert.equal(document.querySelectorAll(".dfp-bookmark-hidden").length, 0, "disable restores every native row, including unmatched ones");
  assert.equal((await readCollections(1)).collections.length, 1, "disable preserves the remaining collection");
  const beforeModuleOff = fetched.length;
  settings = { ...settings, enabled: true, modules: { "bookmark-collections": false } };
  for (const listener of listeners) listener({ settings: { newValue: settings } }, "sync");
  await flush();
  assert.equal(fetched.length, beforeModuleOff, "the module switch also prevents account/bookmark requests");
  settings = { ...settings, enabled: false, modules: { "bookmark-collections": true } };
  location.pathname = "/u/someoneelse/activity/bookmarks";
  setEnabled(true);
  const beforeOther = fetched.length;
  await flush();
  assert.equal(fetched.length, beforeOther + 1, "another user's route checks identity but never fetches their bookmarks");
  assert.equal(document.querySelector(".dfp-bookmark-collections"), null);
  setEnabled(false);
  await flush();

  // ── Post bookmark menu ────────────────────────────────────────────────
  // Same harness on a topic route, where only the menu section may mount.
  location.pathname = "/t/topic/900/1";
  // Newer Discourse puts the topic id once on section#topic; the menus for posts 5
  // and 3 below keep the older shape, with the topic id on the article.
  document.body.insertAdjacentHTML("beforeend", `
    <section id="topic" class="topic-area" data-topic-id="900">
    <article id="post_1" data-post-id="500"><button id="ember9" class="bookmark-menu-trigger fk-d-menu__trigger" aria-expanded="true">Bookmark</button></article>
    <article id="post_12" data-post-id="600"><button id="ember10" class="bookmark-menu-trigger fk-d-menu__trigger" aria-expanded="false">Bookmark</button></article>
    </section>
    <div id="d-menu-portals"></div>`);
  const portals = document.getElementById("d-menu-portals")!;
  const openMenu = (triggerId: string, rows: string): HTMLElement => {
    portals.insertAdjacentHTML("beforeend", `<div class="fk-d-menu bookmark-menu-content" data-identifier="bookmark-menu" role="dialog" aria-labelledby="${triggerId}"><div class="fk-d-menu__inner-content"><ul class="dropdown-menu">${rows}</ul></div></div>`);
    return portals.lastElementChild as unknown as HTMLElement;
  };
  const editRows = '<li class="dropdown-menu__item bookmark-menu__row -edit" data-menu-option-id="edit"><button class="btn bookmark-menu__row-btn" type="button"><span class="d-button-label">Edit</span></button></li>'
    + '<li class="dropdown-menu__item bookmark-menu__row --remove" data-menu-option-id="delete"><button class="btn bookmark-menu__row-btn btn-danger" type="button"><span class="d-button-label">Delete</span></button></li>';
  const createdRows = '<li class="dropdown-menu__item bookmark-menu__title">Bookmarked!</li>'
    + '<li class="dropdown-menu__item bookmark-menu__row" data-menu-option-id="tomorrow"><button class="btn bookmark-menu__row-btn" type="button">Tomorrow</button></li>';
  // The inconsistent bookmark comes first, so list order alone can't make it win.
  menuList = { bookmarks: [
    { id: 78, topic_id: 901, linked_post_number: 3, bookmarkable_type: "Post", bookmarkable_id: 500 },
    { id: 77, topic_id: 900, linked_post_number: 1, bookmarkable_type: "Topic", bookmarkable_id: 900, title: "The topic" },
    { id: 79, topic_id: 900, linked_post_number: 12, bookmarkable_type: "Post", bookmarkable_id: 600, title: "A reply" },
  ] };
  const beforeTopic = fetched.length;
  setEnabled(true);
  await flush();
  assert.equal(document.querySelector(".dfp-bookmark-collections"), null, "the profile panel never mounts on a topic route");
  assert.equal(fetched.length, beforeTopic, "a topic route without an open menu performs no requests");
  const listenersBefore = listeners.size;
  focused = document.getElementById("ember9")!;
  const menu = openMenu("ember9", editRows);
  await flush();
  const section = menu.querySelector(".dfp-bookmark-menu")!;
  assert.ok(section, "an open post bookmark menu gains the collections section");
  assert.equal(section, menu.querySelector("ul.dropdown-menu")!.lastElementChild, "the section is the menu's last row");
  assert.equal(document.querySelectorAll(".dfp-bookmark-menu").length, 1);
  assert.equal(fetched.length, beforeTopic + 2, "one session read and one bookmark page resolve the menu");
  assert.equal(menu.querySelectorAll('[data-menu-option-id="edit"], [data-menu-option-id="delete"]').length, 2, "native rows stay put");
  const choice = section.querySelector<HTMLElement>(".dfp-bookmark-menu__choice")!;
  assert.equal(section.querySelectorAll(".dfp-bookmark-menu__choice").length, 1, "existing collections render as rows");
  assert.equal(choice.textContent, "Interfaces");
  assert.equal(choice.querySelector<HTMLInputElement>("input")!.checked, false);
  assert.equal(section.querySelector(".dfp-bookmark-status")!.textContent, "");
  assert.equal(section.querySelector(".dfp-bookmark-menu__manage")!.getAttribute("href"), "/u/Builder/activity/bookmarks");
  assert.equal(document.activeElement, document.getElementById("ember9"), "rendering the menu section never moves focus");
  const box = choice.querySelector<HTMLInputElement>("input")!;
  box.checked = true;
  box.dispatchEvent(new window.Event("change"));
  await flush();
  assert.deepEqual((await readCollections(1)).memberships["77"], ["b"], "ticking a row files the topic bookmark, not the inconsistent post bookmark");
  assert.equal(section.querySelector<HTMLInputElement>(".dfp-bookmark-menu__choice input")!.checked, true, "the re-rendered row reflects the stored membership");
  assert.equal(section.querySelector<HTMLInputElement>(".dfp-bookmark-menu__choice input")!.disabled, false);
  const nameInput = section.querySelector<HTMLInputElement>(".dfp-bookmark-menu__create input")!;
  const createForm = section.querySelector<HTMLFormElement>(".dfp-bookmark-menu__create")!;
  assert.equal(nameInput.maxLength, 48);
  nameInput.value = "   ";
  createForm.dispatchEvent(new window.Event("submit", { cancelable: true }));
  await flush();
  assert.equal((await readCollections(1)).collections.length, 1, "a blank name is ignored");
  nameInput.value = "From the menu";
  createForm.dispatchEvent(new window.Event("submit", { cancelable: true }));
  await flush();
  const afterCreate = await readCollections(1);
  assert.equal(afterCreate.collections.length, 2, "Add creates the collection");
  const created = afterCreate.collections.find((c) => c.name === "From the menu")!;
  assert.ok(afterCreate.memberships["77"]?.includes(created.id), "Add files this bookmark in the new collection");
  assert.equal(nameInput.value, "", "the name field clears after a successful Add");
  assert.equal(section.querySelector(".dfp-bookmark-menu__create input"), nameInput, "the name field keeps its identity across re-renders");
  assert.equal(section.querySelectorAll(".dfp-bookmark-menu__choice").length, 2);
  assert.equal([...section.querySelectorAll<HTMLInputElement>(".dfp-bookmark-menu__choice input")].filter((b) => b.checked).length, 2);
  nameInput.value = "Half typed";
  await updateCollections(1, { type: "rename", id: created.id, name: "Renamed elsewhere" });
  await flush();
  assert.ok(section.textContent!.includes("Renamed elsewhere"), "a storage change from another tab re-renders the rows");
  assert.equal(nameInput.value, "Half typed", "a re-render keeps the typed draft");
  section.querySelector<HTMLAnchorElement>(".dfp-bookmark-menu__manage")!.click();
  assert.deepEqual(routed, ["/u/Builder/activity/bookmarks"], "Manage collections routes in-app");
  assert.equal(fetched.every((call) => call.method === "GET"), true, "menu actions never issue native bookmark writes");
  menu.remove();
  await flush();
  assert.equal(document.querySelector(".dfp-bookmark-menu"), null);
  assert.equal(listeners.size, listenersBefore, "closing the menu releases its storage listener");

  document.getElementById("ember9")!.setAttribute("aria-expanded", "false");
  document.getElementById("ember10")!.setAttribute("aria-expanded", "true");
  const beforeReply = fetched.length;
  const replyMenu = openMenu("ember10", createdRows);
  await flush();
  const replySection = replyMenu.querySelector(".dfp-bookmark-menu")!;
  assert.ok(replySection, "a just-created bookmark's menu (title row, no Edit) is decorated too");
  assert.equal(fetched.length, beforeReply + 1, "the session is cached for later menus on the page");
  const replyBoxes = [...replySection.querySelectorAll<HTMLInputElement>(".dfp-bookmark-menu__choice input")];
  assert.equal(replyBoxes.length, 2);
  assert.ok(replyBoxes.every((b) => !b.checked), "another post's bookmark starts unfiled");
  replyBoxes[1]!.checked = true;
  replyBoxes[1]!.dispatchEvent(new window.Event("change"));
  await flush();
  assert.deepEqual((await readCollections(1)).memberships["79"], [created.id], "a reply matches its Post bookmark by post id");
  replyMenu.remove();
  await flush();
  assert.equal(listeners.size, listenersBefore);

  document.getElementById("ember10")!.setAttribute("aria-expanded", "false");
  const beforeOrphan = fetched.length;
  const orphan = openMenu("ember404", editRows);
  await flush();
  assert.equal(orphan.querySelector(".dfp-bookmark-menu"), null, "a menu without a post article is left alone");
  assert.equal(fetched.length, beforeOrphan, "an unattributable menu performs no requests");
  orphan.remove();
  await flush();

  // Discourse shows "Bookmarked!" before its create request returns, so page 0 can be stale.
  document.body.insertAdjacentHTML("beforeend", '<article id="post_5" data-post-id="800" data-topic-id="900"><button id="ember12" class="bookmark-menu-trigger fk-d-menu__trigger" aria-expanded="true">Bookmark</button></article>');
  const lateReads: string[] = [];
  menuList = (url) => {
    lateReads.push(url.slice(url.indexOf("?")));
    return lateReads.length < 3 ? { bookmarks: [] } : { bookmarks: [
      { id: 81, topic_id: 900, linked_post_number: 5, bookmarkable_type: "Post", bookmarkable_id: 800, title: "Saved while the menu was open" },
    ] };
  };
  const late = openMenu("ember12", createdRows);
  await flush();
  assert.deepEqual(lateReads, ["?page=0", "?page=0", "?page=0"], "a just-created bookmark missing from page 0 is looked for there again, not on later pages");
  const lateSection = late.querySelector(".dfp-bookmark-menu")!;
  assert.equal(lateSection.querySelector(".dfp-bookmark-status")!.textContent, "");
  const lateBox = lateSection.querySelector<HTMLInputElement>(".dfp-bookmark-menu__choice input")!;
  lateBox.checked = true;
  lateBox.dispatchEvent(new window.Event("change"));
  await flush();
  assert.deepEqual((await readCollections(1)).memberships["81"], ["b"], "the bookmark found on a re-read is the one that gets filed");
  late.remove();
  await flush();
  const neverReads: string[] = [];
  menuList = (url) => { neverReads.push(url.slice(url.indexOf("?"))); return { bookmarks: [] }; };
  const never = openMenu("ember12", createdRows);
  await flush();
  assert.deepEqual(neverReads, ["?page=0", "?page=0", "?page=0", "?page=0"], "the re-read stops after three retries");
  assert.equal(never.querySelector(".dfp-bookmark-status")!.textContent, "Couldn't match this bookmark. Close and reopen the bookmark menu to file it.");
  assert.equal(never.querySelector(".dfp-bookmark-menu__create"), null, "a bookmark that never turned up offers no filing controls");
  never.remove();
  await flush();
  document.getElementById("ember12")!.setAttribute("aria-expanded", "false");

  document.body.insertAdjacentHTML("beforeend", '<article id="post_3" data-post-id="700" data-topic-id="900"><button id="ember11" class="bookmark-menu-trigger fk-d-menu__trigger" aria-expanded="true">Bookmark</button></article>');
  menuList = { bookmarks: [{ id: 80, topic_id: 903, linked_post_number: 2, bookmarkable_type: "Post", bookmarkable_id: 999 }], more: true };
  const beforeMiss = fetched.length;
  const miss = openMenu("ember11", editRows);
  await flush();
  assert.equal(miss.querySelector(".dfp-bookmark-status")!.textContent, "Couldn't match this bookmark. Close and reopen the bookmark menu to file it.");
  assert.equal(fetched.length - beforeMiss, 5, "the lookup stops after five bookmark pages");
  assert.equal(miss.querySelector(".dfp-bookmark-menu__create"), null, "an unmatched bookmark offers no filing controls");
  assert.equal(miss.querySelector(".dfp-bookmark-menu__manage")!.getAttribute("href"), "/u/Builder/activity/bookmarks");
  const lateMenu = openMenu("ember11", editRows);
  setEnabled(false);
  await flush();
  assert.equal(document.querySelectorAll(".dfp-bookmark-menu").length, 0, "disable removes menu sections and ignores menus opened after it");
  assert.equal(listeners.size, listenersBefore);
  miss.remove();
  lateMenu.remove();
  await flush();
  console.log("ALL PASS (bookmark collections: account isolation, normalization, mutations, native preservation, filters, the post bookmark menu and disabling)");
} finally {
  for (const [key, descriptor] of savedGlobals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
}
