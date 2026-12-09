import { createMockModuleServices } from "@lumi/module-kit/testing";
import { describe, expect, it, vi } from "vitest";
import { EconomyConfigSchema } from "../config.js";
import {
  claimDailyReward,
  type MemberRolePosition,
  selectDailyRoleBonus,
} from "../dailyBonus.js";

const config = EconomyConfigSchema.parse({
  dailyAmount: 100,
  dailyRoleBonuses: {
    "100000000000000001": 50,
    "100000000000000002": 200,
    "100000000000000003": 100,
  },
  dailyBonusCap: 150,
});

const roles: MemberRolePosition[] = [
  { id: "100000000000000001", position: 1 },
  { id: "100000000000000002", position: 2 },
  { id: "100000000000000003", position: 3 },
  { id: "100000000000000099", position: 9 },
];

describe("daily role bonus selection", () => {
  it("pays only the highest matching role", () => {
    expect(selectDailyRoleBonus(config, roles)).toEqual({
      roleId: "100000000000000003",
      amount: 100n,
    });
    expect(selectDailyRoleBonus(config, roles.slice(0, 2))).toEqual({
      roleId: "100000000000000002",
      amount: 150n,
    });
  });

  it("does not add multiple role bonuses together", () => {
    const bonus = selectDailyRoleBonus(config, roles);
    expect(bonus?.amount).toBe(100n);
    expect(bonus?.amount).not.toBe(350n);
  });

  it("ignores roles without a configured bonus", () => {
    expect(
      selectDailyRoleBonus(config, [{ id: "unlisted", position: 99 }]),
    ).toBeNull();
  });

  it("applies the configured cap and drops zero-value bonuses", () => {
    expect(
      selectDailyRoleBonus({ ...config, dailyBonusCap: 25 }, roles)?.amount,
    ).toBe(25n);
    expect(
      selectDailyRoleBonus(
        { ...config, dailyRoleBonuses: { "role-a": 0 } },
        [{ id: "role-a", position: 1 }],
      ),
    ).toBeNull();
  });
});

describe("daily claim", () => {
  it("pays base and bonus once per cooldown", async () => {
    const claimReward = vi.fn(async () => true);
    const addBalance = vi.fn(async () => undefined);
    const services = createMockModuleServices({
      moduleName: "economy",
      db: { economy: { claimReward, addBalance } as never },
    });

    const first = await claimDailyReward(
      services,
      "guild-1",
      "user-1",
      config,
      roles,
      new Date("2026-12-09T12:00:00Z"),
    );
    expect(first.claimed).toBe(true);
    expect(first.base).toBe(100n);
    expect(first.bonus?.roleId).toBe("100000000000000003");
    expect(addBalance).toHaveBeenNthCalledWith(1, "guild-1", "user-1", 100n, {
      type: "daily",
      description: "Daily reward",
    });
    expect(addBalance).toHaveBeenNthCalledWith(2, "guild-1", "user-1", 100n, {
      type: "daily_role_bonus",
      description: "Daily role bonus for 100000000000000003",
    });

    claimReward.mockResolvedValueOnce(false);
    const second = await claimDailyReward(
      services,
      "guild-1",
      "user-1",
      config,
      roles,
    );
    expect(second.claimed).toBe(false);
    expect(addBalance).toHaveBeenCalledTimes(2);
  });
});
