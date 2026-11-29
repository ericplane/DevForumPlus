import type { DfpModule } from "../../core/registry";
import type { PluginApi } from "../types";
import { onDomChange } from "../dom-watch";
import { OLD_AFTER, ageLabel } from "../../core/age";

// Age marks on full-page search results, read from each result's date text.
// The date has no timestamp attribute; Discourse writes the year only for past years.

const MARK = "data-dfp-age";

// Re-exported for existing imports; it lives in core/age.ts.
export { ageLabel };

/** `"Oct 2017 -"` → a Date; `"Jun 1"` / `"24d"` → null (both current-year). */
export function dateFromLabel(label: string, now: number): Date | null {
  const m = /\b(19|20)\d{2}\b/.exec(label);
  if (!m) return null;

  const year = Number(m[0]);
  // Guard against a stray four-digit number that is not a year at all.
  const thisYear = new Date(now).getFullYear();
  if (year < 2004 || year > thisYear) return null;

  const month = /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/.exec(label);
  const parsed = new Date(`${month ? month[0] : "Jun"} 15, ${year}`);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

function enhance(result: HTMLElement, now: number): void {
  if (result.hasAttribute(MARK)) return;

  const date = result.querySelector<HTMLElement>(".blurb .date");
  if (!date) return;

  // Mark it either way, so current-year results aren't re-parsed on every mutation.
  result.setAttribute(MARK, "");

  const when = dateFromLabel(date.textContent ?? "", now);
  if (!when) return;

  const age = now - when.getTime();
  if (age < OLD_AFTER) return;

  const label = ageLabel(age);
  if (!label) return;

  result.setAttribute(MARK, label);

  const chip = document.createElement("span");
  chip.className = "dfp-search-age";
  chip.textContent = label;
  // After the date, so the title still reads first.
  date.after(chip);
}

function scan(root: ParentNode, now: number): void {
  for (const r of root.querySelectorAll<HTMLElement>(".fps-result")) enhance(r, now);
}

export function searchSignals(api: PluginApi): DfpModule {
  return {
    id: "search-signals",
    budgetMs: 80,

    install() {
      const run = () => {
        try {
          scan(document, Date.now());
        } catch {
          // A result that renders differently must not break the page.
        }
      };

      // Deferred, so parsing every result isn't charged to install.
      queueMicrotask(run);
      api.onPageChange(() => setTimeout(run, 150));

      // Results stream in on scroll, and a new search replaces the whole list.
      onDomChange((records) => {
        const now = Date.now();
        for (const rec of records) {
          for (const node of rec.addedNodes) {
            if (!(node instanceof HTMLElement)) continue;
            if (node.classList.contains("fps-result")) enhance(node, now);
            else scan(node, now);
          }
        }
      });
    },
  };
}
