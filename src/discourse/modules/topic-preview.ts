import { agoLabel } from "../../core/age";
import type { DfpModule } from "../../core/registry";
import type { PluginApi } from "../types";
import { decorateCooked } from "../decorate";
import { categoryColor, loadCategories, type SiteCategory } from "../site-data";
import {
  TOPIC_HREF,
  acceptedAnswers,
  getPost,
  getTopic,
  topicIdFromPath,
  type PostSummary,
  type TopicPayload,
} from "../topic-data";

// Hover card for links to other DevForum topics, from the shared same-origin topic cache.
// Any anchor with `data-dfp-topic` (and optionally `data-dfp-post`) gets the card.

/** Claimed on the `.cooked` root, so a repeat sweep costs one attribute read. */
const SCANNED = "data-dfp-topic-scan";

/** The topic id, and the post number when the link names one. */
const TOPIC = "data-dfp-topic";
const TOPIC_POST = "data-dfp-post";

/** Same delay as docs-card and asset-preview. */
const OPEN_DELAY = 220;

const YEAR_MS = 315_576e5;
/** Same threshold as stale-answer.ts. */
const STALE_MS = 2 * YEAR_MS;

// ── Marking links ───────────────────────────────────────────────────────────

/** Marks the topic links in a post, keeping their text and href as written. */
function mark(root: HTMLElement): number {
  const here = topicIdFromPath(location.pathname);
  let found = 0;

  for (const a of root.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    if (a.hasAttribute(TOPIC)) continue;
    // Oneboxes already preview their topic; quote backlinks are kept on purpose.
    if (a.closest("pre, aside.onebox")) continue;
    // Same-origin only. `a.href` is resolved, so a relative `/t/…` works too.
    if (a.origin !== location.origin) continue;

    // The same pattern prefetch.ts uses, so a marked link is also a warmed one.
    const m = TOPIC_HREF.exec(a.pathname);
    if (!m) continue;
    const id = Number(m[1]);
    if (!Number.isFinite(id)) continue;
    // A link to this topic is only worth a card when it names a post.
    if (id === here && !m[2]) continue;

    a.setAttribute(TOPIC, String(id));
    if (m[2]) a.setAttribute(TOPIC_POST, m[2]);
    found++;
  }
  return found;
}

// ── Building the card ───────────────────────────────────────────────────────

/** Post HTML to text via an inert DOMParser document, whose nodes are never inserted. */
function asText(html: string): string {
  try {
    const doc = new DOMParser().parseFromString(html, "text/html");
    return (doc.body.textContent ?? "").replace(/\s+/g, " ").trim();
  } catch {
    return "";
  }
}

function ago(iso: string | undefined): { text: string; ms: number } | null {
  if (!iso) return null;
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return null;
  const ms = Date.now() - then;
  return { text: agoLabel(ms), ms };
}

function badge(text: string, kind: string): HTMLElement {
  const el = document.createElement("span");
  el.className = `dfp-topic-card__badge dfp-topic-card__badge--${kind}`;
  el.textContent = text;
  return el;
}

