import type { LPCOptions } from "../plugin";
import { ParsedSource, ParserError, parseLexed } from "../parser";
import { findClose, isMacroName, Marker, Range } from "../parser/mask";
import { MARKER } from "../plugin/print/comment";
import {
  Assignment,
  assignmentFor,
  Branch,
  ConditionalGroup,
  findConditionals,
  selectBranch,
} from "../preprocessor/conditionals";
import { lex, LexResult, Token } from "../preprocessor/lexer";
import { formatDirective } from "./directive";
import { findDirtyGroups, isUnbalanced } from "./groups";
import { layOut } from "./layout";
import { dropRedundantParens } from "./parens";
import { findChange } from "./verify";

/** How many pieces of code are left as they are before giving up on a file */
const MAX_OPAQUE = 40;
/** How many configurations of a file's conditionals are tried */
const MAX_PASSES = 32;

/**
 * Formats LPC source.
 *
 * To the parser, directives are comments. The
 * branches of an `#if` need not make sense next to each other, so where they don't the
 * source is laid out more than once, with different branches hidden, and the results are
 * put together.
 *
 * Throws a ParserError if the source has a syntax error.
 */
export function formatLpc(text: string, options: Partial<LPCOptions>): string {
  const lexed = lex(text);
  const groups = findConditionals(lexed);
  const opaque: Range[] = [];

  for (;;) {
    const passes = makePasses(lexed, groups, opaque);
    const [primary] = passes;
    let problem: number;
    if (primary.problems.length) {
      const { start } = primary.problems[0];
      const chunk = canBeOpaque(lexed, primary, start) ? findChunk(primary, opaque, start) : undefined;
      if (!chunk || opaque.length >= MAX_OPAQUE) throw ParserError.at(text, primary.problems[0]);
      addOpaque(opaque, chunk);
      continue;
    }

    const formatted = render(lexed, passes, options);
    problem = findChange(lexed, formatted);
    if (problem < 0) return formatted;

    // leave what can't be printed as it is
    const chunk = findChunk(primary, opaque, problem);
    if (!chunk || opaque.length >= MAX_OPAQUE) {
      throw ParserError.at(text, {
        message: "This code can't be formatted without changing it",
        start: problem,
        length: 0,
      });
    }
    addOpaque(opaque, chunk);
  }
}

function addOpaque(opaque: Range[], chunk: Range) {
  for (let i = opaque.length - 1; i >= 0; i--) {
    if (opaque[i].start >= chunk.start && opaque[i].end <= chunk.end) opaque.splice(i, 1);
  }
  opaque.push(chunk);
}

// ---- configurations

/** A source as it is parsed with certain branches hidden. The first pass is the main one. */
type Pass = ParsedSource;

function makePasses(lexed: LexResult, allGroups: ConditionalGroup[], opaque: Range[]): Pass[] {
  const markerIds = new Map<number, number>();
  const isOpaque = (pos: number) => opaque.some((r) => pos >= r.start && pos < r.end);
  // a conditional that is, in part, in code that is left alone can't be changed
  const groups = allGroups.filter(
    (g) => !isOpaque(g.end.start) && !g.branches.some((b) => isOpaque(b.directive.start))
  );
  const disabled = groups.flatMap((g) => g.branches.filter((b) => b.disabled));

  const parse = (dirty: ReadonlySet<ConditionalGroup>, assignment: Assignment): Pass => {
    const inactive = new Set<Branch>(disabled);
    for (const group of dirty) {
      const selected = selectBranch(group, assignment);
      for (const b of group.branches) if (b !== selected) inactive.add(b);
    }
    return parseLexed(lexed, inactive, opaque, markerIds);
  };

  // with all the branches there are
  const whole = parse(new Set(), new Map());
  if (!groups.length) return [whole];
  const multiple = groups.filter((g) => g.branches.length > 1);
  const levels: ConditionalGroup[][] = [];
  if (!whole.problems.length) {
    const dirty = findDirtyGroups(whole, multiple);
    if (!dirty.length) return [whole];
    levels.push(dirty);
  }
  levels.push(
    groups.filter((g) => g.branches.some((b) => isUnbalanced(lexed, b))),
    multiple,
    groups
  );

  let best = whole;
  for (const level of levels) {
    if (!level.length) continue;
    const dirty = new Set(level);
    const atoms = [...new Set(level.flatMap((g) => g.branches.map((b) => b.atom)))].filter(
      (a): a is string => a !== undefined
    );
    // conditions are true unless the code makes no sense then
    const candidates: Assignment[] = [
      new Map(),
      new Map(atoms.map((a) => [a, false])),
      ...atoms.map((a) => new Map([[a, false]])),
    ].slice(0, MAX_PASSES);
    for (const assignment of candidates) {
      const pass = parse(dirty, assignment);
      if (pass.problems.length) {
        if (pass.problems.length < best.problems.length) best = pass;
        continue;
      }
      return [pass, ...coverBranches(pass, assignment, level, (a) => parse(dirty, a), atoms)];
    }
  }
  return [best];
}

