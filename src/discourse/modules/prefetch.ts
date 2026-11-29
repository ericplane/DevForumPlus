import type { DfpModule } from "../../core/registry";
import { mark } from "../../core/perf";
import { TOPIC_HREF, primeTopic } from "../topic-data";
import { MAX_ENTRIES, isFresh, readTopic, writeTopic, type CachedTopic } from "./warm-cache";

// Prefetches topic JSON on hover and serves it by patching XMLHttpRequest.
// Discourse's `ajax` module export is read-only, so the patch sits at the transport.

/** Exported for prefetch.test.ts. */
export const HOVER_DWELL_MS = 120;
const MAX_IN_FLIGHT = 4;
const MAX_PER_MINUTE = 40;
const BACKOFF_MS = 5 * 60_000;

export interface CachedResponse {
  status: number;
  statusText: string;
  body: string;
  contentType: string;
  at: number;
}

const cache = new Map<string, CachedResponse>();
const inFlight = new Map<string, AbortController>();
let recentCount = 0;
let recentWindowStart = 0;
let disabledUntil = 0;

/** Topic payloads only: `/t/{id}.json` and the window around a post, `/t/{id}/{n}.json`. */
export function isPrefetchable(pathname: string): boolean {
  return /^\/t\/\d+(?:\/\d+)?\.json$/.test(pathname);
}

/** The topic id inside a prefetchable path, for handing its body to topic-data. */
function topicIdOf(key: string): number | null {
  const m = /^\/t\/(\d+)/.exec(key);
  return m ? Number(m[1]) : null;
}

/** The JSON Discourse requests when this topic link is clicked, post number included. */
export function prefetchPathFor(pathname: string): string | null {
  const m = TOPIC_HREF.exec(pathname);
  if (!m) return null;
  return m[2] ? `/t/${m[1]}/${m[2]}.json` : `/t/${m[1]}.json`;
}

/** True when only navigation params are set; any other param can change the post stream. */
function hasNavigationQuery(u: URL): boolean {
  for (const name of u.searchParams.keys()) {
    if (name !== "track_visit" && name !== "forceLoad") return false;
  }
  return true;
}

function keyFor(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl, location.origin);
    if (u.origin !== location.origin) return null;
    if (!isPrefetchable(u.pathname)) return null;
    if (!hasNavigationQuery(u)) return null;
    return u.pathname;
  } catch {
    return null;
  }
}

function budgetAllows(): boolean {
  const now = Date.now();
  if (now < disabledUntil) return false;
  if (inFlight.size >= MAX_IN_FLIGHT) return false;

  if (now - recentWindowStart > 60_000) {
    recentWindowStart = now;
    recentCount = 0;
  }
  return recentCount < MAX_PER_MINUTE;
}

/** Respect the user's data preferences before spending their bandwidth. */
function connectionAllows(): boolean {
  const c = (navigator as { connection?: { saveData?: boolean; effectiveType?: string } })
    .connection;
  if (!c) return true;
  if (c.saveData) return false;
  return c.effectiveType !== "2g" && c.effectiveType !== "slow-2g";
}

/** Puts a body in memory; drops expired entries and keeps to the disk layer's cap. */
function hold(key: string, entry: CachedResponse): void {
  for (const [k, v] of cache) if (!isFresh(v.at)) cache.delete(k);
  cache.delete(key);
  cache.set(key, entry);
  while (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next();
    if (oldest.done) break;
    cache.delete(oldest.value);
  }
}

/** A disk entry into memory, keeping its fetch time so it expires on the same clock. */
export function promote(persisted: CachedTopic): void {
  hold(persisted.path, {
    status: persisted.status,
    statusText: "OK",
    body: persisted.body,
    contentType: persisted.contentType,
    at: persisted.at,
  });
}

/** Single-use, so a later visit gets fresh data; freshness is warm-cache's `isFresh`. */
export function takeFresh(key: string): CachedResponse | null {
  const hit = cache.get(key);
  if (!hit) return null;
  cache.delete(key);
  return isFresh(hit.at) ? hit : null;
}

/** Hand a topic body to topic-data, so its consumers do not fetch it again. */
function share(key: string, body: string): void {
  const id = topicIdOf(key);
  if (id !== null) primeTopic(id, body);
}

