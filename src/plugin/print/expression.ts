import { AstPath, Doc } from "prettier";
import { builders } from "prettier/doc";
import { LpcNode } from "../../parser";
import { printDanglingComments } from "./comment";
import {
  hasComments,
  hasNewlineBetween,
  isSyntheticParen,
  mapNodes,
  PrintChild,
  PrintContext,
  printLiteralText,
  printTokens,
  printVerbatim,
  sourceText,
  SyntaxKind,
  PrintNode,
} from "./shared";

const { group, indent, line, softline, hardline, join, fill, ifBreak, breakParent } = builders;

/** Prints a literal as it is in the source */
export const printLiteral: PrintNode = (node, _path, _print, ctx) => {
  const token = ctx.source.firstToken(node)!;
  const end = ctx.source.source.spans.get(token.start) ?? token.end;
  const text = sourceText(ctx, token.start, end);
  return token.kind === "textblock" ? printLiteralText(text) : text;
};

export const isTextBlock = (node: LpcNode | undefined, ctx: PrintContext): boolean =>
  !!node && !ctx.source.isMissing(node) && ctx.source.firstToken(node)?.kind === "textblock" &&
  ctx.source.tokensOf(node).length === 1;

// ---- operators

const PRECEDENCE: Record<string, number> = {
  ",": 1,
  "||": 3,
  "??": 3,
  "&&": 4,
  "|": 5,
  "^": 6,
  "&": 7,
  "==": 8,
  "!=": 8,
  "===": 8,
  "!==": 8,
  "<": 9,
  "<=": 9,
  ">": 9,
  ">=": 9,
  in: 9,
  "<<": 10,
  ">>": 10,
  ">>>": 10,
  "+": 11,
  "-": 11,
  "": 11, // implied string concatenation
  "*": 12,
  "/": 12,
  "%": 12,
};

/** The operator as it is in the source: "" for strings that are joined by being adjacent */
export function operatorOf(node: any, ctx: Pick<PrintContext, "source">): string {
  const { source } = ctx;
  return source
    .tokensIn(source.end(node.left), source.start(node.right))
    .map((t) => t.text)
    .join("");
}

export const isAssignmentOperator = (op: string) =>
  op.endsWith("=") && !/^(==|!=|<=|>=|===|!==)$/.test(op);

export const printBinary: PrintNode = (node, path, print, ctx) => {
  const op = operatorOf(node, ctx);
  if (isAssignmentOperator(op)) return printAssignment(node, path, print, ctx);
  if (op === ",") {
    const parts = flattenChain(path, print, ctx, (o) => o === ",");
    return parts.map((p, i) => (i === 0 ? p.operand : [",", line, p.operand]));
  }
  return printChain(path, print, ctx, op);
};

interface ChainPart {
  operator: string;
  operand: Doc;
  /** directives between the previous operand and the operator */
  before: Doc | undefined;
  /** the operand is a string that goes on over more lines */
  isMultiline: boolean;
  node: LpcNode;
}

/** The operands of a chain of operators that are printed alike, e.g. `a + b + c` */
function flattenChain(
  path: AstPath<any>,
  print: PrintChild,
  ctx: PrintContext,
  sameLevel: (op: string) => boolean
): ChainPart[] {
  const node = path.getValue();
  const op = operatorOf(node, ctx);
  const left = node.left as LpcNode;
  const isChain = (n: LpcNode) =>
    n.kind === SyntaxKind.BinaryExpression && sameLevel(operatorOf(n, ctx)) && !n.comments?.length;

  let parts: ChainPart[];
  if (isChain(left)) {
    parts = path.call((p) => flattenChain(p, print, ctx, sameLevel), "left");
  } else if (isSyntheticParen(left, ctx) && isChain((left as any).expression) && !left.comments?.length) {
    parts = path.call((p) => flattenChain(p, print, ctx, sameLevel), "left", "expression");
  } else {
    parts = [
      {
        operator: "",
        operand: path.call(print, "left"),
        before: undefined,
        isMultiline: isMultilineString(left, ctx),
        node: left,
      },
    ];
  }

  const before = printDanglingComments(path, ctx, (c) => c.placement === "operator");
  const right = node.right as LpcNode;
  if (isSyntheticParen(right, ctx) && isChain((right as any).expression) && !right.comments?.length && sameLevel("")) {
    const rest = path.call((p) => flattenChain(p, print, ctx, sameLevel), "right", "expression") as ChainPart[];
    rest[0].operator = op;
    rest[0].before = before;
    parts.push(...rest);
  } else {
    parts.push({
      operator: op,
      operand: path.call(print, "right"),
      before,
      isMultiline: isMultilineString(right, ctx),
      node: right,
    });
  }
  return parts;
}

