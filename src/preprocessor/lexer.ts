/**
 * Splits LPC source into tokens, comments and preprocessor directives, none of which is acted on.
 *
 * The scanner is the language server's. What it reads is regrouped here to what the formatter
 * handles as one: a closure, a template, a quoted symbol.
 */
import * as lpc from "@lpc-lang/core";
import { CoreResult, parsePreserving, Variant, VARIANTS } from "../parser/core";

export type TokenKind =
  | "word"
  | "number"
  | "string"
  | "textblock" // FluffOS @TEXT ... TEXT
  | "template" // FluffOS `...${}...`
  | "char"
  | "symbol" // 'foo
  | "closure" // #'foo, #'[..<]
  | "quote" // the quote of a quoted array: '({ })
  | "punct";

export interface Token {
  kind: TokenKind;
  text: string;
  start: number;
  end: number;
}

export interface Comment {
  kind: "line" | "block";
  text: string;
  start: number;
  end: number;
}

export interface Directive {
  kind: "directive";
  /** the directive's name, without the # */
  name: string;
  /** source text of the whole logical line, from # to the end of the last line */
  text: string;
  /** text after the name. Starts at `argStart` */
  arg: string;
  argStart: number;
  start: number;
  end: number;
}

/** The disabled lines of an `#if 0`. They need not be valid code, so they are never tokenized. */
export interface DisabledCode {
  kind: "disabled";
  start: number;
  end: number;
}

export interface LexResult {
  text: string;
  /** the driver whose tokens these are */
  variant: Variant;
  /** the syntax tree, of the text as it is */
  parsed: CoreResult;
  tokens: Token[];
  comments: Comment[];
  directives: Directive[];
  disabled: DisabledCode[];
}

// longest first
const PUNCTUATION = [
  ">>>=",
  "<<=",
  ">>=",
  ">>>",
  "&&=",
  "||=",
  "??=",
  "...",
  "!==",
  "===",
  "->",
  "::",
  "++",
  "--",
  "&&",
  "||",
  "==",
  "!=",
  "<=",
  ">=",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "&=",
  "|=",
  "^=",
  "<<",
  ">>",
  "??",
  "?.",
  "=>",
  "..",
];

// not compiled in, see SyntaxKind in ../plugin/print/shared
const K = (lpc as any).SyntaxKind as { readonly [K in keyof typeof lpc.SyntaxKind]: number };

const isWord = (text: string) => /^[\p{L}\p{N}_$]/u.test(text);
const isQuotes = (text: string) => /^'+$/.test(text);
/** a byte order mark, or the end-of-file mark left by old editors */
const isBlank = (text: string) => /^[\s﻿\x1a]*$/.test(text);

export const isConditionalStart = (name: string) =>
  name === "if" || name === "ifdef" || name === "ifndef";

/** A directive's argument as the preprocessor reads it: without comments and continued lines */
export function plainArgument(d: Directive): string {
  const code = d.arg.replace(/\\\n/g, " ");
  let out = "";
  let pos = 0;
  for (const c of lex(code).comments) {
    out += `${code.substring(pos, c.start)} `;
    pos = c.end;
  }
  return (out + code.substring(pos)).replace(/\s+/g, " ").trim();
}

/** Splits source text, as it is read by whichever driver it is written for, or by the given one. */
export function lex(text: string, variant?: Variant): LexResult {
  return regroup(text, parsePreserving(text, variant === undefined ? VARIANTS : [variant]));
}

