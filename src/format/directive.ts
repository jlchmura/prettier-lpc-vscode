import { builders } from "prettier/doc";
import type { LPCOptions } from "../plugin";
import { parseLexed, ParsedSource, LpcNode } from "../parser";
import { Variant } from "../parser/core";
import { PrintNode, SyntaxKind } from "../plugin/print/shared";
import { printStatements } from "../plugin/print/statement";
import { Directive, lex } from "../preprocessor/lexer";
import { layOut } from "./layout";
import { findChange } from "./verify";

const { group, indent, line, hardline } = builders;

/** Formats a directive. A directive that can't be parsed only has its spacing tidied. */
export function formatDirective(d: Directive, options: Partial<LPCOptions>, variant: Variant): string {
  // a comment before the name
  if (!/^#[ \t]*\w/.test(d.text)) return d.text;
  switch (d.name) {
    case "define":
      return formatDefine(d, options, variant);
    case "if":
    case "elif":
      return formatCondition(d, options, variant);
    default:
      return plain(d);
  }
}

function plain(d: Directive, arg = d.arg): string {
  const text = arg.trim();
  return text ? `#${d.name} ${text}` : `#${d.name}`;
}

/** Splits the comments off the end of a directive. Undefined if there are others. */
function splitComments(text: string, variant: Variant): { code: string; comments: string } | undefined {
  const { comments, tokens } = lex(text, variant);
  if (!comments.length) return { code: text, comments: "" };
  const start = comments[0].start;
  if (tokens.some((t) => t.start > start)) return undefined;
  return { code: text.substring(0, start), comments: ` ${text.substring(start).trim()}` };
}

function formatCondition(d: Directive, options: Partial<LPCOptions>, variant: Variant): string {
  const split = splitComments(d.arg, variant);
  if (!split || split.code.includes("\n")) return plain(d);
  const condition = formatExpression(split.code, "", { ...options, printWidth: 10000 }, variant);
  if (!condition || condition.includes("\n")) return plain(d);
  return plain(d, condition + split.comments);
}

const DEFINE = /^[ \t]*([\p{L}_$][\p{L}\p{N}_$]*)(\(([^()\\\n/]*)\))?/u;

function formatDefine(d: Directive, options: Partial<LPCOptions>, variant: Variant): string {
  const m = DEFINE.exec(d.arg);
  if (!m || (!m[2] && d.arg[m[0].length] === "(")) return plain(d);

  let head = `#define ${m[1]}`;
  if (m[2]) head += `(${m[3].split(",").map((p) => p.trim()).join(", ")})`;

  const rest = d.arg.substring(m[0].length);
  const split = splitComments(rest, variant);
  if (!split) return head + keepSpacing(rest);
  const { comments } = split;
  const isMultiline = split.code.trim().includes("\n");
  if (!split.code.replace(/\\\n/g, "").trim()) return head + comments;
  if (comments.includes("\n")) return head + keepSpacing(rest);

  // lines are continued with a backslash, which is no part of the code
  const code = split.code.replace(/\\\n/g, " \n");
  const body = {
    ...options,
    // room for the backslash
    printWidth: (options.printWidth ?? 80) - 2,
  };
  const formatted = formatExpression(code, head, body, variant) ?? (isMultiline ? formatStatements(code, head, body, variant) : undefined);
  if (formatted === undefined) return head + keepSpacing(rest);
  if (!formatted.includes("\n")) return formatted + comments;

  const lines = formatted.split("\n");
  return lines.map((l, i) => (i < lines.length - 1 ? `${l} \\` : l)).join("\n") + comments;
}

/** The body of a macro that is left as it is, apart from the space before it */
function keepSpacing(rest: string): string {
  const body = rest.trimEnd();
  return /^[ \t]*\\\n/.test(body) ? ` ${body.trimStart()}` : ` ${body.trim()}`;
}

// ---- code in directives

interface Fragment {
  source: ParsedSource;
  statements: LpcNode[];
}

const PREFIX = "mixed f() {\n";
const SUFFIX = "\n}";

function parseFragment(code: string, variant: Variant): Fragment | undefined {
  const text = `${PREFIX}${code}${SUFFIX}`;
  const lexed = lex(text, variant);
  if (lexed.directives.length || lexed.comments.length) return undefined;
  const source = parseLexed(lexed);
  if (source.problems.length) return undefined;
  // text of these can't be told from the continued lines
  if (source.tokens.some((t) => t.text.includes("\n"))) return undefined;
  const [fn, ...others] = source.file.statements as any as any[];
  if (others.length || fn?.kind !== SyntaxKind.FunctionDeclaration || !fn.body) return undefined;
  return { source, statements: [...fn.body.statements] };
}

function layOutFragment(
  code: string,
  { source, statements }: Fragment,
  head: string,
  options: Partial<LPCOptions>,
  printRoot: PrintNode
): string | undefined {
  const root: any = { kind: SyntaxKind.SourceFile, pos: 0, end: source.text.length, statements };
  let printed: string;
  try {
    printed = layOut(source, options, { addSemicolons: false, printRoot }, root).trimEnd();
  } catch {
    return undefined;
  }
  // a macro's text must not change
  return findChange(lex(code, source.source.variant), printed.substring(head.length), true) < 0 ? printed : undefined;
}

function formatExpression(code: string, head: string, options: Partial<LPCOptions>, variant: Variant): string | undefined {
  const fragment = parseFragment(code, variant);
  if (!fragment) return undefined;
  const { source, statements } = fragment;
  const [statement, ...rest] = statements.filter((s) => !source.isMissing(s)) as any[];
  if (statement?.kind !== SyntaxKind.ExpressionStatement) return undefined;
  if (rest.length) return undefined;
  // an expression has no semicolon
  if (source.tokenAfter(statement)?.text !== "}") return undefined;

  return layOutFragment(code, { source, statements: [statement] }, head, options, (_node, path, print) => {
    const expression = path.call(print, "statements", 0, "expression");
    if (!head) return group(expression);
    const kind = statement.expression.kind;
    if (kind === SyntaxKind.ArrayLiteralExpression || kind === SyntaxKind.MappingLiteralExpression) {
      return [head, " ", expression];
    }
    return group([head, indent([line, expression])]);
  });
}

function formatStatements(code: string, head: string, options: Partial<LPCOptions>, variant: Variant): string | undefined {
  const fragment = parseFragment(code, variant);
  if (!fragment) return undefined;
  const { statements } = fragment;
  if (!statements.length) return undefined;

  return layOutFragment(code, fragment, head, options, (_node, path, print, ctx) => {
    const body = printStatements(path, print, ctx);
    return statements.length === 1 && statements[0].kind === SyntaxKind.Block
      ? [head, " ", body]
      : [head, indent([hardline, body])];
  });
}
