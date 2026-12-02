import * as prettier from "prettier";
import * as prettierPlugin from "../..";
import { findChange } from "../../../format/verify";
import { ParserError } from "../../../parser";

const run = (input: string, options?: Partial<prettierPlugin.LPCOptions>) =>
  prettier.format(input, {
    parser: prettierPlugin.AST_PARSER_NAME,
    plugins: [prettierPlugin],
    printWidth: 80,
    tabWidth: 2,
    ...options,
  });

const format = (
  input: string,
  options?: Partial<prettierPlugin.LPCOptions>
) => {
  const formatted = run(input, options);
  expect(findChange(input, formatted)).toBe(-1);
  expect(run(formatted, options)).toBe(formatted);
  return formatted;
};

describe("#define", () => {
  test("constants and values", () => {
    expect(
      format(`#define   FOO
#define BAR     1+2   // three
# define PATH "/std/" "room"
#define FLAGS (A|B)	/* both */
#define STR "it's // not a comment"
#define T mixed *
#define OPEN ({
  #define INDENTED "x"
`)
    ).toMatchInlineSnapshot(`
      "#define FOO
      #define BAR 1 + 2 // three
      #define PATH "/std/" "room"
      #define FLAGS (A | B) /* both */
      #define STR "it's // not a comment"
      #define T mixed *
      #define OPEN ({
      #define INDENTED "x"
      "
    `);
  });

  test("macros with parameters", () => {
    expect(
      format(`#define MAX( a,b )   ((a)>(b)?(a):(b))
#define NAME(x) x->query_name( )
#define EMPTY() foo()
#define NOT_A_MACRO (x) + 1
#define STRINGIZE(x) #x
#define PASTE(a,b) a##b
`)
    ).toMatchInlineSnapshot(`
      "#define MAX(a, b) ((a) > (b) ? (a) : (b))
      #define NAME(x) x->query_name()
      #define EMPTY() foo()
      #define NOT_A_MACRO (x) + 1
      #define STRINGIZE(x) #x
      #define PASTE(a, b) a##b
      "
    `);
  });

  test("a macro with more than one line", () => {
    expect(
      format(`#define CHECK(x)  do { \\
  if(!(x)) return 0; \\
        else count++; \\
   } while(0)
#define LIST ({ \\
  "one",\\
    "two", })
#define IF_DEBUG(x) if (debug) \\
   write(x)
#define BLOCK(x) { foo(x); \\
  bar(x); }
`)
    ).toMatchInlineSnapshot(`
      "#define CHECK(x) \\
        do { \\
          if (!(x)) return 0; \\
          else count++; \\
        } while (0)
      #define LIST ({ \\
        "one", \\
        "two", \\
      })
      #define IF_DEBUG(x) \\
        if (debug) write(x)
      #define BLOCK(x) { \\
        foo(x); \\
        bar(x); \\
      }
      "
    `);
  });

  test("a macro that is too long for one line", () => {
    expect(
      format(
        `#define MESSAGE(who) sprintf("%s has been seen in the neighbourhood of %s lately", who->query_name(), environment(who)->query_short())`
      )
    ).toMatchInlineSnapshot(`
      "#define MESSAGE(who) \\
        sprintf( \\
          "%s has been seen in the neighbourhood of %s lately", \\
          who->query_name(), \\
          environment(who)->query_short() \\
        )
      "
    `);
  });

  test("text that is not code is kept as it is", () => {
    expect(
      format(`#define BEGIN   if (x) {
#define END }  else { y(); }
#define LOOP(i,n)   for (i=0; i<n; i++)
#define MULTI  foo( \\
    bar, \\
       baz
#define WITH_COMMENT(x) foo(x, /* why */ \\
      1)
`)
    ).toMatchInlineSnapshot(`
      "#define BEGIN if (x) {
      #define END }  else { y(); }
      #define LOOP(i, n) for (i=0; i<n; i++)
      #define MULTI foo( \\
          bar, \\
             baz
      #define WITH_COMMENT(x) foo(x, /* why */ \\
            1)
      "
    `);
  });

  test("inside a function", () => {
    expect(
      format(`void f() {
      #define LOCAL 5
int x=LOCAL;
#undef   LOCAL
}`)
    ).toMatchInlineSnapshot(`
      "void f() {
      #define LOCAL 5
        int x = LOCAL;
      #undef LOCAL
      }
      "
    `);
  });

  test("does not add a semicolon to the last statement", () => {
    expect(format(`#define F(x) foo(x); \\\n  bar(x)\n`))
      .toMatchInlineSnapshot(`
      "#define F(x) \\
        foo(x); \\
        bar(x)
      "
    `);
  });
});

