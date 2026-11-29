/** Spec for the Luau colouring layer: segment() and renderCodeBlock() via dom-stub. */

import { segment, enhancePreview } from "../../src/discourse/modules/code-intel";
import {
  renderCodeBlock,
  getPreviewDecorator,
  observerFor,
  activeElement,
  serialize,
  DElement,
  DText,
} from "./dom-stub";

let pass = 0;
let fail = 0;

function check(label: string, actual: unknown, expected: unknown): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  const ok = a === e;
  ok ? pass++ : fail++;
  console.log(
    `${ok ? "  ok  " : "  FAIL"} ${label}` +
      (ok ? "" : `\n         expected ${e}\n         got      ${a}`),
  );
}

function section(title: string): void {
  console.log(`\n── ${title} ${"─".repeat(Math.max(0, 66 - title.length))}`);
}

/** Non-blank segments as `"<text>" <class>`, quoted so swallowed spaces show in diffs. */
function shape(src: string): string[] {
  return segment(src)
    .filter((s) => s.text.trim() !== "")
    .map((s) => `${JSON.stringify(s.text)} ${s.cls ?? "—"}`);
}

function classes(src: string, text: string): string[] {
  return segment(src).filter((s) => s.text === text).map((s) => s.cls ?? "—");
}

function apis(src: string, text: string): string[] {
  return segment(src).filter((s) => s.text === text).map((s) => s.api ?? "—");
}

function allApis(src: string): string[] {
  return segment(src).flatMap((s) => (s.api ? [`${s.text} → ${s.api}`] : []));
}

function marks(src: string): string[] {
  return segment(src).flatMap((s) => (s.finding ? [`${s.text} ${s.finding.entry.severity}`] : []));
}

/** The nested (text, class) pieces inside the mark whose whole text is `text`. */
function parts(src: string, text: string): string[] {
  const seg = segment(src).find((s) => s.text === text && s.parts);
  return (seg?.parts ?? []).map((p) => `${JSON.stringify(p.text)} ${p.cls ?? "—"}`);
}

// A bare `end` proves nothing: the sniff's two signals must stay disjoint.
section("block sniff — what gets Luau colouring at all");

const ONE_LINER = `local Players = game:GetService("Players")`;
const canary = renderCodeBlock(ONE_LINER);

/* Runs first: decorate.ts swallows errors, so a stub gap would look like a rejection. */
check("a GetService one-liner is Luau", canary.luau, true);
check(
  "…and it really rendered (canary: proves the stub can complete a render)",
  canary.html.startsWith('<span class="dfp-tok-kw">local</span>'),
  true,
);

const gate: [string, string, string, boolean][] = [
  ["python slice", "", "def tail(line, start, end):\n    return line[start:end]\n", false],
  ["js slice", "", "function trim(s, start, end) {\n  return s.slice(start, end);\n}", false],
  ["sql range", "", "SELECT id FROM plots WHERE id BETWEEN start AND end;", false],
  ["english prose", "", "Please read the thread to the end before replying, it is answered above.", false],
  ["json", "", '{ "start": 1, "end": 2, "name": "thing" }', false],
  ["shell transcript", "", "$ npm run build\n  built in 4.2s -> see logs/end.txt", false],

  /* The most pasted shape on the forum, so `end` must not be anchored to line start. */
  ["one-line connect handler", "", "part.Touched:Connect(function(hit) hit:Destroy() end)", true],
  // A long comment is syntax no other language in a <pre> produces.
  ["long comment", "", "--[=[ nothing here but a long comment ]=]", true],
  // Under 12 characters, nothing is claimed.
  ["too short to judge", "", "wait(1)", false],

  ["lang-lua fence wins over content", "lang-lua", "this block is fenced but is not luau at all", true],
  ["lang-luau fence wins too", "lang-luau", "this block is fenced but is not luau at all", true],
  ["lang-luajit is not lang-lua", "lang-luajit", "this block is fenced but is not luau at all", false],
  ["a foreign fence is respected", "lang-javascript", ONE_LINER, false],

  /* Known limit that needs a parser. If fixed, flip this case instead of deleting it. */
  ["js with a variable named `end` (known limit)", "", "function x() { const end = 1; return end; }", true],
];

for (const [label, cls, src, expected] of gate) {
  check(label, renderCodeBlock(src, cls).luau, expected);
}

// Type-ness is a position, not a lexeme, so every type position gets one colour.
section("type positions");

