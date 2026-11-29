// Every DFP setting, its default and its validation.
// A setting that affects first paint must also go in the boot snapshot (boot-snapshot.ts).

export const THEMES = ["auto", "dark", "dim", "black", "light", "roblox", "off"] as const;
export type Theme = (typeof THEMES)[number];

export const DENSITIES = ["comfortable", "compact", "spacious"] as const;
export type Density = (typeof DENSITIES)[number];

export const MOTIONS = ["full", "reduced", "off"] as const;
export type Motion = (typeof MOTIONS)[number];

export const RADII = ["sharp", "soft", "round"] as const;
export type Radius = (typeof RADII)[number];

export const WIDTHS = ["narrow", "default", "wide", "full"] as const;
export type Width = (typeof WIDTHS)[number];

/** Tooltip per width; the px values must match --dfp-content-base in tokens.css. */
export const WIDTH_NOTE: Record<Width, string> = {
  narrow: "860px",
  default: "1100px",
  wide: "1400px",
  full: "Edge to edge. Pin post has no margin to borrow at this width.",
};

/** What "/" renders; `classic` is the forum's own page. Wording is in homepage.ts. */
export const HOMEPAGES = ["classic", "compact", "feed", "hub"] as const;
export type Homepage = (typeof HOMEPAGES)[number];

/** Hub sections in default order. These ids are stored; wording is in homepage.ts. */
export const HUB_SECTIONS = ["announcements", "continue", "trending", "browse"] as const;
export type HubSectionId = (typeof HUB_SECTIONS)[number];
export interface HubSection {
  readonly id: HubSectionId;
  readonly visible: boolean;
}

/** A ceiling against corrupt values, well under sync storage's 8KB per item. */
export const MAX_HOME_CATEGORIES = 64;

/** The Text control's sizes, as type-scale multipliers; normalizeSettings clamps to the ends. */
export const FONT_SCALES = { S: 0.9, M: 1, L: 1.1, XL: 1.25 } as const;
export type FontScaleLabel = keyof typeof FONT_SCALES;
/** Display order. */
export const FONT_SCALE_LABELS = ["S", "M", "L", "XL"] as const satisfies readonly FontScaleLabel[];

/** The step nearest a stored scale, so one button is always lit; ties go to the smaller. */
export function fontScaleLabel(scale: number): FontScaleLabel {
  let best: FontScaleLabel = "M";
  let gap = Infinity;
  for (const label of FONT_SCALE_LABELS) {
    const d = Math.abs(FONT_SCALES[label] - scale);
    if (d < gap) {
      gap = d;
      best = label;
    }
  }
  return best;
}

/** Every JS feature has an id, so the user or the registry can switch it off. */
export const MODULE_IDS = [
  "topic-list-signals",
  "topic-excerpts",
  "chart-theme",
  "profile-info",
  "prefetch",
  "warm-cache",
  "code-intel",
  "code-chrome",
  "stale-answer",
  "category-gate",
  "thread-view",
  "op-pin",
  "original-post",
  "quiet-replies",
  "timeline-marks",
  "post-numbers",
  "asset-preview",
  "topic-preview",
  "docs-links",
  "profile-groups",
  "card-groups",
  "post-groups",
  "facepile",
  "search-signals",
  "search-results",
  "bookmark-collections",
  "composer",
  "command-palette",
  "recent-topics",
  "home-categories",
] as const;
export type ModuleId = (typeof MODULE_IDS)[number];

/** Modules that ship off; used only when settings.modules has no key for the id. */
export const DEFAULT_OFF: ReadonlySet<ModuleId> = new Set<ModuleId>(["topic-excerpts"]);

export const COMPOSER_FEATURES = [
  "duplicateSuggestions",
  "localDraftBackup",
  "autoFenceLuau",
  "pasteAsWritten",
  "toolbarHelpers",
] as const;
export type ComposerFeature = (typeof COMPOSER_FEATURES)[number];
export type ComposerSettings = Record<ComposerFeature, boolean>;

/** All on; `pasteAsWritten` keeps pastes as they were before a forum upgrade changed them. */
export const DEFAULT_COMPOSER_SETTINGS: ComposerSettings = {
  duplicateSuggestions: true,
  localDraftBackup: true,
  autoFenceLuau: true,
  pasteAsWritten: true,
  toolbarHelpers: true,
};

export interface DfpSettings {
  schemaVersion: number;
  /** Master switch. When false, DFP stamps nothing and installs nothing. */
  enabled: boolean;
  theme: Theme;
  density: Density;
  motion: Motion;
  radius: Radius;
  width: Width;
  /** Multiplier on the base type scale. Clamped to [FONT_SCALES.S, FONT_SCALES.XL]. */
  fontScale: number;
  /** Per-module enable flags. Missing key means enabled, unless the id is in DEFAULT_OFF. */
  modules: Partial<Record<ModuleId, boolean>>;
  /** Independent choices within the existing composer master switch. */
  composer: ComposerSettings;
  /** Opt-in rulesets in public/rules/. Never block consent or age-verification scripts. */
  trimNetwork: Partial<Record<TrimRuleset, boolean>>;
  homepage: Homepage;
  /** Top-level category ids in the reader's order; unlisted ones follow in the forum's order. */
  homeCategoryOrder: readonly number[];
  /** Hidden from the homepage only; their own pages are untouched. */
  homeHiddenCategories: readonly number[];
  /** Every Hub section exactly once, in the reader's order, each shown or not. */
  homeHubSections: readonly HubSection[];
  /** Feed shows each topic's two-line excerpt. */
  homeFeedExcerpts: boolean;
  /** The Feed's last category filter, or null for all categories. */
  homeFeedFilter: number | null;
  /** Compact lists each category's subcategories under its description. */
  homeCompactSubcategories: boolean;
}

