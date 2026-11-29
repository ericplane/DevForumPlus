import type { DfpModule } from "../../core/registry";
import type { PluginApi } from "../types";
import { decorateCooked } from "../decorate";
import { detect } from "../../luau/detect";
import { articleOf, getCurrentTopic, postNumberOf, postsByNumber, topicIdFromPath } from "../topic-data";

// Warns on an old reply whose code uses an API that has since been replaced.
// Only warn/error findings count; info ones are legacy aliases like `:connect()`.

const MARK = "data-dfp-stale";
/** Set once a post is checked, so repeat sweeps skip it. */
const SEEN = "data-dfp-stale-seen";
const YEAR = 365.25 * 24 * 60 * 60 * 1000;

/** Two years: older than most current replacements, such as `task.wait`. */
const STALE_AFTER = 2 * YEAR;

/** Dismissals last until reload. */
const dismissed = new Set<string>();

/** Creation time from the byline's `data-time` (ms), else its locale-dependent title. */
export function bylineTime(dataTime: string | null, title: string | null): number | null {
  const ms = Number(dataTime);
  if (dataTime && Number.isFinite(ms) && ms > 0) return ms;
  const parsed = title ? Date.parse(title) : NaN;
  return Number.isFinite(parsed) ? parsed : null;
}

/** Embedded replies' bylines have no `.post-infos`, so this finds only the post's own. */
function bylineTimeOf(element: HTMLElement): number | null {
  const stamp = articleOf(element)?.querySelector(".post-infos .post-date .relative-date");
  if (!stamp) return null;
  return bylineTime(stamp.getAttribute("data-time"), stamp.getAttribute("title"));
}

function ageText(ms: number): string {
  const years = ms / YEAR;
  if (years >= 2) return `${Math.floor(years)} years old`;
  const months = Math.floor(ms / (30 * 24 * 60 * 60 * 1000));
  return `${months} months old`;
}

function build(postKey: string, age: number, replacements: string[]): HTMLElement {
  const box = document.createElement("div");
  box.className = "dfp-stale-post";
  box.setAttribute(MARK, "1");

  const text = document.createElement("p");
  text.className = "dfp-stale-post__text";
  const list = replacements.slice(0, 3).join(", ");
  text.textContent =
    `This reply is ${ageText(age)} and uses APIs that have since been replaced` +
    (list ? ` — current equivalents: ${list}.` : ".");
  box.appendChild(text);

  const close = document.createElement("button");
  close.type = "button";
  close.className = "dfp-stale-post__dismiss";
  close.setAttribute("aria-label", "Dismiss this notice");
  close.textContent = "Dismiss";
  close.addEventListener("click", () => {
    dismissed.add(postKey);
    box.remove();
  });
  box.appendChild(close);

  return box;
}

function enhance(element: HTMLElement, createdMs: number, postKey: string): void {
  const age = Date.now() - createdMs;
  // Age check first: it spares most posts the costly `detect()`.
  if (!Number.isFinite(age) || age < STALE_AFTER) return;

  const blocks = element.querySelectorAll<HTMLElement>("pre > code");
  if (!blocks.length) return;

  const replacements = new Set<string>();
  let serious = 0;
  for (const code of blocks) {
    for (const f of detect(code.textContent ?? "")) {
      if (f.entry.severity === "info") continue;
      serious++;
      if (f.entry.replacement) replacements.add(f.entry.replacement);
    }
  }
  if (serious === 0) return;

  if (element.previousElementSibling?.hasAttribute?.(MARK)) return;
  element.before(build(postKey, age, [...replacements]));
}

/** Its own catch, since the async payload path runs after `decorateCooked`'s catch. */
function tryEnhance(element: HTMLElement, createdMs: number, postKey: string): void {
  try {
    enhance(element, createdMs, postKey);
  } catch {
    // A malformed snippet must never break the post it is in.
  }
}

export function staleAnswer(api: PluginApi): DfpModule {
  return {
    id: "stale-answer",
    budgetMs: 100,

    install() {
      decorateCooked(
        api,
        (element) => {
          const postNumber = postNumberOf(element);
          // Skip post 1: an old question isn't bad advice.
          if (postNumber === null || postNumber <= 1) return;
          const topicId = topicIdFromPath(location.pathname);
          if (topicId === null) return;
          // Captured now: by the time async work runs, the URL may name another topic.
          const postKey = `${topicId}:${postNumber}`;
          if (dismissed.has(postKey)) return;

          // The sweep visits a post several times; tokenize each one only once.
          if (element.hasAttribute(SEEN)) return;

          const fromByline = bylineTimeOf(element);
          if (fromByline !== null) {
            element.setAttribute(SEEN, "1");
            tryEnhance(element, fromByline, postKey);
            return;
          }

          // Fallback: the topic payload, which holds only the posts Discourse loaded.
          // Claim only once it answers, so a miss can retry on a later sweep.
          void getCurrentTopic().then((topic) => {
            if (!topic || topic.id !== topicId || !element.isConnected) return;
            if (topicIdFromPath(location.pathname) !== topicId) return;
            const created = postsByNumber(topic).get(postNumber)?.created_at;
            const createdMs = created ? Date.parse(created) : NaN;
            if (!Number.isFinite(createdMs)) return;
            if (element.hasAttribute(SEEN)) return;
            element.setAttribute(SEEN, "1");
            if (dismissed.has(postKey)) return;
            tryEnhance(element, createdMs, postKey);
          });
        },
        { id: "dfp-stale-answer", onlyStream: true },
      );
    },
  };
}
