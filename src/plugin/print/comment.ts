import { AstPath, Doc, util } from "prettier";
import { builders } from "prettier/doc";
import { LpcNode, ParsedSource, SourceComment } from "../../parser";
import { Marker } from "../../parser/mask";
import { Token } from "../../preprocessor/lexer";
import { PrintContext, printVerbatim, SyntaxKind } from "./shared";

const { hardline, join, breakParent, lineSuffix } = builders;

// Markers are printed as a placeholder, which is replaced when the document is laid out.
// The characters are from a private use area.
const OPEN = "\ue000";
const CLOSE = "\ue001";
export const MARKER = /\ue000(\d+)\ue001/;

export const markerText = (marker: Marker) => `${OPEN}${marker.id}${CLOSE}`;

export const isMarker = (c: SourceComment): c is SourceComment & Marker =>
  c.kind === "directive" || c.kind === "code";

export function printComment(comment: SourceComment): Doc {
  comment.printed = true;
  if (isMarker(comment)) return [markerText(comment), breakParent];
  const { kind, text } = comment as { kind: string; text: string };
  if (kind === "line") {
    // a space after the slashes, unless they are followed by more than text
    return /^\/\/[\p{L}\p{N}"'({[]/u.test(text) ? `// ${text.substring(2)}` : text;
  }
  return printBlockComment(text);
}

function printBlockComment(text: string): Doc {
  const lines = text.split("\n").map((l, i, all) => (i < all.length - 1 ? l.trimEnd() : l));
  if (lines.length === 1) return text;
  // a comment in the style of a doc comment is indented with the code
  if (lines.slice(1).every((l) => /^\s*\*([^*]|\**\/?$)/.test(l))) {
    return join(
      hardline,
      lines.map((l, i) => (i === 0 ? l : ` ${l.trimStart()}`))
    );
  }
  return printVerbatim(lines.join("\n"));
}

/** Prints the comments of a node that go inside it */
export function printDanglingComments(
  path: AstPath<any>,
  ctx: PrintContext,
  filter: (c: SourceComment) => boolean = () => true
): Doc | undefined {
  const node: LpcNode = path.getValue();
  const parts: Doc[] = [];
  let previous: SourceComment | undefined;
  for (const comment of node.comments ?? []) {
    if (comment.leading || comment.trailing || comment.printed || !filter(comment)) continue;
    if (previous) {
      parts.push(hardline);
      if (util.isNextLineEmpty(ctx.source.text, previous, (c: any) => c.end)) parts.push(hardline);
    }
    parts.push(printComment(comment));
    if (comment.kind !== "block") parts.push(breakParent);
    previous = comment;
  }
  return parts.length ? parts : undefined;
}

// ---- where comments go

interface AttachableComment {
  enclosingNode?: LpcNode;
  precedingNode?: LpcNode;
  followingNode?: LpcNode;
}

/**
 * Places comments and directives that don't simply go before or after a node. Returns
 * whether it did.
 */
export function handleComment(comment: SourceComment & AttachableComment, ctx: PrintContext): boolean {
  const { enclosingNode: enclosing, precedingNode: preceding, followingNode: following } = comment;
  if (!enclosing) return false;
  const { source } = ctx;
  const { addDanglingComment, addLeadingComment } = commentUtils;

  const nextIndex = source.tokenIndexAt(comment.start);
  const next = source.tokens[nextIndex];
  const last = source.tokens[nextIndex - 1];

  switch (enclosing.kind) {
    case SyntaxKind.IfStatement: {
      const node = enclosing as any;
      // after the statement before the `else`
      if (
        preceding &&
        preceding === node.thenStatement &&
        next?.text === "else" &&
        !isMarker(comment) &&
        !source.text.substring(source.end(preceding), comment.start).includes("\n")
      ) {
        util.addTrailingComment(preceding, comment);
        return true;
      }
      // before the `else`
      if (following === node.elseStatement && preceding === node.thenStatement && next?.text === "else") {
        comment.placement = "else";
        addDanglingComment(enclosing, comment);
        return true;
      }
      if (placeBeforeBody(comment, enclosing, following)) return true;
      if (placeInBody(comment, following, next, source)) return true;
      break;
    }
    case SyntaxKind.WhileStatement:
    case SyntaxKind.ForStatement:
    case SyntaxKind.ForEachStatement:
    case SyntaxKind.FunctionDeclaration:
    case SyntaxKind.FunctionExpression:
      if (placeBeforeBody(comment, enclosing, following)) return true;
      if (placeInHead(comment, enclosing)) return true;
      if (placeInBody(comment, following, next, source)) return true;
      break;
    case SyntaxKind.VariableStatement:
      if (placeInHead(comment, enclosing)) return true;
      break;
    case SyntaxKind.BinaryExpression: {
      const node = enclosing as any;
      // a directive before the operator stays there
      if (isMarker(comment) && preceding === node.left && next && next.start < source.start(node.right)) {
        comment.placement = "operator";
        addDanglingComment(enclosing, comment);
        return true;
      }
      break;
    }
    case SyntaxKind.CallExpression:
    case SyntaxKind.CloneObjectExpression:
      if (!following && last?.text === "(" && next?.text === ")") {
        addDanglingComment(enclosing, comment);
        return true;
      }
      break;
    case SyntaxKind.CaseClause:
    case SyntaxKind.DefaultClause:
      // after the colon
      if (!following && preceding === (enclosing as any).expression) {
        addDanglingComment(enclosing, comment);
        return true;
      }
      break;
    case SyntaxKind.SwitchStatement:
      if (!following || following.kind !== SyntaxKind.CaseBlock) break;
      addLeadingComment(following, comment);
      return true;
  }

  if (isMarker(comment)) {
    // a directive must stay between the tokens it is between
    if (following && next && source.start(following) === next.start) return false;
    if (next?.text === ";" && last && last.end > source.start(enclosing)) {
      const statement = preceding && hasSemicolonAfter(preceding) ? preceding : enclosing;
      if (hasSemicolonAfter(statement)) {
        comment.placement = "semicolon";
        addDanglingComment(statement, comment);
        return true;
      }
    }
    if (preceding && last && source.end(preceding) === last.end) {
      util.addTrailingComment(preceding, comment);
      return true;
    }
  }
  return false;
}

const hasSemicolonAfter = (node: LpcNode) =>
  node.kind === SyntaxKind.ExpressionStatement ||
  node.kind === SyntaxKind.VariableStatement ||
  node.kind === SyntaxKind.ReturnStatement;

/** A directive before a block that is the body of something, as when the code before it differs */
function placeBeforeBody(comment: SourceComment, enclosing: LpcNode, following: LpcNode | undefined) {
  if (!isMarker(comment) || following?.kind !== SyntaxKind.Block) return false;
  comment.placement = (enclosing as any).elseStatement === following ? "elseBody" : "body";
  commentUtils.addDanglingComment(enclosing, comment);
  return true;
}

/** A comment before a body, e.g. after a condition or `else`, goes with it */
function placeInBody(comment: SourceComment, following: LpcNode | undefined, next: Token | undefined, source: ParsedSource) {
  if (!following || isMarker(comment)) return false;
  const isStatement = following.kind >= SyntaxKind.FirstStatement && following.kind <= SyntaxKind.LastStatement;
  if (following.kind !== SyntaxKind.Block && !isStatement) return false;
  if (next?.start !== source.start(following)) return false;
  if (following.kind === SyntaxKind.Block) commentUtils.addBlockStatementFirstComment(following, comment);
  else commentUtils.addLeadingComment(following, comment);
  return true;
}

/** A directive among the modifiers and type of a declaration */
function placeInHead(comment: SourceComment & AttachableComment, enclosing: LpcNode) {
  const { precedingNode: preceding, followingNode: following } = comment;
  if (!isMarker(comment) || preceding || !following) return false;
  comment.placement = "head";
  commentUtils.addDanglingComment(enclosing, comment);
  return true;
}

/** Prints the directives that come before a body */
export function printBeforeBody(
  path: AstPath<any>,
  ctx: PrintContext,
  placement = "body"
): Doc | undefined {
  return printDanglingComments(path, ctx, (c) => c.placement === placement);
}

/**
 * Whether the comments of a node all follow it on its line. They are printed last on the
 * line then, after a comma or semicolon that the node gets.
 */
export function hasEndOfLineComments(node: LpcNode, source: ParsedSource): boolean {
  if (!node.comments?.length) return false;
  const { text } = source;
  return node.comments.every((c) => {
    if (!c.trailing || isMarker(c) || (c as any).text.includes("\n")) return false;
    if (text.substring(source.end(node), c.start).includes("\n")) return false;
    const rest = /^[^\n]*/.exec(text.substring(c.end))![0];
    return c.kind === "line" || !rest.trim();
  });
}

/** Adds the comments that follow a node on its line */
export function printEndOfLineComments(node: LpcNode, printed: Doc, isStatement: boolean): Doc {
  const comments = node.comments!.map((c) => lineSuffix([" ", printComment(c)]));
  // a statement is followed by a line break in any case
  return [printed, ...comments, isStatement ? "" : breakParent];
}

// prettier's own, less tied to its syntax trees
const commentUtils = {
  addDanglingComment(node: LpcNode, comment: SourceComment) {
    util.addDanglingComment(node, comment, undefined as any);
  },
  addLeadingComment(node: LpcNode, comment: SourceComment) {
    util.addLeadingComment(node, comment);
  },
  addBlockStatementFirstComment(block: LpcNode, comment: SourceComment) {
    const first = ((block as any).statements as LpcNode[]).find(
      (s) => s.kind !== SyntaxKind.EmptyStatement
    );
    if (first) util.addLeadingComment(first, comment);
    else util.addDanglingComment(block, comment, undefined as any);
  },
};
