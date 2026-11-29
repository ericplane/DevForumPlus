import type { DfpModule } from "../../core/registry";
import { homeCategoryList } from "../../core/homepage";
import { isCategoryId, type DfpSettings } from "../../core/settings-schema";
import { resolveContainer } from "../container";
import { onDomChange } from "../dom-watch";
import type { PluginApi } from "../types";

// The reader's category order and hidden categories on the Classic and Compact homepages.
// Rows are Glimmer-owned, so this rewrites the model's category array in place instead.

/** "/" and "/categories" are one route, discovery.categories. */
export function isCategoriesPath(path: string): boolean {
  return path === "/" || path === "/categories" || path === "/categories/";
}

type Prefs = Pick<DfpSettings, "homeCategoryOrder" | "homeHiddenCategories">;

/** The prefs to apply, or null when the forum's own list stands (most readers). */
export function categoryPrefs(settings: DfpSettings): Prefs | null {
  if (!settings.enabled || (settings.homepage !== "classic" && settings.homepage !== "compact")) return null;
  if (settings.homeCategoryOrder.length === 0 && settings.homeHiddenCategories.length === 0) return null;
  return settings;
}

type Item = { readonly id: number };

/** What one list looked like after this module last touched it. */
export interface ListMemory<T extends Item> {
  /** Every category in the forum's order, the hidden ones included. */
  forum: T[];
  /** The ids the list held when this module last looked at or wrote it. */
  written: number[];
}

const startsWith = (ids: readonly number[], prefix: readonly number[]): boolean =>
  prefix.length <= ids.length && prefix.every((id, i) => ids[i] === id);

/** The forum's order, remembered while the list still begins with our last write. */
export function forumOrder<T extends Item>(current: readonly T[], memory: ListMemory<T> | undefined): T[] {
  const ids = current.map((c) => c.id);
  if (!memory || !startsWith(ids, memory.written)) return [...current];
  const byId = new Map(current.map((c) => [c.id, c] as const));
  const known = new Set(memory.forum.map((c) => c.id));
  return [
    ...memory.forum.map((c) => byId.get(c.id) ?? c),
    ...current.slice(memory.written.length).filter((c) => !known.has(c.id)),
  ];
}

/** One pass over one list; null write when it reads right, since each write re-renders. */
export function syncList<T extends Item>(
  current: readonly T[],
  memory: ListMemory<T> | undefined,
  prefs: Prefs | null,
): { write: T[] | null; memory: ListMemory<T> } {
  const forum = forumOrder(current, memory);
  const want = prefs ? homeCategoryList(forum, prefs) : forum;
  const same = want.length === current.length && want.every((c, i) => c.id === current[i]!.id);
  return { write: same ? null : want, memory: { forum, written: want.map((c) => c.id) } };
}

/** Older builds' list: a native array with Ember's extensions, or an ArrayProxy. */
type EmberList = { setObjects: (items: Item[]) => unknown; toArray?: () => unknown };

/** The model's rows, and the one write Ember re-renders them from. */
export interface CategoryRows {
  /** The array object, which the memory of the last write is keyed by. */
  list: object;
  items: Item[];
  write: (next: Item[]) => void;
}

const isRows = (items: unknown): items is Item[] =>
  Array.isArray(items) && items.every((c) => isCategoryId((c as Item | null)?.id));

// Newer builds: an array model's `content`, spliced; the other paths log deprecations.
// Older: `categories` or an ArrayProxy via `setObjects`; splicing those won't re-render.
export function categoryListOf(model: unknown): CategoryRows | null {
  const m = model as { content?: unknown; categories?: unknown } | null | undefined;
  if (Array.isArray(model)) {
    const content = m!.content;
    if (isRows(content)) {
      return { list: content, items: content, write: (next) => void content.splice(0, content.length, ...next) };
    }
  }
  for (const list of [m?.categories, model]) {
    if (!list || typeof (list as EmberList).setObjects !== "function") continue;
    const items = Array.isArray(list)
      ? (list as unknown[])
      : typeof (list as EmberList).toArray === "function"
        ? (list as EmberList).toArray!()
        : null;
    if (!isRows(items)) continue;
    return { list: list as object, items, write: (next) => void (list as EmberList).setObjects(next) };
  }
  return null;
}

export interface SettingsSource {
  /** The settings read at boot. */
  settings: DfpSettings;
  /** Every later change, pushed from the ISOLATED world over the bridge. */
  onChange: (fn: (settings: DfpSettings) => void) => void;
}

export function homeCategories(api: PluginApi, source: SettingsSource): DfpModule {
  return {
    id: "home-categories",
    budgetMs: 40,
    install() {
      const container = resolveContainer(api);
      if (!container) return;
      let prefs = categoryPrefs(source.settings);
      const memory = new WeakMap<object, ListMemory<Item>>();
      // Until a list is remembered, an uncustomised reader costs one path test per batch.
      let touched = false;

      const run = () => {
        if (!isCategoriesPath(location.pathname) || (!prefs && !touched)) return;
        // Route first: with a Latest homepage the controller holds a stale list.
        const router = container.lookup("service:router") as { currentRouteName?: string } | undefined;
        if (router && router.currentRouteName !== "discovery.categories") return;
        const ctrl = container.lookup("controller:discovery/categories") as { model?: unknown } | undefined;
        const found = categoryListOf(ctrl?.model);
        if (!found) return;
        const prior = memory.get(found.list);
        if (!prefs && !prior) return;
        const { write, memory: next } = syncList(found.items, prior, prefs);
        memory.set(found.list, next);
        touched = true;
        if (write) found.write(write);
      };
      // The page-change hook and settings listener don't catch throws; onDomChange does.
      const apply = () => {
        try {
          run();
        } catch {
          // A changed model shape costs the feature, never the page.
        }
      };

      // New rows: the first render, a re-fetch, or the re-render after our own write.
      onDomChange((records) => {
        if ((prefs || touched) && records.some((r) => r.addedNodes.length > 0)) apply();
      });
      api.onPageChange(() => apply());
      source.onChange((settings) => {
        prefs = categoryPrefs(settings);
        apply();
      });
      // The list may already be rendered; setTimeout, as rAF stalls in background tabs.
      setTimeout(apply, 0);
    },
  };
}
