export const RegexMaxLength = 200;
const RegexCacheLimit = 256;

export type SafeRegexResult =
  { ok: true; regex: RegExp } | { ok: false; error: string };

interface GroupFrame {
  hasAlternation: boolean;
  hasQuantifier: boolean;
  unboundedWildcards: number;
  prevAtom: string | null;
  prevUnbounded: boolean;
  atomCount: number;
  singleAtom: string | null;
  singleAtomUnbounded: boolean;
  bodyStart: number;
}

interface QuantifierInfo {
  endIndex: number;
  unbounded: boolean;
}

const compiledRegexCache = new Map<string, SafeRegexResult>();

function parseQuantifier(
  pattern: string,
  index: number,
): QuantifierInfo | null {
  const char = pattern[index];
  if (char === "*" || char === "+" || char === "?") {
    const endIndex = pattern[index + 1] === "?" ? index + 1 : index;
    return { endIndex, unbounded: char !== "?" };
  }
  if (char !== "{") return null;
  const match = /^\{(\d+)(,(\d*))?\}/.exec(pattern.slice(index));
  if (!match) return null;
  const baseEnd = index + match[0].length - 1;
  const endIndex = pattern[baseEnd + 1] === "?" ? baseEnd + 1 : baseEnd;
  const unbounded = match[2] !== undefined && match[3] === "";
  return { endIndex, unbounded };
}

function skipGroupPrefix(pattern: string, index: number): number {
  if (pattern[index + 1] !== "?") return index;
  if (pattern[index + 2] !== "<") return index + 2;
  if (pattern[index + 3] === "=" || pattern[index + 3] === "!") {
    return index + 3;
  }
  const close = pattern.indexOf(">", index + 3);
  return close === -1 ? index + 2 : close;
}

function recordAtom(
  frame: GroupFrame,
  atom: string | null,
  quantifier: QuantifierInfo | null,
): string | null {
  frame.atomCount += 1;
  if (frame.atomCount === 1 && !frame.hasAlternation) {
    frame.singleAtom = atom;
    frame.singleAtomUnbounded = Boolean(quantifier?.unbounded);
  } else {
    frame.singleAtom = null;
    frame.singleAtomUnbounded = false;
  }

  if (quantifier) frame.hasQuantifier = true;
  if (quantifier?.unbounded) {
    const isWildcard = atom === ".";
    if (isWildcard) frame.unboundedWildcards += 1;
    if (frame.unboundedWildcards > 2) {
      return "Sequential wildcard repetition is not allowed.";
    }
    if (
      frame.prevUnbounded &&
      (isWildcard ||
        frame.prevAtom === "." ||
        (atom !== null && atom === frame.prevAtom))
    ) {
      return "Adjacent unbounded repetition is not allowed.";
    }
    frame.prevAtom = atom;
    frame.prevUnbounded = true;
    return null;
  }
  frame.prevAtom = atom;
  frame.prevUnbounded = false;
  return null;
}

function findDisallowedSyntax(pattern: string): string | null {
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === "\\") {
      const next = pattern[index + 1];
      if (next !== undefined) {
        if (next >= "1" && next <= "9") {
          return "Backreferences are not allowed in regular expressions.";
        }
        if (next === "k" && /^k<[^>]+>/.test(pattern.slice(index + 1))) {
          return "Backreferences are not allowed in regular expressions.";
        }
        index += 1;
      }
      continue;
    }
    if (char === "[") {
      index += 1;
      while (index < pattern.length) {
        if (pattern[index] === "\\") {
          index += 2;
          continue;
        }
        if (pattern[index] === "]") break;
        index += 1;
      }
      continue;
    }
    if (
      char === "(" &&
      pattern[index + 1] === "?" &&
      pattern[index + 2] === "<" &&
      (pattern[index + 3] === "=" || pattern[index + 3] === "!")
    ) {
      return "Lookbehind is not allowed in regular expressions.";
    }
  }
  return null;
}

