import type { DfpModule } from "../../core/registry";
import { chipStrip, loadGroups, usernameFromPath } from "../group-chips";
import type { PluginApi } from "../types";
import { onDomChange } from "../dom-watch";

// Group chips on the user card, from `/u/{name}.json`: the card's own JSON has no groups.

const MARK = "data-dfp-card-groups";

/** Six chips fill two rows on the card. */
const LIMIT = 6;

/** The card's own link to the profile is the only reliable username source. */
function usernameOf(card: Element): string | null {
  const link = card.querySelector<HTMLAnchorElement>('a.user-profile-link[href*="/u/"]');
  if (link) {
    const from = usernameFromPath(new URL(link.href, location.origin).pathname);
    if (from) return from;
  }
  const text = card.querySelector(".names__secondary.username")?.textContent?.trim();
  return text || null;
}

// The card mounts empty and fills in once card.json lands, so the username is retried.
const RETRY_MS = 80;
const RETRIES = 25;

const ROW = "dfp-card-groups";

function enhance(card: HTMLElement, attempt = 0): void {
  if (!card.isConnected) return;

  const username = usernameOf(card);
  if (!username) {
    // Not ready yet, not absent. Stop early if the card closes.
    if (attempt < RETRIES) setTimeout(() => enhance(card, attempt + 1), RETRY_MS);
    return;
  }

  // Marked with the username: Discourse can reuse the card element for the next member.
  if (card.getAttribute(MARK) === username) return;
  card.setAttribute(MARK, username);

  void loadGroups(username).then((groups) => {
    // The card may have closed, or moved on to someone else, during the request.
    if (!card.isConnected || card.getAttribute(MARK) !== username) return;

    // Reused element: clear the previous member's row before adding this one.
    card.querySelector(`.${ROW}`)?.remove();
    if (!groups.length) return;

    const row = document.createElement("div");
    row.className = `card-row ${ROW}`;

    // Labelled like the card's own rows, or the chips read as more badges.
    const label = document.createElement("span");
    label.className = "dfp-card-groups__label";
    label.textContent = "Groups";

    row.append(label, chipStrip(groups, LIMIT));

    // Above the badges, which are the same kind of fact.
    const badges = card.querySelector(".badge-section")?.parentElement;
    if (badges && badges.parentElement === card) card.insertBefore(row, badges);
    else card.appendChild(row);
  });
}

const watched = new WeakSet<HTMLElement>();

/** Re-runs on the card's own changes: a reused card never reappears as an added node. */
function watch(card: HTMLElement): void {
  if (watched.has(card)) return;
  watched.add(card);

  const inner = new MutationObserver(() => {
    if (!card.isConnected) {
      inner.disconnect();
      return;
    }
    enhance(card);
  });
  inner.observe(card, { childList: true, subtree: true });
}

function take(card: HTMLElement): void {
  watch(card);
  enhance(card);
}

function scan(root: ParentNode): void {
  for (const card of root.querySelectorAll<HTMLElement>(".card-content")) take(card);
}

export function cardGroups(_api: PluginApi): DfpModule {
  return {
    id: "card-groups",
    budgetMs: 80,

    install() {
      // A card already open at install, e.g. after a re-enable.
      scan(document);

      onDomChange((records) => {
        for (const rec of records) {
          for (const node of rec.addedNodes) {
            if (!(node instanceof HTMLElement)) continue;
            if (node.classList.contains("card-content")) take(node);
            else scan(node);
          }
        }
      });
    },
  };
}
