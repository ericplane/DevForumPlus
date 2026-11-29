import {
  DEFAULT_OFF,
  DEFAULT_SETTINGS,
  COMPOSER_FEATURES,
  MODULE_IDS,
  THEMES,
  isModuleEnabled,
  normalizeSettings,
} from "../../src/core/settings-schema";
import { getSettings, resetSettings, setSettings } from "../../src/core/settings";

/** The module-flag reading every surface shares through isModuleEnabled.
 * For a DEFAULT_OFF id an absent key means off; for any other id it means on. */

let pass = 0;
let fail = 0;
const check = (ok: boolean, label: string) => {
  ok ? pass++ : fail++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${label}`);
};
const eq = (got: unknown, want: unknown, label: string) =>
  check(got === want, `${label}  →  ${JSON.stringify(got)}`);

console.log("── DEFAULT_OFF names real ids ────────────────────────────────────");
check(DEFAULT_OFF.size > 0, "at least one module ships off (topic-excerpts)");
check(
  [...DEFAULT_OFF].every((id) => (MODULE_IDS as readonly string[]).includes(id)),
  "every DEFAULT_OFF id is in MODULE_IDS",
);
check(DEFAULT_OFF.has("topic-excerpts"), "topic-excerpts is off by default");
check(!DEFAULT_OFF.has("command-palette"), "command-palette is on by default");

console.log("── an absent key ─────────────────────────────────────────────────");
const fresh = normalizeSettings({});
eq(Object.keys(fresh.modules).length, 0, "normalizeSettings({}) records no exceptions");
eq(isModuleEnabled(fresh, "topic-excerpts"), false, "absent + DEFAULT_OFF → off");
eq(isModuleEnabled(fresh, "topic-list-signals"), true, "absent + not listed → on");
eq(isModuleEnabled(DEFAULT_SETTINGS, "topic-excerpts"), false, "DEFAULT_SETTINGS agrees");

console.log("── a stored value wins either way ────────────────────────────────");
const onExplicit = normalizeSettings({ modules: { "topic-excerpts": true } });
eq(isModuleEnabled(onExplicit, "topic-excerpts"), true, "stored true overrides DEFAULT_OFF");
const offExplicit = normalizeSettings({ modules: { "topic-list-signals": false } });
eq(isModuleEnabled(offExplicit, "topic-list-signals"), false, "stored false switches a default-on off");
const junk = normalizeSettings({ modules: { "topic-excerpts": "yes" } });
eq(isModuleEnabled(junk, "topic-excerpts"), false, "a non-boolean is dropped, so the default applies");

console.log("── this wave's ids are in the schema ─────────────────────────────");
for (const id of [
  "topic-excerpts",
  "timeline-marks",
  "post-numbers",
  "composer",
  "command-palette",
  "recent-topics",
  "original-post",
]) {
  check((MODULE_IDS as readonly string[]).includes(id), `MODULE_IDS has "${id}"`);
}
eq(new Set(MODULE_IDS).size, MODULE_IDS.length, "no duplicate id");

console.log("── themes ────────────────────────────────────────────────────────");
// THEMES renders in order with `off` last, so new themes go before it.
eq(THEMES.indexOf("roblox"), THEMES.indexOf("light") + 1, "roblox sits after light");
eq(THEMES[THEMES.length - 1], "off", "off is still last");
const roblox = normalizeSettings({ theme: "roblox" });
eq(roblox.theme, "roblox", "a stored roblox theme survives normalization");
eq(normalizeSettings(roblox).theme, "roblox", "and survives it again, as a re-read does");
// The id is lowercase; "Roblox" is only how a label would spell it.
eq(normalizeSettings({ theme: "Roblox" }).theme, DEFAULT_SETTINGS.theme, "a label-cased theme falls back to the default");
eq(normalizeSettings({ theme: "creator-hub" }).theme, DEFAULT_SETTINGS.theme, "an unknown theme falls back to the default");
eq(normalizeSettings({ theme: 3 }).theme, DEFAULT_SETTINGS.theme, "a non-string theme falls back to the default");

console.log("── composer choices preserve existing defaults ──────────────────");
for (const feature of COMPOSER_FEATURES) {
  eq(fresh.composer[feature], true, `${feature} remains on for an older install`);
}
const custom = normalizeSettings({ composer: { autoFenceLuau: false, localDraftBackup: false, duplicateSuggestions: "yes", surprise: true } });
eq(custom.composer.autoFenceLuau, false, "paste formatting can be disabled independently");
eq(custom.composer.localDraftBackup, false, "draft backup can be disabled independently");
eq(custom.composer.duplicateSuggestions, true, "invalid choices use the existing default");
eq(custom.composer.toolbarHelpers, true, "missing choices use the existing default");
check(!("surprise" in custom.composer), "unknown composer choices are dropped");
for (const malformed of [null, false, "off", 2]) {
  check(COMPOSER_FEATURES.every((feature) => normalizeSettings({ composer: malformed }).composer[feature]), "malformed composer settings use safe defaults");
  const sparse = normalizeSettings({ modules: malformed, trimNetwork: malformed });
  eq(Object.keys(sparse.modules).length, 0, "malformed module settings remain an empty exception map");
  eq(Object.keys(sparse.trimNetwork).length, 0, "malformed network settings remain an empty exception map");
}
const trimmed = normalizeSettings({ trimNetwork: { "lite-footer": false, unknown: true }, modules: { prefetch: 0, composer: false } });
eq(trimmed.trimNetwork["lite-footer"], false, "known network booleans survive normalization");
eq(Object.keys(trimmed.trimNetwork).length, 1, "unknown network settings are dropped");
eq(trimmed.modules.prefetch, undefined, "invalid module booleans remain absent");
eq(trimmed.modules.composer, false, "explicit module false survives normalization");
custom.composer.toolbarHelpers = false;
eq(normalizeSettings({}).composer.toolbarHelpers, true, "normalization does not share a mutable default object");

console.log("── saving independent choices ───────────────────────────────────");
let stored: unknown = { composer: { autoFenceLuau: false }, modules: { prefetch: false } };
let rejectWrite = false;
(globalThis as any).chrome = { storage: { sync: {
  async get() { await Promise.resolve(); return { settings: stored }; },
  async set(value: { settings: unknown }) {
    await Promise.resolve();
    if (rejectWrite) { rejectWrite = false; throw new Error("storage unavailable"); }
    stored = structuredClone(value.settings);
  },
} } };
await Promise.all([
  setSettings({ composer: { duplicateSuggestions: false } }),
  setSettings({ composer: { localDraftBackup: false } }),
  setSettings({ modules: { composer: false } }),
  setSettings({ theme: "light" }),
]);
const combined = await getSettings();
eq(combined.composer.autoFenceLuau, false, "a partial update preserves another saved choice");
eq(combined.composer.duplicateSuggestions, false, "first rapid choice is saved");
eq(combined.composer.localDraftBackup, false, "second rapid choice is saved");
eq(combined.composer.toolbarHelpers, true, "untouched helper keeps its default");
eq(combined.modules.prefetch, false, "a module update preserves another disabled feature");
eq(combined.modules.composer, false, "the composer master switch is still independent");
eq(combined.theme, "light", "appearance updates preserve nested settings");
rejectWrite = true;
await setSettings({ theme: "black" }).catch(() => {});
eq((await setSettings({ density: "compact" })).density, "compact", "a failed save does not block future changes");
await Promise.all([setSettings({ composer: { toolbarHelpers: false } }), resetSettings()]);
check(COMPOSER_FEATURES.every((feature) => (stored as typeof DEFAULT_SETTINGS).composer[feature]), "reset runs after pending changes and restores composer defaults");

console.log(`\n${fail === 0 ? "ALL PASS" : "FAILURES"}: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
