# prettier-lpc-vscode Changelog

## 1.0.0

- Directives are read by the language server's parser, which now keeps them, rather than by a lexer of the formatter's own
- `foreach (<int|string>* x : arr)`, `foreach (key, int val : m)` and casts of an assignment in a condition are formatted, rather than left as they are
- The check that formatting didn't change the code also compares characters, apart from the tokens
- Parentheses around a whole array or mapping are dropped: `dest_dir = (({ ... }));` is formatted as `dest_dir = ({ ... });` - [#43](https://github.com/jlchmura/prettier-lpc-vscode/issues/43)
- An array or mapping that is the only argument of a call stays next to its parentheses: `set_exits(({` - [#43](https://github.com/jlchmura/prettier-lpc-vscode/issues/43)
- New setting `Prettier-LPC.pairFunctions`: functions whose array arguments are formatted as pairs - [#43](https://github.com/jlchmura/prettier-lpc-vscode/issues/43)
- `.lpc` files, the default of FluffOS, are associated with LPC
- New name on the Marketplace: LPC Formatter (Prettier)

## 0.0.78

- Code is now parsed by the [LPC language server](https://github.com/jlchmura/lpc-language-server)'s parser ([`@lpc-lang/core`](https://www.npmjs.com/package/@lpc-lang/core)), for both LDMud and FluffOS
- `#if`, `#ifdef`, `#else` and the like can be anywhere, also where their branches don't make sense next to each other. Every branch is formatted; `#if 0` is left alone
- `#define` bodies are formatted where they are code, and otherwise left as they are. Lines are continued with a backslash
- Uses of macros that are only valid once expanded no longer break formatting
- The result is compared with the original before it is used, so that formatting can't change code
- Text blocks (`@TEXT`), multi-line comments and blank lines after `return` are kept as they are
- Fix: [#2](https://github.com/jlchmura/prettier-lpc-vscode/issues/2), [#22](https://github.com/jlchmura/prettier-lpc-vscode/issues/22), [#24](https://github.com/jlchmura/prettier-lpc-vscode/issues/24), [#33](https://github.com/jlchmura/prettier-lpc-vscode/issues/33), [#44](https://github.com/jlchmura/prettier-lpc-vscode/issues/44)
- Formatting no longer splits `a = 1, b = 2;` into two statements

## 0.0.77
- Fixed parsing of FluffOS style class typecasts

## 0.0.76

- Fix: [[FluffOS] Autoformatter does not know what to do with default parameters in function definition #36](https://github.com/jlchmura/prettier-lpc-vscode/issues/36)

## 0.0.75

- Fix bad build deployed to marketplace
