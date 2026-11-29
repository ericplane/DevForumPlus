// Age labels for both bundles (MAIN and ISOLATED), so this file stays free of DOM code.

/** A Julian year in ms. */
export const YEAR = 365.25 * 24 * 60 * 60 * 1000;
export const OLD_AFTER = 2 * YEAR;

/** `"3 years old"` from two years up, else empty. Worded like the stale-answer notice. */
export function ageLabel(ms: number): string {
  const years = Math.floor(ms / YEAR);
  return years >= 2 ? `${years} years old` : "";
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
/** A twelfth of YEAR, so twelve months make exactly one year. */
const MONTH = YEAR / 12;

const count = (n: number, unit: string): string => `${n} ${unit}${n === 1 ? "" : "s"}`;

/** How long ago in whole words: "just now", "3 hours ago", "4 weeks ago", "2 years ago". */
export function agoLabel(ms: number): string {
  if (!Number.isFinite(ms) || ms < MINUTE) return "just now";
  if (ms < HOUR) return `${count(Math.floor(ms / MINUTE), "minute")} ago`;
  if (ms < DAY) return `${count(Math.floor(ms / HOUR), "hour")} ago`;
  if (ms < WEEK) return `${count(Math.floor(ms / DAY), "day")} ago`;
  if (ms < 5 * WEEK) return `${count(Math.floor(ms / WEEK), "week")} ago`;
  if (ms < YEAR) return `${count(Math.floor(ms / MONTH), "month")} ago`;
  return `${count(Math.floor(ms / YEAR), "year")} ago`;
}
