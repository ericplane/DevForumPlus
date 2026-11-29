import { parseHTML } from "linkedom";
import { bylineTime, staleAnswer } from "../../src/discourse/modules/stale-answer";
import { clearTopicCache, primeTopic } from "../../src/discourse/topic-data";
import type { PluginApi } from "../../src/discourse/types";

/** The byline time read (`data-time` in ms, else the title) behind the stale check. */

let pass = 0;
let fail = 0;
const check = (ok: boolean, label: string) => {
  ok ? pass++ : fail++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${label}`);
};
const eq = (got: unknown, want: unknown, label: string) =>
  check(got === want, `${label}  →  ${JSON.stringify(got)}`);

console.log("── data-time ─────────────────────────────────────────────────────");
eq(bylineTime("1768392600000", null), 1768392600000, "ms epoch, as Discourse stamps it");
eq(bylineTime("1768392600000", "Post date"), 1768392600000, "the stamp wins over a title");
eq(bylineTime("abc", null), null, "a non-number is not a date");
eq(bylineTime("", null), null, "empty is not a date");
eq(bylineTime("0", null), null, "zero is a missing value, not 1970");
eq(bylineTime(null, null), null, "nothing rendered → fall through to the payload");

console.log("── title fallback ────────────────────────────────────────────────");
{
  // Discourse's long-date title, as rendered on an English forum.
  const t = bylineTime(null, "Jan 14, 2026 1:10 pm");
  check(t !== null && Number.isFinite(t), `a long-date title parses  →  ${JSON.stringify(t)}`);
  check(t !== null && new Date(t).getFullYear() === 2026, "…to the year it names");
}
// The fixture's placeholder title, which must not be mistaken for a date.
eq(bylineTime(null, "Post date"), null, "a non-date title falls through");
check(bylineTime("abc", "Jan 14, 2026 1:10 pm") !== null, "a bad stamp still lets the title answer");

console.log("── dismissals belong to a topic and post, including after navigation ──");
{
  const { document } = parseHTML("<!doctype html><html><body></body></html>");
  const location = { pathname: "/t/first/100" };
  let decorate: (element: HTMLElement) => void = () => {};
  const globals: Record<string, unknown> = {
    document,
    location,
    requestAnimationFrame: () => 0,
    setTimeout: () => 0,
  };
  const originals = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const api = {
    decorateCookedElement: (fn: typeof decorate) => { decorate = fn; },
  } as unknown as PluginApi;
  const mount = (topic: number, post = 2, byline = true): HTMLElement => {
    location.pathname = `/t/example/${topic}`;
    document.body.innerHTML = `<article id="post_${post}">
      ${byline ? '<div class="post-infos"><a class="post-date"><span class="relative-date" data-time="1262304000000"></span></a></div>' : ""}
      <div class="cooked"><pre><code>wait(1)</code></pre></div></article>`;
    return document.querySelector(".cooked")! as unknown as HTMLElement;
  };
  const notice = () => document.querySelector(".dfp-stale-post");
  try {
    staleAnswer(api).install();
    // Let the initial decorator sweep run on the empty page first.
    await Promise.resolve();
    decorate(mount(100));
    check(notice() !== null, "an old reply using a replaced API gets a notice");
    (document.querySelector(".dfp-stale-post__dismiss") as HTMLElement).click();
    eq(notice(), null, "dismiss removes that notice");
    decorate(mount(100));
    eq(notice(), null, "re-rendering the same topic and reply preserves its dismissal");
    decorate(mount(101));
    check(notice() !== null, "reply #2 in another topic still gets its notice");
    decorate(mount(100, 3));
    check(notice() !== null, "another reply in the original topic is unaffected");
    decorate(mount(100));
    eq(notice(), null, "returning to the original topic retains only its own dismissal");

    const pending = mount(102, 2, false);
    primeTopic(102, JSON.stringify({
      id: 102,
      post_stream: { posts: [{ id: 1022, post_number: 2, created_at: "2010-01-01T00:00:00Z" }] },
    }));
    decorate(pending);
    location.pathname = "/t/example/103";
    for (let i = 0; i < 5; i++) await Promise.resolve();
    eq(notice(), null, "a late payload from the previous topic cannot add a notice after navigation");
  } finally {
    clearTopicCache();
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

console.log("");
if (fail > 0) {
  console.log(`FAILED: ${fail} of ${pass + fail} checks`);
  process.exit(1);
}
console.log(`ALL PASS (${pass}/${pass} checks)`);
