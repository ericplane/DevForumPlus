import { strict as assert } from "node:assert";
import { parseHTML } from "linkedom";
import { quietReplies, saysNothing } from "../../src/discourse/modules/quiet-replies";
import { primeTopic } from "../../src/discourse/topic-data";
import type { PluginApi } from "../../src/discourse/types";

// The installed module and its shared MutationObserver, on a linkedom page.
const { window, document } = parseHTML("<!doctype html><html><body></body></html>");
const frames: FrameRequestCallback[] = [];
const pageChanges: (() => void)[] = [];
const location = { origin: "https://devforum.roblox.com", pathname: "/t/example/100" };

// linkedom targets childList records at the observed root, not the changed parent,
// and adds attribute records; this wrapper makes both match a browser.
const observers: BrowserMutationObserver[] = [];
class BrowserMutationObserver {
  private root: Node | null = null;
  private parents = new WeakMap<Node, Node>();
  private observer: MutationObserver;

  constructor(callback: MutationCallback) {
    observers.push(this);
    this.observer = new window.MutationObserver((records) => {
      const adjusted = records.filter((record) => record.type === "childList").map((record) => ({
        ...record,
        target: record.addedNodes[0]?.parentNode ??
          (record.removedNodes[0] ? this.parents.get(record.removedNodes[0]) : undefined) ?? record.target,
      }));
      this.rememberParents();
      if (adjusted.length) callback(adjusted as MutationRecord[], this as unknown as MutationObserver);
    });
  }

  private rememberParents(): void {
    const visit = (node: Node): void => {
      for (const child of node.childNodes) {
        this.parents.set(child, node);
        visit(child);
      }
    };
    if (this.root) visit(this.root);
  }

  observe(target: Node, options: MutationObserverInit): void {
    this.root = target;
    this.rememberParents();
    this.observer.observe(target, options);
  }

  disconnect(): void { this.observer.disconnect(); }
}

const globals: Record<string, unknown> = {
  window,
  document,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  Node: window.Node,
  MutationObserver: BrowserMutationObserver,
  location,
  localStorage: { getItem: () => "1", setItem: () => {} },
  requestAnimationFrame: (fn: FrameRequestCallback) => frames.push(fn),
};
const originals = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(globals)) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

const api = {
  onPageChange: (fn: () => void) => pageChanges.push(fn),
} as unknown as PluginApi;

function mountTopic(id = 100): void {
  location.pathname = `/t/example/${id}`;
  primeTopic(id, JSON.stringify({ id, post_stream: { posts: [] } }));
  document.body.innerHTML = `
    <div class="post-stream">
      <div class="topic-post topic-owner"><article id="post_1"><div class="cooked">thanks</div></article></div>
      <div class="topic-post"><article id="post_2"><div class="cooked">thanks</div></article></div>
    </div>
    <div class="topic-timeline"><div class="timeline-footer-controls"></div></div>`;
}
const article = () => document.querySelector("#post_2")!;
const cooked = () => article().querySelector(".cooked")!;
const folded = () => article().parentElement!.classList.contains("dfp-quiet");
const foldLine = () => article().parentElement!.querySelector(".dfp-quiet-fold");

async function settle(): Promise<void> {
  // Records land on a microtask and the watcher runs on a frame, so run a few passes.
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
    const pending = frames.splice(0);
    for (const fn of pending) fn(0);
  }
  assert.equal(frames.length, 0, "a settled fold must not queue frames forever");
}

try {
  assert.equal(saysNothing("thanks!"), true);
  for (const useful of ["Use RunService instead", "thanks, but it still errors", "no", "still broken on mobile"]) {
    assert.equal(saysNothing(useful), false, `keep substantive reply: ${useful}`);
  }

  mountTopic();
  quietReplies(api).install();
  await settle();
  assert.equal(folded(), true, "an ordinary thanks reply starts folded");
  assert.ok(foldLine(), "the fold has a visible expansion control");
  assert.equal(document.querySelector("#post_1")!.parentElement!.classList.contains("dfp-quiet"), false,
    "the opening post is protected");

  cooked().textContent = "Use RunService instead";
  await settle();
  assert.equal(folded(), false, "editing a folded reply into an answer reveals it");
  assert.equal(foldLine(), null, "the obsolete fold control is removed");

  // A mutation outside the cooked body must not rescan a cached visible reply.
  const visibleBody = cooked();
  const originalQuery = visibleBody.querySelector;
  let bodyScans = 0;
  visibleBody.querySelector = function (...args: Parameters<typeof originalQuery>) {
    bodyScans++;
    return originalQuery.apply(this, args);
  };
  document.querySelector(".timeline-footer-controls")!.appendChild(document.createElement("span"));
  await settle();
  assert.equal(bodyScans, 0, "unrelated DOM frames reuse a visible reply's verdict without scanning its body");
  visibleBody.querySelector = originalQuery;

  cooked().textContent = "thanks";
  await settle();
  assert.equal(folded(), true, "editing back to filler gets a fresh verdict");
  cooked().innerHTML = "<code>thanks</code>";
  await settle();
  assert.equal(folded(), false, "adding code reveals a reply even when textContent is unchanged");
  assert.equal(foldLine(), null);

  cooked().innerHTML = "thanks";
  await settle();
  assert.equal(folded(), true);
  cooked().innerHTML = '<a href="https://create.roblox.com/docs">thanks</a>';
  await settle();
  assert.equal(folded(), false, "a newly added useful link protects an earlier fold");

  cooked().outerHTML = '<div class="cooked">Use RunService instead</div>';
  await settle();
  assert.equal(folded(), false, "a replacement cooked element does not inherit its post number's verdict");

  cooked().textContent = "thanks";
  await settle();
  assert.equal(folded(), true);
  article().insertAdjacentHTML("beforeend", '<span class="like-count">5</span>');
  await settle();
  assert.equal(folded(), false, "new likes are rechecked even while the text verdict is cached");
  article().querySelector(".like-count")!.remove();
  await settle();
  assert.equal(folded(), true);
  article().insertAdjacentHTML("beforeend", '<button class="show-replies">1 reply</button>');
  await settle();
  assert.equal(folded(), false, "a newly answered reply is protected");

  // plainText ignores mentions, so wrapping text in one changes the verdict but not
  // textContent; removing it must invalidate the cached result.
  article().querySelector(".show-replies")!.remove();
  cooked().textContent = "Use RunService instead thanks";
  await settle();
  assert.equal(folded(), false);
  cooked().innerHTML = '<span class="mention">Use RunService instead</span> thanks';
  await settle();
  assert.equal(folded(), true, "a same-text structural edit invalidates a cached visible verdict");
  cooked().innerHTML = "Use RunService instead thanks";
  await settle();
  assert.equal(folded(), false, "a same-text structural edit invalidates a cached positive verdict");

  cooked().innerHTML = "thanks<span> Use RunService instead</span>";
  await settle();
  assert.equal(folded(), false);
  cooked().lastElementChild!.remove();
  await settle();
  assert.equal(folded(), true, "removing content invalidates the original body's visible verdict");

  mountTopic(101);
  for (const fn of pageChanges) fn();
  await settle();
  assert.equal(folded(), true, "another topic's reply #2 is classified independently");
  location.pathname = "/t/example/101/2";
  for (const fn of pageChanges) fn();
  await settle();
  assert.equal(folded(), false, "following a permalink reveals the target even after it was folded");

  console.log("ALL PASS (quiet replies: edited content, protective markup, reactions, replies and topic changes)");
} finally {
  for (const observer of observers) observer.disconnect();
  for (const [key, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
}
