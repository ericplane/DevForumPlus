import type { DfpModule } from "../../core/registry";
import type { ModuleId } from "../../core/settings-schema";
import type { PluginApi } from "../types";
import { decorateCooked } from "../decorate";

// Links Roblox asset, game, group and user ids, with a hover card saying what each is.
// Requests go out only on hover, without cookies; a card shows once its image loads.

/** Claimed on the `.cooked` root, so a repeat sweep costs one attribute read. */
const SCANNED = "data-dfp-asset-scan";

/** Carries the id, on our links and on Discourse's own. */
const ASSET = "data-dfp-asset";

/** Thumbnail lookup returning a CDN URL; Roblox's direct image URLs no longer work. */
const THUMB_API = (id: string) =>
  `https://thumbnails.roblox.com/v1/assets` +
  `?assetIds=${id}&size=420x420&format=Png&isCircular=false`;

/** Name, kind and creator of an asset; this endpoint needs no session. */
const ASSET_INFO_API = (id: string) => `https://economy.roblox.com/v2/assets/${id}/details`;

/** `game`, `group` or `user`; absent means an ordinary asset. */
const KIND = "data-dfp-asset-kind";

/** What a marked link points at. `asset` is the unmarked default. */
export type Kind = "asset" | "game" | "group" | "user";

/** Games: place → universe id, then the 768×432 splash and the details in parallel. */
const UNIVERSE_API = (placeId: string) =>
  `https://apis.roblox.com/universes/v1/places/${placeId}/universe`;

const GAME_THUMB_API = (universeId: string) =>
  `https://thumbnails.roblox.com/v1/games/multiget/thumbnails` +
  `?universeIds=${universeId}&size=768x432&format=Png&countPerUniverse=1`;

const GAME_INFO_API = (universeId: string) =>
  `https://games.roblox.com/v1/games?universeIds=${universeId}`;

/** Groups and users: details plus a 150px picture, read by `firstShot` like assets. */
const GROUP_API = (id: string) => `https://groups.roblox.com/v1/groups/${id}`;

const GROUP_ICON_API = (id: string) =>
  `https://thumbnails.roblox.com/v1/groups/icons?groupIds=${id}&size=150x150&format=Png`;

const USER_API = (id: string) => `https://users.roblox.com/v1/users/${id}`;

const USER_HEADSHOT_API = (id: string) =>
  `https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${id}&size=150x150&format=Png`;

/** 4-16 digits; shorter ones like `rbxassetid://1` are usually placeholders. */
const ID = String.raw`\d{4,16}`;

/** 1-16 digits: a `users/` or `groups/` path already says what the number is. */
const ENTITY_ID = String.raw`\d{1,16}`;

/** Validates an id read back from the DOM, for every kind. */
const ID_ONLY = new RegExp(`^${ENTITY_ID}$`);

/** A Roblox link Discourse built; `communities` is the new spelling of `groups`. */
const HREF_RE = new RegExp(
  String.raw`^https?://(?:www\.|web\.|m\.)?roblox\.com/` +
    String.raw`(?:(library|catalog|asset|games)/(${ID})|(groups|communities|users)/(${ENTITY_ID}))` +
    String.raw`(?:[/?#]|$)`,
  "i",
);

/** The current Creator Store spelling of the same thing. */
const STORE_RE = new RegExp(
  String.raw`^https?://create\.roblox\.com/(?:store|marketplace)/asset/(${ID})(?:[/?#]|$)`,
  "i",
);

/** A reference in raw text, matched as the whole URL; `\b` keeps out `notroblox.com`. */
const TEXT_RE = new RegExp(
  String.raw`rbxassetid://(${ID})` +
    "|" +
    String.raw`(?:https?://)?(?:www\.|web\.|m\.)?\broblox\.com/(library|catalog|asset|games)/(${ID})(?:/[\w%-]*)?`,
  "g",
);

export interface Reference {
  id: string;
  kind: Kind;
}

