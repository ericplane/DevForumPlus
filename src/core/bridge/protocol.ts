import type { DfpSettings, ModuleId } from "../settings-schema";
import { MODULE_IDS } from "../settings-schema";
import type { ModuleRecord, ModuleStatus } from "../registry";

// Messages between the MAIN and ISOLATED content scripts.
// Any page script can take the handshake port, so the bridge must carry nothing privileged.

export const HANDSHAKE_TYPE = "__dfp_bridge_offer__";
export const MAIN_READY_TYPE = "__dfp_main_ready__";

export interface HandshakeMessage {
  type: typeof HANDSHAKE_TYPE;
  /** Per-load random value; lets MAIN ignore replayed or stale offers. */
  nonce: string;
}

export interface MainReadyMessage {
  type: typeof MAIN_READY_TYPE;
}

/** Which boot path got the extension in; shown in the popup. */
export type BootRung = "pre-boot" | "post-boot" | "css-only";

export interface Diagnostics {
  rung: BootRung;
  /** Discourse's PLUGIN_API_VERSION, if readable. */
  pluginApiVersion: string | null;
  /** ms from content-script start to a usable plugin API. */
  bootMs: number;
  modules: ModuleRecord[];
  notes: string[];
}

export type Request =
  | { id: number; t: "settings:get" }
  | { id: number; t: "strikes:get" }
  | { id: number; t: "strikes:bump"; module: ModuleId; ms: number; windowMs?: number }
  // Sent when a route ends with the module under budget.
  | { id: number; t: "strikes:clear"; module: ModuleId }
  | { id: number; t: "diag:push"; diagnostics: Diagnostics };

export type Response =
  | { id: number; ok: true; data: unknown }
  | { id: number; ok: false; error: string };

/** Sent without a reply. `nav:route` lets the palette use the forum's in-app router. */
export type Push =
  | { t: "settings:changed"; settings: DfpSettings }
  | { t: "nav:route"; href: string };

export type Inbound = Response | Push;

// ── Validators ──────────────────────────────────────────────────────────────
// Hand-rolled to keep a schema library out of a script that runs on every page.

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null;

const isModuleId = (v: unknown): v is ModuleId =>
  typeof v === "string" && (MODULE_IDS as readonly string[]).includes(v);

// A full record, so a status added in registry.ts won't compile until listed here.
const MODULE_STATUS: Record<ModuleStatus, true> = {
  installed: true,
  "disabled-by-user": true,
  "auto-disabled": true,
  failed: true,
  unavailable: true,
};

const isModuleStatus = (v: unknown): v is ModuleStatus =>
  typeof v === "string" && Object.hasOwn(MODULE_STATUS, v);

export function isHandshake(v: unknown): v is HandshakeMessage {
  return isObj(v) && v["type"] === HANDSHAKE_TYPE && typeof v["nonce"] === "string";
}

export function isMainReady(v: unknown): v is MainReadyMessage {
  return isObj(v) && v["type"] === MAIN_READY_TYPE;
}

/** Checks requests on the ISOLATED side. A `Request` variant missing here is silently dropped. */
export function isRequest(v: unknown): v is Request {
  if (!isObj(v) || typeof v["id"] !== "number") return false;
  switch (v["t"]) {
    case "settings:get":
    case "strikes:get":
      return true;
    case "strikes:bump":
      return isModuleId(v["module"]) && typeof v["ms"] === "number" && Number.isFinite(v["ms"]) && v["ms"] >= 0 &&
        (v["windowMs"] === undefined || (typeof v["windowMs"] === "number" && Number.isFinite(v["windowMs"]) && v["windowMs"] > 0));
    case "strikes:clear":
      return isModuleId(v["module"]);
    case "diag:push":
      return isDiagnostics(v["diagnostics"]);
    default:
      return false;
  }
}

/** Checks every field the popup and overlay read. */
function isModuleRecord(v: unknown): v is ModuleRecord {
  return (
    isObj(v) &&
    isModuleId(v["id"]) &&
    isModuleStatus(v["status"]) &&
    typeof v["installMs"] === "number" &&
    typeof v["workMs"] === "number" &&
    typeof v["budgetMs"] === "number" &&
    typeof v["strikes"] === "number" &&
    (v["budgetWindowMs"] === undefined || (typeof v["budgetWindowMs"] === "number" && Number.isFinite(v["budgetWindowMs"]) && v["budgetWindowMs"] > 0)) &&
    (v["budgetWorkMs"] === undefined || (typeof v["budgetWorkMs"] === "number" && Number.isFinite(v["budgetWorkMs"]) && v["budgetWorkMs"] >= 0)) &&
    (v["error"] === undefined || typeof v["error"] === "string")
  );
}

// Also checks diagnostics read back from storage, which an older build may have written.
export function isDiagnostics(v: unknown): v is Diagnostics {
  if (!isObj(v)) return false;
  const rungOk =
    v["rung"] === "pre-boot" || v["rung"] === "post-boot" || v["rung"] === "css-only";
  return (
    rungOk &&
    (v["pluginApiVersion"] === null || typeof v["pluginApiVersion"] === "string") &&
    typeof v["bootMs"] === "number" &&
    Array.isArray(v["modules"]) &&
    v["modules"].every(isModuleRecord) &&
    Array.isArray(v["notes"]) &&
    v["notes"].every((n) => typeof n === "string")
  );
}

const PLACEHOLDER_ORIGIN = "https://dfp.invalid";

/** C0 controls, space and DEL: the characters a URL parser strips or trims. */
function hasControlOrSpace(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c <= 0x20 || c === 0x7f) return true;
  }
  return false;
}

// A same-origin path only. Both ends check it, since a page script can post to MAIN too.
// `//host` and `/\host` leave the origin, and the parser strips tabs and newlines first.
export function isRoutePath(v: unknown): v is string {
  if (typeof v !== "string" || v.length === 0 || v.length > 2048) return false;
  if (!/^\/(?![/\\])/.test(v) || hasControlOrSpace(v)) return false;
  try {
    return new URL(v, PLACEHOLDER_ORIGIN).origin === PLACEHOLDER_ORIGIN;
  } catch {
    return false;
  }
}

export function isInbound(v: unknown): v is Inbound {
  if (!isObj(v)) return false;
  if (typeof v["id"] === "number") return typeof v["ok"] === "boolean";
  switch (v["t"]) {
    case "settings:changed":
      return isObj(v["settings"]);
    case "nav:route":
      return isRoutePath(v["href"]);
    default:
      return false;
  }
}
