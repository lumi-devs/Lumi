import { createMockModuleServices } from "@lumi/module-kit/testing";
import { describe, expect, it, vi } from "vitest";
import { adjustBalance, PostgresBigIntMax } from "../adjust.js";
import { adjustDef } from "../commands/adjust.js";
import { EconomyConfigSchema } from "../config.js";

const config = EconomyConfigSchema.parse({});

function servicesWith(initialBalance: bigint) {
  const state = { balance: initialBalance };
  const getOrCreate = vi.fn(async () => ({
    guildId: "guild-1",
    userId: "user-1",
    balance: state.balance,
    bankBalance: 0n,
    totalEarned: 0n,
    totalSpent: 0n,
    lastDailyAt: null,
    lastWeeklyAt: null,
    lastWorkAt: null,
  }));
  const credit = vi.fn(
    async (_guildId: string, _userId: string, amount: bigint) => {
      state.balance += amount;
    },
  );
  const debit = vi.fn(
    async (_guildId: string, _userId: string, amount: bigint) => {
      if (state.balance < amount) return false;
      state.balance -= amount;
      return true;
    },
  );
  const services = createMockModuleServices({
    moduleName: "economy",
    db: {
      economy: { getOrCreate, credit, debit } as never,
    },
  });
  return { services, state, getOrCreate, credit, debit };
}

const baseInput = {
  guildId: "guild-1",
  targetId: "user-1",
  adminId: "admin-1",
  reason: "Event prize",
  operationId: "op-1",
  config,
};

describe("economy admin adjust", () => {
  it("is gated behind the admin permission check", () => {
    expect(adjustDef.requiresAdmin).toBe(true);
  });

  it("adds currency and writes an audit record", async () => {
    const { services, state, credit } = servicesWith(50n);

    const result = await adjustBalance(services, {
      ...baseInput,
      action: "add",
      amount: 25n,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(state.balance).toBe(75n);
    expect(credit).toHaveBeenCalledWith(
      "guild-1",
      "user-1",
      25n,
      expect.objectContaining({
        trackEarned: false,
        ledger: expect.objectContaining({ type: "admin_adjust" }),
      }),
    );
    const audit = await services.data
      .guild("guild-1")
      .get<Record<string, string>>("adjust:op-1");
    expect(audit).toMatchObject({
      operationId: "op-1",
      adminId: "admin-1",
      action: "add",
      amount: "25",
      balanceAfter: "75",
    });
  });

  it("replays the same operation id without moving money twice", async () => {
    const { services, state, credit } = servicesWith(50n);
    const input = { ...baseInput, action: "add" as const, amount: 25n };

    const first = await adjustBalance(services, input);
    const second = await adjustBalance(services, input);

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.replayed).toBe(true);
    expect(second.balanceAfter).toBe(75n);
    expect(state.balance).toBe(75n);
    expect(credit).toHaveBeenCalledTimes(1);
  });

  it("rejects a reused operation id with different details", async () => {
    const { services } = servicesWith(50n);
    await adjustBalance(services, {
      ...baseInput,
      action: "add",
      amount: 25n,
    });

    const conflict = await adjustBalance(services, {
      ...baseInput,
      action: "add",
      amount: 50n,
    });

    expect(conflict).toEqual({ ok: false, reason: "operation_conflict" });
  });

  it("rejects negative set values and removals below zero", async () => {
    const { services, state } = servicesWith(50n);

    await expect(
      adjustBalance(services, { ...baseInput, action: "set", amount: -1n }),
    ).resolves.toEqual({ ok: false, reason: "negative_balance" });
    await expect(
      adjustBalance(services, {
        ...baseInput,
        operationId: "op-2",
        action: "remove",
        amount: 51n,
      }),
    ).resolves.toEqual({ ok: false, reason: "insufficient_funds" });
    expect(state.balance).toBe(50n);
  });

  it("rejects an addition that would overflow PostgreSQL BIGINT", async () => {
    const { services, credit } = servicesWith(PostgresBigIntMax - 1n);

    const result = await adjustBalance(services, {
      ...baseInput,
      action: "add",
      amount: 2n,
    });

    expect(result).toEqual({ ok: false, reason: "overflow" });
    expect(credit).not.toHaveBeenCalled();
  });

  it("sets a balance with a single compensating movement", async () => {
    const { services, state, credit, debit } = servicesWith(50n);

    const result = await adjustBalance(services, {
      ...baseInput,
      action: "set",
      amount: 10n,
    });

    expect(result.ok).toBe(true);
    expect(state.balance).toBe(10n);
    expect(debit).toHaveBeenCalledWith(
      "guild-1",
      "user-1",
      40n,
      expect.objectContaining({ trackSpent: false }),
    );
    expect(credit).not.toHaveBeenCalled();
  });
});
