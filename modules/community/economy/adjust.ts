import type { ModuleServices } from "@lumi/module-kit";
import { withKeyLock } from "@lumi/module-kit";
import type { EconomyConfig } from "./config.js";
import { getOrCreateUser } from "./store.js";

export const PostgresBigIntMax = 9_223_372_036_854_775_807n;

export type AdjustAction = "add" | "remove" | "set";

export interface AdjustInput {
  guildId: string;
  targetId: string;
  adminId: string;
  action: AdjustAction;
  amount: bigint;
  reason: string;
  operationId: string;
  config: EconomyConfig;
  now?: Date;
}

export interface AdjustAuditRecord {
  operationId: string;
  guildId: string;
  targetId: string;
  adminId: string;
  action: AdjustAction;
  amount: string;
  reason: string;
  balanceBefore: string;
  balanceAfter: string;
  createdAt: string;
}

export type AdjustResult =
  | {
      ok: true;
      replayed: boolean;
      balanceBefore: bigint;
      balanceAfter: bigint;
      record: AdjustAuditRecord;
    }
  | {
      ok: false;
      reason:
        | "invalid_amount"
        | "invalid_reason"
        | "negative_balance"
        | "overflow"
        | "insufficient_funds"
        | "operation_conflict";
    };

export const adjustAuditKey = (operationId: string): string =>
  `adjust:${operationId}`;

function recordMatches(
  record: AdjustAuditRecord,
  input: AdjustInput,
): boolean {
  return (
    record.targetId === input.targetId &&
    record.action === input.action &&
    record.amount === input.amount.toString() &&
    record.reason === input.reason.trim()
  );
}

/**
 * Applies an administrator balance change. The operation id is the idempotency
 * key: replaying the same command returns the original audit record without
 * moving money again, while reusing the id with different values is rejected.
 * Balances are checked against the PostgreSQL BIGINT range and can never go
 * below zero.
 */
export async function adjustBalance(
  services: ModuleServices,
  input: AdjustInput,
): Promise<AdjustResult> {
  const reason = input.reason.trim();
  if (reason.length === 0) return { ok: false, reason: "invalid_reason" };
  if (input.amount < 0n) {
    return {
      ok: false,
      reason: input.action === "set" ? "negative_balance" : "invalid_amount",
    };
  }
  if (
    input.amount > PostgresBigIntMax ||
    (input.action !== "set" && input.amount === 0n)
  ) {
    return { ok: false, reason: "invalid_amount" };
  }

  const store = services.data.guild(input.guildId);
  const key = adjustAuditKey(input.operationId);

  return withKeyLock(
    services,
    `economy:adjust:op:${input.guildId}:${input.operationId}`,
    () =>
      withKeyLock(
        services,
        `economy:adjust:target:${input.guildId}:${input.targetId}`,
        async (): Promise<AdjustResult> => {
          const existing = await store.get<AdjustAuditRecord>(key);
          if (existing) {
            if (!recordMatches(existing, input)) {
              return { ok: false, reason: "operation_conflict" };
            }
            return {
              ok: true,
              replayed: true,
              balanceBefore: BigInt(existing.balanceBefore),
              balanceAfter: BigInt(existing.balanceAfter),
              record: existing,
            };
          }

          const user = await getOrCreateUser(
            services,
            input.guildId,
            input.targetId,
            input.config,
          );
          const before = user.balance;
          let after = before;

          if (input.action === "add") {
            if (before + input.amount > PostgresBigIntMax) {
              return { ok: false, reason: "overflow" };
            }
            after = before + input.amount;
            await services.db.economy.credit(
              input.guildId,
              input.targetId,
              input.amount,
              {
                trackEarned: false,
                ledger: {
                  type: "admin_adjust",
                  description: reason,
                },
              },
            );
          } else if (input.action === "remove") {
            if (before < input.amount) {
              return { ok: false, reason: "insufficient_funds" };
            }
            after = before - input.amount;
            const removed = await services.db.economy.debit(
              input.guildId,
              input.targetId,
              input.amount,
              {
                trackSpent: false,
                ledger: {
                  type: "admin_adjust",
                  description: reason,
                },
              },
            );
            if (!removed) {
              return { ok: false, reason: "insufficient_funds" };
            }
          } else {
            if (input.amount > before) {
              await services.db.economy.credit(
                input.guildId,
                input.targetId,
                input.amount - before,
                {
                  trackEarned: false,
                  ledger: {
                    type: "admin_adjust",
                    description: reason,
                  },
                },
              );
            } else if (input.amount < before) {
              const removed = await services.db.economy.debit(
                input.guildId,
                input.targetId,
                before - input.amount,
                {
                  trackSpent: false,
                  ledger: {
                    type: "admin_adjust",
                    description: reason,
                  },
                },
              );
              if (!removed) {
                return { ok: false, reason: "insufficient_funds" };
              }
            }
            after = input.amount;
          }

          const record: AdjustAuditRecord = {
            operationId: input.operationId,
            guildId: input.guildId,
            targetId: input.targetId,
            adminId: input.adminId,
            action: input.action,
            amount: input.amount.toString(),
            reason,
            balanceBefore: before.toString(),
            balanceAfter: after.toString(),
            createdAt: (input.now ?? new Date()).toISOString(),
          };
          await store.set(key, record);

          return {
            ok: true,
            replayed: false,
            balanceBefore: before,
            balanceAfter: after,
            record,
          };
        },
      ),
  );
}
