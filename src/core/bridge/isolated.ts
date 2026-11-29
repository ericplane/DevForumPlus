import {
  HANDSHAKE_TYPE,
  isDiagnostics,
  isMainReady,
  isRequest,
  isRoutePath,
  type Diagnostics,
  type Push,
  type Request,
  type Response,
} from "./protocol";
import { getSettings, onSettingsChanged } from "../settings";
import type { DfpSettings, ModuleId } from "../settings-schema";
import { MODULE_IDS } from "../settings-schema";
import { STRIKES_KEY, STRIKE_DETAILS_KEY, strikeCounts, type StrikeWrite, type StrikeWriteResult } from "../strike-writer";

const DIAG_KEY = "diagnostics";

export interface StrikeDetail {
  at: number;
  ms: number;
  version: string;
  windowMs?: number;
}
export type StrikeDetails = Partial<Record<ModuleId, StrikeDetail>>;

/** Firefox falls back to storage.local, which outlives the tab, so that entry expires. */
const DIAG_LOCAL_TTL_MS = 10 * 60_000;

/** Always via the worker's cross-tab queue: a local read-modify-write loses updates. */
async function writeStrikes(message: StrikeWrite): Promise<Partial<Record<ModuleId, number>>> {
  const result = await chrome.runtime.sendMessage(message) as StrikeWriteResult | undefined;
  if (!result || result.ok !== true) throw new Error(result?.error || "Couldn't save performance history.");
  return strikeCounts(result.strikes);
}

export interface IsolatedBridgeHandlers {
  onDiagnostics?: (d: Diagnostics) => void;
}

/** Capped because the page can post MAIN_READY too. */
export const MAX_OFFERS = 3;

/** The ISOLATED half of the bridge, the only side with chrome.* access. Input is untrusted. */
export class IsolatedBridge {
  /** Our end of each channel offered. MAIN keeps the first port it gets and closes the rest. */
  private readonly ports: MessagePort[] = [];
  private readonly nonce = crypto.randomUUID();
  /** True once MAIN sends a valid request, the only sign it took a port. */
  private connected = false;

  constructor(private readonly handlers: IsolatedBridgeHandlers = {}) {
    window.addEventListener("message", (event) => {
      if (event.source !== window) return;
      if (event.origin !== window.location.origin) return;
      // MAIN announces itself on load; offer again in case it missed the first offer.
      if (isMainReady(event.data)) this.offer();
    });

    // Offer now in case MAIN is already listening.
    this.offer();

    onSettingsChanged((settings) => this.push({ t: "settings:changed", settings }));
  }

  private offer(): void {
    // A port can be transferred only once, so each offer is a new channel.
    if (this.connected || this.ports.length >= MAX_OFFERS) return;
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = (event) => this.onRequest(event, port1);
    port1.start();
    this.ports.push(port1);
    window.postMessage({ type: HANDSHAKE_TYPE, nonce: this.nonce }, window.location.origin, [port2]);
  }

  /** To every offered port; only the one MAIN kept is open at the other end. */
  private push(message: Push): void {
    for (const port of this.ports) port.postMessage(message);
  }

  /** Asks MAIN to route in-app. On false, the caller should do a full page load. */
  route(href: string): boolean {
    if (!this.connected || !isRoutePath(href)) return false;
    this.push({ t: "nav:route", href });
    return true;
  }

  private onRequest(event: MessageEvent, port: MessagePort): void {
    const req: unknown = event.data;
    if (!isRequest(req)) return;
    this.connected = true;
    void this.handle(req, port);
  }

  /** Replies on the port the request came in on. */
  private async handle(req: Request, port: MessagePort): Promise<void> {
    const reply = (res: Response) => port.postMessage(res);
    try {
      switch (req.t) {
        case "settings:get": {
          const settings: DfpSettings = await getSettings();
          reply({ id: req.id, ok: true, data: settings });
          return;
        }
        case "strikes:get": {
          reply({ id: req.id, ok: true, data: await readStrikes() });
          return;
        }
        case "strikes:bump": {
          const strikes = await writeStrikes({ type: "dfp:strikes", action: "bump", module: req.module, ms: req.ms, windowMs: req.windowMs });
          reply({ id: req.id, ok: true, data: strikes });
          return;
        }
        case "strikes:clear": {
          const strikes = await writeStrikes({ type: "dfp:strikes", action: "clear", module: req.module });
          reply({ id: req.id, ok: true, data: strikes });
          return;
        }
        case "diag:push": {
          // Handler first, so a storage failure can't stop it.
          this.handlers.onDiagnostics?.(req.diagnostics);
          await storeDiagnostics(req.diagnostics);
          reply({ id: req.id, ok: true, data: null });
          return;
        }
      }
    } catch (err) {
      reply({
        id: req.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

export async function readStrikes(): Promise<Partial<Record<ModuleId, number>>> {
  try {
    const stored = await chrome.storage.local.get(STRIKES_KEY);
    return strikeCounts(stored[STRIKES_KEY]);
  } catch {
    return {};
  }
}

export async function readStrikeDetails(): Promise<StrikeDetails> {
  try {
    const stored = await chrome.storage.local.get(STRIKE_DETAILS_KEY);
    const raw = stored[STRIKE_DETAILS_KEY];
    const out: StrikeDetails = {};
    if (!raw || typeof raw !== "object") return out;
    for (const id of MODULE_IDS) {
      const v = (raw as Record<string, unknown>)[id] as Partial<StrikeDetail> | undefined;
      if (!v || typeof v !== "object" || typeof v.at !== "number" || !Number.isFinite(v.at) || v.at <= 0 || v.at > Date.now() ||
          typeof v.ms !== "number" || !Number.isFinite(v.ms) || v.ms < 0 || typeof v.version !== "string" || v.version.length > 40) continue;
      out[id] = { at: v.at, ms: v.ms, version: v.version,
        ...(typeof v.windowMs === "number" && Number.isFinite(v.windowMs) && v.windowMs > 0 ? { windowMs: v.windowMs } : {}) };
    }
    return out;
  } catch { return {}; }
}

/** storage.session when reachable, else a timestamped storage.local entry. Never throws. */
async function storeDiagnostics(diagnostics: Diagnostics): Promise<void> {
  try {
    await chrome.storage.session.set({ [DIAG_KEY]: diagnostics });
    return;
  } catch {
    // Fall through to local.
  }
  try {
    await chrome.storage.local.set({ [DIAG_KEY]: { at: Date.now(), diagnostics } });
  } catch {
    // Neither area is reachable; the handler already has the push.
  }
}

/** Session first, then the timestamped local copy, which is all Firefox writes. */
export async function readDiagnostics(): Promise<Diagnostics | null> {
  try {
    const stored = await chrome.storage.session.get(DIAG_KEY);
    const fromSession = stored[DIAG_KEY];
    if (isDiagnostics(fromSession)) return fromSession;
  } catch {
    // Not reachable from here; try local.
  }
  try {
    const stored = await chrome.storage.local.get(DIAG_KEY);
    const entry = stored[DIAG_KEY] as { at?: unknown; diagnostics?: unknown } | undefined;
    if (
      entry &&
      typeof entry.at === "number" &&
      Date.now() - entry.at <= DIAG_LOCAL_TTL_MS &&
      isDiagnostics(entry.diagnostics)
    ) {
      return entry.diagnostics;
    }
  } catch {
    // Nothing readable anywhere.
  }
  return null;
}

export async function clearStrikes(module?: ModuleId): Promise<void> {
  await writeStrikes({ type: "dfp:strikes", action: "clear", module });
}
