import type { Parser } from "prettier";
import type { LPCOptions } from ".";
import { formatLpc } from "../format";

export { ParserError } from "../parser";

/** What prettier gets for an AST: the formatted source. See ../format for how it is made. */
export interface FormattedSource {
  type: "formatted";
  text: string;
  start: number;
  end: number;
}

export const locStart = (node: FormattedSource) => node.start;
export const locEnd = (node: FormattedSource) => node.end;

export const parse = (
  text: string,
  _parsers: { [parserName: string]: Parser },
  options: LPCOptions
): FormattedSource => ({
  type: "formatted",
  text: formatLpc(text, options),
  start: 0,
  end: text.length,
});
