import {
  HOVER_DWELL_MS,
  installHoverIntent,
  installTransport,
  isPrefetchable,
  prefetchPathFor,
  prefetchStats,
  promote,
  takeFresh,
} from "../../src/discourse/modules/prefetch";
import {
  MAX_ENTRIES,
  TTL_MS,
  isFresh,
  readTopic,
  warmCache,
  writeTopic,
  type CachedTopic,
} from "../../src/discourse/modules/warm-cache";
import {
  clearTopicCache,
  getPost,
  getTopic,
  primeTopic,
  type TopicPayload,
} from "../../src/discourse/topic-data";

/** The prefetch transport: memory, freshness, the topic-data hand-off and pointer intent. */

let pass = 0;
let fail = 0;
const check = (ok: boolean, label: string) => {
  ok ? pass++ : fail++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${label}`);
};
const eq = (got: unknown, want: unknown, label: string) =>
  check(got === want, `${label}  →  ${JSON.stringify(got)}`);

const realNow = Date.now;
const T0 = 1_700_000_000_000;
let now = T0;
Date.now = () => now;

const entry = (path: string, at: number) => ({
  path,
  body: `{"id":1,"post_stream":{"posts":[]},"at":${at}}`,
  contentType: "application/json; charset=utf-8",
  status: 200,
  at,
});

try {
  console.log("── promoted entries are served for as long as disk would serve them ──");

  for (const [age, want] of [
    [10_000, true],
    [45_000, true],
    [100_000, false],
  ] as const) {
    now = T0;
    promote(entry("/t/1.json", T0));
    now = T0 + age;
    const served = takeFresh("/t/1.json");
    eq(served !== null, want, `at ${age / 1000}s the click is ${want ? "served" : "a miss"}`);
    eq(isFresh(T0), want, `…and warm-cache's isFresh says the same at ${age / 1000}s`);
    if (served) eq(served.body, entry("/t/1.json", T0).body, "the body served is the promoted one");
  }

  now = T0;
  promote(entry("/t/2.json", T0));
  now = T0 + TTL_MS;
  check(takeFresh("/t/2.json") !== null, "exactly TTL_MS old is still fresh");
  now = T0;
  promote(entry("/t/2.json", T0));
  now = T0 + TTL_MS + 1;
  check(takeFresh("/t/2.json") === null, "one millisecond past TTL_MS is not");
  eq(prefetchStats().cached, 0, "a refused entry is dropped, not left to be refused again");

  console.log("\n── single-use ─────────────────────────────────────────────────────");
  now = T0;
  promote(entry("/t/3.json", T0));
  check(takeFresh("/t/3.json") !== null, "first take serves");
  check(takeFresh("/t/3.json") === null, "second take is a miss — a later visit gets fresh data");

  console.log("\n── the map does not grow without bound ────────────────────────────");
  now = T0;
  promote(entry("/t/4.json", T0));
  now = T0 + TTL_MS + 1;
  promote(entry("/t/5.json", now));
  eq(prefetchStats().cached, 1, "an insert drops what has already expired");
  for (let i = 0; i < MAX_ENTRIES + 5; i++) promote(entry(`/t/${100 + i}.json`, now));
  eq(prefetchStats().cached, MAX_ENTRIES, "…and holds the map to the disk layer's cap");
  check(takeFresh("/t/5.json") === null, "the oldest insert is the one evicted");
  check(takeFresh(`/t/${100 + MAX_ENTRIES + 4}.json`) !== null, "the newest is kept");
  for (let i = 0; i < MAX_ENTRIES + 5; i++) takeFresh(`/t/${100 + i}.json`);

  console.log("\n── prefetchPathFor ────────────────────────────────────────────────");
  eq(prefetchPathFor("/t/some-slug/4301387"), "/t/4301387.json", "slug + topic");
  eq(prefetchPathFor("/t/some-slug/4301387/3191"), "/t/4301387/3191.json", "slug + topic + post");
  eq(prefetchPathFor("/t/4301387/12"), "/t/4301387/12.json", "slug-less form keeps the topic id");
  eq(prefetchPathFor("/t/4301387"), "/t/4301387.json", "slug-less topic");
  eq(prefetchPathFor("/latest"), null, "a list is not a topic");
  eq(prefetchPathFor("/c/help-and-feedback/55"), null, "a category is not a topic");

  console.log("\n── isPrefetchable ─────────────────────────────────────────────────");
  check(isPrefetchable("/t/4301387.json"), "head of thread");
  check(isPrefetchable("/t/4301387/3191.json"), "window around a post");
  check(!isPrefetchable("/t/4301387/posts.json"), "the post-ids window loader is not a topic body");
  check(!isPrefetchable("/message-bus/abc/poll"), "message-bus");
  check(!isPrefetchable("/t/4301387"), "the page, not its JSON");
  check(!isPrefetchable("/latest.json"), "a list");
} finally {
  Date.now = realNow;
}

