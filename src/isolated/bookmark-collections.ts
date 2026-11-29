import { getSettings, onSettingsChanged } from "../core/settings";
import { isModuleEnabled, type DfpSettings } from "../core/settings-schema";
import {
  bookmarkMatchesFilter, MAX_COLLECTION_NAME, readCollections, updateCollections, watchCollections,
  type BookmarkCollections, type CollectionChange,
} from "../core/bookmark-collections";
import { createPostPreview } from "../shared/post-preview";

// Local collections for native bookmarks: the bookmarks page and the post bookmark menu.
// Never creates, edits or removes a native bookmark.
const OWN = "data-dfp-bookmark-ui";
const ROWS = ".bookmark-list .bookmark-list-item";
const MENUS = "div.fk-d-menu.bookmark-menu-content";
const ORIGIN = "https://devforum.roblox.com";
const MAX_PAGES = 50;
// Newest first, so a fresh bookmark is on page 0; five pages covers a reopened old one.
const MENU_PAGES = 5;
// A "Bookmarked!" menu shows before its create request lands, so page 0 is re-read first.
const MENU_CREATE_RETRIES = 3;
const MENU_CREATE_RETRY_MS = 400;
interface Account { id: number; username: string }
export interface NativeBookmark {
  id: number;
  topicId: number;
  postNumber: number;
  bookmarkableId: number;
  type: "Post" | "Topic";
  previewHref: string;
  title: string;
}
const positive = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value)
  ? value as Record<string, unknown> : {};

export function bookmarkAccount(raw: unknown): Account | null {
  const user = object(object(raw).current_user);
  return positive(user.id) && typeof user.username === "string" && /^[^\s/?#]{1,60}$/.test(user.username)
    ? { id: user.id, username: user.username } : null;
}

export function ownBookmarksPath(path: string, username: string): boolean {
  if (/^\/my\/activity\/bookmarks\/?$/.test(path)) return true;
  const match = /^\/u\/([^/]+)\/activity\/bookmarks\/?$/.exec(path);
  try { return !!match && decodeURIComponent(match[1]!).toLowerCase() === username.toLowerCase(); }
  catch { return false; }
}

function topicLink(href: string): { topic: number; post: number } | null {
  try {
    const url = new URL(href, ORIGIN);
    if (url.origin !== ORIGIN) return null;
    const match = /^\/t\/(?:(?!\d+(?:\/|$))[^/]+\/)?(\d+)(?:\/(\d+))?\/?$/.exec(url.pathname);
    if (!match) return null;
    const topic = Number(match[1]);
    const post = Number(match[2] ?? 1);
    return positive(topic) && positive(post) ? { topic, post } : null;
  } catch { return null; }
}

export function nativeBookmark(raw: unknown): NativeBookmark | null {
  const value = object(raw);
  if (!positive(value.id) || !positive(value.topic_id)) return null;
  if (value.bookmarkable_type !== "Post" && value.bookmarkable_type !== "Topic") return null;
  const post = value.bookmarkable_type === "Topic" ? 1 : value.linked_post_number;
  if (!positive(post) || !positive(value.bookmarkable_id)) return null;
  return { id: value.id, topicId: value.topic_id, postNumber: post, bookmarkableId: value.bookmarkable_id, type: value.bookmarkable_type,
    previewHref: `/t/${value.topic_id}/${post}`, title: typeof value.title === "string" ? value.title.slice(0, 300) : `Saved ${value.bookmarkable_type === "Post" ? `reply #${post}` : "topic"}` };
}

interface PostTarget { postId: number; topicId: number; postNumber: number }
/** A Post bookmark must match both ids; a Topic bookmark only shows on post 1. */
export function bookmarkMatchesPost(bookmark: NativeBookmark, target: PostTarget): boolean {
  if (bookmark.topicId !== target.topicId) return false;
  return bookmark.type === "Post" ? bookmark.bookmarkableId === target.postId : target.postNumber === 1;
}

/** The bulk-select id when shown, else the link; null when two bookmarks share the link. */
export function matchBookmark(row: HTMLElement, bookmarks: NativeBookmark[]): NativeBookmark | null {
  const explicit = row.querySelector<HTMLInputElement>("input.bulk-select[data-id]")?.dataset.id;
  if (explicit && /^\d+$/.test(explicit)) return bookmarks.find((b) => b.id === Number(explicit)) ?? null;
  const href = row.querySelector<HTMLAnchorElement>(".main-link a.title")?.href;
  const link = href ? topicLink(href) : null;
  if (!link) return null;
  const matches = bookmarks.filter((b) => b.topicId === link.topic && (b.type === "Topic" || b.postNumber === link.post));
  return matches.length === 1 ? matches[0]! : null;
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
};
function button(text: string, action: () => void): HTMLButtonElement {
  const node = el("button", "btn btn-default", text);
  node.type = "button";
  node.addEventListener("click", action);
  return node;
}
/** Resolves after ms, or at once when the signal aborts. */
function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, ms);
    const abort = () => { clearTimeout(timer); resolve(); };
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
}

