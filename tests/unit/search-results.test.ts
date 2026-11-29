import { parseHTML } from "linkedom";
import { searchResults, searchTokens, toggleSearchToken } from "../../src/discourse/modules/search-results";
import type { PluginApi } from "../../src/discourse/types";

let pass = 0;
let fail = 0;
const check = (ok: boolean, label: string) => {
  ok ? pass++ : fail++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${label}`);
};
const eq = (got: unknown, want: unknown, label: string) => check(got === want, `${label} → ${JSON.stringify(got)}`);
const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

console.log("── query syntax is preserved ──────────────────────────────────");
eq(JSON.stringify(searchTokens(`  "player data" category:"Scripting Support" player's datastore `)), JSON.stringify(['"player data"', 'category:"Scripting Support"', "player's", "datastore"]), "quoted terms and possessives have correct boundaries");
eq(toggleSearchToken(`player's datastore status:solved`, "status:unsolved"), "player's datastore status:unsolved", "an apostrophe cannot swallow a following solved filter");
eq(toggleSearchToken('"status:solved" "player data" status:solved', "status:unsolved"), '"status:solved" "player data" status:unsolved', "literal quoted text survives mutually exclusive filter replacement");
eq(toggleSearchToken('"a \\"quoted\\" phrase" in:title', "in:bookmarks"), '"a \\"quoted\\" phrase" in:title in:bookmarks', "escaped quotes and independent in: filters survive");
eq(toggleSearchToken("datastore status:open after:2020-01-01", "after:2025-01-01"), "datastore status:open after:2025-01-01", "date filter changes without removing unrelated syntax");
eq(toggleSearchToken('"player data" in:title in:bookmarks', "in:title"), '"player data" in:bookmarks', "pressed filter removes just itself");
eq(JSON.stringify(searchTokens('hello "unfinished phrase')), JSON.stringify(["hello", '"unfinished phrase']), "editing an unfinished quote preserves its text");

// Mirrors Discourse's search-result-entry.gjs; the preview sits outside the links.
const { window, document } = parseHTML(`<!doctype html><html data-dfp><body>
  <div class="search-container">
    <div class="search-header" role="search"><div class="search-bar"><input class="search-query full-page-search" type="search"></div><div class="search-filters">Native filters</div></div>
    <div class="search-results"><div class="fps-result" role="listitem">
      <div class="author"><a data-user-card="builder" href="/u/builder"><img class="avatar"></a></div>
      <div class="fps-topic" data-topic-id="123"><div class="topic">
        <a class="search-link" href="/t/datastore-help/123/42" role="heading" aria-level="2"><span class="topic-status"><svg class="d-icon-square-check"></svg><svg class="d-icon-lock"></svg></span><span class="topic-title">Datastore help</span></a>
        <div class="search-category"><a class="badge-category__wrapper" href="/c/help/54">Scripting Support</a><a class="discourse-tag">scripting</a></div>
      </div><div class="blurb container"><span class="date">Sep 15<span class="separator"> - </span></span>A highlighted <b>datastore</b> excerpt.<span class="dfp-search-age">Old example</span></div></div>
    </div></div>
  </div></body></html>`);
const location = {
  pathname: "/search", search: '?q=%22player%20data%22%20status%3Asolved&page=2&expanded=true',
  assign(href: string) { throw new Error(`Unexpected full navigation: ${href}`); },
};
Object.assign(globalThis, { window, document, location });
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: true } });
let observedDom: MutationCallback | undefined;
const frames: FrameRequestCallback[] = [];
class ControlledObserver {
  constructor(callback: MutationCallback) { observedDom = callback; }
  observe() {}
  disconnect() {}
}
Object.assign(globalThis, { MutationObserver: ControlledObserver, requestAnimationFrame: (callback: FrameRequestCallback) => frames.push(callback) });
let sync!: () => void;
const routes: string[] = [];
Object.defineProperty(window, "require", { configurable: true, value: () => ({ default: { routeTo(href: string) { routes.push(href); } } }) });
const requests: { href: string; signal: AbortSignal; resolve: (value: Response) => void }[] = [];
globalThis.fetch = ((href, init) => new Promise<Response>(resolve => requests.push({ href: String(href), signal: init!.signal as AbortSignal, resolve }))) as typeof fetch;
const reply = (number = 42) => ({ ok: true, status: 200, json: async () => ({ topic_id: 123, post_number: number, cooked: "<p>Exact matched reply</p>", username: "builder" }) }) as Response;
const input = document.querySelector<HTMLInputElement>("input")!;
input.value = '"player data" status:solved';
const row = document.querySelector<HTMLElement>(".fps-result")!;
const anchor = row.querySelector<HTMLAnchorElement>(".search-link")!;
const native = [...row.querySelectorAll(".author,.search-link,.search-category,.blurb,.date")].map(node => ({ node, parent: node.parentElement }));
const api = { onPageChange(callback: () => void) { sync = callback; } } as unknown as PluginApi;
searchResults(api).install();
const button = () => row.querySelector<HTMLButtonElement>(".dfp-search-preview")!;
const filter = (label: string) => [...document.querySelectorAll<HTMLButtonElement>(".dfp-search-filter")].find(b => b.textContent === label)!;
const fireInput = () => input.dispatchEvent(new window.Event("input", { bubbles: true }));

