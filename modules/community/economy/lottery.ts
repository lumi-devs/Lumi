import { randomInt } from "node:crypto";
import type { ModuleServices } from "@lumi/module-kit";
import { withKeyLock } from "@lumi/module-kit";
import type { EconomyConfig } from "./config.js";

export const LotteryPoolKey = "lottery:pool";
export const LotteryLastDrawKey = "lottery:last";

export interface LotteryPool {
  drawId: string;
  tickets: Record<string, number>;
  totalTickets: number;
  pot: string;
  drawAt: number;
  createdAt: number;
}

export interface LotteryDrawRecord {
  drawId: string;
  winnerId: string;
  payout: string;
  burned: string;
  totalTickets: number;
  ticketNumber: number;
  drawnAt: number;
}

export type LotteryBuyResult =
  | {
      ok: true;
      tickets: number;
      spent: bigint;
      pool: LotteryPool;
    }
  | {
      ok: false;
      reason:
        | "disabled"
        | "invalid_amount"
        | "pool_full"
        | "user_limit"
        | "insufficient_funds";
    };

export type LotteryDrawResult =
  | {
      drawn: true;
      record: LotteryDrawRecord;
      payout: bigint;
      burned: bigint;
    }
  | {
      drawn: false;
      reason: "empty" | "not_due" | "credit_failed";
    };

function defaultRandom(): number {
  return randomInt(0, 2 ** 32) / 2 ** 32;
}

export function lotteryDrawAt(
  hours: number,
  now: Date = new Date(),
): number {
  return now.getTime() + Math.max(1, Math.trunc(hours)) * 60 * 60 * 1000;
}

export function lotteryPayout(
  pot: bigint,
  houseEdge: number,
): { payout: bigint; burned: bigint } {
  if (pot <= 0n) return { payout: 0n, burned: 0n };
  const edge = Math.min(0.9, Math.max(0, houseEdge));
  const basisPoints = BigInt(Math.round(edge * 10_000));
  const burned = (pot * basisPoints) / 10_000n;
  return { payout: pot - burned, burned };
}

/**
 * Picks one weighted winner from the ticket ledger. Ticket counts are bounded
 * by `lotteryMaxTickets`, so the weighted draw uses safe integers.
 */
export function selectLotteryWinner(
  tickets: Readonly<Record<string, number>>,
  random: () => number = defaultRandom,
): { userId: string; ticketNumber: number } | null {
  let total = 0;
  for (const count of Object.values(tickets)) {
    if (Number.isFinite(count) && count > 0) total += Math.trunc(count);
  }
  if (total <= 0) return null;

  const sample = Math.min(0.999999999, Math.max(0, random()));
  const target = Math.floor(sample * total);
  let cursor = 0;
  let lastUserId: string | null = null;
  for (const [userId, count] of Object.entries(tickets)) {
    if (!Number.isFinite(count) || count <= 0) continue;
    lastUserId = userId;
    const ticketsForUser = Math.trunc(count);
    cursor += ticketsForUser;
    if (target < cursor) {
      return { userId, ticketNumber: target };
    }
  }

  return lastUserId
    ? { userId: lastUserId, ticketNumber: Math.max(0, total - 1) }
    : null;
}

export function readLotteryPool(
  services: ModuleServices,
  guildId: string,
): Promise<LotteryPool | null> {
  return services.data.guild(guildId).get<LotteryPool>(LotteryPoolKey);
}

export function readLastLotteryDraw(
  services: ModuleServices,
  guildId: string,
): Promise<LotteryDrawRecord | null> {
  return services.data.guild(guildId).get<LotteryDrawRecord>(LotteryLastDrawKey);
}

