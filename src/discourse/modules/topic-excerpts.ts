import type { DfpModule } from "../../core/registry";
import type { PluginApi } from "../types";

// Excerpts on every topic-list row: the expand-pinned transformer makes Discourse's own
// TopicExcerpt render on each row, so DFP builds no HTML. Off by default.

/** Read by CSS; set once the transformer is registered, so rows may carry excerpts. */
const ROOT_FLAG = "data-dfp-excerpts";

/** The Discourse transformer that gates TopicExcerpt on a list row. */
export const EXPAND_PINNED = "topic-list-item-expand-pinned";

export function topicExcerpts(api: PluginApi): DfpModule {
  return {
    id: "topic-excerpts",
    // An alarm, not a measurement: the per-row callback is a constant.
    budgetMs: 20,

    install() {
      // Typed void, but production Discourse returns false for an unknown name;
      // throwing makes the registry report it as failed instead of installed.
      const ok: unknown = api.registerValueTransformer<boolean>(EXPAND_PINNED, () => true);
      if (ok === false) {
        throw new Error(
          `transformer "${EXPAND_PINNED}" refused (unknown on this Discourse build)`,
        );
      }
      document.documentElement.setAttribute(ROOT_FLAG, "1");
    },
  };
}
