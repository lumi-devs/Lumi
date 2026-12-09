import { randomUUID } from "node:crypto";
import { recordAudit } from "./audit.js";
import { getPrisma } from "./prisma.js";
import {
  adjustEconomyBalance,
  type EconomyLeaderboardPage,
  type EconomyState,
  fetchEconomyLeaderboard,
  fetchEconomyState,
} from "./rpc.js";
import { type DomainResult, IdSchema, z } from "./validation.js";

/** Rows per page of the recent-transaction ledger on the economy page. */
const TransactionPageSize = 20;

const AmountFormat = new Intl.NumberFormat("en-US");

export const EconomyAdjustSchema = z.object({
  targetId: IdSchema,
  action: z.enum(["add", "remove", "set"]),
  amount: z
    .string()
    .trim()
    .regex(/^\d{1,19}$/, "Enter a whole number of currency units."),
  reason: z.string().trim().min(1).max(200),
});

export type EconomyAdjustInput = z.infer<typeof EconomyAdjustSchema>;

export interface EconomyTransactionRow {
  id: string;
  type: string;
  amount: string;
  description: string | null;
  fromUserId: string | null;
  toUserId: string | null;
  createdAt: string;
}

export interface EconomyPageData {
  totals: {
    accounts: number;
    wallet: string;
    bank: string;
    earned: string;
    spent: string;
  };
  transactions: EconomyTransactionRow[];
  leaderboard: EconomyLeaderboardPage | null;
  leaderboardError: string | null;
  state: EconomyState | null;
  stateError: string | null;
}

function formatAmount(value: bigint): string {
  return AmountFormat.format(value);
}

/**
 * Loads the economy overview. Balances and the ledger are bounded Postgres
 * reads; the leaderboard and lottery state come from the economy module over
 * RPC because only the bot resolves member names and reads the lottery pool.
 */
export async function loadEconomyPage(
  guildId: string,
  actorId: string,
  page: number,
): Promise<EconomyPageData> {
  const prisma = getPrisma();
  const [accounts, totals, transactions, leaderboard, state] =
    await Promise.all([
      prisma.economyUser.count({ where: { guildId } }),
      prisma.economyUser.aggregate({
        where: { guildId },
        _sum: {
          balance: true,
          bankBalance: true,
          totalEarned: true,
          totalSpent: true,
        },
      }),
      prisma.economyTransaction.findMany({
        where: { guildId },
        orderBy: { createdAt: "desc" },
        take: TransactionPageSize,
      }),
      fetchEconomyLeaderboard(guildId, actorId, page),
      fetchEconomyState(guildId, actorId),
    ]);

  return {
    totals: {
      accounts,
      wallet: formatAmount(totals._sum.balance ?? 0n),
      bank: formatAmount(totals._sum.bankBalance ?? 0n),
      earned: formatAmount(totals._sum.totalEarned ?? 0n),
      spent: formatAmount(totals._sum.totalSpent ?? 0n),
    },
    transactions: transactions.map((row) => ({
      id: row.id,
      type: row.type,
      amount: row.amount.toString(),
      description: row.description,
      fromUserId: row.fromUserId,
      toUserId: row.toUserId,
      createdAt: row.createdAt.toISOString(),
    })),
    leaderboard: leaderboard.ok ? leaderboard.data : null,
    leaderboardError: leaderboard.ok ? null : leaderboard.error,
    state: state.ok ? state.data : null,
    stateError: state.ok ? null : state.error,
  };
}

const AdjustErrorMessages: Record<string, string> = {
  invalid_amount: "The amount is invalid for that action.",
  invalid_reason: "A reason is required for the audit trail.",
  negative_balance: "Balances cannot be set below zero.",
  overflow: "That balance would exceed the maximum supported amount.",
  insufficient_funds: "The member does not have enough currency to remove.",
  operation_conflict:
    "That operation id was already used with different details. Retry the form.",
  invalid_action: "Choose add, remove, or set.",
  invalid_target: "Choose a member of this server.",
  invalid_operation_id: "The operation id is invalid. Reload the page and retry.",
  member_not_found: "That member is not in this server.",
  bot_target: "Bot accounts cannot hold currency.",
  forbidden: "You need Manage Server or the admin permit to change balances.",
  "not found":
    "The Economy module is off in this server, so the adjustment was not applied.",
};

export async function adjustEconomyBalanceForGuild(
  guildId: string,
  userId: string,
  input: EconomyAdjustInput,
): Promise<DomainResult> {
  const result = await adjustEconomyBalance(guildId, userId, {
    targetId: input.targetId,
    action: input.action,
    amount: input.amount,
    reason: input.reason,
    operationId: randomUUID(),
  });
  if (!result.ok) {
    return {
      ok: false,
      status: result.error === "forbidden" ? 403 : 400,
      error: AdjustErrorMessages[result.error] ?? `The bot rejected it: ${result.error}`,
    };
  }

  const adjustment = result.data.adjustment;
  await recordAudit({
    guildId,
    userId,
    action: "dashboard.economy.adjust",
    targetId: adjustment.targetId,
    targetType: "economy_balance",
    changes: {
      action: adjustment.action,
      amount: adjustment.amount,
      balanceBefore: adjustment.balanceBefore,
      balanceAfter: adjustment.balanceAfter,
    },
  });

  return {
    ok: true,
    success: `${adjustment.action === "set" ? "Set" : adjustment.action === "add" ? "Added" : "Removed"} ${formatAmount(BigInt(adjustment.amount))} for <${adjustment.targetId}>. Balance ${formatAmount(BigInt(adjustment.balanceBefore))} → ${formatAmount(BigInt(adjustment.balanceAfter))}.`,
  };
}
