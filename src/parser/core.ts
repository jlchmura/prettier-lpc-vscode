import * as lpc from "@lpc-lang/core";

export interface SyntaxProblem {
  message: string;
  start: number;
  length: number;
}

/** A driver, whose LPC the parser is to expect */
export type Variant = lpc.LanguageVariant;

export interface CoreResult {
  file: lpc.SourceFile;
  variant: Variant;
  problems: SyntaxProblem[];
}

// not compiled in, see SyntaxKind in ../plugin/print/shared
const { LanguageVariant, ScriptKind, ScriptTarget, JSDocParsingMode, SyntaxKind } = lpc as any;

/** Both drivers. The first is preferred. */
export const VARIANTS: readonly Variant[] = [LanguageVariant.LDMud, LanguageVariant.FluffOS];

/** Complaints about code that a driver would not compile, but that is well-formed */
const IGNORED_DIAGNOSTICS = new Set<number>(
  [
    "case_or_default_expected",
    "FluffOS_only_allows_local_variable_declarations_before_the_first_case",
    "FluffOS_requires_a_switch_s_local_variables_to_be_declared_before_the_first_case_or_inside_a_block",
    "Illegal_struct_name_qualifier_0",
    "Operator_0_is_not_supported_in_LDMud",
  ].map((name) => (lpc as any).Diagnostics?.[name]?.code ?? -1)
);

type IncludeBranch = NonNullable<lpc.PreserveDirectivesOptions["includeBranch"]>;

function parse(text: string, variant: Variant, includeBranch?: IncludeBranch): CoreResult {
  const options: lpc.CreateSourceFileOptions & { jsDocParsingMode: lpc.JSDocParsingMode } = {
    languageVersion: ScriptTarget.LPC,
    jsDocParsingMode: JSDocParsingMode.ParseNone,
    globalIncludes: [],
    configDefines: new Map(),
    preserveDirectives: { includeBranch },
  };
  let file: lpc.SourceFile;
  try {
    file = lpc.createSourceFile("/file.c", text, options, /*setParentNodes*/ false, ScriptKind.LPC, variant);
  } catch (e) {
    // the parser may fail on text that isn't LPC at all
    file = { kind: SyntaxKind.SourceFile, pos: 0, end: text.length, statements: [] } as any;
    const message = `Unable to parse: ${e instanceof Error ? e.message : e}`;
    return { file, variant, problems: [{ message, start: 0, length: 0 }] };
  }
  // nothing would be left of the file without its tokens
  if (!file.preservedTokens) throw new Error("@lpc-lang/core is too old: it can't preserve directives");
  const diagnostics: readonly any[] = (file as any).parseDiagnostics ?? [];
  const problems = diagnostics
    .filter((d) => !IGNORED_DIAGNOSTICS.has(d.code))
    .map((d) => ({
      message: typeof d.messageText === "string" ? d.messageText : String(d.messageText?.messageText),
      start: Math.min(d.start ?? 0, text.length),
      length: d.length ?? 0,
    }));
  return { file, variant, problems };
}

/**
 * Parses text with its directives in place: they are trivia, macros aren't expanded and
 * conditions aren't evaluated. Of the given drivers, the one that has fewer complaints is used.
 */
export function parsePreserving(
  text: string,
  variants: readonly Variant[] = VARIANTS,
  includeBranch?: IncludeBranch
): CoreResult {
  let best: CoreResult | undefined;
  for (const variant of variants) {
    const result = parse(text, variant, includeBranch);
    if (!best || result.problems.length < best.problems.length) best = result;
    if (!best.problems.length) break;
  }
  return best!;
}
