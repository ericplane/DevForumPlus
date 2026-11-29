/** Local labels attached to native bookmark ids. No forum content or reminders are stored. */
export interface BookmarkCollection { id: string; name: string }
export interface BookmarkCollections {
  version: 1;
  collections: BookmarkCollection[];
  memberships: Record<string, string[]>;
}

export type CollectionChange =
  | { type: "create"; id: string; name: string }
  | { type: "rename"; id: string; name: string }
  | { type: "delete"; id: string }
  | { type: "assign"; bookmarkId: number; collectionId: string; assigned: boolean };

export const MAX_COLLECTIONS = 50;
export const MAX_COLLECTION_NAME = 48;
const MAX_MEMBERSHIPS = 10_000;
const COLLECTION_ID = /^[a-zA-Z0-9_-]{1,80}$/;
const validCollectionId = (id: string) => COLLECTION_ID.test(id) && id !== "all" && id !== "unfiled";
const positiveId = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const collectionName = (value: unknown) => typeof value === "string"
  ? value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_COLLECTION_NAME)
  : "";

export function collectionsKey(accountId: number): string {
  if (!positiveId(accountId)) throw new Error("A signed-in account is required.");
  return `dfp:bookmark-collections:${accountId}`;
}

export function normalizeCollections(raw: unknown): BookmarkCollections {
  const value = record(raw);
  const collections: BookmarkCollection[] = [];
  const ids = new Set<string>();
  const names = new Set<string>();
  if (Array.isArray(value.collections)) {
    for (const item of value.collections.slice(0, MAX_COLLECTIONS)) {
      const { id, name: rawName } = record(item);
      const name = collectionName(rawName);
      if (typeof id !== "string" || !validCollectionId(id) || !name || ids.has(id) || names.has(name.toLowerCase())) continue;
      collections.push({ id, name });
      ids.add(id);
      names.add(name.toLowerCase());
    }
  }
  const memberships: Record<string, string[]> = Object.create(null);
  for (const [bookmarkId, rawIds] of Object.entries(record(value.memberships)).slice(0, MAX_MEMBERSHIPS)) {
    if (!/^[1-9]\d*$/.test(bookmarkId) || !positiveId(Number(bookmarkId)) || !Array.isArray(rawIds)) continue;
    const assigned = [...new Set(rawIds.filter((id): id is string => typeof id === "string" && ids.has(id)))];
    if (assigned.length) memberships[bookmarkId] = assigned;
  }
  return { version: 1, collections, memberships };
}

export function changeCollections(current: BookmarkCollections, change: CollectionChange): BookmarkCollections {
  const next = normalizeCollections(current);
  if (change.type === "assign") {
    if (!positiveId(change.bookmarkId) || !next.collections.some((c) => c.id === change.collectionId)) {
      throw new Error("This bookmark or collection is no longer available.");
    }
    const key = String(change.bookmarkId);
    if (!next.memberships[key] && Object.keys(next.memberships).length >= MAX_MEMBERSHIPS) {
      throw new Error("The local collection limit has been reached.");
    }
    const ids = new Set(next.memberships[key] ?? []);
    if (change.assigned) ids.add(change.collectionId);
    else ids.delete(change.collectionId);
    if (ids.size) next.memberships[key] = [...ids];
    else delete next.memberships[key];
    return next;
  }
  const existing = next.collections.find((c) => c.id === change.id);
  if (change.type === "delete") {
    next.collections = next.collections.filter((c) => c.id !== change.id);
    for (const [bookmark, ids] of Object.entries(next.memberships)) {
      const keep = ids.filter((id) => id !== change.id);
      if (keep.length) next.memberships[bookmark] = keep;
      else delete next.memberships[bookmark];
    }
    return next;
  }
  const name = collectionName(change.name);
  if (!name) throw new Error("Enter a collection name.");
  if (next.collections.some((c) => c.id !== change.id && c.name.toLowerCase() === name.toLowerCase())) {
    throw new Error("A collection with that name already exists.");
  }
  if (change.type === "rename") {
    if (!existing) throw new Error("This collection is no longer available.");
    existing.name = name;
  } else {
    if (existing || !validCollectionId(change.id)) throw new Error("Could not create this collection.");
    if (next.collections.length >= MAX_COLLECTIONS) throw new Error(`You can create up to ${MAX_COLLECTIONS} collections.`);
    next.collections.push({ id: change.id, name });
  }
  return next;
}

export function bookmarkMatchesFilter(state: BookmarkCollections, bookmarkId: number, filter: string): boolean {
  if (filter === "all") return true;
  const ids = state.memberships[String(bookmarkId)] ?? [];
  return filter === "unfiled" ? ids.length === 0 : ids.includes(filter);
}

export async function readCollections(accountId: number): Promise<BookmarkCollections> {
  const key = collectionsKey(accountId);
  const stored = await chrome.storage.local.get(key);
  return normalizeCollections(stored[key]);
}

const queues = new Map<number, Promise<unknown>>();
export function updateCollections(accountId: number, change: CollectionChange): Promise<BookmarkCollections> {
  const key = collectionsKey(accountId);
  const save = async () => {
    const next = changeCollections(await readCollections(accountId), change);
    await chrome.storage.local.set({ [key]: next });
    return next;
  };
  const run = () => typeof navigator !== "undefined" && navigator.locks?.request
    ? navigator.locks.request(key, save)
    : save();
  const result = (queues.get(accountId) ?? Promise.resolve()).then(run);
  queues.set(accountId, result.catch(() => undefined));
  return result;
}

export function watchCollections(accountId: number, callback: (state: BookmarkCollections) => void): () => void {
  const key = collectionsKey(accountId);
  const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area === "local" && changes[key]) callback(normalizeCollections(changes[key].newValue));
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}
