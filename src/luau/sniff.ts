// Does this text look like Luau? Shared by code-intel (main world) and the composer
// (isolated world) so both give the same answer.

/** Structure only Luau has; any one match is enough. */
export const LUAU_SIGNALS: readonly RegExp[] = [
  /\blocal\s+(?:function\b|[A-Za-z_]\w*\s*[:=,])/,
  /[.:]GetService\s*\(/,
  /--\[=*\[/,
];

/** An opener Luau closes with `end`. Bare `do` is left out: prose uses it too. */
export const BLOCK_OPENER =
  /\b(?:function|then)\b|\bfor\s+[A-Za-z_]\w*\s*(?:,\s*[A-Za-z_]\w*\s*)*(?:=|\bin\b)/;

/** `end` closing a block, not a variable called `end` as in `slice(start, end)`.
 * Not anchored to line start, so one-line `Connect(function() ... end)` pastes match. */
export const END_KEYWORD = /(?<![,([=:"'][ \t]{0,8})\bend\b(?![ \t]*[=({[.:])/;

/** True when `text` is Luau by structure; a bare `end` proves nothing on its own. */
export function looksLikeLuauText(text: string): boolean {
  if (text.length < 12) return false;
  if (LUAU_SIGNALS.some((re) => re.test(text))) return true;
  return BLOCK_OPENER.test(text) && END_KEYWORD.test(text);
}
