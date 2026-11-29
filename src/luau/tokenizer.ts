// Luau tokenizer for highlighting (the forum only has the Lua grammar) and for
// deprecation checks that must skip comments, strings and fields.

import { DOC_DEPRECATED_GLOBALS } from "./docs-names.generated";

export type TokenKind =
  | "keyword"
  | "builtin"
  /** A deprecated global; its own kind so it never gets the builtin colour. */
  | "legacy"
  | "ident"
  | "number"
  | "string"
  | "comment"
  | "operator"
  | "punct"
  /** Not produced here; `isTypePosition` in detect.ts decides type positions. */
  | "type"
  | "whitespace";

export interface Token {
  kind: TokenKind;
  value: string;
  start: number;
  end: number;
}

const KEYWORDS = new Set([
  "and", "break", "do", "else", "elseif", "end", "false", "for", "function",
  "if", "in", "local", "nil", "not", "or", "repeat", "return", "then", "true",
  "until", "while",
  // Luau additions, reserved only where they declare (see CONTEXTUAL_KEYWORDS).
  "continue", "export", "type",
]);

/** Keywords that are ordinary names elsewhere, as in `type(v)` and `config.type`. */
const CONTEXTUAL_KEYWORDS = new Set(["continue", "export", "type"]);

const BUILTINS = new Set([
  "assert", "error", "getmetatable", "ipairs", "next", "pairs", "pcall",
  "print", "rawequal", "rawget", "rawlen", "rawset", "require", "select",
  "setmetatable", "tonumber", "tostring", "type", "typeof", "unpack", "xpcall",
  "warn", "task", "math", "string", "table", "os", "coroutine", "bit32", "utf8",
  "debug", "buffer", "vector",
  // Roblox globals
  "game", "workspace", "script", "shared", "Instance", "Enum", "Vector3",
  "Vector2", "CFrame", "Color3", "UDim2", "UDim", "BrickColor", "Ray",
  "Region3", "TweenInfo", "NumberRange", "NumberSequence", "ColorSequence",
  "Random", "DateTime", "Rect", "Font", "PhysicalProperties",
]);

/** Deprecated globals, from the docs' own deprecated flag rather than a hand list. */
const LEGACY_GLOBALS: ReadonlySet<string> = DOC_DEPRECATED_GLOBALS;

const isDigit = (c: string) => c >= "0" && c <= "9";
const isHex = (c: string) => isDigit(c) || (c >= "a" && c <= "f") || (c >= "A" && c <= "F");
const isIdentStart = (c: string) => /[A-Za-z_]/.test(c);
const isIdentPart = (c: string) => /[A-Za-z0-9_]/.test(c);

/** A `[[ … ]]` or `[==[ … ]==]` bracket; callers decide what an unclosed one means. */
function readLongBracket(
  src: string,
  i: number,
  to: number,
): { end: number; closed: boolean } | null {
  if (src[i] !== "[") return null;
  let j = i + 1;
  let level = 0;
  while (j < to && src[j] === "=") {
    level++;
    j++;
  }
  if (src[j] !== "[") return null;
  const close = `]${"=".repeat(level)}]`;
  const end = src.indexOf(close, j + 1);
  if (end === -1 || end + close.length > to) return { end: to, closed: false };
  return { end: end + close.length, closed: true };
}

/** Index just past a `"…"`, `'…'` or `` `…` `` run, or at the newline that ends it. */
function skipQuoted(src: string, i: number, to: number): number {
  const quote = src[i]!;
  let j = i + 1;
  while (j < to) {
    if (src[j] === "\\") { j += 2; continue; }
    if (src[j] === "\n") return j;
    if (src[j] === quote) return j + 1;
    j++;
  }
  return to;
}

function lastSignificant(tokens: Token[]): Token | null {
  for (let j = tokens.length - 1; j >= 0; j--) {
    const t = tokens[j]!;
    if (t.kind !== "whitespace" && t.kind !== "comment") return t;
  }
  return null;
}

/** `type X =` and `type X<T> =` declare; `type(v)` calls. `from` is just past the word. */
function declaresType(src: string, from: number, to: number): boolean {
  let j = from;
  while (j < to && /\s/.test(src[j]!)) j++;
  if (j >= to || !isIdentStart(src[j]!)) return false;
  while (j < to && isIdentPart(src[j]!)) j++;
  while (j < to && /\s/.test(src[j]!)) j++;
  // `<` is the generic parameter list; `==` is a comparison, not a declaration.
  if (src[j] === "<") return true;
  return src[j] === "=" && src[j + 1] !== "=";
}

/** Whether this keyword is reserved here; the contextual three often are not. */
function keywordHere(word: string, isMember: boolean, src: string, from: number, to: number): boolean {
  if (!CONTEXTUAL_KEYWORDS.has(word)) return true;
  if (isMember) return false;
  // `type` is also a stdlib function, so it is a keyword only where it declares.
  if (word !== "type") return true;
  return declaresType(src, from, to);
}

export function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  scan(src, 0, src.length, tokens);
  return tokens;
}

