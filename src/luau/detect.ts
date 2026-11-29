import { API_INDEX, deprecatedOn, type ApiEntry } from "./api-index.generated";
import { tokenize, type Token } from "./tokenizer";
import { memberType, eventParamTypes } from "./member-types.generated";
import {
  DOC_DEPRECATED_GLOBALS,
  DOC_DEPRECATED_LIB_MEMBERS,
  DOC_NAMESPACES,
} from "./docs-names.generated";

// Finds deprecated API use in Luau, from tokens so comments and strings never match.

export interface Finding {
  /** Character offsets into the original source. */
  start: number;
  end: number;
  text: string;
  kind: "global" | "member" | "class" | "pattern";
  entry: ApiEntry;
}

/** Kinds that can spell an API name. Use this, never `kind === "ident"`. */
function isName(t: Token): boolean {
  return t.kind === "ident" || t.kind === "builtin" || t.kind === "legacy";
}

/** Kinds for names the author chose; not `builtin`, so `local print = …` is left alone. */
function isPlainName(t: Token): boolean {
  return t.kind === "ident" || t.kind === "legacy";
}

/** Index of the previous significant token, or -1. */
function prevSigIdx(tokens: Token[], i: number): number {
  for (let j = i - 1; j >= 0; j--) {
    const k = tokens[j]!.kind;
    if (k !== "whitespace" && k !== "comment") return j;
  }
  return -1;
}

/** Index of the first significant token at or after `from`, or -1. */
function nextSigIdx(tokens: Token[], from: number): number {
  for (let j = from; j < tokens.length; j++) {
    const k = tokens[j]!.kind;
    if (k !== "whitespace" && k !== "comment") return j;
  }
  return -1;
}

// The helpers above return indices: a `tokens.indexOf` on this path is far too slow.

/** Strip one layer of quotes from a string token. */
function stringValue(token: Token): string {
  const v = token.value;
  if (v.length >= 2 && (v[0] === '"' || v[0] === "'" || v[0] === "`")) {
    return v.slice(1, -1);
  }
  return v;
}

/** Globals whose class the engine fixes, so no inference is needed. */
export const GLOBAL_TYPES: Record<string, string> = {
  game: "DataModel",
  workspace: "Workspace",
  Workspace: "Workspace",
  script: "Script",
};

/** Calls whose string argument is the class they return. `FindFirstChild` and
 * `WaitForChild` are left out on purpose: they match by name, not class. */
const CLASS_TYPED_CALLS = new Set([
  "FindFirstChildOfClass",
  "FindFirstChildWhichIsA",
  "FindFirstAncestorOfClass",
  "FindFirstAncestorWhichIsA",
]);

/** Statement keywords that end the right-hand side we are willing to scan. */
const STOPS = new Set(["local", "if", "then", "end", "return", "while", "for", "function", "do"]);

