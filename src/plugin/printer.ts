import * as lpc from "@lpc-lang/core";
import type { AstPath, Doc, Plugin, Printer } from "prettier";
import type { LPCOptions } from ".";
import { LpcNode, ParsedSource, SourceComment } from "../parser";
import {
  handleComment,
  hasEndOfLineComments,
  printComment,
  printDanglingComments,
  printEndOfLineComments,
} from "./print/comment";
import * as expr from "./print/expression";
import { PrintContext, PrintNode, printTokens, printVerbatim, SyntaxKind } from "./print/shared";
import * as stmt from "./print/statement";

/** The name of the AST that `createPrinter`'s printer prints */
export const AST_FORMAT = "lpc-ast";

const PRINTERS: { [kind: number]: PrintNode } = {
  [SyntaxKind.SourceFile]: stmt.printRoot,
  [SyntaxKind.Block]: stmt.printBlock,
  [SyntaxKind.InheritDeclaration]: stmt.printInherit,
  [SyntaxKind.FunctionDeclaration]: stmt.printFunction,
  [SyntaxKind.Parameter]: stmt.printParameter,
  [SyntaxKind.VariableStatement]: stmt.printVariables,
  [SyntaxKind.VariableDeclarationList]: stmt.printVariableList,
  [SyntaxKind.VariableDeclaration]: stmt.printVariable,
  [SyntaxKind.StructDeclaration]: stmt.printStruct,
  [SyntaxKind.PropertySignature]: stmt.printStructMember,
  [SyntaxKind.EmptyStatement]: stmt.printEmpty,
  [SyntaxKind.IfStatement]: stmt.printIf,
  [SyntaxKind.WhileStatement]: stmt.printWhile,
  [SyntaxKind.DoWhileStatement]: stmt.printDo,
  [SyntaxKind.ForStatement]: stmt.printFor,
  [SyntaxKind.ForEachStatement]: stmt.printForEach,
  [SyntaxKind.SwitchStatement]: stmt.printSwitch,
  [SyntaxKind.CaseBlock]: stmt.printCaseBlock,
  [SyntaxKind.CaseClause]: stmt.printClause,
  [SyntaxKind.DefaultClause]: stmt.printClause,
  [SyntaxKind.ReturnStatement]: stmt.printReturn,
  [SyntaxKind.BreakStatement]: stmt.printKeywordStatement,
  [SyntaxKind.ContinueStatement]: stmt.printKeywordStatement,
  [SyntaxKind.ExpressionStatement]: stmt.printExpressionStatement,
  [SyntaxKind.CatchStatement]: (node, path, print, ctx) => [
    expr.printCatch(node, path, print, ctx),
    stmt.printSemicolon(node, ctx),
  ],

  [SyntaxKind.Identifier]: expr.printLiteral,
  [SyntaxKind.StringLiteral]: expr.printLiteral,
  [SyntaxKind.IntLiteral]: expr.printLiteral,
  [SyntaxKind.FloatLiteral]: expr.printLiteral,
  [SyntaxKind.NumericLiteral]: expr.printLiteral,
  [SyntaxKind.CharLiteral]: expr.printLiteral,
  [SyntaxKind.BytesLiteral]: expr.printLiteral,
  [SyntaxKind.NoSubstitutionTemplateLiteral]: expr.printLiteral,
  [SyntaxKind.TemplateExpression]: expr.printLiteral,
  [SyntaxKind.LambdaIdentifierExpression]: expr.printLiteral,
  [SyntaxKind.LambdaOperatorExpression]: expr.printLiteral,
  [SyntaxKind.OmittedExpression]: () => "",
  [SyntaxKind.BinaryExpression]: expr.printBinary,
  [SyntaxKind.ConditionalExpression]: expr.printTernary,
  [SyntaxKind.PrefixUnaryExpression]: expr.printPrefix,
  [SyntaxKind.PostfixUnaryExpression]: expr.printPostfix,
  [SyntaxKind.ParenthesizedExpression]: expr.printParenthesized,
  [SyntaxKind.TypeAssertionExpression]: expr.printCast,
  [SyntaxKind.CastExpression]: expr.printCast,
  [SyntaxKind.PropertyAccessExpression]: expr.printProperty,
  [SyntaxKind.SuperAccessExpression]: expr.printSuperAccess,
  [SyntaxKind.ElementAccessExpression]: expr.printElementAccess,
  [SyntaxKind.RangeExpression]: expr.printRange,
  [SyntaxKind.CallExpression]: expr.printCall,
  [SyntaxKind.CloneObjectExpression]: expr.printCall,
  [SyntaxKind.EvaluateExpression]: expr.printEvaluate,
  [SyntaxKind.NewExpression]: expr.printNew,
  [SyntaxKind.NewStructExpression]: expr.printNewStruct,
  [SyntaxKind.PropertyAssignment]: expr.printNamedArgument,
  [SyntaxKind.SpreadElement]: expr.printSpread,
  [SyntaxKind.ByRefElement]: expr.printByRef,
  [SyntaxKind.CatchExpression]: expr.printCatch,
  [SyntaxKind.ACatchExpression]: expr.printCatch,
  [SyntaxKind.TimeExpression]: expr.printCatch,
  [SyntaxKind.CatchModifier]: expr.printCatchModifier,
  [SyntaxKind.AwaitExpression]: expr.printAwait,
  [SyntaxKind.CoroutineCallExpression]: expr.printCoroutineCall,
  [SyntaxKind.InlineClosureExpression]: expr.printInlineClosure,
  [SyntaxKind.FunctionExpression]: expr.printFunctionExpression,
  [SyntaxKind.ArrayLiteralExpression]: expr.printArray,
  [SyntaxKind.MappingLiteralExpression]: expr.printMapping,
  [SyntaxKind.MappingEntryExpression]: expr.printMappingEntry,
};

