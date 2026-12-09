const VersionRe =
  /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const ComparatorRe =
  /^(>=|<=|>|<|=|\^|~)?\s*v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const WildcardRe = /^[*xX]$/;

type Prerelease = readonly (string | number)[];
type Version = readonly [
  major: number,
  minor: number,
  patch: number,
  prerelease: Prerelease,
];
type Comparator = readonly [operator: string, version: Version];

function parsePrerelease(raw: string | undefined): Prerelease {
  if (!raw) return [];
  return raw.split(".").map((id) => (/^\d+$/.test(id) ? Number(id) : id));
}

function parseVersion(value: string): Version | null {
  const match = VersionRe.exec(value.trim());
  return match
    ? [
        Number(match[1]),
        Number(match[2]),
        Number(match[3]),
        parsePrerelease(match[4]),
      ]
    : null;
}

function compare(a: Version, b: Version): number {
  const base = a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
  if (base !== 0) return base;

  const aPre = a[3];
  const bPre = b[3];
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i++) {
    if (i >= aPre.length) return -1;
    if (i >= bPre.length) return 1;
    const ai = aPre[i]!;
    const bi = bPre[i]!;
    if (ai === bi) continue;
    if (typeof ai === "number" && typeof bi === "number") return ai - bi;
    if (typeof ai === "number") return -1;
    if (typeof bi === "number") return 1;
    return ai < bi ? -1 : 1;
  }
  return 0;
}

function parseRange(range: string): Comparator[][] | null {
  const sets: Comparator[][] = [];
  for (const alternative of range.split("||")) {
    const tokens = alternative.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return null;
    const set: Comparator[] = [];
    for (const token of tokens) {
      if (WildcardRe.test(token)) {
        set.push(["*", [0, 0, 0, []]]);
        continue;
      }
      const match = ComparatorRe.exec(token);
      if (!match) return null;
      set.push([
        match[1] ?? "=",
        [
          Number(match[2]),
          Number(match[3]),
          Number(match[4]),
          parsePrerelease(match[5]),
        ],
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
      return (
        version[0] === 0 &&
        version[1] === 0 &&
        version[2] === target[2] &&
        order >= 0
      );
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

function satisfiesSet(version: Version, set: readonly Comparator[]): boolean {
  if (!set.every((comparator) => matches(version, comparator))) {
    return false;
  }
  if (version[3].length > 0) {
    return set.some(
      ([, target]) =>
        target[3].length > 0 &&
        target[0] === version[0] &&
        target[1] === version[1] &&
        target[2] === version[2],
    );
  }
  return true;
}

export function isValidRange(range: string): boolean {
  return parseRange(range) !== null;
}

export function satisfiesRange(version: string, range: string): boolean {
  const parsedVersion = parseVersion(version);
  if (!parsedVersion) return false;
  const sets = parseRange(range);
  if (!sets) return false;
  return sets.some((set) => satisfiesSet(parsedVersion, set));
}
