// Group flair chips for profiles, user cards and post bylines.
// Bylines show one chip: posts carry one flair, and the full list costs a request per author.

export interface GroupLike {
  id?: number;
  name: string;
  full_name?: string | null;
  flair_url?: string | null;
  flair_bg_color?: string | null;
  flair_color?: string | null;
}

const cache = new Map<string, Promise<GroupLike[]>>();

/** `/u/ericplane/summary` → `ericplane`. */
export function usernameFromPath(pathname: string): string | null {
  const m = /^\/u\/([^/]+)/.exec(pathname);
  return m ? decodeURIComponent(m[1]!) : null;
}

/** Cached per user from `/u/{name}.json` (card.json lists no groups). A failure isn't
 * cached, so a blip can't stick as "no groups". */
export function loadGroups(username: string): Promise<GroupLike[]> {
  let hit = cache.get(username);
  if (!hit) {
    hit = fetch(`/u/${encodeURIComponent(username)}.json`, {
      headers: { Accept: "application/json" },
      // Group membership is only returned to a session allowed to see it.
      credentials: "same-origin",
    })
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json() as Promise<{ user?: { groups?: GroupLike[] } }>;
      })
      .then((d) => d?.user?.groups ?? [])
      .catch(() => {
        cache.delete(username);
        return [];
      });
    cache.set(username, hit);
    if (cache.size > 24) cache.delete(cache.keys().next().value as string);
  }
  return hit;
}

/** An uploaded image, or an id in Discourse's SVG sprite? */
function isImageFlair(flair: string): boolean {
  return flair.startsWith("/") || flair.startsWith("http");
}

/** `0043FF` → `#0043FF`, rgb() as is, else null, since the value goes into a style. */
export function hex(value: string | null | undefined): string | null {
  if (!value) return null;
  const v = value.trim();
  if (/^rgba?\([\d\s.,%/]+\)$/i.test(v)) return v;
  const bare = v.replace(/^#/, "");
  return /^[0-9a-f]{3}([0-9a-f]{3})?$/i.test(bare) ? `#${bare}` : null;
}

/** Group names are machine-ish (`UI_Designers`); underscores read as spaces. */
export function groupLabel(name: string): string {
  return name.replace(/_/g, " ");
}

export function chip(group: GroupLike): HTMLElement {
  const a = document.createElement("a");
  a.className = "dfp-group-chip";
  a.href = `/g/${encodeURIComponent(group.name)}`;
  a.title = group.full_name || groupLabel(group.name);

  const flair = group.flair_url?.trim();
  if (flair) {
    const badge = document.createElement("span");
    badge.className = "dfp-group-chip__icon";
    const bg = hex(group.flair_bg_color);
    const fg = hex(group.flair_color);
    if (bg) badge.style.setProperty("--chip-bg", bg);
    if (fg) badge.style.setProperty("--chip-fg", fg);

    if (isImageFlair(flair)) {
      const img = document.createElement("img");
      // Protocol-relative URLs are what Discourse stores.
      img.src = flair.startsWith("//") ? `https:${flair}` : flair;
      img.alt = "";
      img.loading = "lazy";
      badge.appendChild(img);
    } else {
      // Uses the forum's own SVG sprite instead of shipping icons.
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("aria-hidden", "true");
      svg.classList.add("dfp-group-chip__svg");
      const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
      use.setAttribute("href", `#${flair}`);
      svg.appendChild(use);
      badge.appendChild(svg);
    }
    a.appendChild(badge);
  }

  const label = document.createElement("span");
  label.className = "dfp-group-chip__name";
  label.textContent = groupLabel(group.name);
  a.appendChild(label);

  return a;
}

/** Chips, with those past `limit` rendered but hidden behind a toggle. */
export function chipStrip(groups: GroupLike[], limit: number): HTMLElement {
  const wrap = document.createElement("span");
  wrap.className = "dfp-group-chips";

  const overflow = groups.length - limit;
  // Hiding just one saves no room, so show it.
  const cut = overflow > 1 ? limit : groups.length;

  groups.forEach((g, i) => {
    const c = chip(g);
    if (i >= cut) c.classList.add("dfp-group-chip--extra");
    wrap.appendChild(c);
  });

  const hidden = groups.length - cut;
  if (hidden > 0) {
    wrap.dataset.expanded = "0";
    const more = document.createElement("button");
    more.type = "button";
    more.className = "dfp-group-chip dfp-group-chip--more";
    more.setAttribute("aria-expanded", "false");
    // Matches the casing of the forum's own "+10 More" badge overflow.
    const shut = `+${hidden} More`;
    more.textContent = shut;

    more.addEventListener("click", (e) => {
      // Inside a user card the click would otherwise close the popover.
      e.preventDefault();
      e.stopPropagation();
      const open = wrap.dataset.expanded === "1";
      wrap.dataset.expanded = open ? "0" : "1";
      more.setAttribute("aria-expanded", open ? "false" : "true");
      more.textContent = open ? shut : "Show Less";
    });

    wrap.appendChild(more);
  }

  return wrap;
}