/** Passes that have the branches the first one has not */
function coverBranches(
  primary: Pass,
  assignment: Assignment,
  groups: ConditionalGroup[],
  parse: (assignment: Assignment) => Pass,
  atoms: string[]
): Pass[] {
  const passes: Pass[] = [];
  const covered = new Set<Branch>();
  const cover = (pass: Pass) => {
    const hidden = new Set(pass.source.markers.map((m) => m.branch));
    const shown = new Set(pass.source.markers.map((m) => m.directive));
    for (const g of groups)
      for (const b of g.branches) if (shown.has(b.directive) && !hidden.has(b)) covered.add(b);
  };
  cover(primary);

  const allFalse: Assignment = new Map(atoms.map((a) => [a, false]));
  for (const group of groups) {
    for (const branch of group.branches) {
      if (covered.has(branch) || passes.length >= MAX_PASSES) continue;
      for (const base of [assignment, allFalse]) {
        const target = assignmentFor(branch, base);
        if (!target) continue;
        const pass = parse(target);
        if (pass.problems.length) continue;
        passes.push(pass);
        cover(pass);
        break;
      }
    }
  }
  return passes;
}

// ---- putting the parts together

type Line = { marker?: Marker; text: string };

/** Splits laid out text into lines, with markers on lines of their own. */
function splitLines(text: string, markers: Map<number, Marker>): Line[] {
  const lines: Line[] = [];
  for (let rest of text.split("\n")) {
    const indent = /^\s*/.exec(rest)![0];
    let m: RegExpExecArray | null;
    let found = false;
    while ((m = MARKER.exec(rest))) {
      const marker = markers.get(Number(m[1]));
      const before = rest.substring(0, m.index);
      if (before.trim()) lines.push({ text: before.trimEnd() });
      lines.push({ marker, text: before.trim() ? indent : before });
      const after = rest.substring(m.index + m[0].length).trim();
      rest = after ? indent + after : "";
      found = true;
    }
    if (!found || rest) lines.push({ text: rest });
  }
  return lines;
}

function render(lexed: LexResult, passes: Pass[], options: Partial<LPCOptions>): string {
  const { text, variant } = lexed;
  const directives = new Map<number, string>();
  const laidOut = new Map<Pass, Line[]>();
  const linesOf = (pass: Pass) => {
    let lines = laidOut.get(pass);
    if (!lines) {
      const markers = new Map(pass.source.markers.map((m) => [m.id, m] as const));
      lines = splitLines(layOut(dropRedundantParens(pass), options, { addSemicolons: true }), markers);
      laidOut.set(pass, lines);
    }
    return lines;
  };

  const renderLines = (lines: Line[]): string[] =>
    lines.flatMap(({ marker, text: line }) => {
      if (!marker) return [line];
      if (marker.kind === "code") return [line + text.substring(marker.start, marker.end)];
      const d = marker.directive!;
      let formatted = directives.get(marker.id);
      if (formatted === undefined) directives.set(marker.id, (formatted = formatDirective(d, options, variant)));
      if (!marker.branch) return [formatted];
      const { disabled } = marker.branch;
      const rest = disabled ? text.substring(d.end, disabled.start).trimEnd() : "";
      return [formatted + rest, ...renderBranch(marker.branch)];
    });

  const renderBranch = (branch: Branch): string[] => {
    const body = text.substring(branch.bodyStart, branch.bodyEnd);
    if (!body.trim()) return [];
    for (const pass of passes) {
      const lines = linesOf(pass);
      const start = lines.findIndex(
        (l) => l.marker?.directive === branch.directive && !l.marker.branch
      );
      if (start < 0) continue;
      const siblings = branch.group.branches;
      const next = siblings[siblings.indexOf(branch) + 1]?.directive ?? branch.group.end;
      const end = lines.findIndex((l) => l.marker?.directive === next);
      if (end > start) return trimBlankLines(renderLines(lines.slice(start + 1, end)));
    }
    return [body.trimEnd()];
  };

  return renderLines(linesOf(passes[0])).join("\n");
}

