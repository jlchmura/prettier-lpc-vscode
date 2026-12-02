import { AstPath, Doc, util } from "prettier";
import { builders } from "prettier/doc";
import { LpcNode, SourceComment } from "../../parser";
import { findClose, isMacroName } from "../../parser/mask";
import { printBeforeBody, printComment, printDanglingComments } from "./comment";
import {
  bracePosition,
  printParameterList,
  printValue,
  setStatementListPrinter,
} from "./expression";
import {
  hasComments,
  hasNewlineBetween,
  mapNodes,
  PrintChild,
  PrintContext,
  PrintNode,
  printTokens,
  SyntaxKind,
} from "./shared";

const { group, indent, line, softline, hardline, join, align, breakParent } = builders;

// ---- lists of statements

const isEmptyStatement = (node: LpcNode, ctx: PrintContext) =>
  node.kind === SyntaxKind.EmptyStatement && ctx.source.firstToken(node)?.text === ";";

/** The statements of a list that are printed: not the stray semicolons */
export function printedStatements(statements: readonly LpcNode[], ctx: PrintContext): LpcNode[] {
  return statements.filter((s) => {
    if (ctx.source.isMissing(s)) return false;
    if (!isEmptyStatement(s, ctx)) return true;
    return !isStraySemicolon(s, ctx);
  });
}

/** Whether a semicolon follows the end of a statement, so it can be left out */
function isStraySemicolon(node: LpcNode, ctx: PrintContext) {
  const prev = ctx.source.tokens[ctx.source.firstTokenIndex(node) - 1];
  return !prev || /^[;{}]$/.test(prev.text);
}

/** Prints statements on lines of their own, keeping single blank lines between them */
export function printStatements(
  path: AstPath<any>,
  print: PrintChild,
  ctx: PrintContext,
  name = "statements"
): Doc[] {
  const node = path.getValue();
  const kept = new Set(printedStatements(node[name], ctx));
  const parts: Doc[] = [];
  let previous: LpcNode | undefined;
  path.each((p) => {
    const statement = p.getValue() as LpcNode;
    if (!kept.has(statement)) return;
    if (previous) {
      parts.push(hardline);
      if (isNextLineEmpty(previous, ctx)) parts.push(hardline);
    }
    parts.push(print(p));
    previous = statement;
  }, name);
  return parts;
}

function isNextLineEmpty(node: LpcNode, ctx: PrintContext): boolean {
  const { source } = ctx;
  let end = statementEnd(node, ctx);
  // after the comments that go with it
  for (const c of node.comments ?? []) if (c.trailing) end = Math.max(end, c.end);
  // and any stray semicolons
  for (let i = source.tokenIndexAt(end); source.tokens[i]?.text === ";"; i++) end = source.tokens[i].end;
  return util.isNextLineEmpty(source.text, node, () => end);
}

/** End of a statement, with its semicolon */
function statementEnd(node: LpcNode, ctx: PrintContext): number {
  const end = ctx.source.end(node);
  const next = ctx.source.tokenAfter(node);
  return next?.text === ";" ? next.end : end;
}

setStatementListPrinter((path, print, ctx) => printStatements(path, print, ctx));

/**
 * The semicolon of a statement: as it is in the source, except that one left out at the
 * end of a block or file is added - unless it looks as if a macro would provide it.
 */
export function printSemicolon(node: LpcNode, ctx: PrintContext): Doc {
  const { source } = ctx;
  const tokens = source.tokensOf(node);
  const last = tokens[tokens.length - 1];
  if (last?.text === ";") return ";";
  const next = source.tokenAfter(node);
  if (next?.text === ";") return ";";
  if (!ctx.addSemicolons || (next && next.text !== "}")) return "";
  return isMacroName(tokens[0]?.text ?? "") || tokens[0]?.kind === "closure" ? "" : ";";
}

/** The semicolon of a statement, after the directives that come before it */
function printEnd(node: LpcNode, path: AstPath<any>, ctx: PrintContext): Doc {
  const before = printDanglingComments(path, ctx, (c) => c.placement === "semicolon");
  const semicolon = printSemicolon(node, ctx);
  return before ? [hardline, before, hardline, semicolon] : semicolon;
}

