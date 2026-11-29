import type { DfpModule } from "../../core/registry";
import type { PluginApi } from "../types";
import { onDomChange } from "../dom-watch";

// Folds a long "liked this" list to a few faces; CSS hides the rest behind "+N others".

const LIMIT = 12;
const STATE = "data-dfp-faces";
const EXTRA = "dfp-face--extra";

function enhance(list: HTMLElement): void {
  const content = list.querySelector<HTMLElement>(".small-user-list-content");
  if (!content) return;

  const faces = [...content.querySelectorAll<HTMLElement>("a")];
  // Check for the button, not a stamp: re-renders drop the button but would keep a stamp.
  const existing = content.querySelector<HTMLElement>(".dfp-face-more");

  // Collapsing empties the list in place, so the button must leave with the faces.
  if (faces.length <= LIMIT + 2) {
    if (existing) existing.remove();
    list.removeAttribute(STATE);
    for (const face of faces) face.classList.remove(EXTRA);
    return;
  }

  if (existing) return;

  const hidden = faces.length - LIMIT;
  faces.forEach((face, i) => {
    if (i >= LIMIT) face.classList.add(EXTRA);
  });

  const more = document.createElement("button");
  more.type = "button";
  more.className = "dfp-face-more";
  more.setAttribute("aria-expanded", "false");
  const shut = `+${hidden} others`;
  more.textContent = shut;

  more.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const open = list.getAttribute(STATE) === "open";
    list.setAttribute(STATE, open ? "shut" : "open");
    more.setAttribute("aria-expanded", open ? "false" : "true");
    more.textContent = open ? shut : "Show fewer";
  });

  list.setAttribute(STATE, "shut");
  // Last, so the row reads "[faces] liked this +71 others".
  content.appendChild(more);
}

function scan(root: ParentNode): void {
  for (const list of root.querySelectorAll<HTMLElement>(".small-user-list")) enhance(list);
}

export function facepile(_api: PluginApi): DfpModule {
  return {
    id: "facepile",
    budgetMs: 60,

    install() {
      // Deferred so the first sweep isn't charged to the install budget.
      queueMicrotask(() => scan(document));

      // The list fills only when opened, so mutations, not page changes, drive this.
      onDomChange((records) => {
        for (const rec of records) {
          for (const node of rec.addedNodes) {
            if (!(node instanceof HTMLElement)) continue;
            if (node.classList.contains("small-user-list")) enhance(node);
            else scan(node);
          }
          // Lists fill and empty in place, so any change re-runs enhance, removals too.
          // No loop: enhance changes nothing once the button matches the face count.
          if (rec.target instanceof HTMLElement) {
            const list = rec.target.closest<HTMLElement>(".small-user-list");
            if (list) enhance(list);
          }
        }
      });
    },
  };
}
