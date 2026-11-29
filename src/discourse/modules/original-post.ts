import type { DfpModule } from "../../core/registry";
import type { PluginApi } from "../types";
import { TOPIC_HREF, topicIdFromPath } from "../topic-data";
import { onDomChange } from "../dom-watch";
import { mountTopicToggle, unmountTopicToggle } from "../topic-toggles";
import { routeTo } from "../navigation";

const BUTTON = "dfp-original-post";
const STORAGE_KEY = "dfp:original-return";
const MAX_AGE = 24 * 60 * 60 * 1000;

interface ReturnPoint {
  topic: number;
  post: number;
  at: number;
}

/** Store only numeric identifiers, never a URL supplied by the page. */
function readReturnPoint(): ReturnPoint | null {
  try {
    const raw = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "null") as ReturnPoint | null;
    if (
      raw && Number.isSafeInteger(raw.topic) && raw.topic > 0 &&
      Number.isSafeInteger(raw.post) && raw.post > 1 &&
      Number.isFinite(raw.at) && Date.now() - raw.at >= 0 && Date.now() - raw.at < MAX_AGE
    ) return raw;
  } catch {
    // Storage may be unavailable. The in-memory return still works.
  }
  return null;
}

/** The first post visible below the header, measured on click as the URL lags scrolling. */
function currentPost(): number {
  const headerBottom = document.querySelector(".d-header")?.getBoundingClientRect().bottom ?? 0;
  const readingLine = Math.max(0, headerBottom) + 24;
  for (const article of document.querySelectorAll<HTMLElement>(
    ".post-stream > .topic-post > article[id^='post_']",
  )) {
    const rect = article.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0 || rect.bottom <= readingLine || rect.top >= innerHeight) continue;
    const n = Number(/^post_(\d+)$/.exec(article.id)?.[1]);
    if (Number.isSafeInteger(n) && n > 0) return n;
  }
  const n = Number(TOPIC_HREF.exec(location.pathname)?.[2] ?? 1);
  return Number.isSafeInteger(n) && n > 0 ? n : 1;
}

/** A topic button that jumps to the original post and back to where you were. */
export function originalPost(api: PluginApi): DfpModule {
  return {
    id: "original-post",
    budgetMs: 50,
    install() {
      let point = readReturnPoint();

      const remember = (next: ReturnPoint | null) => {
        point = next;
        try {
          if (next) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));
          else sessionStorage.removeItem(STORAGE_KEY);
        } catch {
          // The current document still has its return point.
        }
      };

      const act = () => {
        const id = topicIdFromPath(location.pathname);
        if (id === null) return;
        const back = point?.topic === id ? point.post : 0;
        const post = back || currentPost();
        remember(!back && post > 1 ? { topic: id, post, at: Date.now() } : null);
        sync();
        routeTo(`/t/${id}/${back || 1}`);
      };

      const sync = () => {
        const id = topicIdFromPath(location.pathname);
        if (point && point.topic !== id) remember(null);
        // A route may have changed before the previous topic's DOM is removed.
        const heading = document.querySelector("#topic-title h1[data-topic-id]");
        if (id === null || (heading && Number(heading.getAttribute("data-topic-id")) !== id)) {
          unmountTopicToggle(BUTTON);
          return;
        }
        const btn = mountTopicToggle(BUTTON, "Original post", act);
        if (!btn) return;
        const label = point ? `Back #${point.post}` : "Original post";
        const title = point
          ? `Return to reply #${point.post}, where you left off`
          : "View the original post and keep your place in the replies";
        // This also runs from a DOM observer: unchanged state must write nothing.
        if (btn.textContent !== label) btn.textContent = label;
        if (btn.title !== title) btn.title = title;
        if (btn.getAttribute("aria-label") !== title) btn.setAttribute("aria-label", title);
      };

      api.onPageChange(sync);
      onDomChange(sync);
      sync();
    },
  };
}