export const printRoot: PrintNode = (node, path, print, ctx) => {
  const statements = printStatements(path, print, ctx);
  const dangling = printDanglingComments(path, ctx);
  const body = dangling ? [...statements, statements.length ? hardline : "", dangling] : statements;
  return body.length ? [body, hardline] : "";
};

export const printBlock: PrintNode = (node, path, print, ctx) => {
  const statements = printedStatements(node.statements, ctx).filter((s) => !isContextVariable(s, node, ctx));
  const dangling = printDanglingComments(path, ctx);
  if (!statements.length) {
    return dangling ? ["{", indent([hardline, dangling]), hardline, "}"] : "{}";
  }

  // if there is no newline before the first statement's end, try to condense to one line
  const parent = path.getParentNode() as LpcNode;
  const condense =
    statements.length === 1 &&
    !dangling &&
    parent?.kind !== SyntaxKind.IfStatement &&
    !hasComments(statements[0]) &&
    !hasNewlineBetween(ctx, bracePosition(node, ctx), ctx.source.end(statements[0]));
  const sep = condense ? line : hardline;

  const printed = path.call((p) => printBlockStatements(p, print, ctx, node));
  return group([
    "{",
    indent([sep, printed, dangling ? [hardline, dangling] : ""]),
    sep,
    "}",
  ]);
};

// the variables of an inline closure's context are the first statements of its body
const isContextVariable = (s: LpcNode, block: LpcNode, ctx: PrintContext) =>
  ctx.source.start(s) < bracePosition(block, ctx);

function printBlockStatements(path: AstPath<any>, print: PrintChild, ctx: PrintContext, block: any): Doc[] {
  if (!block.statements.some((s: LpcNode) => isContextVariable(s, block, ctx))) {
    return printStatements(path, print, ctx);
  }
  const parts: Doc[] = [];
  path.each((p) => {
    const s = p.getValue() as LpcNode;
    if (isContextVariable(s, block, ctx) || !printedStatements([s], ctx).length) return;
    if (parts.length) parts.push(hardline);
    parts.push(print(p));
  }, "statements");
  return parts;
}

// ---- declarations

export const printInherit: PrintNode = (node, path, print, ctx) => {
  const { source } = ctx;
  const head = printTokens(source.tokensIn(source.start(node), source.start(node.inheritClause)));
  return [head, " ", path.call(print, "inheritClause"), printSemicolon(node, ctx)];
};

/** Prints modifiers and a type, up to the name at `nameStart`. Stars go with the name. */
function printDeclarator(start: number, nameStart: number, name: Doc, ctx: PrintContext, path?: AstPath<any>): Doc[] {
  const inHead: SourceComment[] = (path?.getValue().comments ?? []).filter(
    (c: SourceComment) => c.placement === "head"
  );
  if (inHead.length) {
    // directives among the modifiers
    const parts: Doc[] = [];
    let from = start;
    for (const c of inHead) {
      const tokens = printTokens(ctx.source.tokensIn(from, c.start));
      parts.push(tokens, tokens ? hardline : "", printComment(c), hardline);
      from = c.end;
    }
    return [...parts, ...printDeclarator(from, nameStart, name, ctx)];
  }
  const head = printTokens(ctx.source.tokensIn(start, nameStart));
  if (!head) return [name];
  return [head, /[*&]$/.test(head) ? "" : " ", name];
}

export const printFunction: PrintNode = (node, path, print, ctx) => {
  const { source } = ctx;
  const name = path.call(print, "name");
  const params = mapNodes(path, print, "parameters");
  const declarator = printDeclarator(source.start(node), source.start(node.name), name, ctx, path);
  const before = printBeforeBody(path, ctx);
  const dangling = printDanglingComments(path, ctx);
  return [
    ...declarator,
    dangling && !params.length ? ["(", dangling, ")"] : printParameterList(params),
    node.body ? printBody(node.body, path.call(print, "body"), before) : printSemicolon(node, ctx),
  ];
};