function kindOfSegment(segment: string): Kind {
  switch (segment.toLowerCase()) {
    case "games":
      return "game";
    case "groups":
    case "communities":
      return "group";
    case "users":
      return "user";
    default:
      return "asset";
  }
}

/** What a Roblox href points at, or null if it gets no card.
 * `TEXT_RE` skips groups and users, since Discourse autolinks those URLs. */
export function referenceFromHref(href: string): Reference | null {
  const m = HREF_RE.exec(href);
  if (m) {
    const segment = m[1] ?? m[3];
    const id = m[2] ?? m[4];
    if (segment && id) return { id, kind: kindOfSegment(segment) };
  }
  const s = STORE_RE.exec(href);
  return s?.[1] ? { id: s[1], kind: "asset" } : null;
}

/** `Enum.AssetType` id → a short label for the chip; unknown ids get no chip. */
const ASSET_TYPES: Record<number, string> = {
  1: "Image",
  2: "Clothing",
  3: "Audio",
  4: "Mesh",
  5: "Script",
  8: "Accessory",
  9: "Place",
  10: "Model",
  11: "Clothing",
  12: "Clothing",
  13: "Decal",
  17: "Head",
  18: "Face",
  19: "Gear",
  21: "Badge",
  24: "Animation",
  27: "Body part",
  28: "Body part",
  29: "Body part",
  30: "Body part",
  31: "Body part",
  32: "Package",
  34: "Game pass",
  38: "Plugin",
  39: "Union",
  40: "MeshPart",
  41: "Accessory",
  42: "Accessory",
  43: "Accessory",
  44: "Accessory",
  45: "Accessory",
  46: "Accessory",
  47: "Accessory",
  48: "Animation",
  49: "Animation",
  50: "Animation",
  51: "Animation",
  52: "Animation",
  53: "Animation",
  54: "Animation",
  55: "Animation",
  56: "Animation",
  57: "Accessory",
  58: "Accessory",
  59: "Animation",
  61: "Video",
  62: "Accessory",
  63: "Accessory",
  64: "Accessory",
  65: "Accessory",
  66: "Accessory",
  67: "Accessory",
  68: "Accessory",
  69: "Accessory",
  70: "Accessory",
  71: "Font",
  72: "Font",
  74: "Accessory",
  75: "Accessory",
  76: "Animation",
  77: "Dynamic head",
  79: "Video",
  80: "Font",
};

export function assetTypeLabel(typeId: unknown): string | null {
  return typeof typeId === "number" ? (ASSET_TYPES[typeId] ?? null) : null;
}

// ── Marking references ──────────────────────────────────────────────────────

/** Marks links Discourse already built with one attribute; nothing else changes. */
function markAnchors(root: HTMLElement): number {
  let found = 0;
  for (const a of root.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    if (a.hasAttribute(ASSET)) continue;
    // code-intel rebuilds code blocks, and a onebox is already a preview; quotes still count.
    if (a.closest("pre, aside.onebox")) continue;
    const ref = referenceFromHref(a.href);
    if (!ref) continue;
    a.setAttribute(ASSET, ref.id);
    if (ref.kind !== "asset") a.setAttribute(KIND, ref.kind);
    found++;
  }
  return found;
}

/** Splits a text node into text and links, never via innerHTML: this is post content.
 * Each href is built from the digits and a fixed path, so no typed text reaches a URL. */
function split(node: Text): number {
  const src = node.data;
  TEXT_RE.lastIndex = 0;

  const frag = document.createDocumentFragment();
  let last = 0;
  let found = 0;

  for (let m = TEXT_RE.exec(src); m; m = TEXT_RE.exec(src)) {
    const id = m[1] ?? m[3];
    if (!id) continue;
    // `games/123` is a place; Roblox redirects /library to each asset's current page.
    const path = m[2]?.toLowerCase() === "games" ? "games" : "library";
    if (m.index > last) frag.appendChild(document.createTextNode(src.slice(last, m.index)));
    frag.appendChild(buildLink(id, path, m[0]));
    last = m.index + m[0].length;
    found++;
  }

  if (found === 0) return 0;
  if (last < src.length) frag.appendChild(document.createTextNode(src.slice(last)));
  node.replaceWith(frag);
  return found;
}

