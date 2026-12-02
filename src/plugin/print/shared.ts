import * as lpc from "@lpc-lang/core";
import { AstPath, Doc } from "prettier";
import { builders } from "prettier/doc";
import type { LPCOptions } from "..";
import { LpcNode, ParsedSource, SourceComment } from "../../parser";
import { Token } from "../../preprocessor/lexer";

/**
 * The kinds of nodes, as they are in the version of the parser that runs. It declares them as
 * constants, which would be compiled in.
 */
export const SyntaxKind = (lpc as any).SyntaxKind as {
  readonly [K in keyof typeof lpc.SyntaxKind]: number;
};

const { join, literalline, literallineWithoutBreakParent } = builders as typeof builders & {
  literallineWithoutBreakParent: Doc;
};

/** What printing needs to know, besides the node at hand */
export interface PrintContext {
  source: ParsedSource;
  options: LPCOptions;
  /** add semicolons left out at the end of a block or file */
  addSemicolons: boolean;
}

export type PrintChild = (path: AstPath<any>) => Doc;

/** Prints the node at `path` */
export type PrintNode<T = any> = (
  node: T,
  path: AstPath<any>,
  print: PrintChild,
  ctx: PrintContext
) => Doc;

/** Text that may span lines, printed without indentation being added to them */
export function printVerbatim(text: string): Doc {
  const lines = text.split("\n");
  return lines.length === 1 ? text : join(literalline, lines);
}

/** Text of a literal. Line breaks in it don't make the code around it break. */
export function printLiteralText(text: string): Doc {
  const lines = text.split("\n");
  return lines.length === 1 ? text : join(literallineWithoutBreakParent, lines);
}

/** Prints the items of a list that are there (the parser makes up nodes for missing code) */
export function mapNodes(path: AstPath<any>, print: PrintChild, name: string): Doc[] {
  const list = path.getValue()[name];
  return list ? path.map((p) => print(p), name) : [];
}

/** Prints tokens on one line, spaced as in a declaration */
export function printTokens(tokens: readonly Token[]): string {
  let out = "";
  tokens.forEach((t, i) => {
    const prev = tokens[i - 1];
    if (prev && needsSpace(prev, t)) out += " ";
    out += t.text;
  });
  return out;
}

const isWordLike = (t: Token) => t.kind !== "punct";

function needsSpace(a: Token, b: Token): boolean {
  if (b.text === "," || b.text === "..." || b.text === ";") return false;
  if (a.text === ",") return true;
  if (a.text === "::" || b.text === "::") return false;
  // <<int|string>*>* would be a shift
  if ((a.text === "<" && b.text === "<") || (a.text === ">" && b.text === ">")) return true;
  if (a.text === "|" || b.text === "|" || a.text === "<" || b.text === ">") return false;
  if (b.text === "<") return isWordLike(a) && a.text !== "promise";
  if (b.text === "*" || b.text === "&") return isWordLike(a) || a.text === ">";
  if (a.text === "*" || a.text === "&") return false;
  if (a.text === ">") return isWordLike(b);
  if (isWordLike(a) && isWordLike(b)) return true;
  return false;
}

/** Whether a node is there only for the parser's purposes, e.g. around implied concatenation */
export function isSyntheticParen(node: LpcNode, ctx: PrintContext): boolean {
  if (node.kind !== SyntaxKind.ParenthesizedExpression) return false;
  const { source } = ctx;
  const inner = (node as any).expression as LpcNode;
  return source.start(inner) === source.start(node);
}

/** The text between two positions of the source, with comments and spacing as they are */
export const sourceText = (ctx: PrintContext, start: number, end: number) =>
  ctx.source.text.substring(start, end);

export const hasNewlineBetween = (ctx: PrintContext, start: number, end: number) =>
  sourceText(ctx, start, end).includes("\n");

export function hasComments(node: LpcNode | undefined, test: (c: SourceComment) => boolean = () => true) {
  return !!node?.comments?.some(test);
}
