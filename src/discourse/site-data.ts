// The forum's category table from /site.json, fetched once per visit.
// Needs cookies: anonymous `permission` is null on every category, which reads as gated.

/** Only the fields DFP reads. */
export interface SiteCategory {
  id: number;
  name?: string;
  slug?: string;
  /** Six hex digits without the hash, e.g. `"0E76A8"`. */
  color?: string;
  text_color?: string;
  parent_category_id?: number | null;
  permission?: number | null;
  has_children?: boolean;
  topic_url?: string | null;
  description_text?: string | null;
}

let sitePromise: Promise<Map<number, SiteCategory> | null> | null = null;

/** id → category, or null. A server answer, even a bad one, is kept for the visit;
 * a network failure is forgotten so the next ask retries. */
export function loadCategories(): Promise<Map<number, SiteCategory> | null> {
  sitePromise ??= fetch("/site.json", {
    headers: { Accept: "application/json" },
    credentials: "same-origin",
  })
    .then((r) =>
      r.ok ? (r.json() as Promise<{ categories?: SiteCategory[] }>).catch(() => null) : null,
    )
    .then((s) => {
      if (!s?.categories) return null;
      return new Map(s.categories.map((c) => [c.id, c]));
    })
    .catch(() => {
      sitePromise = null;
      return null;
    });
  return sitePromise;
}

/** `"0E76A8"` → `"#0e76a8"`, else null, since the value goes into a style. */
export function categoryColor(color: unknown): string | null {
  return typeof color === "string" && /^[0-9a-f]{6}$/i.test(color)
    ? `#${color.toLowerCase()}`
    : null;
}