function regroup(text: string, parsed: CoreResult): LexResult {
  const tokens: Token[] = [];
  const comments: Comment[] = [];
  const directives: Directive[] = [];
  const disabled: DisabledCode[] = [];

  const read = parsed.file.preservedTokens ?? [];
  const textOf = (i: number) => text.substring(read[i].pos, read[i].end);
  /** whether a token follows the one before it with nothing between them */
  const isAdjacent = (i: number) => i < read.length && read[i].pos === read[i - 1].end;
  const push = (kind: TokenKind, start: number, end: number) =>
    tokens.push({ kind, text: text.substring(start, end), start, end });
  const isPunct = (i: number) => classify(read[i].kind, textOf(i)) === "punct";

  let i = 0;
  while (i < read.length) {
    const { kind, pos: start } = read[i];
    let { end } = read[i];
    const first = i++;

    switch (kind) {
      case K.SingleLineCommentTrivia:
      case K.MultiLineCommentTrivia: {
        const body = kind === K.SingleLineCommentTrivia ? textOf(first).trimEnd() : textOf(first);
        comments.push({
          kind: kind === K.SingleLineCommentTrivia ? "line" : "block",
          text: body,
          start,
          end: start + body.length,
        });
        continue;
      }
      case K.DirectiveTrivia:
        continue;
      case K.SkippedBranchTrivia:
        if (end > start) disabled.push({ kind: "disabled", start, end });
        continue;
      case K.TemplateHead: {
        let depth = 1;
        while (i < read.length && depth > 0) {
          if (read[i].kind === K.TemplateHead) depth++;
          else if (read[i].kind === K.TemplateTail) depth--;
          end = read[i++].end;
        }
        push("template", start, end);
        continue;
      }
      case K.LambdaToken:
        if (text[start] === "#") {
          // the name or operator of a closure
          if (isAdjacent(i) && read[i].kind === K.ClosureOperatorToken) end = read[i++].end;
          else while (isAdjacent(i) && (isWord(textOf(i)) || textOf(i) === "::")) end = read[i++].end;
          push("closure", start, end);
          continue;
        }
        break;
      case K.StringizedIdentifier:
        // only in the body of a macro
        push("punct", start, start + 1);
        push("word", start + 1, end);
        continue;
    }

    const token = textOf(first);
    if (isBlank(token)) continue;
    const tokenKind = classify(kind, token) ?? "punct";
    if (tokenKind === "quote") {
      while (isAdjacent(i) && isQuotes(textOf(i))) end = read[i++].end;
      if (isAdjacent(i) && isWord(textOf(i))) push("symbol", start, read[i++].end);
      else for (let pos = start; pos < end; pos++) push("quote", pos, pos + 1);
    } else if (tokenKind !== "punct") {
      push(tokenKind, start, end);
    } else {
      // brackets and operators are split alike wherever they are
      while (isAdjacent(i) && isPunct(i)) end = read[i++].end;
      for (let pos = start; pos < end; ) {
        const punct = PUNCTUATION.find((p) => pos + p.length <= end && text.startsWith(p, pos));
        const length = punct?.length ?? 1;
        if (!isBlank(text[pos])) push("punct", pos, pos + length);
        pos += length;
      }
    }
  }

  for (const d of parsed.file.preservedDirectives ?? []) {
    // a backslash at the end of the last line continues it with nothing
    const isContinued = text[d.end - 1] === "\\" && text[d.end] === "\n";
    directives.push({
      kind: "directive",
      name: d.name,
      text: text.substring(d.pos, d.end),
      arg: text.substring(d.argument.pos, d.argument.end + (isContinued ? 1 : 0)),
      argStart: d.argument.pos,
      start: d.pos,
      end: d.end,
    });
  }
  return { text, variant: parsed.variant, parsed, tokens, comments, directives, disabled };
}

/** The kind of a token that is one by itself */
function classify(kind: number, text: string): TokenKind | undefined {
  switch (kind) {
    case K.SingleLineCommentTrivia:
    case K.MultiLineCommentTrivia:
    case K.DirectiveTrivia:
    case K.SkippedBranchTrivia:
    case K.StringizedIdentifier:
    case K.TemplateHead:
      return undefined;
    case K.CharLiteral:
      return "char";
    case K.NoSubstitutionTemplateLiteral:
      return "template";
    case K.LambdaToken:
    case K.QuoteToken:
      return isQuotes(text) ? "quote" : "closure";
  }
  if (/^b?"/.test(text)) return "string";
  if (/^@./.test(text)) return "textblock";
  if (/^\.?\d/.test(text)) return "number";
  return isWord(text) ? "word" : "punct";
}
