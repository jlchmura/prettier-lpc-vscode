import { Variant } from "../parser/core";
import { Directive, lex, LexResult } from "../preprocessor/lexer";

interface Item {
  key: string;
  isDirective: boolean;
  pos: number;
}

/** Text of a directive, without what may change when it is formatted */
function directiveKey(d: Directive, variant: Variant): string {
  const code = d.arg.replace(/\\\n/g, " \n");
  const { tokens, comments } = lex(code, variant);
  const keys = dropTrailingCommas(tokens.map((t) => ({ key: t.text, isDirective: false, pos: t.start })));
  const text = [...keys.map((k) => k.key), ...comments.map((c) => c.text.replace(/\s+/g, ""))];
  // a macro without a list of parameters is not the same as one with
  const hasParameters = /^\s*[\w$]+\(/.test(d.arg);
  return `#${d.name}${hasParameters ? "()" : ""} ${text.join(" ")}`;
}

const isClosing = (key: string | undefined) => key === "}" || key === "]";

/** Leaves out the commas that arrays and mappings may end with */
function dropTrailingCommas(items: Item[]): Item[] {
  let next: string | undefined;
  let afterNext: string | undefined;
  return items
    .reverse()
    .filter((item) => {
      if (item.isDirective) return true;
      if (item.key === "," && isClosing(next) && afterNext === ")") return false;
      afterNext = next;
      next = item.key;
      return true;
    })
    .reverse();
}

const CAN_PRECEDE_VALUE = /^(return|\(|,|([-+*\/%&|^]|<<|>>|>>>|&&|\|\||\?\?)?=)$/;

/** Leaves out parentheses that have nothing but an array or mapping in them: `x = (({ 1 }))` */
function dropParens(items: Item[]): { items: Item[]; pairs: number } {
  const closeOf = new Map<number, number>();
  const stack: number[] = [];
  items.forEach(({ key, isDirective }, i) => {
    if (isDirective) return;
    if (/^[([{]$/.test(key)) stack.push(i);
    else if (/^[)\]}]$/.test(key)) {
      const open = stack.pop();
      if (open !== undefined) closeOf.set(open, i);
    }
  });
  const isCode = (i: number, pattern: RegExp) => !!items[i] && !items[i].isDirective && pattern.test(items[i].key);
  const dropped = new Set<number>();
  // from the inside out
  for (let i = items.length - 1; i > 0; i--) {
    const close = closeOf.get(i);
    if (close === undefined || !isCode(i, /^\($/) || !isCode(i + 1, /^\($/)) continue;
    if (closeOf.get(i + 1) !== close - 1) continue;
    const isDelimited = isCode(i + 2, /^[{[]$/) && closeOf.get(i + 2) === close - 2;
    if (!isDelimited && !dropped.has(i + 1)) continue;
    // of parentheses in parentheses, the inner ones go if the outer ones do
    if (isCode(i - 1, CAN_PRECEDE_VALUE)) {
      dropped.add(i);
      dropped.add(close);
    }
  }
  return { items: items.filter((_, i) => !dropped.has(i)), pairs: dropped.size / 2 };
}

/** Leaves out stray semicolons, and those at the end of a block */
function dropSemicolons(items: Item[]): Item[] {
  let previous: string | undefined;
  const withoutStray = items.filter((item) => {
    if (item.isDirective) return true;
    if (item.key === ";" && (previous === undefined || /^[;{}]$/.test(previous))) return false;
    previous = item.key;
    return true;
  });
  let next: string | undefined;
  return withoutStray
    .reverse()
    .filter((item) => {
      if (item.isDirective) return true;
      if (item.key === ";" && (next === undefined || next === "}")) return false;
      next = item.key;
      return true;
    })
    .reverse();
}

/** Semicolons after the end of a statement */
const straySemicolons = (lexed: LexResult) =>
  lexed.tokens.filter((t, i) => t.text === ";" && /^[;{}]$/.test(lexed.tokens[i - 1]?.text ?? ""));

/** The tokens and directives of a source, in order. */
function tokenSequence(lexed: LexResult): Item[] {
  return [
    ...lexed.tokens.map((t) => ({ key: t.text, isDirective: false, pos: t.start })),
    ...lexed.directives.map((d) => ({ key: directiveKey(d, lexed.variant), isDirective: true, pos: d.start })),
    ...lexed.disabled.map((d) => ({
      key: lexed.text.substring(d.start, d.end).trimEnd(),
      isDirective: true,
      pos: d.start,
    })),
  ].sort((a, b) => a.pos - b.pos);
}

/** How often each character is in a text, apart from those that may be added and removed */
function countCharacters(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const ch of text.replace(/[\s\x1a,;*\\]+/g, "")) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  return counts;
}

/**
 * Whether the same characters are in two texts, but for some pairs of parentheses that the
 * second doesn't have. This doesn't depend on how they are lexed.
 */
function hasSameCharacters(a: string, b: string, droppedPairs: number): boolean {
  const before = countCharacters(a);
  const after = countCharacters(b);
  for (const ch of droppedPairs ? "()" : "") after.set(ch, (after.get(ch) ?? 0) + droppedPairs);
  return before.size === after.size && [...before].every(([ch, count]) => after.get(ch) === count);
}

const commentSignature = (lexed: LexResult) =>
  lexed.comments.map((c) => c.text.replace(/[\s*]+/g, "")).sort();

/**
 * Offset in `source` of the first code that `formatted` has changed, or -1 if there is none.
 *
 * The formatter may add and remove trailing commas in arrays and mappings. In a whole file,
 * but not in a macro, it may remove stray semicolons and parentheses around a whole array or
 * mapping, and add the last semicolon of a block.
 */
export function findChange(source: string | LexResult, formatted: string, isFragment = false): number {
  const before = typeof source === "string" ? lex(source) : source;
  const after = lex(formatted, before.variant);
  const signature = (lexed: LexResult) => {
    const items = dropTrailingCommas(tokenSequence(lexed));
    if (isFragment) return { items, pairs: 0 };
    const { items: code, pairs } = dropParens(items);
    return { items: dropSemicolons(code), pairs };
  };
  const { items: a, pairs } = signature(before);
  const { items: b, pairs: pairsLeft } = signature(after);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i]?.key !== b[i]?.key) return (a[i] ?? a[a.length - 1])?.pos ?? 0;
  }
  // parentheses may only go
  if (pairsLeft > pairs) return before.tokens[0]?.start ?? 0;
  if (!hasSameCharacters(before.text, formatted, pairs - pairsLeft)) return before.tokens[0]?.start ?? 0;
  // stray semicolons may only go
  const added = straySemicolons(after);
  const strays = straySemicolons(before);
  if (added.length > strays.length) return before.tokens[0]?.start ?? 0;

  const commentsBefore = commentSignature(before);
  const commentsAfter = commentSignature(after);
  for (let i = 0; i < Math.max(commentsBefore.length, commentsAfter.length); i++) {
    if (commentsBefore[i] !== commentsAfter[i]) {
      const lost = before.comments.find((c) => c.text.replace(/[\s*]+/g, "") === commentsBefore[i]);
      return lost?.start ?? 0;
    }
  }
  return -1;
}
