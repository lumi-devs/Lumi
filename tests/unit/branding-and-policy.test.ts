import { describe, expect, it } from "vitest";
import { FixedBioFooter, formatBotBio } from "../../src/admin/panel/branding.js";
import {
  DefaultOwnerPolicy,
  getOwnerPolicy,
  setOwnerPolicy,
} from "../../src/core/ownerPolicy.js";

function createMockPolicyDb() {
  const store = new Map<string, unknown>();
  return {
    cache: {
      getOrLoad: async <V>(
        key: string,
        ttlMs: number,
        loader: () => Promise<V>,
      ) => {
        void ttlMs;
        if (store.has(key)) return store.get(key) as V;
        const val = await loader();
        store.set(key, val);
        return val;
      },
      set: async <V>(key: string, value: V) => {
        store.set(key, value);
      },
    } as never,
    moduleData: {
      get: async (
        guildId: string | null,
        moduleName: string,
        targetId: string,
        key: string,
      ) => {
        const val = store.get(`db:${guildId}:${moduleName}:${targetId}:${key}`);
        return val === undefined ? null : val;
      },
      set: async (
        guildId: string | null,
        moduleName: string,
        targetId: string,
        key: string,
        value: unknown,
      ) => {
        store.set(`db:${guildId}:${moduleName}:${targetId}:${key}`, value);
      },
    } as never,
  };
}

describe("bot branding bio formatting", () => {
  it("always appends the hardcoded GitHub footer", () => {
    expect(formatBotBio(null)).toBe(FixedBioFooter);
    expect(formatBotBio("   ")).toBe(FixedBioFooter);
    expect(formatBotBio("Moderation & tickets")).toBe(
      `Moderation & tickets\n\n${FixedBioFooter}`,
    );
  });
});

describe("owner policy", () => {
  it("defaults to allowing custom prefixes and server branding", async () => {
    const db = createMockPolicyDb();
    expect(await getOwnerPolicy(db)).toEqual(DefaultOwnerPolicy);
  });

  it("persists and updates prefix and branding flags", async () => {
    const db = createMockPolicyDb();
    const updated = await setOwnerPolicy(db, {
      allowCustomPrefix: false,
      allowServerBranding: false,
    });
    expect(updated).toEqual({
      allowCustomPrefix: false,
      allowServerBranding: false,
    });
    expect(await getOwnerPolicy(db)).toEqual({
      allowCustomPrefix: false,
      allowServerBranding: false,
    });
  });
});