// a macro may be a string to the parser
const isString = (node: LpcNode, ctx: PrintContext) =>
  (node.kind === SyntaxKind.StringLiteral || node.kind === SyntaxKind.BytesLiteral) &&
  ctx.source.firstToken(node)?.kind === "string";

const isMultilineString = (node: LpcNode, ctx: PrintContext) =>
  isString(node, ctx) && !!ctx.source.firstToken(node)?.text.includes("\n");

/** Whether what is after a string starts a line, if the whole doesn't fit on one */
const endsLine = (node: LpcNode, ctx: PrintContext) =>
  isString(node, ctx) && /\\n"$/.test(ctx.source.firstToken(node)?.text ?? "");

const HUGGED = new Set([
  SyntaxKind.ArrayLiteralExpression,
  SyntaxKind.MappingLiteralExpression,
  SyntaxKind.FunctionExpression,
]);

function printChain(path: AstPath<any>, print: PrintChild, ctx: PrintContext, op: string): Doc {
  const level = PRECEDENCE[op];
  const parts = flattenChain(path, print, ctx, (o) => PRECEDENCE[o] === level);

  // Operands fill the lines, except that text goes on a new line where it does when it is shown
  const segments: Doc[][] = [[]];
  parts.forEach((part, i) => {
    const next = parts[i + 1];
    const operand = group(part.operand);
    const trailing = next && next.operator && !next.before ? [" ", next.operator] : "";
    const leading = part.before ? [part.operator, part.operator ? " " : ""] : "";
    const segment = segments[segments.length - 1];
    segment.push([leading, operand, trailing]);
    if (!next) return;
    if (next.before) segment.push([hardline, next.before, hardline]);
    else if (part.isMultiline) segment.push(hardline);
    else if (HUGGED.has(part.node.kind)) segment.push(" ");
    else if (endsLine(part.node, ctx) || (isString(part.node, ctx) && isString(next.node, ctx))) segments.push([]);
    else segment.push(line);
  });
  if (parts.some((p) => p.before)) return [join(line, segments), breakParent];
  if (parts.length === 2 && segments.length === 1 && op !== "&&" && op !== "||") {
    // an operand that breaks doesn't put the other on a line of its own
    const [left, separator, right] = segments[0];
    return [left, group([separator, right])];
  }
  if (segments.length === 1) return fill(segments[0]);
  return group(join(line, segments.map((s) => fill(s))));
}

/** Prints a value after its ` =`, on a line of its own if it doesn't fit */
export function printValue(node: LpcNode, printed: Doc, ctx: PrintContext): Doc {
  if (isTextBlock(node, ctx)) return [" ", printed];
  return HUGGED.has(node.kind) && !node.comments?.some((c) => c.leading)
    ? [" ", printed]
    : group(indent([line, printed]));
}

const printAssignment: PrintNode = (node, path, print, ctx) => [
  path.call(print, "left"),
  " ",
  operatorOf(node, ctx),
  printValue(node.right, path.call(print, "right"), ctx),
];

export const printTernary: PrintNode = (node, path, print) =>
  group([
    group(path.call(print, "condition")),
    indent([
      line,
      "? ",
      path.call(print, "whenTrue"),
      line,
      ": ",
      path.call(print, "whenFalse"),
    ]),
  ]);