/** Guesses each local's class from provable shapes; anything unsure gets no type. */
export function inferLocalTypes(tokens: Token[]): Map<string, string> {
  const types = new Map<string, string>();

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.kind !== "keyword" || t.value !== "local") continue;

    const nameIdx = nextSigIdx(tokens, i + 1);
    if (nameIdx < 0 || !isPlainName(tokens[nameIdx]!)) continue;
    const name = tokens[nameIdx]!;

    // `local hum: Humanoid`: the author's annotation wins over inference.
    const colonIdx = nextSigIdx(tokens, nameIdx + 1);
    if (colonIdx >= 0 && tokens[colonIdx]!.value === ":") {
      const annIdx = nextSigIdx(tokens, colonIdx + 1);
      if (annIdx >= 0 && isName(tokens[annIdx]!)) {
        types.set(name.value, tokens[annIdx]!.value);
        continue;
      }
    }

    const eqIdx = nextSigIdx(tokens, nameIdx + 1);
    if (eqIdx < 0 || tokens[eqIdx]!.value !== "=") continue;

    // Scan the right side for `.fn("X")` or `:fn("X")`, up to the next statement keyword.
    let j = eqIdx + 1;
    let budget = 24;
    while (budget-- > 0) {
      const stepIdx = nextSigIdx(tokens, j);
      if (stepIdx < 0) break;
      const step = tokens[stepIdx]!;
      if (step.kind === "keyword" && STOPS.has(step.value)) break;

      if (step.value !== "." && step.value !== ":") {
        j = stepIdx + 1;
        continue;
      }

      const fnIdx = nextSigIdx(tokens, stepIdx + 1);
      if (fnIdx < 0) break;
      const parenIdx = nextSigIdx(tokens, fnIdx + 1);
      const argIdx = parenIdx >= 0 && tokens[parenIdx]!.value === "(" ? nextSigIdx(tokens, parenIdx + 1) : -1;
      if (argIdx < 0 || tokens[argIdx]!.kind !== "string") {
        j = fnIdx + 1;
        continue;
      }

      const recvName = recvValue(tokens, stepIdx);
      const fnName = tokens[fnIdx]!.value;

      const isNew = recvName === "Instance" && fnName === "new";
      const isService = fnName === "GetService" && GLOBAL_TYPES[recvName ?? ""] === "DataModel";

      if (isNew || isService || CLASS_TYPED_CALLS.has(fnName)) {
        types.set(name.value, stringValue(tokens[argIdx]!));
        break;
      }

      j = fnIdx + 1;
    }
  }

  // Chains and event handlers feed each other, so repeat until stable (at most 3 passes).
  for (let pass = 0; pass < 3; pass++) {
    const before = types.size;

    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i]!;
      if (t.kind !== "keyword" || t.value !== "local") continue;
      const nameIdx = nextSigIdx(tokens, i + 1);
      if (nameIdx < 0 || !isPlainName(tokens[nameIdx]!) || types.has(tokens[nameIdx]!.value)) continue;
      const eqIdx = nextSigIdx(tokens, nameIdx + 1);
      if (eqIdx < 0 || tokens[eqIdx]!.value !== "=") continue;
      const headIdx = nextSigIdx(tokens, eqIdx + 1);
      if (headIdx < 0) continue;

      const chain = chainType(tokens, headIdx, types);
      // Only when the chain stepped through a member, not a bare `local a = b` alias.
      if (chain && chain.end > headIdx) types.set(tokens[nameIdx]!.value, chain.type);
    }

    bindEventParams(tokens, types);

    if (types.size === before) break;
  }

  return types;
}

/** Type of a dotted chain like `player.Character`; stops at the first unprovable hop. */
function chainType(
  tokens: Token[],
  i: number,
  types: Map<string, string>,
): { type: string; end: number } | null {
  const head = tokens[i];
  if (!head || !isName(head)) return null;

  let current = types.get(head.value) ?? GLOBAL_TYPES[head.value];
  if (!current) return null;

  let end = i;
  let j = i + 1;
  for (;;) {
    const sepIdx = nextSigIdx(tokens, j);
    if (sepIdx < 0) break;
    const sep = tokens[sepIdx]!;
    if (sep.value !== "." && sep.value !== ":") break;
    const memberIdx = nextSigIdx(tokens, sepIdx + 1);
    if (memberIdx < 0 || !isName(tokens[memberIdx]!)) break;

    const next = memberType(current, tokens[memberIdx]!.value);
    if (!next) break;
    current = next;
    end = memberIdx;
    j = memberIdx + 1;
  }

  return { type: current, end };
}

/** Index of the bracket matching the closer at `closeIdx`, or -1. */
function matchingOpen(tokens: Token[], closeIdx: number): number {
  const close = tokens[closeIdx]?.value;
  if (close !== ")" && close !== "]" && close !== "}") return -1;
  const open = close === ")" ? "(" : close === "]" ? "[" : "{";
  let depth = 0;
  for (let j = closeIdx; j >= 0; j--) {
    const t = tokens[j]!;
    if (t.kind === "string" || t.kind === "comment") continue;
    if (t.value === close) depth++;
    else if (t.value === open) {
      depth--;
      if (depth === 0) return j;
    }
  }
  return -1;
}

