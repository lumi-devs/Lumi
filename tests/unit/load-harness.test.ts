import { describe, expect, it } from "vitest";
import {
  assertTestDatabase,
  parseLoadTestOptions,
} from "../load/lib/cli.js";
import { guildIdFor, targetIdFor } from "../load/lib/dataset.js";
import {
  percentile,
  pickWeighted,
  summariseLatency,
} from "../load/lib/stats.js";

describe("load harness database guard", () => {
  it("accepts a private host and a disposable database name", () => {
    expect(
      assertTestDatabase("postgresql://lumi:lumi@localhost:55432/lumi_loadtest"),
    ).toEqual({ host: "localhost", database: "lumi_loadtest" });
    expect(
      assertTestDatabase("postgresql://lumi:lumi@postgres:5432/lumi_test"),
    ).toEqual({ host: "postgres", database: "lumi_test" });
  });

  it("rejects a public host", () => {
    expect(() =>
      assertTestDatabase("postgresql://lumi:lumi@db.example.com/lumi_test"),
    ).toThrow(/not loopback or private/);
  });

  it("rejects a database name that looks like production", () => {
    expect(() =>
      assertTestDatabase("postgresql://lumi:lumi@localhost:5432/lumi"),
    ).toThrow(/does not look disposable/);
  });
});

describe("load harness arguments", () => {
  it("applies the documented defaults", () => {
    const options = parseLoadTestOptions([]);
    expect(options.guilds).toBe(1_000);
    expect(options.concurrency).toBe(32);
    expect(options.durationSeconds).toBe(30);
    expect(options.rpcUrl).toBeNull();
  });

  it("reads the scale flags", () => {
    const options = parseLoadTestOptions([
      "--guilds",
      "10000",
      "--concurrency",
      "64",
      "--duration",
      "60",
      "--p95-ms",
      "400",
    ]);
    expect(options.guilds).toBe(10_000);
    expect(options.concurrency).toBe(64);
    expect(options.durationSeconds).toBe(60);
    expect(options.p95Ms).toBe(400);
  });

  it("requires a token when an RPC target is supplied", () => {
    expect(() =>
      parseLoadTestOptions(["--rpc-url", "http://127.0.0.1:8091"]),
    ).toThrow(/requires --rpc-token/);
  });

  it("rejects a zero guild count", () => {
    expect(() => parseLoadTestOptions(["--guilds", "0"])).toThrow(
      /between 1 and 100000/,
    );
  });
});

describe("load harness statistics", () => {
  it("computes nearest-rank percentiles", () => {
    const sorted = Array.from({ length: 100 }, (_, index) => index + 1);
    expect(percentile(sorted, 50)).toBe(50);
    expect(percentile(sorted, 95)).toBe(95);
    expect(percentile(sorted, 99)).toBe(99);
    expect(percentile([], 95)).toBe(0);
  });

  it("summarises an unsorted sample", () => {
    const summary = summariseLatency([30, 10, 20]);
    expect(summary.samples).toBe(3);
    expect(summary.min).toBe(10);
    expect(summary.max).toBe(30);
    expect(summary.p50).toBe(20);
    expect(summary.mean).toBe(20);
  });

  it("picks operations by cumulative weight", () => {
    const operations = [
      { name: "a", weight: 1 },
      { name: "b", weight: 3 },
    ];
    expect(pickWeighted(operations, 0)).toBe("a");
    expect(pickWeighted(operations, 0.24)).toBe("a");
    expect(pickWeighted(operations, 0.25)).toBe("b");
    expect(pickWeighted(operations, 0.99)).toBe("b");
  });
});

describe("synthetic guild identifiers", () => {
  it("produces 19-digit snowflake-shaped ids", () => {
    const guildId = guildIdFor(1_700_000_000_000n * 1_000_000n, 7);
    expect(guildId).toMatch(/^\d{19}$/);
    expect(targetIdFor(guildId)).toMatch(/^\d{19}$/);
    expect(targetIdFor(guildId)).not.toBe(guildId);
  });
});