export const printPrefix: PrintNode = (node, path, print, ctx) => {
  const token = ctx.source.firstToken(node)!;
  const operator = token.text;
  const operand = ctx.source.firstToken(node.operand)?.text;
  // - -x, + ++x
  const space = /^[-+&]/.test(operator) && operand?.startsWith(operator[0]) ? " " : "";
  return [operator, space, path.call(print, "operand")];
};

export const printPostfix: PrintNode = (node, path, print, ctx) => {
  const operator = ctx.source.tokensIn(ctx.source.end(node.operand), node.end);
  return [path.call(print, "operand"), operator.map((t) => t.text).join("")];
};

export const printParenthesized: PrintNode = (node, path, print, ctx) => {
  const expression = path.call(print, "expression");
  if (isSyntheticParen(node, ctx)) return expression;
  return group(["(", indent([softline, expression]), softline, ")"]);
};

export const printCast: PrintNode = (node, path, print, ctx) => {
  const { source } = ctx;
  const type = printTokens(source.tokensIn(source.start(node), source.start(node.expression)));
  return [type.replace(/ \*/g, "*"), path.call(print, "expression")];
};

// ---- access and calls

export const printProperty: PrintNode = (node, path, print, ctx) => {
  const { source } = ctx;
  const operator = source.tokensIn(source.end(node.expression), source.start(node.name))[0];
  return [path.call(print, "expression"), operator?.text ?? "", path.call(print, "name")];
};

export const printSuperAccess: PrintNode = (node, path, print) => [
  node.namespace ? path.call(print, "namespace") : "",
  "::",
  path.call(print, "name"),
];

export const printElementAccess: PrintNode = (node, path, print, ctx) => {
  const { source } = ctx;
  const open = source.tokensIn(source.end(node.expression), node.end)[0];
  return [
    path.call(print, "expression"),
    open?.text === "?." ? "?.[" : "[",
    group([indent([softline, path.call(print, "argumentExpression")]), softline]),
    "]",
  ];
};

/** `a..b`. Spaced out where it is not an index */
export const printRange: PrintNode = (node, path, print, ctx) => {
  const { source } = ctx;
  const parent = path.getParentNode() as LpcNode;
  const isIndex = parent?.kind === SyntaxKind.ElementAccessExpression;
  // the range of an index starts at what is indexed
  const dots = source.tokens[source.tokenIndexAt(node.left ? source.end(node.left) : source.start(node.right)) - (node.left ? 0 : 1)];
  const sep = isIndex ? dots?.text ?? ".." : parent?.kind === SyntaxKind.ForEachStatement ? " .. " : "..";
  return [
    node.left ? path.call(print, "left") : "",
    sep,
    node.right ? path.call(print, "right") : "",
  ];
};

/** A comma after the last item, where it isn't the formatter's to decide */
const hasTrailingComma = (items: LpcNode[], ctx: PrintContext) =>
  ctx.source.tokenAfter(items[items.length - 1])?.text === "," &&
  items[items.length - 1].kind !== SyntaxKind.OmittedExpression;

/** Prints a parenthesized list of arguments */
export function printArguments(
  path: AstPath<any>,
  print: PrintChild,
  ctx: PrintContext,
  open = "(",
  close = ")",
  before?: Doc
): Doc {
  const args: LpcNode[] = path.getValue().arguments ?? [];
  const printed = mapNodes(path, print, "arguments");
  const dangling = printDanglingComments(path, ctx);
  if (before) printed.unshift(before);
  if (args.length && hasTrailingComma(args, ctx)) printed.push([printed.pop()!, ","]);
  if (!printed.length) return [open, dangling ?? "", close];

  // an array or mapping that is the only argument: f(({ ... }))
  if (
    printed.length === 1 &&
    (args[0]?.kind === SyntaxKind.ArrayLiteralExpression || args[0]?.kind === SyntaxKind.MappingLiteralExpression) &&
    !isTextBlock(args[0], ctx) &&
    !args[0].comments?.length &&
    !dangling
  ) {
    return [open, printed[0], close];
  }

  if (args.some((a) => isTextBlock(a, ctx))) {
    // what comes after a text block's marker starts a line
    const parts: Doc[] = [];
    const offset = before ? 1 : 0;
    printed.forEach((p, i) => {
      parts.push(p);
      const isBlock = isTextBlock(args[i - offset], ctx);
      const isLast = i === printed.length - 1;
      if (isBlock) parts.push(hardline);
      if (!isLast) parts.push(", ");
    });
    return [open, parts, close];
  }
  return group([open, indent([softline, join([",", line], printed), dangling ? [hardline, dangling] : ""]), softline, close]);
}