function buildLink(id: string, path: string, label: string): HTMLAnchorElement {
  const a = document.createElement("a");
  a.className = "dfp-asset";
  a.textContent = label;
  a.href = `https://www.roblox.com/${path}/${id}`;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.setAttribute(ASSET, id);
  if (path === "games") a.setAttribute(KIND, "game");
  // No `title`: its tooltip would cover the card.
  return a;
}

/** Links references in text nodes; the cheap `includes` check skips most posts. */
function linkifyText(root: HTMLElement): number {
  const all = root.textContent ?? "";
  if (!all.includes("rbxassetid://") && !all.includes("roblox.com/")) return 0;

  const targets: Text[] = [];
  const walker = document.createTreeWalker(
    root,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    {
      acceptNode(node: Node): number {
        if (node.nodeType === Node.ELEMENT_NODE) {
          const el = node as Element;
          const tag = el.tagName;
          // REJECT prunes the subtree: no links inside links, code blocks or oneboxes.
          const skip =
            tag === "A" ||
            tag === "PRE" ||
            (tag === "ASIDE" && el.classList.contains("onebox"));
          return skip ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
        }
        const data = (node as Text).data;
        return data.includes("rbxassetid://") || data.includes("roblox.com/")
          ? NodeFilter.FILTER_ACCEPT
          : NodeFilter.FILTER_REJECT;
      },
    },
  );

  // Collect first: replacing the walker's current node would knock it out of the tree.
  while (walker.nextNode()) targets.push(walker.currentNode as Text);

  let found = 0;
  for (const node of targets) found += split(node);
  return found;
}

// ── The hover preview ───────────────────────────────────────────────────────

/** In ms, matching docs-card's hover delay. */
const OPEN_DELAY = 220;

/** `"<id>"` or `"<kind>:<id>"` → card contents, or null once loading failed.
 * Null stops a dead id from re-requesting on every hover. */
const shots = new Map<string, HTMLElement | null>();
// Each entry holds a decoded 420px bitmap (~700 kB), so keep few.
const SHOT_CAP = 12;

let card: HTMLElement | null = null;
let openTimer = 0;
/** What the pointer/focus is on right now. */
let hovered: HTMLElement | null = null;
/** The id whose load we are waiting for, so a stale `load` cannot open a card. */
let pending: string | null = null;
/** The anchor the card currently belongs to. */
let shownFor: HTMLElement | null = null;

/** The image a card waits on: `load` shows it if wanted, `error` caches the failure. */
function picture(key: string, content: HTMLElement): HTMLImageElement {
  const img = document.createElement("img");
  // Empty alt: the link carries the meaning, and a broken image shows no caption.
  img.alt = "";
  img.decoding = "async";
  /* The CDN never needs to know which thread someone is reading. */
  img.referrerPolicy = "no-referrer";
  img.addEventListener(
    "error",
    () => {
      shots.set(key, null);
      if (pending === key) hide();
    },
    { once: true },
  );
  img.addEventListener(
    "load",
    () => {
      if (pending === key && hovered) show(hovered, content);
    },
    { once: true },
  );
  return img;
}

/** One page-origin JSON request, cookies never attached; a non-200 is null. */
function json(url: string): Promise<unknown> {
  return fetch(url, { credentials: "omit" }).then((r) =>
    r.ok ? (r.json() as Promise<unknown>) : null,
  );
}

/** The CDN URL from a thumbnails body, or null; unfinished ones are a grey placeholder. */
function firstShot(body: unknown): string | null {
  const entry = (body as { data?: { imageUrl?: unknown; state?: unknown }[] } | null)?.data?.[0];
  return entry?.state === "Completed" && typeof entry.imageUrl === "string" ? entry.imageUrl : null;
}