console.log("\n── result layout and idle observer behavior ────────────────────");
eq(requests.length, 0, "installing and enhancing results never prefetches replies");
eq(document.querySelectorAll(".dfp-search-filters").length, 1, "one quick filter group mounts beside native filters");
eq(document.querySelectorAll(".dfp-search-filter").length, 5, "visible controls cover solved, unsolved, date, title and bookmarks");
eq(filter("Solved").getAttribute("aria-pressed"), "true", "filter state reflects existing query syntax");
eq(button().getAttribute("aria-expanded"), "false", "preview begins collapsed");
check(row.hasAttribute("data-dfp-search-layout"), "only verified result rows receive the enhanced layout");
check(native.every(({ node, parent }) => node.isConnected && node.parentElement === parent), "framework-owned nodes remain intact in their original parents");
const meta = row.querySelector(".dfp-search-meta")!.textContent!;
for (const value of ["By builder", "Sep 15", "Reply #42", "Solved", "Closed", "Old example"]) check(meta.includes(value), `metadata exposes ${value}`);
check(!meta.includes(" - "), "date separator is not copied into metadata");
eq(row.querySelector(".search-link")?.textContent, "Datastore help", "title and status content is retained");

const mutations: MutationRecord[] = [];
const meter = new window.MutationObserver(records => mutations.push(...records));
meter.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
row.setAttribute("data-test", "meter");
await settle();
mutations.push(...meter.takeRecords());
check(mutations.length > 0, "mutation meter is calibrated against a real write");
mutations.length = 0;
for (let i = 0; i < 4; i++) { observedDom?.([], {} as MutationObserver); frames.shift()?.(performance.now()); }
await settle();
mutations.push(...meter.takeRecords());
eq(mutations.length, 0, "repeated registered DOM sync produces no writes or observer loop");
meter.disconnect();

console.log("\n── exact reply expands without route or scroll changes ────────");
button().click();
eq(requests.length, 1, "Preview makes one request after repeated sync");
eq(requests[0]?.href, "/posts/by_number/123/42.json", "result preview fetches matched reply 42, not topic post 1");
eq(button().getAttribute("aria-expanded"), "true", "toggle exposes expanded state");
eq(button().getAttribute("aria-controls"), row.querySelector(".dfp-post-preview")?.id, "toggle identifies the controlled panel");
check(row.querySelector(".dfp-post-preview")?.parentElement === row.querySelector(".fps-topic"), "panel expands within its result outside native links");
eq(routes.length, 0, "preview never routes away from results");
eq(location.search, '?q=%22player%20data%22%20status%3Asolved&page=2&expanded=true', "preview retains page and query");
requests[0]!.resolve(reply());
await settle();
eq(row.querySelector(".dfp-post-preview")?.getAttribute("data-state"), "ready", "reply becomes readable inline");
let focused = false;
button().focus = () => { focused = true; };
const escape = new window.Event("keydown", { bubbles: true, cancelable: true });
Object.defineProperty(escape, "key", { value: "Escape" });
row.querySelector(".dfp-post-preview a")!.dispatchEvent(escape);
eq(row.querySelector(".dfp-post-preview"), null, "Escape closes a preview from inside its content");
check(focused, "Escape returns keyboard focus to the toggle");
eq(button().getAttribute("aria-expanded"), "false", "Escape restores collapsed state");
eq(button().getAttribute("aria-controls"), null, "closed panel is no longer referenced");