describe("uses of macros", () => {
  test("in strings", () => {
    expect(
      format(`inherit ROOM_DIR"room.c";
void f() { write(BOLD "x" NORM+"y"); tell(RED BOLD"z"); x = COLOR(1) "a"; y = "a"B; }`)
    ).toMatchInlineSnapshot(`
      "inherit ROOM_DIR "room.c";
      void f() {
        write(BOLD "x" NORM + "y");
        tell(RED BOLD "z");
        x = COLOR(1) "a";
        y = "a"B;
      }
      "
    `);
  });

  test("as types and modifiers", () => {
    expect(
      format(`STATUS foo=1;
NOSAVE int bar;
VOID f(STATUS a, MAP *b) { STATUS *c; }
`)
    ).toMatchInlineSnapshot(`
      "STATUS foo = 1;
      NOSAVE int bar;
      VOID f(STATUS a, MAP *b) { STATUS *c; }
      "
    `);
  });

  test("as statements", () => {
    expect(
      format(`TWO_EXIT("room/a", "north",
  "room/b", "south",
  "A room.\\n", 1)
void f() {
  DEBUG("x")
  CHECK(y)
  if (a) ASSERT(b) else ASSERT(c)
  FOREACH(x,arr) { foo(x); }
}`)
    ).toMatchInlineSnapshot(`
      "TWO_EXIT("room/a", "north", "room/b", "south", "A room.\\n", 1)
      void f() {
        DEBUG("x")
        CHECK(y)
        if (a) ASSERT(b)
        else ASSERT(c)
        FOREACH(x, arr) {
          foo(x);
        }
      }
      "
    `);
  });

  test("code that only makes sense with its macros expanded is left alone", () => {
    expect(
      format(`void f(int x) {
  a=1;
  if (x IS_IN  list) {   b( ); }
  c=2;
}`)
    ).toMatchInlineSnapshot(`
      "void f(int x) {
        a = 1;
        if (x IS_IN  list) {   b( ); }
        c = 2;
      }
      "
    `);
  });
});