function line(className: string, text: string): HTMLElement {
  const el = document.createElement("div");
  el.className = className;
  el.textContent = text;
  return el;
}

interface AssetInfo {
  Name?: unknown;
  AssetTypeId?: unknown;
  Creator?: { Name?: unknown } | null;
}

/** Thumbnail, name and kind chip; the details are optional, the picture is not. */
function assetCard(id: string): HTMLElement | null {
  const hit = shots.get(id);
  if (hit !== undefined) return hit;

  const wrap = document.createElement("div");
  wrap.className = "dfp-asset-preview__asset";
  const img = picture(id, wrap);
  wrap.appendChild(img);

  void Promise.all([json(THUMB_API(id)), json(ASSET_INFO_API(id)).catch(() => null)])
    .then(([thumbBody, infoBody]) => {
      const shot = firstShot(thumbBody);
      if (!shot) throw new Error("no thumbnail");

      const info = infoBody as AssetInfo | null;
      if (info && typeof info.Name === "string" && info.Name.trim()) {
        wrap.appendChild(line("dfp-asset-preview__title", info.Name.trim()));

        // Kind, then creator, which is the part allowed to truncate.
        const meta = document.createElement("div");
        meta.className = "dfp-asset-preview__meta";
        const type = assetTypeLabel(info.AssetTypeId);
        if (type) meta.appendChild(chip(type));
        const by = info.Creator?.Name;
        if (typeof by === "string" && by) meta.appendChild(line("dfp-asset-preview__by", `by ${by}`));
        if (meta.childElementCount) wrap.appendChild(meta);
      }

      // Last, so `load` cannot fire before the text it sits above exists.
      img.src = shot;
    })
    .catch(() => {
      shots.set(id, null);
      if (pending === id) hide();
    });

  remember(id, wrap);
  return wrap;
}

function chip(text: string): HTMLElement {
  const el = document.createElement("span");
  el.className = "dfp-asset-preview__chip";
  el.textContent = text;
  return el;
}

function remember(key: string, node: HTMLElement): void {
  if (shots.size >= SHOT_CAP) {
    const oldest = shots.keys().next();
    if (!oldest.done) shots.delete(oldest.value);
  }
  shots.set(key, node);
}

/** Short counts like "14.4M", "279K" or "55". */
function compact(n: number): string {
  if (!Number.isFinite(n)) return "";
  if (n >= 1e9) return `${(n / 1e9).toFixed(1).replace(/\.0$/, "")}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1).replace(/\.0$/, "")}K`;
  return String(n);
}

interface GameInfo {
  name?: unknown;
  playing?: unknown;
  visits?: unknown;
  creator?: { name?: unknown };
}

/** Splash, name, creator and counts; the name comes from Roblox, as URL slugs go stale. */
function gameCard(placeId: string): HTMLElement | null {
  const key = `game:${placeId}`;
  const hit = shots.get(key);
  if (hit !== undefined) return hit;

  const wrap = document.createElement("div");
  wrap.className = "dfp-asset-preview__game";
  const img = picture(key, wrap);
  wrap.appendChild(img);

  const fail = () => {
    shots.set(key, null);
    if (pending === key) hide();
  };

  void json(UNIVERSE_API(placeId))
    .then((body) => {
      const universe = (body as { universeId?: unknown } | null)?.universeId;
      if (typeof universe !== "number") throw new Error("no universe");
      // Both need only the universe id, so they go out together.
      return Promise.all([
        json(GAME_THUMB_API(String(universe))),
        // Details are a bonus; the splash alone is still worth showing.
        json(GAME_INFO_API(String(universe))).catch(() => null),
      ]);
    })
    .then(([thumbBody, infoBody]) => {
      const shot = (
        thumbBody as { data?: { thumbnails?: { imageUrl?: unknown; state?: unknown }[] }[] } | null
      )?.data?.[0]?.thumbnails?.[0];
      if (shot?.state !== "Completed" || typeof shot.imageUrl !== "string") {
        throw new Error("no thumbnail");
      }

      const info = (infoBody as { data?: GameInfo[] } | null)?.data?.[0];
      if (info && typeof info.name === "string") {
        const title = document.createElement("div");
        title.className = "dfp-asset-preview__title";
        title.textContent = info.name;
        wrap.appendChild(title);

        // Separate lines, so a long studio name truncates instead of the counts.
        if (typeof info.creator?.name === "string") {
          const by = document.createElement("div");
          by.className = "dfp-asset-preview__by";
          by.textContent = `by ${info.creator.name}`;
          wrap.appendChild(by);
        }

        const stats: string[] = [];
        if (typeof info.playing === "number") stats.push(`${compact(info.playing)} playing`);
        if (typeof info.visits === "number") stats.push(`${compact(info.visits)} visits`);
        if (stats.length) {
          const meta = document.createElement("div");
          meta.className = "dfp-asset-preview__meta";
          meta.textContent = stats.join(" · ");
          wrap.appendChild(meta);
        }
      }

      // Last, so `load` cannot fire before the text it sits above exists.
      img.src = shot.imageUrl;
    })
    .catch(fail);

  remember(key, wrap);
  return wrap;
}

