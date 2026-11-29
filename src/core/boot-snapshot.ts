import {
  DEFAULT_SETTINGS,
  normalizeSettings,
  type DfpSettings,
} from "./settings-schema";

// chrome.storage is async, so paint settings are mirrored to the page's sync localStorage
// for document_start. chrome.storage.sync stays the source of truth.

const KEY = "dfp:boot";

/** Only the fields that change what the first frame looks like. */
type Snapshot = Pick<
  DfpSettings,
  "enabled" | "theme" | "density" | "motion" | "radius" | "width" | "fontScale" | "homepage" | "homeCompactSubcategories"
>;

export function readBootSnapshot(): DfpSettings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return DEFAULT_SETTINGS;
    return normalizeSettings(JSON.parse(raw));
  } catch {
    // Blocked storage or bad JSON is non-fatal.
    return DEFAULT_SETTINGS;
  }
}

export function writeBootSnapshot(settings: DfpSettings): void {
  const snap: Snapshot = {
    enabled: settings.enabled,
    theme: settings.theme,
    density: settings.density,
    motion: settings.motion,
    radius: settings.radius,
    width: settings.width,
    fontScale: settings.fontScale,
    homepage: settings.homepage,
    homeCompactSubcategories: settings.homeCompactSubcategories,
  };
  try {
    localStorage.setItem(KEY, JSON.stringify(snap));
  } catch {
    // Never let a storage failure break the page.
  }
}
