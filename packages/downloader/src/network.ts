import { BlockList, isIP } from "node:net";

const BlockedAddresses = new BlockList();

BlockedAddresses.addSubnet("0.0.0.0", 8, "ipv4");
BlockedAddresses.addSubnet("10.0.0.0", 8, "ipv4");
BlockedAddresses.addSubnet("100.64.0.0", 10, "ipv4");
BlockedAddresses.addSubnet("127.0.0.0", 8, "ipv4");
BlockedAddresses.addSubnet("169.254.0.0", 16, "ipv4");
BlockedAddresses.addSubnet("172.16.0.0", 12, "ipv4");
BlockedAddresses.addSubnet("192.168.0.0", 16, "ipv4");
BlockedAddresses.addSubnet("::", 128, "ipv6");
BlockedAddresses.addSubnet("::1", 128, "ipv6");
BlockedAddresses.addSubnet("fc00::", 7, "ipv6");
BlockedAddresses.addSubnet("fe80::", 10, "ipv6");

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
  if (version === 4) return BlockedAddresses.check(host, "ipv4");
  if (version === 6) return BlockedAddresses.check(host, "ipv6");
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