/** Type of the name or `GetService("X")`-style call before the `.`/`:` at `sepIdx`. */
export function exprTypeBefore(
  tokens: Token[],
  sepIdx: number,
  types: Map<string, string>,
): string | undefined {
  const prevIdx = prevSigIdx(tokens, sepIdx);
  if (prevIdx < 0) return undefined;
  const prev = tokens[prevIdx]!;

  if (isName(prev)) {
    return types.get(prev.value) ?? GLOBAL_TYPES[prev.value];
  }

  // A call expression: walk back over the balanced parens to its callee.
  if (prev.value !== ")") return undefined;
  const openIdx = matchingOpen(tokens, prevIdx);
  if (openIdx < 0) return undefined;

  const argIdx = nextSigIdx(tokens, openIdx + 1);
  const fnIdx = prevSigIdx(tokens, openIdx);
  if (argIdx < 0 || fnIdx < 0 || tokens[argIdx]!.kind !== "string") return undefined;
  const fn = tokens[fnIdx]!;

  const sepBefore = prevSigIdx(tokens, fnIdx);
  const recvIdx = sepBefore >= 0 ? prevSigIdx(tokens, sepBefore) : -1;
  const recv = recvIdx >= 0 ? tokens[recvIdx]! : null;
  const recvType = recv ? (types.get(recv.value) ?? GLOBAL_TYPES[recv.value]) : undefined;

  const isService = fn.value === "GetService" && recvType === "DataModel";
  const isNew = fn.value === "new" && recv?.value === "Instance";
  if (isService || isNew || CLASS_TYPED_CALLS.has(fn.value)) return stringValue(tokens[argIdx]!);
  return undefined;
}

/** Calls whose handler gets the event's parameters; `Wait` returns them instead. */
const CONNECTORS = new Set(["Connect", "Once", "ConnectParallel"]);

function bindEventParams(tokens: Token[], types: Map<string, string>): void {
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.kind !== "ident" || !CONNECTORS.has(t.value)) continue;

    // `<chain>.Event : Connect ( function ( p1, p2 )`
    const colonIdx = prevSigIdx(tokens, i);
    if (colonIdx < 0) continue;
    const colon = tokens[colonIdx]!;
    if (colon.value !== ":" && colon.value !== ".") continue;
    const evtIdx = prevSigIdx(tokens, colonIdx);
    if (evtIdx < 0 || !isName(tokens[evtIdx]!)) continue;
    const evt = tokens[evtIdx]!;

    // The receiver is whatever chain sits before the event name.
    const sep2 = prevSigIdx(tokens, evtIdx);
    if (sep2 < 0 || (tokens[sep2]!.value !== "." && tokens[sep2]!.value !== ":")) continue;
    const owner = exprTypeBefore(tokens, sep2, types);
    if (!owner) continue;

    const paramTypes = eventParamTypes(owner, evt.value);
    if (!paramTypes) continue;

    // `Connect ( function ( a , b )`
    const openIdx = nextSigIdx(tokens, i + 1);
    if (openIdx < 0 || tokens[openIdx]!.value !== "(") continue;
    const fnIdx = nextSigIdx(tokens, openIdx + 1);
    if (fnIdx < 0 || tokens[fnIdx]!.value !== "function") continue;
    const argsOpen = nextSigIdx(tokens, fnIdx + 1);
    if (argsOpen < 0 || tokens[argsOpen]!.value !== "(") continue;

    let k = argsOpen + 1;
    let slot = 0;
    for (;;) {
      const pIdx = nextSigIdx(tokens, k);
      if (pIdx < 0 || tokens[pIdx]!.value === ")") break;
      if (isPlainName(tokens[pIdx]!)) {
        const type = paramTypes[slot];
        // Only bind names whose declared type is something that can own members.
        if (type && !types.has(tokens[pIdx]!.value)) types.set(tokens[pIdx]!.value, type);
        slot++;
      }
      const commaIdx = nextSigIdx(tokens, pIdx + 1);
      if (commaIdx < 0 || tokens[commaIdx]!.value !== ",") break;
      k = commaIdx + 1;
    }
  }
}

