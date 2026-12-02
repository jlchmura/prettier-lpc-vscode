import { findChange } from "./verify";

describe("findChange", () => {
  const same = (a: string, b: string) => expect(findChange(a, b)).toBe(-1);
  const differs = (a: string, b: string) => expect(findChange(a, b)).toBeGreaterThanOrEqual(0);

  test("spacing doesn't matter", () => {
    same(`int x=1;`, `int x = 1;`);
    same(`#define A(x)  x+1`, `#define A(x) \\\n  x + 1`);
  });

  test("tokens do", () => {
    differs(`a - -b;`, `a--b;`);
    differs(`int x;`, `intx;`);
    differs(`"a  b";`, `"a b";`);
    differs(`x = 1;`, `x = 2;`);
  });

  test("trailing commas may be added to arrays and mappings only", () => {
    same(`a = ({ 1, 2 });`, `a = ({ 1, 2, });`);
    same(`a = ([ 1: 2 ]);`, `a = ([ 1: 2, ]);`);
    differs(`f(1, 2);`, `f(1, 2,);`);
  });

  test("semicolons may be added at the end of a block, but not in a macro", () => {
    same(`f() { a() }`, `f() { a(); }`);
    same(`f() { a();; }`, `f() { a(); }`);
    differs(`class A { int x; }`, `class A { int x; };`);
    differs(`a() b();`, `a(); b();`);
    differs(`#define A foo()`, `#define A foo();`);
  });

  test("comments and directives must stay", () => {
    differs(`// foo\nint x;`, `int x;`);
    differs(`#ifdef A\nint x;\n#endif`, `#ifdef A\nint x;`);
    differs(`a(\n#ifdef A\nb\n#endif\n);`, `a(\n#ifdef A\nb);\n#endif`);
    differs(`#if 0\nfoo  bar\n#endif`, `#if 0\nfoo bar\n#endif`);
    differs(`#define A(x) 1`, `#define A (x) 1`);
  });

  test("parentheses around an array or mapping may go", () => {
    same(`x = (({ 1 }));`, `x = ({ 1 });`);
    same(`return ((([ 1: 2 ])));`, `return ([ 1: 2 ]);`);
    differs(`x = ({ 1 });`, `x = (({ 1 }));`);
    differs(`x = (({ 1 }) + y);`, `x = ({ 1 }) + y;`);
    differs(`x = (a);`, `x = a;`);
    differs(`f(({ 1 }));`, `f({ 1 });`);
    differs(`#define A (({ 1 }))`, `#define A ({ 1 })`);
  });
});
