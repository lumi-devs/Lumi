import { describe, expect, it } from "vitest";
import { isBlockedHost } from "../src/network.js";

describe("isBlockedHost", () => {
  it("blocks loopback, private, and link-local hosts", () => {
    for (const host of [
      "localhost",
      "app.localhost",
      "svc.internal",
      "printer.local",
      "127.0.0.1",
      "10.1.2.3",
      "172.16.0.1",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "::1",
      "::",
      "fc00::1",
      "fe80::1",
    ]) {
      expect(isBlockedHost(host), host).toBe(true);
    }
  });

  it("blocks IPv4-mapped IPv6 addresses targeting private hosts", () => {
    expect(isBlockedHost("::ffff:127.0.0.1")).toBe(true);
    expect(isBlockedHost("[::ffff:127.0.0.1]")).toBe(true);
    expect(isBlockedHost("::ffff:192.168.0.1")).toBe(true);
    expect(isBlockedHost("::ffff:8.8.8.8")).toBe(false);
  });

  it("allows public hosts", () => {
    for (const host of ["github.com", "8.8.8.8", "1.1.1.1", "2001:db8::1"]) {
      expect(isBlockedHost(host), host).toBe(false);
    }
  });
});
