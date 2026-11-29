import type { DfpModule } from "../../core/registry";
import type { PluginApi } from "../types";
import { loadCategories, type SiteCategory } from "../site-data";

// Warns on group-gated categories before you write: `/site.json` gives each category's
// `permission` for the signed-in user, and 1 means you can start topics.

const MARK = "data-dfp-gate";

/** `/c/updates/announcements/36` → 36. The id is always the last segment. */
export function categoryIdFromPath(pathname: string): number | null {
  const m = /^\/c\/(?:[^/]+\/)*(\d+)(?:\/|$)/.exec(pathname);
  return m ? Number(m[1]) : null;
}

/** Can't create topics and isn't a container, which nobody can post in anyway. */
export function isGated(category: SiteCategory): boolean {
  return category.permission !== 1 && !category.has_children;
}

function build(category: SiteCategory): HTMLElement {
  const box = document.createElement("aside");
  box.className = "dfp-gate";
  box.setAttribute(MARK, "1");

  const text = document.createElement("p");
  text.className = "dfp-gate__text";
  // "Start a topic", not "post": some gated categories have Roblox's own report button.
  text.textContent =
    `You can read ${category.name ?? "this category"} but cannot start a topic here — ` +
    `it is restricted by group membership.`;
  box.appendChild(text);

  // Each category's About topic documents how to get access.
  if (category.topic_url) {
    const link = document.createElement("a");
    link.className = "dfp-gate__link";
    link.href = category.topic_url;
    link.textContent = "How access works";
    box.appendChild(link);
  }

  return box;
}

function apply(): void {
  const id = categoryIdFromPath(location.pathname);
  // Off a category page, remove any banner left from the last one.
  if (id === null) {
    document.querySelector(`[${MARK}]`)?.remove();
    return;
  }

  void loadCategories().then((cats) => {
    // The route may have changed while site.json was in flight.
    if (categoryIdFromPath(location.pathname) !== id) return;

    const existing = document.querySelector(`[${MARK}]`);
    const category = cats?.get(id);
    if (!category || !isGated(category)) {
      existing?.remove();
      return;
    }
    if (existing) return;

    // Below the category navigation, above the list.
    const anchor =
      document.querySelector(".navigation-container") ??
      document.querySelector(".topic-list")?.closest(".contents") ??
      null;
    if (!anchor) return;
    anchor.after(build(category));
  });
}

export function categoryGate(api: PluginApi): DfpModule {
  return {
    id: "category-gate",
    budgetMs: 40,

    install() {
      api.onPageChange(() => apply());
      // onPageChange does not fire for the load that brought us here.
      apply();
    },
  };
}