/** Ruleset ids must match the `id` fields in the manifest's rule_resources. */
export const TRIM_RULESETS = ["lite-footer"] as const;
export type TrimRuleset = (typeof TRIM_RULESETS)[number];

export const SCHEMA_VERSION = 1;

export const DEFAULT_SETTINGS: DfpSettings = {
  schemaVersion: SCHEMA_VERSION,
  enabled: true,
  theme: "dark",
  density: "comfortable",
  motion: "full",
  radius: "soft",
  width: "default",
  fontScale: 1,
  modules: {},
  composer: { ...DEFAULT_COMPOSER_SETTINGS },
  trimNetwork: {},
  homepage: "classic",
  homeCategoryOrder: [],
  homeHiddenCategories: [],
  homeHubSections: HUB_SECTIONS.map((id) => ({ id, visible: true })),
  homeFeedExcerpts: true,
  homeFeedFilter: null,
  homeCompactSubcategories: true,
};

const oneOf = <T extends readonly string[]>(
  allowed: T,
  value: unknown,
  fallback: T[number],
): T[number] => (allowed.includes(value as string) ? (value as T[number]) : fallback);

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

const asRecord = (raw: unknown): Record<string, unknown> =>
  (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;

function booleanMap<K extends string>(raw: unknown, keys: readonly K[], defaults: Record<K, boolean>): Record<K, boolean>;
function booleanMap<K extends string>(raw: unknown, keys: readonly K[]): Partial<Record<K, boolean>>;
/** Copy known booleans only; supplied defaults survive missing or invalid values. */
function booleanMap<K extends string>(
  raw: unknown,
  keys: readonly K[],
  defaults: Partial<Record<K, boolean>> = {},
): Partial<Record<K, boolean>> {
  const source = asRecord(raw);
  const result = { ...defaults };
  for (const key of keys) {
    const value = source[key];
    if (typeof value === "boolean") result[key] = value;
  }
  return result;
}

/** Discourse category ids are positive integers. */
export const isCategoryId = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0;

/** Valid category ids, first occurrence kept, at most MAX_HOME_CATEGORIES. */
function categoryIds(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const out = new Set<number>();
  for (const v of raw) {
    if (out.size >= MAX_HOME_CATEGORIES) break;
    if (isCategoryId(v)) out.add(v);
  }
  return [...out];
}

/** Each known section once: unknown ids dropped, missing ones appended and shown. */
function hubSections(raw: unknown): HubSection[] {
  const out: HubSection[] = [];
  const seen = new Set<string>();
  if (Array.isArray(raw)) {
    for (const v of raw) {
      const r = asRecord(v);
      const id = r["id"];
      if (!(HUB_SECTIONS as readonly unknown[]).includes(id) || seen.has(id as string)) continue;
      seen.add(id as string);
      out.push({ id: id as HubSectionId, visible: typeof r["visible"] === "boolean" ? r["visible"] : true });
    }
  }
  for (const id of HUB_SECTIONS) if (!seen.has(id)) out.push({ id, visible: true });
  return out;
}

const bool = (v: unknown, fallback: boolean): boolean => (typeof v === "boolean" ? v : fallback);

/** Coerces stored data into valid settings, falling back to defaults; never throws. */
export function normalizeSettings(raw: unknown): DfpSettings {
  const r = asRecord(raw);

  return {
    schemaVersion: SCHEMA_VERSION,
    enabled: typeof r["enabled"] === "boolean" ? r["enabled"] : DEFAULT_SETTINGS.enabled,
    theme: oneOf(THEMES, r["theme"], DEFAULT_SETTINGS.theme),
    density: oneOf(DENSITIES, r["density"], DEFAULT_SETTINGS.density),
    motion: oneOf(MOTIONS, r["motion"], DEFAULT_SETTINGS.motion),
    radius: oneOf(RADII, r["radius"], DEFAULT_SETTINGS.radius),
    width: oneOf(WIDTHS, r["width"], DEFAULT_SETTINGS.width),
    fontScale:
      typeof r["fontScale"] === "number" && Number.isFinite(r["fontScale"])
        ? clamp(r["fontScale"], FONT_SCALES.S, FONT_SCALES.XL)
        : DEFAULT_SETTINGS.fontScale,
    modules: booleanMap(r["modules"], MODULE_IDS),
    composer: booleanMap(r["composer"], COMPOSER_FEATURES, DEFAULT_COMPOSER_SETTINGS),
    trimNetwork: booleanMap(r["trimNetwork"], TRIM_RULESETS),
    homepage: oneOf(HOMEPAGES, r["homepage"], DEFAULT_SETTINGS.homepage),
    homeCategoryOrder: categoryIds(r["homeCategoryOrder"]),
    homeHiddenCategories: categoryIds(r["homeHiddenCategories"]),
    homeHubSections: hubSections(r["homeHubSections"]),
    homeFeedExcerpts: bool(r["homeFeedExcerpts"], DEFAULT_SETTINGS.homeFeedExcerpts),
    homeFeedFilter: isCategoryId(r["homeFeedFilter"]) ? r["homeFeedFilter"] : null,
    homeCompactSubcategories: bool(r["homeCompactSubcategories"], DEFAULT_SETTINGS.homeCompactSubcategories),
  };
}

/** The one check for a module flag, so DEFAULT_OFF applies everywhere. */
export function isModuleEnabled(settings: DfpSettings, id: ModuleId): boolean {
  const v = settings.modules[id];
  return v === undefined ? !DEFAULT_OFF.has(id) : v;
}