/** The identifier immediately before the `.`/`:` at `sepIndex`, if any. */
function recvValue(tokens: Token[], sepIndex: number): string | undefined {
  const j = prevSigIdx(tokens, sepIndex);
  if (j < 0) return undefined;
  return isName(tokens[j]!) ? tokens[j]!.value : undefined;
}

/** Keywords that cannot appear inside a parameter list or a table type. */
const LIST_EDGE = new Set([
  "end", "then", "do", "return", "if", "elseif", "else", "while", "repeat",
  "until", "local", "for", "in",
]);

/** Innermost bracket left open before `i`, or -1 (bounded; -1 keeps a name a value). */
function enclosingOpener(tokens: Token[], i: number): number {
  let depth = 0;
  let budget = 200;
  for (let j = i - 1; j >= 0 && budget-- > 0; j--) {
    const t = tokens[j]!;
    if (t.kind === "whitespace" || t.kind === "comment" || t.kind === "string") continue;
    const v = t.value;
    if (v === ")" || v === "]" || v === "}") depth++;
    else if (v === "(" || v === "[" || v === "{") {
      if (depth === 0) return j;
      depth--;
    } else if (t.kind === "keyword" && LIST_EDGE.has(v)) return -1;
  }
  return -1;
}

/** The `<` opening the generic list that contains `i`, or -1.
 * `<` is also less-than, so it gives up at the first token a type list can't hold. */
function openGenericBefore(tokens: Token[], i: number): number {
  let depth = 0;
  let seen = 0;
  for (let j = i - 1; j >= 0 && seen < 40; j--) {
    const t = tokens[j]!;
    if (t.kind === "whitespace" || t.kind === "comment") continue;
    seen++;
    const v = t.value;
    if (v === ">") {
      depth++;
      continue;
    }
    if (v === "<") {
      if (depth === 0) return j;
      depth--;
      continue;
    }
    if (isName(t)) continue;
    if (v === "," || v === "." || v === "?" || v === "|" || v === "&" || v === "{" || v === "}") continue;
    return -1;
  }
  return -1;
}

/** Does the `(` at `k` open a function's parameters rather than a call's arguments? */
function opensParamList(tokens: Token[], k: number): boolean {
  if (tokens[k]?.value !== "(") return false;
  const p = prevSigIdx(tokens, k);
  if (p < 0) return false;
  const t = tokens[p]!;
  // Anonymous: `function(x: T)`.
  if (t.kind === "keyword" && t.value === "function") return true;
  // `function f(x: T)`, `function M:update(x: T)`.
  return isName(t) && isFunctionNameSite(tokens, p);
}

/** Does the `<` at `k` open a generic list, as in `type Map<K, V>` or `Array<string>`? */
function opensGeneric(tokens: Token[], k: number, depth: number): boolean {
  const nameIdx = prevSigIdx(tokens, k);
  if (nameIdx < 0 || !isName(tokens[nameIdx]!)) return false;
  const declIdx = prevSigIdx(tokens, nameIdx);
  if (declIdx >= 0) {
    const decl = tokens[declIdx]!;
    if (decl.kind === "keyword" && decl.value === "type") return true;
  }
  return isTypePositionAt(tokens, nameIdx, declIdx, depth + 1);
}