const SIGNATURE = "local function f(a: number, b: string): boolean\n\treturn true\nend";
check(
  "all three annotations in one signature are dfp-tok-type",
  [classes(SIGNATURE, "number"), classes(SIGNATURE, "string"), classes(SIGNATURE, "boolean")],
  [["dfp-tok-type"], ["dfp-tok-type"], ["dfp-tok-type"]],
);

check(
  "both fields of `type Point = { x: number, y: number }` match",
  classes("type Point = { x: number, y: number }", "number"),
  ["dfp-tok-type", "dfp-tok-type"],
);

check(
  "the name a `type` alias declares is a type, not an identifier",
  classes("type Point = {}", "Point"),
  ["dfp-tok-type"],
);

check(
  "in `type Handler = (msg: string) -> ()` the parens stay punctuation",
  shape("type Handler = (msg: string) -> ()"),
  [
    `"type" dfp-tok-kw`, `"Handler" dfp-tok-type`, `"=" dfp-tok-op`, `"(" dfp-tok-op`,
    `"msg" —`, `":" dfp-tok-op`, `"string" dfp-tok-type`, `")" dfp-tok-op`,
    `"->" dfp-tok-op`, `"(" dfp-tok-op`, `")" dfp-tok-op`,
  ],
);

check(
  "a generic argument list is types: `Array<string>`",
  classes("local a: Array<string> = {}", "string"),
  ["dfp-tok-type"],
);

/* A `:` before a name is far more often a method call than an annotation. */
check(
  "a call's `(` does not make its contents types",
  classes("print(obj:GetName())", "GetName"),
  ["dfp-tok-method"],
);
check(
  "a `)` closing a CALL is not a return-type colon",
  classes('game:GetService("Players"):FindFirstChild("x")', "FindFirstChild"),
  ["dfp-tok-method"],
);
check(
  "a table CONSTRUCTOR is not a table type",
  classes("local t = { f(), obj:Method() }", "Method"),
  ["dfp-tok-method"],
);

// `type` is reserved only where it declares.
section("contextual keywords");

check(
  "type(v) and typeof(v) are both the stdlib function",
  [classes("print(type(v), typeof(v))", "type"), classes("print(type(v), typeof(v))", "typeof")],
  [["dfp-tok-builtin"], ["dfp-tok-builtin"]],
);
check(
  "config.type is a field, exactly like config.name",
  [classes("print(config.type, config.name)", "type"), classes("print(config.type, config.name)", "name")],
  [["dfp-tok-prop"], ["dfp-tok-prop"]],
);
check(
  "…and `type` keeps the keyword colour where it declares",
  classes("type Point = {}", "type"),
  ["dfp-tok-kw"],
);

section("interpolated strings");

const TEMPLATE = "local hum: Humanoid = nil\nlocal s = `hp {hum.Health}`\nprint(hum.Health)";
check(
  "an expression inside a template resolves the same as outside one",
  apis(TEMPLATE, "Health"),
  ["Humanoid.Health", "Humanoid.Health"],
);
check(
  "…and it is coloured the same too",
  classes(TEMPLATE, "Health"),
  ["dfp-tok-prop", "dfp-tok-prop"],
);
check(
  "the braces are punctuation, the literal runs between them are string",
  shape("local s = `hp {n} left`"),
  [
    `"local" dfp-tok-kw`, `"s" —`, `"=" dfp-tok-op`,
    `"\`hp " dfp-tok-str`, `"{" dfp-tok-op`, `"n" —`, `"}" dfp-tok-op`, `" left\`" dfp-tok-str`,
  ],
);

const STRAY = "local s = `oops\nlocal n = 5\nwait(1)";
check(
  "a stray backtick does not swallow the lines after it",
  shape(STRAY).slice(3),
  [`"\`oops" dfp-tok-str`, `"local" dfp-tok-kw`, `"n" —`, `"=" dfp-tok-op`, `"5" dfp-tok-num`,
   `"wait" dfp-tok-legacy`, `"(" dfp-tok-op`, `"1" dfp-tok-num`, `")" dfp-tok-op`],
);
check("…and the deprecation mark on that later line survives", marks(STRAY), ["wait warn"]);

// An unclosed `--[[` swallows the rest; an unclosed `[[` is more likely indexing.
section("long brackets");