/** The card, from elements and text only; view and like counts are left out on purpose. */
function build(
  topic: TopicPayload,
  postNumber: number | null,
  post: PostSummary | null,
  category: SiteCategory | null,
): HTMLElement {
  const card = document.createElement("div");
  card.className = "dfp-topic-card";

  const title = document.createElement("div");
  title.className = "dfp-topic-card__title";
  title.textContent = topic.title ?? "Topic";
  card.appendChild(title);

  const created = ago(topic.created_at);
  const active = ago(topic.last_posted_at);

  const badges = document.createElement("div");
  badges.className = "dfp-topic-card__badges";
  // Only the dot takes the category colour: server colours skip the contrast checks.
  if (category?.name) {
    const el = badge(category.name, "category");
    const dot = document.createElement("span");
    dot.className = "dfp-topic-card__dot";
    const color = categoryColor(category.color);
    if (color) dot.style.background = color;
    el.prepend(dot);
    badges.appendChild(el);
  }
  const answer = acceptedAnswers(topic)[0];
  if (answer) {
    const by = answer.username;
    badges.appendChild(badge(by ? `Solved by ${by}` : "Solved", "solved"));
  }
  // Stale by last activity, not creation: an old question answered recently is current.
  const stale = active !== null && active.ms > STALE_MS;
  if (stale) {
    badges.appendChild(badge(`Last active ${active.text}`, "stale"));
  }
  if (topic.closed) badges.appendChild(badge("Closed", "closed"));
  if (topic.archived) badges.appendChild(badge("Archived", "closed"));
  if (badges.childElementCount) card.appendChild(badges);

  const bits: string[] = [];
  const replies = (topic.posts_count ?? 1) - 1;
  if (replies >= 0) bits.push(replies === 1 ? "1 reply" : `${replies} replies`);
  if (created) bits.push(`asked ${created.text}`);
  // The stale badge already shows last activity.
  if (active && !stale && (!created || active.text !== created.text)) bits.push(`active ${active.text}`);
  if (postNumber !== null) bits.push(`post #${postNumber}`);
  if (bits.length) {
    const meta = document.createElement("div");
    meta.className = "dfp-topic-card__meta";
    meta.textContent = bits.join(" · ");
    card.appendChild(meta);
  }

  // Only the linked post's own words, never a fallback to the opening post.
  const body = post ? asText(post.cooked ?? "") : "";
  if (post && body) {
    const excerpt = document.createElement("div");
    excerpt.className = "dfp-topic-card__excerpt";
    const who = post.username;
    excerpt.textContent = who && post.post_number !== 1 ? `${who}: ${body}` : body;
    card.appendChild(excerpt);
  }

  return card;
}

/** The quoted post: from the loaded window, else Discourse's `/posts/by_number` route. */
async function postFor(
  id: number,
  topic: TopicPayload,
  postNumber: number,
): Promise<PostSummary | null> {
  const posts = topic.post_stream?.posts ?? [];
  return posts.find((p) => p.post_number === postNumber) ?? (await getPost(id, postNumber));
}

// ── The hover mechanics ─────────────────────────────────────────────────────

/** Card promises by `id#post`, so a repeat hover joins; null means nothing to show. */
const cards = new Map<string, Promise<HTMLElement | null>>();
const CARD_CAP = 16;

function remember(key: string, card: Promise<HTMLElement | null>): void {
  if (cards.size >= CARD_CAP) {
    const oldest = cards.keys().next();
    if (!oldest.done) cards.delete(oldest.value);
  }
  cards.set(key, card);
}

let host: HTMLElement | null = null;
let openTimer = 0;
let hovered: HTMLElement | null = null;
let pending: string | null = null;
let shownFor: HTMLElement | null = null;

function ensureHost(): HTMLElement {
  if (host) return host;
  const el = document.createElement("div");
  el.className = "dfp-topic-preview";
  // Hidden from screen readers: it repeats what the link already says and points at.
  el.setAttribute("aria-hidden", "true");
  host = el;
  return el;
}

/** Below the link, flipped above when there is no room, clamped to the viewport. */
function place(anchor: HTMLElement): void {
  if (!host) return;
  const a = anchor.getBoundingClientRect();
  const c = host.getBoundingClientRect();

  let left = a.left;
  if (left + c.width > innerWidth - 8) left = innerWidth - c.width - 8;
  if (left < 8) left = 8;

  let top = a.bottom + 6;
  if (top + c.height > innerHeight - 8) {
    const above = a.top - c.height - 6;
    top = above > 8 ? above : Math.max(8, innerHeight - c.height - 8);
  }
  host.style.translate = `${Math.round(left)}px ${Math.round(top)}px`;
}

function show(anchor: HTMLElement, card: HTMLElement): void {
  // Ember can re-render the stream between the hover and the fetch resolving.
  if (!anchor.isConnected || !document.body) return;
  const el = ensureHost();
  if (el.firstChild !== card) el.replaceChildren(card);
  document.body.appendChild(el);
  place(anchor);
  shownFor = anchor;
}

function hide(): void {
  clearTimeout(openTimer);
  pending = null;
  // A spent tap lasts only while its card is shown.
  armed = null;
  if (!shownFor) return;
  shownFor = null;
  // Removed, not hidden, so it can't outlive a route change.
  host?.remove();
}

