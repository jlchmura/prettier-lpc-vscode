import { Branch } from "../preprocessor/conditionals";
import { Comment, Directive, LexResult, Token } from "../preprocessor/lexer";
import { Variant } from "./core";

export interface Range {
  start: number;
  end: number;
}

/**
 * Source text that is not in the syntax tree and is put back by the printer: a
 * directive (with the lines it disables, if its branch is inactive) or a piece of code
 * that only makes sense once its macros are expanded.
 *
 * Prettier treats markers as comments, so one can be anywhere a comment can.
 */
export interface Marker extends Range {
  kind: "directive" | "code";
  /** identifies the marker in printed text. The same for a directive in every pass. */
  id: number;
  directive?: Directive;
  /** the branch the directive opens, if it is hidden */
  branch?: Branch;
}

/** Source text the way the parser is to see it, and what is needed to print it again. */
export interface MaskedSource {
  text: string;
  variant: Variant;
  /** what the parser sees. Every token has the offset it has in `text`. */
  masked: string;
  /** the tokens the parser sees */
  tokens: Token[];
  comments: Comment[];
  markers: Marker[];
  /** start offsets of words that are macros used as a modifier or type, before a declaration */
  leadingMacros: Set<number>;
  /** start offsets of macros that head a block, e.g. `FOREACH(x, arr) { ... }` */
  controlMacros: Set<number>;
  /** code the parser sees as a single string, by start offset: the offset it ends at */
  spans: Map<number, number>;
}

const RESERVED = new Set(
  (
    "int float string object lwobject mapping mixed closure struct class void status symbol " +
    "bytes buffer function promise coroutine lpctype " +
    "if else while do for foreach switch case default break continue return catch inherit " +
    "in ref new private protected public static visible nosave noshadow nomask varargs " +
    "deprecated virtual async await yield acatch time_expression decltype efun sefun"
  ).split(" ")
);
const TYPES = new Set(
  (
    "int float string object lwobject mapping mixed closure struct class void status symbol " +
    "bytes buffer function promise coroutine lpctype"
  ).split(" ")
);
const MODIFIERS = new Set(
  (
    "private protected public static visible nosave noshadow nomask varargs deprecated async"
  ).split(" ")
);
const isName = (t: Token | undefined) => t?.kind === "word" && !RESERVED.has(t.text);
const isType = (t: Token | undefined) => t?.kind === "word" && TYPES.has(t.text);
const isModifier = (t: Token | undefined) => t?.kind === "word" && MODIFIERS.has(t.text);
const isString = (t: Token | undefined) =>
  t?.kind === "string" || t?.kind === "template" || t?.kind === "textblock";
const isPunct = (t: Token | undefined, text: string) => t?.kind === "punct" && t.text === text;

/** Whether a name is, by convention, that of a macro */
export const isMacroName = (name: string) => /^_*[A-Z][A-Z0-9_]*$/.test(name);

/** Index of the bracket that closes the one at `open`, or -1 */
export function findClose(tokens: Token[], open: number): number {
  let depth = 0;
  for (let i = open; i < tokens.length; i++) {
    if (tokens[i].kind !== "punct") continue;
    const ch = tokens[i].text;
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") {
      if (--depth === 0) return i;
      if (depth < 0) return -1;
    }
  }
  return -1;
}

/** For every closing bracket, the index of its opening one */
function matchBrackets(tokens: Token[]): Map<number, number> {
  const result = new Map<number, number>();
  const stack: number[] = [];
  tokens.forEach((t, i) => {
    if (t.kind !== "punct") return;
    if (t.text === "(" || t.text === "[" || t.text === "{") stack.push(i);
    else if (t.text === ")" || t.text === "]" || t.text === "}") {
      const open = stack.pop();
      if (open !== undefined) result.set(i, open);
    }
  });
  return result;
}

