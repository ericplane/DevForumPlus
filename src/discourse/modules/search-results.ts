import type { DfpModule } from "../../core/registry";
import type { PluginApi } from "../types";
import { onDomChange } from "../dom-watch";
import { routeTo } from "../navigation";
import { createPostPreview, previewTarget } from "../../shared/post-preview";

/** Full-page search rows. Only DFP nodes are added or removed; Ember owns the rest. */
const ROW = ".search-container .fps-result";
const ENHANCED = "data-dfp-search-layout";

/** Keep quoted phrases, including spaces and escaped quotes, as one token. */
export function searchTokens(query: string): string[] {
  const tokens: string[] = [];
  let start = 0;
  let quote = "";
  for (let i = 0; i <= query.length; i++) {
    const ch = query[i];
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = "";
    } else if ((ch === '"' || ch === "'") && (i === start || query[i - 1] === ":")) quote = ch;
    else if (ch === undefined || /\s/.test(ch)) {
      if (i > start) tokens.push(query.slice(start, i));
      start = i + 1;
    }
  }
  if (start < query.length && quote) tokens.push(query.slice(start));
  return tokens;
}

/** Adds or removes a token; only mutually exclusive filters replace each other. */
export function toggleSearchToken(query: string, token: string): string {
  const tokens = searchTokens(query);
  const present = tokens.includes(token);
  const keep = tokens.filter((value) => {
    if (value === token) return false;
    if (/^status:(un)?solved$/.test(token)) return !/^status:(un)?solved$/.test(value);
    if (token.startsWith("after:")) return !/^after:[^"']+$/.test(value);
    return true;
  });
  if (!present) keep.push(token);
  return keep.join(" ");
}

function queryInput(): HTMLInputElement | null {
  return document.querySelector(".search-container input.search-query, .search-container .search-bar input[type='search']");
}

function query(): string {
  return queryInput()?.value ?? new URLSearchParams(location.search).get("q") ?? "";
}

function page(): string { return location.pathname + location.search; }

interface ResultState {
  href: string;
  page: string;
  query: string;
  meta: HTMLElement;
  controls: HTMLElement;
  button: HTMLButtonElement;
  signature: string;
  preview?: ReturnType<typeof createPostPreview>;
}

export function searchResults(api: PluginApi): DfpModule {
  return {
    id: "search-results",
    budgetMs: 80,
    install() {
      const states = new Map<HTMLElement, ResultState>();
      let filters: HTMLElement | undefined;
      let currentPage = page();
      const since = new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10);
      const choices = [
        ["Solved", "status:solved"], ["Unsolved", "status:unsolved"],
        ["Past year", `after:${since}`], ["Title only", "in:title"], ["My bookmarks", "in:bookmarks"],
      ];
      const active = () => /^\/search\/?$/.test(location.pathname) && document.documentElement.hasAttribute("data-dfp");

      const close = (state: ResultState, focus = false) => {
        state.preview?.dispose();
        state.preview = undefined;
        state.button.textContent = "Preview reply";
        state.button.setAttribute("aria-expanded", "false");
        state.button.removeAttribute("aria-controls");
        if (focus) state.button.focus();
      };
      const remove = (row: HTMLElement, state: ResultState) => {
        state.preview?.dispose();
        state.meta.remove();
        state.controls.remove();
        row.removeAttribute(ENHANCED);
        states.delete(row);
      };
      const clear = () => {
        for (const [row, state] of states) remove(row, state);
        filters?.remove();
        filters = undefined;
      };

      const syncFilters = () => {
        const header = document.querySelector(".search-container .search-header");
        if (!header) return;
        if (!filters?.isConnected || filters.parentElement !== header) {
          filters?.remove();
          filters = document.createElement("div");
          filters.className = "dfp-search-filters";
          filters.setAttribute("role", "group");
          filters.setAttribute("aria-label", "Quick search filters");
          for (const [label, token] of choices) {
            const button = document.createElement("button");
            button.className = "btn btn-default dfp-search-filter";
            button.type = "button";
            button.textContent = label!;
            button.dataset.token = token!;
            button.addEventListener("click", () => {
              if (!active()) return;
              const params = new URLSearchParams(location.search);
              params.set("q", toggleSearchToken(query(), token!));
              params.delete("page");
              routeTo(`/search?${params}`);
            });
            filters.appendChild(button);
          }
          header.appendChild(filters);
        }
        const tokens = searchTokens(query());
        for (const button of filters.querySelectorAll<HTMLButtonElement>("button")) {
          const pressed = String(tokens.includes(button.dataset.token!));
          if (button.getAttribute("aria-pressed") !== pressed) button.setAttribute("aria-pressed", pressed);
        }
      };

      const enhance = (row: HTMLElement) => {
        const anchor = row.querySelector<HTMLAnchorElement>(".fps-topic .topic a.search-link");
        const href = anchor?.getAttribute("href");
        const target = href && previewTarget(href);
        const topic = row.querySelector<HTMLElement>(".fps-topic");
        let state = states.get(row);
        if (!target || !topic) {
          if (state) remove(row, state);
          return;
        }
        if (state && (state.href !== href || state.page !== page() || !state.controls.isConnected || !state.meta.isConnected)) {
          remove(row, state);
          state = undefined;
        }
        if (!state) {
          const meta = document.createElement("span");
          meta.className = "dfp-search-meta";
          const controls = document.createElement("div");
          controls.className = "dfp-search-actions";
          const button = document.createElement("button");
          button.type = "button";
          button.className = "btn btn-default dfp-search-preview";
          button.textContent = "Preview reply";
          button.setAttribute("aria-expanded", "false");
          controls.appendChild(button);
          state = { href: href!, page: page(), query: query(), meta, controls, button, signature: "" };
          const owned = state;
          button.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            if (!active() || !row.isConnected || owned.page !== page() || owned.query !== query() || anchor!.getAttribute("href") !== owned.href) return;
            if (owned.preview) { close(owned); return; }
            owned.preview = createPostPreview(owned.href);
            button.textContent = "Close preview";
            button.setAttribute("aria-expanded", "true");
            button.setAttribute("aria-controls", owned.preview.element.id);
            owned.preview.element.addEventListener("keydown", (e) => {
              if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(owned, true); }
            });
            controls.after(owned.preview.element);
          });
          (topic.querySelector(".search-category") ?? topic).appendChild(meta);
          topic.appendChild(controls);
          row.setAttribute(ENHANCED, "");
          states.set(row, state);
        }
        const date = row.querySelector(".blurb .date")?.textContent?.replace(/\s*[-–—]\s*$/, "").trim() ?? "";
        const author = row.querySelector(".author [data-user-card]")?.getAttribute("data-user-card") ?? "";
        const age = row.querySelector(".blurb .dfp-search-age")?.textContent ?? "";
        const solved = !!row.querySelector(".topic-status .d-icon-square-check, .topic-status .d-icon-far-square-check");
        const closed = !!row.querySelector(".topic-status .d-icon-lock");
        const labels = [author ? `By ${author}` : "", date, target.post === 1 ? "Original post" : target.post ? `Reply #${target.post}` : "", solved ? "Solved" : "", closed ? "Closed" : "", age].filter(Boolean);
        const signature = JSON.stringify(labels);
        if (state.signature !== signature) {
          state.signature = signature;
          state.meta.replaceChildren(...labels.map((text) => {
            const span = document.createElement("span");
            span.textContent = text;
            if (text === "Solved") span.className = "dfp-search-solved";
            else if (text === age) span.className = "dfp-search-age";
            return span;
          }));
        }
      };

      const sync = () => {
        if (!active()) { clear(); return; }
        if (page() !== currentPage) { clear(); currentPage = page(); }
        for (const [row, state] of states) if (!row.isConnected || !row.matches(ROW)) remove(row, state);
        syncFilters();
        for (const row of document.querySelectorAll<HTMLElement>(ROW)) enhance(row);
      };
      document.addEventListener("input", (event) => {
        if (active() && event.target === queryInput()) {
          for (const state of states.values()) {
            if (state.query !== query() && state.preview) close(state);
            state.button.disabled = state.query !== query();
          }
          syncFilters();
        }
      });
      api.onPageChange(sync);
      onDomChange(sync);
      sync();
    },
  };
}