const OPEN_STRING = "local s = [[ never closed\nwait(1)";
check(
  "an unterminated [[ falls back to punctuation and the block carries on",
  shape(OPEN_STRING),
  [`"local" dfp-tok-kw`, `"s" —`, `"=" dfp-tok-op`, `"[" dfp-tok-op`, `"[" dfp-tok-op`,
   `"never" —`, `"closed" —`, `"wait" dfp-tok-legacy`, `"(" dfp-tok-op`, `"1" dfp-tok-num`, `")" dfp-tok-op`],
);
check("…so the later `wait` is still found", marks(OPEN_STRING), ["wait warn"]);

check(
  "an unterminated --[[ still comments out everything after it",
  shape("--[[ never closed\nwait(1)"),
  [`"--[[ never closed\\nwait(1)" dfp-tok-com`],
);

// Only the bare word dims: `task.wait` is the fix for `wait`, not a use of it.
section("legacy globals");

const LEGACY = "wait(1)\nspawn(f)\ntask.wait(1)";
check(
  "bare wait and spawn are legacy; task is a builtin and its .wait a field",
  [classes(LEGACY, "wait"), classes(LEGACY, "spawn"), classes(LEGACY, "task")],
  [["dfp-tok-legacy", "dfp-tok-prop"], ["dfp-tok-legacy"], ["dfp-tok-builtin"]],
);

/* detect.ts keys off token kind, so the legacy kind must not hide findings. */
check("…and detection still fires on the demoted kind", marks(LEGACY), ["wait warn", "spawn warn"]);

/* Legacy dimming comes from the docs' deprecated flag, not a tokenizer list. */
const CURRENT = "time()\ntick()";
check(
  "time and tick are current API: plain identifiers, and not marked",
  [classes(CURRENT, "time"), classes(CURRENT, "tick"), marks(CURRENT)],
  [["—"], ["—"], []],
);
const FLAGGED = "getfenv()\nelapsedTime()";
check(
  "getfenv and elapsedTime are dimmed AND marked, from the docs' flag alone",
  [classes(FLAGGED, "getfenv"), classes(FLAGGED, "elapsedTime"), marks(FLAGGED)],
  [["dfp-tok-legacy"], ["dfp-tok-legacy"], ["getfenv info", "elapsedTime info"]],
);

/* The docs also flag common local names like `stats` and `version`. */
const OWN = "local stats = {}\nstats.kills = 1\nprint(stats.kills)";
check(
  "a declared name is never legacy, whatever the docs flag",
  [classes(OWN, "stats"), marks(OWN)],
  [["—", "—", "—"], []],
);

/* A bare docs flag is `info`; the curated `wait` entry is `warn` and must win. */
check("a curated entry still outranks the docs' plain flag", marks("wait(1)"), ["wait warn"]);

check(
  "severity reaches the segment: error, warn and info are distinguishable",
  marks('LoadLibrary("RbxUtility")\nwait(1)\nInstance.new("Hat")'),
  ["LoadLibrary error", "wait warn", '"Hat" info'],
);

section("multi-token findings");

const PARENTED = 'Instance.new("Part", game.Workspace)';
check("the whole `, parent` argument is one mark", marks(PARENTED), [", game.Workspace warn"]);
check(
  "…and every token under it keeps its own colour",
  parts(PARENTED, ", game.Workspace"),
  [`"," dfp-tok-op`, `" " —`, `"game" dfp-tok-builtin`, `"." dfp-tok-op`, `"Workspace" dfp-tok-prop`],
);
check("a single-token finding needs no nesting", parts("wait(1)", "wait"), []);

section("punctuation");

check(
  "separators and brackets are dfp-tok-op, like the operators beside them",
  shape("local t = { a = 1; b = 2 }\nprint(t.a, t.b)"),
  [
    `"local" dfp-tok-kw`, `"t" —`, `"=" dfp-tok-op`, `"{" dfp-tok-op`, `"a" —`, `"=" dfp-tok-op`,
    `"1" dfp-tok-num`, `";" dfp-tok-op`, `"b" —`, `"=" dfp-tok-op`, `"2" dfp-tok-num`, `"}" dfp-tok-op`,
    `"print" dfp-tok-builtin`, `"(" dfp-tok-op`, `"t" —`, `"." dfp-tok-op`, `"a" dfp-tok-prop`,
    `"," dfp-tok-op`, `"t" —`, `"." dfp-tok-op`, `"b" dfp-tok-prop`, `")" dfp-tok-op`,
  ],
);

// The declared name is the last hop before the `(`.
section("function declaration sites");

