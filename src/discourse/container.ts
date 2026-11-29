import type { PluginApi } from "./types";

/** The slice of Ember's owner the modules use: `lookup` by registry key. */
export type Container = { lookup: (key: string) => unknown };

/** Ember's container from the plugin API, or else the page's `Discourse.__container__`. */
export function resolveContainer(api: PluginApi): Container | null {
  const fromApi = (api as { container?: unknown }).container;
  if (fromApi && typeof (fromApi as Container).lookup === "function") {
    return fromApi as Container;
  }
  const global = (window as { Discourse?: { __container__?: unknown } }).Discourse
    ?.__container__;
  if (global && typeof (global as Container).lookup === "function") {
    return global as Container;
  }
  return null;
}
