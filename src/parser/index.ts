import * as lpc from "@lpc-lang/core";
import { Comment, lex, Token } from "../preprocessor/lexer";
import { Branch } from "../preprocessor/conditionals";
import { lowerBound, Marker, MaskedSource, maskSource } from "./mask";

export interface SyntaxProblem {
  message: string;
  start: number;
  length: number;
}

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

// not compiled in, see SyntaxKind in ../plugin/print/shared
const { LanguageVariant, ScriptKind, ScriptTarget, JSDocParsingMode, SyntaxKind } = lpc as any;

const PARSE_OPTIONS: lpc.CreateSourceFileOptions & { jsDocParsingMode: lpc.JSDocParsingMode } = {
  languageVersion: ScriptTarget.LPC,
  jsDocParsingMode: JSDocParsingMode.ParseNone,
  globalIncludes: [],
  configDefines: new Map(),
  // directives are hidden from the parser, so there is never anything to include
  fileHandler: undefined as any,
};

function parseVariant(source: MaskedSource, variant: lpc.LanguageVariant): ParsedSource {
  const file = lpc.createSourceFile(
    "/file.c",
    source.masked,
    PARSE_OPTIONS,
    /*setParentNodes*/ false,
    ScriptKind.LPC,
    variant
  );
  const diagnostics: readonly any[] = (file as any).parseDiagnostics ?? [];
  const problems = diagnostics
    .filter((d) => !IGNORED_DIAGNOSTICS.has(d.code))
    .map((d) => ({
      message:
        typeof d.messageText === "string" ? d.messageText : String(d.messageText?.messageText),
      start: Math.min(d.start ?? 0, source.text.length),
      length: d.length ?? 0,
    }));
  return new ParsedSource(source, file, problems);
}

/** The parser may fail on text that isn't LPC at all */
function tryParseVariant(source: MaskedSource, variant: lpc.LanguageVariant): ParsedSource {
  try {
    return parseVariant(source, variant);
  } catch (e) {
    const empty = { kind: SyntaxKind.SourceFile, pos: 0, end: source.text.length, statements: [] };
    const message = `Unable to parse: ${e instanceof Error ? e.message : e}`;
    return new ParsedSource(source, empty as any, [
      { message, start: 0, length: 0 },
    ]);
  }
}

/** Complaints about code that a driver would not compile, but that is well-formed */
const IGNORED_DIAGNOSTICS = new Set<number>(
  [
    "case_or_default_expected",
    "FluffOS_only_allows_local_variable_declarations_before_the_first_case",
    "FluffOS_requires_a_switch_s_local_variables_to_be_declared_before_the_first_case_or_inside_a_block",
    "Illegal_struct_name_qualifier_0",
    "Operator_0_is_not_supported_in_LDMud",
  ].map((name) => (lpc as any).Diagnostics?.[name]?.code ?? -1)
);

/** Parses masked source for whichever driver it is written for. */
export function parseMasked(source: MaskedSource): ParsedSource {
  const ldmud = tryParseVariant(source, LanguageVariant.LDMud);
  if (!ldmud.problems.length) return ldmud;
  const fluffos = tryParseVariant(source, LanguageVariant.FluffOS);
  return fluffos.problems.length < ldmud.problems.length ? fluffos : ldmud;
}

/** Parses source text, as it is compiled when every branch of its `#if`s is taken. */
export function parseLpc(text: string, inactive: ReadonlySet<Branch> = new Set()): ParsedSource {
  return parseMasked(maskSource(lex(text), inactive, [], new Map()));
}
