import { createMockModuleServices } from "@lumi/module-kit/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { securityKey } from "../../../shared/security.ts";
import { AutomodConfigSchema } from "../config.js";
import { processUserHeat, resetAutomodHeat } from "../heat.js";

const guildId = "123456789012345678";
const firstMemberId = "111111111111111111";
const secondMemberId = "222222222222222222";
const DayMs = 86_400_000;

function baseConfig() {
  return AutomodConfigSchema.parse({});
}

function heatIndexKey(bucket: number): string {
  return securityKey("automod", "heat-index", guildId, bucket);
}

afterEach(() => {
  vi.useRealTimers();
});

describe("automod heat index", () => {
  it("does not index a member that accrued no heat", async () => {
    const services = createMockModuleServices({ moduleName: "automod" });
    await processUserHeat(
      services,
      guildId,
      firstMemberId,
      "hello there",
      0,
      false,
      baseConfig(),
    );

    const result = await resetAutomodHeat(services, guildId);
    expect(result).toEqual({ cleared: 0, scope: "guild" });
  });

  it("drops a member from the index once their heat expires", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const services = createMockModuleServices({ moduleName: "automod" });

    await processUserHeat(
      services,
      guildId,
      firstMemberId,
      "raid",
      40,
      false,
      baseConfig(),
    );
    const expiredBucket = Math.floor(Date.now() / DayMs);
    expect(await services.db.cache.sCard(heatIndexKey(expiredBucket))).toBe(1);

    vi.setSystemTime(new Date("2026-01-03T00:00:00Z"));
    await processUserHeat(
      services,
      guildId,
      secondMemberId,
      "hello",
      25,
      false,
      baseConfig(),
    );

    expect(await services.db.cache.sCard(heatIndexKey(expiredBucket))).toBe(0);
    const result = await resetAutomodHeat(services, guildId);
    expect(result).toEqual({ cleared: 1, scope: "guild" });
  });

  it("counts a member once when they appear in two live buckets", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T23:00:00Z"));
    const services = createMockModuleServices({ moduleName: "automod" });

    await processUserHeat(
      services,
      guildId,
      firstMemberId,
      "raid",
      40,
      false,
      baseConfig(),
    );

    vi.setSystemTime(new Date("2026-01-02T01:00:00Z"));
    await processUserHeat(
      services,
      guildId,
      firstMemberId,
      "raid again",
      10,
      false,
      baseConfig(),
    );

    const result = await resetAutomodHeat(services, guildId);
    expect(result).toEqual({ cleared: 1, scope: "guild" });
  });
});