export const printParameter: PrintNode = (node, path, print, ctx) => {
  const { source } = ctx;
  const end = node.initializer ? source.start(node.initializer) : node.end;
  const tokens = source.tokensIn(source.start(node), end);
  const sep = node.initializer ? tokens.pop()!.text : "";
  return [
    printTokens(tokens),
    sep === "=" ? " =" : sep,
    node.initializer ? group(indent([line, path.call(print, "initializer")])) : "",
  ];
};

export const printVariables: PrintNode = (node, path, print, ctx) => {
  const { source } = ctx;
  const list = node.declarationList;
  const first: LpcNode = list.declarations[0];
  // a star goes with the variable, not the type
  const inHead = (node.comments ?? []).filter((c: SourceComment) => c.placement === "head");
  const headStart = inHead.length ? inHead[inHead.length - 1].end : source.start(node);
  const directives = inHead.length
    ? printDeclarator(source.start(node), headStart, "", ctx, path).slice(0, -1)
    : [];
  const headTokens = source.tokensIn(headStart, source.start((first as any).name));
  let stars = "";
  while (headTokens.length && /^(\*|&)$/.test(headTokens[headTokens.length - 1].text)) {
    stars = headTokens.pop()!.text + stars;
  }
  const head = printTokens(headTokens) + (headTokens.length ? " " : "");

  const printed = path.map((p) => print(p), "declarationList", "declarations") as Doc[];
  printed[0] = [stars, printed[0]];
  const separator = list.declarations.some((d: LpcNode) => hasComments(d)) ? hardline : line;
  let declarations: Doc = group(join([",", separator], printed));
  if (printed.length > 1) declarations = align(head.length, declarations);
  return [...directives, head, declarations, printEnd(node, path, ctx)];
};

export const printVariable: PrintNode = (node, path, print, ctx) => {
  const { source } = ctx;
  const parent = path.getParentNode() as any;
  const isFirstOfStatement =
    parent?.kind === SyntaxKind.VariableDeclarationList && parent.declarations[0] === node;
  const isStatement =
    (path.getParentNode(1) as LpcNode)?.kind === SyntaxKind.VariableStatement ||
    (path.getParentNode(1) as LpcNode)?.kind === SyntaxKind.ForStatement;

  const name = path.call(print, "name");
  let declarator: Doc[];
  if (isFirstOfStatement && isStatement) declarator = [name];
  else declarator = printDeclarator(declarationStart(node, ctx), source.start(node.name), name, ctx);
  return node.initializer
    ? [declarator, " =", printValue(node.initializer, path.call(print, "initializer"), ctx)]
    : declarator;
};

/** The parser leaves the type out of a declaration that is an expression: `if (int i = f())` */
function declarationStart(node: LpcNode, ctx: PrintContext): number {
  const { source } = ctx;
  const { tokens } = source;
  let i = source.firstTokenIndex(node);
  while (i > 0 && (tokens[i - 1].kind === "word" || tokens[i - 1].text === "*") &&
    !/^(return|in|case|else|ref)$/.test(tokens[i - 1].text)) i--;
  return tokens[i].start;
}

