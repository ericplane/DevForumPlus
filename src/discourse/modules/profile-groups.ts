import type { DfpModule } from "../../core/registry";
import { chipStrip, loadGroups, usernameFromPath } from "../group-chips";
import type { PluginApi } from "../types";
import { onDomChange } from "../dom-watch";

// Every group on a profile as flair chips; Discourse's markup stops at two and a "…" link.

const MARK = "data-dfp-groups";

/** Full-width row, so a generous cap. */
const LIMIT = 12;

function enhance(): void {
  const username = usernameFromPath(location.pathname);
  if (!username) return;

  const about = document.querySelector(".user-main .about");
  if (!about) return;

  // Found by its <dt> text, since cell order depends on what the profile has filled in.
  const cells = [...about.querySelectorAll<HTMLElement>(".secondary dl > div")];
  const cell = cells.find((c) => /group/i.test(c.querySelector("dt")?.textContent ?? ""));
  const dd = cell?.querySelector("dd");
  if (!dd || dd.hasAttribute(MARK)) return;

  void loadGroups(username).then((groups) => {
    if (!groups.length || dd.hasAttribute(MARK) || !dd.isConnected) return;
    // Only claim the cell once there is something better to put in it.
    dd.setAttribute(MARK, "1");
    dd.replaceChildren(chipStrip(groups, LIMIT));
  });
}

export function profileGroups(api: PluginApi): DfpModule {
  return {
    id: "profile-groups",
    budgetMs: 60,

    install() {
      const run = () => {
        try {
          enhance();
        } catch {
          // A profile that renders differently must not lose its groups cell.
        }
      };
      api.onPageChange(() => {
        run();
        // The hero renders after the route settles.
        setTimeout(run, 400);
        setTimeout(run, 1200);
      });
      run();
      setTimeout(run, 400);
      setTimeout(run, 1200);

      // Expanding the header mounts `.secondary` long after the page change.
      onDomChange(() => run());
    },
  };
}
