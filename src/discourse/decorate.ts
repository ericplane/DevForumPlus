import { charge, installingModule } from "../core/registry";
import type { PluginApi } from "./types";

// `decorateCookedElement` plus posts already on screen, which a post-boot install never sees.
// Decorators must be idempotent: the sweep and the hook can both visit an element.

type Decorator = (element: HTMLElement) => void;

/** Rendered post bodies: the same `.cooked` element the hook hands a decorator. */
function existingCooked(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(".cooked")];
}

/** Registers a decorator, then sweeps existing posts a few times while Ember paints. */
export function decorateCooked(
  api: PluginApi,
  fn: Decorator,
  opts: { id: string; onlyStream?: boolean },
): void {
  // Captured now: `installingModule()` is null by the time callbacks run.
  const owner = installingModule();

  const safe = (element: HTMLElement) => {
    const t0 = performance.now();
    try {
      fn(element);
    } catch {
      // One bad post must never take out the rest of the sweep.
    } finally {
      charge(owner, performance.now() - t0);
    }
  };

  api.decorateCookedElement((element) => safe(element), opts);

  const sweep = () => {
    for (const el of existingCooked()) safe(el);
  };

  // Deferred so the sweep doesn't hold up Ember's own first render.
  queueMicrotask(sweep);
  // Later passes cover Ember's first paint; after that the hook sees everything.
  requestAnimationFrame(sweep);
  setTimeout(sweep, 400);
  setTimeout(sweep, 1500);
}