/** Warm cache into memory, with no network; true when a fetch would add nothing. */
async function warmFromDisk(topicPath: string): Promise<boolean> {
  if (inFlight.has(topicPath)) return true;
  const held = cache.get(topicPath);
  if (held) {
    if (isFresh(held.at)) return true;
    // Expired: replace it now, or the click is a guaranteed miss.
    cache.delete(topicPath);
  }

  const persisted = await readTopic(topicPath);
  if (!persisted) return false;
  promote(persisted);
  mark(`prefetch:warm-hit:${topicPath}`);
  return true;
}

async function prefetchTopic(topicPath: string): Promise<void> {
  if (await warmFromDisk(topicPath)) return;
  // Another call may have started this fetch during the disk read.
  if (inFlight.has(topicPath)) return;
  if (!budgetAllows() || !connectionAllows()) return;

  const controller = new AbortController();
  inFlight.set(topicPath, controller);
  recentCount++;

  try {
    // `track_visit=false`: a hover must never mark the topic read.
    const res = await fetch(`${topicPath}?track_visit=false`, {
      signal: controller.signal,
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    });

    if (res.status === 429 || res.status >= 500) {
      disabledUntil = Date.now() + BACKOFF_MS;
      return;
    }
    if (!res.ok) return;

    const body = await res.text();
    const contentType = res.headers.get("content-type") ?? "application/json; charset=utf-8";
    const at = Date.now();
    hold(topicPath, { status: res.status, statusText: res.statusText, body, contentType, at });
    void writeTopic({ path: topicPath, body, contentType, status: res.status, at });
    mark(`prefetch:stored:${topicPath}`);
  } catch {
    // Aborted or offline. Neither is worth reporting.
  } finally {
    inFlight.delete(topicPath);
  }
}

type PatchedXhr = XMLHttpRequest & {
  __dfpMethod?: string;
  __dfpUrl?: string;
};

/** Answers an unsent XHR from cache with every field jQuery reads, else sends it. */
function fulfil(xhr: PatchedXhr, cached: CachedResponse, realSend: () => void): boolean {
  try {
    const define = (prop: string, value: unknown) =>
      Object.defineProperty(xhr, prop, { configurable: true, value });

    define("readyState", 4);
    define("status", cached.status);
    define("statusText", cached.statusText || "OK");
    define("responseText", cached.body);
    define("response", cached.body);
    define("responseType", "");
    define("responseURL", new URL(xhr.__dfpUrl ?? "", location.origin).href);
    define("getAllResponseHeaders", () => `content-type: ${cached.contentType}\r\n`);
    define("getResponseHeader", (name: string) =>
      String(name).toLowerCase() === "content-type" ? cached.contentType : null,
    );

    // Let the caller finish wiring handlers before they fire.
    queueMicrotask(() => {
      try {
        xhr.dispatchEvent(new Event("readystatechange"));
        xhr.dispatchEvent(new ProgressEvent("load"));
        xhr.dispatchEvent(new ProgressEvent("loadend"));
      } catch {
        /* handlers own their own failures */
      }
    });

    mark("prefetch:hit");

    // Replay the real request so the server still runs side effects like marking it read.
    void fetch(xhr.__dfpUrl ?? "", {
      credentials: "same-origin",
      headers: { Accept: "application/json" },
      keepalive: true,
    }).catch(() => {});

    return true;
  } catch {
    realSend();
    return true;
  }
}

/** Shares and saves a body Discourse loaded. Disk, not memory: a memory entry
 * would answer Discourse's own refresh of the topic with this old body. */
function keep(xhr: PatchedXhr, key: string): void {
  let body: string;
  let contentType: string;
  try {
    if (xhr.status !== 200) return;
    // `responseText` throws for non-text response types, and this sees every XHR on the page.
    body = xhr.responseText;
    contentType = xhr.getResponseHeader("content-type") ?? "";
  } catch {
    return;
  }
  // A 200 that is not JSON is a login page or an error body, not a topic.
  if (!body || !/json/i.test(contentType)) return;
  share(key, body);
  void writeTopic({ path: key, body, contentType, status: 200, at: Date.now() });
  mark(`prefetch:kept:${key}`);
}

