import type { DfpModule } from "../../core/registry";
import { resolveContainer, type Container } from "../container";
import { onDomChange } from "../dom-watch";
import type { DiscourseTopic, PluginApi } from "../types";

const DAY = 86_400_000;
const STALE_AFTER = 365 * DAY;
const BUSY_REPLIES = 25;

// Semantic classes on topic-list rows from the list payload, and pinned rows kept on top.

/** Refreshed each minute; rows don't need finer resolution. */
let nowMs = Date.now();
let clock: ReturnType<typeof setInterval> | undefined;

function parseTime(value: string | undefined): number | null {
  if (!value) return null;
  const t = Date.parse(value);
  return Number.isNaN(t) ? null : t;
}

export function classesFor(topic: DiscourseTopic, now: number): string[] {
  const out: string[] = [];

  if (topic.has_accepted_answer || topic.accepted_answer) out.push("dfp-solved");

  const lastActivity = parseTime(topic.bumped_at) ?? parseTime(topic.last_posted_at);
  if (lastActivity !== null && now - lastActivity > STALE_AFTER) out.push("dfp-stale");

  const replies = topic.reply_count ?? (topic.posts_count ?? 1) - 1;
  if (replies >= BUSY_REPLIES) out.push("dfp-busy");

  if (topic.closed) out.push("dfp-closed");

  return out;
}

// ── Pinned rows stay pinned ─────────────────────────────────────────────────

/** The pin as this reader sees it: pinned, and not unpinned by them. */
const isPinned = (t: { pinned?: boolean; unpinned?: boolean }): boolean =>
  !!t.pinned && !t.unpinned;

/** Pinned rows first, or null if already so; "See N new topics" inserts above the pins. */
export function pinnedFirst<T extends { pinned?: boolean; unpinned?: boolean }>(
  topics: readonly T[],
): T[] | null {
  let seenUnpinned = false;
  let needs = false;
  for (const t of topics) {
    if (isPinned(t)) {
      if (seenUnpinned) {
        needs = true;
        break;
      }
    } else {
      seenUnpinned = true;
    }
  }
  if (!needs) return null;
  return [...topics.filter(isPinned), ...topics.filter((t) => !isPinned(t))];
}

/** A native array, with Ember's `setObjects` on builds that have it. */
type TopicListModel = { topics?: DiscourseTopic[] & { setObjects?: (items: DiscourseTopic[]) => void } };

/** The current route's topics and the write that re-renders them. */
export interface CurrentTopics {
  topics: DiscourseTopic[];
  write: (next: DiscourseTopic[]) => void;
}

// From `service:discovery`, spliced; the old controller is a shim that logs deprecations.
// Without the service, older builds use the controller and `setObjects`.
export function currentTopics(container: Container): CurrentTopics | null {
  const discovery = container.lookup("service:discovery") as { currentTopicList?: TopicListModel } | undefined;
  if (discovery) {
    const topics = discovery.currentTopicList?.topics;
    if (!Array.isArray(topics)) return null;
    return { topics, write: (next) => void topics.splice(0, topics.length, ...next) };
  }
  const topics = (container.lookup("controller:discovery/topics") as { model?: TopicListModel } | undefined)?.model?.topics;
  if (!Array.isArray(topics) || typeof topics.setObjects !== "function") return null;
  return { topics, write: (next) => void topics.setObjects!(next) };
}

export function topicListSignals(api: PluginApi): DfpModule {
  return {
    id: "topic-list-signals",
    budgetMs: 80,
    install() {
      nowMs = Date.now();
      clock ??= setInterval(() => {
        nowMs = Date.now();
      }, 60_000);

      api.registerValueTransformer<string[]>("topic-list-item-class", ({ value, context }) => {
        const topic = (context as { topic?: DiscourseTopic }).topic;
        if (!topic) return value;
        // Push, not replace, to keep classes Discourse or a theme added.
        value.push(...classesFor(topic, nowMs));
        return value;
      });

      // Reorder through the model when rows arrive, never the Glimmer-owned DOM.
      const container = resolveContainer(api);
      if (!container) return;
      let restoring = false;
      onDomChange((records) => {
        if (restoring) return;
        const inList = records.some((r) => {
          if (r.addedNodes.length === 0) return false;
          const el = r.target as Element;
          return typeof el.closest === "function" && el.closest("table.topic-list") !== null;
        });
        if (!inList) return;
        const current = currentTopics(container);
        if (!current) return;
        const order = pinnedFirst(current.topics);
        if (!order) return;
        restoring = true;
        try {
          current.write(order);
        } finally {
          restoring = false;
        }
      });
    },
  };
}