export const printCall: PrintNode = (node, path, print, ctx) => [
  path.call(print, "expression"),
  printArguments(path, print, ctx),
];

export const printEvaluate: PrintNode = (node, path, print, ctx) => [
  "(*",
  path.call(print, "expression"),
  ")",
  printArguments(path, print, ctx),
];

export const printNew: PrintNode = (node, path, print, ctx) => {
  const { source } = ctx;
  const type = node.expression ? printTokens(source.tokensOf(node.expression)) : undefined;
  return printArguments(path, print, ctx, "new(", ")", type);
};

export const printNewStruct: PrintNode = (node, path, print, ctx) => {
  const { source } = ctx;
  const args = mapNodes(path, print, "arguments");
  const name = printTokens(source.tokensOf(node.type));
  const open = `(<${name}>`;
  if (!args.length) {
    const dangling = printDanglingComments(path, ctx);
    return dangling ? group([open, indent([line, dangling]), softline, ")"]) : `${open})`;
  }
  const comma = hasTrailingComma(node.arguments, ctx) ? "," : "";
  return group([open, indent([line, join([",", line], args), comma]), softline, ")"]);
};

export const printNamedArgument: PrintNode = (node, path, print) => [
  path.call(print, "name"),
  ": ",
  path.call(print, "initializer"),
];

export const printSpread: PrintNode = (node, path, print, ctx) => {
  const isPrefix = ctx.source.firstToken(node)?.text === "...";
  const expression = path.call(print, "expression");
  return isPrefix ? ["...", expression] : [expression, "..."];
};

export const printByRef: PrintNode = (node, path, print, ctx) => {
  const token = ctx.source.firstToken(node)!.text;
  return [token, token === "&" ? "" : " ", path.call(print, "expression")];
};

/** `catch(expr; nolog)`, `catch { }` and the like */
export const printCatch: PrintNode = (node, path, print, ctx) => {
  const keyword = ctx.source.firstToken(node)!.text;
  const parts: Doc[] = [keyword];
  if (node.expression) {
    const modifiers = node.catchModifiers?.length
      ? ["; ", join(", ", mapNodes(path, print, "catchModifiers"))]
      : "";
    parts.push(group(["(", indent([softline, path.call(print, "expression"), modifiers]), softline, ")"]));
  }
  if (node.block) parts.push(" ", path.call(print, "block"));
  return parts;
};

export const printCatchModifier: PrintNode = (node, path, print) =>
  node.expression
    ? [path.call(print, "name"), " ", path.call(print, "expression")]
    : path.call(print, "name");

export const printAwait: PrintNode = (node, path, print) => [
  "await ",
  path.call(print, "expression"),
];

export const printCoroutineCall: PrintNode = (node, path, print, ctx) => [
  ctx.source.firstToken(node)!.text,
  printArguments(path, print, ctx),
];

// ---- closures

export const printInlineClosure: PrintNode = (node, path, print, ctx) => {
  const dangling = printDanglingComments(path, ctx);
  const { body } = node;
  let printed: Doc;
  if (Array.isArray(body)) {
    const items = path.map((p) => print(p), "body") as Doc[];
    if (!items.length) return dangling ? ["(: ", dangling, " :)"] : ctx.source.tokensOf(node).length === 3 ? "(::)" : "(: :)";
    // the separators may be commas or semicolons
    printed = items.map((item, i) => {
      if (i === items.length - 1) return item;
      const sep = ctx.source.tokenAfter(body[i])?.text === ";" ? ";" : ",";
      return [item, sep, line];
    });
    const last = ctx.source.tokenAfter(body[body.length - 1]);
    if (last?.text === ";") printed = [printed, ";"];
  } else if (body.kind === SyntaxKind.Block && ctx.source.firstToken(body)?.text !== "{") {
    printed = path.call((p) => printStatementList(p, print, ctx), "body");
  } else if (body.kind === SyntaxKind.Block && isBareBlock(body, ctx)) {
    printed = path.call((p) => printStatementList(p, print, ctx), "body");
  } else {
    printed = path.call(print, "body");
    if (ctx.source.tokenAfter(body)?.text === ";") printed = [printed, ";"];
  }
  return group(["(:", indent([line, printed, dangling ? [hardline, dangling] : ""]), line, ":)"]);
};

