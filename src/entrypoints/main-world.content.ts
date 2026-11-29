import { MainBridge } from "../core/bridge/main";
import type { Diagnostics } from "../core/bridge/protocol";
import { ModuleRegistry, resetRouteWork } from "../core/registry";
import { isModuleEnabled, type DfpSettings, type ModuleId } from "../core/settings-schema";
import { bootstrap } from "../discourse/boot";
import { topicListSignals } from "../discourse/modules/topic-list-signals";
import { topicExcerpts } from "../discourse/modules/topic-excerpts";
import { chartTheme } from "../discourse/modules/chart-theme";
import { profileInfo } from "../discourse/modules/profile-info";
import { prefetch } from "../discourse/modules/prefetch";
import { warmCache } from "../discourse/modules/warm-cache";
import { codeIntel } from "../discourse/modules/code-intel";
import { codeChrome } from "../discourse/modules/code-chrome";
import { staleAnswer } from "../discourse/modules/stale-answer";
import { categoryGate } from "../discourse/modules/category-gate";
import { threadView } from "../discourse/modules/thread-view";
import { opPin } from "../discourse/modules/op-pin";
import { originalPost } from "../discourse/modules/original-post";
import { quietReplies } from "../discourse/modules/quiet-replies";
import { timelineMarks } from "../discourse/modules/timeline-marks";
import { postNumbers } from "../discourse/modules/post-numbers";
import { assetPreview } from "../discourse/modules/asset-preview";
import { topicPreview } from "../discourse/modules/topic-preview";
import { docsLinks } from "../discourse/modules/docs-links";
import { cardGroups } from "../discourse/modules/card-groups";
import { facepile } from "../discourse/modules/facepile";
import { searchSignals } from "../discourse/modules/search-signals";
import { searchResults } from "../discourse/modules/search-results";
import { postGroups } from "../discourse/modules/post-groups";
import { profileGroups } from "../discourse/modules/profile-groups";
import { homeCategories } from "../discourse/modules/home-categories";
import { mark } from "../core/perf";

/** The MAIN content script: the only world that can reach Discourse's loader and plugin API.
 * No chrome.* here, and it must never throw into the page. */
export default defineContentScript({
  matches: ["https://devforum.roblox.com/*"],
  runAt: "document_start",
  world: "MAIN",
  allFrames: false,

  main() {
    // Guard against double injection.
    if (window.__dfpInstalled) return;
    window.__dfpInstalled = true;

    mark("main-world:start");

    const bridge = new MainBridge();

    // Ask now, not at boot, so the answer is in hand before Ember's first render.
    let asked: BootData | null = null;
    const asking = Promise.all([bridge.getSettings(), bridge.getStrikes()]).then(
      ([settings, strikes]) => (asked = { settings, strikes }),
    );

    bootstrap({
      onReady(outcome) {
        mark(`main-world:boot:${outcome.rung}`);

        const api = outcome.api;
        if (outcome.rung === "css-only" || !api) {
          bridge.pushDiagnostics({
            rung: "css-only",
            pluginApiVersion: outcome.pluginApiVersion,
            bootMs: outcome.bootMs,
            modules: [],
            notes: outcome.notes,
          });
          return;
        }

        const install = (data: BootData) => {
          try {
            installModules(bridge, api, outcome, data);
          } catch {
            // No exception may reach Discourse.
          }
        };
        if (asked) install(asked);
        else void asking.then(install);
      },
    });
  },
});

interface BootData {
  settings: DfpSettings;
  strikes: Partial<Record<ModuleId, number>>;
}

function installModules(
  bridge: MainBridge,
  api: NonNullable<Parameters<typeof topicListSignals>[0]>,
  outcome: { rung: Diagnostics["rung"]; pluginApiVersion: string | null; bootMs: number; notes: string[] },
  { settings, strikes }: BootData,
): void {
  if (!settings.enabled) {
    bridge.pushDiagnostics({
      rung: outcome.rung,
      pluginApiVersion: outcome.pluginApiVersion,
      bootMs: outcome.bootMs,
      modules: [],
      notes: [...outcome.notes, "disabled by user"],
    });
    return;
  }

  // A fresh registry snapshot, pushed whenever work or strikes change.
  const pushDiagnostics = () =>
    bridge.pushDiagnostics({
      rung: outcome.rung,
      pluginApiVersion: outcome.pluginApiVersion,
      bootMs: outcome.bootMs,
      modules: registry.snapshot(),
      notes: outcome.notes,
    });

  const registry = new ModuleRegistry({
    strikes,
    isEnabled: (id: ModuleId) => isModuleEnabled(settings, id),
    onStrike: (id, ms, windowMs) => {
      bridge.bumpStrike(id, ms, windowMs);
      pushDiagnostics();
    },
    onClearStrike: (id) => bridge.clearStrike(id),
  });

  registry.install(topicListSignals(api));
  // An unknown-transformer throw is left to the registry, which records `failed`.
  registry.install(topicExcerpts(api));
  // Wraps the page's Chart.js global, so it needs no plugin API.
  registry.install(chartTheme());
  registry.install(profileInfo(api));
  // Transport-level, not plugin API (see prefetch.ts).
  registry.install(warmCache());
  registry.install(prefetch());
  registry.install(codeIntel(api));
  registry.install(codeChrome(api));
  registry.install(staleAnswer(api));
  registry.install(categoryGate(api));
  registry.install(threadView(api));
  registry.install(opPin(api));
  registry.install(originalPost(api));
  registry.install(quietReplies(api));
  registry.install(timelineMarks(api));
  registry.install(postNumbers(api));
  registry.install(assetPreview(api));
  registry.install(topicPreview(api));
  registry.install(docsLinks(api));
  registry.install(profileGroups(api));
  registry.install(cardGroups(api));
  registry.install(postGroups(api));
  registry.install(facepile(api));
  registry.install(searchSignals(api));
  registry.install(searchResults(api));
  // The one module that follows settings after boot, for the Customize panel.
  registry.install(homeCategories(api, {
    settings,
    onChange: (fn) => bridge.onSettingsChanged(fn),
  }));

  pushDiagnostics();

  // Push inside resetRouteWork so the snapshot still has the closed route's totals.
  // `pagehide` messages are best-effort; losing one keeps a strike a route longer.
  const endRoute = () => resetRouteWork(pushDiagnostics);
  api.onPageChange(endRoute);
  window.addEventListener("pagehide", endRoute);
}
