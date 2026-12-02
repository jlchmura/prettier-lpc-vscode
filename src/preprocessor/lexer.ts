/**
 * A small, context-free lexer that splits LPC source into tokens, comments and
 * preprocessor directives *without* evaluating any of them.
 *
 * Parsing is the language server's job (see ../parser). What is needed here is
 * everything a compiler throws away: where each directive starts and ends, and a
 * flat token stream to compare the formatter's output with its input.
 */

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

const WORD = /[\p{L}_$][\p{L}\p{N}_$]*/uy;
const NUMBER =
  /0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*(?:\.(?=\d)[\d_]+)?|\.\d[\d_]*)(?:[eE][+-]?\d+)?/y;
const CHAR = /'(?:\\(?:[0-7]{1,3}|x[0-9a-fA-F]+|[uU][0-9a-fA-F]+|[^])|[^\\\n])'/uy;
const SYMBOL = /'+[\p{L}_$][\p{L}\p{N}_$]*/uy;
const CLOSURE_NAME = /#'(?:(?:[\p{L}_$][\p{L}\p{N}_$]*)?::)*[\p{L}_$][\p{L}\p{N}_$]*/uy;
const CLOSURE_OPERATOR =
  /#'(?:\[(?:[<>]?\.\.[<>]?\]?|,\]|[<>]?\]?)|\(\{|\(\[|\(<|\?!|\?|>>>=|>>>|<<=|>>=|<<|>>|&&=|\|\|=|&&|\|\||==|!=|<=|>=|\+=|-=|\*=|\/=|%=|&=|\|=|\^=|->|\+\+|--|[-+*\/%&|^!~<>=.,])/y;
const DIRECTIVE = /#[ \t]*([a-zA-Z_]\w*)/y;
const TEXTBLOCK = /@@?([\p{L}_$][\p{L}\p{N}_$]*)/uy;

function matchAt(re: RegExp, text: string, pos: number): RegExpExecArray | null {
  re.lastIndex = pos;
  return re.exec(text);
}

function isLineStart(text: string, pos: number): boolean {
  for (let i = pos - 1; i >= 0; i--) {
    const ch = text[i];
    if (ch === "\n" || ch === "\r") return true;
    if (ch !== " " && ch !== "\t" && ch !== "\f") return false;
  }
  return true;
}

function endOfLine(text: string, pos: number): number {
  const nl = text.indexOf("\n", pos);
  return nl < 0 ? text.length : nl;
}

/** Position after the closing quote of the string at `pos`, or -1 if it is not terminated before `limit`. */
function scanString(text: string, pos: number, limit = text.length): number {
  for (let i = pos + 1; i < limit; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === '"') return i + 1;
  }
  return -1;
}

/** Position after a template literal's closing backtick */
function scanTemplate(text: string, pos: number): number {
  let i = pos + 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\") i += 2;
    else if (ch === "`") return i + 1;
    else if (ch === "$" && text[i + 1] === "{") {
      let depth = 1;
      i += 2;
      while (i < text.length && depth > 0) {
        const c = text[i];
        if (c === "`") {
          i = scanTemplate(text, i);
          if (i < 0) return -1;
          continue;
        }
        if (c === '"') {
          i = scanString(text, i);
          if (i < 0) return -1;
          continue;
        }
        if (c === "{") depth++;
        else if (c === "}") depth--;
        i++;
      }
    } else i++;
  }
  return -1;
}

/** Position after a text block's closing marker, or -1 if there is none */
function scanTextBlock(text: string, pos: number): number {
  const open = matchAt(TEXTBLOCK, text, pos);
  if (!open) return -1;
  const marker = open[1].replace(/\$/g, "\\$&");
  const close = new RegExp(`^[ \\t]*${marker}(?![\\p{L}\\p{N}_$])`, "mu");
  const bodyStart = endOfLine(text, pos);
  const rest = close.exec(text.substring(bodyStart));
  return rest ? bodyStart + rest.index + rest[0].length : -1;
}

/**
 * The end of the directive starting at `pos`: the end of its line, taking in lines
 * continued with a backslash. A comment that closes the line is part of the directive,
 * unless it goes on over more lines - then it is left to be a comment of its own.
 */
function scanDirectiveEnd(text: string, pos: number, name: string): number {
  // text of these goes as is; quotes and slashes in it mean nothing
  const isRaw = !/^(define|if|ifdef|ifndef|elif|else|endif|include|undef)$/.test(name);
  let i = pos;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\n") return i;
    if (ch === "\\" && text[i + 1] === "\n") {
      i += 2;
      continue;
    }
    if (!isRaw) {
      if (ch === '"') {
        const end = scanDirectiveString(text, i);
        i = end < 0 ? scanBrokenString(text, i) : end;
        continue;
      }
      if (ch === "/" && text[i + 1] === "/") {
        return endOfLine(text, i);
      }
      if (ch === "/" && text[i + 1] === "*") {
        const close = text.indexOf("*/", i + 2);
        if (close < 0) return endOfLine(text, i);
        const comment = text.substring(i, close + 2);
        if (comment.includes("\n")) {
          const rest = text.substring(close + 2, endOfLine(text, close + 2));
          if (!rest.trim()) return i;
        }
        i = close + 2;
        continue;
      }
    }
    i++;
  }
  return text.length;
}

/** A string with a line break in it, as in old definitions of one */
function scanBrokenString(text: string, pos: number): number {
  const next = endOfLine(text, pos) + 1;
  const line = text.substring(next, endOfLine(text, next));
  const close = line.indexOf('"');
  return close >= 0 && line.indexOf('"', close + 1) < 0 ? next + close + 1 : pos + 1;
}