export function mountBookmarkCollections(opts: { route: (href: string) => void }): void {
  let enabled = false;
  let activeRoute = "";
  let account: Account | null = null;
  let state: BookmarkCollections | null = null;
  let bookmarks: NativeBookmark[] = [];
  let filter = "all";
  let panel: HTMLElement | null = null;
  let generation = 0;
  let controller: AbortController | null = null;
  let unwatch: (() => void) | null = null;
  let sourceFingerprint = "";
  let fetching = false;
  let saving = false;
  let error = "";
  let scheduled = false;
  let nextPage: number | null = null;
  let loadedPages = 0;
  let loadingMore = false;
  let extraHost: HTMLElement | null = null;
  const extraRows = new Map<number, HTMLElement>();
  const drafts = new Map<string, string>();
  let pendingFocus: string | undefined;
  const tools = new Map<HTMLElement, HTMLElement>();
  const previews = new Map<HTMLElement, ReturnType<typeof createPostPreview>>();
  const nativeRows = () => [...document.querySelectorAll<HTMLElement>(ROWS)];
  const routeKey = () => location.pathname + location.search;
  const routeCandidate = () => /^\/(?:my|u\/[^/]+)\/activity\/bookmarks\/?$/.test(location.pathname);
  const fingerprint = () => nativeRows().map((row) => [
    row.querySelector<HTMLAnchorElement>(".main-link a.title")?.getAttribute("href") ?? "",
    row.querySelector(".bookmark-metadata")?.textContent ?? "",
    row.querySelector<HTMLInputElement>("input.bulk-select[data-id]")?.dataset.id ?? "",
  ].join("\t")).join("\n");

  function clearRows(): void {
    for (const preview of previews.values()) preview.dispose();
    previews.clear();
    for (const [row, node] of tools) {
      row.classList.remove("dfp-bookmark-hidden");
      node.remove();
    }
    tools.clear();
    for (const row of document.querySelectorAll(".dfp-bookmark-hidden")) row.classList.remove("dfp-bookmark-hidden");
  }
  function teardown(): void {
    generation++;
    controller?.abort();
    controller = null;
    unwatch?.();
    unwatch = null;
    clearRows();
    panel?.remove();
    panel = null;
    extraHost = null;
    extraRows.clear();
    account = null;
    state = null;
    bookmarks = [];
    activeRoute = "";
    fetching = false;
    saving = false;
    error = "";
    filter = "all";
    nextPage = null;
    loadedPages = 0;
    loadingMore = false;
    drafts.clear();
    pendingFocus = undefined;
  }
  function current(token: number): boolean {
    return enabled && token === generation && activeRoute === routeKey();
  }
  async function json(path: string, signal: AbortSignal): Promise<unknown> {
    const response = await fetch(path, { credentials: "same-origin", signal, cache: "no-store",
      headers: { Accept: "application/json", "X-Requested-With": "XMLHttpRequest" } });
    if (!response.ok) throw new Error("Could not load bookmarks. Try again.");
    return response.json();
  }
  async function loadNative(token: number, signal: AbortSignal, minimumPages = 1): Promise<void> {
    if (!account) return;
    const username = account.username;
    const query = new URLSearchParams(location.search).get("q") ?? "";
    const wanted = Math.max(nativeRows().length, 1);
    const next: NativeBookmark[] = [];
    const ids = new Set<number>();
    let loaded = 0;
    for (let page = 0; page < Math.max(MAX_PAGES, minimumPages); page++) {
      const search = new URLSearchParams({ page: String(page) });
      if (query) search.set("q", query);
      const raw = object(await json(`/u/${encodeURIComponent(username)}/bookmarks.json?${search}`, signal));
      if (!current(token)) return;
      const list = raw.user_bookmark_list ? object(raw.user_bookmark_list) : raw;
      if (!Array.isArray(list.bookmarks)) throw new Error("Could not read this bookmark list. Try again.");
      loaded += list.bookmarks.length;
      loadedPages = page + 1;
      for (const item of list.bookmarks) {
        const bookmark = nativeBookmark(item);
        if (bookmark && !ids.has(bookmark.id)) { ids.add(bookmark.id); next.push(bookmark); }
      }
      nextPage = list.more_bookmarks_url && list.bookmarks.length ? page + 1 : null;
      if (!list.more_bookmarks_url || !list.bookmarks.length || loaded >= wanted && loadedPages >= minimumPages) break;
    }
    if (current(token)) bookmarks = next;
  }

  async function loadMore(): Promise<void> {
    if (!account || nextPage === null || loadingMore || fetching || !controller || activeRoute !== routeKey()) return;
    const token = generation;
    const page = nextPage;
    loadingMore = true;
    error = "";
    render();
    try {
      const query = new URLSearchParams({ page: String(page) });
      const term = new URLSearchParams(location.search).get("q");
      if (term) query.set("q", term);
      const raw = object(await json(`/u/${encodeURIComponent(account.username)}/bookmarks.json?${query}`, controller.signal));
      if (!current(token)) return;
      const list = raw.user_bookmark_list ? object(raw.user_bookmark_list) : raw;
      if (!Array.isArray(list.bookmarks)) throw new Error("Could not read more bookmarks. Try again.");
      const ids = new Set(bookmarks.map((b) => b.id));
      for (const item of list.bookmarks) {
        const bookmark = nativeBookmark(item);
        if (bookmark && !ids.has(bookmark.id)) { ids.add(bookmark.id); bookmarks.push(bookmark); }
      }
      nextPage = list.more_bookmarks_url && list.bookmarks.length ? page + 1 : null;
      loadedPages = page + 1;
    } catch (cause) {
      if (current(token)) error = cause instanceof Error ? cause.message : "Could not load more bookmarks.";
    } finally {
      if (current(token)) { loadingMore = false; render(); }
    }
  }

  async function refresh(keepFilter = false): Promise<void> {
    if (!enabled || !routeCandidate()) { teardown(); return; }
    if (keepFilter) captureDrafts();
    const previousFilter = keepFilter ? filter : "all";
    const previousAccount = account?.id;
    const previousDepth = keepFilter ? loadedPages : 1;
    const previousFocus = keepFilter && document.activeElement instanceof HTMLElement
      ? document.activeElement.dataset.dfpBookmarkFocus : undefined;
    const previousDrafts = keepFilter ? new Map(drafts) : new Map<string, string>();
    teardown();
    activeRoute = routeKey();
    const token = generation;
    const abort = new AbortController();
    controller = abort;
    fetching = true;
    try {
      const signedIn = bookmarkAccount(await json("/session/current.json", abort.signal));
      if (!current(token)) return;
      if (!signedIn || !ownBookmarksPath(location.pathname, signedIn.username)) { teardown(); return; }
      account = signedIn;
      if (signedIn.id === previousAccount) {
        filter = previousFilter;
        pendingFocus = previousFocus;
        for (const [key, value] of previousDrafts) drafts.set(key, value);
      }
      state = await readCollections(signedIn.id);
      if (!current(token)) return;
      unwatch = watchCollections(signedIn.id, (next) => {
        if (!current(token)) return;
        state = next;
        render();
      });
      await loadNative(token, abort.signal, signedIn.id === previousAccount ? previousDepth : 1);
      if (!current(token)) return;
      sourceFingerprint = fingerprint();
      fetching = false;
      render();
    } catch (cause) {
      if (!current(token) || abort.signal.aborted) return;
      fetching = false;
      error = cause instanceof Error ? cause.message : "Could not load collections. Try again.";
      clearRows();
      render();
    }
  }

  async function save(change: CollectionChange): Promise<void> {
    if (!account || !state || saving || fetching || !enabled || activeRoute !== routeKey()) return;
    const token = generation;
    saving = true;
    error = "";
    render();
    try {
      const next = await updateCollections(account.id, change);
      if (!current(token)) return;
      state = next;
      if (change.type === "create") {
        drafts.set("create-name", "");
        const input = panel?.querySelector<HTMLInputElement>('[data-dfp-bookmark-focus="create-name"]');
        if (input) input.value = "";
      }
    } catch (cause) {
      if (current(token)) error = cause instanceof Error ? cause.message : "Could not save this change. Try again.";
    } finally {
      if (current(token)) { saving = false; render(); }
    }
  }

  function renderPanel(rows: HTMLElement[]): void {
    const anchor = document.querySelector(".bookmark-search-form, .bookmark-list-wrapper");
    const fallback = document.querySelector(".user-content");
    if (!panel?.isConnected) {
      if (!anchor && !fallback) return;
      panel = el("section", "dfp-bookmark-collections");
      panel.setAttribute(OWN, "");
      panel.setAttribute("aria-label", "Bookmark collections");
      if (anchor) anchor.before(panel);
      else fallback!.prepend(panel);
    }
    panel.replaceChildren(el("h3", "dfp-bookmark-heading", "Collections"));
    const note = el("p", "dfp-bookmark-note", "Local to this browser and your forum account. Your native bookmarks and reminders stay on the forum.");
    panel.append(note);
    if (!state || !account || error && !bookmarks.length) {
      const status = el("p", "dfp-bookmark-status", error || "Loading collections…");
      status.setAttribute("role", "status");
      panel.append(status, button("Retry", () => void refresh()));
      return;
    }
    if (filter !== "all" && filter !== "unfiled" && !state.collections.some((c) => c.id === filter)) filter = "all";
    const matched = rows.map((row) => matchBookmark(row, bookmarks)).filter((b): b is NativeBookmark => b !== null);
    const loaded = new Map([...matched, ...extraCandidates(rows)].map((b) => [b.id, b]));
    const filters = el("div", "dfp-bookmark-filters");
    filters.setAttribute("aria-label", "Filter loaded bookmarks");
    for (const collection of [{ id: "all", name: "All loaded" }, { id: "unfiled", name: "Unfiled" }, ...state.collections]) {
      const count = collection.id === "all" ? loaded.size + rows.length - matched.length : [...loaded.values()].filter((b) => bookmarkMatchesFilter(state!, b.id, collection.id)).length;
      const choice = button(`${collection.name} (${count})`, () => { filter = collection.id; render(); });
      choice.dataset.dfpBookmarkFocus = `filter-${collection.id}`;
      choice.setAttribute("aria-pressed", String(filter === collection.id));
      filters.append(choice);
    }
    panel.append(filters);
    const scope = "Collections support saved topics and replies. Counts cover loaded bookmarks; load more to continue through your saved list.";
    panel.append(el("p", "dfp-bookmark-note", scope + (matched.length < rows.length
      ? ` ${rows.length - matched.length} could not be identified safely and appear in All loaded.` : "")));

    const form = el("form", "dfp-bookmark-form");
    const input = el("input", "dfp-bookmark-name");
    input.type = "text";
    input.maxLength = MAX_COLLECTION_NAME;
    input.placeholder = "New collection name";
    input.setAttribute("aria-label", "New collection name");
    input.dataset.dfpBookmarkFocus = "create-name";
    input.value = drafts.get("create-name") ?? "";
    const create = button("Create collection", () => {});
    create.type = "submit";
    create.dataset.dfpBookmarkFocus = "create";
    form.append(input, create);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      void save({ type: "create", id: crypto.randomUUID(), name: input.value });
    });
    panel.append(form);
    const selected = state.collections.find((c) => c.id === filter);
    if (selected) {
      const manage = el("form", "dfp-bookmark-form");
      const rename = el("input", "dfp-bookmark-name");
      rename.type = "text";
      rename.value = selected.name;
      rename.dataset.dfpBookmarkFocus = `rename-${selected.id}`;
      rename.value = drafts.get(`rename-${selected.id}`) ?? selected.name;
      rename.maxLength = MAX_COLLECTION_NAME;
      rename.setAttribute("aria-label", "Collection name");
      const submit = button("Rename", () => {});
      submit.type = "submit";
      submit.dataset.dfpBookmarkFocus = "rename-submit";
      const remove = button("Delete collection", () => void save({ type: "delete", id: selected.id }));
      remove.dataset.dfpBookmarkFocus = "delete-collection";
      manage.append(rename, submit, remove);
      manage.addEventListener("submit", (event) => { event.preventDefault(); void save({ type: "rename", id: selected.id, name: rename.value }); });
      panel.append(manage, el("p", "dfp-bookmark-note", "Deleting a collection keeps its bookmarks."));
      const locallyFiled = Object.values(state.memberships).filter((ids) => ids.includes(selected.id)).length;
      const loadedMatches = [...loaded.values()].filter((b) => bookmarkMatchesFilter(state!, b.id, selected.id)).length;
      panel.append(el("p", "dfp-bookmark-note", `${loadedMatches} loaded matches · ${locallyFiled} locally filed. Some filed bookmarks may have been removed or become unavailable.`));
    }
    if (extraHost?.childElementCount) panel.append(
      el("p", "dfp-bookmark-note", "Additional loaded bookmarks. Open an item to use the forum’s bookmark and reminder controls."), extraHost,
    );
    if (nextPage !== null) {
      const more = button(loadingMore ? "Loading…" : filter === "all" ? "Load more bookmarks" : "Continue looking", () => void loadMore());
      more.dataset.dfpBookmarkFocus = "load-more";
      more.disabled = loadingMore;
      panel.append(more);
    } else panel.append(el("p", "dfp-bookmark-note", "All available bookmark pages have been checked."));
    if (saving || error) {
      const status = el("p", "dfp-bookmark-status", saving ? "Saving…" : error);
      status.setAttribute("role", "status");
      panel.append(status);
    }
    if (saving) for (const control of panel.querySelectorAll<HTMLInputElement | HTMLButtonElement>("input, button")) control.disabled = true;
  }

  function extraCandidates(rows: HTMLElement[]): NativeBookmark[] {
    const represented = new Set(rows.map((row) => matchBookmark(row, bookmarks)?.id));
    // Skip bookmarks an ambiguous native row might be, so they aren't listed twice.
    const ambiguous = new Set<number>();
    for (const row of rows) {
      if (matchBookmark(row, bookmarks)) continue;
      const href = row.querySelector<HTMLAnchorElement>(".main-link a.title")?.href;
      const link = href ? topicLink(href) : null;
      if (link) for (const bookmark of bookmarks) {
        if (bookmark.topicId === link.topic && (bookmark.type === "Topic" || bookmark.postNumber === link.post)) ambiguous.add(bookmark.id);
      }
    }
    return bookmarks.filter((b) => !represented.has(b.id) && !ambiguous.has(b.id));
  }

  function renderExtras(rows: HTMLElement[]): HTMLElement[] {
    if (!state) return [];
    const wanted = extraCandidates(rows).filter((b) => bookmarkMatchesFilter(state!, b.id, filter));
    extraHost ??= el("div", "dfp-bookmark-extra-list");
    extraHost.setAttribute(OWN, "");
    const live = new Set(wanted.map((b) => b.id));
    for (const [id, row] of extraRows) if (!live.has(id)) { row.remove(); extraRows.delete(id); }
    for (const bookmark of wanted) {
      let row = extraRows.get(bookmark.id);
      if (!row) {
        row = el("article", "dfp-bookmark-extra");
        row.dataset.bookmarkId = String(bookmark.id);
        const cell = el("div", "main-link");
        const link = el("a", "dfp-bookmark-extra-title", bookmark.title);
        link.href = bookmark.previewHref;
        link.addEventListener("click", (event) => {
          if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          opts.route(bookmark.previewHref);
        });
        cell.append(link, el("p", "dfp-bookmark-note", bookmark.type === "Post" ? `Saved reply #${bookmark.postNumber}` : "Topic bookmark"));
        row.append(cell);
        extraRows.set(bookmark.id, row);
      }
      extraHost.append(row);
    }
    return [...extraRows.values()];
  }

  function captureDrafts(): void {
    for (const input of document.querySelectorAll<HTMLInputElement>(`[${OWN}] input[data-dfp-bookmark-focus]`)) {
      if (input.type === "text") drafts.set(input.dataset.dfpBookmarkFocus!, input.value);
    }
  }

  function render(): void {
    if (!enabled || !account || !ownBookmarksPath(location.pathname, account.username) || activeRoute !== routeKey()) return;
    // A collection deleted in another tab falls back to All before extra rows are chosen.
    if (state && filter !== "all" && filter !== "unfiled" && !state.collections.some((c) => c.id === filter)) filter = "all";
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusKey = active?.dataset.dfpBookmarkFocus ?? (active === document.body || !active ? pendingFocus : undefined);
    if (focusKey) pendingFocus = focusKey;
    captureDrafts();
    const selection: [number | null, number | null] | null = active instanceof HTMLInputElement && active.type === "text"
      ? [active.selectionStart, active.selectionEnd] : null;
    const native = nativeRows();
    const rows = [...native, ...renderExtras(native)];
    renderPanel(native);
    for (const [row, node] of tools) {
      if (rows.includes(row)) continue;
      previews.get(row)?.dispose();
      previews.delete(row);
      node.remove();
      row.classList.remove("dfp-bookmark-hidden");
      tools.delete(row);
    }
    if (!state || fetching || error && !bookmarks.length) return;
    for (const row of rows) {
      const bookmark = row.classList.contains("dfp-bookmark-extra")
        ? bookmarks.find((b) => b.id === Number(row.dataset.bookmarkId)) ?? null : matchBookmark(row, bookmarks);
      const visible = filter === "all" || !!bookmark && bookmarkMatchesFilter(state, bookmark.id, filter);
      row.classList.toggle("dfp-bookmark-hidden", !visible);
      const old = tools.get(row);
      const open = old?.querySelector("details")?.open ?? false;
      // Keep an open preview while only collection labels/counts change.
      const preview = previews.get(row);
      if (!visible || !bookmark) { preview?.dispose(); previews.delete(row); }
      old?.remove();
      tools.delete(row);
      if (!bookmark) continue;
      const cell = row.querySelector(".main-link");
      if (!cell) continue;
      const controls = el("div", "dfp-bookmark-tools");
      controls.setAttribute(OWN, "");
      const details = el("details", "dfp-bookmark-assign");
      details.open = open;
      const assigned = state.memberships[String(bookmark.id)] ?? [];
      const names = state.collections.filter((c) => assigned.includes(c.id)).map((c) => c.name);
      const summary = el("summary", "", names.length ? `Collections: ${names.join(", ")}` : "Add to collection");
      summary.dataset.dfpBookmarkFocus = `assign-${bookmark.id}`;
      details.append(summary);
      const choices = el("div", "dfp-bookmark-choices");
      if (!state.collections.length) choices.append(el("p", "dfp-bookmark-note", "Create a collection above to file this bookmark."));
      for (const collection of state.collections) {
        const label = el("label", "");
        const checkbox = el("input", "");
        checkbox.type = "checkbox";
        checkbox.checked = assigned.includes(collection.id);
        checkbox.disabled = saving;
        checkbox.dataset.dfpBookmarkFocus = `assign-${bookmark.id}-${collection.id}`;
        checkbox.addEventListener("change", () => void save({ type: "assign", bookmarkId: bookmark.id,
          collectionId: collection.id, assigned: checkbox.checked }));
        label.append(checkbox, document.createTextNode(collection.name));
        choices.append(label);
      }
      details.append(choices);
      const previewButton = button(previews.has(row) ? "Close preview" : bookmark.type === "Post" ? "Preview saved reply" : "Preview topic", () => {
        if (previews.has(row)) { previews.get(row)!.dispose(); previews.delete(row); }
        else {
          const next = createPostPreview(bookmark.previewHref);
          previews.set(row, next);
          next.element.setAttribute(OWN, "");
          cell.append(next.element);
        }
        render();
      });
      previewButton.setAttribute("aria-expanded", String(previews.has(row)));
      previewButton.dataset.dfpBookmarkFocus = `preview-${bookmark.id}`;
      const livePreview = previews.get(row);
      if (livePreview) previewButton.setAttribute("aria-controls", livePreview.element.id);
      controls.append(details, previewButton);
      cell.append(controls);
      tools.set(row, controls);
    }
    if (focusKey) {
      const focusable = [...document.querySelectorAll<HTMLElement>("[data-dfp-bookmark-focus]")];
      const target = focusable.find((node) => node.dataset.dfpBookmarkFocus === focusKey && !node.closest(".dfp-bookmark-hidden"))
        ?? focusable.find((node) => node.dataset.dfpBookmarkFocus === `filter-${filter}`);
      target?.focus({ preventScroll: true });
      if (selection && target instanceof HTMLInputElement && target.type === "text") target.setSelectionRange(selection[0], selection[1]);
      if (target && !("disabled" in target && target.disabled)) pendingFocus = undefined;
    }
  }

  // ── Post bookmark menu ──────────────────────────────────────────────────
  // Discourse owns the menu's focus, so nothing rendered there calls .focus().
  interface MenuEntry {
    target: PostTarget;
    /* Opened with the "Bookmarked!" title: Discourse is creating the bookmark. */
    creating: boolean;
    section: HTMLLIElement;
    choices: HTMLElement;
    form: HTMLFormElement;
    input: HTMLInputElement;
    status: HTMLElement;
    manage: HTMLAnchorElement;
    controller: AbortController;
    unwatch: (() => void) | null;
    account: Account | null;
    state: BookmarkCollections | null;
    bookmark: NativeBookmark | null;
    loading: boolean;
    saving: boolean;
    error: string;
    disposed: boolean;
  }
  const menus = new Map<HTMLUListElement, MenuEntry>();
  // Shared by every menu; cleared on a failed read, since the session may have ended.
  let menuAccount: Account | null = null;

  function disposeMenu(ul: HTMLUListElement, entry: MenuEntry): void {
    entry.disposed = true;
    entry.controller.abort();
    entry.unwatch?.();
    entry.unwatch = null;
    entry.section.remove();
    menus.delete(ul);
  }
  function dropMenus(): void {
    for (const [ul, entry] of menus) disposeMenu(ul, entry);
  }

  function renderMenu(entry: MenuEntry): void {
    if (entry.disposed) return;
    const ready = !entry.loading && entry.account && entry.state && entry.bookmark
      ? { state: entry.state, bookmark: entry.bookmark } : null;
    // Not while saving: rebuilding from unsaved state would untick the box just ticked.
    if (ready && !entry.saving) {
      const { state, bookmark } = ready;
      const assigned = state.memberships[String(bookmark.id)] ?? [];
      entry.choices.replaceChildren();
      if (!state.collections.length) entry.choices.append(el("p", "dfp-bookmark-note", "No collections yet."));
      for (const collection of state.collections) {
        const label = el("label", "dfp-bookmark-menu__choice");
        const checkbox = el("input", "");
        checkbox.type = "checkbox";
        checkbox.checked = assigned.includes(collection.id);
        checkbox.addEventListener("change", () => void saveMenu(entry, [
          { type: "assign", bookmarkId: bookmark.id, collectionId: collection.id, assigned: checkbox.checked },
        ]));
        label.append(checkbox, document.createTextNode(collection.name));
        entry.choices.append(label);
      }
      // Inserted once and kept, so a typed name and its focus survive re-renders.
      if (!entry.form.isConnected) entry.status.before(entry.form);
    }
    entry.status.textContent = entry.loading ? "Loading…" : entry.error;
    if (entry.account) entry.manage.href = `/u/${encodeURIComponent(entry.account.username)}/activity/bookmarks`;
    for (const control of entry.section.querySelectorAll<HTMLInputElement | HTMLButtonElement>("input, button")) control.disabled = entry.saving;
  }

  async function saveMenu(entry: MenuEntry, changes: CollectionChange[]): Promise<void> {
    if (entry.disposed || entry.saving || entry.loading || !entry.account || !entry.state || !entry.bookmark) return;
    entry.saving = true;
    entry.error = "";
    renderMenu(entry);
    try {
      for (const change of changes) {
        const next = await updateCollections(entry.account.id, change);
        if (entry.disposed) return;
        entry.state = next;
        if (change.type === "create") entry.input.value = "";
      }
    } catch (cause) {
      if (!entry.disposed) entry.error = cause instanceof Error ? cause.message : "Could not save this change. Try again.";
    } finally {
      if (!entry.disposed) { entry.saving = false; renderMenu(entry); }
    }
  }

  async function resolveMenu(entry: MenuEntry): Promise<void> {
    const { signal } = entry.controller;
    try {
      const signedIn = menuAccount ?? bookmarkAccount(await json("/session/current.json", signal));
      if (signal.aborted) return;
      if (!signedIn) throw new Error("Sign in to use collections.");
      menuAccount = signedIn;
      entry.account = signedIn;
      entry.state = await readCollections(signedIn.id);
      if (signal.aborted) return;
      entry.unwatch = watchCollections(signedIn.id, (next) => { entry.state = next; renderMenu(entry); });
      let page = 0;
      let rereads = 0;
      while (page < MENU_PAGES) {
        const raw = object(await json(`/u/${encodeURIComponent(signedIn.username)}/bookmarks.json?page=${page}`, signal));
        if (signal.aborted) return;
        const list = raw.user_bookmark_list ? object(raw.user_bookmark_list) : raw;
        if (!Array.isArray(list.bookmarks)) throw new Error("Could not read this bookmark list. Try again.");
        const candidates = list.bookmarks.map(nativeBookmark)
          .filter((b): b is NativeBookmark => !!b && bookmarkMatchesPost(b, entry.target));
        // Post 1 can carry both kinds; the topic bookmark is the one its button shows.
        entry.bookmark = candidates.find((b) => b.type === "Topic") ?? candidates[0] ?? null;
        if (entry.bookmark) break;
        // A "Bookmarked!" menu's bookmark may not be saved yet, so retry page 0 first.
        if (page === 0 && entry.creating && rereads < MENU_CREATE_RETRIES) {
          rereads++;
          await wait(MENU_CREATE_RETRY_MS, signal);
          if (signal.aborted) return;
          continue;
        }
        if (!list.more_bookmarks_url || !list.bookmarks.length) break;
        page++;
      }
      if (!entry.bookmark) entry.error = "Couldn't match this bookmark. Close and reopen the bookmark menu to file it.";
    } catch (cause) {
      if (signal.aborted) return;
      menuAccount = null;
      entry.error = cause instanceof Error ? cause.message : "Could not load collections. Try again.";
    }
    entry.loading = false;
    renderMenu(entry);
  }

  function mountMenu(ul: HTMLUListElement, target: PostTarget): void {
    const section = el("li", "dropdown-menu__item dfp-bookmark-menu");
    section.setAttribute(OWN, "");
    const choices = el("div", "dfp-bookmark-menu__choices");
    const form = el("form", "dfp-bookmark-menu__create");
    const input = el("input", "dfp-bookmark-name");
    input.type = "text";
    input.maxLength = MAX_COLLECTION_NAME;
    input.placeholder = "New collection";
    input.setAttribute("aria-label", "New collection name");
    const add = button("Add", () => {});
    add.type = "submit";
    form.append(input, add);
    const status = el("p", "dfp-bookmark-status");
    status.setAttribute("role", "status");
    const manage = el("a", "dfp-bookmark-menu__manage", "Manage collections");
    // /my/ works before the session read lands; it becomes /u/<name>/ afterwards.
    manage.href = "/my/activity/bookmarks";
    manage.addEventListener("click", (event) => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      opts.route(manage.getAttribute("href") ?? "/my/activity/bookmarks");
    });
    section.append(el("p", "dfp-bookmark-menu__label", "Collections"), choices, status, manage);
    const creating = !ul.querySelector('[data-menu-option-id="edit"]') && !!ul.querySelector(".bookmark-menu__title");
    const entry: MenuEntry = { target, creating, section, choices, form, input, status, manage, controller: new AbortController(),
      unwatch: null, account: null, state: null, bookmark: null, loading: true, saving: false, error: "", disposed: false };
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const name = input.value.trim();
      if (!name || !entry.bookmark) return;
      const id = crypto.randomUUID();
      void saveMenu(entry, [{ type: "create", id, name }, { type: "assign", bookmarkId: entry.bookmark.id, collectionId: id, assigned: true }]);
    });
    menus.set(ul, entry);
    ul.append(section);
    renderMenu(entry);
    void resolveMenu(entry);
  }

  function decorateMenus(): void {
    for (const [ul, entry] of menus) if (!ul.isConnected) disposeMenu(ul, entry);
    if (!enabled) return;
    for (const menu of document.querySelectorAll<HTMLElement>(MENUS)) {
      const ul = menu.querySelector<HTMLUListElement>("ul.dropdown-menu");
      if (!ul || menus.has(ul) || [...ul.children].some((child) => child.hasAttribute(OWN))) continue;
      if (!ul.querySelector('[data-menu-option-id="edit"], .bookmark-menu__title')) continue;
      const labelledBy = menu.getAttribute("aria-labelledby");
      const trigger = (labelledBy ? document.getElementById(labelledBy) : null)
        ?? document.querySelector('.bookmark-menu-trigger[aria-expanded="true"]');
      const article = trigger?.closest<HTMLElement>("article[data-post-id]");
      if (!article) continue;
      const postId = Number(article.dataset.postId);
      // The topic id is on the article or on section#topic; closest() finds either.
      const topicId = Number(article.closest<HTMLElement>("[data-topic-id]")?.dataset.topicId);
      const postNumber = Number(/^post_(\d+)$/.exec(article.id)?.[1]);
      if (!positive(postId) || !positive(topicId) || !positive(postNumber)) continue;
      mountMenu(ul, { postId, topicId, postNumber });
    }
  }

  // setTimeout, not requestAnimationFrame, which never fires in a hidden tab.
  function schedule(): void {
    if (scheduled) return;
    scheduled = true;
    setTimeout(() => {
      scheduled = false;
      decorateMenus();
      if (!enabled || !routeCandidate()) { if (activeRoute) teardown(); return; }
      if (activeRoute !== routeKey()) { void refresh(); return; }
      if (fetching || !account) return;
      const next = fingerprint();
      if (next !== sourceFingerprint && !saving) { void refresh(true); return; }
      if (!panel?.isConnected || nativeRows().some((row) => !tools.has(row) && matchBookmark(row, bookmarks))) render();
    }, 0);
  }
  const observer = new MutationObserver((records) => {
    if (records.some((record) => {
      const target = record.target instanceof Element ? record.target : record.target.parentElement;
      if (target?.closest(`[${OWN}]`)) return false;
      const changed = [...record.addedNodes, ...record.removedNodes];
      return !changed.length || changed.some((node) => !(node instanceof Element && node.hasAttribute(OWN)));
    })) schedule();
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener("popstate", schedule);
  window.addEventListener("focus", () => { if (enabled && routeCandidate()) void refresh(true); });
  const apply = (settings: DfpSettings) => {
    const next = settings.enabled && isModuleEnabled(settings, "bookmark-collections");
    if (next === enabled) return;
    enabled = next;
    if (next) schedule();
    else { teardown(); dropMenus(); }
  };
  let settingsChanged = false;
  onSettingsChanged((settings) => { settingsChanged = true; apply(settings); });
  void getSettings().then((settings) => { if (!settingsChanged) apply(settings); });
}
