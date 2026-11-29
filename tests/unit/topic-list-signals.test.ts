import { classesFor, currentTopics, pinnedFirst } from "../../src/discourse/modules/topic-list-signals";

/** The topic list's row signals, and the pin order after Discourse's "See N new" insert. */

let pass = 0;
let fail = 0;
const check = (ok: boolean, label: string) => {
  ok ? pass++ : fail++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${label}`);
};
const eq = (got: unknown, want: unknown, label: string) =>
  check(got === want, `${label}  →  ${JSON.stringify(got)}`);

// ── pinnedFirst ─────────────────────────────────────────────────────────────

console.log("── pinnedFirst ───────────────────────────────────────────────────");
const t = (id: string, over: { pinned?: boolean; unpinned?: boolean } = {}) => ({ id, ...over });
const names = (list: readonly { id: string }[] | null) => list?.map((x) => x.id).join(" ") ?? null;

eq(pinnedFirst([t("about", { pinned: true }), t("a"), t("b")]), null, "already pinned-first: nothing to do");
eq(pinnedFirst([t("a"), t("b")]), null, "no pinned rows: nothing to do");
eq(pinnedFirst([]), null, "empty list: nothing to do");
// loadBefore puts the fresh topic at index 0.
eq(names(pinnedFirst([t("fresh"), t("about", { pinned: true }), t("a")])), "about fresh a", "a fresh insert drops back under the pin");
eq(names(pinnedFirst([t("x"), t("p1", { pinned: true }), t("y"), t("p2", { pinned: true })])), "p1 p2 x y", "several pins keep their own order, so does the rest");
// A pin the reader clicked away is Discourse's business, not ours.
eq(pinnedFirst([t("fresh"), t("about", { pinned: true, unpinned: true })]), null, "a topic this reader unpinned sorts like any other");
const input = [t("fresh"), t("about", { pinned: true })];
pinnedFirst(input);
eq(names(input), "fresh about", "the input is not mutated");

// ── classesFor ──────────────────────────────────────────────────────────────

console.log("── classesFor ────────────────────────────────────────────────────");
const now = Date.parse("2026-09-15T12:00:00Z");
const iso = (daysAgo: number) => new Date(now - daysAgo * 86_400_000).toISOString();
const cls = (topic: Parameters<typeof classesFor>[0]) => classesFor(topic, now).join(" ");

eq(cls({ id: 1, bumped_at: iso(1) }), "", "a live, open, unsolved topic carries nothing");
eq(cls({ id: 2, has_accepted_answer: true, bumped_at: iso(1) }), "dfp-solved", "accepted answer");
eq(cls({ id: 3, bumped_at: iso(400) }), "dfp-stale", "over a year since the last bump");
eq(cls({ id: 4, last_posted_at: iso(400) }), "dfp-stale", "…read from last_posted_at when bumped_at is absent");
eq(cls({ id: 5, bumped_at: iso(1), reply_count: 25 }), "dfp-busy", "busy at the threshold");
eq(cls({ id: 6, bumped_at: iso(1), posts_count: 25 }), "", "posts_count counts the opening post: 24 replies is not busy");
eq(cls({ id: 7, bumped_at: iso(1), closed: true }), "dfp-closed", "closed");
eq(cls({ id: 8, has_accepted_answer: true, bumped_at: iso(800), closed: true }), "dfp-solved dfp-stale dfp-closed", "all three, in a stable order");

// ── currentTopics ───────────────────────────────────────────────────────────

console.log("── currentTopics ─────────────────────────────────────────────────");
{
  const topic = (id: number, pinned = false) => ({ id, pinned });
  const asked: string[] = [];
  const container = (registry: Record<string, unknown>) => ({
    lookup: (key: string) => {
      asked.push(key);
      return registry[key];
    },
  });
  /** An array carrying Ember's deprecated extension, which counts and logs its use. */
  let setObjectsCalls = 0;
  const emberArray = <T,>(items: T[]) =>
    Object.assign([...items], {
      setObjects(this: T[], next: T[]) {
        setObjectsCalls++;
        this.splice(0, this.length, ...next);
      },
    });

  // The list belongs to the discovery service; the controller is a shim that logs.
  const tracked = emberArray([topic(1), topic(2, true)]);
  const now = currentTopics(container({ "service:discovery": { currentTopicList: { topics: tracked } }, "controller:discovery/topics": { model: {} } }));
  check(now?.topics === tracked, "the discovery service's topics, the array itself");
  eq(asked.join(" "), "service:discovery", "and the removed controller is never looked up, so its deprecation never logs");
  now!.write([tracked[1]!, tracked[0]!]);
  eq(tracked.map((t) => t.id).join(" "), "2 1", "the write reorders that array in place");
  eq(setObjectsCalls, 0, "with a native splice: the deprecated setObjects is never called");

  // Off a discovery route the service answers undefined, and the shim is not asked.
  asked.length = 0;
  eq(currentTopics(container({ "service:discovery": {}, "controller:discovery/topics": { model: { topics: tracked } } })), null, "off a discovery route: nothing to reorder");
  eq(asked.join(" "), "service:discovery", "still without touching the controller");

  // An older build without the service: the controller's model holds the list.
  const legacy = emberArray([topic(1), topic(2, true)]);
  const then = currentTopics(container({ "controller:discovery/topics": { model: { topics: legacy } } }));
  check(then?.topics === legacy, "no discovery service: the controller's model");
  then!.write([legacy[1]!, legacy[0]!]);
  eq(setObjectsCalls, 1, "written with setObjects, the only write that build re-renders from");
  eq(currentTopics(container({ "controller:discovery/topics": { model: { topics: [topic(1)] } } })), null, "…and left alone when the array cannot be written that way");
  eq(currentTopics(container({})), null, "neither: null, never a throw");
}
console.log("");
if (fail > 0) {
  console.log(`FAILED: ${fail} of ${pass + fail} checks`);
  process.exit(1);
}
console.log(`ALL PASS (${pass}/${pass} checks)`);