const FORMS = "local function a() end\nfunction b() end\nfunction M.init() end\nfunction M:update() end";
check(
  "all four declaration forms are dfp-tok-fn",
  [classes(FORMS, "a"), classes(FORMS, "b"), classes(FORMS, "init"), classes(FORMS, "update")],
  [["dfp-tok-fn"], ["dfp-tok-fn"], ["dfp-tok-fn"], ["dfp-tok-fn"]],
);
check(
  "…and the owner in `function M.init()` is not a declaration",
  classes(FORMS, "M"),
  ["—", "—"],
);

/* A missing link beats a wrong one: a local module may share an engine class name. */
const OWN_MODULE = 'local Sound = {}\nfunction Sound:Play()\n\tprint("x")\nend\nSound:Play()';
check(
  "a module you declared yourself links to nothing, at the definition or the call",
  allApis(OWN_MODULE),
  ["print → globals.print"],
);
check(
  "…the definition is a declaration site, the later call is an ordinary method",
  classes(OWN_MODULE, "Play"),
  ["dfp-tok-fn", "dfp-tok-method"],
);

// Every docs link must be provable from position, not spelling.
section("docs links");

const ANNOTATED = "local hum: Humanoid = nil";
check("an annotation links the CLASS, never the variable", allApis(ANNOTATED), ["Humanoid → Humanoid"]);
check("…and the annotation is a type, whatever the colon suggests", classes(ANNOTATED, "Humanoid"), ["dfp-tok-type"]);

check(
  "a name the snippet declared resolves to nothing, however it is spelled",
  allApis("local Model: number = 5\nlocal Skin = {}\nprint(Model, Skin)"),
  ["print → globals.print"],
);
check(
  "…and neither does a declared name that is spelled like a global",
  allApis("local version = 2\nprint(version)"),
  ["print → globals.print"],
);

/* Inference outranks the declared-name veto. */
check(
  "a service captured into a local still links",
  apis('local Players = game:GetService("Players")\nprint(Players.LocalPlayer)', "Players"),
  ["—", "Players"],
);
check(
  "a fixed global links to the class it actually is",
  allApis("workspace.DistributedGameTime = 0"),
  ["workspace → Workspace", "DistributedGameTime → Workspace.DistributedGameTime"],
);

// The CSS targets these exact shapes, and the visual fixture uses this same path.
section("emitted markup");

const RENDERED = renderCodeBlock(
  'local hum: Humanoid = nil\nprint(hum.Health)\nInstance.new("Part", workspace)',
);

check(
  "an owner-level reference is a real link, with the token class alongside",
  RENDERED.html.includes(
    '<a class="dfp-doc-link dfp-tok-type" href="https://create.roblox.com/docs/reference/engine/classes/Humanoid"',
  ),
  true,
);
/* Member tables are too big to bundle, so the isolated world adds the href later. */
check(
  "a member-level reference ships inert: no href, no .dfp-doc-link",
  RENDERED.html.includes('<a class="dfp-tok-prop" data-dfp-api="Humanoid.Health">Health</a>'),
  true,
);
check(
  "a multi-token mark nests real elements, never innerHTML",
  RENDERED.html.includes(
    '<span class="dfp-tok-op">,</span> <span class="dfp-tok-builtin">workspace</span></span>',
  ),
  true,
);
/* Grouped, not counted: one idiom can produce dozens of findings. */
check(
  "the summary names the distinct issues",
  RENDERED.note,
  "Instance.new(…, parent) — hover or Tab for details",
);

// The isolated world's hover card reads `data-dfp-api` off the mark's span.
section("marks carry a docs reference");

check(
  "a marked global keeps the reference the unmarked one beside it has",
  [apis("wait(1)\ntick()", "wait"), apis("wait(1)\ntick()", "tick")],
  [["globals.wait"], ["globals.tick"]],
);
check(
  "a marked member resolves through its receiver, in the anchors' own vocabulary",
  apis('local part = Instance.new("Part")\npart:remove()', "remove"),
  ["Part.remove"],
);
check("…and stays bare when the receiver is unknown", apis("thing:remove()", "remove"), ["—"]);
check(
  "a deprecated class in type position references its page",
  apis("local bv: BodyVelocity = nil", "BodyVelocity"),
  ["BodyVelocity"],
);
check(
  "a multi-token mark names an argument, not an API",
  apis('Instance.new("Part", workspace)', ", workspace"),
  ["—"],
);