/** The lines an entity card draws, worked out from a details body. */
export interface EntityLines {
  title: string;
  by: string | null;
  meta: string | null;
  verified: boolean;
}

interface GroupInfo {
  name?: unknown;
  memberCount?: unknown;
  hasVerifiedBadge?: unknown;
  owner?: { displayName?: unknown; username?: unknown } | null;
}

interface UserInfo {
  name?: unknown;
  displayName?: unknown;
  created?: unknown;
  hasVerifiedBadge?: unknown;
}

/** Group details → name, owner and size; null without a name. */
export function describeGroup(body: unknown): EntityLines | null {
  const g = body as GroupInfo | null;
  if (!g || typeof g.name !== "string" || !g.name.trim()) return null;
  // The display name, or the handle when that is missing or blank.
  const owner = [g.owner?.displayName, g.owner?.username].find(
    (v): v is string => typeof v === "string" && v.trim() !== "",
  );
  const count = g.memberCount;
  return {
    title: g.name.trim(),
    by: owner ? `by ${owner.trim()}` : null,
    meta:
      typeof count === "number" && Number.isFinite(count)
        ? `${compact(count)} ${count === 1 ? "member" : "members"}`
        : null,
    verified: g.hasVerifiedBadge === true,
  };
}

/** User details → display name, @handle and join year, or null without a name. */
export function describeUser(body: unknown): EntityLines | null {
  const u = body as UserInfo | null;
  if (!u || typeof u.name !== "string" || !u.name.trim()) return null;
  const handle = u.name.trim();
  const display = typeof u.displayName === "string" && u.displayName.trim() ? u.displayName.trim() : handle;
  const joined = typeof u.created === "string" ? new Date(u.created).getTime() : NaN;
  return {
    title: display,
    by: `@${handle}`,
    meta: Number.isFinite(joined) ? `joined ${new Date(joined).getUTCFullYear()}` : null,
    verified: u.hasVerifiedBadge === true,
  };
}

const SVG_NS = "http://www.w3.org/2000/svg";

/** Roblox's verified badge, built with `createElementNS` rather than a markup string. */
function verifiedMark(): HTMLElement {
  const mark = document.createElement("span");
  mark.className = "dfp-asset-preview__verified";
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", "M20 6 9 17l-5-5");
  svg.appendChild(path);
  mark.appendChild(svg);
  return mark;
}

