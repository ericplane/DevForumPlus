import { getSettings, onSettingsChanged } from "../core/settings";
import {
  DEFAULT_COMPOSER_SETTINGS,
  isModuleEnabled,
  type ComposerFeature,
  type ComposerSettings,
  type DfpSettings,
  type ModuleId,
} from "../core/settings-schema";
import { looksLikeLuauText } from "../luau/sniff";

// Composer helpers: duplicate detection, the draft vault, the Luau button, a fence for
// pasted Luau, and pasting source as written. Isolated world, for UI and chrome.storage.

const MODULE_ID: ModuleId = "composer";

const DUPES_MARK = "data-dfp-dupes";
/** Read by topic-preview.ts, so a match row shows the topic's age on hover. */
const TOPIC_ATTR = "data-dfp-topic";
const TITLE_DEBOUNCE = 600;
const DRAFT_DEBOUNCE = 900;
const MIN_TITLE = 12;
/** The old single-slot drafts key, migrated into DRAFTS_KEY once. */
const DRAFT_KEY = "dfp:draft";
const DRAFTS_KEY = "dfp:drafts";
/** A draft older than this is noise, not a rescue. */
const DRAFT_TTL = 7 * 24 * 60 * 60 * 1000;
/** More contexts than anyone writes in at once; the oldest goes first. */
const DRAFT_SLOTS = 10;

interface SimilarTopic {
  topic_id: number;
  blurb?: string;
  url?: string;
}

interface TopicSummary {
  id: number;
  title?: string;
  fancy_title?: string;
  posts_count?: number;
  has_accepted_answer?: boolean;
}

interface Draft {
  title: string;
  body: string;
  at: number;
}

/** What the old single slot held. */
interface LegacyDraft extends Draft {
  path: string;
  kind?: "topic" | "reply";
}

/** Context key → the draft written there. */
type DraftStore = Record<string, Draft>;

