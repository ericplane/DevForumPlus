// Topic JSON, shared across modules and primed from what Discourse already loaded.
// The fallback uses fetch, not XHR, so it can't use up the transport's one-shot entries.

/** Only the fields DFP reads. */
export interface TopicPost {
  id: number;
  post_number: number;
  reply_to_post_number: number | null;
  reply_count?: number;
  /** The post's rendered HTML; only ever read as text, never inserted. */
  cooked?: string;
  username?: string;
  name?: string;
  created_at?: string;
  trust_level?: number;
  primary_group_name?: string | null;
  staff?: boolean;
  admin?: boolean;
  moderator?: boolean;
  accepted_answer?: boolean;
}

export interface AcceptedAnswer {
  post_number: number;
  username?: string;
  name?: string;
  excerpt?: string;
}

export interface TopicPayload {
  id: number;
  title?: string;
  created_at?: string;
  /** Drives the staleness mark. */
  last_posted_at?: string;
  posts_count?: number;
  closed?: boolean;
  archived?: boolean;
  /** Older forum builds. Read through `acceptedAnswers`. */
  accepted_answer?: AcceptedAnswer;
  /** Newer forum builds, as a list. Read through `acceptedAnswers`. */
  accepted_answers?: AcceptedAnswer[];
  /** An id only; names and colours come from site-data.ts. */
  category_id?: number;
  post_stream: {
    /** Only the loaded window, which may skip post #1; a miss means not loaded. */
    posts: TopicPost[];
    /** Every post id in order. */
    stream?: number[];
  };
}

/** Accepted answers under either payload key; not limited to the loaded window. */
export function acceptedAnswers(
  topic: Pick<TopicPayload, "accepted_answer" | "accepted_answers"> | null | undefined,
): AcceptedAnswer[] {
  if (!topic) return [];
  const raw: unknown[] = Array.isArray(topic.accepted_answers)
    ? topic.accepted_answers
    : topic.accepted_answer
      ? [topic.accepted_answer]
      : [];
  return raw.filter(
    (a): a is AcceptedAnswer =>
      typeof a === "object" &&
      a !== null &&
      Number.isSafeInteger((a as AcceptedAnswer).post_number) &&
      (a as AcceptedAnswer).post_number > 0,
  );
}

/** Fields from `/posts/by_number`, which uses another serializer than the stream. */
export type PostSummary = Pick<
  TopicPost,
  "id" | "post_number" | "username" | "name" | "created_at" | "cooked"
>;

// `/t/slug/12345` or `/t/12345`, optionally then `/67`: groups are topic id and post number.
// The slug can't be a bare number, or `/t/4301387/3191` would read as topic 3191.
export const TOPIC_HREF = /^\/t\/(?:(?!\d+(?:\/|$))[^/]+\/)?(\d+)(?:\/(\d+))?(?:[/?#]|$)/;

/** The topic id of a topic path, or null for anything that is not one. */
export function topicIdFromPath(pathname: string): number | null {
  const m = TOPIC_HREF.exec(pathname);
  return m ? Number(m[1]) : null;
}

/** A pending payload, or a primed body kept as text so only an ask pays for the parse. */
type Entry = Promise<TopicPayload | null> | { text: string };

const cache = new Map<number, Entry>();

/** Re-storing moves a topic to the back, so the cap evicts the least recently stored. */
function store(id: number, entry: Entry): void {
  cache.delete(id);
  cache.set(id, entry);
  if (cache.size > 12) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
}

function fromServer(id: number): Promise<TopicPayload | null> {
  return fetch(`/t/${id}.json`, {
    headers: { Accept: "application/json" },
    credentials: "same-origin",
  })
    .then((r) => (r.ok ? (r.json() as Promise<TopicPayload>) : null))
    .catch(() => null);
}

// Parses a microtask later, so decorate.ts doesn't charge the parse to the asking module.
// A body that isn't a topic falls back to the server.
function fromText(id: number, text: string): Promise<TopicPayload | null> {
  return Promise.resolve()
    .then(() => {
      const parsed = JSON.parse(text) as TopicPayload;
      if (!Array.isArray(parsed?.post_stream?.posts)) throw new Error("not a topic");
      return parsed;
    })
    .catch(() => fromServer(id));
}

export function getTopic(id: number): Promise<TopicPayload | null> {
  const held = cache.get(id);
  if (held instanceof Promise) return held;
  const hit = held ? fromText(id, held.text) : fromServer(id);
  store(id, hit);
  return hit;
}

/** Stores a body Discourse already loaded, unparsed. The newest wins, as the page renders it. */
export function primeTopic(id: number, text: string): void {
  store(id, { text });
}

/** One post by number. A 4xx resolves null (the post is gone); a 5xx, 429 or network error
 * rejects, so the caller doesn't keep a card built on a blip. */
export function getPost(topicId: number, postNumber: number): Promise<PostSummary | null> {
  return fetch(`/posts/by_number/${topicId}/${postNumber}.json`, {
    headers: { Accept: "application/json" },
    credentials: "same-origin",
  }).then((r) => {
    if (r.ok) return r.json() as Promise<PostSummary>;
    if (r.status === 429 || r.status >= 500) throw new Error(`post ${postNumber}: ${r.status}`);
    return null;
  });
}

/** The topic for the page currently open, or null if this is not a topic page. */
export function getCurrentTopic(): Promise<TopicPayload | null> {
  const id = topicIdFromPath(location.pathname);
  return id === null ? Promise.resolve(null) : getTopic(id);
}

/** The post number (not the database id) from the closest `article#post_{N}`. */
export function postNumberOf(element: HTMLElement): number | null {
  const article = element.closest("article[id^='post_']");
  if (!article) return null;
  const m = /^post_(\d+)$/.exec(article.id);
  return m ? Number(m[1]) : null;
}

/** The post's `<article>`, where banners go. */
export function articleOf(element: HTMLElement): HTMLElement | null {
  return element.closest<HTMLElement>("article[id^='post_']");
}

export function postsByNumber(topic: TopicPayload): Map<number, TopicPost> {
  const map = new Map<number, TopicPost>();
  for (const p of topic.post_stream.posts) map.set(p.post_number, p);
  return map;
}

/** For tests: the cache is module-wide and would leak between them. */
export function clearTopicCache(): void {
  cache.clear();
}