console.log("\n── pending input, query navigation and recycled result guards ─");
button().click();
const editingRequest = requests.at(-1)!;
input.value = "another query";
fireInput();
check(editingRequest.signal.aborted, "editing query cancels an open preview of old results");
eq(row.querySelector(".dfp-post-preview"), null, "old preview is removed while query is being edited");
check(button().disabled, "old result preview is disabled until the query is submitted or restored");
const beforeEditClick = requests.length;
button().click();
eq(requests.length, beforeEditClick, "even a dispatched click cannot preview an old row for an edited query");
editingRequest.resolve(reply());
await settle();
eq(row.querySelector(".dfp-post-preview"), null, "late response cannot reopen an edited query's preview");
input.value = '"player data" status:solved';
fireInput();
check(!button().disabled, "restoring the submitted query restores the preview action");
filter("Unsolved").click();
const routed = new URL(routes.at(-1)!, "https://devforum.roblox.com");
eq(routed.searchParams.get("q"), '"player data" status:unsolved', "quick filter preserves the complete quoted search");
eq(routed.searchParams.get("expanded"), "true", "quick filters preserve native search options");
eq(routed.searchParams.has("page"), false, "changing a filter starts at the first result page");
eq(document.querySelector(".search-filters")?.textContent, "Native filters", "native advanced search remains available");

button().click();
const navigationRequest = requests.at(-1)!;
location.search = "?q=new";
input.value = "new";
sync();
check(navigationRequest.signal.aborted, "query navigation aborts outstanding requests");
eq(row.querySelector(".dfp-post-preview"), null, "query navigation discards open panels");
navigationRequest.resolve(reply());
await settle();
eq(row.querySelector(".dfp-post-preview"), null, "old query response cannot repopulate a reused result row");
const beforeReuse = requests.length;
const oldButton = button();
anchor.setAttribute("href", "/t/datastore-help/123/1");
oldButton.click();
eq(requests.length, beforeReuse, "reused anchor identity is checked before opening");
sync();
check(row.querySelector(".dfp-search-meta")!.textContent!.includes("Original post"), "post 1 uses the Original post label");
button().click();
const originalRequest = requests.at(-1)!;
eq(originalRequest.href, "/posts/by_number/123/1.json", "updated row previews its new exact post");
row.remove();
sync();
check(originalRequest.signal.aborted, "removed rows dispose outstanding previews");
originalRequest.resolve(reply(1));
await settle();
eq(row.querySelector(".dfp-post-preview"), null, "removed row receives no late content");

document.querySelector(".search-results")!.appendChild(row);
sync();
button().click();
const disabledRequest = requests.at(-1)!;
document.documentElement.removeAttribute("data-dfp");
sync();
check(disabledRequest.signal.aborted, "master off cancels outstanding previews on reconciliation");
eq(document.querySelectorAll(".dfp-search-meta,.dfp-search-actions,.dfp-search-filters,.dfp-post-preview").length, 0, "master off removes all owned search UI");
check(!row.hasAttribute("data-dfp-search-layout"), "master off restores native layout markers");
check(native.every(({ node, parent }) => node.isConnected && node.parentElement === parent), "cleanup retains every native node and parent");
disabledRequest.resolve(reply(1));
await settle();
document.documentElement.setAttribute("data-dfp", "");
location.pathname = "/latest";
sync();
eq(document.querySelector(".dfp-search-filters"), null, "non-search routes never mount search UI");

console.log(`\n${fail ? "FAILED" : "ALL PASS"} (${pass}/${pass + fail} checks)`);
process.exit(fail ? 1 : 0);