/** Is `k` the start of the right side of `type X = …`? Everything there is a type. */
function afterTypeAlias(tokens: Token[], k: number): boolean {
  const eq = prevSigIdx(tokens, k);
  if (eq < 0 || tokens[eq]!.value !== "=" || tokens[eq]!.kind !== "operator") return false;
  let n = prevSigIdx(tokens, eq);
  // `type Map<K, V> = …`: step back over the generic list to the name.
  if (n >= 0 && tokens[n]!.value === ">") {
    const open = openGenericBefore(tokens, n);
    n = open >= 0 ? prevSigIdx(tokens, open) : -1;
  }
  if (n < 0 || !isName(tokens[n]!)) return false;
  const kw = prevSigIdx(tokens, n);
  return kw >= 0 && tokens[kw]!.kind === "keyword" && tokens[kw]!.value === "type";
}

/** Does the `{` at `k` open a table type? The token before it decides. */
function opensTypeTable(tokens: Token[], k: number, depth: number): boolean {
  if (tokens[k]?.value !== "{") return false;
  return isTypePositionAt(tokens, k, prevSigIdx(tokens, k), depth + 1);
}

/** Is the `:` at `colonIdx` an annotation rather than a method call?
 * The declarator before the name decides, checked against what opened its list. */
export function isAnnotationColon(tokens: Token[], colonIdx: number, depth = 0): boolean {
  if (tokens[colonIdx]?.value !== ":") return false;
  if (depth > 4) return false;
  const p = prevSigIdx(tokens, colonIdx);
  if (p < 0) return false;
  const prev = tokens[p]!;

  // A return type, `function f(a): T`: the `)` must close a parameter list, not a call.
  if (prev.value === ")") {
    const open = matchingOpen(tokens, p);
    return open >= 0 && opensParamList(tokens, open);
  }

  if (!isName(prev)) return false;
  const d = prevSigIdx(tokens, p);
  if (d < 0) return false;
  const decl = tokens[d]!;

  if (decl.kind === "keyword" && decl.value === "local") return true;
  if (decl.value === "(") return opensTypeParens(tokens, d, depth);
  if (decl.value === "{") return opensTypeTable(tokens, d, depth);
  if (decl.value === "," || decl.value === ";") {
    const open = enclosingOpener(tokens, d);
    if (open < 0) return false;
    const o = tokens[open]!.value;
    if (o === "(") return opensTypeParens(tokens, open, depth);
    if (o === "{") return opensTypeTable(tokens, open, depth);
  }
  return false;
}

/** A `(` that can hold annotations: a parameter list or a function type's parameters. */
function opensTypeParens(tokens: Token[], k: number, depth: number): boolean {
  return (
    opensParamList(tokens, k) ||
    isTypePositionAt(tokens, k, prevSigIdx(tokens, k), depth + 1)
  );
}

/** Is the identifier at `i` naming a type rather than a value? */
export function isTypePosition(tokens: Token[], i: number, prevIdx: number): boolean {
  return isTypePositionAt(tokens, i, prevIdx, 0);
}

function isTypePositionAt(tokens: Token[], i: number, prevIdx: number, depth: number): boolean {
  if (prevIdx < 0 || depth > 4) return false;
  const prev = tokens[prevIdx]!;

  // `x :: T` and `(…) -> T` are always types.
  if (prev.kind === "operator" && (prev.value === "::" || prev.value === "->")) return true;

  // The name in `type Point = …`; `type(v)` is never tokenized as a keyword.
  if (prev.kind === "keyword" && prev.value === "type") return true;

  // `T | U`, `T & U`: an arm is a type when the arm before it is one.
  if (prev.kind === "operator" && (prev.value === "|" || prev.value === "&")) {
    const arm = prevSigIdx(tokens, prevIdx);
    if (arm < 0 || !isName(tokens[arm]!)) return false;
    return isTypePositionAt(tokens, arm, prevSigIdx(tokens, arm), depth + 1);
  }

  // Inside a generic list: `Array<string>`, `type Map<K, V>`.
  if (prev.value === "<" || prev.value === ",") {
    const open = prev.value === "<" ? prevIdx : openGenericBefore(tokens, i);
    if (open >= 0 && opensGeneric(tokens, open, depth)) return true;
  }

  // The whole right side of `type X = …` is a type.
  if (prev.value === "=" && afterTypeAlias(tokens, i)) return true;

  return prev.value === ":" && isAnnotationColon(tokens, prevIdx, depth);
}