describe("#if", () => {
  test("around declarations", () => {
    expect(
      format(`#ifndef __FOO_H__
#define __FOO_H__

#if defined(A)&&B>2
int x=1;
#elif   defined C
int x=2;
#else   // neither
int x=3;

string y;
#endif

#endif /* __FOO_H__ */
`)
    ).toMatchInlineSnapshot(`
      "#ifndef __FOO_H__
      #define __FOO_H__

      #if defined(A) && B > 2
      int x = 1;
      #elif defined C
      int x = 2;
      #else // neither
      int x = 3;

      string y;
      #endif

      #endif /* __FOO_H__ */
      "
    `);
  });

  test("around statements", () => {
    expect(
      format(`void f() {
  foo();
#ifdef A
bar();
   if (x) { baz(); }
#else

     qux();
#endif

  end();
#ifdef B
#endif
}`)
    ).toMatchInlineSnapshot(`
      "void f() {
        foo();
      #ifdef A
        bar();
        if (x) {
          baz();
        }
      #else

        qux();
      #endif

        end();
      #ifdef B
      #endif
      }
      "
    `);
  });

  test("around items of a list", () => {
    expect(
      format(`mixed a = ({ 1,
#ifdef A
 2, 3,
#else
 4,
#endif
 5 });
mapping m = ([
#ifdef A
"a":1,
#endif
"b":2 ]);
void f(int a,
#ifdef A
int b,
#endif
int c) { f(a,
#ifdef A
  b,
#endif
  c); }
`)
    ).toMatchInlineSnapshot(`
      "mixed a = ({
        1,
      #ifdef A
        2,
        3,
      #else
        4,
      #endif
        5,
      });
      mapping m = ([
      #ifdef A
        "a": 1,
      #endif
        "b": 2,
      ]);
      void f(
        int a,
      #ifdef A
        int b,
      #endif
        int c
      ) {
        f(
          a,
      #ifdef A
          b,
      #endif
          c
        );
      }
      "
    `);
  });

  test("branches that are alternatives", () => {
    expect(
      format(`int f() {
  if (x)
#ifdef A
foo();
#else
bar();
#endif
  return
#ifdef A
    1+1;
#else
    2+2;
#endif
}`)
    ).toMatchInlineSnapshot(`
      "int f() {
        if (x)
      #ifdef A
          foo();
      #else
          bar();
      #endif
        return
      #ifdef A
          1 + 1;
      #else
          2 + 2;
      #endif
      }
      "
    `);
  });

  test("branches with unbalanced brackets", () => {
    expect(
      format(`#ifdef A
void f(int x) {
#else
void f(int x,int y) {
#endif
  if (x)
   {
#if B
   if(a==1) {
#else
   if(a==2&&b) {
#endif
    foo( );
  }
   }
}
`)
    ).toMatchInlineSnapshot(`
      "#ifdef A
      void f(int x) {
      #else
      void f(int x, int y) {
      #endif
        if (x) {
      #if B
          if (a == 1) {
      #else
          if (a == 2 && b) {
      #endif
            foo();
          }
        }
      }
      "
    `);
  });

  test("a bracket opened and closed in different conditionals", () => {
    expect(
      format(`void f() {
#ifdef A
  if (x) {
#endif
      foo();
#ifdef A
  }
#endif
#ifndef B
    while(1) {
#else
    while(2) {
#endif
   bar();
     }
}
`)
    ).toMatchInlineSnapshot(`
      "void f() {
      #ifdef A
        if (x) {
      #endif
          foo();
      #ifdef A
        }
      #endif
      #ifndef B
        while (1) {
      #else
        while (2) {
      #endif
          bar();
        }
      }
      "
    `);
  });

  test("alternative function headers and modifiers", () => {
    expect(
      format(`#ifdef A
public int f(string|string* a)
#else
public int f(mixed a)
#endif
{ return 1; }
#ifdef B
private
#else
protected
#endif
int g() { return 1; }
`)
    ).toMatchInlineSnapshot(`
      "#ifdef A
      public int f(string|string *a)
      #else
      public int f(mixed a)
      #endif
      { return 1; }
      #ifdef B
      private
      #else
      protected
      #endif
      int g() { return 1; }
      "
    `);
  });

  test("inside an expression", () => {
    expect(
      format(`void f() {
  if (a
#ifdef A
      &&b
#endif
      ) c();
  x = a
#ifdef A
   +b
#else
   +c
#endif
   ;
}`)
    ).toMatchInlineSnapshot(`
      "void f() {
        if (
          a
      #ifdef A
          && b
      #endif
        ) c();
        x =
          a
      #ifdef A
          + b
      #else
          + c
      #endif
        ;
      }
      "
    `);
  });

  test("around else", () => {
    expect(
      format(`void f() {
  if (a) { b(); }
#ifdef A
  else if (c) { d(); }
#endif
  else e();
  if (a) b();
#ifdef A
  else
#endif
  { c(); }
}`)
    ).toMatchInlineSnapshot(`
      "void f() {
        if (a) {
          b();
        }
      #ifdef A
        else if (c) {
          d();
        }
      #endif
        else e();
        if (a) b();
      #ifdef A
        else
      #endif
        {
          c();
        }
      }
      "
    `);
  });

  test("inside a switch", () => {
    expect(
      format(`void f() {
switch(x) {
case 1:
#ifdef A
  foo();
#endif
  break;
#ifdef B
case 2: bar(); break;
#else
case 3: baz(); break;
#endif
default: qux();
}
}`)
    ).toMatchInlineSnapshot(`
      "void f() {
        switch (x) {
          case 1:
      #ifdef A
            foo();
      #endif
            break;
      #ifdef B
          case 2:
            bar();
            break;
      #else
          case 3:
            baz();
            break;
      #endif
          default:
            qux();
        }
      }
      "
    `);
  });

  test("nested conditionals", () => {
    expect(
      format(`void f() {
if (x
#ifdef A
#ifdef B
&& a
#else
&& b
#endif
#else
&& c
#endif
) d();
}`)
    ).toMatchInlineSnapshot(`
      "void f() {
        if (
          x
      #ifdef A
      #ifdef B
          && a
      #else
          && b
      #endif
      #else
          && c
      #endif
        ) d();
      }
      "
    `);
  });

  test("#if 0 is left alone", () => {
    expect(
      format(`int x=1;
#if 0
This isn't   code, it's "text
#ifdef A
  { (
#endif
#else
int   y=2;
#endif
`)
    ).toMatchInlineSnapshot(`
      "int x = 1;
      #if 0
      This isn't   code, it's "text
      #ifdef A
        { (
      #endif
      #else
      int y = 2;
      #endif
      "
    `);
  });

  test("unmatched directives do not get lost", () => {
    expect(
      format(`#ifdef A
int x=1;
`)
    ).toMatchInlineSnapshot(`
      "#ifdef A
      int x = 1;
      "
    `);
  });

  test("syntax errors are reported where they are", () => {
    expect.assertions(2);
    try {
      run(`#ifdef A\nint x = 1;\n#endif\nvoid f() { foo(; }\n`);
    } catch (e) {
      expect(e).toBeInstanceOf(ParserError);
      expect((e as ParserError).loc.start).toEqual({ line: 4, column: 16 });
    }
  });
});