export async function buyLotteryTickets(
  services: ModuleServices,
  guildId: string,
  userId: string,
  count: number,
  config: EconomyConfig,
  now: Date = new Date(),
): Promise<LotteryBuyResult> {
  if (!config.lotteryEnabled) return { ok: false, reason: "disabled" };
  if (!Number.isInteger(count) || count <= 0) {
    return { ok: false, reason: "invalid_amount" };
  }
  await drawLottery(services, guildId, config, { now });

  return withKeyLock(
    services,
    `economy:lottery:${guildId}`,
    async (): Promise<LotteryBuyResult> => {
      const store = services.data.guild(guildId);
      const existing = await store.get<LotteryPool>(LotteryPoolKey);
      const createdAt = now.getTime();
      const pool: LotteryPool = existing ?? {
        drawId: `${guildId}:${createdAt}`,
        tickets: {},
        totalTickets: 0,
        pot: "0",
        drawAt: lotteryDrawAt(config.lotteryDrawHours, now),
        createdAt,
      };

      if (pool.totalTickets + count > config.lotteryMaxTickets) {
        return { ok: false, reason: "pool_full" };
      }
      const owned = pool.tickets[userId] ?? 0;
      if (
        config.lotteryMaxTicketsPerUser > 0 &&
        owned + count > config.lotteryMaxTicketsPerUser
      ) {
        return { ok: false, reason: "user_limit" };
      }

      const spent = BigInt(config.lotteryTicketPrice) * BigInt(count);
      const paid = await services.db.economy.debit(guildId, userId, spent, {
        ledger: {
          type: "lottery_ticket",
          description: `Bought ${count} lottery ticket(s)`,
        },
      });
      if (!paid) return { ok: false, reason: "insufficient_funds" };

      const next: LotteryPool = {
        ...pool,
        tickets: { ...pool.tickets, [userId]: owned + count },
        totalTickets: pool.totalTickets + count,
        pot: (BigInt(pool.pot) + spent).toString(),
      };
      try {
        await store.set(LotteryPoolKey, next);
      } catch (error) {
        await services.db.economy
          .refund(guildId, userId, spent, {
            type: "lottery_refund",
            description: "Lottery ticket purchase rolled back",
          })
          .catch(() => undefined);
        throw error;
      }

      return { ok: true, tickets: count, spent, pool: next };
    },
  );
}

/**
 * Draws the current pool once. Callers may force a draw; otherwise the pool's
 * scheduled time must have passed. The pool is deleted only after the payout is
 * credited, so a credit failure leaves it intact for the next sweep.
 */
export async function drawLottery(
  services: ModuleServices,
  guildId: string,
  config: EconomyConfig,
  options: {
    now?: Date;
    force?: boolean;
    random?: () => number;
  } = {},
): Promise<LotteryDrawResult> {
  const now = options.now ?? new Date();

  return withKeyLock(
    services,
    `economy:lottery:${guildId}`,
    async (): Promise<LotteryDrawResult> => {
      const store = services.data.guild(guildId);
      const pool = await store.get<LotteryPool>(LotteryPoolKey);
      if (!pool || pool.totalTickets <= 0) {
        if (pool) await store.delete(LotteryPoolKey);
        return { drawn: false, reason: "empty" };
      }
      if (!options.force && pool.drawAt > now.getTime()) {
        return { drawn: false, reason: "not_due" };
      }

      const winner = selectLotteryWinner(pool.tickets, options.random);
      if (!winner) {
        await store.delete(LotteryPoolKey);
        return { drawn: false, reason: "empty" };
      }

      const { payout, burned } = lotteryPayout(
        BigInt(pool.pot),
        config.lotteryHouseEdge,
      );
      try {
        if (payout > 0n) {
          await services.db.economy.credit(
            guildId,
            winner.userId,
            payout,
            {
              ledger: {
                type: "lottery_win",
                description: `Lottery ${pool.drawId} winner`,
              },
            },
          );
        }
      } catch (error) {
        services.observability?.logger?.error?.("[economy] lottery payout failed", {
          guildId,
          error,
        });
        return { drawn: false, reason: "credit_failed" };
      }

      const record: LotteryDrawRecord = {
        drawId: pool.drawId,
        winnerId: winner.userId,
        payout: payout.toString(),
        burned: burned.toString(),
        totalTickets: pool.totalTickets,
        ticketNumber: winner.ticketNumber,
        drawnAt: now.getTime(),
      };
      await store.set(LotteryLastDrawKey, record);
      await store.delete(LotteryPoolKey);

      return { drawn: true, record, payout, burned };
    },
  );
}
