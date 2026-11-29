import type { DfpModule } from "../../core/registry";
import type { ModuleId } from "../../core/settings-schema";
import type { PluginApi } from "../types";
import { acceptedAnswers, getCurrentTopic, topicIdFromPath } from "../topic-data";
import { onDomChange } from "../dom-watch";
import { mountTopicToggle, unmountTopicToggle } from "../topic-toggles";

// Folds runs of replies that say nothing ("thanks", "+1", "bump") behind one line.
// When in doubt it shows the reply: a folded answer costs far more than a visible thanks.

const ROOT_FLAG = "data-dfp-quiet";
const STORAGE_KEY = "dfp:quiet-replies";

/** Row state. CSS reads these; nothing here moves or deletes a post. */
const FOLDED = "dfp-quiet";
const OPEN = "dfp-quiet--open";

const LINE = "dfp-quiet-fold";
const LINE_COUNT = "dfp-quiet-fold__count";
const LINE_HINT = "dfp-quiet-fold__hint";
const TOGGLE = "dfp-quiet-toggle";

/** Markup that means something to read; mentions and emoji are still filler. */
const CONTENT = [
  "pre",
  "code",
  "table",
  "blockquote",
  "aside",
  "ul",
  "ol",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "details",
  "iframe",
  "video",
  "audio",
  "img:not(.emoji)",
  "a[href]:not(.mention)",
  ".lightbox-wrapper",
  ".onebox",
  ".poll",
].join(",");

/** Loose on purpose: discourse-solved has moved this class across versions. */
const SOLVED = ".accepted-answer, .solved, .accepted-text, [data-solved]";

/** Length backstops; the clause rule is what decides. */
const MAX_WORDS = 14;
const MAX_CLAUSES = 4;

/** A reply with this many likes stays visible whatever it says. */
const LOUD_LIKES = 5;

/** Whole-clause filler; only add what is empty in any context (a bare "no" can answer). */
const FILLER: RegExp[] = [
  // Gratitude, and the reply to gratitude.
  /^(thanks?|thank you|thank u|thx|tysm|tyvm|much appreciated|appreciate it)( so much| a lot| a ton| very much| again| man| bro| dude| mate| for (the )?(help|this|that|info|reply|answer|response|tip|tips))*$/,
  /^(no problem|np|no worries|you'?re welcome|anytime|happy to help|glad (i could help|it helped|to help))$/,
  // "That fixed it" confirmations.
  /^(this|that|it|your (fix|answer|solution|code|snippet))? ?(worked|works|helped|helps|fixed it|did it|did the trick|was it)( perfectly| great| like a charm| a lot| a ton| for me| now| thanks)*$/,
  // Me-too.
  /^(\+1|same|same here|same (issue|problem|thing)|me too|i have (the same|this) (issue|problem|error)|following|subscribed|watching( this)?( thread)?)$/,
  // Bumps and pings.
  /^(bump+(ing)?|any (updates?|news|progress|luck)( on this)?( yet)?|(did|have) you (ever )?(fix(ed)? (this|it)|solve(d)? (this|it)|figure(d)? (it|this) out)|still (waiting|need(ing)? help)|please help|help me please|anyone)$/,
  // Applause and noise.
  /^(hi|hello|hey|lol|lmao|lmfao|oof|rip|wow|nice|cool|great|awesome|amazing|epic|based|congrats|congratulations|well done|nice one|good (job|work|luck|point))$/,
];

let enabled = false;

/** Post numbers the reader has expanded. */
const expanded = new Set<number>();

/** Bodies judged visible. Folds aren't cached, so an edited answer never stays hidden. */
let verdicts = new WeakSet<HTMLElement>();

let currentTopic: number | null = null;
/** The payload's accepted answers by post number, which cover the whole topic. */
let solvedPosts: ReadonlySet<number> = new Set();

/** The post a deep link points at, from `/t/slug/12345/678`; it never folds. */
function linkedPost(): number | null {
  const m = /^\/t\/(?:[^/]+\/)?\d+\/(\d+)/.exec(location.pathname);
  return m ? Number(m[1]) : null;
}

/** Post text with mentions dropped; walks text nodes to avoid cloning every post. */
function plainText(cooked: HTMLElement): string {
  let out = "";
  const walk = (node: Node): void => {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        out += child.nodeValue ?? "";
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        if ((child as HTMLElement).classList.contains("mention")) continue;
        walk(child);
      }
    }
  };
  walk(cooked);
  return out;
}