/** The source with the code that is left as it is blanked out */
export function maskSource(
  lexed: LexResult,
  inactive: ReadonlySet<Branch>,
  opaque: readonly Range[],
  markerIds: Map<number, number>
): MaskedSource {
  const { text } = lexed;
  const markerId = (start: number) => {
    let id = markerIds.get(start);
    if (id === undefined) markerIds.set(start, (id = markerIds.size));
    return id;
  };

  const hidden: Range[] = [...opaque];
  for (const branch of inactive) {
    // with a comment that starts on the line of an `#if 0`
    const start = branch.disabled ? branch.directive.end : branch.bodyStart;
    if (branch.bodyEnd > branch.bodyStart) hidden.push({ start, end: branch.bodyEnd });
  }
  hidden.sort((a, b) => a.start - b.start || b.end - a.end);
  const isHidden = (r: Range) => hidden.some((h) => r.start >= h.start && r.start < h.end);

  const tokens = lexed.tokens.filter((t) => !isHidden(t));
  const comments = lexed.comments.filter((c) => !isHidden(c));
  const markers: Marker[] = [];

  const inactiveByDirective = new Map<Directive, Branch>();
  for (const b of inactive) inactiveByDirective.set(b.directive, b);

  for (const directive of lexed.directives) {
    if (isHidden(directive)) continue;
    const branch = inactiveByDirective.get(directive);
    let end = directive.end;
    if (branch) {
      const body = text.substring(branch.bodyStart, branch.bodyEnd);
      if (body.trim()) end = branch.bodyStart + body.trimEnd().length;
    }
    markers.push({
      kind: "directive",
      id: markerId(directive.start),
      directive,
      branch,
      start: directive.start,
      end,
    });
  }
  for (const r of opaque) {
    const inside = hidden.some(
      (h) => h !== r && h.start <= r.start && h.end >= r.end && !opaque.includes(h)
    );
    if (!inside) markers.push({ kind: "code", id: markerId(r.start), start: r.start, end: r.end });
  }
  markers.sort((a, b) => a.start - b.start);

  // without marks left by old editors
  const source = text.replace(/[\ufeff\x1a]/g, " ");
  let masked = "";
  let pos = 0;
  for (const r of hidden) {
    if (r.end <= pos || !opaque.includes(r)) continue;
    masked += source.substring(pos, r.start) + source.substring(Math.max(pos, r.start), r.end).replace(/[^\n]/g, " ");
    pos = r.end;
  }
  masked += source.substring(pos);

  return {
    text,
    variant: lexed.variant,
    masked,
    tokens,
    comments,
    markers,
    leadingMacros: new Set(),
    controlMacros: new Set(),
    spans: new Map(),
  };
}

/**
 * Makes the uses of macros that are not valid on their own acceptable to the parser.
 * Macros are not expanded: their definitions are often in files that aren't at hand, and
 * it is the macro that has to be printed.
 */
