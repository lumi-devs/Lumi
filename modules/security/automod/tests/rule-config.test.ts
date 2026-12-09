import { createMockModuleServices } from "@lumi/module-kit/testing";
import { describe, expect, it, vi } from "vitest";
import {
  AutomodConfigSchema,
  readAutomodConfig,
  saveAutomodConfig,
} from "../config.js";
import { AutomodLimits } from "../constants.js";
import { configExempts, isAutomodExempt } from "../exemptions.js";
import { processUserHeat, readHeat, resetAutomodHeat } from "../heat.js";
import {
  addExemption,
  addRegexRule,
  addTerm,
  removeExemption,
  removeRegexRule,
  removeTerm,
  ruleSettings,
  setRuleToggle,
} from "../rules.js";

const guildId = "123456789012345678";
const memberId = "111111111111111111";

function baseConfig() {
  return AutomodConfigSchema.parse({});
}

function expectOk(result: ReturnType<typeof addTerm>) {
  if (!result.ok) throw new Error(result.error);
  return result;
}

describe("automod term rules", () => {
  it("adds and removes terms case-insensitively", () => {
    const added = expectOk(addTerm(baseConfig(), "  Raid  "));
    expect(added.config.terms).toEqual(["Raid"]);

    const duplicate = addTerm(added.config, "raid");
    expect(duplicate.ok).toBe(false);

    const removed = removeTerm(added.config, "RAID");
    expect(removed.ok).toBe(true);
    if (removed.ok) expect(removed.config.terms).toEqual([]);
  });

  it("rejects empty, oversized, and over-cap term lists", () => {
    expect(addTerm(baseConfig(), "   ").ok).toBe(false);
    expect(
      addTerm(baseConfig(), "x".repeat(AutomodLimits.termLength + 1)).ok,
    ).toBe(false);

    const full = {
      ...baseConfig(),
      terms: Array.from({ length: AutomodLimits.terms }, (_, i) => `term${i}`),
    };
    expect(addTerm(full, "another").ok).toBe(false);
  });
});

describe("automod regex rules", () => {
  it("accepts safe patterns and rejects invalid or unsafe ones", () => {
    const added = expectOk(addRegexRule(baseConfig(), "^raid\\s+link$"));
    expect(added.config.regexRules).toEqual(["^raid\\s+link$"]);

    expect(addRegexRule(baseConfig(), "^(a|aa)+$").ok).toBe(false);
    expect(addRegexRule(baseConfig(), "([").ok).toBe(false);
    expect(addRegexRule(baseConfig(), "").ok).toBe(false);
    expect(addRegexRule(added.config, "^raid\\s+link$").ok).toBe(false);
    expect(removeRegexRule(added.config, "missing").ok).toBe(false);
  });

  it("caps the number of stored patterns", () => {
    const full = {
      ...baseConfig(),
      regexRules: Array.from(
        { length: AutomodLimits.regexRules },
        (_, i) => `^rule-${i}$`,
      ),
    };
    expect(addRegexRule(full, "^another$").ok).toBe(false);
  });
});

describe("automod rule toggles", () => {
  it("persists a toggle through the module config store", async () => {
    const services = createMockModuleServices({ moduleName: "automod" });
    const config = setRuleToggle(baseConfig(), "term", "delete", false);
    const saved = await saveAutomodConfig(services, guildId, config);
    expect(saved.ok).toBe(true);

    const read = await readAutomodConfig(services, guildId);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(ruleSettings(read.config, "term")).toEqual({
      enabled: true,
      alert: false,
      log: true,
      delete: false,
      punish: true,
    });
    expect(ruleSettings(read.config, "regex")).toEqual(
      ruleSettings(baseConfig(), "regex"),
    );
  });

  it("refuses to persist an invalid document", async () => {
    const services = createMockModuleServices({ moduleName: "automod" });
    const saved = await saveAutomodConfig(services, guildId, {
      ...baseConfig(),
      perMessage: -1,
    });
    expect(saved.ok).toBe(false);
  });
});