/** The topic id in a path, or null; `/t/4738905/85` is topic 4738905, not 85. */
export function topicOf(path: string): string | null {
  const m = /^\/t\/(?:(?!\d+(?:\/|$))[^/]+\/)?(\d+)(?:[/?#]|$)/.exec(path);
  return m?.[1] ?? null;
}

/** The draft slot for a composer: `new-topic`, `pm` or `topic:<id>`; edits get none.
 * `path` should be the reply's topic link, as the composer stays open across pages. */
export function draftContext(
  action: string | null,
  hasTitleField: boolean,
  path: string,
): string | null {
  switch (action) {
    case "createTopic":
      return "new-topic";
    case "privateMessage":
      return "pm";
    case "edit":
      return null;
    case "reply":
      return `topic:${topicOf(path) ?? path}`;
  }
  return hasTitleField ? "new-topic" : `topic:${topicOf(path) ?? path}`;
}

/** Drops expired drafts, then the oldest until the store fits. */
export function pruneDrafts(store: DraftStore, now: number): DraftStore {
  const live = Object.entries(store).filter(([, d]) => now - d.at <= DRAFT_TTL);
  live.sort((a, b) => b[1].at - a[1].at);
  return Object.fromEntries(live.slice(0, DRAFT_SLOTS));
}

function decodeEntities(s: string): string {
  if (!s.includes("&")) return s;
  const el = document.createElement("textarea");
  el.innerHTML = s;
  return el.value;
}

function el(tag: string, cls?: string, text?: string): HTMLElement {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** Discourse's `composeState`; `fullscreen` counts as `open`, being the same editor. */
export type ComposerState = "open" | "saving" | "draft" | "closed";

/** The composer's state from its class: one state class at a time, unknown means closed. */
export function composerState(className: string | null | undefined): ComposerState {
  const classes = new Set((className ?? "").split(/\s+/));
  if (classes.has("open") || classes.has("fullscreen")) return "open";
  if (classes.has("saving")) return "saving";
  if (classes.has("draft")) return "draft";
  return "closed";
}

const composerNode = () => document.getElementById("reply-control");
/** The composer while it can be written in, or null. */
const composer = (): HTMLElement | null => {
  const node = composerNode();
  return node && composerState(node.className) === "open" ? node : null;
};
const titleInput = () => document.querySelector<HTMLInputElement>("#reply-title");
// Scoped to the composer, since other editors share `.d-editor-input`. Textarea only:
// rich mode is a contenteditable div, where the selection and value calls throw.
const bodyInput = (): HTMLTextAreaElement | null => {
  const n = composerNode()?.querySelector(".d-editor-input");
  return n instanceof HTMLTextAreaElement ? n : null;
};

/** The draft slot the open composer writes to. */
function contextOf(host: HTMLElement): string | null {
  const action = /\bcomposer-action-(\w+)/.exec(host.className)?.[1] ?? null;
  const where =
    host.querySelector<HTMLAnchorElement>('.reply-to a[href^="/t/"]')?.getAttribute("href") ??
    location.pathname;
  return draftContext(action, titleInput() !== null, where);
}

// ── Module gate ─────────────────────────────────────────────────────────────

/** `null` until storage has answered once. */
let enabled: boolean | null = null;
let settingsAsked = false;
let choices: ComposerSettings = { ...DEFAULT_COMPOSER_SETTINGS };
let draftGeneration = 0;

const featureOn = (feature: ComposerFeature): boolean => !!enabled && choices[feature];

function applySettings(settings: DfpSettings): void {
  enabled = settings.enabled && isModuleEnabled(settings, MODULE_ID);
  choices = settings.composer;
  if (!enabled) teardown();
  else {
    if (!featureOn("duplicateSuggestions")) clearDupes();
    if (!featureOn("localDraftBackup")) clearDraftUi();
    if (!featureOn("autoFenceLuau")) dismissFenceNote();
    if (!featureOn("toolbarHelpers")) clearToolbar();
  }
}

function readSettings(): void {
  if (settingsAsked) return;
  settingsAsked = true;
  void getSettings().then((settings) => {
    applySettings(settings);
    wire();
  });
}

/** Removes what this module rendered; listeners stay, since rebinding doubles them. */
function teardown(): void {
  clearDupes();
  clearDraftUi();
  clearToolbar();
  dismissFenceNote();
}

function clearDupes(): void {
  clearTimeout(dupeTimer);
  dupeGeneration++;
  dismissed = false;
  document.querySelectorAll(`[${DUPES_MARK}]`).forEach((node) => node.remove());
}

function clearDraftUi(): void {
  clearTimeout(draftTimer);
  draftGeneration++;
  submitted = null;
  inFlight = false;
  document.querySelectorAll(".dfp-draft").forEach((node) => node.remove());
  for (const n of document.querySelectorAll<HTMLElement>("[data-dfp-offered]")) {
    delete n.dataset.dfpOffered;
  }
}

function clearToolbar(): void {
  document.querySelectorAll(".dfp-luau-btn").forEach((node) => node.remove());
}

// ── Duplicate detection ─────────────────────────────────────────────────────

let dupeTimer = 0;
let dupeGeneration = 0;
/** Titles already answered, so retyping a character does not refetch. */
const dupeCache = new Map<string, { sim: SimilarTopic[]; topics: TopicSummary[] }>();

async function fetchSimilar(
  title: string,
  raw: string,
): Promise<{ sim: SimilarTopic[]; topics: TopicSummary[] } | null> {
  const key = title.trim().toLowerCase();
  const hit = dupeCache.get(key);
  if (hit) return hit;

  const url =
    `/topics/similar_to.json?title=${encodeURIComponent(title)}` +
    `&raw=${encodeURIComponent(raw.slice(0, 400))}`;
  const res = await fetch(url, {
    headers: { Accept: "application/json" },
    credentials: "same-origin",
  }).catch(() => null);
  if (!res?.ok) return null;
  const data = (await res.json().catch(() => null)) as {
    similar_topics?: SimilarTopic[];
    topics?: TopicSummary[];
  } | null;
  if (!data) return null;

  const out = { sim: data.similar_topics ?? [], topics: data.topics ?? [] };
  dupeCache.set(key, out);
  if (dupeCache.size > 20) dupeCache.delete(dupeCache.keys().next().value as string);
  return out;
}

/** Once the forum shows its own similar-topics popup, stand down for this page load. */
let nativeSimilar = false;
const yieldsToNative = (): boolean =>
  (nativeSimilar ||= !!composerNode()?.querySelector(".composer-popup.similar-topics"));

/** "3 replies": a topic's posts after the first, in words. */
export function replyCount(posts: number | undefined): string | null {
  if (typeof posts !== "number" || !Number.isFinite(posts) || posts < 2) return null;
  const replies = Math.floor(posts) - 1;
  return replies === 1 ? "1 reply" : `${replies} replies`;
}

function renderDupes(result: { sim: SimilarTopic[]; topics: TopicSummary[] }): void {
  const host = composer();
  const anchor = host?.querySelector(".composer-fields");
  if (!host || !anchor) return;

  host.querySelector(`[${DUPES_MARK}]`)?.remove();
  if (!result.sim.length || yieldsToNative()) return;

  // `similar_topics` has no titles; `topics` alongside it has them and the solved flag.
  const byId = new Map(result.topics.map((t) => [t.id, t]));

  const box = el("aside", "dfp-dupes");
  box.setAttribute(DUPES_MARK, "1");

  const head = el("div", "dfp-dupes__head");
  head.append(el("span", "dfp-dupes__label", "Already asked?"));
  const dismiss = el("button", "dfp-dupes__dismiss", "Dismiss") as HTMLButtonElement;
  dismiss.type = "button";
  dismiss.addEventListener("click", () => {
    box.remove();
    // Stop re-suggesting for this composer session once waved off.
    dupeGeneration++;
    dismissed = true;
  });
  head.append(dismiss);
  box.append(head);

  for (const s of result.sim.slice(0, 4)) {
    const t = byId.get(s.topic_id);
    const row = document.createElement("a");
    row.className = "dfp-dupes__row";
    row.href = s.url ?? `/t/${s.topic_id}`;
    row.target = "_blank";
    row.rel = "noopener noreferrer";
    row.setAttribute(TOPIC_ATTR, String(s.topic_id));

    row.append(el("span", "dfp-dupes__title", decodeEntities(t?.fancy_title || t?.title || `Topic ${s.topic_id}`)));
    const meta = el("span", "dfp-dupes__meta");
    if (t?.has_accepted_answer) meta.append(el("span", "dfp-dupes__solved", "solved"));
    const replies = replyCount(t?.posts_count);
    if (replies) meta.append(el("span", undefined, replies));
    row.append(meta);
    box.append(row);
  }

  anchor.after(box);
}

let dismissed = false;

function scheduleDupes(): void {
  if (!featureOn("duplicateSuggestions") || dismissed) return;
  clearTimeout(dupeTimer);
  const gen = ++dupeGeneration;
  dupeTimer = window.setTimeout(() => {
    if (!featureOn("duplicateSuggestions") || gen !== dupeGeneration) return;
    if (yieldsToNative()) {
      composer()?.querySelector(`[${DUPES_MARK}]`)?.remove();
      return;
    }
    const title = titleInput()?.value ?? "";
    const raw = bodyInput()?.value ?? "";
    // Shorter titles are too generic to match, and each keystroke would be a request.
    if (title.trim().length < MIN_TITLE) {
      composer()?.querySelector(`[${DUPES_MARK}]`)?.remove();
      return;
    }
    void fetchSimilar(title, raw).then((r) => {
      if (!r || !featureOn("duplicateSuggestions") || gen !== dupeGeneration || dismissed) return;
      renderDupes(r);
    });
  }, TITLE_DEBOUNCE);
}

// ── Draft vault ─────────────────────────────────────────────────────────────

let draftTimer = 0;

/** The context a submit is about to spend, or null. `settleSubmit` decides once the
 * composer's state changes; any later click or key in the composer withdraws it. */
let submitted: string | null = null;
/** A submit named and its request out: `saving` seen, outcome unknown. */
let inFlight = false;

/** One submit step: `closed` spends the named draft, `open` after `saving` is a refusal.
 * A close with no `saving` seen still spends: one observer callback can see both flips. */
export function settleSubmit(
  state: ComposerState,
  submitted: string | null,
  inFlight: boolean,
): { submitted: string | null; inFlight: boolean; spend: string | null } {
  switch (state) {
    case "saving":
      return { submitted, inFlight: true, spend: null };
    case "draft":
      return { submitted, inFlight, spend: null };
    case "closed":
      return { submitted: null, inFlight: false, spend: submitted };
    case "open":
      return inFlight ? { submitted: null, inFlight: false, spend: null } : { submitted, inFlight, spend: null };
  }
}

/** Storage may hold other versions' data, so nothing read from it is trusted. */
function isDraft(v: unknown): v is Draft {
  const d = v as Partial<Draft> | null;
  return (
    typeof d === "object" &&
    d !== null &&
    typeof d.title === "string" &&
    typeof d.body === "string" &&
    typeof d.at === "number"
  );
}

/** Folds the old single-slot draft into the store under its context; never overwrites. */
export function foldLegacyDraft(drafts: DraftStore, legacy: unknown): DraftStore {
  if (!isDraft(legacy)) return drafts;
  const { kind, path } = legacy as Draft & Partial<LegacyDraft>;
  const was = kind ?? (legacy.title.trim() ? "topic" : "reply");
  const id = typeof path === "string" ? topicOf(path) : null;
  const ctx = was === "topic" ? "new-topic" : id ? `topic:${id}` : null;
  if (ctx && !drafts[ctx]) drafts[ctx] = { title: legacy.title, body: legacy.body, at: legacy.at };
  return drafts;
}

/** Every draft, with the old single slot folded in; the old key is removed once read. */
async function loadDrafts(): Promise<DraftStore> {
  const store = await chrome.storage.local.get([DRAFTS_KEY, DRAFT_KEY]);
  const raw = store[DRAFTS_KEY] as Record<string, unknown> | undefined;
  const drafts: DraftStore = {};
  for (const [ctx, d] of Object.entries(raw ?? {})) if (isDraft(d)) drafts[ctx] = d;

  const legacy: unknown = store[DRAFT_KEY];
  if (legacy !== undefined) {
    foldLegacyDraft(drafts, legacy);
    void chrome.storage.local.remove(DRAFT_KEY).catch(() => {});
  }
  return drafts;
}

/** Queues every read-modify-write of the store, so a slow save can't undo a spend. */
let vault: Promise<unknown> = Promise.resolve();
function withDrafts<T>(fn: (drafts: DraftStore) => T | Promise<T>): Promise<T> {
  const next = vault.then(() => loadDrafts()).then(fn);
  vault = next.catch(() => undefined);
  return next;
}

/** Saves the composer locally, for the crashes and closed tabs server drafts miss. */
function saveDraft(): void {
  if (!featureOn("localDraftBackup")) return;
  clearTimeout(draftTimer);
  const gen = draftGeneration;
  draftTimer = window.setTimeout(() => {
    if (!featureOn("localDraftBackup") || gen !== draftGeneration) return;
    const host = composer();
    const ctx = host && contextOf(host);
    if (!ctx) return;
    const title = titleInput()?.value ?? "";
    const body = bodyInput()?.value ?? "";
    if (!title.trim() && body.trim().length < 40) return;
    void withDrafts((drafts) => {
      if (!featureOn("localDraftBackup") || gen !== draftGeneration) return;
      drafts[ctx] = { title, body, at: Date.now() };
      return chrome.storage.local.set({ [DRAFTS_KEY]: pruneDrafts(drafts, Date.now()) });
    }).catch(() => {});
  }, DRAFT_DEBOUNCE);
}

function removeDraft(ctx: string): void {
  void withDrafts((drafts) => {
    delete drafts[ctx];
    return chrome.storage.local.set({ [DRAFTS_KEY]: drafts });
  }).catch(() => {});
}

function offerDraft(): void {
  if (!featureOn("localDraftBackup")) return;
  const host = composer();
  const anchor = host?.querySelector(".composer-fields");
  if (!host || !anchor || host.querySelector(".dfp-draft")) return;
  const ctx = contextOf(host);
  if (!ctx) return;
  const gen = draftGeneration;

  // Through the queue, so a remove asked for just before is seen.
  void withDrafts((drafts) => drafts[ctx]).then((draft) => {
    if (!draft || !featureOn("localDraftBackup") || gen !== draftGeneration || composer() !== host || contextOf(host) !== ctx) return;
    if (Date.now() - draft.at > DRAFT_TTL) {
      removeDraft(ctx);
      return;
    }
    // Only offer into an empty composer, never over something being written.
    const t = titleInput();
    const b = bodyInput();
    if (!b || t?.value.trim() || b.value.trim()) return;
    if (!draft.title.trim() && !draft.body.trim()) return;

    const box = el("aside", "dfp-draft");
    const when = new Date(draft.at).toLocaleString();
    box.append(
      el("span", "dfp-draft__text", `Unsent draft from ${when}: “${draft.title.slice(0, 48) || draft.body.slice(0, 48)}…”`),
    );

    const restore = el("button", "dfp-draft__restore", "Restore") as HTMLButtonElement;
    restore.type = "button";
    restore.addEventListener("click", () => {
      if (!featureOn("localDraftBackup")) return;
      if (t) setNative(t, draft.title);
      setNative(b, draft.body);
      box.remove();
    });

    const discard = el("button", "dfp-draft__discard", "Discard") as HTMLButtonElement;
    discard.type = "button";
    discard.addEventListener("click", () => {
      if (!featureOn("localDraftBackup")) return;
      removeDraft(ctx);
      box.remove();
    });

    box.append(restore, discard);
    anchor.after(box);
  }).catch(() => {});
}

/** Sets a value the way typing would, so Ember sees the change. */
function setNative(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const desc = Object.getOwnPropertyDescriptor(proto, "value");
  desc?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

// ── Luau code block button ──────────────────────────────────────────────────

/** Wraps `[start, end)` in a Luau fence on its own line, selecting the code inside it. */
export function luauFence(
  value: string,
  start: number,
  end: number,
): { value: string; caret: number; length: number } {
  const selected = value.slice(start, end);
  const before = value.slice(0, start);
  const after = value.slice(end);
  const lead = before && !before.endsWith("\n") ? "\n" : "";
  const block = `${lead}\`\`\`lua\n${selected}\n\`\`\`\n`;
  return {
    value: before + block + after,
    caret: before.length + lead.length + "```lua\n".length,
    length: selected.length,
  };
}

/** Icon-only Luau fence button after the forum's code button; labels don't fit the bar. */
function addLuauButton(): void {
  const bar = composer()?.querySelector(".d-editor-button-bar");
  if (!bar || bar.querySelector(".dfp-luau-btn")) return;

  // The forum's toolbar classes and zero-width-space span, so it sizes like the rest.
  const b = el("button", "btn no-text btn-icon dfp-luau-btn") as HTMLButtonElement;
  b.type = "button";
  b.title = "Insert a Luau code block";
  b.setAttribute("aria-label", "Insert a Luau code block");
  const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  icon.setAttribute("class", "fa d-icon d-icon-cube svg-icon svg-string");
  icon.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", "#cube");
  icon.append(use);
  const spacer = el("span", undefined, "​");
  spacer.setAttribute("aria-hidden", "true");
  b.append(icon, spacer);
  b.addEventListener("click", () => {
    if (!featureOn("toolbarHelpers")) return;
    const ta = bodyInput();
    if (!ta) return;
    const start = ta.selectionStart ?? ta.value.length;
    const end = ta.selectionEnd ?? start;
    const fenced = luauFence(ta.value, start, end);
    setNative(ta, fenced.value);
    ta.focus();
    ta.setSelectionRange(fenced.caret, fenced.caret + fenced.length);
  });

  // The forum names toolbar buttons by id, so its generic code button is `.code`.
  const code = bar.querySelector(".code");
  if (code) code.after(b);
  else bar.appendChild(b);
}

// ── Paste-to-fence ──────────────────────────────────────────────────────────

// A paste that reads as Luau lands fenced, with an undo note until the author types on.
// Handled pastes stop propagation: the forum's handler ignores defaultPrevented.

/** The note stays at least this long, whatever the author types meanwhile. */
const FENCE_NOTE_FLOOR_MS = 5000;
const MIN_PASTE_LINES = 3;
/** A fence opener at the start of a line, as markdown-it requires. */
const FENCE_LINE = /(?:^|\n)[ \t]{0,3}(?:```|~~~)/;

/** An odd number of line-start fences before the caret means it is in one. */
export function insideFence(value: string, caret: number): boolean {
  return (value.slice(0, caret).split(FENCE_LINE).length - 1) % 2 === 1;
}

/** Whether a paste is Luau worth fencing. */
export function wantsLuauFence(text: string): boolean {
  const t = text.replace(/\r\n?/g, "\n").trim();
  if (t.split("\n").length < MIN_PASTE_LINES) return false;
  if (FENCE_LINE.test(t)) return false;
  return looksLikeLuauText(t);
}

export interface FencedPaste {
  /** The composer's value with the paste fenced. */
  value: string;
  /** After the closing fence, so what is typed next is prose below the code. */
  caret: number;
  /** Where the block starts in `value`, and the block itself: undo's key. */
  at: number;
  block: string;
  /** The paste as it arrived, which undo puts back in the block's place. */
  text: string;
}

/** Inserts `raw` at `[start, end)`, fenced; trailing newlines go, but undo keeps them. */
export function fencePaste(value: string, start: number, end: number, raw: string): FencedPaste {
  const text = raw.replace(/\r\n?/g, "\n");
  const code = text.replace(/\n+$/, "");
  const after = value.slice(end);
  const fenced = luauFence(value.slice(0, start) + code + after, start, start + code.length);
  const block = fenced.value.slice(start, fenced.value.length - after.length);
  return { value: fenced.value, caret: start + block.length, at: start, block, text };
}

/** The raw paste back in the block's place, or null once the block itself was edited. */
export function undoFencedPaste(
  value: string,
  paste: FencedPaste,
): { value: string; caret: number } | null {
  const tail = paste.at + paste.block.length;
  if (value.slice(paste.at, tail) !== paste.block) return null;
  return {
    value: value.slice(0, paste.at) + paste.text + value.slice(tail),
    caret: paste.at + paste.text.length,
  };
}

/** The undo note stays until the author types again, and never goes before the floor. */
export function fenceNoteStays(elapsedMs: number, edited: boolean): boolean {
  return !edited || elapsedMs < FENCE_NOTE_FLOOR_MS;
}

/** Removes the note that is up, and its listeners; a no-op with none up. */
let dismissFenceNote: () => void = () => {};

/** The undo note, at the end of the toolbar so the textarea doesn't move. */
function showFenceNote(ta: HTMLTextAreaElement, paste: FencedPaste): void {
  const bar = composer()?.querySelector(".d-editor-button-bar");
  if (!bar) return;
  dismissFenceNote();

  // Filled a tick after mounting, as live regions only announce changes. A timer, since
  // requestAnimationFrame doesn't fire in a hidden tab.
  const note = el("span", "dfp-fence-note");
  note.setAttribute("role", "status");
  const undo = el("button", "dfp-fence-note__undo", "undo") as HTMLButtonElement;
  undo.type = "button";
  undo.addEventListener("click", () => {
    dismissFenceNote();
    const back = undoFencedPaste(ta.value, paste);
    if (!back) return;
    setNative(ta, back.value);
    ta.focus();
    ta.setSelectionRange(back.caret, back.caret);
  });
  bar.append(note);
  const fill = window.setTimeout(() => note.append("Fenced as Luau — ", undo), 0);

  // Bound after the fence's own `input`, so the first edit seen is the author's.
  const shownAt = Date.now();
  let edited = false;
  const settle = (elapsed = Date.now() - shownAt): void => {
    if (!fenceNoteStays(elapsed, edited)) dismissFenceNote();
  };
  const onEdit = (): void => {
    edited = true;
    settle();
  };
  ta.addEventListener("input", onEdit);
  ta.addEventListener("paste", onEdit);
  const floor = window.setTimeout(() => settle(FENCE_NOTE_FLOOR_MS), FENCE_NOTE_FLOOR_MS);

  dismissFenceNote = () => {
    clearTimeout(fill);
    clearTimeout(floor);
    ta.removeEventListener("input", onEdit);
    ta.removeEventListener("paste", onEdit);
    note.remove();
    dismissFenceNote = () => {};
  };
}

// ── Paste as written ────────────────────────────────────────────────────────

// The forum converts pasted HTML to markdown and escapes the markdown already in it.
// For source, stop the paste before the forum's handler so the browser pastes the text.

/** The clipboard type VS Code and editors built on it add to copies. */
const EDITOR_FLAVOUR = "vscode-editor-data";

/** Any tag but a plain wrapper, so an unexpected tag counts as formatting. */
const FORMATTING_TAG =
  /<\/?(?!(?:html|head|body|meta|title|style|link|div|span|p|br|font|o:p)\b(?![\w:-]))[a-z]/i;

/** Markdown or BBCode prose doesn't produce by accident; one match is enough. */
const MARKUP: readonly RegExp[] = [
  /^[ \t]{0,3}(?:```|~~~)/m, // a code fence
  /^#{1,6}[ \t]+\S/m, // a heading
  /!?\[[^\]\n]*\]\([^)\s]+(?:[ \t]+"[^"\n]*")?\)/, // a link or an image
  /\*\*(?=\S)[^\n]*?\S\*\*/, // bold
  /`[^`\n]+`/, // inline code
  /^>[ \t]?\S/m, // a quote
  /^\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)+\|?[ \t]*$/m, // the rule under a table's head
  /\[\/?(?:details|quote|code|spoiler|poll|wrap|grid|date)\b[^\]\n]*\]/i, // the BBCode Discourse reads
  /\bupload:\/\/\w/, // an upload that is already on the forum
];
/** One `- item` is a dash; two are a list. */
const LIST_LINE = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\S/gm;
/** A lone URL; pasted over a selection, the forum links the selection to it. */
const LONE_URL = /^\s*(?:https?:\/\/|www\.)\S+\s*$/i;

/** Whether `text` is markdown source rather than prose. */
export function readsAsMarkup(text: string): boolean {
  const t = text.replace(/\r\n?/g, "\n");
  return MARKUP.some((re) => re.test(t)) || (t.match(LIST_LINE)?.length ?? 0) > 1;
}

/** Whether a code editor filled the clipboard: VS Code's own type, or `white-space: pre`
 * on the first styled element (last declaration wins, as Google Docs writes two). */
export function fromCodeEditor(html: string, types: Iterable<string> = []): boolean {
  for (const type of types) if (type === EDITOR_FLAVOUR) return true;
  const style = /<[a-z][^>]*?\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(html);
  const set = (style?.[1] ?? style?.[2] ?? "").match(/(?:^|;)\s*white-space\s*:\s*[a-z-]+/gi)?.pop();
  return !!set && /:\s*pre$/i.test(set);
}

/** Paste as plain text only when the HTML adds no formatting and the text is source. */
export function pastesAsWritten(text: string, html: string, types: Iterable<string> = []): boolean {
  if (!html || !text.trim() || FORMATTING_TAG.test(html)) return false;
  return fromCodeEditor(html, types) || readsAsMarkup(text);
}

function onPaste(e: ClipboardEvent): void {
  if (!enabled || e.defaultPrevented) return;
  const ta = e.currentTarget;
  const data = e.clipboardData;
  if (!(ta instanceof HTMLTextAreaElement) || !data || data.files.length) return;
  const html = data.getData("text/html");
  const text = data.getData("text/plain");

  if (featureOn("autoFenceLuau") && !/<pre[\s>]/i.test(html) && wantsLuauFence(text)) {
    const start = ta.selectionStart;
    if (!insideFence(ta.value, start)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      const paste = fencePaste(ta.value, start, ta.selectionEnd, text);
      setNative(ta, paste.value);
      ta.setSelectionRange(paste.caret, paste.caret);
      showFenceNote(ta, paste);
      return;
    }
  }

  // A URL pasted over a selection is the forum's link shortcut, so leave it to the forum.
  if (!featureOn("pasteAsWritten")) return;
  if (ta.selectionStart !== ta.selectionEnd && LONE_URL.test(text)) return;
  if (pastesAsWritten(text, html, data.types ?? [])) e.stopImmediatePropagation();
}

// ── Wiring ──────────────────────────────────────────────────────────────────

/** Runs on every mutation in `#reply-control`: Ember rebuilds parts of it at any time. */
function wire(): void {
  const node = composerNode();
  const state = composerState(node?.className);

  // Runs on every state, open included: returning to open after `saving` is a refusal.
  const settled = settleSubmit(state, submitted, inFlight);
  submitted = settled.submitted;
  inFlight = settled.inFlight;
  if (settled.spend && featureOn("localDraftBackup")) removeDraft(settled.spend);

  if (state !== "open" || !node) {
    // Only a real close re-offers duplicates; saving and minimised keep the text.
    if (state === "closed") dismissed = false;
    return;
  }
  const host = node;
  if (enabled === null) {
    readSettings();
    return;
  }
  if (!enabled) return;

  // The forum's own popup is up: remove the DFP list, not just hide it.
  if (yieldsToNative()) host.querySelector(`[${DUPES_MARK}]`)?.remove();

  // No textarea means rich mode (same button bar), so the Luau button goes too.
  const b = bodyInput();
  if (!b) {
    clearToolbar();
    return;
  }
  if (featureOn("toolbarHelpers")) addLuauButton();
  const t = titleInput();

  if (t && !t.dataset.dfpWired) {
    t.dataset.dfpWired = "1";
    t.addEventListener("input", () => {
      scheduleDupes();
      saveDraft();
    });
  }
  if (!b.dataset.dfpWired) {
    b.dataset.dfpWired = "1";
    b.addEventListener("input", saveDraft);
    b.addEventListener("paste", onPaste, { capture: true });
  }
  // A mark of its own, which teardown() clears, so re-enabling offers the draft again.
  if (featureOn("localDraftBackup") && !b.dataset.dfpOffered) {
    b.dataset.dfpOffered = "1";
    offerDraft();
  }

  // Bound once on the reused node, in capture so forum handlers can't hide the event.
  // Only an enabled Create names the draft; Ctrl+Enter fires even when it is disabled.
  // Escape withdraws it, since it minimises and a close from the bar goes unheard.
  if (!host.dataset.dfpWired) {
    host.dataset.dfpWired = "1";
    const canSubmit = (): boolean => {
      const create = host.querySelector<HTMLButtonElement>(".create");
      return create !== null && !create.disabled;
    };
    host.addEventListener(
      "click",
      (e) => {
        const create = e.target instanceof Element && e.target.closest(".create");
        submitted = featureOn("localDraftBackup") && create && canSubmit() ? contextOf(host) : null;
      },
      { capture: true },
    );
    host.addEventListener(
      "keydown",
      (e) => {
        if (!featureOn("localDraftBackup")) return;
        if (e.key === "Escape") submitted = null;
        else if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && canSubmit()) submitted = contextOf(host);
      },
      { capture: true },
    );
    host.addEventListener("input", () => (submitted = null), { capture: true });
  }
}

/** Waits for `#reply-control`, then observes only that node; the forum renders it once. */
export function mountComposer(): void {
  onSettingsChanged((settings) => {
    applySettings(settings);
    if (enabled) wire();
  });

  const inner = new MutationObserver(() => wire());
  const adopt = (): boolean => {
    const host = document.getElementById("reply-control");
    if (!host) return false;
    inner.observe(host, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class"],
    });
    wire();
    return true;
  };
  if (adopt()) return;

  const outer = new MutationObserver(() => {
    if (adopt()) outer.disconnect();
  });
  outer.observe(document.documentElement, { childList: true, subtree: true });
}
