import type { DfpModule } from "../../core/registry";
import type { PluginApi } from "../types";
import { decorateCooked } from "../decorate";
import { articleOf } from "../topic-data";
import { onDomChange } from "../dom-watch";

// Post numbers in bylines, stamped as an attribute on each post's date link.
// An attribute, not a node, so it adds no tab stop and survives Ember re-renders.

/** Read by timeline-marks.css: `a.post-date[data-dfp-n]::before`. */
const ATTR = "data-dfp-n";

/** The post's own date link; embedded replies' bylines have no `.post-infos`. */
const DATE_LINK = ".post-infos a.post-date";

function stamp(article: Element): void {
  const n = /^post_(\d+)$/.exec(article.id)?.[1];
  if (!n) return;
  const link = article.querySelector<HTMLElement>(DATE_LINK);
  // Compare first: the sweep runs on every DOM batch, and each write dirties style.
  if (!link || link.getAttribute(ATTR) === n) return;
  link.setAttribute(ATTR, n);
}

/** Stamps every date link still missing its number, in one query. */
function sweep(): void {
  const missing = document.querySelectorAll<HTMLElement>(
    `article[id^='post_'] ${DATE_LINK}:not([${ATTR}])`,
  );
  for (const link of missing) {
    const article = link.closest("article[id^='post_']");
    if (article) stamp(article);
  }
}

export function postNumbers(api: PluginApi): DfpModule {
  return {
    id: "post-numbers",
    budgetMs: 40,

    install() {
      // Stamps as posts render; the sweep catches earlier posts and bylines replaced on edit.
      decorateCooked(
        api,
        (element) => {
          const article = articleOf(element);
          if (article) stamp(article);
        },
        { id: "dfp-post-numbers", onlyStream: true },
      );

      // Can't loop: the shared observer ignores attribute writes.
      onDomChange(() => sweep());
    },
  };
}