describe("automod exemptions", () => {
  it("matches configured member, channel, and role exemptions", () => {
    const config = {
      ...baseConfig(),
      exemptUserIds: ["111111111111111111"],
      exemptChannelIds: ["222222222222222222"],
      exemptRoleIds: ["333333333333333333"],
    };
    expect(
      configExempts(config, {
        userId: "111111111111111111",
        roleIds: [],
        channelId: "999999999999999999",
      }),
    ).toBe(true);
    expect(
      configExempts(config, {
        userId: "444444444444444444",
        roleIds: ["333333333333333333"],
        channelId: "999999999999999999",
      }),
    ).toBe(true);
    expect(
      configExempts(config, {
        userId: "444444444444444444",
        roleIds: [],
        channelId: "222222222222222222",
      }),
    ).toBe(true);
    expect(
      configExempts(config, {
        userId: "444444444444444444",
        roleIds: [],
        channelId: "999999999999999999",
      }),
    ).toBe(false);
  });

  it("adds and removes exemptions with validation", () => {
    const added = expectOk(
      addExemption(baseConfig(), "member", "111111111111111111"),
    );
    expect(added.config.exemptUserIds).toEqual(["111111111111111111"]);
    expect(
      addExemption(added.config, "member", "111111111111111111").ok,
    ).toBe(false);
    expect(addExemption(baseConfig(), "member", "not-an-id").ok).toBe(false);

    const removed = removeExemption(
      added.config,
      "member",
      "111111111111111111",
    );
    expect(removed.ok).toBe(true);
    if (removed.ok) expect(removed.config.exemptUserIds).toEqual([]);
    expect(
      removeExemption(added.config, "member", "222222222222222222").ok,
    ).toBe(false);
  });
});

describe("automod heat reset", () => {
  it("clears one member without touching another", async () => {
    const services = createMockModuleServices({ moduleName: "automod" });
    const config = baseConfig();
    await processUserHeat(services, guildId, memberId, "one", 40, false, config);
    await processUserHeat(
      services,
      guildId,
      "222222222222222222",
      "two",
      25,
      false,
      config,
    );

    const result = await resetAutomodHeat(services, guildId, memberId);
    expect(result).toEqual({ cleared: 1, scope: "member" });
    expect(await readHeat(services, guildId, memberId, 10)).toBe(0);
    expect(
      await readHeat(services, guildId, "222222222222222222", 10),
    ).toBe(25);
  });

  it("clears every tracked member on guild scope", async () => {
    const services = createMockModuleServices({ moduleName: "automod" });
    const config = baseConfig();
    await processUserHeat(services, guildId, memberId, "one", 40, false, config);
    await processUserHeat(
      services,
      guildId,
      "222222222222222222",
      "two",
      25,
      false,
      config,
    );

    const result = await resetAutomodHeat(services, guildId);
    expect(result.scope).toBe("guild");
    expect(result.cleared).toBe(2);
    expect(await readHeat(services, guildId, memberId, 10)).toBe(0);
    expect(
      await readHeat(services, guildId, "222222222222222222", 10),
    ).toBe(0);
  });
});

describe("automod exemption short-circuit", () => {
  it("skips the permit lookup when a role exemption matches", async () => {
    const explainPermit = vi.fn(async () => ({ allowed: false }));
    const services = createMockModuleServices({
      moduleName: "automod",
      permits: {
        explainPermit,
        hasWhitelistScope: vi.fn(async () => false),
      } as never,
    });
    const exempt = await isAutomodExempt({
      services,
      guild: {
        id: guildId,
        ownerId: "999999999999999999",
      } as never,
      member: {
        id: memberId,
        roles: {
          cache: new Map([
            ["333333333333333333", { id: "333333333333333333" }],
          ]),
        },
        permissions: { has: () => false },
      } as never,
      security: {
        logChannelId: null,
        quarantineRoleId: null,
        trustedRoleIds: [],
      },
      config: { ...baseConfig(), exemptRoleIds: ["333333333333333333"] },
      channelId: "555555555555555555",
    });

    expect(exempt).toBe(true);
    expect(explainPermit).not.toHaveBeenCalled();
  });
});
