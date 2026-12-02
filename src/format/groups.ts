import * as lpc from "@lpc-lang/core";
import { ParsedSource } from "../parser";
import { SyntaxKind } from "../plugin/print/shared";
import { Branch, ConditionalGroup } from "../preprocessor/conditionals";
import { LexResult } from "../preprocessor/lexer";

/** Nodes that are lists, so that a branch can be a part of one */
const LISTS = new Set<number>([
  SyntaxKind.SourceFile,
  SyntaxKind.Block,
  SyntaxKind.CaseBlock,
  SyntaxKind.CaseClause,
  SyntaxKind.DefaultClause,
  SyntaxKind.ArrayLiteralExpression,
  SyntaxKind.MappingLiteralExpression,
  SyntaxKind.StructDeclaration,
  SyntaxKind.TypeLiteral,
]);

function innermostNode(source: ParsedSource, pos: number): lpc.Node {
  let node: lpc.Node = source.file;
  for (;;) {
    let inner: lpc.Node | undefined;
    lpc.forEachChild(node, (child: lpc.Node) => {
      if (!inner && source.start(child) < pos && child.end > pos) inner = child;
    });
    if (!inner) return node;
    node = inner;
  }
}

/**
 * The groups with branches that don't belong in the same source, though it can be parsed:
 * as in `if (x) #if A foo(); #else bar(); #endif`, where only the first branch is the
 * `if`'s body. The branches of others are whole items of one list.
 */
export function findDirtyGroups(source: ParsedSource, groups: ConditionalGroup[]): ConditionalGroup[] {
  return groups.filter((group) => {
    const positions = [...group.branches.map((b) => b.directive.start), group.end.start];
    const node = innermostNode(source, positions[0]);
    if (!LISTS.has(node.kind)) return true;
    if (positions.some((p) => innermostNode(source, p) !== node)) return true;
    // `foo() #else bar();` may be read as two statements
    return group.branches.some((b) => {
      const tokens = source.tokensIn(b.bodyStart, b.bodyEnd);
      const last = tokens[tokens.length - 1];
      const isStatements =
        node.kind !== SyntaxKind.ArrayLiteralExpression && node.kind !== SyntaxKind.MappingLiteralExpression;
      return isStatements && last && !/^[;}:]$/.test(last.text) && b !== group.branches[group.branches.length - 1];
    });
  });
}

/** Whether a branch has brackets that aren't closed, or opened, in it */
export function isUnbalanced(lexed: LexResult, branch: Branch): boolean {
  let depth = 0;
  for (const t of lexed.tokens) {
    if (t.start < branch.bodyStart || t.start >= branch.bodyEnd || t.kind !== "punct") continue;
    if (/^[([{]$/.test(t.text)) depth++;
    else if (/^[)\]}]$/.test(t.text) && --depth < 0) return true;
  }
  return depth !== 0;
}
