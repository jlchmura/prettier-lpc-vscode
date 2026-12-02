import * as lpc from "@lpc-lang/core";
import { LpcNode, ParsedSource } from "../parser";
import { isAssignmentOperator, operatorOf } from "../plugin/print/expression";
import { SyntaxKind } from "../plugin/print/shared";

const isDelimited = (node: LpcNode, source: ParsedSource) =>
  (node.kind === SyntaxKind.ArrayLiteralExpression || node.kind === SyntaxKind.MappingLiteralExpression) &&
  source.firstToken(node)?.text === "(";

/**
 * Takes the parentheses off arrays and mappings that are a whole value, as in `x = (({ 1 }))`.
 * They are taken out of the tree and the tokens, so the rest of the printer doesn't know of them.
 */
export function dropRedundantParens(parsed: ParsedSource): ParsedSource {
  const { file, source, problems } = parsed;
  const dropped = new Set<number>();
  const trivia = [...source.comments, ...source.markers];

  const unwrap = (node: any): any => {
    if (node?.kind !== SyntaxKind.ParenthesizedExpression) return node;
    const inner = unwrapParens(node);
    return inner ?? node;
  };
  const unwrapParens = (node: any): LpcNode | undefined => {
    const expression = node.expression as LpcNode;
    const inner =
      expression.kind === SyntaxKind.ParenthesizedExpression ? unwrapParens(expression) : expression;
    if (!inner || !isDelimited(inner, parsed)) return undefined;
    const open = parsed.start(node);
    const close = parsed.end(node) - 1;
    const start = parsed.start(expression);
    const end = parsed.end(expression);
    // not there, as around implied concatenation
    if (open === start || source.text[open] !== "(" || source.text[close] !== ")") return undefined;
    if (trivia.some((t) => (t.start > open && t.start < start) || (t.start >= end && t.start < close))) return undefined;
    dropped.add(open);
    dropped.add(close);
    return inner;
  };

  const visit = (node: any): void => {
    switch (node.kind) {
      case SyntaxKind.BinaryExpression:
        if (isAssignmentOperator(operatorOf(node, { source: parsed }))) node.right = unwrap(node.right);
        break;
      case SyntaxKind.VariableDeclaration:
        node.initializer = unwrap(node.initializer);
        break;
      case SyntaxKind.ReturnStatement:
        node.expression = unwrap(node.expression);
        break;
      case SyntaxKind.CallExpression:
      case SyntaxKind.CloneObjectExpression:
        node.arguments?.forEach((a: any, i: number) => (node.arguments[i] = unwrap(a)));
        break;
    }
    lpc.forEachChild(node, (child: lpc.Node) => visit(child));
  };
  visit(file);
  if (!dropped.size) return parsed;
  const tokens = source.tokens.filter((t) => !dropped.has(t.start));
  return new ParsedSource({ ...source, tokens }, file, problems);
}
