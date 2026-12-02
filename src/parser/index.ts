import type * as lpc from "@lpc-lang/core";
import { Branch } from "../preprocessor/conditionals";
import { Comment, lex, LexResult, Token } from "../preprocessor/lexer";
import { parsePreserving, SyntaxProblem, Variant, VARIANTS } from "./core";
import { lowerBound, Marker, MaskedSource, maskMacroUses, maskSource, Range } from "./mask";

export type { SyntaxProblem };

/** A position in the source, for prettier's code frames. Lines and columns are 1-based. */
export interface SourceLocation {
  start: { line: number; column: number };
}

/** Thrown for source text the parser can't make sense of. */
export class ParserError extends Error {
  constructor(message: string, public readonly loc: SourceLocation, public readonly offset: number) {
    super(`${message} (${loc.start.line}:${loc.start.column})`);
    this.name = "ParserError";
  }

  static at(text: string, problem: SyntaxProblem): ParserError {
    const before = text.substring(0, problem.start);
    const line = before.split("\n").length;
    const column = problem.start - before.lastIndexOf("\n");
    return new ParserError(problem.message, { start: { line, column } }, problem.start);
  }
}

/** A comment, or a marker that stands in for one. Attached to nodes by prettier. */
export type SourceComment = (Comment | Marker) & {
  printed?: boolean;
  leading?: boolean;
  trailing?: boolean;
  /** where a comment that prettier doesn't place belongs within its node */
  placement?: string;
};

/** A syntax node of the language server's parser, with the comments prettier attached to it */
export type LpcNode = lpc.Node & {
  comments?: SourceComment[];
};

/** A parsed source file, with lookups of the tokens the syntax tree leaves out. */
export class ParsedSource {
  private readonly startIndex = new Map<lpc.Node, number>();

  constructor(
    public readonly source: MaskedSource,
    public readonly file: lpc.SourceFile,
    public readonly problems: SyntaxProblem[]
  ) {}

  get text() {
    return this.source.text;
  }

  get tokens() {
    return this.source.tokens;
  }

  /** Index of the first token at or after a position */
  tokenIndexAt(pos: number): number {
    return lowerBound(this.tokens, pos);
  }

  firstTokenIndex(node: lpc.Node): number {
    let index = this.startIndex.get(node);
    if (index === undefined) {
      index = this.tokenIndexAt(node.pos);
      const { tokens, leadingMacros } = this.source;
      while (index > 0 && leadingMacros.has(tokens[index - 1].start)) index--;
      this.startIndex.set(node, index);
    }
    return index;
  }

  /** Start of a node's first token */
  start(node: lpc.Node): number {
    const token = this.tokens[this.firstTokenIndex(node)];
    return token && token.start < node.end ? token.start : node.end;
  }

  /** End of a node's last token */
  end(node: lpc.Node): number {
    const token = this.tokens[this.tokenIndexAt(node.end) - 1];
    return token && token.end > this.start(node) ? Math.max(token.end, 0) : node.end;
  }

  isMissing(node: lpc.Node | undefined): boolean {
    return !node || this.start(node) >= node.end;
  }

  tokensIn(start: number, end: number): Token[] {
    return this.tokens.slice(this.tokenIndexAt(start), this.tokenIndexAt(end));
  }

  tokensOf(node: lpc.Node): Token[] {
    return this.tokensIn(this.start(node), node.end);
  }

  firstToken(node: lpc.Node): Token | undefined {
    return this.tokens[this.firstTokenIndex(node)];
  }

  /** The first token after a node */
  tokenAfter(node: lpc.Node): Token | undefined {
    return this.tokens[this.tokenIndexAt(node.end)];
  }
}

/** The tokens of lexed source as the other driver reads them */
const tokensFor = new WeakMap<LexResult, LexResult>();
function asVariant(lexed: LexResult, variant: Variant): LexResult {
  if (variant === lexed.variant) return lexed;
  let result = tokensFor.get(lexed);
  if (!result) {
    tokensFor.set(lexed, (result = { ...lexed, variant, tokens: lex(lexed.text, variant).tokens }));
  }
  return result;
}

/**
 * Parses lexed source, as it is compiled with certain branches of its `#if`s left out, for
 * whichever driver it is written for.
 */
export function parseLexed(
  lexed: LexResult,
  inactive: ReadonlySet<Branch> = new Set(),
  opaque: readonly Range[] = [],
  markerIds: Map<number, number> = new Map()
): ParsedSource {
  const hidden = new Set([...inactive].map((b) => b.directive.start));
  const parse = (source: MaskedSource) => {
    const isParsed =
      source.masked === lexed.text && source.variant === lexed.variant && !hidden.size && !lexed.parsed.problems.length;
    const { file, problems } = isParsed
      ? lexed.parsed
      : parsePreserving(source.masked, [source.variant], (d) => !hidden.has(d.pos));
    return new ParsedSource(source, file, problems);
  };

  // a branch may be for another driver than the rest of the file
  let first: ParsedSource | undefined;
  for (const variant of [lexed.variant, ...VARIANTS.filter((v) => v !== lexed.variant)]) {
    const source = maskSource(asVariant(lexed, variant), inactive, opaque, markerIds);
    const masked = parse(maskMacroUses(source));
    if (!masked.problems.length) return masked;
    // what looks like the use of a macro may be none
    const plain = parse(source);
    if (!plain.problems.length) return plain;
    first ??= masked;
  }
  return first!;
}

/** Parses source text, as it is compiled when every branch of its `#if`s is taken. */
export const parseLpc = (text: string): ParsedSource => parseLexed(lex(text));
