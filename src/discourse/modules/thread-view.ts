import type { DfpModule } from "../../core/registry";
import type { PluginApi } from "../types";
import { getCurrentTopic, topicIdFromPath, type TopicPayload } from "../topic-data";
import { onDomChange } from "../dom-watch";
import { mountTopicToggle } from "../topic-toggles";

// Thread view: indents posts by reply depth via `--dfp-depth`, never moving them,
// since Ember owns and recycles the post stream.

const ROOT_FLAG = "data-dfp-threaded";
const DEPTH_VAR = "--dfp-depth";
const MAX_DEPTH = 6;

/** Depth by post number, capped; a parent not seen yet counts as a root. */
export function depthsFrom(parent: ReadonlyMap<number, number | null>): Map<number, number> {
  const depth = new Map<number, number>();
  const resolve = (n: number, seen = 0): number => {
    const cached = depth.get(n);
    if (cached !== undefined) return cached;
    const up = parent.get(n);
    if (up === null || up === undefined || seen > 24) {
      depth.set(n, 0);
      return 0;
    }
    const d = Math.min(resolve(up, seen + 1) + 1, MAX_DEPTH);
    depth.set(n, d);
    return d;
  };
  for (const n of parent.keys()) resolve(n);
  return depth;
}

/** Kept for the unit test; the runtime uses depthsFrom. */
export function depthMap(topic: TopicPayload): Map<number, number> {
  return depthsFrom(parentsFrom(topic));
}

export function parentsFrom(topic: TopicPayload): Map<number, number | null> {
  const parent = new Map<number, number | null>();
  for (const p of topic.post_stream.posts) {
    parent.set(p.post_number, p.reply_to_post_number ?? null);
  }
  return parent;
}

/** Paints depth; returns database ids of on-screen posts with no reply data yet. */
function paint(depth: Map<number, number>): number[] {
  const unknown: number[] = [];
  for (const article of document.querySelectorAll<HTMLElement>("article[id^='post_']")) {
    const m = /^post_(\d+)$/.exec(article.id);
    if (!m) continue;
    const num = Number(m[1]);
    const host = article.closest<HTMLElement>(".topic-post") ?? article;

    if (!parents.has(num)) {
      const dbId = Number(article.getAttribute("data-post-id"));
      if (Number.isFinite(dbId) && dbId > 0 && !inFlight.has(dbId)) unknown.push(dbId);
      // Flat until its reply data lands, rather than a guessed indent that later jumps.
      host.style.removeProperty(DEPTH_VAR);
      continue;
    }

    const d = depth.get(num) ?? 0;
    if (d > 0) host.style.setProperty(DEPTH_VAR, String(d));
    else host.style.removeProperty(DEPTH_VAR);
  }
  return unknown;
}

/** Database ids already requested, so scrolling does not refetch the same posts. */
const inFlight = new Set<number>();
let parents: Map<number, number | null> = new Map();
let fetchQueued = false;

/** Fetches reply data for on-screen posts the first payload's window didn't cover. */
async function fetchMissing(ids: number[]): Promise<void> {
  const id = topicIdFromPath(location.pathname);
  if (id === null || !ids.length) return;
  const batch = ids.slice(0, 60);
  for (const d of batch) inFlight.add(d);

  const qs = batch.map((d) => `post_ids%5B%5D=${d}`).join("&");
  const res = await fetch(`/t/${id}/posts.json?${qs}`, {
    headers: { Accept: "application/json" },
    credentials: "same-origin",
  }).catch(() => null);
  if (!res?.ok) {
    // Let a failed batch be retried.
    for (const d of batch) inFlight.delete(d);
    return;
  }
  const data = (await res.json().catch(() => null)) as {
    post_stream?: { posts?: { post_number: number; reply_to_post_number: number | null }[] };
  } | null;
  const posts = data?.post_stream?.posts ?? [];
  if (!posts.length) return;
  // The route may have changed while the request was in flight.
  if (topicIdFromPath(location.pathname) !== id) return;

  for (const p of posts) parents.set(p.post_number, p.reply_to_post_number ?? null);
  depth = depthsFrom(parents);
  paint(depth);
}

function clearPaint(): void {
  for (const host of document.querySelectorAll<HTMLElement>(".topic-post")) {
    host.style.removeProperty(DEPTH_VAR);
  }
}

void depthMap;

let enabled = false;
let currentTopic: number | null = null;
let depth: Map<number, number> = new Map();

function apply(): void {
  if (!enabled) return;
  const missing = paint(depth);
  if (!missing.length || fetchQueued) return;
  // One request per frame, not one per mutation.
  fetchQueued = true;
  requestAnimationFrame(() => {
    fetchQueued = false;
    void fetchMissing(paint(depth));
  });
}

async function load(): Promise<void> {
  const id = topicIdFromPath(location.pathname);
  if (id === null) {
    currentTopic = null;
    parents = new Map();
    depth = new Map();
    inFlight.clear();
    clearPaint();
    return;
  }
  if (currentTopic === id && parents.size) {
    apply();
    return;
  }

  // Clear before the await: passes keep running, and post numbers repeat across topics.
  currentTopic = id;
  parents = new Map();
  depth = new Map();
  inFlight.clear();
  clearPaint();

  const topic = await getCurrentTopic();
  if (!topic || currentTopic !== id) return;
  parents = parentsFrom(topic);
  depth = depthsFrom(parents);
  apply();
}

function setEnabled(on: boolean): void {
  enabled = on;
  document.documentElement.toggleAttribute(ROOT_FLAG, on);
  try {
    localStorage.setItem("dfp:thread-view", on ? "1" : "0");
  } catch {
    // Storage blocked: the toggle still works, it just isn't remembered.
  }
  if (on) void load();
  else clearPaint();
  syncButton();
}

function syncButton(): void {
  const btn = document.querySelector<HTMLElement>(".dfp-thread-toggle");
  if (!btn) return;
  btn.setAttribute("aria-pressed", String(enabled));
  btn.title = enabled ? "Show replies flat" : "Show reply depth";
}

/** syncButton runs every pass, since the helper may have re-homed an existing button. */
function mountToggle(): void {
  mountTopicToggle("dfp-thread-toggle", "Thread view", () => setEnabled(!enabled));
  syncButton();
}

export function threadView(api: PluginApi): DfpModule {
  return {
    id: "thread-view",
    budgetMs: 100,

    install() {
      try {
        enabled = localStorage.getItem("dfp:thread-view") === "1";
      } catch {
        enabled = false;
      }
      if (enabled) document.documentElement.toggleAttribute(ROOT_FLAG, true);

      api.onPageChange(() => {
        mountToggle();
        void load();
      });

      // Posts load and re-render without a route change, so repaint each pass.
      onDomChange(() => {
        mountToggle();
        apply();
      });

      mountToggle();
      void load();
    },
  };
}