function trimBlankLines(lines: string[]): string[] {
  let start = 0;
  let end = lines.length;
  while (start < end && !lines[start].trim()) start++;
  while (end > start && !lines[end - 1].trim()) end--;
  return lines.slice(start, end);
}

// ---- code that is left as it is

/** Whether a syntax error may be due to a macro: an actual error is the user's to fix. */
function canBeOpaque(lexed: LexResult, pass: Pass, pos: number): boolean {
  const chunk = findChunk(pass, [], pos);
  if (!chunk) return false;
  const macros = new Set(
    lexed.directives.filter((d) => d.name === "define").map((d) => /^\s*([\w$]+)/.exec(d.arg)?.[1])
  );
  return pass
    .tokensIn(chunk.start, chunk.end)
    .some((t) => t.kind === "word" && (macros.has(t.text) || isMacroName(t.text)));
}

/** The smallest piece of code at a position that can be left out, larger than those already tried */
function findChunk(pass: Pass, opaque: Range[], pos: number): Range | undefined {
  const { tokens } = pass;
  if (!tokens.length) return undefined;
  let index = pass.tokenIndexAt(pos);
  if (index >= tokens.length || (tokens[index].start > pos && index > 0)) index--;
  const statement = findStatement(tokens, index);
  const isNew = (r: Range) =>
    !opaque.some((o) => r.start >= o.start && r.end <= o.end) && isBalanced(pass.tokensIn(r.start, r.end));
  if (statement && isNew(statement) && !opaque.some((o) => Math.abs(o.end - statement.start) < 2)) return statement;
  const declaration = findDeclaration(tokens, index);
  return declaration && isNew(declaration) ? declaration : undefined;
}

function isBalanced(tokens: Token[]): boolean {
  let depth = 0;
  for (const t of tokens) {
    if (t.kind !== "punct") continue;
    if (/^[([{]$/.test(t.text)) depth++;
    else if (/^[)\]}]$/.test(t.text) && --depth < 0) return false;
  }
  return depth === 0;
}

const isPunct = (t: Token | undefined, text: string) => t?.kind === "punct" && t.text === text;

function findStatement(tokens: Token[], index: number): Range | undefined {
  // back to the end of the statement before
  let depth = 0;
  let start = index;
  while (start > 0) {
    const t = tokens[start - 1];
    if (t.kind === "punct") {
      if (depth === 0 && (t.text === ";" || t.text === "}")) break;
      if (t.text === "{" && depth === 0 && !isPunct(tokens[start - 2], "(")) break;
      if (/^[)\]}]$/.test(t.text)) depth++;
      else if (/^[([{]$/.test(t.text)) depth = Math.max(0, depth - 1);
    }
    start--;
  }
  for (let i = start; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.kind !== "punct") continue;
    if (t.text === ";") return { start: tokens[start].start, end: t.end };
    if (t.text === "}") return undefined;
    if (/^[([{]$/.test(t.text)) {
      const close = findClose(tokens, i);
      if (close < 0) return undefined;
      const isBlock = t.text === "{";
      i = close;
      if (isBlock && !/^(else|while|[;,).])$/.test(tokens[i + 1]?.text ?? "")) {
        return { start: tokens[start].start, end: tokens[i].end };
      }
    }
  }
  return undefined;
}

function findDeclaration(tokens: Token[], index: number): Range | undefined {
  let start = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.kind !== "punct") continue;
    let ends = t.text === ";";
    if (/^[([{]$/.test(t.text)) {
      const close = findClose(tokens, i);
      if (close < 0) return undefined;
      ends = t.text === "{" && !/^([;,).])$/.test(tokens[close + 1]?.text ?? "");
      i = close;
    }
    if (ends || i === tokens.length - 1) {
      if (index <= i) return { start: tokens[start].start, end: tokens[i].end };
      start = i + 1;
    }
  }
  return undefined;
}
