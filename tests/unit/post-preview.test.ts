import { parseHTML } from "linkedom";
import { createPostPreview, previewTarget, renderPreviewBody } from "../../src/shared/post-preview";

let pass = 0;
let fail = 0;
const check = (ok: boolean, label: string) => {
  ok ? pass++ : fail++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${label}`);
};
const eq = (got: unknown, want: unknown, label: string) => check(got === want, `${label} → ${JSON.stringify(got)}`);
const { document, window } = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, { document, window });
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: true } });
const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
const response = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body }) as Response;
const post = (number = 42) => ({ id: 901, topic_id: 123, post_number: number, username: "builder", cooked: "<p>Matched <strong>reply</strong></p>" });

console.log("── exact reply targets ────────────────────────────────────────");
for (const href of ["/t/a-topic/123/42", "/t/123/42", "https://devforum.roblox.com/t/a-topic/123/42?u=reader#post_42"]) {
  eq(previewTarget(href)?.endpoint, "/posts/by_number/123/42.json", `${href} fetches the matched reply`);
  eq(previewTarget(href)?.href, "/t/123/42", "reply permalink is normalized");
}
eq(previewTarget("/t/topic/123")?.post, 1, "topic links identify the original post");
eq(previewTarget("/t/123")?.post, 1, "slugless topic links identify the original post");
eq(previewTarget("/p/901")?.endpoint, "/posts/901.json", "native post permalinks use the exact post ID");
for (const href of ["/t/12/123/42", "/t/topic/0/2", "/t/topic/123/0", "/t/topic/123/4/more", "/t/9007199254740992/1", "/search?q=test", "/posts/901.json", "javascript:alert(1)", "//evil.example/t/123/42", "https://user@devforum.roblox.com/t/123/42"]) {
  eq(previewTarget(href), null, `ambiguous or arbitrary URL is rejected: ${href}`);
}

console.log("\n── allowlisted rendering and bounded work ─────────────────────");
const holder = document.createElement("div");
holder.appendChild(renderPreviewBody(`<p class="unsafe" style="color:red" onclick="alert(1)">Text <strong>bold</strong></p>
  <pre><code>local n = 1 &lt; 2</code></pre><ul><li>First</li></ul>
  <script>alert(1)</script><style>body{display:none}</style><form><p>Hidden form</p></form>
  <iframe src="https://evil.example/embed"></iframe><svg><a href="javascript:alert(1)">SVG</a></svg>
  <img src="https://images.example/a.png" alt="Screenshot" onerror="alert(1)">
  <a href="/t/123/42" onclick="alert(1)">Reply</a><a href="javascript:alert(1)">Bad</a>
  <a href="data:text/html,hello">Data</a><a href="https://user:pass@example.com">Credentials</a>`));
eq(holder.querySelectorAll("script,style,form,iframe,svg,img").length, 0, "active content and remote media are absent");
eq(holder.querySelectorAll("[class],[style],[onclick],[onerror]").length, 0, "untrusted attributes are never copied");
eq(holder.querySelector("pre code")?.textContent, "local n = 1 < 2", "code is preserved as readable text");
eq(holder.querySelector("ul li")?.textContent, "First", "safe list structure is retained");
eq(holder.querySelectorAll("a[href]").length, 2, "only safe HTTP image/link destinations are clickable");
eq(holder.querySelector("a")?.getAttribute("href"), "https://images.example/a.png", "image is an explicit link, never a resource request");
eq(holder.querySelector("a")?.textContent, "Screenshot", "image description remains available");
check([...holder.querySelectorAll("a[href]")].every(a => a.getAttribute("target") === "_blank" && a.getAttribute("rel") === "noopener noreferrer"), "safe links cannot navigate or control the search page");
check(!holder.textContent!.includes("Hidden form"), "dropped containers cannot leak controls through their children");

let parsed = 0;
const create = document.createElement.bind(document);
document.createElement = ((tag: string) => { if (tag === "template") parsed++; return create(tag); }) as typeof document.createElement;
const large = renderPreviewBody("<p>" + "a".repeat(250001) + "</p>");
eq(parsed, 0, "oversized HTML is rejected before creating a parser");
holder.replaceChildren(large);
check(holder.textContent!.includes("too large"), "oversized replies retain a useful explanation");
document.createElement = create;
holder.replaceChildren(renderPreviewBody("<span>x</span>".repeat(2500)));
check(holder.querySelectorAll("span").length <= 1000, "output node count is bounded, including text nodes");
check(holder.textContent!.includes("Preview shortened"), "node cap is explained");
holder.replaceChildren(renderPreviewBody("<div>".repeat(100) + "Deep" + "</div>".repeat(100)));
check(holder.querySelectorAll("div").length <= 25, "deep content is bounded without recursion overflow");

console.log("\n── lazy component lifecycle and exact response validation ─────");
const requests: { href: string; init?: RequestInit }[] = [];
let next = response(post());
globalThis.fetch = (async (href, init) => { requests.push({ href: String(href), init }); return next; }) as typeof fetch;
const preview = createPostPreview("/t/topic/123/42");
document.body.appendChild(preview.element);
eq(preview.element.dataset.state, "loading", "explicit creation immediately exposes loading state");
eq(preview.element.getAttribute("aria-busy"), "true", "loading state is accessible");
eq(requests.length, 1, "one explicit preview makes one request");
eq(requests[0]?.href, "/posts/by_number/123/42.json", "request goes to official exact-reply endpoint");
eq(requests[0]?.init?.credentials, "same-origin", "preview uses current forum access");
await settle();
eq(preview.element.dataset.state, "ready", "valid exact reply becomes ready");
eq(preview.element.querySelector("[role=status]")?.textContent, "Reply #42 by builder", "status names the matched reply and author");
eq(preview.element.querySelector(".dfp-post-preview__body strong")?.textContent, "reply", "safe reply content is rendered");
eq(preview.element.lastElementChild?.getAttribute("href"), "/t/123/42", "full-reply escape hatch preserves exact post");
eq(preview.element.getAttribute("aria-busy"), "false", "completed request clears busy state");
preview.dispose();
check(!preview.element.isConnected, "disposing removes the preview");

next = response(post(1));
const original = createPostPreview("/t/123");
await settle();
eq(original.element.querySelector("[role=status]")?.textContent, "Original post by builder", "topic preview uses original-post wording");
original.dispose();
const beforeInvalid = requests.length;
const invalid = createPostPreview("https://evil.example/t/123/42");
await settle();
eq(requests.length, beforeInvalid, "invalid target never reaches fetch");
eq(invalid.element.dataset.state, "error", "invalid target is explained");
check(invalid.element.querySelector<HTMLButtonElement>("button")!.hidden, "invalid target cannot be retried");
invalid.dispose();

for (const [body, status, message] of [[post(), 429, "Too many requests"], [post(), 403, "unavailable"], [post(), 404, "unavailable"], [post(), 500, "couldn't load"], [post(1), 200, "couldn't load"], [{ ...post(), topic_id: 999 }, 200, "couldn't load"], [{ ...post(), cooked: null }, 200, "couldn't load"]] as const) {
  next = response(body, status);
  const failed = createPostPreview("/t/123/42");
  await settle();
  eq(failed.element.dataset.state, "error", `HTTP ${status} or mismatched response is not shown as a reply`);
  check(failed.element.querySelector("[role=status]")!.textContent!.includes(message), "failure describes its cause");
  eq(failed.element.querySelector(".dfp-post-preview__body")?.childNodes.length, 0, "failure never exposes another reply's content");
  next = response(post());
  failed.element.querySelector<HTMLButtonElement>("button")!.click();
  await settle();
  eq(failed.element.dataset.state, "ready", "Retry can recover in place");
  failed.dispose();
}

Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: false } });
const beforeOffline = requests.length;
const offline = createPostPreview("/t/123/42");
await settle();
check(offline.element.textContent!.includes("You're offline"), "offline has distinct feedback");
eq(requests.length, beforeOffline, "known offline state avoids a doomed request");
offline.dispose();
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: true } });

let resolve!: (response: Response) => void;
let signal: AbortSignal | undefined;
globalThis.fetch = ((_href, init) => { signal = init?.signal as AbortSignal; return new Promise<Response>(done => { resolve = done; }); }) as typeof fetch;
const stale = createPostPreview("/t/123/42");
document.body.appendChild(stale.element);
stale.dispose();
check(!!signal?.aborted, "closing or navigating aborts an in-flight request");
resolve(response(post()));
await settle();
eq(stale.element.querySelector(".dfp-post-preview__body")?.childNodes.length, 0, "late response cannot fill a disposed preview even if fetch ignores abort");
check(!stale.element.isConnected, "late response cannot remount the preview");

console.log(`\n${fail ? "FAILED" : "ALL PASS"} (${pass}/${pass + fail} checks)`);
process.exit(fail ? 1 : 0);
