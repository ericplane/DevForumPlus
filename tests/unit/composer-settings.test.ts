/** Exercise the real composer wiring with independent switches and delayed work. */
import assert from "node:assert/strict";
import { mountComposer } from "../../src/isolated/composer";
import { DEFAULT_SETTINGS, normalizeSettings, type DfpSettings } from "../../src/core/settings-schema";

class Node extends EventTarget {
  className = "";
  id = "";
  textContent = "";
  dataset: Record<string, string> = {};
  attributes = new Map<string, string>();
  children: Node[] = [];
  parentElement: Node | null = null;
  type = "";
  disabled = false;
  selectionStart = 0;
  selectionEnd = 0;
  constructor(readonly tagName = "div") { super(); }
  get isConnected(): boolean { return this === root || this.parentElement?.isConnected === true; }
  get classList() { return {
    contains: (name: string) => this.className.split(/\s+/).includes(name),
    add: (name: string) => { this.className += ` ${name}`; },
  }; }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  getAttribute(name: string) { return this.attributes.get(name) ?? null; }
  hasAttribute(name: string) { return this.attributes.has(name); }
  removeAttribute(name: string) { this.attributes.delete(name); }
  append(...nodes: (Node | string)[]) {
    for (const node of nodes) if (node instanceof Node) {
      node.remove(); node.parentElement = this; this.children.push(node);
    }
  }
  appendChild(node: Node) { this.append(node); return node; }
  after(node: Node) { this.parentElement?.append(node); }
  remove() {
    if (this.parentElement) this.parentElement.children = this.parentElement.children.filter((node) => node !== this);
    this.parentElement = null;
  }
  matches(selector: string): boolean {
    if (selector === "[data-dfp-offered]") return this.dataset.dfpOffered !== undefined;
    if (selector.startsWith("[")) return this.hasAttribute(selector.slice(1, -1));
    if (selector.startsWith("#")) return this.id === selector.slice(1);
    const [tag, ...classes] = selector.split(".");
    return (!tag || tag === this.tagName) && classes.every((name) => this.classList.contains(name));
  }
  querySelectorAll<T extends Node = Node>(selector: string): T[] {
    return this.children.flatMap((child) => [
      ...(selector.split(",").some((part) => child.matches(part.trim())) ? [child as T] : []),
      ...child.querySelectorAll<T>(selector),
    ]);
  }
  querySelector<T extends Node = Node>(selector: string): T | null { return this.querySelectorAll<T>(selector)[0] ?? null; }
  closest(selector: string): Node | null { return this.matches(selector) ? this : this.parentElement?.closest(selector) ?? null; }
  focus() {}
  setSelectionRange(start: number, end: number) { this.selectionStart = start; this.selectionEnd = end; }
}
class Input extends Node {
  private text = "";
  get value() { return this.text; }
  set value(value: string) { this.text = value; }
}

const root = new Node("html");
const host = new Node(); host.id = "reply-control"; host.className = "open composer-action-createTopic";
const fields = new Node(); fields.className = "composer-fields";
const title = new Input("input"); title.id = "reply-title";
const body = new Input("textarea"); body.className = "d-editor-input";
const toolbar = new Node(); toolbar.className = "d-editor-button-bar";
fields.append(title); host.append(fields, toolbar, body); root.append(host);

