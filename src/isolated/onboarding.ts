// A one-time card for the three features you can't discover by looking.

import { chord } from "./platform";

// Outside settings, so resetting settings doesn't bring the card back.
const KEY = "dfp:onboarded";
const HOST_ID = "dfp-onboarding";

interface Tip {
  key: string;
  what: string;
  /** Draw `key` as a key cap rather than a name. */
  chord?: true;
}

const TIPS: Tip[] = [
  { key: chord("K"), what: "Search topics and jump to any category", chord: true },
  // The control's own label, so a reader can find it.
  {
    key: "Topic tools",
    what: "Menu in the timeline rail on the right (beside the progress pill on narrow screens): thread view, quiet replies, pin the opening post and key replies",
  },
  { key: "Hover a Luau name", what: "Signature and docs, offline, in any post" },
];

/* Border-box keeps the 20px inset on phones; the primary darkens on hover for AA contrast.
 * Most notes live here: comments inside the string ship in isolated.js. */
const CSS = `
:host { all: initial; }
.card {
  position: fixed;
  inset-block-end: 20px;
  inset-inline-end: 20px;
  z-index: 2147483000;
  box-sizing: border-box;
  inline-size: min(24rem, calc(100vw - 40px));
  padding: 16px;
  background: var(--dfp-surface-3, #25282e);
  border: 1px solid var(--dfp-stroke-default, var(--dfp-border, #2b2e34));
  border-radius: var(--dfp-r-sm, 8px);
  box-shadow: 0 6px 20px rgb(0 0 0 / 0.16), 0 4px 16px rgb(0 0 0 / 0.12);
  color: var(--dfp-text, #eff4fc);
  font-family: var(--dfp-font, BuilderSans, "Builder Sans", system-ui, sans-serif);
  /* Custom properties pass "all: initial", so the Text size setting applies here. */
  font-size: calc(14px * var(--dfp-font-scale, 1));
  line-height: 1.4;
  animation: in var(--dfp-dur-2, 200ms) var(--dfp-ease, cubic-bezier(0.2, 0, 0, 1));
}
@keyframes in { from { opacity: 0; transform: translateY(8px) } to { opacity: 1; transform: none } }
@media (prefers-reduced-motion: reduce) { .card { animation: none } }
h2 { margin: 0 0 4px; font-size: calc(16px * var(--dfp-font-scale, 1)); font-weight: 700; line-height: 1.4; }
p.sub { margin: 0 0 16px; color: var(--dfp-text-2, #b4b8c0); }
ul { list-style: none; margin: 0 0 16px; padding: 0; display: grid; gap: 12px; }
li { display: flex; flex-direction: column; align-items: flex-start; gap: 4px; }
.k { font-weight: 700; }
kbd {
  font-family: inherit;
  font-size: calc(12px * var(--dfp-font-scale, 1));
  font-weight: 600;
  line-height: calc(16px * var(--dfp-font-scale, 1));
  white-space: nowrap;
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--dfp-shift-300, color-mix(in oklab, var(--dfp-text, #eff4fc) 12%, transparent));
}
.what { color: var(--dfp-text-2, #b4b8c0); }
.row { display: flex; gap: 8px; justify-content: flex-end; }
button {
  all: unset;
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  min-block-size: calc(32px * var(--dfp-font-scale, 1));
  padding: 0 12px;
  border-radius: var(--dfp-r-sm, 8px);
  font-size: calc(14px * var(--dfp-font-scale, 1));
  font-weight: 700;
  cursor: pointer;
  background: var(--dfp-shift-300, color-mix(in oklab, var(--dfp-text, #eff4fc) 12%, transparent));
  color: var(--dfp-text, #eff4fc);
}
button:hover { background: var(--dfp-shift-400, color-mix(in oklab, var(--dfp-text, #eff4fc) 16%, transparent)); }
button.primary {
  background: var(--dfp-accent-strong, #007ab7);
  color: var(--dfp-on-accent, #ffffff);
}
button.primary:hover {
  background: color-mix(in oklab, var(--dfp-accent-strong, #007ab7) 88%, black);
}
button:focus-visible { outline: 2px solid var(--dfp-accent, #37b3ff); outline-offset: 2px; }
`;

function el(tag: string, cls?: string, text?: string): HTMLElement {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function build(dismiss: () => void): DocumentFragment {
  const frag = document.createDocumentFragment();
  const card = el("div", "card");
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-label", "DevForum Plus is installed");

  card.append(el("h2", undefined, "DevForum Plus is on"));
  card.append(
    el("p", "sub", "Most of it you can see. These three you cannot:"),
  );

  const list = el("ul");
  for (const tip of TIPS) {
    const li = el("li");
    li.append(
      tip.chord ? el("kbd", undefined, tip.key) : el("span", "k", tip.key),
      el("span", "what", tip.what),
    );
    list.append(li);
  }
  card.append(list);

  const row = el("div", "row");
  const settings = el("button", undefined, "Settings") as HTMLButtonElement;
  settings.type = "button";
  settings.addEventListener("click", () => {
    // `openOptionsPage` is background-only, so ask the background to open it.
    void chrome.runtime.sendMessage({ t: "dfp:open-options" }).catch(() => {});
    dismiss();
  });

  const ok = el("button", "primary", "Got it") as HTMLButtonElement;
  ok.type = "button";
  ok.addEventListener("click", dismiss);

  row.append(settings, ok);
  card.append(row);
  frag.append(card);
  return frag;
}

export function mountOnboarding(): void {
  void chrome.storage.local
    .get(KEY)
    .then((store) => {
      if (store[KEY]) return;
      present();
    })
    .catch(() => {
      // No storage: better never to show the card than to show it on every load.
    });
}

/** Clears the dismissal first, so the card returns if a page load closes it unread. */
export function showOnboarding(): void {
  void chrome.storage.local
    .remove(KEY)
    .catch(() => {})
    .then(present);
}

function present(): void {
  // Only on a real forum page, not on a redirect or an error page.
  if (!document.body) return;
  if (document.getElementById(HOST_ID)) return;

  const host = document.createElement("div");
  host.id = HOST_ID;
  const shadow = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = CSS;

  // The palette prevents the default on its own Escape, so one press closes one overlay.
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && !e.defaultPrevented) dismiss();
  };
  const dismiss = () => {
    host.remove();
    removeEventListener("keydown", onKey);
    void chrome.storage.local.set({ [KEY]: Date.now() }).catch(() => {});
  };

  shadow.append(style, build(dismiss));
  document.body.appendChild(host);
  addEventListener("keydown", onKey);
}