// ── A disk ──────────────────────────────────────────────────────────────────
// Installed before anything writes, because warm-cache memoises its first open().
type Req<T> = { result: T; onsuccess: (() => void) | null; onerror: (() => void) | null };
const disk = new Map<string, CachedTopic>();
let diskOpens = 0;
let diskReads = 0;
let diskWrites = 0;
const request = <T,>(result: T): Req<T> => {
  const req: Req<T> = { result, onsuccess: null, onerror: null };
  queueMicrotask(() => req.onsuccess?.());
  return req;
};
const store = {
  get: (path: string) => {
    diskReads++;
    return request(disk.get(path));
  },
  put: (row: CachedTopic) => {
    diskWrites++;
    disk.set(row.path, row);
    return request(undefined);
  },
  count: () => request(disk.size),
  clear: () => {
    disk.clear();
    return request(undefined);
  },
  index: () => ({ openCursor: () => request(null) }),
};
const db = {
  objectStoreNames: { contains: () => true },
  createObjectStore: () => ({ createIndex: () => {} }),
  transaction: () => ({ objectStore: () => store }),
};
(globalThis as { indexedDB?: unknown }).indexedDB = {
  open: () => {
    diskOpens++;
    return request(db);
  },
};

console.log("\n── skipped warm-cache install leaves storage off ─────────────────");
disk.set("/t/650.json", entry("/t/650.json", Date.now()));
eq(await readTopic("/t/650.json"), null, "disabled storage does not expose an existing entry");
await writeTopic(entry("/t/651.json", Date.now()));
eq(disk.has("/t/651.json"), false, "disabled storage does not write a new entry");
eq(diskOpens, 0, "disabled reads and writes do not even open IndexedDB");

// ── The hand-off to topic-data ──────────────────────────────────────────────
let fetchCalls = 0;
const fetchUrls: string[] = [];
let status = 200;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL) => {
  fetchCalls++;
  const url = String(input);
  fetchUrls.push(url);
  const n = Number(/\/t\/(\d+)(?:\/\d+)?\.json/.exec(url)?.[1] ?? /\/(\d+)\.json/.exec(url)?.[1]);
  const body = JSON.stringify({ id: n, post_number: n, post_stream: { posts: [] } });
  return new Response(body, { status, headers: { "content-type": "application/json" } });
}) as typeof fetch;

const topicJson = (id: number) =>
  JSON.stringify({
    id,
    post_stream: { posts: [{ id: id * 10, post_number: 1, reply_to_post_number: null }] },
  });