let timerId = 0;
const timers = new Map<number, () => void>();
const fakeTimeout = (fn: () => void) => { timers.set(++timerId, fn); return timerId; };
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const runTimers = async () => {
  const pending = [...timers];
  for (const [id, callback] of pending) if (timers.delete(id)) callback();
  await flush();
};
let storageListener: (changes: unknown, area: string) => void = () => {};
let settings = normalizeSettings({ composer: {
  duplicateSuggestions: false, localDraftBackup: false, autoFenceLuau: false, pasteAsWritten: false, toolbarHelpers: false,
} });
const local: Record<string, unknown> = {};
let writes = 0;
let requests = 0;
let respond: ((response: unknown) => void) | null = null;
Object.assign(globalThis, {
  document: {
    documentElement: root,
    getElementById: (id: string) => root.querySelector(`#${id}`),
    querySelector: (selector: string) => root.querySelector(selector),
    querySelectorAll: (selector: string) => root.querySelectorAll(selector),
    createElement: (tag: string) => tag === "textarea" ? new Input(tag) : new Node(tag),
    createElementNS: (_namespace: string, tag: string) => new Node(tag),
  },
  window: { setTimeout: fakeTimeout },
  location: { pathname: "/latest" },
  HTMLElement: Node,
  Element: Node,
  HTMLTextAreaElement: Input,
  HTMLInputElement: Input,
  MutationObserver: class { observe() {} disconnect() {} },
  setTimeout: fakeTimeout,
  clearTimeout: (id: number) => timers.delete(id),
  fetch: async () => {
    requests++;
    return new Promise((resolve) => { respond = resolve; });
  },
  chrome: { storage: {
    sync: { async get() { return { settings }; } },
    local: {
      async get(key: string) { return { [key]: local[key] }; },
      async set(values: Record<string, unknown>) { writes++; Object.assign(local, values); },
      async remove(key: string) { delete local[key]; },
    },
    onChanged: { addListener(fn: typeof storageListener) { storageListener = fn; } },
  } },
});

async function change(patch: Partial<DfpSettings>) {
  settings = normalizeSettings({ ...settings, ...patch });
  storageListener({ settings: { newValue: settings } }, "sync");
  await flush();
}
async function choice(patch: Partial<DfpSettings["composer"]>) {
  await change({ composer: { ...settings.composer, ...patch } });
}
/** A paste on the body; without html or types, the clipboard has no `types` at all. */
function paste(text: string, html = "", types?: string[], files: unknown[] = []) {
  const event = new Event("paste", { cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: {
    files, ...(types ? { types } : {}),
    getData: (kind: string) => kind === "text/plain" ? text : kind === "text/html" ? html : "",
  } });
  body.dispatchEvent(event);
  return event;
}
/** The forum's converter is bound above the textarea, so a stopped paste never reaches it. */
const reachesForum = (event: Event) => !event.cancelBubble;
/** VS Code's copy: a wrapper set `white-space: pre`, a div per line. */
const editorCopy = (text: string) =>
  `<meta charset='utf-8'><div style="color: #cccccc;font-family: Consolas;white-space: pre;">${
    text.split("\n").map((line) => line ? `<div><span style="color: #cccccc;">${line.replace(/</g, "&lt;")}</span></div>` : "<br>").join("")
  }</div>`;
const EDITOR = ["text/plain", "text/html", "vscode-editor-data"];

mountComposer();
await flush();
title.value = "How do I move my character?";
body.value = "A draft which is long enough to qualify for a local backup.";
title.dispatchEvent(new Event("input"));
body.dispatchEvent(new Event("input"));
await runTimers();
assert.equal(requests, 0, "duplicate suggestions off: title edits make no request");
assert.equal(writes, 0, "draft backup off: body edits write nothing");
assert.equal(toolbar.querySelector(".dfp-luau-btn"), null, "toolbar helpers off: no added button");
const code = "local part = Instance.new('Part')\npart.Name = 'Example'\npart.Parent = workspace";
assert.equal(paste(code).defaultPrevented, false, "automatic paste formatting off: normal paste proceeds");
const markdown = "## Heading\n\n**Bold** and [a link](https://example.com/a_b)";
assert.equal(reachesForum(paste(markdown, editorCopy(markdown), EDITOR)), true, "paste as written off: an editor's copy goes to the forum's converter as before");

