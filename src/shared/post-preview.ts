/** On-demand post previews shared by search and bookmarks. */
const FORUM = "https://devforum.roblox.com";
const TOPIC = /^\/t\/(?:(?!\d+(?:\/|$))[^/]+\/)?(\d+)(?:\/(\d+))?\/?$/;
const POST = /^\/p\/(\d+)\/?$/;
const validId = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) > 0;

interface Target {
  topic?: number;
  post?: number;
  id?: number;
  endpoint: string;
  href: string;
}

/** Ignore tracking parameters, reject other origins and never fetch an arbitrary URL. */
export function previewTarget(href: string): Target | null {
  try {
    const url = new URL(href, FORUM);
    if (url.origin !== FORUM || url.username || url.password) return null;
    const topic = TOPIC.exec(url.pathname);
    if (topic) {
      const id = Number(topic[1]);
      const post = Number(topic[2] ?? 1);
      if (validId(id) && validId(post)) {
        return { topic: id, post, endpoint: `/posts/by_number/${id}/${post}.json`, href: `/t/${id}/${post}` };
      }
    }
    const id = Number(POST.exec(url.pathname)?.[1]);
    return validId(id) ? { id, endpoint: `/posts/${id}.json`, href: `/p/${id}` } : null;
  } catch {
    return null;
  }
}

const ALLOWED = new Set("p div span pre code strong em b i u s blockquote ul ol li br hr h1 h2 h3 h4 h5 h6 details summary table thead tbody tr td th a".split(" "));
const DROP = new Set("script style form iframe svg math audio video input button select textarea object embed link meta base canvas source track template noscript frame frameset".split(" "));

function safeLink(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw, FORUM);
    return /^(https?:)$/.test(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function link(href: string, text: string): HTMLAnchorElement {
  const a = document.createElement("a");
  a.href = href;
  a.textContent = text;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}

/** Build fresh, allowlisted nodes. Never adopt parsed nodes or assign cooked HTML. */
export function renderPreviewBody(html: string): DocumentFragment {
  const output = document.createDocumentFragment();
  // Size cap first. A template is inert, so parsing into it loads nothing.
  if (html.length > 250000) {
    output.appendChild(document.createTextNode("This reply is too large to preview. Open the reply to read it."));
    return output;
  }
  const source = document.createElement("template");
  source.innerHTML = html;
  let count = 0;
  let shortened = false;
  const copy = (node: Node, parent: Node, depth: number) => {
    if (++count > 2000 || depth > 24) { shortened = true; return; }
    if (node.nodeType === 3) {
      parent.appendChild(document.createTextNode(node.textContent ?? ""));
      return;
    }
    if (node.nodeType !== 1) return;
    const original = node as Element;
    const tag = original.tagName.toLowerCase();
    if (DROP.has(tag)) return;
    if (tag === "img") {
      // Keep screenshots accessible without loading third-party media into a preview.
      const href = safeLink(original.getAttribute("src"));
      if (href) parent.appendChild(link(href, original.getAttribute("alt") || "Open image in new tab"));
      return;
    }
    let into = parent;
    if (ALLOWED.has(tag)) {
      const element = document.createElement(tag);
      if (tag === "a") {
        const href = safeLink(original.getAttribute("href"));
        if (href) {
          element.setAttribute("href", href);
          element.setAttribute("target", "_blank");
          element.setAttribute("rel", "noopener noreferrer");
        }
      }
      parent.appendChild(element);
      into = element;
    }
    for (const child of original.childNodes) {
      if (count >= 2000) { shortened = true; break; }
      copy(child, into, depth + 1);
    }
  };
  for (const child of source.content.childNodes) {
    if (count >= 2000) { shortened = true; break; }
    copy(child, output, 0);
  }
  if (shortened) {
    const note = document.createElement("p");
    note.textContent = "Preview shortened. Open the reply to read everything.";
    output.appendChild(note);
  }
  return output;
}

let nextId = 0;

/** Call only from an explicit Preview action. The caller owns its close button. */
export function createPostPreview(href: string): { element: HTMLElement; dispose: () => void } {
  const target = previewTarget(href);
  const element = document.createElement("section");
  element.className = "dfp-post-preview";
  element.id = `dfp-post-preview-${++nextId}`;
  element.setAttribute("aria-label", "Reply preview");
  const status = document.createElement("p");
  status.className = "dfp-post-preview__status";
  status.setAttribute("role", "status");
  const body = document.createElement("div");
  body.className = "dfp-post-preview__body";
  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "btn btn-default dfp-post-preview__retry";
  retry.textContent = "Retry preview";
  retry.hidden = true;
  element.append(status, body, retry);
  if (target) element.appendChild(link(target.href, "Open reply in new tab"));

  let disposed = false;
  let generation = 0;
  let controller: AbortController | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const load = async () => {
    if (disposed) return;
    const gen = ++generation;
    controller?.abort();
    clearTimeout(timeout);
    controller = new AbortController();
    const signal = controller.signal;
    body.replaceChildren();
    retry.hidden = true;
    element.dataset.state = "loading";
    element.setAttribute("aria-busy", "true");
    status.textContent = "Loading reply…";
    let problem = "The reply couldn't load. Please retry.";
    try {
      if (!target) { problem = "This link doesn't identify a forum reply."; throw new Error(); }
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        problem = "You're offline. Reconnect, then retry.";
        throw new Error();
      }
      const request = controller;
      timeout = setTimeout(() => request.abort(), 12000);
      const response = await fetch(target.endpoint, { credentials: "same-origin", headers: { Accept: "application/json" }, signal });
      if (!response.ok) {
        if (response.status === 403 || response.status === 404) problem = "This reply is unavailable or you don't have access.";
        if (response.status === 429) problem = "Too many requests. Wait a moment, then retry.";
        throw new Error();
      }
      const post = await response.json() as { id?: number; topic_id?: number; post_number?: number; cooked?: string; username?: string };
      if (!post || !validId(post.topic_id) || !validId(post.post_number) || typeof post.cooked !== "string" ||
        (target.id ? post.id !== target.id : post.topic_id !== target.topic || post.post_number !== target.post)) throw new Error();
      if (disposed || gen !== generation) return;
      body.appendChild(renderPreviewBody(post.cooked));
      status.textContent = `${post.post_number === 1 ? "Original post" : `Reply #${post.post_number}`}${typeof post.username === "string" && post.username ? ` by ${post.username}` : ""}`;
      element.dataset.state = "ready";
    } catch {
      if (disposed || gen !== generation) return;
      status.textContent = problem;
      element.dataset.state = "error";
      retry.hidden = !target;
    } finally {
      if (gen === generation) {
        clearTimeout(timeout);
        element.setAttribute("aria-busy", "false");
      }
    }
  };
  retry.addEventListener("click", () => void load());
  void load();
  return {
    element,
    dispose() {
      disposed = true;
      generation++;
      controller?.abort();
      clearTimeout(timeout);
      element.remove();
    },
  };
}
