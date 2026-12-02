import { Directive, lex, LexResult } from "../preprocessor/lexer";

interface Item {
  key: string;
  isDirective: boolean;
  pos: number;
}

/** Text of a directive, without what may change when it is formatted */
function directiveKey(d: Directive): string {
  const code = d.arg.replace(/\\\n/g, " \n");
  const { tokens, comments } = lex(code);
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
    ...lexed.directives.map((d) => ({ key: directiveKey(d), isDirective: true, pos: d.start })),
    ...lexed.disabled.map((d) => ({
      key: lexed.text.substring(d.start, d.end).trimEnd(),
      isDirective: true,
      pos: d.start,
    })),
  ].sort((a, b) => a.pos - b.pos);
}

const commentSignature = (lexed: LexResult) =>
  lexed.comments.map((c) => c.text.replace(/[\s*]+/g, "")).sort();

/**
 * Offset in `source` of the first code that `formatted` has changed, or -1 if there is none.
 *
 * The formatter may add and remove trailing commas in arrays and mappings. In a whole file,
 * but not in a macro, it may remove stray semicolons, and add the last one of a block.
 */
export function findChange(source: string, formatted: string, isFragment = false): number {
  const before = lex(source);
  const after = lex(formatted);
  const signature = (lexed: LexResult) => {
    const items = dropTrailingCommas(tokenSequence(lexed));
    return isFragment ? items : dropSemicolons(items);
  };
  const a = signature(before);
  const b = signature(after);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i]?.key !== b[i]?.key) return (a[i] ?? a[a.length - 1])?.pos ?? 0;
  }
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
