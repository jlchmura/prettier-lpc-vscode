import prettier, { Plugin, Printer } from "prettier";
import type { LPCOptions } from "../plugin";
import { LpcNode, ParsedSource } from "../parser";
import { AST_FORMAT, createPrinter, PrinterOptions } from "../plugin/printer";

interface Job {
  source: ParsedSource;
  ast: LpcNode;
  printer: Printer;
}

/**
 * What is being laid out. Prettier remembers plugins by what they look like as JSON, so it
 * would not take a new plugin with other functions; there is one plugin, for the current job.
 */
let current: Job;

const isNode = (n: any) => typeof n.kind === "number";
const printer = () => current.printer as any;

const layoutPlugin: Plugin = {
  languages: [{ name: "lpc layout", parsers: [AST_FORMAT] }],
  parsers: {
    [AST_FORMAT]: {
      astFormat: AST_FORMAT,
      parse: () => current.ast,
      locStart: (n: any) =>
        n === current.ast ? 0 : isNode(n) ? current.source.start(n) : n.start,
      locEnd: (n: any) =>
        n === current.ast ? current.source.text.length : isNode(n) ? current.source.end(n) : n.end,
    },
  },
  printers: {
    [AST_FORMAT]: {
      print: (path, options, print) => printer().print(path, options, print),
      printComment: (path, options) => printer().printComment(path, options),
      willPrintOwnComments: (path: any) => printer().willPrintOwnComments(path),
      canAttachComment: (node) => printer().canAttachComment(node),
      getCommentChildNodes: (node: any) => printer().getCommentChildNodes(node),
      isBlockComment: (node) => printer().isBlockComment(node),
      handleComments: {
        ownLine: (c: any) => printer().handleComments.ownLine(c),
        endOfLine: (c: any) => printer().handleComments.endOfLine(c),
        remaining: (c: any) => printer().handleComments.remaining(c),
      },
    } as Printer,
  },
};

/** The options prettier is run with: the user's, without those that are about the file as a whole. */
function layoutOptions(options: Partial<LPCOptions>) {
  const { printWidth, tabWidth, useTabs, trailingComma } = options;
  const result: Partial<LPCOptions> = { endOfLine: "lf" };
  if (printWidth !== undefined) result.printWidth = printWidth;
  if (tabWidth !== undefined) result.tabWidth = tabWidth;
  if (useTabs !== undefined) result.useTabs = useTabs;
  if (trailingComma !== undefined) result.trailingComma = trailingComma;
  return result;
}

/** Has prettier lay out a parsed source. Markers are left in the text. */
export function layOut(
  source: ParsedSource,
  options: Partial<LPCOptions>,
  printerOptions: PrinterOptions,
  root: LpcNode = source.file
): string {
  const comments = [...source.source.comments, ...source.source.markers]
    .map((c) => ({ ...c }))
    .sort((a, b) => a.start - b.start);
  const ast = root as LpcNode;
  ast.comments = comments;

  const previous = current;
  current = { source, ast, printer: createPrinter(source, options as LPCOptions, printerOptions) };
  try {
    return prettier.format(source.text, {
      ...layoutOptions(options),
      parser: AST_FORMAT,
      plugins: [layoutPlugin],
    });
  } finally {
    current = previous;
  }
}