try {
  console.log("\n── primeTopic holds the text; the first ask parses it ─────────────");
  {
    clearTopicCache();
    fetchCalls = 0;
    const body = topicJson(7);
    const realParse = JSON.parse;
    let parses = 0;
    JSON.parse = ((text: string, reviver?: Parameters<typeof realParse>[1]) => {
      if (text === body) parses++;
      return realParse(text, reviver);
    }) as typeof JSON.parse;
    try {
      primeTopic(7, body);
      eq(parses, 0, "priming parses nothing");
      const first = getTopic(7);
      const again = getTopic(7);
      check(first === again, "a second ask shares the first's promise");
      const topic = await first;
      eq(topic?.id, 7, "the answer is the primed body");
      eq(parses, 1, "…parsed once, by the first ask");
      eq(fetchCalls, 0, "…and nothing went to the server");
    } finally {
      JSON.parse = realParse;
    }
  }

  console.log("\n── a primed body that is not a topic sends the ask to the server ──");
  for (const [label, body] of [
    ["JSON without a post stream", '{"errors":["not a topic"]}'],
    ["not JSON at all", "<!doctype html>"],
  ] as const) {
    clearTopicCache();
    fetchCalls = 0;
    primeTopic(8, body);
    const topic = await getTopic(8);
    eq(fetchCalls, 1, `${label}: the ask went to the server`);
    eq(topic?.id, 8, "…and its answer is what came back");
    await getTopic(8);
    eq(fetchCalls, 1, "…and is what stays cached");
  }

  console.log("\n── the transport primes before anything downstream of `load` ──────");
  {
    /** Fires the done state in spec order: readystatechange, load, then loadend. */
    class StandInXhr extends EventTarget {
      readyState = 0;
      status = 0;
      responseText = "";
      sent = false;
      open(_method: string, _url: string): void {
        this.readyState = 1;
      }
      send(_body?: unknown): void { this.sent = true; }
      getResponseHeader(name: string): string | null {
        return name.toLowerCase() === "content-type" ? "application/json; charset=utf-8" : null;
      }
      finish(code: number, body: string): void {
        this.status = code;
        this.responseText = body;
        this.readyState = 4;
        this.dispatchEvent(new Event("readystatechange"));
        this.dispatchEvent(new Event("load"));
        this.dispatchEvent(new Event("loadend"));
      }
    }
    const ORIGINAL_OPEN = StandInXhr.prototype.open;
    const ORIGINAL_SEND = StandInXhr.prototype.send;
    const g = globalThis as { XMLHttpRequest?: unknown; location?: unknown };
    g.XMLHttpRequest = StandInXhr;
    g.location = { origin: "https://devforum.roblox.com" };
    const restore = installTransport();
    try {
      const storageOff = new StandInXhr();
      storageOff.open("GET", "/t/652.json?track_visit=true");
      storageOff.send();
      storageOff.finish(200, topicJson(652));
      await Promise.resolve();
      eq(diskWrites, 0, "prefetch still running cannot write when Warm cache did not install");
      eq(diskOpens, 0, "…and its real topic load does not open the database either");
      eq((await getTopic(652))?.id, 652, "sharing a real response still works without disk storage");

      warmCache().install();
      clearTopicCache();
      fetchCalls = 0;
      const xhr = new StandInXhr();
      xhr.open("GET", "/t/77.json?track_visit=true");
      // jQuery sets onload before send(), so its deferred would ask from here.
      let atLoad: Promise<TopicPayload | null> | null = null;
      xhr.addEventListener("load", () => {
        atLoad = getTopic(77);
      });
      xhr.send();
      xhr.finish(200, topicJson(77));
      check(atLoad !== null, "the load listener ran");
      const topic = await atLoad!;
      eq(topic?.id, 77, "an ask made at load time gets the body the XHR carried");
      eq(fetchCalls, 0, "…and no second request was made for it");
      check(disk.has("/t/77.json"), "installing Warm cache allows real topic loads to persist");

      const deepLink = new StandInXhr();
      deepLink.open("GET", "/t/77/85.json");
      deepLink.send();
      deepLink.finish(200, JSON.stringify({ id: 77, post_stream: { posts: [] }, window: 85 }));
      const primedWindow = (await getTopic(77)) as (TopicPayload & { window?: number }) | null;
      eq(primedWindow?.window, 85, "the numbered form primes too, and the newest body wins");
      eq(fetchCalls, 0, "…still without a request of our own");

      const denied = new StandInXhr();
      denied.open("GET", "/t/78.json");
      denied.send();
      denied.finish(403, '{"errors":["You are not permitted to view the requested resource."]}');
      await getTopic(78);
      eq(fetchCalls, 1, "a 403 primes nothing, so the ask goes to the server");

      // A served request is still replayed so the server marks the topic read.
      fetchCalls = 0;
      promote(entry("/t/79.json", Date.now()));
      const served = new StandInXhr();
      served.open("GET", "/t/79.json?track_visit=true");
      served.send();
      const fromCache = await getTopic(79);
      eq(fromCache?.id, 1, "a served body is primed before send() returns");
      eq(fetchCalls, 1, "…and the one request made is the replay");

      console.log("\n── response-changing queries bypass serving, recording and sharing ──");
      for (const [i, query] of [
        "username_filters=builderman",
        "filter=summary",
        "page=2",
        "show_deleted=true",
        "print=true",
        "include_raw=true",
        "replies_to_post_number=2",
        "filter_upwards_post_id=123",
        "filter_top_level_replies=true",
        "plugin_view=special",
      ].entries()) {
        const id = 700 + i;
        const path = `/t/${id}.json`;
        clearTopicCache();
        promote(entry(path, Date.now()));
        const variant = new StandInXhr();
        variant.open("GET", `${path}?track_visit=true&${query}`);
        variant.send();
        eq(variant.sent, true, `${query}: the filtered request reaches the network`);
        check(takeFresh(path) !== null, "…and leaves the ordinary cached body untouched");
        variant.finish(200, JSON.stringify({ id, post_stream: { posts: [] }, filtered: true }));
        await Promise.resolve();
        eq(disk.has(path), false, "…and cannot overwrite the ordinary disk entry");
        fetchCalls = 0;
        await getTopic(id);
        eq(fetchCalls, 1, "…and cannot prime shared topic data with a filtered subset");
      }

      const draftBody = JSON.stringify({
        id: 730,
        draft: '{"reply":"My unfinished reply"}',
        draft_sequence: 4,
        post_stream: { posts: [] },
      });
      promote({ ...entry("/t/730.json", Date.now()), body: draftBody });
      const navigation = new StandInXhr();
      navigation.open("GET", "/t/730.json?track_visit=true&forceLoad=true");
      navigation.send();
      eq(navigation.sent, false, "normal navigation flags still allow the cached response");
      eq(navigation.responseText, draftBody, "…including the draft and its sequence, unmodified");
      eq(fetchUrls.at(-1), "/t/730.json?track_visit=true&forceLoad=true",
        "…and the replay keeps the exact navigation URL and tracking flags");
    } finally {
      restore();
      delete g.XMLHttpRequest;
      delete g.location;
    }
    check(
      StandInXhr.prototype.open === ORIGINAL_OPEN && StandInXhr.prototype.send === ORIGINAL_SEND,
      "uninstalling puts the prototype back",
    );
  }

  console.log("\n── getPost tells a missing post from a server that did not answer ─");
  {
    fetchCalls = 0;
    status = 200;
    const post = await getPost(77, 3191);
    eq(post?.post_number, 3191, "a 200 answers the post");
    status = 404;
    eq(await getPost(77, 3191), null, "a 404 is the server's answer: null, and the caller keeps it");
    for (const code of [429, 500, 503]) {
      status = code;
      let rejected = false;
      await getPost(77, 3191).catch(() => {
        rejected = true;
      });
      check(rejected, `a ${code} is no answer: rejects, so the caller keeps nothing`);
    }
    status = 200;
  }
} finally {
  globalThis.fetch = realFetch;
  clearTopicCache();
}