export function maskMacroUses(source: MaskedSource): MaskedSource {
  const { tokens } = source;
  const chars = source.masked.split("");
  const write = (pos: number, s: string) => {
    for (let i = 0; i < s.length; i++) chars[pos + i] = s[i];
  };
  const leadingMacros = new Set<number>();
  const controlMacros = new Set<number>();
  const spans = new Map<number, number>();

  const openOf = matchBrackets(tokens);
  const replace = (t: Token, s: string) => write(t.start, s.padEnd(t.text.length));
  const trivia = [...source.comments, ...source.markers];
  /** Position of white space after `pos`, before the next token, that means nothing. Or -1 */
  const findSpace = (pos: number, end: number): number => {
    if (pos < end && !/[\/#]/.test(source.text.substring(pos, end))) return pos;
    while (pos < end) {
      const inside = trivia.find((t) => pos >= t.start && pos < t.end);
      if (inside) {
        pos = inside.end;
        // the line break is part of it
        if (inside.kind !== "block") pos = Math.max(pos, source.text.indexOf("\n", pos)) + 1;
      } else if (/^\n[ \t]*#/.test(source.text.substring(pos, end))) {
        pos++;
        while (source.text[pos] !== "#") pos++;
      } else {
        return pos;
      }
    }
    return -1;
  };

  /** Joins two adjacent operands that the preprocessor makes a string of */
  const join = (a: Token, b: Token) => {
    const space = findSpace(a.end, b.start);
    if (space >= 0) {
      write(space, "+");
    } else if (isPunct(a, ")")) {
      // the call of a macro is made a string, as adjacent strings need nothing between them
      const start = tokens[openOf.get(tokens.indexOf(a))! - 1].start;
      write(start, `"${"_".repeat(a.end - start - 2)}"`);
      spans.set(start, a.end);
    } else {
      const name = a.kind === "word" ? a : b;
      if (name.text.length > 1) write(name.start, `"${"_".repeat(name.text.length - 2)}"`);
    }
  };

  // open brackets around the current token
  const stack: Token[] = [];
  let braces = 0;
  let statementStart = true;

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const prev = tokens[i - 1];
    const next = tokens[i + 1];
    // the bracket around what comes after the token
    const outer = isPunct(t, ")") ? stack[stack.length - 2] : stack[stack.length - 1];
    const inExpression = !!outer && (!isPunct(outer, "{") || isArrayBrace(tokens, outer));
    const inParameters = braces === 0 && stack.length === 1 && isPunct(stack[0], "(");

    if (isName(t) && next) {
      // TYPE name, TYPE *name
      let nameIdx = i + 1;
      while (isPunct(tokens[nameIdx], "*")) nameIdx++;
      const after = tokens[nameIdx + 1];
      const stars = nameIdx - i - 1;
      const declares =
        isName(tokens[nameIdx]) &&
        after?.kind === "punct" &&
        (statementStart
          ? /^[;,=]$/.test(after.text) || (after.text === "(" && (braces === 0 || stars > 0))
          : inParameters && /^(,|\)|\.\.\.|=|:)$/.test(after.text) && /^[(,]$/.test(prev?.text));
      if (declares) {
        if (t.text.length >= 3) replace(t, "int");
        else {
          replace(t, "");
          leadingMacros.add(t.start);
        }
        statementStart = false;
        continue;
      }
      // MODIFIER int x
      if (statementStart && (isType(next) || isModifier(next)) && !isPunct(tokens[i + 2], "(")) {
        replace(t, "");
        leadingMacros.add(t.start);
        continue;
      }
      // ONE_EXIT("room/church", "south", ...) as a declaration
      if (statementStart && braces === 0 && isPunct(next, "(") && hasExpressionArguments(tokens, i + 1)) {
        if (t.text.length > 1) write(t.start, `"${"_".repeat(t.text.length - 2)}"`);
      }
      // FOREACH(x, arr) { ... }
      if (statementStart && braces > 0 && isPunct(next, "(") && t.text.length > 1) {
        const close = findClose(tokens, i + 1);
        if (close > i + 2 && isPunct(tokens[close + 1], "{")) {
          replace(t, "if");
          controlMacros.add(t.start);
        }
      }
    }

    if (next) {
      const isCall = isPunct(t, ")") && isName(tokens[(openOf.get(i) ?? 0) - 1]);
      const ident = tokens[(openOf.get(i) ?? 0) - 1];
      if (
        (isString(t) && isName(next) && !isObjectName(tokens, i)) ||
        (isString(next) && isName(t) && t.text !== "in") ||
        (isString(next) && isCall && (inExpression || isSameLine(t, next)))
      ) {
        join(t, next);
      } else if (inExpression && isName(next) && isMacroName(next.text)) {
        // RED BOLD, COLOR(1) BOLD
        if ((isName(t) && isMacroName(t.text)) || (isCall && isMacroName(ident.text))) join(t, next);
      }
      // `if (x) MACRO else ...`
      if (next.kind === "word" && next.text === "else" && !isPunct(t, ";") && !isPunct(t, "}")) {
        const space = findSpace(t.end, next.start);
        if (space >= 0) write(space, ";");
      }
    }

    if (t.kind === "punct") {
      if (t.text === "(" || t.text === "[" || t.text === "{") stack.push(t);
      else if (t.text === ")" || t.text === "]" || t.text === "}") stack.pop();
      // ({ is no block
      if (t.text === "{" && !isPunct(prev, "(")) braces++;
      else if (t.text === "}" && !isPunct(next, ")")) braces = Math.max(0, braces - 1);
    }
    const inBlock = isPunct(stack[stack.length - 1], "{");
    statementStart =
      (inBlock && t.text === "else") ||
      // after a condition, or the use of a macro
      (inBlock && isPunct(t, ")") && !!next && next.start > t.end) ||
      (t.kind === "punct" && /^[;{}]$/.test(t.text) && !isPunct(stack[stack.length - 1], "(")) ||
      (statementStart && isModifier(t));
  }
  return { ...source, masked: chars.join(""), leadingMacros, controlMacros, spans };
}

const isSameLine = (a: Token, b: Token) => b.start - a.end <= 1;

/** Whether the list opened at `open` holds values, so it can't be a list of parameters */
function hasExpressionArguments(tokens: Token[], open: number) {
  const close = findClose(tokens, open);
  let depth = 0;
  for (let i = open; i < close; i++) {
    const t = tokens[i];
    if (isPunct(t, "(") || isPunct(t, "[") || isPunct(t, "{")) depth++;
    else if (isPunct(t, ")") || isPunct(t, "]") || isPunct(t, "}")) depth--;
    if (depth !== 1 || !(isPunct(t, "(") || isPunct(t, ","))) continue;
    const value = tokens[i + 1];
    if (isString(value) || value.kind === "number" || value.kind === "closure") return true;
    if (isPunct(value, "(") || isPunct(value, "-") || isPunct(value, "!")) return true;
    const after = tokens[i + 2];
    if (isName(value) && after?.kind === "punct" && /^(\(|\[|->|\.|[-+\/%?]|==|!=|&&|\|\|)$/.test(after.text)) return true;
  }
  return false;
}

/** Whether a brace is that of an array, `({` */
function isArrayBrace(tokens: Token[], brace: Token) {
  const prev = tokens[lowerBound(tokens, brace.start) - 1];
  return isPunct(prev, "(");
}

/** Index of the first token at or after a position */
export function lowerBound(tokens: Token[], pos: number): number {
  let lo = 0;
  let hi = tokens.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (tokens[mid].start < pos) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** `object "/std/room" name` */
function isObjectName(tokens: Token[], i: number) {
  const prev = tokens[i - 1];
  return prev?.kind === "word" && /^(lw)?object$/.test(prev.text);
}
