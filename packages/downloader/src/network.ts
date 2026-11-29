import { isIP } from "node:net";

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (
    parts.length !== 4 ||
    parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
  ) {
    return true;
  }
  const [a, b] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function parseIpv6Groups(ip: string): number[] | null {
  const zoneIndex = ip.indexOf("%");
  const bare = zoneIndex === -1 ? ip : ip.slice(0, zoneIndex);
  const halves = bare.split("::");
  if (halves.length > 2) return null;

  const parsePart = (part: string): number[] | null => {
    if (!part) return [];
    const tokens = part.split(":");
    const groups: number[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i]!;
      if (token.includes(".")) {
        if (i !== tokens.length - 1) return null;
        const octets = token.split(".").map(Number);
        if (
          octets.length !== 4 ||
          octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
        ) {
          return null;
        }
        groups.push(
          (octets[0]! << 8) | octets[1]!,
          (octets[2]! << 8) | octets[3]!,
        );
      } else {
        const value = Number.parseInt(token, 16);
        if (!/^[0-9a-f]{1,4}$/i.test(token) || Number.isNaN(value)) return null;
        groups.push(value);
      }
    }
    return groups;
  };

  const headGroups = parsePart(halves[0] ?? "");
  if (!headGroups) return null;
  if (halves.length === 1) return headGroups.length === 8 ? headGroups : null;
  const tailGroups = parsePart(halves[1] ?? "");
  if (!tailGroups) return null;
  const missing = 8 - headGroups.length - tailGroups.length;
  if (missing < 1) return null;
  return [...headGroups, ...Array<number>(missing).fill(0), ...tailGroups];
}

/** Returns true if a hostname targets a loopback, private, link-local, or internal address. */
export function isBlockedHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return true;
  }

  const version = isIP(host);
  if (version === 4) return isPrivateIpv4(host);
  if (version === 6) {
    const groups = parseIpv6Groups(host);
    if (!groups) return true;
    const isUnspecified = groups.every((g) => g === 0);
    const isLoopback =
      groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1;
    if (isUnspecified || isLoopback) return true;
    if ((groups[0]! & 0xfe00) === 0xfc00) return true;
    if ((groups[0]! & 0xffc0) === 0xfe80) return true;
    const isV4Mapped =
      groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff;
    if (isV4Mapped) {
      const a = groups[6]! >> 8;
      const b = groups[6]! & 0xff;
      const c = groups[7]! >> 8;
      const d = groups[7]! & 0xff;
      return isPrivateIpv4(`${a}.${b}.${c}.${d}`);
    }
  }

  return false;
}

/** Validates that a repository URL uses HTTPS without embedded credentials or blocked hosts. */
export function assertSafeRepoUrl(url: string): URL {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new Error("Repository URL is not valid.");
  }
  if (parsedUrl.protocol !== "https:") {
    throw new Error("Repository URLs must be HTTPS.");
  }
  if (parsedUrl.username || parsedUrl.password) {
    throw new Error("Repository URLs must not contain credentials.");
  }
  if (isBlockedHost(parsedUrl.hostname)) {
    throw new Error(
      "Repository URLs must not target loopback, private, or link-local hosts.",
    );
  }
  return parsedUrl;
}