// ── Pointer intent: touch, pen, pointercancel and mouse ─────────────────────
{
  console.log("\n── a touch-down promotes the disk entry and asks the network for nothing ──");

  /** Fetches stay pending until landed, so an abort shows on its signal. */
  type PointerHandler = (e: { target: unknown; pointerType: string }) => void;
  const handlers = new Map<string, PointerHandler>();
  class StandInElement {
    constructor(private readonly href: string | null) {}
    closest(): { href: string } | null {
      return this.href ? { href: this.href } : null;
    }
  }
  const g = globalThis as { document?: unknown; location?: unknown; Element?: unknown };
  g.document = { addEventListener: (type: string, fn: PointerHandler) => handlers.set(type, fn) };
  g.location = { origin: "https://devforum.roblox.com" };
  g.Element = StandInElement;

  const signals: AbortSignal[] = [];
  const settle: (() => void)[] = [];
  globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) => {
    fetchCalls++;
    const signal = init?.signal ?? null;
    if (signal) signals.push(signal);
    return new Promise<Response>((resolve, reject) => {
      signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      settle.push(() =>
        resolve(
          new Response('{"id":1,"post_stream":{"posts":[]}}', {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        ),
      );
    });
  }) as typeof fetch;

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  // The stand-in disk answers on microtasks, so a short timer lets the chain run.
  const tick = () => sleep(15);
  const fire = (type: string, pointerType: string, href: string | null) =>
    handlers.get(type)?.({ target: new StandInElement(href), pointerType });
  const topic = (n: number) => `https://devforum.roblox.com/t/some-slug/${n}`;
  const onDisk = (n: number) => disk.set(`/t/${n}.json`, entry(`/t/${n}.json`, Date.now()));
  const latest = () => signals[signals.length - 1];
  /** Lands every fetch still pending; settling an aborted one is a no-op. */
  const land = () => {
    for (const done of settle.splice(0)) done();
  };

  try {
    installHoverIntent();
    check(
      ["pointerover", "pointerdown", "pointercancel", "pointerout"].every((t) => handlers.has(t)),
      "listens for over, down, cancel and out",
    );

    const readsBeforeFilter = diskReads;
    onDisk(511);
    fetchCalls = 0;
    fire("pointerover", "mouse", `${topic(511)}?username_filters=builderman`);
    await sleep(HOVER_DWELL_MS + 40);
    fire("pointerdown", "touch", `${topic(511)}?plugin_view=special`);
    await tick();
    eq(fetchCalls, 0, "filtered and unknown topic links do not start speculative network requests");
    eq(diskReads, readsBeforeFilter, "…or promote an ordinary disk entry for a different view");

    // A tap on a cold cache: over → down → out, inside the dwell.
    fetchCalls = 0;
    fire("pointerover", "touch", topic(501));
    fire("pointerdown", "touch", topic(501));
    await tick();
    eq(fetchCalls, 0, "a touch-down on a cold cache fetches nothing: no request could beat the click");
    fire("pointerout", "touch", topic(501));
    await sleep(HOVER_DWELL_MS + 40);
    eq(fetchCalls, 0, "…and the dwell the tap's own pointerover armed never fires");
    eq(prefetchStats().inFlight, 0, "…so nothing is in flight and nothing was spent");

    // The same tap on a topic an earlier visit left on disk.
    onDisk(502);
    fire("pointerover", "touch", topic(502));
    fire("pointerdown", "touch", topic(502));
    await tick();
    check(takeFresh("/t/502.json") !== null, "a touch-down promotes what disk holds, in time for the click");
    eq(fetchCalls, 0, "…with no request");
    fire("pointerout", "touch", topic(502));

    // A scroll that starts on a title: down → cancel.
    fire("pointerdown", "touch", topic(503));
    fire("pointercancel", "touch", topic(503));
    await tick();
    eq(fetchCalls, 0, "a scroll that starts on a title spends nothing");
    eq(prefetchStats().inFlight, 0, "…and leaves nothing in flight");

    // A pen hovers, so in the air it is a mouse: the dwell fires, leaving aborts.
    fetchCalls = 0;
    fire("pointerover", "pen", topic(505));
    await sleep(HOVER_DWELL_MS + 40);
    eq(fetchCalls, 1, "a hovering pen arms the dwell like a mouse");
    fire("pointerout", "pen", topic(505));
    eq(latest()?.aborted, true, "…and its leaving aborts what has not landed, like a mouse");
    await tick();
    eq(prefetchStats().inFlight, 0, "…and clears it from flight");

    // …and at the down it is a finger.
    fetchCalls = 0;
    onDisk(506);
    fire("pointerdown", "pen", topic(506));
    await tick();
    eq(fetchCalls, 0, "a pen-down is the disk step, not a fetch");
    check(takeFresh("/t/506.json") !== null, "…and promotes what disk holds");

    // The browser taking a gesture aborts what a hover started.
    fetchCalls = 0;
    fire("pointerover", "pen", topic(507));
    await sleep(HOVER_DWELL_MS + 40);
    eq(fetchCalls, 1, "a pen that hovers and then drags had fired the dwell");
    fire("pointercancel", "pen", topic(507));
    eq(latest()?.aborted, true, "…and pointercancel — the browser took the gesture — aborts it");
    await tick();
    eq(prefetchStats().inFlight, 0, "…leaving nothing in flight");

    // The mouse path: dwell arms, leaving aborts, staying lands.
    fetchCalls = 0;
    fire("pointerover", "mouse", topic(508));
    fire("pointerdown", "mouse", topic(508));
    await tick();
    eq(fetchCalls, 0, "a mouse-down is not a prefetch: the dwell decides");
    await sleep(HOVER_DWELL_MS + 40);
    eq(fetchCalls, 1, "…and the dwell fires it");
    fire("pointerout", "mouse", topic(508));
    eq(latest()?.aborted, true, "a mouse leaving aborts what has not landed");
    await tick();
    eq(prefetchStats().inFlight, 0, "…and clears it from flight");

    fetchCalls = 0;
    fire("pointerover", "mouse", topic(509));
    fire("pointerout", "mouse", topic(509));
    await sleep(HOVER_DWELL_MS + 40);
    eq(fetchCalls, 0, "a mouse that leaves inside the dwell fetches nothing");

    fetchCalls = 0;
    fire("pointerover", "mouse", topic(510));
    await sleep(HOVER_DWELL_MS + 40);
    eq(fetchCalls, 1, "a mouse that stays fetches");
    land();
    await tick();
    eq(prefetchStats().inFlight, 0, "…and it lands");
    check(takeFresh("/t/510.json") !== null, "…held for the click: the network step the split left whole");

    fetchCalls = 0;
    fire("pointerdown", "touch", null);
    await tick();
    eq(fetchCalls, 0, "a touch-down off a topic link does nothing");
  } finally {
    globalThis.fetch = realFetch;
    delete g.document;
    delete g.location;
    delete g.Element;
    land();
  }
}

console.log(`\n${fail === 0 ? "ALL PASS" : fail + " FAILING"} (${pass}/${pass + fail} checks)`);
process.exit(fail === 0 ? 0 : 1);