/* Fenced, because `wait(1)` alone is under the sniff's 12-character floor. */
const MARKED = renderCodeBlock("wait(1)", "lang-lua");
check(
  "the mark carries title, replacement, why, group and api",
  MARKED.html.startsWith(
    '<span class="dfp-dep dfp-dep--warn dfp-tok-legacy" title="Deprecated — use task.wait(). Throttled and imprecise. ' +
      "`task.wait()` resumes on the next frame with the real elapsed time, and returns it.\" " +
      'data-dfp-replacement="task.wait()" data-dfp-why="Throttled and imprecise. `task.wait()` resumes on the next frame ' +
      'with the real elapsed time, and returns it." data-dfp-group="wait" data-dfp-api="globals.wait">wait</span>',
  ),
  true,
);

// A `title` on a plain span is never announced, so each group is a button.
section("the findings note");

check(
  "no findings, no note",
  renderCodeBlock('local Players = game:GetService("Players")').note,
  null,
);

const MANY = 'wait(1)\nwait(2)\nspawn(f)\nInstance.new("Hat")\nLoadLibrary("x")';
const NOTED = renderCodeBlock(MANY, "lang-lua");
check(
  "grouped, most frequent first, folded past three, ending in the keyboard hint",
  NOTED.note,
  "wait ×2 · spawn · Hat · +1 more — hover or Tab for details",
);

const chips = NOTED.bar!.querySelectorAll(".dfp-code-finding");
check(
  "each group is a button carrying the mark's own data",
  serialize(chips[0]!),
  '<button type="button" class="dfp-code-finding" tabindex="0" title="Deprecated — use task.wait(). Throttled and imprecise. ' +
    "`task.wait()` resumes on the next frame with the real elapsed time, and returns it.\" " +
    'data-dfp-group="wait" data-dfp-replacement="task.wait()" data-dfp-why="Throttled and imprecise. `task.wait()` resumes ' +
    'on the next frame with the real elapsed time, and returns it." data-dfp-api="globals.wait">wait ×2</button>',
);
check(
  "a finding with no replacement ships an empty one, and no api when none resolved",
  serialize(chips[2]!),
  '<button type="button" class="dfp-code-finding" tabindex="-1" title="Deprecated. Hat is marked deprecated in Roblox\'s API dump." ' +
    'data-dfp-group="Hat" data-dfp-replacement="" data-dfp-why="Hat is marked deprecated in Roblox\'s API dump." data-dfp-api="Hat">Hat</button>',
);

const stops = () => chips.map((c) => c.tabIndex);
check("one tab stop per block: only the first chip is in the tab order", stops(), [0, -1, -1]);
chips[0]!.fire("keydown", { key: "ArrowRight" });
check(
  "ArrowRight moves the stop and the focus to the next chip",
  [stops(), activeElement() === chips[1]],
  [[-1, 0, -1], true],
);
chips[1]!.fire("keydown", { key: "End" });
check("End reaches the last chip", [stops(), activeElement() === chips[2]], [[-1, -1, 0], true]);
chips[2]!.fire("keydown", { key: "ArrowRight" });
check("…and the row wraps", stops(), [0, -1, -1]);
chips[0]!.fire("keydown", { key: "Tab" });
check("Tab is left to the browser, so it leaves the note", stops(), [0, -1, -1]);

/* The chip clicks code-chrome's button, since that button's label holds its state. */
let expanded = false;
const expand = new DElement("button");
expand.className = "dfp-code-expand";
expand.addEventListener("click", () => {
  expanded = true;
  NOTED.pre.classList.remove("dfp-code--clipped");
});
NOTED.pre.classList.add("dfp-code--clipped");
NOTED.pre.parentElement!.appendChild(expand);
chips[1]!.click();
const spawnMark = NOTED.pre.querySelectorAll(".dfp-dep").find((m) => m.dataset["dfpGroup"] === "spawn")!;
check(
  "clicking a chip expands through code-chrome's button, scrolls to the group's mark and flashes it",
  [expanded, spawnMark.scrolled, spawnMark.classList.contains("dfp-dep--flash")],
  [true, true, true],
);

/* The fold count is measured on hover, since the decorator can't read geometry. */
const FOLDED = renderCodeBlock(MANY, "lang-lua");
FOLDED.pre.classList.add("dfp-code--clipped");
FOLDED.pre.clientHeight = 100;
FOLDED.pre.querySelectorAll(".dfp-dep").forEach((m, i) => {
  m.offsetTop = i * 40;
  m.offsetHeight = 16;
});
FOLDED.bar!.fire("pointerenter");
check(
  "hovering a clipped block's note counts the marks below the fold",
  FOLDED.bar!.querySelector(".dfp-code-note__fold")?.textContent,
  "2 below the fold",
);
FOLDED.pre.classList.remove("dfp-code--clipped");
FOLDED.bar!.fire("focusin");
check("…and the count goes once the block is open", FOLDED.bar!.querySelector(".dfp-code-note__fold"), null);

