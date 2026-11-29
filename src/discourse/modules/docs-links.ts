import type { DfpModule } from "../../core/registry";
import type { PluginApi } from "../types";
import { decorateCooked } from "../decorate";
import { GLOBAL_TYPES } from "../../luau/detect";
import {
  DOC_BARE_GLOBALS,
  DOC_CLASSES,
  DOC_DATATYPES,
  DOC_ENUMS,
  DOC_NAMESPACES,
} from "../../luau/docs-names.generated";

// Marks Creator Docs links and inline API names in posts for docs-card.ts's hover card.
// Only names in the packaged docs index are marked, so a card never opens empty.

const SCANNED = "data-dfp-docs-scan";
const API = "data-dfp-api";

/** A docs page that isn't an API reference; holds the path, which docs-card.ts looks up. */
const PAGE = "data-dfp-docs";

/** Any docs page at all, reference or not. Keep in step with background.ts. */
const ANY_DOCS = /^\/(?:[a-z]{2}-[a-z]{2}\/)?docs\/[\w/-]{1,200}$/;

/** `/docs/reference/engine/<section>/<Name>`, with or without a locale like `/en-us`. */
const DOCS_PATH =
  /^\/(?:[a-z]{2}-[a-z]{2}\/)?docs\/reference\/engine\/(classes|datatypes|libraries|enums|globals)\/([A-Za-z_][\w]*)\/?$/;

/** The member, when the URL names one. `#Health`, `#new`, `#GetService`. */
const MEMBER = /^#([A-Za-z_][\w]*)$/;

/** URL → the api string docs-card speaks, or null; the inverse of `docsUrl()`. */
function apiFromUrl(pathname: string, hash: string): string | null {
  const m = DOCS_PATH.exec(pathname);
  if (!m) return null;
  const [, section, name] = m as unknown as [string, string, string];
  const member = MEMBER.exec(hash)?.[1] ?? null;

  if (section === "globals") {
    // Globals pages are buckets; only the fragment names something.
    if (!member || !DOC_BARE_GLOBALS.has(member)) return null;
    return `globals.${member}`;
  }

  const known =
    section === "classes"
      ? DOC_CLASSES.has(name)
      : section === "datatypes"
        ? DOC_DATATYPES.has(name)
        : section === "libraries"
          ? DOC_NAMESPACES.has(name)
          : DOC_ENUMS.has(name);
  if (!known) return null;

  // Enum items aren't marked: the card covers the enum, not its values.
  if (section === "enums") return name;

  return member ? `${name}.${member}` : name;
}

/** A bare API reference like `Name`, `name()` or `Owner:Member()`, never a statement. */
const INLINE_REF = /^([A-Za-z_]\w*)(?:([.:])([A-Za-z_]\w*)(?:\.([A-Za-z_]\w*))?)?(\(\))?$/;

/** Four or more digits looks like an asset id, which asset-preview.ts handles instead. */
const ID_LIKE = /\d{4}/;

/** Inline `<code>` text → the api string docs-card speaks, or null.
 * Bare globals need `()`: a lone `error` or `type` is usually the English word. */
export function apiFromInlineCode(text: string): string | null {
  const t = text.trim();
  if (t.length === 0 || t.length > 80 || ID_LIKE.test(t)) return null;
  const m = INLINE_REF.exec(t);
  if (!m) return null;
  const head = m[1]!;
  const sep = m[2];
  const member = m[3];
  const sub = m[4];
  const call = m[5];

  const isOwner = (n: string) =>
    DOC_CLASSES.has(n) || DOC_DATATYPES.has(n) || DOC_NAMESPACES.has(n) || DOC_ENUMS.has(n);

  if (!member) {
    if (call) return DOC_BARE_GLOBALS.has(head) ? `globals.${head}` : null;
    return isOwner(head) ? head : null;
  }

  // `Enum.KeyCode.Space` marks the enum, as `apiFromUrl` does; other third parts are chains.
  if (head === "Enum") return sep === "." && DOC_ENUMS.has(member) ? member : null;
  if (sub) return null;

  const owner = isOwner(head) ? head : GLOBAL_TYPES[head];
  if (!owner || !isOwner(owner)) return null;
  // `game.Players` names the Players service, not a DataModel member.
  if (owner === "DataModel" && DOC_CLASSES.has(member)) return member;
  return `${owner}.${member}`;
}

function mark(root: HTMLElement): number {
  let found = 0;
  for (const a of root.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    if (a.hasAttribute(API)) continue;
    // Code blocks belong to code-intel, and a onebox already previews the page.
    if (a.closest("pre, aside.onebox")) continue;
    if (a.hostname !== "create.roblox.com") continue;

    const api = apiFromUrl(a.pathname, a.hash);
    if (api) {
      a.setAttribute(API, api);
      found++;
      continue;
    }
    // Other docs pages go over as a path for the isolated world to look up.
    if (ANY_DOCS.test(a.pathname)) {
      a.setAttribute(PAGE, a.pathname);
      found++;
    }
  }

  // Inline code gets a card only, never a deprecation mark: in prose it's usually a mention.
  for (const code of root.querySelectorAll<HTMLElement>("code")) {
    if (code.hasAttribute(API)) continue;
    if (code.closest("pre, a, aside.onebox")) continue;
    const api = apiFromInlineCode(code.textContent ?? "");
    if (!api) continue;
    code.setAttribute(API, api);
    found++;
  }
  return found;
}

function enhance(root: HTMLElement): void {
  if (root.hasAttribute(SCANNED)) return;
  root.setAttribute(SCANNED, "1");
  mark(root);
}

export function docsLinks(api: PluginApi): DfpModule {
  return {
    id: "docs-links",
    budgetMs: 40,

    install() {
      decorateCooked(api, (element) => enhance(element), {
        id: "dfp-docs-links",
        onlyStream: true,
      });
    },
  };
}

/** Exported for the unit test. */
export { apiFromUrl };
