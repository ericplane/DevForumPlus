// The `/site.json` categories and entity decoding that the palette and homepage share.

/** A `/site.json` category as it arrives: nothing here is checked yet. */
export interface SiteCategory {
  id: number;
  name?: string;
  slug?: string;
  color?: string;
  parent_category_id?: number;
  has_children?: boolean;
  description_text?: string | null;
  read_restricted?: boolean;
  position?: number;
  topic_count?: number;
  /** Set here, not by the server. Category lists leave this category out. */
  uncategorized?: boolean;
}

let pending: Promise<SiteCategory[]> | null = null;

/** Fetched once per page; a failure forgets the promise so Retry can ask again. */
export function loadSiteCategories(): Promise<SiteCategory[]> {
  if (!pending) {
    const request = fetch("/site.json", { headers: { Accept: "application/json" }, credentials: "same-origin" })
      .then((r) => {
        if (!r.ok) throw new Error(`site.json answered ${r.status}`);
        return r.json() as Promise<{ categories?: unknown; uncategorized_category_id?: unknown }>;
      })
      .then((site) => {
        if (!Array.isArray(site?.categories)) return [];
        const uncategorized = site.uncategorized_category_id;
        return (site.categories as SiteCategory[]).map((c) =>
          c && typeof c === "object" && c.id === uncategorized ? { ...c, uncategorized: true } : c,
        );
      });
    pending = request;
    request.catch(() => {
      if (pending === request) pending = null;
    });
  }
  return pending;
}

// The named entities Discourse emits. A Map, so "constructor" is not an entity.
const NAMED = new Map(Object.entries({
  amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ",
  hellip: "…", mdash: "—", ndash: "–", minus: "−",
  lsquo: "‘", rsquo: "’", sbquo: "‚", ldquo: "“", rdquo: "”", bdquo: "„",
  laquo: "«", raquo: "»", lsaquo: "‹", rsaquo: "›",
  bull: "•", middot: "·", trade: "™", copy: "©", reg: "®", deg: "°",
  times: "×", divide: "÷", plusmn: "±", larr: "←", rarr: "→", uarr: "↑",
  darr: "↓", harr: "↔", hearts: "♥", ensp: " ", emsp: " ", thinsp: " ",
}));

/** Decodes HTML entities as plain string work, so no server text reaches an HTML parser. */
export function decodeEntities(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(?:#(\d{1,8})|#[xX]([0-9a-fA-F]{1,7})|([A-Za-z][A-Za-z0-9]{1,31}));/g, (whole, dec?: string, hex?: string, name?: string) => {
    if (name) return NAMED.get(name) ?? whole;
    const code = dec ? Number(dec) : parseInt(hex!, 16);
    return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : "�";
  });
}