/** A group or user card, which unlike an asset card needs the details too. */
function entityCard(kind: "group" | "user", id: string): HTMLElement | null {
  const key = `${kind}:${id}`;
  const hit = shots.get(key);
  if (hit !== undefined) return hit;

  const wrap = document.createElement("div");
  wrap.className = `dfp-asset-preview__entity dfp-asset-preview__entity--${kind}`;
  const img = picture(key, wrap);
  wrap.appendChild(img);
  const text = document.createElement("div");
  text.className = "dfp-asset-preview__text";
  wrap.appendChild(text);

  const infoUrl = kind === "group" ? GROUP_API(id) : USER_API(id);
  const shotUrl = kind === "group" ? GROUP_ICON_API(id) : USER_HEADSHOT_API(id);

  void Promise.all([json(infoUrl), json(shotUrl)])
    .then(([infoBody, shotBody]) => {
      const shot = firstShot(shotBody);
      if (!shot) throw new Error("no picture");
      const lines = kind === "group" ? describeGroup(infoBody) : describeUser(infoBody);
      if (!lines) throw new Error("no details");

      // A span, so a long name truncates while the verified mark beside it stays.
      const title = document.createElement("div");
      title.className = "dfp-asset-preview__title";
      const name = document.createElement("span");
      name.className = "dfp-asset-preview__name";
      name.textContent = lines.title;
      title.appendChild(name);
      if (lines.verified) title.appendChild(verifiedMark());
      text.appendChild(title);
      if (lines.by) text.appendChild(line("dfp-asset-preview__by", lines.by));
      if (lines.meta) text.appendChild(line("dfp-asset-preview__meta", lines.meta));

      // Last, so `load` cannot fire before the text beside it exists.
      img.src = shot;
    })
    .catch(() => {
      shots.set(key, null);
      if (pending === key) hide();
    });

  remember(key, wrap);
  return wrap;
}

function ensureCard(): HTMLElement {
  if (card) return card;
  const el = document.createElement("div");
  el.className = "dfp-asset-preview";
  // Hidden from screen readers, since the link already says what it is.
  el.setAttribute("aria-hidden", "true");
  card = el;
  return el;
}

/** Places the card; it sits on `<body>` so no post ancestor can clip or re-anchor it. */
function place(anchor: HTMLElement): void {
  if (!card) return;
  const t = anchor.getBoundingClientRect();
  const c = card.getBoundingClientRect();
  const margin = 8;

  let left = t.left;
  if (left + c.width > innerWidth - margin) left = innerWidth - c.width - margin;
  if (left < margin) left = margin;

  let top = t.bottom + 6;
  if (top + c.height > innerHeight - margin) {
    const above = t.top - c.height - 6;
    // Flip up only if it fits there.
    top = above > margin ? above : Math.max(margin, innerHeight - c.height - margin);
  }

  // Only the position is set here; everything else is CSS.
  card.style.translate = `${Math.round(left)}px ${Math.round(top)}px`;
}

function show(anchor: HTMLElement, content: HTMLElement): void {
  // Ember can re-render the stream between the hover and the load resolving.
  if (!anchor.isConnected || !document.body) return;
  const el = ensureCard();
  // One variant class per content type; toggle all so none lingers from the last hover.
  for (const variant of ["game", "asset", "entity"]) {
    el.classList.toggle(
      `dfp-asset-preview--${variant}`,
      content.classList.contains(`dfp-asset-preview__${variant}`),
    );
  }
  if (el.firstChild !== content) el.replaceChildren(content);

  // Appended and positioned in one task, so it never paints at the origin.
  document.body.appendChild(el);
  place(anchor);
  shownFor = anchor;
}

function hide(): void {
  clearTimeout(openTimer);
  pending = null;
  // Once the card goes, the next tap on its link opens it again instead of navigating.
  armed = null;
  if (!shownFor) return;
  shownFor = null;
  // Removed, not hidden, so it can't outlive a page transition.
  card?.remove();
}

/** The anchor's key and kind, re-validated since a post can forge these attributes. */
function referenceOf(anchor: HTMLElement): (Reference & { key: string }) | null {
  const id = anchor.getAttribute(ASSET);
  if (!id || !ID_ONLY.test(id)) return null;
  const raw = anchor.getAttribute(KIND);
  const kind: Kind = raw === "game" || raw === "group" || raw === "user" ? raw : "asset";
  return { id, kind, key: kind === "asset" ? id : `${kind}:${id}` };
}