describe("other directives", () => {
  test("are tidied", () => {
    expect(
      format(`#  include   <config.h>
 #include "foo.h"   // bar
#pragma   strict_types,save_types
#undef  FOO
#echo  don't "touch   this
`)
    ).toMatchInlineSnapshot(`
      "#include <config.h>
      #include "foo.h"   // bar
      #pragma strict_types,save_types
      #undef FOO
      #echo don't "touch   this
      "
    `);
  });

  test("closures at the start of a line are not directives", () => {
    expect(
      format(`mixed *a = ({
#'foo,
#'bar
});`)
    ).toMatchInlineSnapshot(`
      "mixed *a = ({
        #'foo,
        #'bar,
      });
      "
    `);
  });

  test("text in strings and comments is no directive", () => {
    expect(
      format(`void f() {
  x = @TEXT
#define NOT_ONE   1
TEXT;
  /*
#if not this   either
   */
}`)
    ).toMatchInlineSnapshot(`
      "void f() {
        x = @TEXT
      #define NOT_ONE   1
      TEXT;
        /*
      #if not this   either
         */
      }
      "
    `);
  });

  test("with Windows line endings", () => {
    expect(run(`#define A(x) foo(x); \\\r\n  bar(x)\r\nint  y;\r\n`))
      .toMatchInlineSnapshot(`
      "#define A(x) \\
        foo(x); \\
        bar(x)
      int y;
      "
    `);
  });
});

