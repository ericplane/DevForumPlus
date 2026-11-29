import { IsolatedBridge } from "../core/bridge/isolated";
import { readBootSnapshot, writeBootSnapshot } from "../core/boot-snapshot";
import { attrsFor, stampFontScale, stampRoot } from "../core/root-attrs";
import { getSettings, onSettingsChanged } from "../core/settings";
import type { DfpSettings } from "../core/settings-schema";
import type { Diagnostics } from "../core/bridge/protocol";
import { mark } from "../core/perf";
import { mountPerfOverlay, startVitals } from "../core/perf-overlay";
import { mountDocsCards } from "../isolated/docs-card";
import { mountCommandPalette } from "../isolated/command-palette";
import { mountComposer } from "../isolated/composer";
import { mountOnboarding } from "../isolated/onboarding";
import { mountBookmarkCollections } from "../isolated/bookmark-collections";
import { mountHomepage } from "../isolated/homepage";

// Listed in the manifest's content_scripts css, so it applies before any JS runs.
import "../styles/index.css";

/** The ISOLATED content script: root stamping, the chrome.* bridge, and DFP's own UI. */
export default defineContentScript({
  matches: ["https://devforum.roblox.com/*"],
  runAt: "document_start",
  cssInjectionMode: "manifest",
  allFrames: false,

  main() {
    mark("isolated:start");

    startVitals();

    // 1. Sync, before paint: a snapshot one load stale is harmless, waiting for storage is not.
    const snapshot = readBootSnapshot();
    apply(snapshot);

    // 2. Bridge up immediately so the main world is never left waiting.
    let latestDiagnostics: Diagnostics | null = null;
    const bridge = new IsolatedBridge({ onDiagnostics: (d) => (latestDiagnostics = d) });

    // Each mount is isolated, so one that throws can't stop the rest.
    const step = (name: string, fn: () => void) => {
      try {
        fn();
      } catch (err) {
        console.warn(`[DFP] ${name} failed to mount`, err);
      }
    };

    // 3. The `?dfp-perf=1` overlay.
    step("perf-overlay", () => mountPerfOverlay(() => latestDiagnostics));

    // 4. Creator Docs hover cards, via delegated listeners.
    step("docs-cards", mountDocsCards);

    // 5. ⌘K palette; it routes in-app over the bridge instead of reloading.
    step("command-palette", () => mountCommandPalette({ route: (href) => bridge.route(href) }));

    // 6. Composer: duplicate detection, draft vault, Luau block button.
    step("composer", mountComposer);

    // 7. First-run card.
    step("onboarding", mountOnboarding);
    step("bookmark-collections", () => mountBookmarkCollections({ route: (href) => {
      if (!bridge.route(href)) location.assign(href);
    } }));
    // Gets the boot snapshot so Feed or Hub can show from the first frame.
    step("homepage", () => mountHomepage({ boot: snapshot, route: (href) => {
      if (!bridge.route(href)) location.assign(href);
    } }));

    // 8. Reconcile with the real settings once storage resolves.
    void getSettings().then((settings) => {
      apply(settings);
      writeBootSnapshot(settings);
    });

    onSettingsChanged((settings) => {
      apply(settings);
      writeBootSnapshot(settings);
    });

    // 9. `theme: "auto"` follows OS changes live.
    matchMedia("(prefers-color-scheme: light)").addEventListener("change", () => {
      void getSettings().then(apply);
    });
  },
});

function apply(settings: DfpSettings): void {
  stampRoot(attrsFor(settings));
  stampFontScale(settings.fontScale);
}
