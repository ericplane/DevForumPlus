import type { DfpSettings } from "./settings-schema";

/** Visual settings as attributes on <html>; without `data-dfp` every DFP selector no-ops. */
export interface RootAttrs {
  "data-dfp": string;
  "data-dfp-theme": string;
  "data-dfp-density": string;
  "data-dfp-motion": string;
  "data-dfp-radius": string;
  "data-dfp-width": string;
  /** Stamped on every page, since the route isn't known yet at document_start. */
  "data-dfp-home": string;
  /** Always stamped; home.css only reads `off`. */
  "data-dfp-home-subcats": "on" | "off";
}

export function attrsFor(settings: DfpSettings): RootAttrs | null {
  if (!settings.enabled || settings.theme === "off") {
    // Theme "off" keeps the non-visual features; null means remove every attribute.
    if (!settings.enabled) return null;
  }
  return {
    "data-dfp": "1",
    "data-dfp-theme": resolveTheme(settings.theme),
    "data-dfp-density": settings.density,
    "data-dfp-motion": settings.motion,
    "data-dfp-radius": settings.radius,
    "data-dfp-width": settings.width,
    "data-dfp-home": settings.homepage,
    "data-dfp-home-subcats": settings.homeCompactSubcategories ? "on" : "off",
  };
}

/** `auto` follows the OS. */
export function resolveTheme(theme: DfpSettings["theme"]): string {
  if (theme !== "auto") return theme;
  return matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

const ATTR_KEYS: (keyof RootAttrs)[] = [
  "data-dfp",
  "data-dfp-theme",
  "data-dfp-density",
  "data-dfp-motion",
  "data-dfp-radius",
  "data-dfp-width",
  "data-dfp-home",
  "data-dfp-home-subcats",
];

/** Stamps <html>, waiting for it if it doesn't exist yet at document_start. */
export function stampRoot(attrs: RootAttrs | null): void {
  const apply = (el: HTMLElement) => {
    if (attrs === null) {
      for (const k of ATTR_KEYS) el.removeAttribute(k);
      return;
    }
    for (const k of ATTR_KEYS) {
      const next = attrs[k];
      if (el.getAttribute(k) !== next) el.setAttribute(k, next);
    }
  };

  const root = document.documentElement;
  if (root) {
    apply(root);
    return;
  }

  const observer = new MutationObserver(() => {
    if (document.documentElement) {
      observer.disconnect();
      apply(document.documentElement);
    }
  });
  observer.observe(document, { childList: true, subtree: true });
}

/** The one knob that needs a custom property. */
export function stampFontScale(scale: number): void {
  const root = document.documentElement;
  if (!root) return;
  if (scale === 1) root.style.removeProperty("--dfp-font-scale");
  else root.style.setProperty("--dfp-font-scale", String(scale));
}