describe("reported issues", () => {
  test("#2 function expressions as arguments", () => {
    expect(
      format(`f() { files = filter(files, function(string file) {
        return strlen(file) <= 18 && pcre_match( file, "^[a-z0-9_]+$" ) ;
    }, ) ; }`)
    ).toMatchInlineSnapshot(`
      "f() {
        files =
          filter(
            files,
            function(string file) {
              return strlen(file) <= 18 && pcre_match(file, "^[a-z0-9_]+$");
            },
          );
      }
      "
    `);
  });

  test("#22 FluffOS class constructors", () => {
    expect(
      format(
        `f() { d[type] = new (class denomination, currency : type, factor : 1.0); }`
      )
    ).toMatchInlineSnapshot(`
      "f() { d[type] = new(class denomination, currency: type, factor: 1.0); }
      "
    `);
  });

  test("#24 calls of function pointers", () => {
    expect(format(`f() { int dam = (*dam_func)(caller) ; }`))
      .toMatchInlineSnapshot(`
      "f() { int dam = (*dam_func)(caller); }
      "
    `);
  });

  test("#33 strings with #ifdef", () => {
    expect(
      format(`f() {
long_desc = "Description of the room.\\n"+
#ifdef MSG
  "There is a message on the wall.\\n";
#else
  "";
#endif
}`)
    ).toMatchInlineSnapshot(`
      "f() {
        long_desc =
          "Description of the room.\\n" +
      #ifdef MSG
          "There is a message on the wall.\\n";
      #else
          "";
      #endif
      }
      "
    `);
  });

  test("#44 arrays with a space after the parenthesis", () => {
    expect(
      format(`f() { items = ({
  "item", ( { "", "exa_item" }),
}); }`)
    ).toMatchInlineSnapshot(`
      "f() {
        items = ({
          "item", ({"", "exa_item"}),
        });
      }
      "
    `);
  });
});

describe("without hiding code from the parser", () => {
  test("declarations in expressions keep their types", () => {
    expect(
      format(`void f() {
foreach(site,int tstamp:m) { if (int i=g()) h(); }
foreach(<int|string>* row : list) x(row);
if (({string})s=ob->short()) (struct foo)x=0;
string a, **b;
}
`)
    ).toMatchInlineSnapshot(`
      "void f() {
        foreach (site, int tstamp : m) { if (int i = g()) h(); }
        foreach (<int|string> *row : list) x(row);
        if (({string})s = ob->short()) (struct foo)x = 0;
        string a, **b;
      }
      "
    `);
  });

  test("a directive between a macro and what it is joined with", () => {
    expect(
      format(`string s = "a"
#ifdef X
  NAME
#endif
  "b";
void f() {
  if (a) FOO
#ifdef X
  else b();
#endif
}
`)
    ).toMatchInlineSnapshot(`
      "string s =
        "a"
      #ifdef X
        NAME
      #endif
        "b";
      void f() {
        if (a) FOO
      #ifdef X
        else b();
      #endif
      }
      "
    `);
  });

  test("a string with a line break in a macro is left as it is", () => {
    expect(format(`#define CR    "\n"\n#define F  f("a\\\nb",\\\n1)\n`))
      .toMatchInlineSnapshot(`
      "#define CR "
      "
      #define F f("a\\
      b",\\
      1)
      "
    `);
  });

  test("comments in odd places of a directive", () => {
    expect(
      format(`# /*c*/ define   A 1
#define T \`a/*b\`
#define X 1 // note \\
not code
#if 0 /* opened here,
closed here */
it's not code
#endif
int   x;
`)
    ).toMatchInlineSnapshot(`
      "# /*c*/ define   A 1
      #define T \`a/*b\`
      #define X 1 // note \\
      not code
      #if 0 /* opened here,
      closed here */
      it's not code
      #endif
      int x;
      "
    `);
  });

  test("code of both drivers", () => {
    expect(
      format(`void f() {
#ifdef LDMUD
x = '({1,'a}); y=#'[..<];
#else
y = \`t\${x}u\`;
#endif
}
`)
    ).toMatchInlineSnapshot(`
      "void f() {
      #ifdef LDMUD
        x = '({1, 'a});
        y = #'[..<];
      #else
        y = \`t\${x}u\`;
      #endif
      }
      "
    `);
  });
});
