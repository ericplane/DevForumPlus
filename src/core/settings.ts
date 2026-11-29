import {
  DEFAULT_SETTINGS,
  normalizeSettings,
  type DfpSettings,
} from "./settings-schema";

const AREA = "sync";
const KEY = "settings";

/** Settings roam in storage.sync, which allows only 8KB per item and ~100KB total. */
export async function getSettings(): Promise<DfpSettings> {
  try {
    const stored = await chrome.storage[AREA].get(KEY);
    return normalizeSettings(stored[KEY]);
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export type SettingsPatch = Omit<Partial<DfpSettings>, "composer"> & {
  composer?: Partial<DfpSettings["composer"]>;
};

/** Queues writes so quick changes don't overwrite each other. */
let writes: Promise<unknown> = Promise.resolve();
function writeSettings(make: () => Promise<DfpSettings>): Promise<DfpSettings> {
  const next = writes.then(make);
  writes = next.catch(() => undefined);
  return next;
}

export function setSettings(patch: SettingsPatch): Promise<DfpSettings> {
  return writeSettings(async () => {
    const current = await getSettings();
    const next = normalizeSettings({
      ...current,
      ...patch,
      modules: { ...current.modules, ...patch.modules },
      composer: { ...current.composer, ...patch.composer },
      trimNetwork: { ...current.trimNetwork, ...patch.trimNetwork },
    });
    await chrome.storage[AREA].set({ [KEY]: next });
    return next;
  });
}

export function resetSettings(): Promise<DfpSettings> {
  return writeSettings(async () => {
    await chrome.storage[AREA].set({ [KEY]: DEFAULT_SETTINGS });
    return DEFAULT_SETTINGS;
  });
}

/** Fires on changes from any page, tab or device; returns an unsubscribe function. */
export function onSettingsChanged(fn: (settings: DfpSettings) => void): () => void {
  const listener = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string,
  ) => {
    if (areaName !== AREA) return;
    const change = changes[KEY];
    if (!change) return;
    fn(normalizeSettings(change.newValue));
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}