function open(anchor: HTMLElement): void {
  const raw = anchor.getAttribute(TOPIC);
  const id = Number(raw);
  if (!raw || !Number.isFinite(id)) return;
  const postRaw = anchor.getAttribute(TOPIC_POST);
  const postNumber = postRaw && /^\d+$/.test(postRaw) ? Number(postRaw) : null;

  const key = postNumber === null ? String(id) : `${id}#${postNumber}`;
  pending = key;

  let hit = cards.get(key);
  if (!hit) {
    // Categories load alongside the topic, once per visit.
    hit = Promise.all([getTopic(id), loadCategories()]).then(async ([topic, categories]) => {
      // Cached as null; the link still works normally.
      if (!topic) return null;
      const category =
        topic.category_id !== undefined ? (categories?.get(topic.category_id) ?? null) : null;
      return build(topic, postNumber, await postFor(id, topic, postNumber ?? 1), category);
    });
    remember(key, hit);
  }

  const claim = hit;
  void claim.then(
    // Only if the pointer is still on the same link by the time this lands.
    (card) => {
      if (card && pending === key && hovered === anchor) show(anchor, card);
    },
    // Network or server error: forget it so the next hover retries.
    () => {
      if (cards.get(key) === claim) cards.delete(key);
    },
  );
}

function target(node: EventTarget | null): HTMLElement | null {
  return node instanceof Element ? node.closest<HTMLElement>(`[${TOPIC}]`) : null;
}

let mounted = false;

/** `(hover: none)`, made in mountHover since matchMedia at import breaks Node imports. */
let touch: MediaQueryList | null = null;
/** The link whose first tap opened its card; the next tap follows it. */
let armed: HTMLElement | null = null;

/** Mounted at install, since other modules mark links outside posts. */
function mountHover(): void {
  if (mounted) return;
  mounted = true;
  touch = matchMedia("(hover: none)");

  // On touch only a tap opens: a long-press fires pointerover with no click to close it.
  const enter = (node: EventTarget | null) => {
    const anchor = target(node);
    if (anchor === hovered) return;
    hovered = anchor;
    hide();
    if (anchor && !touch?.matches) openTimer = window.setTimeout(() => open(anchor), OPEN_DELAY);
  };

  document.addEventListener("pointerover", (e) => enter(e.target), { passive: true });
  document.addEventListener("focusin", (e) => enter(e.target));
  document.addEventListener("focusout", () => {
    hovered = null;
    hide();
  });
  // Not on touch: every tap ends with a pointerleave, which would close its own card.
  document.documentElement.addEventListener("pointerleave", () => {
    if (touch?.matches) return;
    hovered = null;
    hide();
  });
  // Long-press menus and scroll takeovers end in pointercancel, with no click.
  document.addEventListener("pointercancel", () => {
    hovered = null;
    hide();
  });

  // Touch: first tap opens the card; capture keeps it from Discourse's link router.
  document.addEventListener(
    "click",
    (e) => {
      if (!touch?.matches || e.button !== 0) return;
      const anchor = target(e.target);
      if (!anchor) return;
      // Second tap follows the link.
      if (armed === anchor) {
        hovered = null;
        hide();
        return;
      }
      // A marked link outside a post: the tap is the navigation.
      if (!anchor.closest(".cooked")) {
        clearTimeout(openTimer);
        hovered = null;
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      clearTimeout(openTimer);
      hovered = anchor;
      armed = anchor;
      open(anchor);
    },
    { capture: true },
  );

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    hovered = null;
    hide();
  });
  // A fixed card would drift off its link; capture also catches scrolls inside panels.
  document.addEventListener(
    "scroll",
    () => {
      if (!shownFor && !pending) return;
      hovered = null;
      hide();
    },
    { capture: true, passive: true },
  );
}

function enhance(root: HTMLElement): void {
  if (root.hasAttribute(SCANNED)) return;
  root.setAttribute(SCANNED, "1");
  mark(root);
}

export function topicPreview(api: PluginApi): DfpModule {
  return {
    id: "topic-preview",
    budgetMs: 60,

    install() {
      // First, so links other modules mark work before any sweep.
      mountHover();
      decorateCooked(api, (element) => enhance(element), {
        id: "dfp-topic-preview",
        onlyStream: true,
      });
    },
  };
}