/** A body that is a list of statements of which the first is a block: `(: { ... } 1 :)` */
function isBareBlock(body: any, ctx: PrintContext): boolean {
  const first = body.statements[0];
  return !!first && ctx.source.start(first) === ctx.source.start(body);
}

let printStatementList: (path: AstPath<any>, print: PrintChild, ctx: PrintContext) => Doc;
export function setStatementListPrinter(fn: typeof printStatementList) {
  printStatementList = fn;
}

/** `function int (int x) : int y = 1 { ... }` */
export const printFunctionExpression: PrintNode = (node, path, print, ctx) => {
  const { source } = ctx;
  const tokens = source.tokensIn(source.start(node), node.end);
  const open = tokens.findIndex((t) => t.text === "(" || t.text === "{" || t.text === ":");
  const head = printTokens(tokens.slice(0, open));
  const parts: Doc[] = [head];
  if (tokens[open].text === "(") {
    const named = tokens[open - 1]?.kind === "word" && tokens.slice(0, open).length > 1;
    const params = mapNodes(path, print, "parameters");
    parts.push(named ? " " : "", printParameterList(params));
  }
  // variables of the closure's context, which the parser puts in its body
  const context = getContextVariables(node, ctx);
  if (context) parts.push(" : ", context);
  parts.push(" ", path.call(print, "body"));
  return parts;
};

/** Position of the brace that opens a block */
export function bracePosition(block: any, ctx: PrintContext): number {
  const { source } = ctx;
  return source.tokensIn(source.start(block), block.end).find((t) => t.text === "{")?.start ?? source.start(block);
}

function getContextVariables(node: any, ctx: PrintContext): string | undefined {
  const { source } = ctx;
  const body = node.body;
  const first = source.firstToken(body);
  if (!first || first.text === "{") return undefined;
  const brace = bracePosition(body, ctx);
  return printVerbatim(sourceText(ctx, first.start, brace).trim()) as string;
}

export const printParameterList = (params: Doc[]): Doc =>
  params.length ? group(["(", indent([softline, join([",", line], params)]), softline, ")"]) : "()";

// ---- arrays and mappings

export const printArray: PrintNode = (node, path, print, ctx) => {
  const { source, options } = ctx;
  if (source.firstToken(node)?.kind === "textblock") return printLiteral(node, path, print, ctx);

  const elements: LpcNode[] = node.elements;
  const dangling = printDanglingComments(path, ctx);
  if (!elements.length) {
    return dangling ? group(["({", indent([hardline, dangling]), hardline, "})"]) : "({})";
  }

  const printed = mapNodes(path, print, "elements");
  const asPairs = elements.length % 2 === 0 && isPairArray(path, ctx);
  const parts: Doc[] = [];
  if (asPairs) {
    for (let i = 0; i < printed.length; i += 2) {
      const isLast = i + 2 >= printed.length;
      const id = Symbol("pair");
      const value = builders.indentIfBreak([softline, printed[i + 1]], { groupId: id });
      // a comment after the value doesn't break the pair
      const pair = hasComments(elements[i + 1])
        ? [printed[i], ", ", printed[i + 1]]
        : group([printed[i], ", ", value], { id });
      parts.push(pair, isLast ? "" : [",", hardline]);
    }
  } else {
    parts.push(join([",", line], printed));
  }

  // keep an array that starts on a line of its own as it is
  // see: https://prettier.io/docs/en/rationale.html#multi-line-objects
  const open = source.start(node);
  const first = firstPosition(elements[0], ctx);
  const shouldBreak = hasNewlineBetween(ctx, open, first);
  const lastOmitted = elements[elements.length - 1].kind === SyntaxKind.OmittedExpression;
  const endsInBlock = isTextBlock(elements[elements.length - 1], ctx);
  const comma = lastOmitted || options.trailingComma === "none" ? "" : endsInBlock ? "" : ifBreak(",");

  return group(
    [
      "({",
      indent([softline, parts, comma, dangling ? [hardline, dangling] : ""]),
      softline,
      "})",
    ],
    { shouldBreak }
  );
};

