import {
  HUB_SECTIONS,
  isCategoryId,
  type DfpSettings,
  type Homepage,
  type HubSection,
  type HubSectionId,
} from "./settings-schema";

// Homepage labels and list rules shared by both worlds, so every layout orders alike.

/** Shown by the Options page, popup, palette and Customize panel. */
export const HOMEPAGE_INFO: Record<Homepage, { label: string; note: string }> = {
  classic: { label: "Classic", note: "The forum's own categories page, with featured topics beside each category." },
  compact: { label: "Compact", note: "The same categories as calm cards, without the featured-topics column." },
  feed: { label: "Feed", note: "One readable column of the latest topics, filtered by category." },
  hub: { label: "Hub", note: "A landing page: announcements, your unread topics, this week's trending and every category." },
};

/** Sentence case, as the Hub draws its headings. */
export const HUB_SECTION_LABEL: Record<HubSectionId, string> = {
  announcements: "Announcements",
  continue: "Continue reading",
  trending: "Trending this week",
  browse: "Browse",
};

type Keyed = number | { readonly id: number };
const keyOf = (item: Keyed): number => (typeof item === "number" ? item : item.id);

/** `order`'s ids first, the rest in forum order; stale ids in `order` are skipped. */
export function applyCategoryOrder<T extends Keyed>(items: readonly T[], order: readonly number[]): T[] {
  if (order.length === 0) return [...items];
  const rank = new Map<number, number>();
  order.forEach((id, i) => {
    if (!rank.has(id)) rank.set(id, i);
  });
  const placed: T[] = [];
  const rest: T[] = [];
  for (const item of items) (rank.has(keyOf(item)) ? placed : rest).push(item);
  // Array sort is stable, so two items sharing an id keep their own order.
  placed.sort((a, b) => rank.get(keyOf(a))! - rank.get(keyOf(b))!);
  return [...placed, ...rest];
}

export function visibleCategories<T extends Keyed>(items: readonly T[], hidden: readonly number[]): T[] {
  if (hidden.length === 0) return [...items];
  const set = new Set(hidden);
  return items.filter((item) => !set.has(keyOf(item)));
}

export function homeCategoryList<T extends Keyed>(
  items: readonly T[],
  settings: Pick<DfpSettings, "homeCategoryOrder" | "homeHiddenCategories">,
): T[] {
  return visibleCategories(applyCategoryOrder(items, settings.homeCategoryOrder), settings.homeHiddenCategories);
}

/** True if the category or a parent is hidden. Four steps at most, so a cycle can't hang. */
export function categoryHidden(
  id: number | null | undefined,
  hidden: readonly number[],
  parentOf?: (id: number) => number | null | undefined,
): boolean {
  if (!isCategoryId(id) || hidden.length === 0) return false;
  let at: number | null | undefined = id;
  for (let step = 0; step < 4 && isCategoryId(at); step++) {
    if (hidden.includes(at)) return true;
    at = parentOf?.(at);
  }
  return false;
}

/** A copy with the entry at `from` moved to `to`, or null when nothing changes. */
function moved<T>(list: readonly T[], from: number, to: number): T[] | null {
  if (from < 0 || from >= list.length || to < 0 || to >= list.length || from === to) return null;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item!);
  return next;
}

/** Puts back, at their old index, the ids this session cannot see (the order syncs). */
function keepUnlisted(forumIds: readonly number[], order: readonly number[], next: number[]): number[] {
  const listed = new Set(forumIds);
  order.forEach((id, at) => {
    if (!listed.has(id)) next.splice(Math.min(at, next.length), 0, id);
  });
  return next;
}

/** The order after dropping `id` at `to`. It names every id, so new categories land last. */
export function placeCategory(
  forumIds: readonly number[],
  order: readonly number[],
  id: number,
  to: number,
): readonly number[] {
  const shown = applyCategoryOrder(forumIds, order);
  const next = moved(shown, shown.indexOf(id), to);
  return next ? keepUnlisted(forumIds, order, next) : order;
}

/** -1 moves up one place, 1 moves down. */
export function moveCategory(
  forumIds: readonly number[],
  order: readonly number[],
  id: number,
  delta: -1 | 1,
): readonly number[] {
  const shown = applyCategoryOrder(forumIds, order);
  const from = shown.indexOf(id);
  return from < 0 ? order : placeCategory(forumIds, order, id, from + delta);
}

/** Keeps other ids, even unlisted ones: the list syncs, and another account may see them. */
export function setCategoryHidden(hidden: readonly number[], id: number, hide: boolean): number[] {
  const rest = hidden.filter((h) => h !== id);
  return hide ? [...rest, id] : rest;
}

export function visibleHubSections(sections: readonly HubSection[]): HubSectionId[] {
  return sections.filter((s) => s.visible).map((s) => s.id);
}

export function moveHubSection(
  sections: readonly HubSection[],
  id: HubSectionId,
  delta: -1 | 1,
): readonly HubSection[] {
  const from = sections.findIndex((s) => s.id === id);
  return moved(sections, from, from + delta) ?? sections;
}

export function setHubSectionVisible(
  sections: readonly HubSection[],
  id: HubSectionId,
  visible: boolean,
): HubSection[] {
  return sections.map((s) => (s.id === id ? { id, visible } : s));
}

/** What "Reset" restores. */
export const defaultHubSections = (): HubSection[] => HUB_SECTIONS.map((id) => ({ id, visible: true }));

/** The remembered filter while its category is listed and not hidden, else null (all). */
export function feedFilterFor(
  settings: Pick<DfpSettings, "homeFeedFilter" | "homeHiddenCategories">,
  listed: readonly number[],
): number | null {
  const id = settings.homeFeedFilter;
  if (id === null || !listed.includes(id) || settings.homeHiddenCategories.includes(id)) return null;
  return id;
}
