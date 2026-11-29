import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { codeIntel, enhancePreview, exceedsAnalysisLimit } from "../../src/discourse/modules/code-intel";
import { codeChrome } from "../../src/discourse/modules/code-chrome";
import type { PluginApi } from "../../src/discourse/types";

const { document, window } = parseHTML("<html><body><article><div class='cooked'><pre><code class='lang-lua'></code></pre></div></article></body></html>");
Object.assign(globalThis, {
  document, window, Node: window.Node, HTMLElement: window.HTMLElement,
  queueMicrotask: () => {}, requestAnimationFrame: () => 0, setTimeout: () => 0,
});
const callbacks = new Map<string, (element: HTMLElement) => void>();
codeIntel({ decorateCookedElement(callback, options) { callbacks.set(options?.id ?? "", callback); } } as PluginApi).install();
const enhance = callbacks.get("dfp-code-intel")!;
const body = document.querySelector<HTMLElement>(".cooked")!;
const code = body.querySelector<HTMLElement>("code")!;
const original = "print('hello')\n".repeat(1300);
code.textContent = original;
enhance(body);
assert.equal(code.textContent, original, "an oversized paste remains intact");
assert.equal(code.classList.contains("dfp-luau"), false, "an oversized paste avoids full analysis");
assert.equal(body.querySelectorAll(".dfp-code-limit").length, 1, "the block explains why it retains native highlighting");
enhance(body);
assert.equal(body.querySelectorAll(".dfp-code-limit").length, 1, "repeated decoration adds no duplicate note");
const small = document.createElement("pre");
small.innerHTML = "<code class='lang-lua'>local n = 1</code>";
body.appendChild(small);
enhance(body);
assert.equal(small.querySelector("code")?.classList.contains("dfp-luau"), true, "a large block does not disable analysis of neighboring snippets");
assert.equal(exceedsAnalysisLimit("a".repeat(60_001)), true, "long single-line pastes are bounded too");
assert.equal(exceedsAnalysisLimit("a".repeat(60_000)), false);
assert.equal(exceedsAnalysisLimit("\n".repeat(1199)), false);
assert.equal(exceedsAnalysisLimit("\n".repeat(1200)), true);

const preview = document.createElement("div");
preview.className = "d-editor-preview";
preview.innerHTML = "<pre><code class='lang-lua'><span class='hljs-keyword'>local</span></code></pre><pre><code class='lang-lua'>local small = 1</code></pre>";
const previewCode = preview.querySelector<HTMLElement>("code")!;
const nativeToken = previewCode.firstElementChild!;
const longLine = "local a = 1; ".repeat(5_000);
nativeToken.textContent = longLine;
assert.equal(enhancePreview(preview), 1, "the preview skips a long single line but still analyzes a neighboring snippet");
assert.equal(previewCode.firstElementChild, nativeToken, "skipping preserves the forum's highlighted nodes");
assert.equal(previewCode.textContent, longLine, "skipping preserves the entire original preview source");
assert.equal(previewCode.classList.contains("dfp-luau"), false);
assert.equal(enhancePreview(preview), 0, "repeated preview passes do no analysis of an oversized paste");
nativeToken.textContent = "wait()\n".repeat(400);
assert.equal(enhancePreview(preview), 0, "the preview's existing 400-line limit is preserved");
previewCode.textContent = "local shorter = 1";
assert.equal(enhancePreview(preview), 1, "editing an oversized paste back down enables analysis again");

codeChrome({ decorateCookedElement(callback, options) { callbacks.set(options?.id ?? "", callback); } } as PluginApi).install();
const chrome = callbacks.get("dfp-code-chrome")!;
const controls = document.createElement("div");
controls.innerHTML = "<pre><div class='codeblock-button-wrapper'><button class='copy-cmd'>Copy</button></div><code class='lang-lua'></code></pre><pre><div class='codeblock-button-wrapper'></div><code class='lang-lua'>wait(1)</code></pre>";
const largePre = controls.querySelector<HTMLElement>("pre")!;
const largeCode = largePre.querySelector<HTMLElement>("code")!;
const nativeCopy = largePre.querySelector(".copy-cmd");
largeCode.textContent = "wait(1) -- comment\n".repeat(1_300);
chrome(controls);
assert.equal(largePre.querySelector(".dfp-code-fix"), null, "oversized posted blocks skip automatic fix analysis");
assert.equal(controls.querySelectorAll(".dfp-code-fix").length, 1, "ordinary neighboring snippets keep their fix-copy control");
assert.equal(largePre.querySelector(".copy-cmd"), nativeCopy, "the forum's own copy control stays intact");
assert.ok(largePre.querySelector(".dfp-code-bare"), "copy without comments stays available");
assert.equal(largePre.nextElementSibling?.className, "dfp-code-expand", "long blocks retain their expand control");
assert.equal(largeCode.textContent, "wait(1) -- comment\n".repeat(1_300));
console.log("ALL PASS (large posted and preview code blocks keep native content and controls while neighboring snippets keep analysis)");