/** Is the member at `i` being defined (`function a.b:m()`) rather than called? */
export function isDefinitionSite(tokens: Token[], i: number): boolean {
  let cursor = i;
  // Alternate <ident> <. or :> going left, up to a few segments.
  for (let hops = 0; cursor >= 0 && hops < 8; hops++) {
    const sep = prevSigIdx(tokens, cursor);
    if (sep < 0) return false;
    const sv = tokens[sep]!.value;
    if (sv !== "." && sv !== ":") return false;
    const owner = prevSigIdx(tokens, sep);
    if (owner < 0) return false;
    const beforeIdx = prevSigIdx(tokens, owner);
    if (beforeIdx < 0) return false;
    const before = tokens[beforeIdx]!;
    if (before.kind === "keyword" && before.value === "function") return true;
    if (before.value !== "." && before.value !== ":") return false;
    cursor = owner;
  }
  return false;
}

/** Is the token at `i` a function declaration's name? Such names get no docs link. */
export function isFunctionNameSite(tokens: Token[], i: number): boolean {
  const t = tokens[i];
  if (!t || !isName(t)) return false;
  // The declared name is the chain's last hop; a declaration always has `(` or `<` next.
  const nxt = nextSigIdx(tokens, i + 1);
  if (nxt < 0) return false;
  const nv = tokens[nxt]!.value;
  if (nv !== "(" && nv !== "<") return false;
  const p = prevSigIdx(tokens, i);
  if (p >= 0 && tokens[p]!.kind === "keyword" && tokens[p]!.value === "function") return true;
  return isDefinitionSite(tokens, i);
}

/** Names the snippet declares, so `local Sound = {}` never links to the `Sound` class. */
export function declaredNames(tokens: Token[]): Set<string> {
  const names = new Set<string>();

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.kind !== "keyword") continue;

    if (t.value === "local" || t.value === "for") {
      let j = nextSigIdx(tokens, i + 1);
      // `local function f()` declares `f`; the `function` arm below gets its parameters.
      if (j >= 0 && tokens[j]!.kind === "keyword" && tokens[j]!.value === "function") {
        j = nextSigIdx(tokens, j + 1);
      }
      // `local a, b` and `for k, v in`; stops before any annotation's type name.
      for (; j >= 0; ) {
        if (!isName(tokens[j]!)) break;
        names.add(tokens[j]!.value);
        const c = nextSigIdx(tokens, j + 1);
        if (c < 0 || tokens[c]!.value !== ",") break;
        j = nextSigIdx(tokens, c + 1);
      }
      continue;
    }

    // `type Tool = { … }` is the author's name even when the engine has a `Tool` class.
    if (t.value === "type") {
      const n = nextSigIdx(tokens, i + 1);
      if (n >= 0 && isName(tokens[n]!)) names.add(tokens[n]!.value);
      continue;
    }

    if (t.value !== "function") continue;

    // Skip the name chain (`M.init`, `M:update`) to the parameter list.
    let j = nextSigIdx(tokens, i + 1);
    while (j >= 0 && tokens[j]!.value !== "(") {
      const v = tokens[j]!.value;
      if (!isName(tokens[j]!) && v !== "." && v !== ":") break;
      if (isName(tokens[j]!)) names.add(tokens[j]!.value);
      j = nextSigIdx(tokens, j + 1);
    }
    if (j < 0 || tokens[j]!.value !== "(") continue;

    // Parameters only, not annotations: `f(part: Part)` adds `part`, not `Part`.
    let expect = true;
    let depth = 0;
    for (let k = nextSigIdx(tokens, j + 1); k >= 0; k = nextSigIdx(tokens, k + 1)) {
      const v = tokens[k]!.value;
      if (v === "(" || v === "{" || v === "[") depth++;
      else if (v === ")" || v === "}" || v === "]") {
        if (depth === 0) break;
        depth--;
      } else if (depth === 0 && v === ",") {
        expect = true;
        continue;
      } else if (depth === 0 && expect && isName(tokens[k]!)) {
        names.add(tokens[k]!.value);
      }
      expect = false;
    }
  }

  return names;
}