await choice({ autoFenceLuau: true });
body.value = ""; body.setSelectionRange(0, 0);
assert.equal(paste(code).defaultPrevented, true, "paste formatting can be enabled without any other helper");
assert.match(body.value, /```lua\n/i, "enabling paste formatting fences the actual editor value");
assert.equal(reachesForum(paste(markdown, editorCopy(markdown), EDITOR)), true, "enabling fencing does not enable paste as written");
await choice({ autoFenceLuau: false });
assert.equal(toolbar.querySelector(".dfp-fence-note"), null, "turning formatting off removes its pending undo note");

// Source is kept by stopping the paste before the forum's HTML-to-markdown handler.
await choice({ pasteAsWritten: true });
body.value = "Intro\n"; body.setSelectionRange(6, 6);
const written = paste(markdown, editorCopy(markdown), EDITOR);
assert.equal(reachesForum(written), false, "paste as written enables independently: an editor's copy of markdown never reaches the forum's converter");
assert.equal(written.defaultPrevented, false, "…and the browser is left to paste the text itself");
assert.equal(body.value, "Intro\n", "…so nothing is written from here");
assert.equal(reachesForum(paste(markdown, editorCopy(markdown), ["text/plain", "text/html"])), false, "the same copy where the editor's own clipboard flavour cannot be seen");
assert.equal(reachesForum(paste(markdown, editorCopy(markdown))), false, "…or where the clipboard lists no flavours at all");
assert.equal(reachesForum(paste("my_var * 2", editorCopy("my_var * 2"), EDITOR)), false, "code from an editor, short of a fence");
assert.equal(reachesForum(paste(code, editorCopy(code), EDITOR)), false, "…and Luau that would have been fenced, with fencing off");
assert.equal(body.value, "Intro\n", "…pasted as text, not fenced");
assert.equal(reachesForum(paste(code)), true, "a paste with no HTML has nothing to convert and is left alone");
assert.equal(reachesForum(paste("Hello world", "<p>Hello <strong>world</strong></p>", ["text/plain", "text/html"])), true, "rich text is still the forum's to convert");
assert.equal(reachesForum(paste(markdown, editorCopy(markdown), [...EDITOR, "Files"], [{}])), true, "a clipboard with a file in it is the uploader's");
body.value = "see the docs"; body.setSelectionRange(8, 12);
assert.equal(reachesForum(paste("https://example.com/a_b", editorCopy("https://example.com/a_b"), EDITOR)), true, "a URL over a selection is the forum's link shortcut");
body.setSelectionRange(12, 12);
assert.equal(reachesForum(paste("https://example.com/a_b", editorCopy("https://example.com/a_b"), EDITOR)), false, "…and with nothing selected it is text like any other");
const claimed = new Event("paste", { cancelable: true });
Object.defineProperty(claimed, "clipboardData", { value: { files: [], types: EDITOR, getData: (kind: string) => kind === "text/plain" ? markdown : editorCopy(markdown) } });
claimed.preventDefault();
body.dispatchEvent(claimed);
assert.equal(reachesForum(claimed), true, "a paste something else has already handled is not touched");

// Fencing comes first: Luau out of an editor is still Luau.
await choice({ autoFenceLuau: true });
body.value = ""; body.setSelectionRange(0, 0);
const both = paste(code, editorCopy(code), EDITOR);
assert.equal(both.defaultPrevented, true, "both on: Luau from an editor is fenced");
assert.match(body.value, /^```lua\n/, "…in the editor's value");
body.setSelectionRange(8, 8);
const inside = paste(code, editorCopy(code), EDITOR);
assert.equal(inside.defaultPrevented, false, "inside a fence there is nothing to fence");
assert.equal(reachesForum(inside), false, "…and the text goes in as written");
await choice({ autoFenceLuau: false });
await choice({ pasteAsWritten: false });
assert.equal(reachesForum(paste(markdown, editorCopy(markdown), EDITOR)), true, "turning paste as written off hands the paste back to the forum");
await choice({ pasteAsWritten: true });

await choice({ toolbarHelpers: true });
assert.ok(toolbar.querySelector(".dfp-luau-btn"), "toolbar helpers enable independently");
assert.equal(paste(code).defaultPrevented, false, "enabling the toolbar does not enable automatic formatting");

// The rich-text switch swaps the textarea for a ProseMirror div in the same bar.
// A settings change re-runs the wiring here, as the mutation does on the page.
const rich = new Node(); rich.className = "ProseMirror d-editor-input";
body.remove(); host.append(rich);
await change({ density: "compact" });
assert.equal(toolbar.querySelector(".dfp-luau-btn"), null, "rich-text mode: the Luau button leaves with the textarea it writes to");
rich.remove(); host.append(body);
await change({ density: "comfortable" });
assert.ok(toolbar.querySelector(".dfp-luau-btn"), "back in markdown: the button returns");
await choice({ toolbarHelpers: false });
assert.equal(toolbar.querySelector(".dfp-luau-btn"), null, "turning toolbar helpers off removes the button immediately");

