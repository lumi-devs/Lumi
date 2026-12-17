import { randomUUID } from "node:crypto";
import {
  canManageMember,
  type ModuleServices,
  mapWithConcurrency,
  resolveManageableRole,
  withKeyLock,
} from "@lumi/module-kit";
import type { Guild } from "discord.js";
import {
  effectivePrice,
  type ShopListing,
  type ShopPerkItem,
  type ShopRoleItem,
} from "./config.js";
import { EconomyModuleName } from "./constants.js";

export type PurchaseFailure =
  | "role_missing"
  | "unmanageable"
  | "already_owned"
  | "out_of_stock"
  | "limit_reached"
  | "perk_unavailable"
  | "insufficient_funds"
  | "delivery_failed"
  | "refund_failed";

export type PurchaseResult =
  | { ok: true; balance: bigint; expiresAt: number | null; detail?: string }
  | { ok: false; reason: PurchaseFailure; detail?: string };

interface PendingPurchase {
  nonce: string;
  itemId: string;
  signature: string;
  price: string;
  createdAt: number;
}

interface RoleLease {
  roleId: string;
  userId: string;
  expiresAt: number;
}

interface PerkRecord {
  perkKey: string;
  userId: string;
  purchaseId: string;
  expiresAt: number | null;
  quantity: number;
}

const PendingTtlMs = 15 * 60_000;
const PurchaseLockTtlMs = 20_000;
const DayMs = 24 * 60 * 60 * 1000;

export const LeasePrefix = "lease:";
export const PerkPrefix = "perk:";
export const PurchaseCountPrefix = "shop-count:";

export function pendingKey(itemId: string): string {
  return `shop-pending:${itemId}`;
}

export function purchaseCountUserPrefix(userId: string): string {
  return `${PurchaseCountPrefix}${userId}:`;
}

export function purchaseCountKey(userId: string, itemId: string): string {
  return `${purchaseCountUserPrefix(userId)}${itemId}`;
}

export function leaseUserPrefix(userId: string): string {
  return `${LeasePrefix}${userId}:`;
}

export function leaseKey(userId: string, roleId: string): string {
  return `${leaseUserPrefix(userId)}${roleId}`;
}

export function perkUserPrefix(userId: string): string {
  return `${PerkPrefix}${userId}:`;
}

export function perkRecordKey(userId: string, purchaseId: string): string {
  return `${perkUserPrefix(userId)}${purchaseId}`;
}

export function stockKey(itemId: string): string {
  return `shop-stock:${itemId}`;
}

function guildStore(services: ModuleServices, guildId: string) {
  if (!services.data) {
    throw new Error("Economy shop requires module data storage.");
  }
  return services.data.guild(guildId);
}

function memberStore(services: ModuleServices, guildId: string, userId: string) {
  if (!services.data) {
    throw new Error("Economy shop requires module data storage.");
  }
  return services.data.member(guildId, userId);
}

function stockStore(services: ModuleServices, guildId: string, source: ShopListing["source"]) {
  return source === "global"
    ? services.data.global()
    : services.data.guild(guildId);
}

function signatureOf(listing: ShopListing): string {
  return listing.item.type === "role"
    ? listing.item.roleId
    : listing.item.perkKey;
}

async function releaseStock(
  services: ModuleServices,
  guildId: string,
  item: ShopListing,
): Promise<void> {
  await stockStore(services, guildId, item.source)
    .incrBounded(stockKey(item.item.id), -1, { min: 0 })
    .catch(() => undefined);
}