function scanDirectiveString(text: string, pos: number): number {
  for (let i = pos + 1; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\") {
      i++;
    } else if (ch === '"') return i + 1;
    else if (ch === "\n") return -1;
  }
  return -1;
}

export const isConditionalStart = (name: string) =>
  name === "if" || name === "ifdef" || name === "ifndef";

const isConstantFalse = (d: Directive) =>
  (d.name === "if" || d.name === "elif") &&
  /^\(*\s*0+\s*\)*$/.test(stripComments(d.arg).trim());

export function stripComments(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    if (text[i] === '"') {
      const end = scanDirectiveString(text, i);
      const stop = end < 0 ? i + 1 : end;
      out += text.substring(i, stop);
      i = stop;
    } else if (text.startsWith("//", i)) {
      i = endOfLine(text, i);
    } else if (text.startsWith("/*", i)) {
      const close = text.indexOf("*/", i + 2);
      i = close < 0 ? text.length : close + 2;
      out += " ";
    } else {
      out += text[i++];
    }
  }
  return out;
}

/** The start of the line of the directive that ends the disabled branch starting at `pos`. */
function skipDisabledBranch(text: string, pos: number): number {
  let depth = 0;
  let i = pos;
  while (i < text.length) {
    const lineEnd = endOfLine(text, i);
    const m = /^[ \t]*#[ \t]*(\w+)/.exec(text.substring(i, lineEnd));
    if (m) {
      const name = m[1];
      if (isConditionalStart(name)) depth++;
      else if (depth === 0 && /^(elif|else|endif)$/.test(name)) return i;
      else if (name === "endif") depth--;
    }
    i = lineEnd + 1;
  }
  return -1;
}

export function lex(text: string): LexResult {
  const tokens: Token[] = [];
  const comments: Comment[] = [];
  const directives: Directive[] = [];
  const disabled: DisabledCode[] = [];
  let pos = 0;

  const push = (kind: TokenKind, end: number) => {
    tokens.push({ kind, text: text.substring(pos, end), start: pos, end });
    pos = end;
  };

  while (pos < text.length) {
    const ch = text[pos];

    // \x1a is an end-of-file mark left by old editors
    if (/\s|\ufeff|\x1a/.test(ch)) {
      pos++;
      continue;
    }

    if (ch === "/" && text[pos + 1] === "/") {
      const end = endOfLine(text, pos);
      const body = text.substring(pos, end).trimEnd();
      comments.push({ kind: "line", text: body, start: pos, end: pos + body.length });
      pos = end;
      continue;
    }
    if (ch === "/" && text[pos + 1] === "*") {
      const close = text.indexOf("*/", pos + 2);
      const end = close < 0 ? text.length : close + 2;
      comments.push({ kind: "block", text: text.substring(pos, end), start: pos, end });
      pos = end;
      continue;
    }

    if (ch === "#") {
      const m = isLineStart(text, pos) ? matchAt(DIRECTIVE, text, pos) : null;
      if (m) {
        const name = m[1];
        const argStart = pos + m[0].length;
        const end = scanDirectiveEnd(text, argStart, name);
        const directive: Directive = {
          kind: "directive",
          name,
          text: text.substring(pos, end).trimEnd(),
          arg: text.substring(argStart, end),
          argStart,
          start: pos,
          end: pos + text.substring(pos, end).trimEnd().length,
        };
        directives.push(directive);
        pos = end;
        if (isConstantFalse(directive)) {
          const bodyStart = Math.min(endOfLine(text, pos) + 1, text.length);
          const bodyEnd = skipDisabledBranch(text, bodyStart);
          if (bodyEnd > bodyStart) {
            disabled.push({ kind: "disabled", start: bodyStart, end: bodyEnd });
            pos = bodyEnd;
          }
        }
        continue;
      }
      const closure = matchAt(CLOSURE_NAME, text, pos) ?? matchAt(CLOSURE_OPERATOR, text, pos);
      if (closure) {
        push("closure", pos + closure[0].length);
        continue;
      }
      push("punct", pos + 1);
      continue;
    }

    if (ch === '"') {
      const end = scanString(text, pos);
      push("string", end < 0 ? text.length : end);
      continue;
    }

    if (ch === "`") {
      const end = scanTemplate(text, pos);
      push(end < 0 ? "punct" : "template", end < 0 ? pos + 1 : end);
      continue;
    }

    if (ch === "@") {
      const end = scanTextBlock(text, pos);
      push(end < 0 ? "punct" : "textblock", end < 0 ? pos + 1 : end);
      continue;
    }

    if (ch === "'") {
      const char = text.startsWith("'''", pos) ? "'''" : matchAt(CHAR, text, pos)?.[0];
      if (char && char !== "''") {
        push("char", pos + char.length);
        continue;
      }
      const symbol = matchAt(SYMBOL, text, pos);
      if (symbol) {
        push("symbol", pos + symbol[0].length);
        continue;
      }
      push("quote", pos + 1);
      continue;
    }

    if (/\d/.test(ch) || (ch === "." && /\d/.test(text[pos + 1] ?? "") && text[pos - 1] !== ".")) {
      const m = matchAt(NUMBER, text, pos);
      if (m) {
        push("number", pos + m[0].length);
        continue;
      }
    }

    const word = matchAt(WORD, text, pos);
    if (word) {
      const end = pos + word[0].length;
      if (word[0] === "b" && text[end] === '"') {
        const strEnd = scanString(text, end);
        if (strEnd > 0) {
          push("string", strEnd);
          continue;
        }
      }
      push("word", end);
      continue;
    }

    const punct = PUNCTUATION.find((p) => text.startsWith(p, pos));
    push("punct", pos + (punct?.length ?? 1));
  }

  return { text, tokens, comments, directives, disabled };
}