/** Plain `info` entries for names only the docs flag deprecated; curated entries win. */
const docsEntries = new Map<string, ApiEntry>();

function docsDeprecation(key: string): ApiEntry {
  let entry = docsEntries.get(key);
  if (!entry) {
    entry = { replacement: null, severity: "info", why: `${key} is marked deprecated in Creator Docs.` };
    docsEntries.set(key, entry);
  }
  return entry;
}

/** Methods the snippet defines itself, so calls to them aren't the legacy alias. */
function locallyDefined(tokens: Token[]): Set<string> {
  const names = new Set<string>();
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (!isPlainName(t)) continue;
    if (isDefinitionSite(tokens, i)) names.add(t.value);
  }
  return names;
}

export function detect(source: string): Finding[] {
  const tokens = tokenize(source);
  const findings: Finding[] = [];
  const localTypes = inferLocalTypes(tokens);
  const ownMethods = locallyDefined(tokens);
  // Lazy: `declaredNames` is a full pass, so blocks without a candidate never pay for it.
  let declaredSet: Set<string> | null = null;
  const declared = (): Set<string> => (declaredSet ??= declaredNames(tokens));

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;

    if (!isName(t)) continue;

    const prevIdx = prevSigIdx(tokens, i);
    const prev = prevIdx >= 0 ? tokens[prevIdx]! : null;
    const nextIdx = nextSigIdx(tokens, i + 1);
    const next = nextIdx >= 0 ? tokens[nextIdx]! : null;
    const afterDot = prev?.kind === "punct" && (prev.value === "." || prev.value === ":");

    // ── Class names in type position ─────────────────────────────────────
    // Before members, or `local bv: BodyVelocity` reads as a method call.
    const asType = (API_INDEX.classes as Record<string, ApiEntry>)[t.value];
    if (asType && isTypePosition(tokens, i, prevIdx)) {
      findings.push({ start: t.start, end: t.end, text: t.value, kind: "class", entry: asType });
      continue;
    }

    // ── Members: only after `.` or `:` ───────────────────────────────────
    if (afterDot) {
      // A method definition, or a call to one the block defines, is the author's own.
      if (isDefinitionSite(tokens, i) || ownMethods.has(t.value)) continue;

      // Access form matters: `event:wait()` is legacy, `task.wait()` is the fix.
      const isMethod = prev!.value === ":";
      const receiverIdx = prevSigIdx(tokens, prevIdx);
      const receiver = receiverIdx >= 0 ? tokens[receiverIdx]! : null;
      const receiverName = receiver?.value ?? "";

      // 1. Curated aliases, on any receiver; each is a legacy-only spelling.
      // 2. The dump, only when the receiver's class is known.
      let entry = (API_INDEX.members as Record<string, ApiEntry>)[t.value];
      if (!entry && receiver) {
        const cls = localTypes.get(receiverName) ?? GLOBAL_TYPES[receiverName];
        if (cls) entry = deprecatedOn(cls, t.value) ?? undefined!;
      }

      // 3. The docs' flag on library members like `table.getn`, when the receiver is the
      //    library itself, not a name the block declared.
      if (!entry && receiver && !isMethod && DOC_NAMESPACES.has(receiverName)) {
        const key = `${receiverName}.${t.value}`;
        if (
          DOC_DEPRECATED_LIB_MEMBERS.has(key) &&
          !localTypes.has(receiverName) &&
          !declared().has(receiverName)
        ) {
          entry = docsDeprecation(key);
        }
      }

      if (entry) {
        if (entry.access === "method" && !isMethod) continue;
        if (entry.access === "property" && isMethod) continue;
        // Deprecated only on some receivers (`LoadAnimation` on Humanoid): match by name.
        if (entry.onlyAfter) {
          const matches = entry.onlyAfter.some((r) =>
            receiverName.toLowerCase().includes(r.toLowerCase()),
          );
          if (!matches) continue;
        }
        findings.push({ start: t.start, end: t.end, text: t.value, kind: "member", entry });
      }
      continue;
    }

    // ── Globals: bare calls only ─────────────────────────────────────────
    // `wait(…)` counts; `local wait = …` is a shadow, not a use.
    // Curated index first, since it carries the replacement and reason.
    const entry =
      (API_INDEX.globals as Record<string, ApiEntry>)[t.value] ??
      (DOC_DEPRECATED_GLOBALS.has(t.value) ? docsDeprecation(t.value) : undefined);
    if (entry) {
      const isCall = next?.kind === "punct" && (next.value === "(" || next.value === "{");
      const isAssignedTo =
        next?.kind === "operator" && next.value === "=" && prev?.value !== "==";
      // The block's own names never count; asked last, as `declared()` is a full pass.
      if (isCall && !isAssignedTo && !declared().has(t.value)) {
        findings.push({ start: t.start, end: t.end, text: t.value, kind: "global", entry });
      }
      continue;
    }

    // ── Classes inside Instance.new("…") ─────────────────────────────────
    if (t.value === "Instance") {
      if (next?.value !== ".") continue;
      const nwIdx = nextSigIdx(tokens, nextIdx + 1);
      if (nwIdx < 0 || tokens[nwIdx]!.value !== "new") continue;
      const parenIdx = nextSigIdx(tokens, nwIdx + 1);
      if (parenIdx < 0 || tokens[parenIdx]!.value !== "(") continue;
      const argIdx = nextSigIdx(tokens, parenIdx + 1);
      if (argIdx < 0 || tokens[argIdx]!.kind !== "string") continue;
      const arg = tokens[argIdx]!;

      const className = stringValue(arg);
      const classEntry = (API_INDEX.classes as Record<string, ApiEntry>)[className];
      if (classEntry) {
        findings.push({
          start: arg.start,
          end: arg.end,
          text: className,
          kind: "class",
          entry: classEntry,
        });
      }

      // Parenting first makes every later property set replicate separately.
      const afterArgIdx = nextSigIdx(tokens, argIdx + 1);
      if (afterArgIdx >= 0 && tokens[afterArgIdx]!.value === ",") {
        // Span the whole `, parent` argument, which is what has to be deleted.
        let depth = 0;
        let end = tokens[afterArgIdx]!.end;
        for (let j = afterArgIdx; j < tokens.length; j++) {
          const tk = tokens[j]!;
          if (tk.value === "(") depth++;
          else if (tk.value === ")") {
            if (depth === 0) break;
            depth--;
          }
          if (tk.kind !== "whitespace") end = tk.end;
        }
        const p = API_INDEX.patterns.instanceNewParent;
        findings.push({
          start: tokens[afterArgIdx]!.start,
          end,
          text: "Instance.new(…, parent)",
          kind: "pattern",
          entry: { replacement: p.replacement, severity: p.severity, why: p.why },
        });
      }
      continue;
    }

  }

  // Overlaps would nest marks: keep the first, drop any that start inside it.
  findings.sort((a, b) => a.start - b.start);
  const merged: Finding[] = [];
  let lastEnd = -1;
  for (const f of findings) {
    if (f.start >= lastEnd) {
      merged.push(f);
      lastEnd = f.end;
    }
  }
  return merged;
}