/** Tokenizes `src[from … to)` at absolute offsets, so template `{ … }` can recurse. */
function scan(src: string, from: number, to: number, tokens: Token[]): void {
  let i = from;
  const push = (kind: TokenKind, start: number, end: number) =>
    tokens.push({ kind, value: src.slice(start, end), start, end });

  while (i < to) {
    const c = src[i]!;

    if (/\s/.test(c)) {
      const start = i;
      while (i < to && /\s/.test(src[i]!)) i++;
      push("whitespace", start, i);
      continue;
    }

    // Comments: long form first, so `--[[ … ]]` isn't read as a line comment.
    if (c === "-" && src[i + 1] === "-") {
      const start = i;
      const long = readLongBracket(src, i + 2, to);
      // An unclosed `--[[` really does comment out the rest, so swallow to the end.
      if (long) {
        i = long.end;
      } else {
        while (i < to && src[i] !== "\n") i++;
      }
      push("comment", start, i);
      continue;
    }

    if (c === "[") {
      const long = readLongBracket(src, i, to);
      if (long?.closed) {
        const start = i;
        i = long.end;
        push("string", start, i);
        continue;
      }
      // Unclosed: fall through, since `[` is far more often an index than a string.
    }

    if (c === '"' || c === "'") {
      const start = i;
      const quote = c;
      i++;
      while (i < to) {
        if (src[i] === "\\") { i += 2; continue; }
        if (src[i] === quote) { i++; break; }
        if (src[i] === "\n") break; // unterminated; stop at the line
        i++;
      }
      push("string", start, i);
      continue;
    }

    // Interpolated strings: `{ … }` expressions are scanned as code in the same stream.
    if (c === "`") {
      const start = i;
      let run = i; // start of the current literal run, opening backtick included
      i++;
      while (i < to) {
        const d = src[i]!;
        if (d === "\\") { i += 2; continue; }
        if (d === "\n") break; // unterminated; stop at the line
        if (d === "`") { i++; break; }
        if (d !== "{") { i++; continue; }

        if (i > run) push("string", run, i);
        push("punct", i, i + 1);
        i++;

        // Find the matching `}`: tables nest braces and strings can hide them.
        const expr = i;
        let depth = 0;
        while (i < to) {
          const e = src[i]!;
          if (e === "\n") break;
          if (e === '"' || e === "'" || e === "`") { i = skipQuoted(src, i, to); continue; }
          if (e === "{") { depth++; i++; continue; }
          if (e === "}") {
            if (depth === 0) break;
            depth--;
            i++;
            continue;
          }
          i++;
        }
        scan(src, expr, i, tokens);
        if (src[i] === "}") {
          push("punct", i, i + 1);
          i++;
        }
        run = i;
      }
      if (i > run) push("string", run, i);
      continue;
    }

    if (isDigit(c) || (c === "." && isDigit(src[i + 1] ?? ""))) {
      const start = i;
      if (c === "0" && (src[i + 1] === "x" || src[i + 1] === "X")) {
        i += 2;
        while (i < to && (isHex(src[i]!) || src[i] === "_")) i++;
      } else if (c === "0" && (src[i + 1] === "b" || src[i + 1] === "B")) {
        i += 2;
        while (i < to && (src[i] === "0" || src[i] === "1" || src[i] === "_")) i++;
      } else {
        while (i < to && (isDigit(src[i]!) || src[i] === "." || src[i] === "_")) i++;
        if (i < to && (src[i] === "e" || src[i] === "E")) {
          i++;
          if (i < to && (src[i] === "+" || src[i] === "-")) i++;
          while (i < to && isDigit(src[i]!)) i++;
        }
      }
      push("number", start, i);
      continue;
    }

    if (isIdentStart(c)) {
      const start = i;
      while (i < to && isIdentPart(src[i]!)) i++;
      const word = src.slice(start, i);

      // After `.` or `:` a word is a field: never a keyword or legacy (`config.type`,
      // `task.wait`). Builtins still apply, so `Enum.Font` keeps its colour.
      const prev = lastSignificant(tokens);
      const isMember =
        prev !== null && prev.kind === "punct" && (prev.value === "." || prev.value === ":");

      if (KEYWORDS.has(word) && keywordHere(word, isMember, src, i, to)) push("keyword", start, i);
      else if (LEGACY_GLOBALS.has(word) && !isMember) push("legacy", start, i);
      else if (BUILTINS.has(word)) push("builtin", start, i);
      else push("ident", start, i);
      continue;
    }

    // Operators, longest match first so `::`, `...` and `//=` are not split.
    const three = src.slice(i, i + 3);
    const two = src.slice(i, i + 2);
    if (three === "..." || three === "//=" || three === "..=") {
      push("operator", i, i + 3);
      i += 3;
      continue;
    }
    if (
      ["==", "~=", "<=", ">=", "..", "::", "->", "+=", "-=", "*=", "/=", "%=",
       "^=", "//"].includes(two)
    ) {
      push("operator", i, i + 2);
      i += 2;
      continue;
    }
    if ("+-*/%^#<>=~&|".includes(c)) {
      push("operator", i, i + 1);
      i++;
      continue;
    }

    push("punct", i, i + 1);
    i++;
  }
}

/** The stream a detector should walk: no whitespace or comments. */
export function significant(tokens: Token[]): Token[] {
  return tokens.filter((t) => t.kind !== "whitespace" && t.kind !== "comment");
}
