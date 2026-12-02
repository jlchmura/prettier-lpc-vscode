import {
  Directive,
  DisabledCode,
  isConditionalStart,
  LexResult,
  plainArgument,
} from "./lexer";

/** One arm of an `#if`: the lines between its directive and the next directive of the group. */
export interface Branch {
  id: number;
  group: ConditionalGroup;
  /** the directive that opens the branch: `#if`, `#ifdef`, `#ifndef`, `#elif` or `#else` */
  directive: Directive;
  bodyStart: number;
  bodyEnd: number;
  /** what the branch tests, e.g. `FOO` for `#ifdef FOO`. Undefined for `#else`. */
  atom: string | undefined;
  /** false if the branch is taken when its atom is false, as in `#ifndef` */
  positive: boolean;
  /** the body is disabled (`#if 0`) and is never formatted */
  disabled: DisabledCode | undefined;
}

export interface ConditionalGroup {
  parent: Branch | undefined;
  branches: Branch[];
  end: Directive;
}

/** Truth values of the conditions tested in a file */
export type Assignment = ReadonlyMap<string, boolean>;

function parseCondition(d: Directive): { atom: string | undefined; positive: boolean } {
  const arg = plainArgument(d);
  switch (d.name) {
    case "else":
      return { atom: undefined, positive: true };
    case "ifdef":
      return { atom: arg, positive: true };
    case "ifndef":
      return { atom: arg, positive: false };
  }
  let positive = true;
  let cond = arg;
  while (cond.startsWith("!")) {
    positive = !positive;
    cond = cond.substring(1).trim();
  }
  const defined = /^defined\s*\(?\s*(\w+)\s*\)?$/.exec(cond);
  return { atom: defined ? defined[1] : cond.replace(/\s+/g, " "), positive };
}

/** The `#if` groups of a file, outer groups before the ones nested in them. */
export function findConditionals(lexed: LexResult): ConditionalGroup[] {
  const groups: ConditionalGroup[] = [];
  const stack: { group: ConditionalGroup; open: Branch | undefined }[] = [];
  let nextId = 0;
  const { text } = lexed;

  const lineStart = (pos: number) => text.lastIndexOf("\n", pos - 1) + 1;
  const openBranch = (group: ConditionalGroup, directive: Directive): Branch => {
    const branch: Branch = {
      id: nextId++,
      group,
      directive,
      bodyStart: Math.min(directive.end + 1, text.length),
      bodyEnd: text.length,
      ...parseCondition(directive),
      disabled: undefined,
    };
    group.branches.push(branch);
    return branch;
  };
  const closeBranch = (branch: Branch | undefined, next: Directive) => {
    if (!branch) return;
    branch.bodyEnd = Math.max(branch.bodyStart, lineStart(next.start));
    branch.disabled = lexed.disabled.find(
      (r) => r.start >= branch.bodyStart && r.end <= branch.bodyEnd && r.start < r.end
    );
    // only the branch's own body, not that of an #if 0 nested in it
    if (branch.disabled && branch.disabled.end !== branch.bodyEnd) branch.disabled = undefined;
    if (branch.disabled && branch.atom && !/^\(*0+\)*$/.test(branch.atom.replace(/\s/g, "")))
      branch.disabled = undefined;
    // the rest of the directive's line, where a comment may start that isn't read, goes with it
    if (branch.disabled) branch.bodyStart = branch.disabled.start;
  };

  for (const directive of lexed.directives) {
    if (isConditionalStart(directive.name)) {
      const group: ConditionalGroup = {
        parent: stack[stack.length - 1]?.open,
        branches: [],
        end: directive,
      };
      stack.push({ group, open: openBranch(group, directive) });
    } else if (directive.name === "elif" || directive.name === "else") {
      const top = stack[stack.length - 1];
      if (!top) continue;
      closeBranch(top.open, directive);
      top.open = openBranch(top.group, directive);
    } else if (directive.name === "endif") {
      const top = stack.pop();
      if (!top) continue;
      closeBranch(top.open, directive);
      top.group.end = directive;
      groups.push(top.group);
    }
  }

  return groups.sort((a, b) => a.branches[0].directive.start - b.branches[0].directive.start);
}

/** The branch of a group that is compiled under an assignment, if any. Unknown conditions are true. */
export function selectBranch(group: ConditionalGroup, assignment: Assignment): Branch | undefined {
  return group.branches.find((b) => {
    if (b.disabled) return false;
    if (b.atom === undefined) return true;
    if (/^\(*0+\)*$/.test(b.atom)) return !b.positive;
    if (/^\(*\d+\)*$/.test(b.atom)) return b.positive;
    return (assignment.get(b.atom) ?? true) === b.positive;
  });
}

/** An assignment under which `target` is compiled, or undefined if there is none. */
export function assignmentFor(target: Branch, base: Assignment): Assignment | undefined {
  const result = new Map(base);
  for (let b: Branch | undefined = target; b; b = b.group.parent) {
    if (b.disabled) return undefined;
    for (const other of b.group.branches) {
      if (other.atom === undefined) continue;
      if (other === b) result.set(other.atom, other.positive);
      else if (b.group.branches.indexOf(other) < b.group.branches.indexOf(b))
        result.set(other.atom, !other.positive);
    }
  }
  // atoms can repeat, e.g. in a group and the one around it
  for (let b: Branch | undefined = target; b; b = b.group.parent) {
    if (selectBranch(b.group, result) !== b) return undefined;
  }
  return result;
}
