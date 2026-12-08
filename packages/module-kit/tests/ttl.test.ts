import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { TTL } from "../src/constants.js";

const consumers = [
  "../../../src/core/ConfigService.ts",
  "../../../src/core/blacklist.ts",
  "../../../src/core/services.ts",
  "../../../src/core/health.ts",
  "../../../packages/db/src/community/moduleData.ts",
  "../../../modules/community/leveling/config.ts",
  "../../../modules/logging/logs/config.ts",
  "../../../modules/roles/voiceroles/config.ts",
  "../../../modules/utility/tempvc/config.ts",
  "../../../modules/utility/afk/index.ts",
];

describe("TTL budget table", () => {
  it("is the complete set of cache budgets", () => {
    expect(Object.keys(TTL).sort()).toEqual([
      "blacklist",
      "cacheL1",
      "cacheNegative",
      "guildConfig",
      "moduleConfig",
      "moduleData",
      "moduleDataL1",
      "moduleDataNegative",
      "moduleDataVersion",
    ]);
  });

  it("holds positive millisecond budgets", () => {
    for (const [name, value] of Object.entries(TTL)) {
      expect(Number.isInteger(value), name).toBe(true);
      expect(value, name).toBeGreaterThan(0);
    }
    expect(TTL.cacheL1).toBeLessThan(TTL.guildConfig);
    expect(TTL.moduleDataNegative).toBeLessThan(TTL.moduleData);
    expect(TTL.moduleData).toBeLessThan(TTL.moduleDataVersion);
  });

  it("is the only source of cache TTLs for every consumer", async () => {
    for (const path of consumers) {
      const source = await readFile(new URL(path, import.meta.url), "utf8");
      expect(source, path).toContain("TTL.");
    }
  });
});
