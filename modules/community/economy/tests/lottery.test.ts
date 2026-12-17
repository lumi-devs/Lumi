import { createMockModuleServices } from "@lumi/module-kit/testing";
import { describe, expect, it, vi } from "vitest";
import { EconomyConfigSchema } from "../config.js";
import { LotteryLastDrawKey, LotteryPoolKey } from "../constants.js";
import {
  buyLotteryTickets,
  drawLottery,
  type LotteryPool,
  lotteryPayout,
  selectLotteryWinner,
} from "../lottery.js";

const config = EconomyConfigSchema.parse({
  lotteryEnabled: true,
  lotteryTicketPrice: 100,
  lotteryMaxTickets: 10,
  lotteryMaxTicketsPerUser: 4,
  lotteryHouseEdge: 0.1,
});

const now = new Date("2026-12-09T12:00:00Z");

function servicesWith() {
  const credit = vi.fn(async () => undefined);
  const debit = vi.fn(async () => true);
  const refund = vi.fn(async () => undefined);
  const services = createMockModuleServices({
    moduleName: "economy",
    db: { economy: { credit, debit, refund } as never },
  });
  return { services, credit, debit, refund };
}

function pool(overrides: Partial<LotteryPool> = {}): LotteryPool {
  return {
    drawId: "draw-1",
    tickets: { "user-a": 3, "user-b": 1 },
    totalTickets: 4,
    pot: "1000",
    drawAt: now.getTime() - 1,
    createdAt: now.getTime() - 60_000,
    ...overrides,
  };
}

describe("lottery math", () => {
  it("burns the house edge and pays the rest", () => {
    expect(lotteryPayout(1_000n, 0.1)).toEqual({
      payout: 900n,
      burned: 100n,
    });
    expect(lotteryPayout(0n, 0.1)).toEqual({ payout: 0n, burned: 0n });
  });

  it("picks a weighted winner within the ticket count", () => {
    expect(selectLotteryWinner({ a: 1, b: 3 }, () => 0)).toEqual({
      userId: "a",
      ticketNumber: 0,
    });
    expect(selectLotteryWinner({ a: 1, b: 3 }, () => 0.5)).toEqual({
      userId: "b",
      ticketNumber: 2,
    });
    expect(selectLotteryWinner({}, () => 0.5)).toBeNull();
  });
});

describe("lottery draw", () => {
  it("credits one winner once and records the burned edge", async () => {
    const { services, credit } = servicesWith();
    await services.data.guild("guild-1").set(LotteryPoolKey, pool());

    const result = await drawLottery(services, "guild-1", config, {
      now,
      random: () => 0.1,
    });

    expect(result.drawn).toBe(true);
    if (!result.drawn) return;
    expect(result.payout).toBe(900n);
    expect(result.burned).toBe(100n);
    expect(result.record.winnerId).toBe("user-a");
    expect(credit).toHaveBeenCalledTimes(1);
    expect(credit).toHaveBeenCalledWith(
      "guild-1",
      "user-a",
      900n,
      expect.objectContaining({
        ledger: expect.objectContaining({ type: "lottery_win" }),
      }),
    );
    expect(
      await services.data.guild("guild-1").get(LotteryPoolKey),
    ).toBeNull();
    const last = await services.data
      .guild("guild-1")
      .get<Record<string, string>>(LotteryLastDrawKey);
    expect(last).toMatchObject({ winnerId: "user-a", payout: "900" });
  });

  it("does not draw an empty pool or a pool that is not due", async () => {
    const { services, credit } = servicesWith();

    expect(
      await drawLottery(services, "guild-1", config, { now }),
    ).toEqual({ drawn: false, reason: "empty" });

    await services.data
      .guild("guild-1")
      .set(LotteryPoolKey, pool({ drawAt: now.getTime() + 60_000 }));
    expect(
      await drawLottery(services, "guild-1", config, { now }),
    ).toEqual({ drawn: false, reason: "not_due" });
    expect(credit).not.toHaveBeenCalled();
  });
});

describe("lottery ticket purchase", () => {
  it("debits the purchase and bounds the pool and per-member tickets", async () => {
    const { services, debit } = servicesWith();

    const first = await buyLotteryTickets(
      services,
      "guild-1",
      "user-a",
      4,
      config,
      now,
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.spent).toBe(400n);
    expect(first.pool.totalTickets).toBe(4);
    expect(first.pool.pot).toBe("400");

    const overUserLimit = await buyLotteryTickets(
      services,
      "guild-1",
      "user-a",
      1,
      config,
      now,
    );
    expect(overUserLimit).toEqual({ ok: false, reason: "user_limit" });

    const second = await buyLotteryTickets(
      services,
      "guild-1",
      "user-b",
      4,
      config,
      now,
    );
    expect(second.ok).toBe(true);
    const overPool = await buyLotteryTickets(
      services,
      "guild-1",
      "user-c",
      3,
      config,
      now,
    );
    expect(overPool).toEqual({ ok: false, reason: "pool_full" });
    expect(debit).toHaveBeenCalledTimes(2);
  });

  it("does not record tickets when the wallet is short", async () => {
    const debit = vi.fn(async () => false);
    const services = createMockModuleServices({
      moduleName: "economy",
      db: { economy: { debit } as never },
    });

    const result = await buyLotteryTickets(
      services,
      "guild-1",
      "user-a",
      1,
      config,
      now,
    );
    expect(result).toEqual({ ok: false, reason: "insufficient_funds" });
    expect(await services.data.guild("guild-1").get(LotteryPoolKey)).toBeNull();
  });
});