/** Nodes that are never printed by themselves, or whose comments would be in the way */
const NO_COMMENTS = new Set<number>([
  SyntaxKind.SourceFile,
  SyntaxKind.EndOfFileToken,
  SyntaxKind.VariableDeclarationList,
  SyntaxKind.CaseBlock,
]);

/** The nodes in a node that comments can be attached to, in order and without overlap */
function commentChildren(node: LpcNode, source: ParsedSource): LpcNode[] {
  const children: LpcNode[] = [];
  if (node.kind === SyntaxKind.StructDeclaration) {
    return ((node as any).lpcMembers ??= stmt.structMembers(node, { source }));
  }
  if (!PRINTERS[node.kind]) return [];
  // these are printed from their tokens
  if (node.kind === SyntaxKind.PropertySignature || node.kind === SyntaxKind.EmptyStatement) return [];
  lpc.forEachChild(node, (child: lpc.Node) => {
    if (!PRINTERS[child.kind] || source.isMissing(child)) return;
    const n = child as LpcNode;
    if (node.kind === SyntaxKind.Parameter && n !== (node as any).initializer) return;
    if (node.kind === SyntaxKind.NewStructExpression && n === (node as any).type) return;
    children.push(n);
  });
  children.sort((a, b) => source.start(a) - source.start(b) || b.end - a.end);
  let end = -1;
  return children.filter((c) => {
    if (source.start(c) < end) return false;
    end = c.end;
    return true;
  });
}

export interface PrinterOptions {
  addSemicolons: boolean;
  /** prints the root of a fragment of a file */
  printRoot?: PrintNode;
}

/** A printer for one parsed source. Nodes are those of the language server's parser. */
export function createPrinter(source: ParsedSource, options: LPCOptions, opts: PrinterOptions): Printer {
  const ctx: PrintContext = { source, options, addSemicolons: opts.addSemicolons };

  return {
    print(path: AstPath<any>, _options: any, print: any): Doc {
      const node: LpcNode = path.getValue();
      if (!node) return "";
      if (opts.printRoot && node.kind === SyntaxKind.SourceFile) return opts.printRoot(node, path, print, ctx);
      if (source.isMissing(node) && node.kind !== SyntaxKind.SourceFile) return "";
      if (node.kind === SyntaxKind.StructDeclaration) commentChildren(node, source);
      const printer = PRINTERS[node.kind];
      // anything else is printed as its tokens, e.g. types
      const doc = printer ? printer(node, path, print, ctx) : printTokens(source.tokensOf(node));
      const rest = printDanglingComments(path, ctx);
      const printed = rest ? [doc, " ", rest] : doc;
      return hasEndOfLineComments(node, source)
        ? printEndOfLineComments(node, printed, isStatement(node))
        : printed;
    },
    willPrintOwnComments: (path: AstPath<any>) => hasEndOfLineComments(path.getValue(), source),
    printComment: (path) => printComment(path.getValue()),
    canAttachComment: (node: any) =>
      typeof node?.kind === "number" && !!PRINTERS[node.kind] && !NO_COMMENTS.has(node.kind) &&
      !(node.kind === SyntaxKind.EmptyStatement && isDropped(node, source)),
    getCommentChildNodes: (node: any) =>
      typeof node?.kind === "number" ? commentChildren(node, source) : [],
    // whether code can follow the comment on its line
    isBlockComment: (c: any) =>
      (c as SourceComment).kind === "block" && !/^[ \t]*(\n|$)/.test(source.text.substring(c.end, c.end + 200)),
    handleComments: {
      ownLine: (c: any) => handleComment(c, ctx),
      endOfLine: (c: any) => handleComment(c, ctx),
      remaining: (c: any) => handleComment(c, ctx),
    },
  } as Printer;
}

const isStatement = (node: LpcNode) =>
  (node.kind >= SyntaxKind.FirstStatement && node.kind <= SyntaxKind.LastStatement) ||
  node.kind === SyntaxKind.Block ||
  node.kind === SyntaxKind.FunctionDeclaration ||
  node.kind === SyntaxKind.StructDeclaration;

function isDropped(node: LpcNode, source: ParsedSource) {
  const prev = source.tokens[source.firstTokenIndex(node) - 1];
  return !prev || /^[;{}]$/.test(prev.text);
}

/** The public printer. All the work is done by the time the "AST" - formatted text - is there. */
export const printers: Plugin["printers"] = {
  lpc: {
    print: (path) => printVerbatim((path.getValue() as { text: string }).text),
  },
};