export const printStruct: PrintNode = (node, path, print, ctx) => {
  const { source } = ctx;
  const tokens = source.tokensOf(node);
  const open = tokens.findIndex((t) => t.text === "{");
  // FluffOS's classes go without
  const last = tokens[tokens.length - 1];
  const semicolon = last.text === ";" || source.tokenAfter(node)?.text === ";" ? ";" : "";
  if (open < 0) return [printTokens(tokens.filter((t) => t.text !== ";")), semicolon];
  const head = printTokens(tokens.slice(0, open)).replace(/ ?\( ?/, " (");
  const dangling = printDanglingComments(path, ctx);
  const members = mapNodes(path, print, "lpcMembers");
  const body = dangling ? [...members, dangling] : members;
  if (!body.length) return [head, " {}", semicolon];
  const printed: Doc[] = [];
  body.forEach((m, i) => {
    if (i > 0) {
      printed.push(line);
      const prev = node.lpcMembers[i - 1];
      if (prev && isNextLineEmpty(prev, ctx)) printed.push(softline);
    }
    printed.push(m);
  });
  return [head, " ", group(["{", indent([line, ...printed]), line, "}"]), semicolon];
};

export const printStructMember: PrintNode = (node, _path, _print, ctx) =>
  `${printTokens(ctx.source.tokensOf(node).filter((t) => t.text !== ";"))};`;

/** The members of a struct as nodes: the parser makes one for each name */
export function structMembers(node: LpcNode, ctx: { source: PrintContext["source"] }): LpcNode[] {
  const { source } = ctx;
  const tokens = source.tokensOf(node);
  const open = tokens.findIndex((t) => t.text === "{");
  const close = open < 0 ? -1 : findClose(tokens, open);
  const members: LpcNode[] = [];
  let start = open + 1;
  for (let i = start; open >= 0 && i < close; i++) {
    if (tokens[i].text !== ";") continue;
    if (i > start) {
      members.push({ kind: SyntaxKind.PropertySignature, pos: tokens[start].start, end: tokens[i].end } as any);
    }
    start = i + 1;
  }
  return members;
}

/** `default private functions;`, or a lone semicolon */
export const printEmpty: PrintNode = (node, _path, _print, ctx) => printTokens(ctx.source.tokensOf(node));

// ---- control flow

/** Prints the statement that a control flow statement is about */
function printBody(node: LpcNode, printed: Doc, before?: Doc): Doc {
  if (before) return [hardline, before, hardline, printed];
  if (node.kind === SyntaxKind.EmptyStatement) return node.comments?.length ? indent([line, printed]) : ";";
  if (node.kind === SyntaxKind.Block) return [" ", printed];
  return group(indent([line, printed]));
}

const printTest = (test: Doc): Doc => group(["(", indent([softline, test]), softline, ")"]);

export const printIf: PrintNode = (node, path, print, ctx) => {
  const { source } = ctx;
  const keyword = source.firstToken(node)!;
  const open = source.tokens[source.firstTokenIndex(node) + 1];
  const isMacro = source.source.controlMacros.has(keyword.start);
  // a space may not come before the arguments of a macro
  const space = isMacro && open.start === keyword.end ? "" : " ";

  const parts: Doc[] = [];
  const parent = path.getParentNode() as any;
  const isElseIf = parent?.kind === SyntaxKind.IfStatement && parent.elseStatement === node;
  if (parent?.kind === SyntaxKind.IfStatement && !isElseIf) parts.push(breakParent);

  parts.push(keyword.text, space, printTest(path.call(print, "expression")));
  parts.push(printBody(node.thenStatement, path.call(print, "thenStatement"), printBeforeBody(path, ctx)));

  if (node.elseStatement) {
    const comments = printDanglingComments(path, ctx, (c) => c.placement === "else");
    const ownLine = comments || node.thenStatement.kind !== SyntaxKind.Block || hasComments(node.thenStatement, (c) => !!c.trailing);
    if (comments) parts.push(hardline, comments);
    parts.push(ownLine ? hardline : " ", "else");
    const printed = path.call(print, "elseStatement");
    const isIf = node.elseStatement.kind === SyntaxKind.IfStatement && !hasComments(node.elseStatement, (c) => !!c.leading);
    parts.push(isIf ? [" ", printed] : printBody(node.elseStatement, printed, printBeforeBody(path, ctx, "elseBody")));
  }
  return parts;
};

export const printWhile: PrintNode = (node, path, print, ctx) => [
  "while ",
  printTest(path.call(print, "expression")),
  printBody(node.statement, path.call(print, "statement"), printBeforeBody(path, ctx)),
];

export const printDo: PrintNode = (node, path, print, ctx) => [
  "do",
  printBody(node.statement, path.call(print, "statement")),
  node.statement.kind === SyntaxKind.Block ? " " : hardline,
  "while ",
  printTest(path.call(print, "expression")),
  printSemicolon(node, ctx),
];

export const printFor: PrintNode = (node, path, print, ctx) => {
  const part = (name: string): Doc => (node[name] ? path.call(print, name) : "");
  const header =
    node.initializer || node.condition || node.incrementor
      ? [
          softline,
          part("initializer"),
          ";",
          node.condition ? [line, part("condition")] : "",
          ";",
          node.incrementor ? [line, part("incrementor")] : "",
        ]
      : ";;";
  return [
    "for ",
    group(["(", indent(header), softline, ")"]),
    printBody(node.statement, path.call(print, "statement"), printBeforeBody(path, ctx)),
  ];
};

/** The variables of a `for` statement's header */
export const printVariableList: PrintNode = (node, path, print, ctx) => {
  const { source } = ctx;
  const parent = path.getParentNode() as any;
  const printed = path.map((p) => print(p), "declarations") as Doc[];
  if (parent?.kind !== SyntaxKind.ForStatement) return join([",", line], printed);
  // the type is outside of the list
  const open = source.tokens[source.firstTokenIndex(parent) + 1];
  const head = source.tokensIn(open.end, source.start(node.declarations[0].name));
  let stars = "";
  while (head.length && head[head.length - 1].text === "*") stars = head.pop()!.text + stars;
  return [head.length ? printTokens(head) + " " : "", stars, join([",", line], printed)];
};

export const printForEach: PrintNode = (node, path, print, ctx) => {
  const { source } = ctx;
  const separator = source.tokens[source.tokenIndexAt(source.end(node.initializer))]?.text ?? ":";
  return [
    "foreach ",
    group([
      "(",
      indent([
        softline,
        path.call(print, "initializer"),
        " ",
        separator,
        " ",
        group(path.call(print, "expression")),
      ]),
      softline,
      ")",
    ]),
    printBody(node.statement, path.call(print, "statement"), printBeforeBody(path, ctx)),
  ];
};

export const printSwitch: PrintNode = (node, path, print, ctx) => {
  const statements = node.preBlock?.length ? printStatements(path, print, ctx, "preBlock") : [];
  const hasClauses = node.caseBlock?.clauses.length > 0;
  const dangling = printDanglingComments(path, ctx);
  return [
    "switch ",
    printTest(path.call(print, "expression")),
    " {",
    indent([
      statements.length ? [hardline, ...statements] : "",
      hasClauses ? [hardline, path.call(print, "caseBlock")] : "",
      dangling ? [hardline, dangling] : "",
    ]),
    hardline,
    "}",
  ];
};

export const printCaseBlock: PrintNode = (node, path, print, ctx) => {
  const parts: Doc[] = [];
  let previous: LpcNode | undefined;
  path.each((p) => {
    if (previous) {
      parts.push(hardline);
      if (isNextLineEmpty(previous, ctx)) parts.push(hardline);
    }
    parts.push(print(p));
    previous = p.getValue() as LpcNode;
  }, "clauses");
  return parts;
};

export const printClause: PrintNode = (node, path, print, ctx) => {
  const label: Doc =
    node.kind === SyntaxKind.CaseClause ? ["case ", path.call(print, "expression"), ":"] : "default:";
  const dangling = printDanglingComments(path, ctx);
  let statements = printedStatements(node.statements, ctx);
  const parts: Doc[] = [label];
  if (dangling) parts.push(" ", dangling);
  if (!statements.length) {
    // a lone `;`, without which the label would not be followed by a statement
    return node.statements.length ? [parts, " ;"] : parts;
  }
  if (statements.length === 1 && statements[0].kind === SyntaxKind.Block && !dangling && !hasComments(statements[0])) {
    const idx = node.statements.indexOf(statements[0]);
    return [parts, " ", path.call(print, "statements", idx)];
  }
  return [parts, indent([hardline, ...printStatements(path, print, ctx)])];
};

export const printReturn: PrintNode = (node, path, print, ctx) => {
  // the value of an inline closure is a return statement without the keyword
  const isReturn = ctx.source.firstToken(node)?.text === "return";
  if (!node.expression) return ["return", printSemicolon(node, ctx)];
  const expression = path.call(print, "expression");
  if (!isReturn) return [expression, ctx.source.tokenAfter(node)?.text === ";" ? ";" : ""];
  return ["return ", group(indent([softline, expression, printEnd(node, path, ctx)]))];
};

export const printKeywordStatement: PrintNode = (node, _path, _print, ctx) => {
  const tokens = ctx.source.tokensOf(node).filter((t) => t.text !== ";");
  return [printTokens(tokens), printSemicolon(node, ctx)];
};

export const printExpressionStatement: PrintNode = (node, path, print, ctx) => [
  path.call(print, "expression"),
  printEnd(node, path, ctx),
];
