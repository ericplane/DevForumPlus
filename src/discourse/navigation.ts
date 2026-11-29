import { isRoutePath } from "../core/bridge/protocol";

/** The part of `require("discourse/lib/url")` this file reads. */
interface DiscourseUrlModule {
  default?: { routeTo?: (path: string) => unknown };
}

/** Routes a same-origin path the way a link click would, else does a full page load.
 * Must not throw: it runs in a port callback, so errors land in the forum's console. */
export function routeTo(href: string): void {
  if (!isRoutePath(href)) return;
  try {
    const mod = window.require?.("discourse/lib/url") as DiscourseUrlModule | undefined;
    const url = mod?.default;
    if (url && typeof url.routeTo === "function") {
      url.routeTo(href);
      return;
    }
  } catch {
    // Fall through to the document load.
  }
  location.assign(href);
}

