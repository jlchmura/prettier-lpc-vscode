<div align="center">

# LPC Formatter for VS Code (Prettier)

[![VS Marketplace version](https://badgen.net/vs-marketplace/v/jlchmura.prettier-lpc-vscode)](https://marketplace.visualstudio.com/items?itemName=jlchmura.prettier-lpc-vscode)
[![VS Marketplace installs](https://badgen.net/vs-marketplace/i/jlchmura.prettier-lpc-vscode)](https://marketplace.visualstudio.com/items?itemName=jlchmura.prettier-lpc-vscode)
[![VS Marketplace rating](https://badgen.net/vs-marketplace/rating/jlchmura.prettier-lpc-vscode)](https://marketplace.visualstudio.com/items?itemName=jlchmura.prettier-lpc-vscode&ssr=false#review-details)
[![Open VSX version](https://badgen.net/open-vsx/version/jlchmura/prettier-lpc-vscode?label=Open%20VSX)](https://open-vsx.org/extension/jlchmura/prettier-lpc-vscode)
[![Open VSX downloads](https://badgen.net/open-vsx/d/jlchmura/prettier-lpc-vscode?label=Open%20VSX%20downloads)](https://open-vsx.org/extension/jlchmura/prettier-lpc-vscode)
[![Node.js CI](https://github.com/jlchmura/prettier-lpc-vscode/actions/workflows/node.js.yml/badge.svg?branch=main)](https://github.com/jlchmura/prettier-lpc-vscode/actions/workflows/node.js.yml)
[![code style: Prettier](https://img.shields.io/badge/code_style-Prettier-F7B93E?logo=prettier&logoColor=black)](https://prettier.io/)
[![license](https://img.shields.io/github/license/jlchmura/prettier-lpc-vscode.svg)](https://github.com/jlchmura/prettier-lpc-vscode/blob/main/LICENSE)
[![Buy Me A Coffee](https://img.shields.io/badge/Buy%20Me%20A%20Coffee-support-FFDD00?logo=buymeacoffee&logoColor=black)](https://www.buymeacoffee.com/jlchmura)

</div>

**LPC Formatter** is a VS Code extension that formats LPC code with [Prettier](https://prettier.io/), for the [LDMud](https://www.ldmud.eu/) and [FluffOS](https://www.fluffos.info/) drivers. It uses the parser of the [LPC language server](https://github.com/jlchmura/lpc-language-server), and it understands the preprocessor: `#define`, `#if` and uses of macros.

-   **VS Code Marketplace:** [jlchmura.prettier-lpc-vscode](https://marketplace.visualstudio.com/items?itemName=jlchmura.prettier-lpc-vscode)
-   **Open VSX** (VSCodium, Cursor, Windsurf and other editors): [jlchmura/prettier-lpc-vscode](https://open-vsx.org/extension/jlchmura/prettier-lpc-vscode)
-   **Pairs with:** [LPC Language Services](https://marketplace.visualstudio.com/items?itemName=jlchmura.lpc), for IntelliSense, type checking and navigation

LPC (Lars Pensjö C) is the object-oriented, C-like language of [LPMud drivers](https://en.wikipedia.org/wiki/LPMud), created by Lars Pensjö for building MUDs.

## Features

-   **Format document** and **format on save** for LPC files.
-   **LDMud and FluffOS syntax**, detected for each file: closures and inline closures, structs and classes, `foreach`, mappings, coroutines, lightweight objects, template literals and text blocks.
-   **Preprocessor aware**: directives stay where they are, every branch of an `#if` is formatted, and so are the bodies of `#define`s. See [Preprocessor directives](#preprocessor-directives).
-   **Macros are not expanded**, so no include paths, driver settings or other configuration are needed.
-   **Checks its own work**: the result is compared with the original, token by token, before it is used. Code that would change in anything but its layout is left as it is.
-   **Keeps comments and blank lines**, and the line breaks of text blocks and multi-line comments.
-   **Prettier configuration**: reads your [`.prettierrc`](https://prettier.io/docs/en/configuration.html) and `.editorconfig`.
-   **Pair arrays**: lists such as `dest_dir` are printed two to a line. See [Pair arrays](#pair-arrays).

## Example

Before:

```c
private mapping exits=([ "north":"/d/town/square","south":"/d/town/gate" ]);
#define HEAL(x,y) x->heal_self(y)
#ifdef DEBUG
varargs void create(int flag){
#else
void create(){
#endif
::create();
set_long("A narrow, cobbled street runs north to the town square.\n"+"A lantern hangs from the wall.\n");
foreach(string dir,string dest:exits) add_exit(dir,dest);
if(this_player()&&this_player()->query_hp()<10){ HEAL(this_player(),5); }
}
```

After:

```c
private mapping exits = (["north": "/d/town/square", "south": "/d/town/gate"]);
#define HEAL(x, y) x->heal_self(y)
#ifdef DEBUG
varargs void create(int flag) {
#else
void create() {
#endif
  ::create();
  set_long(
    "A narrow, cobbled street runs north to the town square.\n" +
    "A lantern hangs from the wall.\n"
  );
  foreach (string dir, string dest : exits) add_exit(dir, dest);
  if (this_player() && this_player()->query_hp() < 10) {
    HEAL(this_player(), 5);
  }
}
```

## Getting started

1. Install the extension from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=jlchmura.prettier-lpc-vscode) or [Open VSX](https://open-vsx.org/extension/jlchmura/prettier-lpc-vscode).
2. Open an LPC file and run **Format Document** (Shift+Alt+F, or Shift+Option+F on macOS).

To format LPC files whenever they are saved, add this to your `settings.json`:

```json
{
  "[lpc]": {
    "editor.defaultFormatter": "jlchmura.prettier-lpc-vscode",
    "editor.formatOnSave": true
  }
}
```

The extension associates `.lpc`, `.c` and `.h` files with LPC. If another extension, such as a C/C++ extension, claims `.c` and `.h` files in your workspace, add this to `.vscode/settings.json`:

```json
{
  "files.associations": { "*.c": "lpc", "*.h": "lpc" }
}
```

Keep your mudlib under version control, and look over the changes the first time you format a file. If the formatter gets something wrong, please [open an issue](https://github.com/jlchmura/prettier-lpc-vscode/issues).

## Configuration

Like Prettier, this extension is [opinionated](https://prettier.io/docs/en/option-philosophy.html). It honors these Prettier options, which can be set in a [`.prettierrc` file](https://prettier.io/docs/en/configuration.html). If there is none, indentation follows your VS Code settings.

| Prettier option | Description                                                                                         |
| --------------- | --------------------------------------------------------------------------------------------------- |
| `printWidth`    | [The line length to wrap at](https://prettier.io/docs/en/options.html#print-width)                  |
| `tabWidth`      | [The number of spaces per indentation level](https://prettier.io/docs/en/options.html#tab-width)    |
| `useTabs`       | [Indent with tabs](https://prettier.io/docs/en/options.html#tabs)                                   |
| `trailingComma` | [`"none"`](https://prettier.io/docs/en/options.html#trailing-commas) for no comma after the last element of an array or mapping that is broken over lines |

| VS Code setting              | Description                                              |
| ---------------------------- | -------------------------------------------------------- |
| `Prettier-LPC.pairVariables` | Names of array variables to print as [pairs](#pair-arrays) |
| `Prettier-LPC.pairFunctions` | Names of functions whose array arguments to print as [pairs](#pair-arrays) |

### Multi-line arrays and functions

Arrays and functions follow Prettier's [multi-line objects rule](https://prettier.io/docs/en/rationale.html#multi-line-objects): one that starts on a new line in the source stays on several lines. Remove that line break to have it put on one line, if it fits.

### Pair arrays
In LPC there are often arrays that are treated as _pairs_. A common example of this is `dest_dir`. For example:
```c
dest_dir = ({
  "room/pub", "west",
  "room/street1", "east",
});
```
By default, arrays assigned to one of a list of common variable names are formatted as pairs, as shown above. Change the list with the `Prettier-LPC.pairVariables` setting. An empty list turns this off.

To have the arrays that are passed to a function formatted as pairs, add it to the `Prettier-LPC.pairFunctions` setting. A name stands for all of its arguments. Add a number for only one of them: `"set_exits:1"` is the first.
```json
{
  "Prettier-LPC.pairFunctions": ["set_items", "set_exits:1"]
}
```

To have any other array formatted as pairs, put a `@prettier-pair` hint before it:
```c
// @prettier-pair
string *pairs = ({
  "key 1", "value 1",
  "key 2", "value 2",
});
```

## Preprocessor directives
Directives are kept on lines of their own, between the same code. Macros are not expanded and conditions are not
evaluated, so nothing depends on which macros are defined.
- **`#if` and the like**: All branches are formatted, also if they are alternatives that would not compile together:
  ```c
  #ifdef OLD_STYLE
  void init(string arg) {
  #else
  varargs void init(string arg, int flag) {
  #endif
    ...
  }
  ```
  The lines of an `#if 0` are left as they are.
- **`#define`**: The body of a macro is formatted if it is an expression, or if it is a list of statements on more than one line.
  Anything else, such as unbalanced brackets or a body with comments in it, is left as it is.
- **Uses of macros**: Code that only makes sense once its macros are expanded is left as it is, if the formatter can't
  make sense of it.

## FAQ

**Will formatting change what my code does?** It is checked not to: the tokens of the result are compared with those of the original. The only differences allowed are trailing commas in arrays and mappings, stray semicolons, parentheses around a whole array or mapping, and a semicolon that is missing at the end of a block.

**Which drivers are supported?** LDMud and FluffOS. Most code written for older drivers, such as MudOS, works as well.

**Can I use it outside of VS Code?** Not yet. The Prettier plugin isn't published as a package of its own.

## Changelog

See [CHANGELOG.md](CHANGELOG.md).

## If you love this extension, you could

[<img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me A Coffee" style="height: 60px !important;width: 217px !important;" >](https://www.buymeacoffee.com/jlchmura)

## Releasing

Update the version in `package.json` and `CHANGELOG.md`, then push a tag with that version, e.g. `v1.0.0`. The
[release workflow](.github/workflows/release.yml) tests and publishes it.

## Other useful LPC tools

-   [LPC Language Services](https://marketplace.visualstudio.com/items?itemName=jlchmura.lpc): language server and type checker for LPC, with IntelliSense, diagnostics, go to definition, find references and rename ([source](https://github.com/jlchmura/lpc-language-server))
-   [`@lpc-lang/core`](https://www.npmjs.com/package/@lpc-lang/core): the LPC compiler front end and type checker as an npm library