/** Start of a node, or of the comments before it */
export function firstPosition(node: LpcNode, ctx: PrintContext): number {
  const start = ctx.source.start(node);
  return Math.min(start, ...(node.comments ?? []).filter((c) => c.leading).map((c) => c.start));
}

/** Whether an array is a list of pairs, as it goes to certain variables or functions or has a hint */
function isPairArray(path: AstPath<any>, ctx: PrintContext): boolean {
  const names = new Set(ctx.options.pairVariables ?? []);
  const parent: any = path.getParentNode();
  const array = path.getValue();
  if (parent?.kind === SyntaxKind.BinaryExpression && parent.right === array) {
    if (isAssignmentOperator(operatorOf(parent, ctx)) && names.has(nameOf(parent.left, ctx))) return true;
  } else if (parent?.kind === SyntaxKind.VariableDeclaration && names.has(nameOf(parent.name, ctx))) {
    return true;
  }
  if (parent?.kind === SyntaxKind.CallExpression) {
    const name = calledName(parent.expression, ctx);
    const index = (parent.arguments as LpcNode[]).indexOf(array) + 1;
    const functions = ctx.options.pairFunctions ?? [];
    if (name && index && (functions.includes(name) || functions.includes(`${name}:${index}`))) return true;
  }
  // a hint before the statement
  let node: any;
  for (let i = 0; (node = path.getParentNode(i)); i++) {
    if (node.comments?.some((c: any) => c.leading && c.text?.includes("@prettier-pair"))) return true;
    if (isStatement(node)) break;
  }
  return false;
}

const isStatement = (node: LpcNode) =>
  (node.kind >= SyntaxKind.FirstStatement && node.kind <= SyntaxKind.LastStatement) ||
  node.kind === SyntaxKind.FunctionDeclaration;

const nameOf = (node: any, ctx: PrintContext) =>
  node?.kind === SyntaxKind.Identifier ? ctx.source.firstToken(node)?.text ?? "" : "";

/** The name of a function that is called: `f()`, `::f()`, `ob->f()` */
const calledName = (node: any, ctx: PrintContext): string =>
  node.kind === SyntaxKind.PropertyAccessExpression || node.kind === SyntaxKind.SuperAccessExpression
    ? nameOf(node.name, ctx)
    : nameOf(node, ctx);

export const printMapping: PrintNode = (node, path, print, ctx) => {
  const { options } = ctx;
  if (node.initializer) return group(["([:", path.call(print, "initializer"), "])"]);

  const elements: LpcNode[] = node.elements ?? [];
  const dangling = printDanglingComments(path, ctx);
  if (!elements.length) {
    return dangling ? group(["([", indent([hardline, dangling]), hardline, "])"]) : "([])";
  }
  const printed = mapNodes(path, print, "elements");
  return group([
    "([",
    indent([
      softline,
      group(join([",", line], printed)),
      options.trailingComma === "none" ? "" : ifBreak(","),
      dangling ? [hardline, dangling] : "",
    ]),
    softline,
    "])",
  ]);
};

export const printMappingEntry: PrintNode = (node, path, print, ctx) => {
  const key = path.call(print, "name");
  const values = node.elements ? mapNodes(path, print, "elements") : [];
  if (!node.elements) return key;
  if (values.length === 1 && HUGGED.has(node.elements[0].kind) && !node.elements[0].comments?.length) {
    return group([key, ": ", values[0]]);
  }
  return group([key, ":", group(indent([line, join([";", line], values)]))]);
};