/** Patches XHR `open` and `send`, and returns the undo. Exported for prefetch.test.ts. */
export function installTransport(): () => void {
  const OPEN = XMLHttpRequest.prototype.open;
  const SEND = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (
    this: PatchedXhr,
    method: string,
    url: string | URL,
    ...rest: unknown[]
  ) {
    this.__dfpMethod = String(method).toUpperCase();
    this.__dfpUrl = String(url);
    // eslint-disable-next-line prefer-rest-params
    return OPEN.apply(this, arguments as never);
  } as typeof XMLHttpRequest.prototype.open;

  XMLHttpRequest.prototype.send = function (this: PatchedXhr, body?: unknown) {
    const realSend = () => SEND.call(this, body as XMLHttpRequestBodyInit | null);
    if (this.__dfpMethod !== "GET" || !this.__dfpUrl) return realSend();

    const key = keyFor(this.__dfpUrl);
    if (!key) return realSend();

    const cached = takeFresh(key);
    if (cached) {
      share(key, cached.body);
      fulfil(this, cached, realSend);
      return undefined;
    }

    // Not `load`: the done readystatechange fires before jQuery's `onload` handler.
    // Not `once`, since it also fires for states 2 and 3.
    const onState = () => {
      if (this.readyState !== 4) return;
      this.removeEventListener("readystatechange", onState);
      keep(this, key);
    };
    this.addEventListener("readystatechange", onState);
    return realSend();
  } as typeof XMLHttpRequest.prototype.send;

  return () => {
    XMLHttpRequest.prototype.open = OPEN;
    XMLHttpRequest.prototype.send = SEND;
  };
}

/** Hover intent, delegated so it survives Ember re-renders. Exported for prefetch.test.ts.
 * A tap only warms from disk: a network fetch could not land before the click. */
export function installHoverIntent(): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let armedFor: string | null = null;

  const topicPathFrom = (el: Element): string | null => {
    const link = el.closest<HTMLAnchorElement>("a.title, a.raw-topic-link, .featured-topic a.title");
    if (!link?.href) return null;
    try {
      const u = new URL(link.href, location.origin);
      if (u.origin !== location.origin) return null;
      if (!hasNavigationQuery(u)) return null;
      return prefetchPathFor(u.pathname);
    } catch {
      return null;
    }
  };

  const disarm = () => {
    clearTimeout(timer);
    armedFor = null;
  };

  const abortPending = () => {
    // Only abort work that has not produced anything yet.
    for (const [key, controller] of inFlight) {
      if (!cache.has(key)) controller.abort();
    }
    inFlight.clear();
  };

  document.addEventListener(
    "pointerover",
    (e) => {
      const target = e.target;
      if (!(target instanceof Element)) return;
      const path = topicPathFrom(target);
      if (!path || path === armedFor) return;

      clearTimeout(timer);
      armedFor = path;
      timer = setTimeout(() => void prefetchTopic(path), HOVER_DWELL_MS);
    },
    { passive: true, capture: true },
  );

  document.addEventListener(
    "pointerdown",
    (e) => {
      if (e.pointerType === "mouse") return;
      const target = e.target;
      if (!(target instanceof Element)) return;
      const path = topicPathFrom(target);
      if (!path) return;

      // Cancel the dwell this tap's `pointerover` armed; a long press may never click.
      clearTimeout(timer);
      armedFor = path;
      void warmFromDisk(path);
    },
    { passive: true, capture: true },
  );

  document.addEventListener(
    "pointercancel",
    () => {
      disarm();
      abortPending();
    },
    { passive: true, capture: true },
  );

  document.addEventListener(
    "pointerout",
    (e) => {
      disarm();
      // A lifted finger always fires this; it must not cancel a mouse hover's fetch.
      if (e.pointerType === "touch") return;
      abortPending();
    },
    { passive: true, capture: true },
  );
}

export function prefetch(): DfpModule {
  return {
    id: "prefetch",
    budgetMs: 60,

    isAvailable() {
      const open = Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, "open");
      const send = Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, "send");
      return Boolean(open?.writable && send?.writable);
    },

    install() {
      installTransport();
      installHoverIntent();
    },
  };
}

/** Exposed for the perf overlay. */
export function prefetchStats() {
  return { cached: cache.size, inFlight: inFlight.size, recentCount, disabledUntil };
}