function findUnsafeRepetition(pattern: string): string | null {
  const stack: GroupFrame[] = [
    {
      hasAlternation: false,
      hasQuantifier: false,
      unboundedWildcards: 0,
      prevAtom: null,
      prevUnbounded: false,
      atomCount: 0,
      singleAtom: null,
      singleAtomUnbounded: false,
      bodyStart: 0,
    },
  ];

  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]!;
    const current = stack[stack.length - 1]!;

    if (char === "\\") {
      const atom = pattern.slice(index, index + 2);
      const atomEnd = index + 1 < pattern.length ? index + 1 : index;
      const quant = parseQuantifier(pattern, atomEnd + 1);
      const err = recordAtom(current, atom, quant);
      if (err) return err;
      index = quant ? quant.endIndex : atomEnd;
      continue;
    }

    if (char === "[") {
      const start = index;
      index += 1;
      while (index < pattern.length) {
        if (pattern[index] === "\\") {
          index += 2;
          continue;
        }
        if (pattern[index] === "]") break;
        index += 1;
      }
      const atom = pattern.slice(start, index + 1);
      const quant = parseQuantifier(pattern, index + 1);
      const err = recordAtom(current, atom, quant);
      if (err) return err;
      if (quant) index = quant.endIndex;
      continue;
    }

    if (char === "(") {
      const prefixEnd = skipGroupPrefix(pattern, index);
      stack.push({
        hasAlternation: false,
        hasQuantifier: false,
        unboundedWildcards: 0,
        prevAtom: null,
        prevUnbounded: false,
        atomCount: 0,
        singleAtom: null,
        singleAtomUnbounded: false,
        bodyStart: prefixEnd + 1,
      });
      index = prefixEnd;
      continue;
    }

    if (char === ")") {
      if (stack.length > 1) {
        const frame = stack.pop() as GroupFrame;
        const parent = stack[stack.length - 1]!;
        parent.unboundedWildcards += frame.unboundedWildcards;
        if (parent.unboundedWildcards > 2) {
          return "Sequential wildcard repetition is not allowed.";
        }
        if (frame.hasAlternation || frame.hasQuantifier) {
          parent.hasQuantifier = true;
        }
        const quant = parseQuantifier(pattern, index + 1);
        if (quant && (frame.hasAlternation || frame.hasQuantifier)) {
          return "Nested repetition or repeated alternation is not allowed.";
        }
        const groupAtom =
          frame.singleAtom ?? `group:${pattern.slice(frame.bodyStart, index)}`;
        if (quant) {
          const err = recordAtom(parent, groupAtom, quant);
          if (err) return err;
          index = quant.endIndex;
        } else if (frame.singleAtom !== null && frame.singleAtomUnbounded) {
          const err = recordAtom(parent, frame.singleAtom, {
            endIndex: index,
            unbounded: true,
          });
          if (err) return err;
        } else {
          const err = recordAtom(parent, groupAtom, null);
          if (err) return err;
          if (frame.prevUnbounded) {
            parent.prevAtom = frame.prevAtom;
            parent.prevUnbounded = true;
          }
        }
      }
      continue;
    }

    if (char === "|") {
      current.hasAlternation = true;
      current.unboundedWildcards = 0;
      current.prevAtom = null;
      current.prevUnbounded = false;
      current.singleAtom = null;
      current.singleAtomUnbounded = false;
      continue;
    }

    if (char === "^" || char === "$") {
      current.atomCount += 1;
      current.singleAtom = null;
      current.singleAtomUnbounded = false;
      current.prevAtom = null;
      current.prevUnbounded = false;
      continue;
    }

    const quant = parseQuantifier(pattern, index + 1);
    const err = recordAtom(current, char, quant);
    if (err) return err;
    if (quant) index = quant.endIndex;
  }

  return null;
}

function getCachedRegex(key: string): SafeRegexResult | undefined {
  const cached = compiledRegexCache.get(key);
  if (!cached) return undefined;
  compiledRegexCache.delete(key);
  compiledRegexCache.set(key, cached);
  return cached;
}

function setCachedRegex(key: string, result: SafeRegexResult): void {
  if (compiledRegexCache.has(key)) {
    compiledRegexCache.delete(key);
  } else if (compiledRegexCache.size >= RegexCacheLimit) {
    const oldest = compiledRegexCache.keys().next().value;
    if (oldest !== undefined) compiledRegexCache.delete(oldest);
  }
  compiledRegexCache.set(key, result);
}

function cloneIfStateful(
  result: SafeRegexResult,
  flags: string,
): SafeRegexResult {
  if (result.ok && (flags.includes("g") || flags.includes("y"))) {
    return {
      ok: true,
      regex: new RegExp(result.regex.source, result.regex.flags),
    };
  }
  return result;
}

export function compileSafeRegex(
  pattern: string,
  flags = "i",
): SafeRegexResult {
  const cacheKey = `${flags}\0${pattern}`;
  const cached = getCachedRegex(cacheKey);
  if (cached) {
    return cloneIfStateful(cached, flags);
  }

  let result: SafeRegexResult;
  if (pattern.length === 0) {
    result = { ok: false, error: "Regex pattern is required." };
  } else if (pattern.length > RegexMaxLength) {
    result = {
      ok: false,
      error: `Regex patterns are limited to ${RegexMaxLength} characters.`,
    };
  } else {
    const disallowed = findDisallowedSyntax(pattern);
    if (disallowed) {
      result = { ok: false, error: disallowed };
    } else {
      const unsafe = findUnsafeRepetition(pattern);
      if (unsafe) {
        result = { ok: false, error: unsafe };
      } else {
        try {
          result = { ok: true, regex: new RegExp(pattern, flags) };
        } catch (error) {
          result = {
            ok: false,
            error:
              error instanceof Error ? error.message : "Invalid regex pattern.",
          };
        }
      }
    }
  }

  setCachedRegex(cacheKey, result);
  return cloneIfStateful(result, flags);
}

export interface InvalidRegexPattern {
  pattern: string;
  error: string;
}

export function invalidRegexPatterns(
  patterns: readonly string[],
  flags = "i",
): InvalidRegexPattern[] {
  const invalid: InvalidRegexPattern[] = [];
  for (const pattern of patterns) {
    const compiled = compileSafeRegex(pattern, flags);
    if (!compiled.ok) invalid.push({ pattern, error: compiled.error });
  }
  return invalid;
}

export function safeRegexTest(
  pattern: string,
  input: string,
  flags = "i",
): boolean {
  const compiled = compileSafeRegex(pattern, flags);
  if (!compiled.ok) return false;
  try {
    return compiled.regex.test(input);
  } catch {
    return false;
  }
}
