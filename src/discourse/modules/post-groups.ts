import type { DfpModule } from "../../core/registry";
import { chip, type GroupLike } from "../group-chips";
import type { PluginApi } from "../types";
import { onDomChange } from "../dom-watch";

// The flair group as a named chip in the post byline, read from the avatar's badge.
// Posts carry only this one group; more would cost a request per author.

const MARK = "data-dfp-post-group";
const PREFIX = "avatar-flair-";

/** True when the title says the same thing, ignoring case, punctuation and a final "s". */
function sameFact(group: string, title: string): boolean {
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "")
      .replace(/s$/, "");
  const g = norm(group);
  return g.length > 0 && g === norm(title);
}

/** Rebuilds the group record from the rendered flair badge. */
function groupFromFlair(flair: HTMLElement): GroupLike | null {
  const cls = [...flair.classList].find((c) => c.startsWith(PREFIX));
  const name = cls?.slice(PREFIX.length);
  if (!name) return null;

  const style = getComputedStyle(flair);

  // A sprite id, or an upload painted as a background image (staff groups).
  const href = flair.querySelector("use")?.getAttribute("href") ?? "";
  let flairUrl: string | null = href.startsWith("#") ? href.slice(1) : null;
  if (!flairUrl) {
    const m = /url\((['"]?)(.*?)\1\)/.exec(style.backgroundImage);
    if (m?.[2]) flairUrl = m[2];
  }

  return {
    name,
    flair_url: flairUrl,
    // A background image supplies its own colour; a sprite needs the pair.
    flair_bg_color: flairUrl && /^https?:|^\//.test(flairUrl) ? null : style.backgroundColor,
    flair_color: style.color,
  };
}

function enhance(article: HTMLElement): void {
  const names = article.querySelector<HTMLElement>(".topic-meta-data .names");
  if (!names || names.hasAttribute(MARK)) return;

  const flair = article.querySelector<HTMLElement>(".avatar-flair");
  if (!flair) return;

  const group = groupFromFlair(flair);
  if (!group) return;

  names.setAttribute(MARK, "1");

  // Additive: the title always stays, and the chip shows only when it adds a fact.
  const title = names.querySelector(".user-title")?.textContent?.trim();
  if (title && sameFact(group.name, title)) return;

  const c = chip(group);
  c.classList.add("dfp-group-chip--byline");
  // `.names` opens the user card, so keep the group link's click from reaching it.
  c.addEventListener("click", (e) => e.stopPropagation());
  names.appendChild(c);
}

function scan(root: ParentNode): void {
  for (const a of root.querySelectorAll<HTMLElement>("article[data-post-id]")) enhance(a);
}

export function postGroups(api: PluginApi): DfpModule {
  return {
    id: "post-groups",
    budgetMs: 100,

    install() {
      const run = () => {
        try {
          scan(document);
        } catch {
          // A byline that renders differently must not break the post.
        }
      };

      // Deferred so the first sweep isn't charged to the install budget.
      queueMicrotask(run);
      api.onPageChange(() => setTimeout(run, 120));

      // Posts stream in as you scroll.
      onDomChange((records) => {
        for (const rec of records) {
          for (const node of rec.addedNodes) {
            if (!(node instanceof HTMLElement)) continue;
            if (node.matches("article[data-post-id]")) enhance(node);
            else scan(node);
          }
        }
      });
    },
  };
}
