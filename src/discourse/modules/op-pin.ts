import type { DfpModule } from "../../core/registry";
import type { PluginApi } from "../types";
import { getCurrentTopic, topicIdFromPath } from "../topic-data";
import { onDomChange } from "../dom-watch";
import { mountTopicToggle, unmountTopicToggle } from "../topic-toggles";

// Pins the live opening post beside the replies; the panel is CSS in reading.css,
// which pins post 1's contents, never the article box Discourse measures as you scroll.

const ROOT_FLAG = "data-dfp-op-pin";
const STORAGE_KEY = "dfp:op-pin";

/** Read by reading.css as the pinned panel's left edge. */
const LEFT_VAR = "--dfp-op-left";

/** Below this many posts the panel costs a column and adds nothing. */
const MIN_POSTS = 8;

// Twin of reading.css's `@media (min-width: 1280px)` block; the two must change together.
// Created in install: matchMedia at import breaks importing this file from Node.
let WIDE: MediaQueryList | null = null;

function isWide(): boolean {
  return WIDE?.matches ?? true;
}

let enabled = false;

/** The topic whose `posts_count` `worthPinning` currently describes. */
let countedTopic: number | null = null;
let worthPinning = false;

/** `#post_1` with a body: an empty placeholder would pin a blank panel. */
function opIsLive(): boolean {
  const op = document.getElementById("post_1");
  return !!op?.querySelector(".cooked");
}

function sync(): void {
  const onTopic = topicIdFromPath(location.pathname) !== null;
  const on = enabled && onTopic && worthPinning && isWide() && opIsLive();
  document.documentElement.toggleAttribute(ROOT_FLAG, on);

  syncAnchor(on);
  syncButton();
}

/** The stream's left edge: the one number CSS can't compute for the fixed panel. */
function syncAnchor(pinned: boolean): void {
  const root = document.documentElement;
  if (!pinned) {
    root.style.removeProperty(LEFT_VAR);
    return;
  }
  const stream = document.getElementById("post_1")?.closest(".post-stream");
  if (!stream) return;
  const next = `${Math.round(stream.getBoundingClientRect().left)}px`;
  if (root.style.getPropertyValue(LEFT_VAR) !== next) root.style.setProperty(LEFT_VAR, next);
}

/** Refreshes the `posts_count` gate, claiming the topic before the await. */
async function refreshGate(): Promise<void> {
  const id = topicIdFromPath(location.pathname);
  if (id === null) {
    countedTopic = null;
    worthPinning = false;
    sync();
    return;
  }
  if (countedTopic === id) return;

  countedTopic = id;
  worthPinning = false;
  sync();

  const topic = await getCurrentTopic();
  if (countedTopic !== id) return;
  worthPinning = (topic?.posts_count ?? 0) >= MIN_POSTS;
  // Mount here: the gate only opens after this await, and syncButton needs a button.
  mountToggle();
  sync();
}

function setEnabled(on: boolean): void {
  enabled = on;
  try {
    localStorage.setItem(STORAGE_KEY, on ? "1" : "0");
  } catch {
    // Storage blocked: the toggle still works, it just isn't remembered.
  }
  sync();
}

/** The control dims with a reason rather than vanishing; post 1 can't be loaded back. */
function syncButton(): void {
  const btn = document.querySelector<HTMLButtonElement>(".dfp-op-toggle");
  if (!btn) return;
  const live = opIsLive();
  const wide = isWide();
  const on = document.documentElement.hasAttribute(ROOT_FLAG);

  btn.disabled = !live || !wide;
  btn.setAttribute("aria-pressed", String(on));
  btn.title = !wide
    ? "Needs a window at least 1280px wide to pin"
    : !live
      ? "The opening post is not loaded this far down the topic — scroll to the top to pin it"
      : enabled
        ? "Unpin the opening post"
        : "Keep the opening post beside the replies";
}

/** Gated on topic length only; syncButton dims it while post 1 is unloaded. */
function mountToggle(): void {
  if (!worthPinning) return;
  // Narrow with no rail to dim in: the button could only ever be disabled, so drop it.
  if (!isWide() && !document.querySelector(".timeline-footer-controls")) {
    unmountTopicToggle("dfp-op-toggle");
    return;
  }
  mountTopicToggle("dfp-op-toggle", "Pin original post", () => setEnabled(!enabled));
  syncButton();
}

export function opPin(api: PluginApi): DfpModule {
  return {
    id: "op-pin",
    budgetMs: 80,

    install() {
      const wide = matchMedia("(min-width: 1280px)");
      WIDE = wide;

      try {
        enabled = localStorage.getItem(STORAGE_KEY) === "1";
      } catch {
        enabled = false;
      }

      api.onPageChange(() => {
        void refreshGate();
        mountToggle();
      });

      // Posts load and re-render without a route change.
      // No loop: topic-toggles.ts writes nothing on a steady-state pass.
      onDomChange(() => {
        mountToggle();
        sync();
      });

      // Crossing 1280px isn't a DOM change, so the observer never sees it.
      wide.addEventListener("change", () => {
        mountToggle();
        sync();
      });

      void refreshGate();
      mountToggle();
    },
  };
}
