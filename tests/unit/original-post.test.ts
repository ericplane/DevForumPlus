import { parseHTML } from "linkedom";
import { originalPost } from "../../src/discourse/modules/original-post";
import type { PluginApi } from "../../src/discourse/types";

/** Real DOM integration; the fixture supplies only routing, storage, geometry and frames. */
let pass = 0;
let fail = 0;
const check = (ok: boolean, label: string) => {
  ok ? pass++ : fail++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${label}`);
};
const eq = (got: unknown, want: unknown, label: string) =>
  check(got === want, `${label}  →  ${JSON.stringify(got)}`);
const KEY = "dfp:original-return";
const TOPIC = 4301387;

// dom-watch has one observer per page; driving it by hand keeps the fixtures apart.
let domCallback: MutationCallback | undefined;
const frames: FrameRequestCallback[] = [];
class ControlledObserver {
  constructor(callback: MutationCallback) { domCallback = callback; }
  observe() {}
  disconnect() {}
  takeRecords() { return []; }
}
Object.assign(globalThis, {
  MutationObserver: ControlledObserver,
  requestAnimationFrame: (callback: FrameRequestCallback) => frames.push(callback),
});

interface FixtureOptions {
  narrow?: boolean;
  stored?: string;
  unavailableStorage?: boolean;
  router?: "available" | "missing" | "throws";
}

function fixture(path: string, options: FixtureOptions = {}) {
  const { window, document } = parseHTML(`<!doctype html><html><body>
    <header class="d-header"></header>
    <div id="topic-title"><h1 data-topic-id="${TOPIC}">Topic</h1></div>
    <div class="post-stream"></div>
    ${options.narrow
      ? '<div class="topic-navigation with-topic-progress"><div id="topic-progress-wrapper"></div></div>'
      : '<div class="timeline-footer-controls"></div>'}
    </body></html>`);
  const store = new Map<string, string>();
  if (options.stored !== undefined) store.set(KEY, options.stored);
  const routes: string[] = [];
  const fullLoads: string[] = [];
  let sync: () => void = () => {};
  const location = {
    pathname: path,
    assign(href: string) { fullLoads.push(href); location.pathname = href; },
  };
  const sessionStorage = {
    getItem(key: string) {
      if (options.unavailableStorage) throw new Error("storage disabled");
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      if (options.unavailableStorage) throw new Error("storage disabled");
      store.set(key, value);
    },
    removeItem(key: string) {
      if (options.unavailableStorage) throw new Error("storage disabled");
      store.delete(key);
    },
  };
  Object.assign(globalThis, { window, document, location, sessionStorage, innerHeight: 720 });
  Object.defineProperty(window, "require", {
    configurable: true,
    value: options.router === "missing" ? undefined : () => {
      if (options.router === "throws") throw new Error("module loader changed");
      return { default: { routeTo(href: string) { routes.push(href); location.pathname = href; sync(); } } };
    },
  });
  document.querySelector(".d-header")!.getBoundingClientRect = () => ({ bottom: 64 }) as DOMRect;
  const api = { onPageChange(callback: () => void) { sync = callback; } } as unknown as PluginApi;
  originalPost(api).install();
  const button = () => document.querySelector<HTMLButtonElement>(".dfp-original-post");
  const addPost = (n: number, top: number, bottom: number, width = 640) => {
    const wrapper = document.createElement("div");
    wrapper.className = "topic-post";
    const article = document.createElement("article");
    article.id = `post_${n}`;
    article.getBoundingClientRect = () => ({ top, bottom, width, height: bottom - top }) as DOMRect;
    wrapper.appendChild(article);
    document.querySelector(".post-stream")!.appendChild(wrapper);
    return article;
  };
  return { window, document, location, store, routes, fullLoads, button, addPost, sync: () => sync() };
}

console.log("── deep link to original and back, without DOM churn ─────────────");
const deep = fixture(`/t/deep-thread/${TOPIC}/3191`);
eq(deep.button()?.textContent, "Original post", "button mounts on a deep reply");
eq(deep.button()?.closest(".dfp-topic-toggles")?.parentElement?.className, "timeline-footer-controls", "desktop reading group uses the persistent rail");
deep.button()?.click();
eq(deep.routes.at(-1), `/t/${TOPIC}/1`, "original action routes to post 1 in the same topic");
eq(deep.button()?.textContent, "Back #3191", "return action names the deep reply");
eq(JSON.parse(deep.store.get(KEY)!).post, 3191, "deep reply is saved before navigating");
eq(deep.button()?.getAttribute("aria-label"), "Return to reply #3191, where you left off", "return has a descriptive accessible label");

// Counts every mutation, attributes too, so a label or title rewrite is caught.
const observed: MutationRecord[] = [];
const meter = new deep.window.MutationObserver((records: MutationRecord[]) => observed.push(...records));
meter.observe(deep.document.body, { childList: true, subtree: true, attributes: true, characterData: true });
const originalButton = deep.button();
originalButton!.setAttribute("aria-label", "stale label");
domCallback?.([], {} as MutationObserver);
eq(frames.length, 1, "DOM observer schedules exactly one reconciliation frame");
frames.shift()?.(performance.now());
eq(originalButton?.getAttribute("aria-label"), "Return to reply #3191, where you left off",
  "the registered DOM callback reconciles a changed button");
await Promise.resolve();
observed.push(...meter.takeRecords());
check(observed.length > 0, "mutation meter detects actual attribute changes before testing the steady state");
observed.length = 0;
for (let i = 0; i < 4; i++) {
  domCallback?.([], {} as MutationObserver);
  frames.shift()?.(performance.now());
}
await Promise.resolve();
observed.push(...meter.takeRecords());
eq(observed.length, 0, "steady-state DOM sync creates no mutations and cannot feed an observer loop");
check(deep.button() === originalButton, "sync retains the original button and its click listener");
meter.disconnect();
deep.button()?.click();
eq(deep.routes.at(-1), `/t/${TOPIC}/3191`, "Back returns to the exact reply");
eq(deep.routes.length, 2, "repeated sync did not attach duplicate click handlers");
eq(deep.store.has(KEY), false, "return consumes the stored point");
eq(deep.button()?.textContent, "Original post", "normal action is restored after returning");

console.log("\n── the visible reply wins over a lagging address bar ─────────────");
const visible = fixture(`/t/deep-thread/${TOPIC}/44`);
visible.addPost(44, -100, 80); // Ends under the header's reading line.
visible.addPost(45, 90, 400);
visible.addPost(46, 400, 700);
visible.button()?.click();
eq(JSON.parse(visible.store.get(KEY)!).post, 45, "captures the first visible reply below the header");
visible.button()?.click();
eq(visible.routes.at(-1), `/t/${TOPIC}/45`, "Back restores the visible reply, not stale URL reply 44");

const hidden = fixture(`/t/${TOPIC}/80`);
hidden.addPost(1, 0, 400, 0);
hidden.addPost(81, 800, 1100);
hidden.button()?.click();
eq(hidden.button()?.textContent, "Back #80", "hidden and offscreen articles do not replace the URL fallback");

console.log("\n── narrow controls, topic isolation and leaving a topic ───────────");
const narrow = fixture(`/t/${TOPIC}/12`, { narrow: true });
const cluster = narrow.button()?.closest(".dfp-topic-toggles");
eq(cluster?.className, "dfp-topic-toggles", "narrow view mounts a control cluster");
eq(cluster?.nextElementSibling?.id, "topic-progress-wrapper", "cluster sits beside the progress pill");
narrow.button()?.click();
eq(narrow.button()?.textContent, "Back #12", "narrow control supports the same return action");
narrow.location.pathname = "/t/another-thread/9001/77";
narrow.sync();
eq(narrow.button(), null, "old topic DOM cannot display a button for the new route");
eq(narrow.store.has(KEY), false, "cross-topic navigation clears the old return point");
narrow.document.querySelector("#topic-title h1")!.setAttribute("data-topic-id", "9001");
narrow.sync();
eq(narrow.button()?.textContent, "Original post", "new topic starts without the previous topic's return");
narrow.button()?.click();
eq(narrow.routes.at(-1), "/t/9001/1", "new topic action stays in that topic");
eq(JSON.parse(narrow.store.get(KEY)!).post, 77, "new topic records its own reply");
narrow.location.pathname = "/latest";
narrow.sync();
eq(narrow.button(), null, "leaving topic routes removes the control");
eq(narrow.document.querySelector(".dfp-topic-toggles"), null, "empty narrow cluster is cleaned up");
eq(narrow.store.has(KEY), false, "leaving topics clears return storage");

console.log("\n── reload restoration and defensive storage handling ─────────────");
const saved = JSON.stringify({ topic: TOPIC, post: 227, at: Date.now() - 1000 });
const restored = fixture(`/t/${TOPIC}/1`, { stored: saved });
eq(restored.button()?.textContent, "Back #227", "a valid session return point survives a page reload");
restored.button()?.click();
eq(restored.routes.at(-1), `/t/${TOPIC}/227`, "restored Back uses the saved reply");
eq(restored.store.has(KEY), false, "restored return point is consumed");

const badStores = [
  "not JSON", "null", "[]", "{}",
  JSON.stringify({ topic: TOPIC, post: "https://example.com", at: Date.now() - 1000 }),
  JSON.stringify({ topic: TOPIC, post: 1, at: Date.now() - 1000 }),
  JSON.stringify({ topic: TOPIC, post: 2.5, at: Date.now() - 1000 }),
  JSON.stringify({ topic: TOPIC, post: 2, at: Date.now() - 25 * 60 * 60 * 1000 }),
  JSON.stringify({ topic: TOPIC, post: 2, at: Date.now() + 60 * 60 * 1000 }),
  JSON.stringify({ topic: 9001, post: 2, at: Date.now() - 1000 }),
];
for (const [i, stored] of badStores.entries()) {
  const bad = fixture(`/t/${TOPIC}/1`, { stored });
  eq(bad.button()?.textContent, "Original post", `invalid, expired or foreign saved point ${i + 1} is not offered`);
  bad.button()?.click();
  eq(bad.routes.at(-1), `/t/${TOPIC}/1`, `saved point ${i + 1} cannot choose another destination`);
}

const unavailable = fixture(`/t/${TOPIC}/96`, { unavailableStorage: true });
unavailable.button()?.click();
eq(unavailable.button()?.textContent, "Back #96", "storage failure still keeps the current document's return point");
unavailable.button()?.click();
eq(unavailable.routes.at(-1), `/t/${TOPIC}/96`, "in-memory return works when reads, writes and removals all fail");

for (const router of ["missing", "throws"] as const) {
  const fallback = fixture(`/t/${TOPIC}/33`, { router });
  fallback.button()?.click();
  eq(fallback.fullLoads.at(-1), `/t/${TOPIC}/1`, `${router} router falls back to same-origin full navigation`);
  eq(JSON.parse(fallback.store.get(KEY)!).post, 33, `${router} router preserves a return point for the next page`);
}

console.log(`\n${fail ? "FAILED" : "ALL PASS"} (${pass}/${pass + fail} checks)`);
process.exit(fail ? 1 : 0);
