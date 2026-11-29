// Which modifier key shortcut hints show: ⌘ on Apple devices, Ctrl elsewhere.

export type Modifier = "⌘" | "Ctrl";

/** Pure, so the mapping can be checked without a browser. */
export function modifierFor(platform: string): Modifier {
  return /mac|iphone|ipad|ipod/i.test(platform) ? "⌘" : "Ctrl";
}

/** Its own function because the header chip draws each key as a separate cap. */
export function joinerFor(mod: Modifier): string {
  return mod === "⌘" ? "" : "+";
}

/** `⌘K` on a Mac, `Ctrl+K` elsewhere. */
export function chordFor(mod: Modifier, key: string): string {
  return `${mod}${joinerFor(mod)}${key}`;
}

function currentPlatform(): string {
  if (typeof navigator === "undefined") return "";
  // `userAgentData` is Chromium-only and not in lib.dom, hence the cast.
  const ua = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData;
  return ua?.platform ?? navigator.platform;
}

export const MOD: Modifier = modifierFor(currentPlatform());

export function chord(key: string): string {
  return chordFor(MOD, key);
}