await choice({ duplicateSuggestions: true });
title.dispatchEvent(new Event("input"));
await runTimers();
assert.equal(requests, 1, "duplicate suggestions can be enabled while backups stay off");
await choice({ duplicateSuggestions: false });
respond?.({ ok: true, json: async () => ({ similar_topics: [{ topic_id: 42 }], topics: [{ id: 42, title: "Existing answer" }] }) });
await flush();
assert.equal(root.querySelector(".dfp-dupes"), null, "a response arriving after disable cannot recreate suggestions");

// Once Discourse's own similar-topics popup appears, DFP's list goes for this page.
await choice({ duplicateSuggestions: true });
title.value = "How do I move my character smoothly?";
title.dispatchEvent(new Event("input"));
await runTimers();
assert.equal(requests, 2, "no forum popup: DFP asks about the new title");
respond?.({ ok: true, json: async () => ({ similar_topics: [{ topic_id: 42 }], topics: [{ id: 42, title: "Existing answer", posts_count: 2 }] }) });
await flush();
const drawn = root.querySelector(".dfp-dupes");
assert.ok(drawn, "…and draws its own list");
assert.ok(drawn.querySelectorAll("span").some((node) => node.textContent === "1 reply"), "a topic of two posts has \"1 reply\", not \"2 replies\"");
const forumPopup = new Node(); forumPopup.className = "composer-popup similar-topics";
host.append(forumPopup);
title.value = "How do I move my character smoothly, again?";
title.dispatchEvent(new Event("input"));
await runTimers();
assert.equal(requests, 2, "the forum's popup is up: no request of DFP's own");
assert.equal(root.querySelector(".dfp-dupes"), null, "…and the list DFP had drawn is removed, not left hidden under it");
forumPopup.remove();
title.value = "How do I move my character smoothly, once more?";
title.dispatchEvent(new Event("input"));
await runTimers();
assert.equal(requests, 2, "the popup dismissed: DFP stays out for the rest of the page");
assert.equal(root.querySelector(".dfp-dupes"), null, "…and draws nothing");
await choice({ duplicateSuggestions: false });

await choice({ localDraftBackup: true });
body.value = "A useful backup, saved while only local draft backup is enabled.";
body.dispatchEvent(new Event("input"));
await runTimers();
assert.equal(writes, 1, "local draft backup can be enabled independently");
const backup = structuredClone(local["dfp:drafts"]);
body.value = "A second long draft which is pending when the setting is switched off.";
body.dispatchEvent(new Event("input"));
await choice({ localDraftBackup: false });
await runTimers();
assert.equal(writes, 1, "disabling backup cancels a pending debounced save");
assert.deepEqual(local["dfp:drafts"], backup, "disabling backup retains the already saved draft");

await change({ composer: { ...DEFAULT_SETTINGS.composer }, modules: { composer: false } });
title.dispatchEvent(new Event("input")); body.dispatchEvent(new Event("input"));
await runTimers();
assert.equal(requests, 2, "the existing composer master switch still stops requests");
assert.equal(writes, 1, "the composer master switch still stops backups");
assert.equal(paste(code).defaultPrevented, false, "the composer master switch still stops paste formatting");
assert.equal(reachesForum(paste(markdown, editorCopy(markdown), EDITOR)), true, "the composer master switch still stops paste as written");
assert.equal(toolbar.querySelector(".dfp-luau-btn"), null, "the composer master switch still removes toolbar helpers");
await change({ modules: { composer: true }, enabled: false });
assert.equal(paste(code).defaultPrevented, false, "the extension master switch overrides enabled composer choices");
assert.equal(reachesForum(paste(markdown, editorCopy(markdown), EDITOR)), true, "…paste as written among them");

console.log("ALL PASS (composer settings: independent helpers, live cleanup, late responses, the forum's own similar-topics popup, paste as written, backup preservation and master switches)");
