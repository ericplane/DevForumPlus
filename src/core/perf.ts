const PREFIX = "dfp";

/** Times `fn` and records a `dfp:` measure for DevTools' Performance panel. */
export function measure<T>(name: string, fn: () => T): { value: T; ms: number } {
  const start = performance.now();
  try {
    const value = fn();
    return { value, ms: performance.now() - start };
  } finally {
    const end = performance.now();
    try {
      performance.measure(`${PREFIX}:${name}`, { start, end });
    } catch {
      // Throws when the buffer is full; never fatal.
    }
  }
}

export function mark(name: string): void {
  try {
    performance.mark(`${PREFIX}:${name}`);
  } catch {
    /* buffer exhausted */
  }
}
