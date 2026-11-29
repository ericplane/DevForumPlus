// Builds theme colours in OKLCH from a neutral ramp and seed hues, and asserts contrast.
// Emits hex, not oklch(), so the contrast checked here is what ships. Run: npm run tokens

import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// ── Colour science ──────────────────────────────────────────────────────────
// sRGB ↔ OKLab, after Björn Ottosson.

type RGB = { r: number; g: number; b: number };
type OKLCH = { l: number; c: number; h: number };

const cbrt = Math.cbrt;

function srgbToLinear(x: number): number {
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}

function linearToSrgb(x: number): number {
  return x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
}

function linearRgbToOklab(r: number, g: number, b: number): { L: number; a: number; bb: number } {
  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;
  const l_ = cbrt(l);
  const m_ = cbrt(m);
  const s_ = cbrt(s);
  return {
    L: 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_,
    a: 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_,
    bb: 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_,
  };
}

function oklabToLinearRgb(L: number, a: number, b: number): RGB {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;
  return {
    r: 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    g: -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    b: -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  };
}

const inGamut = ({ r, g, b }: RGB, eps = 1e-4) =>
  r >= -eps && r <= 1 + eps && g >= -eps && g <= 1 + eps && b >= -eps && b <= 1 + eps;

/** OKLCH to sRGB, lowering chroma until it fits, which keeps hue (clipping shifts it). */
function oklchToRgb({ l, c, h }: OKLCH): RGB {
  const hr = (h * Math.PI) / 180;
  const at = (chroma: number) =>
    oklabToLinearRgb(l, chroma * Math.cos(hr), chroma * Math.sin(hr));

  let lin = at(c);
  if (!inGamut(lin)) {
    let lo = 0;
    let hi = c;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (inGamut(at(mid))) lo = mid;
      else hi = mid;
    }
    lin = at(lo);
  }
  return {
    r: clamp01(linearToSrgb(lin.r)),
    g: clamp01(linearToSrgb(lin.g)),
    b: clamp01(linearToSrgb(lin.b)),
  };
}

