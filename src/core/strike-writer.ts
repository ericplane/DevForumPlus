import { isRequest } from "./bridge/protocol";
import { MODULE_IDS, type ModuleId } from "./settings-schema";

export const STRIKES_KEY = "moduleStrikes";
export const STRIKE_DETAILS_KEY = "moduleStrikeDetails";
export type StrikeCounts = Partial<Record<ModuleId, number>>;
export type StrikeWrite =
  | { type: "dfp:strikes"; action: "bump"; module: ModuleId; ms: number; windowMs?: number }
  | { type: "dfp:strikes"; action: "clear"; module?: ModuleId };
export type StrikeWriteResult = { ok: true; strikes: StrikeCounts } | { ok: false; error: string };

export function isStrikeWrite(value: unknown): value is StrikeWrite {
  if (!value || typeof value !== "object") return false;
  const message = value as Record<string, unknown>;
  if (message.type !== "dfp:strikes") return false;
  if (message.action === "clear") return message.module === undefined || isRequest({ id: 0, t: "strikes:clear", module: message.module });
  return message.action === "bump" && isRequest({ id: 0, t: "strikes:bump", module: message.module, ms: message.ms, windowMs: message.windowMs });
}

export function strikeCounts(raw: unknown): StrikeCounts {
  const out: StrikeCounts = {};
  if (!raw || typeof raw !== "object") return out;
  for (const id of MODULE_IDS) {
    const value = (raw as Record<string, unknown>)[id];
    if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) out[id] = value;
  }
  return out;
}

interface StrikeStorage {
  get(keys: string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string[]): Promise<void>;
}

const copyMap = (raw: unknown): Record<string, unknown> =>
  raw && typeof raw === "object" && !Array.isArray(raw) ? { ...raw } : {};

/** Create once, in the background worker, so one queue serializes writes from every tab.
 * A failed read fails the write instead of saving over the stored counts. */
export function createStrikeWriter(strikeStorage: StrikeStorage, version: () => string) {
  let writes: Promise<unknown> = Promise.resolve();
  return (message: unknown): Promise<StrikeWriteResult> => {
    if (!isStrikeWrite(message)) return Promise.resolve({ ok: false, error: "Invalid performance update." });
    const next = writes.then(async (): Promise<StrikeWriteResult> => {
      try {
        if (message.action === "clear" && message.module === undefined) {
          await strikeStorage.remove([STRIKES_KEY, STRIKE_DETAILS_KEY]);
          return { ok: true, strikes: {} };
        }
        const stored = await strikeStorage.get([STRIKES_KEY, STRIKE_DETAILS_KEY]);
        const counts = copyMap(stored[STRIKES_KEY]);
        const details = copyMap(stored[STRIKE_DETAILS_KEY]);
        const module = message.module!;
        if (message.action === "bump") {
          counts[module] = Math.min((strikeCounts(counts)[module] ?? 0) + 1, Number.MAX_SAFE_INTEGER);
          details[module] = {
            at: Date.now(), ms: message.ms, version: version(),
            ...(message.windowMs === undefined ? {} : { windowMs: message.windowMs }),
          };
        } else {
          delete counts[module];
          delete details[module];
        }
        await strikeStorage.set({ [STRIKES_KEY]: counts, [STRIKE_DETAILS_KEY]: details });
        return { ok: true, strikes: strikeCounts(counts) };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : "Couldn't save performance history." };
      }
    });
    writes = next.catch(() => {});
    return next;
  };
}
