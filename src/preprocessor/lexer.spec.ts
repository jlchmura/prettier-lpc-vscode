import { lex } from "./lexer";

const tokens = (text: string) => lex(text).tokens.map((t) => `${t.kind} ${t.text}`);

describe("lex", () => {
  test("closures and symbols are one token", () => {
    expect(tokens(`x = ({ #'foo, #'::foo, #'a::b, #'[..<], #'({, 'a, ''b, 'c', '({ 1 }) });`)).toEqual([
      "word x", "punct =", "punct (", "punct {",
      "closure #'foo", "punct ,", "closure #'::foo", "punct ,", "closure #'a::b", "punct ,",
      "closure #'[..<]", "punct ,", "closure #'({", "punct ,",
      "symbol 'a", "punct ,", "symbol ''b", "punct ,", "char 'c'", "punct ,",
      "quote '", "punct (", "punct {", "number 1", "punct }", "punct )",
      "punct }", "punct )", "punct ;",
    ]);
  });

  test("literals are one token", () => {
    expect(tokens('x = `a${f(`b${c}`)}d` + `e`;')).toEqual([
      "word x", "punct =", "template `a${f(`b${c}`)}d`", "punct +", "template `e`", "punct ;",
    ]);
    expect(tokens(`string s = @END\n#if "\nEND;`)).toEqual([
      "word string", "word s", "punct =", `textblock @END\n#if "\nEND`, "punct ;",
    ]);
    expect(tokens(`x = b"\\n" "a\n b";`)).toEqual(["word x", "punct =", `string b"\\n"`, `string "a\n b"`, "punct ;"]);
  });

  test("operators are split alike in code of any kind", () => {
    expect(tokens(`int **a = b >> c >>= ({});`)).toEqual([
      "word int", "punct *", "punct *", "word a", "punct =", "word b", "punct >>", "word c", "punct >>=",
      "punct (", "punct {", "punct }", "punct )", "punct ;",
    ]);
  });

  test("directives are no tokens, and disabled code is not read", () => {
    const { tokens: code, directives, disabled, comments } = lex(
      `#define A(x) \\\n  #x /* c */\n# if 0\nit's not code\n# else // d\nint y;\n#endif\n`
    );
    expect(directives.map((d) => [d.name, d.arg])).toEqual([
      ["define", " A(x) \\\n  #x /* c */"],
      ["if", " 0"],
      ["else", " // d"],
      ["endif", ""],
    ]);
    expect(disabled).toHaveLength(1);
    expect(code.map((t) => t.text)).toEqual(["int", "y", ";"]);
    expect(comments).toEqual([]);
  });

  test("the argument of a directive includes the line its last backslash continues", () => {
    expect(lex(`#define A 1 \\\n\nint x;`).directives[0].arg).toBe(" A 1 \\\n");
  });

  test("marks of old editors are left out", () => {
    expect(tokens("﻿int x;\n\x1a")).toEqual(["word int", "word x", "punct ;"]);
  });
});