section("composer preview");

/** A preview block as highlight.js leaves it, with Lua-grammar spans. */
function previewBlock(source: string): { preview: DElement; pre: DElement; code: DElement } {
  const preview = new DElement("div");
  preview.className = "d-editor-preview";
  const pre = new DElement("pre");
  const code = new DElement("code");
  code.className = "lang-lua hljs language-lua";
  const kw = new DElement("span");
  kw.className = "hljs-keyword";
  kw.textContent = source.slice(0, 5);
  code.appendChild(kw);
  code.appendChild(new DText(source.slice(5)));
  pre.appendChild(code);
  preview.appendChild(pre);
  return { preview, pre, code };
}
const codeHtml = (code: DElement) => code.childNodes.map(serialize).join("");

const DRAFT = "local t = wait(1)\nprint(t)";
const P = previewBlock(DRAFT);
check(
  "a pass over the preview re-tokenises the block",
  [enhancePreview(P.preview), P.code.classList.contains("dfp-luau")],
  [1, true],
);
check(
  "…with DFP's spans and a mark carrying its data, and no anchors at all",
  [
    codeHtml(P.code).startsWith('<span class="dfp-tok-kw">local</span>'),
    codeHtml(P.code).includes('data-dfp-group="wait" data-dfp-api="globals.wait">wait</span>'),
    codeHtml(P.code).includes("<a "),
    codeHtml(P.code).includes('<span class="dfp-tok-builtin">print</span>'),
  ],
  [true, true, false, true],
);
check("no note in the preview — the <pre> is still the preview's only child", P.preview.children.length, 1);
check("a second pass finds nothing to do", enhancePreview(P.preview), 0);

/* A lone identifier renders as a text node; mistaking it for hljs's loops the observer. */
const BARE = previewBlock("myVar");
check(
  "a text-only render converges: passes over `myVar` go 1, 0, 0",
  [enhancePreview(BARE.preview), enhancePreview(BARE.preview), enhancePreview(BARE.preview)],
  [1, 0, 0],
);

/* hljs's worker can rewrite innerHTML after us; attributes survive that, children don't. */
const late = new DElement("span");
late.className = "hljs-keyword";
late.textContent = "local";
P.code.replaceChildren(late, new DText(DRAFT.slice(5)));
check(
  "a block hljs rewrote after us is rendered again",
  [enhancePreview(P.preview), codeHtml(P.code).startsWith('<span class="dfp-tok-kw">local</span>')],
  [1, true],
);

const HUGE = previewBlock("local a = 1\n".repeat(401));
check(
  "a paste over 400 lines is left to hljs — typing must not stutter",
  [enhancePreview(HUGE.preview), HUGE.code.classList.contains("dfp-luau")],
  [0, false],
);

const decorate = getPreviewDecorator();
const OUTSIDE = previewBlock(DRAFT);
OUTSIDE.preview.className = "cooked";
decorate(OUTSIDE.preview);
const INSIDE = previewBlock(DRAFT);
decorate(INSIDE.pre); // handed a child; `closest()` climbs to the preview
/* Closed before the debounce; only the timer runs after detach, so it must disconnect. */
const GONE = previewBlock(DRAFT);
decorate(GONE.pre);
GONE.preview.isConnected = false;
check("the preview decorator renders nothing synchronously", INSIDE.code.classList.contains("dfp-luau"), false);
await new Promise((r) => setTimeout(r, 400));
check(
  "…and after the debounce, only the block inside a preview",
  [INSIDE.code.classList.contains("dfp-luau"), OUTSIDE.code.classList.contains("dfp-luau")],
  [true, false],
);
/* The module's own render is a mutation; drain it now or it triggers pass after pass. */
check(
  "the pass drains its own mutation from the observer, which stays connected",
  [observerFor(INSIDE.preview)?.drained, observerFor(INSIDE.preview)?.disconnected],
  [1, false],
);
check(
  "a preview closed before its timer fired is left alone and unwatched",
  [GONE.code.classList.contains("dfp-luau"), observerFor(GONE.preview)?.disconnected],
  [false, true],
);

console.log(`\n${fail === 0 ? "ALL PASS" : `${fail} FAILING`} (${pass}/${pass + fail} checks)`);
process.exit(fail === 0 ? 0 : 1);
