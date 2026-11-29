import type { DfpModule } from "../../core/registry";

// Keeps prefetched topic payloads in IndexedDB so they survive a reload.
// Topics only: the message bus corrects a stale topic; nothing corrects a stale list.

const DB_NAME = "dfp";
const STORE = "topics";
const DB_VERSION = 1;

/** Short, so a cached topic is never far behind; prefetch.ts must use the same limit. */
export const TTL_MS = 90_000;
/** Also the cap on what prefetch.ts holds in memory. */
export const MAX_ENTRIES = 20;

/** The one freshness rule, for the disk read and the in-memory serve alike. */
export function isFresh(at: number): boolean {
  return Date.now() - at <= TTL_MS;
}

export interface CachedTopic {
  path: string;
  body: string;
  contentType: string;
  status: number;
  at: number;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;
// Off until install runs: prefetch calls these even when warm-cache is disabled.
let enabled = false;

function openDb(): Promise<IDBDatabase | null> {
  dbPromise ??= new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE, { keyPath: "path" }).createIndex("at", "at");
        }
      };
      req.onsuccess = () => resolve(req.result);
      // Private mode, disabled storage or a corrupt profile: not fatal.
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function tx(db: IDBDatabase, mode: IDBTransactionMode): IDBObjectStore {
  return db.transaction(STORE, mode).objectStore(STORE);
}

export async function readTopic(path: string): Promise<CachedTopic | null> {
  if (!enabled) return null;
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const req = tx(db, "readonly").get(path);
      req.onsuccess = () => {
        const v = req.result as CachedTopic | undefined;
        if (!v) return resolve(null);
        resolve(isFresh(v.at) ? v : null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function writeTopic(entry: CachedTopic): Promise<void> {
  if (!enabled) return;
  const db = await openDb();
  if (!db) return;
  try {
    tx(db, "readwrite").put(entry);
    await evictIfNeeded(db);
  } catch {
    /* quota or a closed connection; nothing to recover */
  }
}

/** Oldest-first eviction, so the cache cannot grow without bound. */
function evictIfNeeded(db: IDBDatabase): Promise<void> {
  return new Promise((resolve) => {
    try {
      const store = tx(db, "readwrite");
      const countReq = store.count();
      countReq.onsuccess = () => {
        const over = countReq.result - MAX_ENTRIES;
        if (over <= 0) return resolve();
        let removed = 0;
        const cursorReq = store.index("at").openCursor();
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (!cursor || removed >= over) return resolve();
          cursor.delete();
          removed++;
          cursor.continue();
        };
        cursorReq.onerror = () => resolve();
      };
      countReq.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function clearWarmCache(): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    tx(db, "readwrite").clear();
  } catch {
    /* nothing to do */
  }
}

/** Enables storage and prunes expired rows; prefetch.ts does the reads and writes. */
export function warmCache(): DfpModule {
  return {
    id: "warm-cache",
    budgetMs: 60,

    isAvailable() {
      return typeof indexedDB !== "undefined";
    },

    install() {
      enabled = true;
      void openDb().then(async (db) => {
        if (!db) return;
        try {
          const store = tx(db, "readwrite");
          const cutoff = Date.now() - TTL_MS;
          const req = store.index("at").openCursor(IDBKeyRange.upperBound(cutoff));
          req.onsuccess = () => {
            const cursor = req.result;
            if (!cursor) return;
            cursor.delete();
            cursor.continue();
          };
        } catch {
          /* pruning is best-effort */
        }
      });
    },
  };
}
