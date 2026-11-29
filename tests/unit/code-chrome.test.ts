/** "Copy without comments": what it strips, and which code blocks offer it. */
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { codeChrome, stripComments } from "../../src/discourse/modules/code-chrome";
import type { PluginApi } from "../../src/discourse/types";

let checks = 0;
const eq = (got: string, want: string, label: string) => {
  assert.equal(got, want, label);
  checks++;
};

// ── stripComments ───────────────────────────────────────────────────────────

eq(stripComments("local a = 1 -- note"), "local a = 1", "a trailing comment goes, with its space");
eq(stripComments("local a = 1\n    -- note\nlocal b = 2"), "local a = 1\nlocal b = 2", "a comment-only line is dropped");
eq(stripComments("local a = 1\n\nlocal b = 2"), "local a = 1\n\nlocal b = 2", "no comments: unchanged, blank lines kept");
eq(
  stripComments("local a = 1\n--[[\n  print(a)\n  more notes\n]]\nlocal b = 2"),
  "local a = 1\nlocal b = 2",
  "a multi-line block comment goes whole, not just its first line",
);
eq(
  stripComments("--[==[\n  t[x[1]] = 1 ]]\n]==]\nreturn t"),
  "return t",
  "a leveled block comment ends at its own closer, not at ]]",
);
eq(stripComments("local a = --[[ inline ]] 5"), "local a = 5", "an inline block comment goes, code on both sides stays");
eq(stripComments("x = 1 --[[ starts\nends ]] y = 2"), "x = 1\n y = 2", "code after a block comment's end stays");
eq(
  stripComments('print("--", \'--\', `--`, [[ -- ]], [=[ -- ]=])'),
  'print("--", \'--\', `--`, [[ -- ]], [=[ -- ]=])',
  "-- inside every kind of string is kept",
);
eq(stripComments("print(`{a} -- b`) -- c"), "print(`{a} -- b`)", "an interpolated string is kept, the comment after it goes");
eq(stripComments("local s = [[\nline -- kept\n]]"), "local s = [[\nline -- kept\n]]", "-- inside a multi-line string is kept");
eq(stripComments("local a = 1\n--[[ never closed\nlocal b = 2"), "local a = 1", "an unclosed block comment runs to the end, as in Lua");

// ── Which blocks offer the button ───────────────────────────────────────────

const { document, window } = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
  document, window, Node: window.Node, HTMLElement: window.HTMLElement,
  queueMicrotask: () => {}, requestAnimationFrame: () => 0, setTimeout: () => 0,
});
let copied = "";
Object.defineProperty(globalThis.navigator, "clipboard", {
  configurable: true,
  value: { writeText: async (text: string) => { copied = text; } },
});

let enhance: (element: HTMLElement) => void = () => {};
codeChrome({ decorateCookedElement(callback) { enhance = callback; } } as PluginApi).install();

/** A cooked post with one code block, as the forum renders it. */
function block(className: string, source: string) {
  const post = document.createElement("div");
  post.innerHTML = `<pre><div class="codeblock-button-wrapper"></div><code${className ? ` class="${className}"` : ""}></code></pre>`;
  post.querySelector("code")!.textContent = source;
  enhance(post as unknown as HTMLElement);
  return post.querySelector<HTMLButtonElement>(".dfp-code-bare");
}

const luau = "local a = 1\n--[[ setup notes\n  more ]]\nprint(a) -- done";
const fenced = block("lang-lua", luau);
assert.ok(fenced, "a lua block with comments offers the button");
fenced!.click();
await Promise.resolve();
eq(copied, "local a = 1\nprint(a)", "the button copies the code with every comment gone");

assert.ok(block("", "print(1) -- note"), "an untagged block, where unfenced Luau lands, offers it");
assert.equal(block("lang-bash", "npm install --save-dev typescript"), null, "a shell block's --flags are not comments");
assert.equal(block("lang-js", "for (let i = 10; i > 0; i--) {}"), null, "nor is JavaScript's i--");
assert.equal(block("lang-lua", 'print("-- not a comment")'), null, "no comments, no button");
checks += 5;

console.log(`ALL PASS (${checks} checks: copy without comments strips block comments and skips other languages)`);
