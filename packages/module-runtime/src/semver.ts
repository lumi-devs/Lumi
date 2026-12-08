const VersionRe = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.-]+)?$/;
const ComparatorRe =
  /^(>=|<=|>|<|=|\^|~)?\s*v?(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.-]+)?$/;
const WildcardRe = /^[*xX]$/;

type Version = readonly [major: number, minor: number, patch: number];
type Comparator = readonly [operator: string, version: Version];

function parseVersion(value: string): Version | null {
  const match = VersionRe.exec(value.trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

function compare(a: Version, b: Version): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

function parseRange(range: string): Comparator[][] | null {
  const sets: Comparator[][] = [];
  for (const alternative of range.split("||")) {
    const tokens = alternative.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return null;
    const set: Comparator[] = [];
    for (const token of tokens) {
      if (WildcardRe.test(token)) {
        set.push(["*", [0, 0, 0]]);
        continue;
      }
      const match = ComparatorRe.exec(token);
      if (!match) return null;
      set.push([
        match[1] ?? "=",
        [Number(match[2]), Number(match[3]), Number(match[4])],
      ]);
    }
    sets.push(set);
  }
  return sets;
}

function matches(version: Version, [operator, target]: Comparator): boolean {
  if (operator === "*") return true;
  const order = compare(version, target);
  switch (operator) {
    case "^":
      if (target[0] > 0) return version[0] === target[0] && order >= 0;
      if (target[1] > 0) {
        return version[0] === 0 && version[1] === target[1] && order >= 0;
      }
      return order === 0;
    case "~":
      return version[0] === target[0] && version[1] === target[1] && order >= 0;
    case ">=":
      return order >= 0;
    case ">":
      return order > 0;
    case "<=":
      return order <= 0;
    case "<":
      return order < 0;
    default:
      return order === 0;
  }
}

export function isValidRange(range: string): boolean {
  return parseRange(range) !== null;
}

export function satisfiesRange(version: string, range: string): boolean {
  const parsedVersion = parseVersion(version);
  if (!parsedVersion) return false;
  const sets = parseRange(range);
  if (!sets) return false;
  return sets.some((set) =>
    set.every((comparator) => matches(parsedVersion, comparator)),
  );
}