export async function purchaseShopItem(
  services: ModuleServices,
  guild: Guild,
  userId: string,
  listing: ShopListing,
  startingBalance: bigint,
): Promise<PurchaseResult> {
  const { item } = listing;
  const price = BigInt(effectivePrice(item));
  const timed = item.durationDays > 0;

  if (item.type === "role") {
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
  } else {
    const perk = services.shop?.get(item.perkKey);
    if (!perk) {
      return { ok: false, reason: "perk_unavailable" };
    }
  }

  return withKeyLock(
    services,
    `economy:buy:${guild.id}:${userId}`,
    async (): Promise<PurchaseResult> => {
      const pendingLedger = memberStore(services, guild.id, userId);
      const key = pendingKey(item.id);
      const pending = await pendingLedger.get<PendingPurchase>(key);
      const signature = signatureOf(listing);

      if (
        pending &&
        (pending.signature !== signature || pending.price !== price.toString())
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
        await pendingLedger.delete(key);
        return {
          ok: false,
          reason: "delivery_failed",
          detail: "The shop item changed; the earlier charge was refunded.",
        };
      }

      const store = guildStore(services, guild.id);
      const alreadyCharged = pending !== null;
      const nonce = pending?.nonce ?? randomUUID();
      let reservedStock = false;

      if (item.type === "role") {
        const member = await guild.members
          .fetch({ user: userId, force: true })
          .catch(() => null);
        if (!member) {
          return { ok: false, reason: "unmanageable", detail: "Member gone." };
        }
        if (member.roles.cache.has(item.roleId) && !timed) {
          return { ok: false, reason: "already_owned" };
        }
      }

      if (!alreadyCharged) {
        if (item.perUserLimit > 0) {
          const count =
            (await store.get<number>(purchaseCountKey(userId, item.id))) ?? 0;
          if (count >= item.perUserLimit) {
            return { ok: false, reason: "limit_reached" };
          }
        }

        if (item.stock !== null) {
          const reserved = await stockStore(services, guild.id, listing.source)
            .incrBounded(stockKey(item.id), 1, { max: item.stock });
          if (!reserved.ok) {
            return { ok: false, reason: "out_of_stock" };
          }
          reservedStock = true;
        }

        await pendingLedger.set<PendingPurchase>(
          key,
          {
            nonce,
            itemId: item.id,
            signature,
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
          debited = await services.db.economy.debit(guild.id, userId, price, {
            trackSpent: true,
            ledger: {
              type: "shop_purchase",
              description: `Bought ${item.name}`,
            },
          });
        } catch (error) {
          await pendingLedger.delete(key);
          if (reservedStock) await releaseStock(services, guild.id, listing);
          throw error;
        }
        if (!debited) {
          await pendingLedger.delete(key);
          if (reservedStock) await releaseStock(services, guild.id, listing);
          return { ok: false, reason: "insufficient_funds" };
        }
      }

      const purchaseId = nonce;
      const expiresAt = timed ? Date.now() + item.durationDays * DayMs : null;

      try {
        if (item.type === "role") {
          const member = await guild.members
            .fetch({ user: userId, force: true })
            .catch(() => null);
          if (!member) throw new Error("Member gone.");
          if (!member.roles.cache.has(item.roleId)) {
            await member.roles.add(item.roleId, "Shop purchase");
          }
        } else {
          const perk = services.shop?.get(item.perkKey);
          if (!perk) throw new Error("The perk is no longer available.");
          const granted = await perk.grant({
            guildId: guild.id,
            userId,
            purchaseId,
            expiresAt,
            quantity: item.quantity,
          });
          if (!granted.ok) {
            throw new Error(granted.detail);
          }
        }
      } catch (error) {
        services.observability.logger.error(
          "[economy] shop delivery failed",
          { error, guildId: guild.id, userId, itemId: item.id },
        );
        if (!alreadyCharged) {
          try {
            await services.db.economy.refund(guild.id, userId, price, {
              type: "shop_refund",
              description: "Refunded failed shop purchase",
            });
          } catch (refundError) {
            services.observability.logger.error(
              "[economy] shop refund failed; purchase stays retriable",
              {
                error: refundError,
                guildId: guild.id,
                userId,
                itemId: item.id,
              },
            );
            return { ok: false, reason: "refund_failed" };
          }
          await pendingLedger.delete(key);
          if (reservedStock) await releaseStock(services, guild.id, listing);
        }
        return {
          ok: false,
          reason: "delivery_failed",
          detail: error instanceof Error ? error.message : undefined,
        };
      }

      await pendingLedger.delete(key);
      await store.incr(purchaseCountKey(userId, item.id), 1);

      if (item.type === "role") {
        if (timed) {
          const existing = await store.get<RoleLease>(
            leaseKey(userId, item.roleId),
          );
          const base = Math.max(Date.now(), existing?.expiresAt ?? 0);
          await store.set(leaseKey(userId, item.roleId), {
            roleId: item.roleId,
            userId,
            expiresAt: base + item.durationDays * DayMs,
          } satisfies RoleLease);
        }
      } else {
        await store.set(perkRecordKey(userId, purchaseId), {
          perkKey: item.perkKey,
          userId,
          purchaseId,
          expiresAt,
          quantity: item.quantity,
        } satisfies PerkRecord);
      }

      const balance =
        (await services.db.economy.getBalance(guild.id, userId))?.balance ?? 0n;
      return { ok: true, balance, expiresAt };
    },
    { lockTtlMs: PurchaseLockTtlMs },
  );
}

const LeaseSweepConcurrency = 5;

async function sweepPrefix(
  services: ModuleServices,
  guild: Guild,
  prefix: string,
): Promise<number> {
  const store = services.data.guild(guild.id);
  let handled = 0;
  let after: string | undefined;
  do {
    const page = await store.list<RoleLease | PerkRecord>({
      prefix,
      limit: 100,
      ...(after !== undefined ? { after } : {}),
    });
    const now = Date.now();
    const expired = page.rows.filter(
      (row) => row.value.expiresAt !== null && row.value.expiresAt <= now,
    );
    await mapWithConcurrency(expired, LeaseSweepConcurrency, async (row) => {
      await withKeyLock(
        services,
        `economy:buy:${guild.id}:${row.value.userId}`,
        async () => {
          const current = await store.get<RoleLease | PerkRecord>(row.key);
          if (
            !current ||
            current.expiresAt === null ||
            current.expiresAt > Date.now()
          ) {
            return;
          }
          if ("roleId" in current) {
            const member = await guild.members
              .fetch(current.userId)
              .catch(() => null);
            if (member?.roles.cache.has(current.roleId)) {
              await member.roles
                .remove(current.roleId, "Shop rental expired")
                .catch(() => undefined);
            }
          } else {
            const perk = services.shop?.get(current.perkKey);
            if (!perk) return;
            try {
              await perk.revoke?.({ ...current, guildId: guild.id });
            } catch (error) {
              services.observability.logger.error(
                "[economy] shop perk revoke failed",
                { error, guildId: guild.id, purchaseId: current.purchaseId },
              );
              return;
            }
          }
          await store.delete(row.key);
          handled += 1;
        },
        { lockTtlMs: PurchaseLockTtlMs },
      );
    });
    after = page.hasMore ? page.rows.at(-1)?.id : undefined;
  } while (after !== undefined);
  return handled;
}

export async function sweepShopLeases(
  services: ModuleServices,
  guild: Guild,
): Promise<number> {
  if (!services.modules.isEnabled(guild.id, EconomyModuleName)) return 0;
  const roles = await sweepPrefix(services, guild, LeasePrefix);
  const perks = await sweepPrefix(services, guild, PerkPrefix);
  return roles + perks;
}

export type { ShopPerkItem, ShopRoleItem };
