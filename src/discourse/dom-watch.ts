import { charge, installingModule } from "../core/registry";

// One MutationObserver for the main world: records are batched per frame for every watcher,
// and each watcher's time is charged to the module that registered it.

type Watcher = (records: MutationRecord[]) => void;

/** Watcher → the module that registered it, for time attribution. */
const watchers = new Map<Watcher, string | null>();

let observer: MutationObserver | null = null;
let queued = false;
let batch: MutationRecord[] = [];

function flush(): void {
  queued = false;
  const records = batch;
  batch = [];
  for (const [fn, owner] of watchers) {
    const t0 = performance.now();
    try {
      fn(records);
    } catch {
      // One watcher's error must not stop the others.
    }
    charge(owner, performance.now() - t0);
  }
}

function ensureObserver(): void {
  if (observer) return;
  observer = new MutationObserver((records) => {
    // Not `push(...records)`: spreading a huge batch overflows the stack.
    for (const r of records) batch.push(r);
    if (queued) return;
    queued = true;
    requestAnimationFrame(flush);
  });
  // No attributes: watchers write them and would trigger themselves.
  observer.observe(document.documentElement, { childList: true, subtree: true });
}

/** Runs `fn` after DOM changes, at most once per frame; returns an unsubscribe. */
export function onDomChange(fn: Watcher): () => void {
  watchers.set(fn, installingModule());
  ensureObserver();
  return () => {
    watchers.delete(fn);
  };
}

/** For tests. */
export function watcherCount(): number {
  return watchers.size;
}