/** Keeps `[a-z0-9+']`, so non-Latin replies normalise to nothing and never fold. */
function normalize(clause: string): string {
  return clause
    .replace(/[^a-z0-9+' ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** True when every clause is listed filler; splits before punctuation is stripped. */
export function saysNothing(raw: string): boolean {
  const lower = raw.toLowerCase();
  const words = normalize(lower).split(" ").filter(Boolean);
  if (words.length === 0 || words.length > MAX_WORDS) return false;

  const clauses = lower
    .split(/[.!?,;:\n\r]+|\band\b|\bbut\b|\balso\b/)
    .map(normalize)
    .filter((c) => c.length > 0);
  if (clauses.length === 0 || clauses.length > MAX_CLAUSES) return false;

  return clauses.every((c) => FILLER.some((re) => re.test(c)));
}

/** The cached content verdict, or a fresh one if this post has a body yet. */
function nothingSaid(article: HTMLElement): boolean {
  const cooked = article.querySelector<HTMLElement>(".cooked");
  // No body yet, so no verdict and nothing cached.
  if (!cooked) return false;
  if (verdicts.has(cooked)) return false;

  if (cooked.querySelector(CONTENT)) {
    verdicts.add(cooked);
    return false;
  }
  const verdict = saysNothing(plainText(cooked));
  if (!verdict) verdicts.add(cooked);
  else verdicts.delete(cooked);
  return verdict;
}

/** A markup-only edit can change meaning without changing textContent. */
function invalidateVerdicts(records: MutationRecord[]): void {
  for (const record of records) {
    const target = record.target instanceof Element ? record.target : record.target.parentElement;
    const cooked = target?.closest<HTMLElement>(".cooked");
    if (cooked) verdicts.delete(cooked);
  }
}

/** Like count; abbreviated counts like "1.2k" read as infinite. */
function likeCount(article: HTMLElement): number {
  const raw = article.querySelector(".like-count")?.textContent?.trim() ?? "";
  if (!raw) return 0;
  if (/[km]/i.test(raw)) return Number.POSITIVE_INFINITY;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : 0;
}

/** Reasons to leave a reply alone that have nothing to do with what it says. */
function isProtected(row: HTMLElement, article: HTMLElement, postNumber: number): boolean {
  // The question and the accepted answer.
  if (postNumber <= 1) return true;
  if (solvedPosts.has(postNumber)) return true;
  if (row.classList.contains("accepted-answer")) return true;
  if (article.classList.contains("accepted-answer")) return true;
  if (article.querySelector(SOLVED)) return true;

  // The OP's "thanks" and "found it" look alike from here, so the OP never folds.
  if (row.classList.contains("topic-owner")) return true;

  if (postNumber === linkedPost()) return true;
  // The post Discourse just scrolled to.
  if (article.classList.contains("highlighted")) return true;

  // Discourse shows this only when someone replied, so the post likely said something.
  if (article.querySelector(".show-replies")) return true;
  if (likeCount(article) >= LOUD_LIKES) return true;
  return false;
}

interface Run {
  lead: HTMLElement;
  rows: HTMLElement[];
  numbers: number[];
}

/** The post number of a foldable row, or null for anything that breaks a run. */
function foldableNumber(node: Element): number | null {
  if (!(node instanceof HTMLElement)) return null;
  if (!node.classList.contains("topic-post")) return null;

  const article = node.querySelector<HTMLElement>(":scope > article[id^='post_']");
  if (!article) return null;
  const m = /^post_(\d+)$/.exec(article.id);
  // Expansion is keyed on post numbers, so an unnumbered row can't fold.
  if (!m) return null;
  const postNumber = Number(m[1]);

  if (!nothingSaid(article)) return null;
  if (isProtected(node, article, postNumber)) return null;
  return postNumber;
}

/** Runs of consecutive foldable posts, from the DOM each pass; any other row ends a run. */
function buildRuns(): Run[] {
  const stream = document.querySelector(".post-stream");
  if (!stream) return [];

  const runs: Run[] = [];
  let current: Run | null = null;
  for (const child of stream.children) {
    const postNumber = foldableNumber(child);
    if (postNumber === null) {
      current = null;
      continue;
    }
    const row = child as HTMLElement;
    if (!current) {
      current = { lead: row, rows: [], numbers: [] };
      runs.push(current);
    }
    current.rows.push(row);
    current.numbers.push(postNumber);
  }
  return runs;
}

/** Writes only on change: even an identical write mutates and retriggers the observer. */
function setText(el: Element | null, text: string): void {
  if (el && el.textContent !== text) el.textContent = text;
}

function buildLine(): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = LINE;

  const count = document.createElement("span");
  count.className = LINE_COUNT;
  const hint = document.createElement("span");
  hint.className = LINE_HINT;
  btn.append(count, hint);

  btn.addEventListener("click", () => toggleRun(btn));
  return btn;
}

function dropLine(row: HTMLElement): void {
  for (const line of row.querySelectorAll<HTMLElement>(`:scope > .${LINE}`)) line.remove();
}

function ensureLine(run: Run, open: boolean): void {
  const found = run.lead.querySelectorAll<HTMLElement>(`:scope > .${LINE}`);
  // Ember can re-render a row with our line already in it, so drop extras.
  for (let i = 1; i < found.length; i++) found[i]!.remove();

  let line = found[0] ?? null;
  if (!line) {
    line = buildLine();
    // Inside the lead row, since Ember diffs `.post-stream` and may drop foreign nodes.
    run.lead.insertBefore(line, run.lead.firstChild);
  }

  const n = run.rows.length;
  setText(line.querySelector(`.${LINE_COUNT}`), n === 1 ? "1 quiet reply" : `${n} quiet replies`);
  setText(line.querySelector(`.${LINE_HINT}`), open ? "hide" : "show");
  line.setAttribute("aria-expanded", String(open));
}

/** Keyed on every post in the run, so expansion survives a new lead loading above. */
function toggleRun(line: HTMLElement): void {
  const row = line.parentElement;
  if (!row) return;
  const run = buildRuns().find((r) => r.lead === row);
  if (!run) return;

  const open = run.numbers.some((n) => expanded.has(n));
  for (const n of run.numbers) {
    if (open) expanded.delete(n);
    else expanded.add(n);
  }
  pass();
  // Keep the line in view after collapsing, or the page seems to jump.
  if (open) line.scrollIntoView({ block: "nearest" });
}

function applyRuns(runs: Run[]): void {
  const live = new Set<HTMLElement>();

  for (const run of runs) {
    const open = run.numbers.some((n) => expanded.has(n));
    for (const row of run.rows) {
      row.classList.add(FOLDED);
      row.classList.toggle(OPEN, open);
      live.add(row);
      // A former lead keeps no line.
      if (row !== run.lead) dropLine(row);
    }
    ensureLine(run, open);
  }

  clearRows(live);
}

/** Hand back every row that is no longer part of a run. */
function clearRows(keep?: Set<HTMLElement>): void {
  for (const row of document.querySelectorAll<HTMLElement>(`.${FOLDED}`)) {
    if (keep?.has(row)) continue;
    row.classList.remove(FOLDED, OPEN);
    dropLine(row);
  }
}

/** The count covers loaded posts only, so it climbs as Discourse pages more in. */
function syncToggle(candidates: number): void {
  if (candidates === 0) {
    unmountTopicToggle(TOGGLE);
    return;
  }

  // mountTopicToggle reuses an existing button, so its count is updated here.
  const label = `Quiet replies (${candidates})`;
  const btn = mountTopicToggle(TOGGLE, label, () => setEnabled(!enabled));
  if (!btn) return;

  setText(btn, label);
  btn.setAttribute("aria-pressed", String(enabled));
  btn.title = enabled
    ? "Show every reply"
    : `Fold ${candidates} ${candidates === 1 ? "reply" : "replies"} that say nothing`;
}

function pass(): void {
  // Built even when off: the count decides whether the toggle exists at all.
  const runs = buildRuns();
  const candidates = runs.reduce((n, r) => n + r.rows.length, 0);

  if (enabled) applyRuns(runs);
  else clearRows();

  syncToggle(candidates);
}

function setEnabled(on: boolean): void {
  enabled = on;
  document.documentElement.toggleAttribute(ROOT_FLAG, on);
  try {
    localStorage.setItem(STORAGE_KEY, on ? "1" : "0");
  } catch {
    // Storage blocked: the toggle still works, it just isn't remembered.
  }
  pass();
}

/** Re-keys per-topic state, clearing it before the await because passes keep running. */
async function refreshTopic(): Promise<void> {
  const id = topicIdFromPath(location.pathname);
  if (id === null) {
    currentTopic = null;
    solvedPosts = new Set();
    verdicts = new WeakSet();
    expanded.clear();
    return;
  }
  if (currentTopic === id) return;

  currentTopic = id;
  solvedPosts = new Set();
  verdicts = new WeakSet();
  expanded.clear();

  const topic = await getCurrentTopic();
  if (currentTopic !== id) return;

  solvedPosts = new Set(acceptedAnswers(topic).map((answer) => answer.post_number));
  if (solvedPosts.size > 0) pass();
}

export function quietReplies(api: PluginApi): DfpModule {
  return {
    id: "quiet-replies",
    budgetMs: 150,

    install() {
      try {
        enabled = localStorage.getItem(STORAGE_KEY) === "1";
      } catch {
        enabled = false;
      }
      document.documentElement.toggleAttribute(ROOT_FLAG, enabled);

      api.onPageChange(() => {
        void refreshTopic();
        pass();
      });

      // Posts load and re-render without a route change.
      onDomChange((records) => {
        invalidateVerdicts(records);
        pass();
      });

      void refreshTopic();
      pass();
    },
  };
}
