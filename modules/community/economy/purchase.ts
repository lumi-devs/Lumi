import { randomUUID } from "node:crypto";
import {
  canManageMember,
  type ModuleServices,
  resolveManageableRole,
  withKeyLock,
} from "@lumi/module-kit";
import type { Guild } from "discord.js";

export interface ShopRoleItem {
  id: string;
  name: string;
  price: number;
  roleId: string;
}

export type PurchaseFailure =
  | "role_missing"
  | "unmanageable"
  | "already_owned"
  | "insufficient_funds"
  | "delivery_failed"
  | "refund_failed";

export type PurchaseResult =
  | { ok: true; balance: bigint }
  | { ok: false; reason: PurchaseFailure; detail?: string };

interface PendingPurchase {
  nonce: string;
  itemId: string;
  roleId: string;
  price: string;
  createdAt: number;
}

const PendingTtlMs = 15 * 60_000;
const PurchaseLockTtlMs = 20_000;

function pendingKey(itemId: string): string {
  return `shop-pending:${itemId}`;
}

function pendingStore(services: ModuleServices, guildId: string, userId: string) {
  if (!services.data) {
    throw new Error("Economy shop requires module data storage.");
  }
  return services.data.member(guildId, userId);
}

export async function purchaseShopRole(
  services: ModuleServices,
  guild: Guild,
  userId: string,
  item: ShopRoleItem,
  startingBalance: bigint,
): Promise<PurchaseResult> {
  const resolved = await resolveManageableRole(guild, item.roleId);
  if (!resolved.ok) {
    return {
      ok: false,
      reason: resolved.role ? "unmanageable" : "role_missing",
      detail: resolved.reason,
    };
  }

  const cached = await guild.members.fetch(userId).catch(() => null);
  if (!cached) {
    return {
      ok: false,
      reason: "unmanageable",
      detail: "Could not resolve your server member record.",
    };
  }
  const manage = canManageMember(guild, cached);
  if (!manage.ok) {
    return { ok: false, reason: "unmanageable", detail: manage.reason };
  }

  return withKeyLock(
    services,
    `economy:buy:${guild.id}:${userId}`,
    async (): Promise<PurchaseResult> => {
      const member = await guild.members
        .fetch({ user: userId, force: true })
        .catch(() => null);
      if (!member) {
        return { ok: false, reason: "unmanageable", detail: "Member gone." };
      }
      if (member.roles.cache.has(item.roleId)) {
        return { ok: false, reason: "already_owned" };
      }

      const ledger = pendingStore(services, guild.id, userId);
      const key = pendingKey(item.id);
      const pending = await ledger.get<PendingPurchase>(key);
      const price = BigInt(item.price);

      if (
        pending &&
        (pending.roleId !== item.roleId || pending.price !== price.toString())
      ) {
        try {
          await services.db.economy.refund(
            guild.id,
            userId,
            BigInt(pending.price),
            {
              type: "shop_refund",
              description: "Refunded superseded shop purchase",
            },
          );
        } catch (refundError) {
          services.observability.logger.error(
            "[economy] stale shop purchase refund failed",
            { error: refundError, guildId: guild.id, userId, itemId: item.id },
          );
          return { ok: false, reason: "refund_failed" };
        }
        await ledger.delete(key);
        return {
          ok: false,
          reason: "delivery_failed",
          detail: "The shop item changed; the earlier charge was refunded.",
        };
      }

      let charged = pending !== null;

      if (!pending) {
        const nonce = `${Date.now()}-${randomUUID()}`;
        await ledger.set<PendingPurchase>(
          key,
          {
            nonce,
            itemId: item.id,
            roleId: item.roleId,
            price: price.toString(),
            createdAt: Date.now(),
          },
          { ttlMs: PendingTtlMs },
        );
        await services.db.economy.getOrCreate(
          guild.id,
          userId,
          startingBalance,
        );
        let debited: boolean;
        try {
          debited = await services.db.economy.debit(
            guild.id,
            userId,
            price,
            {
              trackSpent: true,
              ledger: {
                type: "shop_purchase",
                description: `Bought ${item.name}`,
              },
            },
          );
        } catch (error) {
          await ledger.delete(key);
          throw error;
        }
        if (!debited) {
          await ledger.delete(key);
          return { ok: false, reason: "insufficient_funds" };
        }
        charged = true;
      }

      try {
        await member.roles.add(item.roleId, "Shop purchase");
      } catch (error) {
        services.observability.logger.error(
          "[economy] shop delivery failed",
          { error, guildId: guild.id, userId, roleId: item.roleId },
        );
        if (!charged) return { ok: false, reason: "delivery_failed" };
        try {
          await services.db.economy.refund(guild.id, userId, price, {
            type: "shop_refund",
            description: "Refunded failed shop purchase",
          });
        } catch (refundError) {
          services.observability.logger.error(
            "[economy] shop refund failed; purchase stays retriable",
            { error: refundError, guildId: guild.id, userId, itemId: item.id },
          );
          return { ok: false, reason: "refund_failed" };
        }
        await ledger.delete(key);
        return { ok: false, reason: "delivery_failed" };
      }

      await ledger.delete(key);
      const balance =
        (await services.db.economy.getBalance(guild.id, userId))
          ?.balance ?? 0n;
      return { ok: true, balance };
    },
    { lockTtlMs: PurchaseLockTtlMs },
  );
}