function contentFor(ref: Reference): HTMLElement | null {
  switch (ref.kind) {
    case "game":
      return gameCard(ref.id);
    case "group":
    case "user":
      return entityCard(ref.kind, ref.id);
    default:
      return assetCard(ref.id);
  }
}

function open(anchor: HTMLElement): void {
  const ref = referenceOf(anchor);
  if (!ref) return;

  pending = ref.key;
  const content = contentFor(ref);
  // Known bad: it stays a plain link.
  if (!content) return;
  const img = content.querySelector("img");
  if (img?.complete && img.naturalWidth > 0) show(anchor, content);
  // Otherwise the image's `load` listener shows it, if still wanted.
}

function target(node: EventTarget | null): HTMLElement | null {
  return node instanceof Element ? node.closest<HTMLElement>(`[${ASSET}]`) : null;
}

/** Document-level listeners, mounted once when the first reference is found. */
let mounted = false;

/** On touch, a first tap opens the card and a second tap on `armed` follows the link.
 * `matchMedia` runs in `mountHover`, not at import, so Node tests can import this file. */
let touch: MediaQueryList | null = null;
let armed: HTMLElement | null = null;

function mountHover(): void {
  if (mounted) return;
  mounted = true;
  touch = matchMedia("(hover: none)");

  // On touch the click handler is the only opener; a long press must not open a card.
  const enter = (node: EventTarget | null): void => {
    const anchor = target(node);
    if (anchor === hovered) return;
    hovered = anchor;
    hide();
    if (anchor && !touch?.matches) openTimer = window.setTimeout(() => open(anchor), OPEN_DELAY);
  };

  document.addEventListener("pointerover", (e) => enter(e.target), { passive: true });
  document.addEventListener("focusin", (e) => enter(e.target));
  document.addEventListener("focusout", () => {
    hovered = null;
    hide();
  });

  // The pointer can leave the window without crossing another element.
  // Not on touch, where every tap ends with a `pointerleave`.
  document.documentElement.addEventListener("pointerleave", () => {
    if (touch?.matches) return;
    hovered = null;
    hide();
  });
  // The browser took over the gesture, say for a scroll, so no click will follow.
  document.addEventListener("pointercancel", () => {
    hovered = null;
    hide();
  });

  // Capture, since Discourse's link tracker would navigate first in the bubble.
  document.addEventListener(
    "click",
    (e) => {
      if (!touch?.matches || e.button !== 0) return;
      const anchor = target(e.target);
      if (!anchor) return;
      // Second tap: follow the link.
      if (armed === anchor) {
        hovered = null;
        hide();
        return;
      }
      const ref = referenceOf(anchor);
      // Nothing to show, so the tap is a normal click.
      if (!ref || shots.get(ref.key) === null) {
        clearTimeout(openTimer);
        hovered = null;
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      clearTimeout(openTimer);
      hovered = anchor;
      armed = anchor;
      open(anchor);
    },
    { capture: true },
  );

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    hovered = null;
    hide();
  });
  document.addEventListener(
    "scroll",
    () => {
      if (!shownFor && !pending) return;
      hovered = null;
      hide();
    },
    { capture: true, passive: true },
  );
}

// ── Module ──────────────────────────────────────────────────────────────────

function enhance(root: HTMLElement): void {
  if (root.hasAttribute(SCANNED)) return;
  // Claimed first: the sweep visits each post several times.
  root.setAttribute(SCANNED, "1");

  const found = markAnchors(root) + linkifyText(root);
  // Listen on the document only once there is something to hover.
  if (found > 0) mountHover();
}

export function assetPreview(api: PluginApi): DfpModule {
  return {
    id: "asset-preview",
    budgetMs: 100,

    install() {
      // decorateCooked also covers posts rendered before install, like a refresh's first screen.
      decorateCooked(api, (element) => enhance(element), {
        id: "dfp-asset-preview",
        onlyStream: true,
      });
    },
  };
}
