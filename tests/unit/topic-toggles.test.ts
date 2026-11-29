import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { TOGGLE_CLUSTER, mountTopicToggle, unmountTopicToggle, mountReadingSection, unmountReadingSection } from "../../src/discourse/topic-toggles";

/** Real DOM, so the mutation meter can catch a rebuild even when the markup matches. */
function fixture(markup: string) {
  const { document, window } = parseHTML(`<!doctype html><html><body>${markup}</body></html>`);
  let focused: Element | null = null;
  Object.defineProperty(document, "activeElement", { get: () => focused });
  window.HTMLElement.prototype.focus = function () { focused = this; };
  Object.assign(globalThis, { document, window, Node: window.Node });
  window.innerWidth = 390;
  window.innerHeight = 700;
  const trigger = () => document.querySelector<HTMLButtonElement>(".dfp-reading-trigger")!;
  const panel = () => document.querySelector<HTMLElement>(".dfp-reading-panel")!;
  const cluster = () => document.querySelector<HTMLElement>(`.${TOGGLE_CLUSTER}`)!;
  const key = (element: Element, value: string) => {
    const event = new window.Event("keydown", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "key", { value });
    element.dispatchEvent(event);
    return event;
  };
  return { document, window, trigger, panel, cluster, key };
}

const f = fixture('<div class="timeline-footer-controls"></div><div id="topic-footer-buttons"></div>');
let clicks = 0;
const thread = mountTopicToggle("dfp-thread-toggle", "Thread view", () => clicks++)!;
thread.setAttribute("aria-pressed", "true");
const pin = mountTopicToggle("dfp-op-toggle", "Pin post", () => {})!;
pin.disabled = true;
pin.title = "Needs a window at least 1280px wide";
assert.equal(f.cluster().parentElement?.className, "timeline-footer-controls", "the rail is preferred over the footer");
assert.equal(thread.parentElement?.className, "dfp-reading-controls", "real controls collect inside the reading panel");
assert.equal(f.document.querySelectorAll(".dfp-reading-trigger").length, 1, "all controls share one trigger");
assert.equal(f.trigger().textContent, "Topic tools", "the trigger names the topic controls");
assert.equal(f.trigger().getAttribute("aria-controls"), f.panel().id, "trigger names its controlled panel");
assert.equal(f.panel().hidden, true, "the panel starts collapsed");
f.trigger().getBoundingClientRect = () => ({ left: 300, right: 378, top: 640, bottom: 676, width: 78, height: 36 }) as DOMRect;
f.panel().getBoundingClientRect = () => ({ width: 320, height: 400 }) as DOMRect;
f.trigger().click();
assert.equal(f.panel().hidden, false, "click opens the reading panel");
assert.equal(f.trigger().getAttribute("aria-expanded"), "true", "expanded state is exposed");
assert.equal(f.panel().style.left, "58px", "panel stays within a narrow viewport");
assert.equal(f.panel().style.top, "232px", "panel opens above a low trigger without falling offscreen");
f.key(f.trigger(), "ArrowDown");
assert.equal(f.document.activeElement, thread, "ArrowDown moves focus to the first enabled control");
assert.equal(f.key(thread, "Escape").defaultPrevented, true, "Escape is handled only for an open disclosure");
assert.equal(f.panel().hidden, true, "Escape closes the panel");
assert.equal(f.document.activeElement, f.trigger(), "Escape restores trigger focus");
assert.equal(f.key(f.trigger(), "Escape").defaultPrevented, false, "closed disclosure does not intercept Escape");
f.trigger().click();
f.document.body.dispatchEvent(new f.window.Event("pointerdown", { bubbles: true }));
assert.equal(f.panel().hidden, true, "outside pointer interaction closes without taking over its action");
f.trigger().click();
f.document.body.dispatchEvent(new f.window.Event("focusin", { bubbles: true }));
assert.equal(f.panel().hidden, true, "tabbing outside closes the disclosure");

let mutations: MutationRecord[] = [];
const meter = new f.window.MutationObserver((records) => mutations.push(...records));
meter.observe(f.document.documentElement, { subtree: true, childList: true, attributes: true });
for (let i = 0; i < 5; i++) {
  assert.equal(mountTopicToggle("dfp-thread-toggle", "Different label", () => {}), thread);
  mountTopicToggle("dfp-op-toggle", "Pin post", () => {});
}
await Promise.resolve(); mutations.push(...meter.takeRecords());
assert.equal(mutations.length, 0, "steady-state mounting creates no observer mutations");
thread.click();
assert.equal(clicks, 1, "repeated mounting keeps the original click handler exactly once");
assert.equal(thread.textContent, "Thread view", "a module's own label is not overwritten");
assert.equal(thread.getAttribute("aria-pressed"), "true", "checked state is preserved");
meter.disconnect();

// The entire owned group moves before the old rail is destroyed.
const nav = f.document.createElement("div"); nav.className = "topic-navigation with-topic-progress";
nav.innerHTML = '<div id="topic-progress-wrapper"></div>';
f.document.body.append(nav);
f.document.querySelector(".timeline-footer-controls")!.className = "old-rail";
mountTopicToggle("dfp-thread-toggle", "Thread view", () => {});
assert.equal(f.cluster().nextElementSibling?.id, "topic-progress-wrapper", "narrow group sits before the native progress pill");
assert.equal(f.document.querySelector(".dfp-op-toggle"), pin, "moving the group preserves sibling controls too");
assert.equal(pin.disabled, true, "moving preserves disabled state");
assert.equal(pin.title, "Needs a window at least 1280px wide", "moving preserves the disabled explanation");
const rail = f.document.createElement("div"); rail.className = "timeline-footer-controls"; f.document.body.append(rail);
mountTopicToggle("dfp-thread-toggle", "Thread view", () => {});
assert.equal(f.cluster().parentElement, rail, "widening re-homes the same group to the rail");
assert.equal(f.document.querySelector(".dfp-thread-toggle"), thread, "widening preserves the actual button");

const section = mountReadingSection("dfp-key-replies")!;
assert.equal(section.parentElement, f.panel(), "key replies share the same disclosure");
unmountTopicToggle("dfp-thread-toggle"); unmountTopicToggle("dfp-op-toggle");
assert.ok(f.cluster(), "key replies keep the disclosure alive without other controls");
unmountReadingSection("dfp-key-replies");
assert.equal(f.cluster(), null, "the last section removes the empty disclosure");

const footer = fixture('<div id="topic-footer-buttons"><div class="topic-footer-main-buttons"></div></div>');
mountTopicToggle("dfp-quiet-toggle", "Quiet (3)", () => {});
assert.equal(footer.cluster().parentElement?.className, "topic-footer-main-buttons", "footer main buttons are the last available home");
const bare = fixture('<div id="topic-footer-buttons"></div>');
mountTopicToggle("dfp-quiet-toggle", "Quiet (3)", () => {});
assert.equal(bare.cluster().parentElement?.id, "topic-footer-buttons", "bare footer also works");
const absent = fixture('<div class="post-stream"></div>');
assert.equal(mountTopicToggle("dfp-quiet-toggle", "Quiet (3)", () => {}), null, "unknown pages receive no reading UI");
assert.equal(absent.cluster(), null, "no empty wrapper is left behind");
console.log("ALL PASS (reading disclosure: shared controls, focus, dismissal, movement, state preservation, geometry and zero-mutation steady state)");