function hexToOklch(hex: string): OKLCH {
  const n = hex.replace("#", "");
  const r = srgbToLinear(parseInt(n.slice(0, 2), 16) / 255);
  const g = srgbToLinear(parseInt(n.slice(2, 4), 16) / 255);
  const b = srgbToLinear(parseInt(n.slice(4, 6), 16) / 255);
  const { L, a, bb } = linearRgbToOklab(r, g, b);
  return {
    l: L,
    c: Math.hypot(a, bb),
    h: ((Math.atan2(bb, a) * 180) / Math.PI + 360) % 360,
  };
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const toHex = ({ r, g, b }: RGB) =>
  "#" +
  [r, g, b]
    .map((v) =>
      Math.round(v * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("");

const oklch = (l: number, c: number, h: number) => toHex(oklchToRgb({ l, c, h }));

/** WCAG 2.1 relative luminance. */
function luminance(hex: string): number {
  const n = hex.replace("#", "");
  const r = srgbToLinear(parseInt(n.slice(0, 2), 16) / 255);
  const g = srgbToLinear(parseInt(n.slice(2, 4), 16) / 255);
  const b = srgbToLinear(parseInt(n.slice(4, 6), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// OKLab distance, for highlights: they differ in chroma, which a contrast ratio misses.
// For scale, 0.07 is a faint tint and 0.15 a highlighter pen on paper.
function perceptualDistance(a: string, b: string): number {
  const x = hexToOklch(a);
  const y = hexToOklch(b);
  const toLab = ({ l, c, h }: OKLCH) => {
    const r = (h * Math.PI) / 180;
    return { L: l, a: c * Math.cos(r), b: c * Math.sin(r) };
  };
  const p = toLab(x);
  const q = toLab(y);
  return Math.hypot(p.L - q.L, p.a - q.a, p.b - q.b);
}

function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/** Deuteranopia simulation (Viénot, Brettel & Mollon 1999), applied in linear RGB. */
function deuteranope(hex: string): string {
  const n = hex.replace("#", "");
  const r = srgbToLinear(parseInt(n.slice(0, 2), 16) / 255);
  const g = srgbToLinear(parseInt(n.slice(2, 4), 16) / 255);
  const b = srgbToLinear(parseInt(n.slice(4, 6), 16) / 255);
  // Linear RGB → LMS (Viénot's fit to the Smith–Pokorny fundamentals).
  const L = 17.8824 * r + 43.5161 * g + 4.11935 * b;
  const M = 3.45565 * r + 27.1554 * g + 3.86714 * b;
  const S = 0.0299566 * r + 0.184309 * g + 1.46709 * b;
  // The deuteranope's M response is not measured but inferred from L and S.
  const m = 0.494207 * L + 1.24827 * S;
  return toHex({
    r: clamp01(linearToSrgb(clamp01(0.080944 * L - 0.130504 * m + 0.116721 * S))),
    g: clamp01(linearToSrgb(clamp01(-0.0102485 * L + 0.0540194 * m - 0.113615 * S))),
    b: clamp01(linearToSrgb(clamp01(-0.000365294 * L - 0.00412163 * m + 0.693513 * S))),
  });
}

/** Perceptual distance as a deuteranope sees it. */
const deutanDistance = (a: string, b: string): number =>
  perceptualDistance(deuteranope(a), deuteranope(b));

// ── Theme declarations ──────────────────────────────────────────────────────

interface Seeds {
  accent: string;
  success: string;
  warning: string;
  danger: string;
  solved: string;
  staff: string;
  deprecated: string;
}

// Only hue and chroma are used; themes set lightness. accent and danger match the forum.
// staff is not blue so a staff marker does not read as a link.
const SEEDS: Seeds = {
  accent: "#2bb1ff",
  success: "#3ddc84",
  warning: "#ffb020",
  danger: "#f4645d",
  solved: "#3ddc84",
  staff: "#b47cff",
  deprecated: "#ff8a4c",
};

/** Moves deprecated in lightness to stay 0.13Δ from warning and danger; hue alone can't. */
const DEPRECATED_SHIFT = { hue: -12, lightness: 0.134 };

/** Code colours, kept apart from SEEDS so tokens also differ in lightness. */
interface SyntaxRole {
  name: string;
  /** null takes the theme's neutral hue, so greys stay theme-aware. */
  h: number | null;
  c: number;
  /** Lightness offset in the ramp, the same in every theme because it follows the gamut. */
  dL: number;
  /** How far a recessive role backs off from live code; flips with polarity. */
  mute: number;
}

const SYNTAX: SyntaxRole[] = [
  { name: "kw", h: 286, c: 0.215, dL: -0.124, mute: 0 },
  { name: "builtin", h: 264, c: 0.163, dL: -0.054, mute: 0 },
  { name: "type", h: 210, c: 0.1, dL: -0.04, mute: 0 },
  { name: "str", h: 136, c: 0.137, dL: 0.06, mute: 0 },
  { name: "num", h: 103, c: 0.171, dL: 0.146, mute: 0 },
  { name: "fn", h: 332, c: 0.189, dL: -0.116, mute: 0 },
  { name: "prop", h: 206, c: 0.106, dL: 0.094, mute: 0 },
  { name: "method", h: 88, c: 0.15, dL: -0.058, mute: 0 },
  // Faded, not alarming: the deprecation underline on top carries the alarm.
  { name: "legacy", h: 20, c: 0.086, dL: 0.026, mute: 0.145 },
  { name: "com", h: null, c: 0.027, dL: 0.009, mute: 0.155 },
  // Achromatic on purpose: coloured operators make code hard to read.
  { name: "op", h: null, c: 0, dL: -0.008, mute: 0.045 },
];

interface ThemeSpec {
  id: string;
  mode: "dark" | "light";
  /** Neutral ramp hue/chroma. A little chroma stops greys looking dead. */
  neutral: { h: number; c: number };
  /** Lightness stops for the neutral ramp, 0–1. */
  ramp: {
    bg: number;
    s1: number;
    s2: number;
    s3: number;
    border: number;
    borderStrong: number;
    text: number;
    text2: number;
    text3: number;
  };
  /** Lightness applied to seed hues. */
  chromaL: { solid: number; soft: number; softChroma: number };
  /** SYNTAX ramp base lightness and chroma scale for this theme. */
  code: { base: number; chroma: number };
  /** Hex pins by token name (no --dfp- prefix), for a theme that copies another palette. */
  exact?: Readonly<Record<string, string>>;
  /** Selector override. Defaults to the theme id as a `data-dfp-theme` value. */
  selector?: string;
  /** Wrap the block in this at-rule. */
  media?: string;
}

const THEMES: ThemeSpec[] = [
  {
    id: "dark",
    mode: "dark",
    neutral: { h: 264, c: 0.012 },
    ramp: {
      bg: 0.165,
      s1: 0.203,
      s2: 0.238,
      s3: 0.275,
      border: 0.3,
      borderStrong: 0.385,
      text: 0.965,
      text2: 0.782,
      text3: 0.658,
    },
    chromaL: { solid: 0.735, soft: 0.29, softChroma: 0.055 },
    code: { base: 0.781, chroma: 1.219 },
  },
  {
    id: "dim",
    mode: "dark",
    neutral: { h: 264, c: 0.014 },
    ramp: {
      bg: 0.225,
      s1: 0.258,
      s2: 0.29,
      s3: 0.322,
      border: 0.35,
      borderStrong: 0.43,
      text: 0.93,
      // High enough for 4.5:1 on chip tints over surface-3, which check:harness measures.
      text2: 0.790,
      text3: 0.700,
    },
    // solid is high enough for status pills to reach 4.5:1 in check:harness.
    chromaL: { solid: 0.73, soft: 0.34, softChroma: 0.05 },
    code: { base: 0.804, chroma: 1.148 },
  },
  {
    id: "black",
    mode: "dark",
    neutral: { h: 264, c: 0.006 },
    ramp: {
      bg: 0.02,
      s1: 0.115,
      s2: 0.155,
      s3: 0.195,
      border: 0.235,
      borderStrong: 0.33,
      text: 0.97,
      text2: 0.79,
      text3: 0.635,
    },
    chromaL: { solid: 0.75, soft: 0.235, softChroma: 0.06 },
    code: { base: 0.774, chroma: 1.264 },
  },
  {
    id: "light",
    mode: "light",
    neutral: { h: 264, c: 0.008 },
    ramp: {
      bg: 0.972,
      s1: 1.0,
      s2: 0.978,
      s3: 0.962,
      border: 0.905,
      borderStrong: 0.8,
      text: 0.255,
      text2: 0.425,
      // Dark enough for 4.5:1 on selected-row tints, which check:harness measures.
      text3: 0.490,
    },
    chromaL: { solid: 0.534, soft: 0.945, softChroma: 0.045 },
    code: { base: 0.385, chroma: 1.386 },
  },
  // Roblox: the Creator Hub's Foundation colours, mostly pinned in `exact`.
  {
    id: "roblox",
    mode: "dark",
    // Only a fallback: every step that reads it is pinned.
    neutral: { h: 273, c: 0.011 },
    // Each Foundation step's OKLab lightness.
    ramp: {
      bg: 0.184,
      s1: 0.219,
      s2: 0.252,
      s3: 0.282,
      border: 0.287,
      borderStrong: 0.318,
      text: 0.976,
      text2: 0.879,
      text3: 0.803,
    },
    // solid only reaches staff, which Foundation lacks; soft is the mean of its tints below.
    chromaL: { solid: 0.735, soft: 0.27, softChroma: 0.045 },
    // Dark's band; only code-type is generated from it.
    code: { base: 0.781, chroma: 1.219 },
    exact: {
      // surface-0 / 100 / 200 / 300.
      bg: "#121215",
      "surface-1": "#191a1f",
      "surface-2": "#202227",
      "surface-3": "#272930",
      // Foundation's translucent strokes, composited over surface-0 since tokens are opaque.
      border: "#292a31",
      "border-strong": "#30323a",
      // content-emphasis / content-default / content-muted.
      text: "#f7f7f8",
      "text-2": "#d5d7dd",
      "text-3": "#bcbec8",
      // content-link #528bff, lightened just enough for 4.5:1 on surface-3.
      accent: "#538cff",
      // The action-emphasis fill and its text.
      "accent-strong": "#335fff",
      "on-accent": "#f7f7f8",
      // Tints: each colour at 16% over surface-0, like docs callouts; danger's uses the fill red.
      "accent-soft": "#171e3a",
      success: "#39c582",
      "success-soft": "#182f26",
      solved: "#39c582",
      "solved-soft": "#182f26",
      warning: "#f2ba2a",
      "warning-soft": "#362d18",
      // Foundation's alert red #f04433, lightened just enough for 4.5:1 on surface-3.
      danger: "#ff5340",
      "danger-soft": "#331617",
      // Foundation has no deprecation colour; this amber is the nearest that clears every floor.
      deprecated: "#cc9355",
      // Studio's script-editor colours, as the Creator Hub's code blocks use them.
      "code-kw": "#f86d7c",
      "code-builtin": "#84d6f7",
      "code-str": "#adf195",
      "code-num": "#ffc600",
      "code-fn": "#61a1f1",
      // Foundation uses fn's blue for methods too; this duller one at that hue keeps them apart.
      "code-method": "#7a92b0",
      // text-2, nudged to clear the 0.10Δ floor from identifiers.
      "code-op": "#d4d6db",
      // The docs' comment grey #bbbcbe, nudged to clear code-op.
      "code-com": "#b7b7b9",
      // Foundation has no colour for these; each is the nearest to its generated one that clears.
      "code-prop": "#9bffff",
      "code-legacy": "#feacaa",
    },
  },
];

// Theme `off` still sets data-dfp, so its selectors need tokens: it reuses light and dark,
// chosen by the OS. Dark goes second so its media block wins at equal specificity.
const OFF_SELECTOR = 'html[data-dfp][data-dfp-theme="off"]';
const byId = (id: string) => THEMES.find((t) => t.id === id)!;
const asOff = (spec: ThemeSpec, id: string, media?: string): ThemeSpec => ({
  ...spec,
  id,
  selector: OFF_SELECTOR,
  media,
});
const OFF_THEMES: ThemeSpec[] = [
  asOff(byId("light"), "off"),
  asOff(byId("dark"), "off-dark", "(prefers-color-scheme: dark)"),
];

// ── Generation ──────────────────────────────────────────────────────────────

interface Check {
  theme: string;
  pair: string;
  ratio: number;
  min: number;
  /** "distance" is an OKLab distance, printed as Δ rather than N:1. */
  unit?: "ratio" | "distance";
  /** Logs only the family's worst row; every row is still asserted. */
  group?: string;
}

// Floors for telling two code tokens apart. Eleven colours can't all reach 0.13Δ
// (0.10Δ under deuteranopia), so these are what the shipped ramp holds.
const TOKEN_PAIR_MIN = 0.096;
const TOKEN_PAIR_DEUTAN_MIN = 0.066;

function buildTheme(spec: ThemeSpec): { css: string; checks: Check[] } {
  const { h, c } = spec.neutral;
  const n = (l: number) => oklch(l, c, h);

  /** See ThemeSpec.exact. */
  const pinned = new Set<string>();
  const pin = (name: string, generated: string): string => {
    const hex = spec.exact?.[name];
    if (hex === undefined) return generated;
    // The form toHex emits, and the form tests read back out of the CSS.
    if (!/^#[0-9a-f]{6}$/.test(hex)) {
      throw new Error(`tokens: ${spec.id} pins ${name} to "${hex}"; write it as lowercase #rrggbb.`);
    }
    pinned.add(name);
    return hex;
  };

  const bg = pin("bg", n(spec.ramp.bg));
  const s1 = pin("surface-1", n(spec.ramp.s1));
  const s2 = pin("surface-2", n(spec.ramp.s2));
  const s3 = pin("surface-3", n(spec.ramp.s3));
  const border = pin("border", n(spec.ramp.border));
  const borderStrong = pin("border-strong", n(spec.ramp.borderStrong));
  const text = pin("text", n(spec.ramp.text));
  const text2 = pin("text-2", n(spec.ramp.text2));
  const text3 = pin("text-3", n(spec.ramp.text3));

  const vars: string[] = [
    `--dfp-bg: ${bg};`,
    `--dfp-surface-1: ${s1};`,
    `--dfp-surface-2: ${s2};`,
    `--dfp-surface-3: ${s3};`,
    `--dfp-border: ${border};`,
    `--dfp-border-strong: ${borderStrong};`,
    `--dfp-text: ${text};`,
    `--dfp-text-2: ${text2};`,
    `--dfp-text-3: ${text3};`,
  ];

  const checks: Check[] = [
    { theme: spec.id, pair: "text on bg", ratio: contrast(text, bg), min: 7 },
    { theme: spec.id, pair: "text-2 on bg", ratio: contrast(text2, bg), min: 4.5 },
    { theme: spec.id, pair: "text-3 on bg", ratio: contrast(text3, bg), min: 3 },
    { theme: spec.id, pair: "text on surface-1", ratio: contrast(text, s1), min: 7 },
    { theme: spec.id, pair: "text-2 on surface-1", ratio: contrast(text2, s1), min: 4.5 },
    // text-3 is also the code comment colour, read at 13px on the code-block surface.
    { theme: spec.id, pair: "text-3 on surface-2", ratio: contrast(text3, s2), min: 4.5 },
    // surface-3 is the control surface: the code-block buttons are text-3 on it.
    { theme: spec.id, pair: "text-3 on surface-3", ratio: contrast(text3, s3), min: 4.5 },
    // Keeps muted text distinct from text-2; the floor sits just under the closest theme.
    { theme: spec.id, pair: "text-2 vs text-3 (hierarchy)", ratio: contrast(text2, text3), min: 1.28 },
    // Elevation must show without the hairline border.
    {
      theme: spec.id,
      pair: "surface-2 vs surface-1 (perceptual)",
      ratio: perceptualDistance(s2, s1),
      min: 0.02,
      unit: "distance",
    },
    {
      theme: spec.id,
      pair: "surface-3 vs surface-1 (perceptual)",
      ratio: perceptualDistance(s3, s1),
      min: 0.03,
      unit: "distance",
    },
  ];

  /** Captured from the loop below to build the `<mark>` pair. */
  let warningSolid = "";
  let warningSoft = "";
  /** Captured to check the deprecation mark against the tokens it underlines. */
  let deprecatedSolid = "";
  /** The `error` half of the same wavy underline. */
  let dangerSolid = "";
  /** Captured so a pinned accent can lend its hue to the selection below. */
  let accentSolid = "";

  for (const [name, seed] of Object.entries(SEEDS) as [keyof Seeds, string][]) {
    const { c: seedC, h: seedH } = hexToOklch(seed);
    const shift = name === "deprecated" ? DEPRECATED_SHIFT : { hue: 0, lightness: 0 };
    const toward = spec.mode === "dark" ? 1 : -1;
    const hue = seedH + shift.hue;
    const solid = pin(name, oklch(spec.chromaL.solid + toward * shift.lightness, seedC, hue));
    // A pinned colour's tint takes the pin's hue, or the mark and its wash look unrelated.
    const softHue = pinned.has(name) ? hexToOklch(solid).h : hue;
    const soft = pin(`${name}-soft`, oklch(spec.chromaL.soft, spec.chromaL.softChroma, softHue));
    if (name === "warning") {
      warningSolid = solid;
      warningSoft = soft;
    }
    if (name === "deprecated") deprecatedSolid = solid;
    if (name === "danger") dangerSolid = solid;
    if (name === "accent") accentSolid = solid;

    // White or near-black, whichever reads better: bright yellow needs dark text.
    const onWhite = contrast(solid, "#ffffff");
    const onBlack = contrast(solid, "#0a0a0a");
    const fg = pin(`${name}-fg`, onWhite >= onBlack ? "#ffffff" : "#0a0a0a");

    vars.push(`--dfp-${name}: ${solid};`);
    vars.push(`--dfp-${name}-soft: ${soft};`);
    vars.push(`--dfp-${name}-fg: ${fg};`);

    checks.push({
      theme: spec.id,
      pair: `${name}-fg on ${name}`,
      ratio: contrast(solid, fg),
      min: 4.5,
    });
    // Non-text UI colour against the surface it sits on: WCAG 1.4.11.
    checks.push({
      theme: spec.id,
      pair: `${name} on surface-1`,
      ratio: contrast(solid, s1),
      min: 3,
    });
    // Some seeds are also body text on surface-2, like the deprecation findings note.
    checks.push({
      theme: spec.id,
      pair: `${name} as body text on surface-2`,
      ratio: contrast(solid, s2),
      min: 4.5,
    });
    checks.push({
      theme: spec.id,
      pair: `text on ${name}-soft`,
      ratio: contrast(text, soft),
      min: 4.5,
    });
    // Links and Delete items are also menu text, on surface-3 popovers in the roblox theme.
    if (name === "accent" || name === "danger") {
      checks.push({
        theme: spec.id,
        pair: `${name} as body text on surface-3`,
        ratio: contrast(solid, s3),
        min: 4.5,
      });
    }
  }

  // ── Syntax ramp ─────────────────────────────────────────────────────────────
  const polarity = spec.mode === "dark" ? -1 : 1;
  const tokens = SYNTAX.map((role) => ({
    name: role.name,
    hex: pin(
      `code-${role.name}`,
      oklch(spec.code.base + role.dL + polarity * role.mute, role.c * spec.code.chroma, role.h ?? h),
    ),
  }));

  for (const token of tokens) {
    vars.push(`--dfp-code-${token.name}: ${token.hex};`);
    // Tokens are 13px body text on the code-block surface, so 4.5:1.
    checks.push({
      theme: spec.id,
      pair: `code-${token.name} on surface-2`,
      ratio: contrast(token.hex, s2),
      min: 4.5,
    });
    // Untokenised code renders in --dfp-text, so a token must differ from it.
    checks.push({
      theme: spec.id,
      pair: `code-${token.name} vs identifier`,
      ratio: perceptualDistance(token.hex, text),
      min: 0.1,
      unit: "distance",
    });
    // The deprecation underline is drawn over tokens, so it must differ from each.
    checks.push({
      theme: spec.id,
      pair: `deprecated vs code-${token.name}`,
      ratio: perceptualDistance(deprecatedSolid, token.hex),
      min: 0.13,
      unit: "distance",
    });
  }

  for (const [i, a] of tokens.entries()) {
    for (const b of tokens.slice(i + 1)) {
      const label = `${a.name}/${b.name}`;
      checks.push({
        theme: spec.id,
        pair: `code ${label}`,
        ratio: perceptualDistance(a.hex, b.hex),
        min: TOKEN_PAIR_MIN,
        unit: "distance",
        group: "code token pairs",
      });
      checks.push({
        theme: spec.id,
        pair: `code ${label} (deuteranopia)`,
        ratio: deutanDistance(a.hex, b.hex),
        min: TOKEN_PAIR_DEUTAN_MIN,
        unit: "distance",
        group: "code token pairs (deuteranopia)",
      });
    }
  }

  // ── Highlighted text: <mark> ────────────────────────────────────────────────
  // Amber, not accent, so an author's highlight never looks like the reader's selection.
  const warnHue = hexToOklch(SEEDS.warning).h;
  // Light needs its own pale stop; chroma is gamut-capped at this hue, so lightness sets it.
  const markBg = pin("mark-bg", spec.mode === "dark" ? warningSolid : oklch(0.88, 0.18, warnHue));
  const markFg = pin(
    "mark-fg",
    contrast(markBg, "#ffffff") >= contrast(markBg, "#0a0a0a") ? "#ffffff" : "#0a0a0a",
  );
  vars.push(`--dfp-mark-bg: ${markBg};`);
  vars.push(`--dfp-mark-fg: ${markFg};`);
  checks.push({
    theme: spec.id,
    pair: "mark-fg on mark-bg",
    ratio: contrast(markBg, markFg),
    min: 4.5,
  });
  // Must stand out from the post surface, measured perceptually since it differs in chroma.
  checks.push({
    theme: spec.id,
    pair: "mark-bg vs surface-1 (perceptual)",
    ratio: perceptualDistance(markBg, s1),
    min: 0.13,
    unit: "distance",
  });

  // ── Filled-button accent ────────────────────────────────────────────────────
  // Plain accent is too bright for white text, so buttons use the lightest step giving 4.6:1.
  const { c: accentC, h: accentH } = hexToOklch(pinned.has("accent") ? accentSolid : SEEDS.accent);
  let accentStrong = oklch(0.5, accentC, accentH);
  for (let l = 0.68; l >= 0.3; l -= 0.005) {
    const candidate = oklch(l, accentC, accentH);
    if (contrast(candidate, "#ffffff") >= 4.6) {
      accentStrong = candidate;
      break;
    }
  }
  accentStrong = pin("accent-strong", accentStrong);
  const onAccent = pin("on-accent", "#ffffff");
  vars.push(`--dfp-accent-strong: ${accentStrong};`);
  vars.push(`--dfp-on-accent: ${onAccent};`);
  // Against the shipped on-accent, which a theme may pin to an off-white.
  checks.push({
    theme: spec.id,
    pair: "on-accent on accent-strong",
    ratio: contrast(accentStrong, onAccent),
    min: 4.5,
  });
  checks.push({
    theme: spec.id,
    pair: "accent-strong on surface-1",
    ratio: contrast(accentStrong, s1),
    min: 3,
  });

  // ── Filled-button danger ────────────────────────────────────────────────────
  // The same for destructive buttons, measured against --dfp-on-accent.
  const { c: dangerC, h: dangerH } = hexToOklch(pinned.has("danger") ? dangerSolid : SEEDS.danger);
  let dangerStrong = oklch(0.5, dangerC, dangerH);
  for (let l = 0.68; l >= 0.3; l -= 0.005) {
    const candidate = oklch(l, dangerC, dangerH);
    if (contrast(candidate, onAccent) >= 4.6) {
      dangerStrong = candidate;
      break;
    }
  }
  dangerStrong = pin("danger-strong", dangerStrong);
  vars.push(`--dfp-danger-strong: ${dangerStrong};`);
  checks.push({
    theme: spec.id,
    pair: "on-accent on danger-strong",
    ratio: contrast(dangerStrong, onAccent),
    min: 4.5,
  });
  checks.push({
    theme: spec.id,
    pair: "danger-strong on surface-1",
    ratio: contrast(dangerStrong, s1),
    min: 3,
  });

  // ── Text selection: ::selection ─────────────────────────────────────────────
  // Dark themes share an L 0.42 accent, the lightness dark editors use; light is searched.
  // Also checked on surface-2, the code-block surface, where people select most.
  const SELECTION_FLOOR = 0.13;
  let selectionBg = oklch(0.42, accentC, accentH);
  if (spec.mode === "light") {
    for (let l = 0.95; l >= 0.6; l -= 0.005) {
      const candidate = oklch(l, accentC, accentH);
      if (
        perceptualDistance(candidate, s1) >= SELECTION_FLOOR + 0.01 &&
        perceptualDistance(candidate, s2) >= SELECTION_FLOOR + 0.01
      ) {
        selectionBg = candidate;
        break;
      }
    }
  }
  selectionBg = pin("selection-bg", selectionBg);
  const selectionFg = pin(
    "selection-fg",
    contrast(selectionBg, "#ffffff") >= contrast(selectionBg, "#0a0a0a") ? "#ffffff" : "#0a0a0a",
  );
  vars.push(`--dfp-selection-bg: ${selectionBg};`);
  vars.push(`--dfp-selection-fg: ${selectionFg};`);
  checks.push({
    theme: spec.id,
    pair: "selection-fg on selection-bg",
    ratio: contrast(selectionBg, selectionFg),
    min: 4.5,
  });
  checks.push({
    theme: spec.id,
    pair: "selection-bg vs surface-1 (perceptual)",
    ratio: perceptualDistance(selectionBg, s1),
    min: SELECTION_FLOOR,
    unit: "distance",
  });
  checks.push({
    theme: spec.id,
    pair: "selection-bg vs surface-2 (perceptual)",
    ratio: perceptualDistance(selectionBg, s2),
    min: SELECTION_FLOOR,
    unit: "distance",
  });

  // deprecated and danger colour the same wavy underline, with the warning badge beside it.
  checks.push({
    theme: spec.id,
    pair: "deprecated vs warning (perceptual)",
    ratio: perceptualDistance(deprecatedSolid, warningSolid),
    min: 0.13,
    unit: "distance",
  });
  checks.push({
    theme: spec.id,
    pair: "deprecated vs danger (perceptual)",
    ratio: perceptualDistance(deprecatedSolid, dangerSolid),
    min: 0.13,
    unit: "distance",
  });

  const unknown = Object.keys(spec.exact ?? {}).filter((name) => !pinned.has(name));
  if (unknown.length > 0) {
    throw new Error(`tokens: ${spec.id} pins ${unknown.join(", ")}, which no token is called.`);
  }

  const selector = spec.selector ?? `html[data-dfp][data-dfp-theme="${spec.id}"]`;
  const body =
    `${selector} {\n` +
    `  color-scheme: ${spec.mode};\n` +
    vars.map((v) => `  ${v}`).join("\n") +
    `\n}\n`;
  const css = spec.media
    ? `@media ${spec.media} {\n` +
      body
        .split("\n")
        .map((line) => (line ? `  ${line}` : line))
        .join("\n") +
      `}\n`
    : body;

  return { css, checks };
}

const here = dirname(fileURLToPath(import.meta.url));
const outFile = resolve(here, "../src/styles/tokens.generated.css");

const blocks: string[] = [];
const allChecks: Check[] = [];

// `off` last: its dark half is a media query that must win at equal specificity.
for (const spec of [...THEMES, ...OFF_THEMES]) {
  const { css, checks } = buildTheme(spec);
  blocks.push(css);
  allChecks.push(...checks);
}

const failures = allChecks.filter((c) => c.ratio < c.min);

const format = (c: Check) =>
  c.unit === "distance"
    ? `${c.ratio.toFixed(3)}Δ  (min ${c.min})`
    : `${c.ratio.toFixed(2)}:1  (min ${c.min})`;

// Log every check, with each per-pair family collapsed to its worst row.
const ungrouped = allChecks.filter((c) => !c.group);
const width = Math.max(...ungrouped.map((c) => `${c.theme} ${c.pair}`.length));
for (const c of ungrouped) {
  const label = `${c.theme} ${c.pair}`.padEnd(width);
  console.log(`  ${c.ratio < c.min ? "FAIL" : "ok  "} ${label}  ${format(c)}`);
}

const groups = new Map<string, Check[]>();
for (const c of allChecks) {
  if (!c.group) continue;
  const key = `${c.theme} ${c.group}`;
  const bucket = groups.get(key);
  if (bucket) bucket.push(c);
  else groups.set(key, [c]);
}
for (const [key, members] of groups) {
  const worst = members.reduce((a, b) => (b.ratio < a.ratio ? b : a));
  const label = `${key} (${members.length}, worst ${worst.pair.replace(/^code /, "")})`;
  console.log(
    `  ${worst.ratio < worst.min ? "FAIL" : "ok  "} ${label.padEnd(width)}  ${format(worst)}`,
  );
}

if (failures.length > 0) {
  console.error(
    `\ntokens: ${failures.length} check(s) failed. ` +
      `Adjust the lightness stops in scripts/build-tokens.ts.`,
  );
  process.exit(1);
}

const header = `/* GENERATED by scripts/build-tokens.ts (npm run tokens). Do not edit.
 * ${allChecks.length} contrast checks passed. */\n\n`;

mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, header + blocks.join("\n"), "utf8");

console.log(
  `\ntokens: wrote ${THEMES.length} themes plus "off" to ` +
    `src/styles/tokens.generated.css (${allChecks.length} checks passed)`,
);
