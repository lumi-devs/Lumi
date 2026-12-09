import {
  type EconomyGuard,
  isSnowflake,
  type ScopedDataStore,
} from "@lumi/module-kit";
import { z } from "zod";
import { EconomyConfigKey, GlobalShopKey } from "./constants.js";

const SnowflakeSchema = z
  .string()
  .refine(isSnowflake, "Expected a Discord snowflake ID.");

const ShopItemBase = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().default(""),
  price: z.coerce.number().int().min(1),
  durationDays: z.coerce.number().int().min(0).default(0),
  stock: z.coerce.number().int().min(0).nullable().default(null),
  perUserLimit: z.coerce.number().int().min(0).default(0),
  salePrice: z.coerce.number().int().min(1).nullable().default(null),
  saleEndsAt: z.coerce.number().int().min(0).nullable().default(null),
});

export const ShopRoleItemSchema = ShopItemBase.extend({
  type: z.literal("role"),
  roleId: SnowflakeSchema,
});

export const ShopPerkItemSchema = ShopItemBase.extend({
  type: z.literal("perk"),
  perkKey: z.string().min(1),
  quantity: z.coerce.number().int().min(1).default(1),
});

export const ShopItemSchema = z.discriminatedUnion("type", [
  ShopRoleItemSchema,
  ShopPerkItemSchema,
]);

export type ShopRoleItem = z.infer<typeof ShopRoleItemSchema>;
export type ShopPerkItem = z.infer<typeof ShopPerkItemSchema>;
export type ShopItem = z.infer<typeof ShopItemSchema>;

export interface ShopListing {
  item: ShopItem;
  source: "guild" | "global";
}

export function effectivePrice(
  item: Pick<ShopItem, "price" | "salePrice" | "saleEndsAt">,
  now = Date.now(),
): number {
  if (item.salePrice === null) return item.price;
  if (item.saleEndsAt !== null && item.saleEndsAt <= now) return item.price;
  return item.salePrice;
}

export function onSale(
  item: Pick<ShopItem, "price" | "salePrice" | "saleEndsAt">,
  now = Date.now(),
): boolean {
  return effectivePrice(item, now) < item.price;
}

export const EconomyConfigSchema = z.object({
  currencyName: z.string().default("Credits"),
  currencySymbol: z.string().default("💰"),
  startingBalance: z.coerce.number().int().min(0).default(0),
  dailyAmount: z.coerce.number().int().min(0).default(100),
  dailyRoleBonuses: z
    .record(SnowflakeSchema, z.coerce.number().int().min(0))
    .default({}),
  dailyBonusCap: z.coerce.number().int().min(0).default(0),
  weeklyAmount: z.coerce.number().int().min(0).default(500),
  taxRate: z.coerce.number().min(0).max(1).default(0),
  bankMin: z.coerce.number().int().min(1).default(1),
  bankMax: z.coerce.number().int().min(0).default(0),
  bankDailyCap: z.coerce.number().int().min(0).default(0),
  transferMin: z.coerce.number().int().min(1).default(1),
  transferMax: z.coerce.number().int().min(0).default(0),
  transferDailyCap: z.coerce.number().int().min(0).default(0),
  workCooldown: z.coerce.number().int().min(60).default(3600),
  workMinPay: z.coerce.number().int().min(1).default(50),
  workMaxPay: z.coerce.number().int().min(1).default(200),
  lotteryEnabled: z.boolean().default(false),
  lotteryTicketPrice: z.coerce.number().int().min(1).default(100),
  lotteryMaxTickets: z.coerce.number().int().min(1).default(1000),
  lotteryMaxTicketsPerUser: z.coerce.number().int().min(0).default(10),
  lotteryHouseEdge: z.coerce.number().min(0).max(0.9).default(0.1),
  lotteryDrawHours: z.coerce.number().int().min(1).max(720).default(24),
  shopItems: z.array(ShopItemSchema).default([]),
});

export type EconomyConfig = z.infer<typeof EconomyConfigSchema>;

export function bankGuard(config: EconomyConfig): EconomyGuard {
  return {
    min: BigInt(config.bankMin),
    max: config.bankMax > 0 ? BigInt(config.bankMax) : undefined,
    dailyCap: config.bankDailyCap > 0 ? BigInt(config.bankDailyCap) : undefined,
  };
}

export function transferGuard(
  config: EconomyConfig,
  fee: bigint,
): EconomyGuard {
  const cap = config.transferMax > 0 ? BigInt(config.transferMax) : undefined;
  return {
    min: BigInt(config.transferMin),
    max: cap,
    transferCap: cap,
    dailyCap:
      config.transferDailyCap > 0 ? BigInt(config.transferDailyCap) : undefined,
    fee,
  };
}

/**
 * Percentage transfer tax in basis points, rounded half-up to the nearest
 * whole unit. The tax is burned by the transfer helper (debited from the
 * sender, never credited to the recipient). A rate of 1 (100%) can consume the
 * whole transfer, so the fee is clamped to the amount.
 */
export function transferFee(amount: bigint, taxRate: number): bigint {
  if (amount <= 0n || !Number.isFinite(taxRate) || taxRate <= 0) return 0n;
  const basisPoints = BigInt(Math.round(Math.min(1, taxRate) * 10_000));
  if (basisPoints <= 0n) return 0n;
  const fee = (amount * basisPoints + 5_000n) / 10_000n;
  return fee > amount ? amount : fee;
}

interface ConfigServices {
  config: {
    get(guildId: string, key: string): Promise<unknown>;
    set(guildId: string, key: string, value: unknown): Promise<void>;
  };
  moduleConfig: {
    read(guildId: string, moduleName: string, key?: string): Promise<unknown>;
  };
  observability?: {
    logger?: {
      warn?: (message: string, meta?: unknown) => void;
    };
  };
}

interface ShopDataServices {
  data: Pick<ScopedDataStore, "global">;
  observability?: ConfigServices["observability"];
}

export async function getEconomyConfig(
  services: ConfigServices,
  guildId: string,
): Promise<EconomyConfig> {
  const stored = await services.moduleConfig.read(guildId, EconomyConfigKey);
  const parsed = EconomyConfigSchema.safeParse(stored ?? {});
  if (parsed.success) return parsed.data;

  services.observability?.logger?.warn?.(
    "[economy] invalid configuration, using defaults",
    { guildId, issues: parsed.error.issues },
  );
  return EconomyConfigSchema.parse({});
}

export async function saveEconomyConfig(
  services: ConfigServices,
  guildId: string,
  config: EconomyConfig,
): Promise<void> {
  await services.config.set(
    guildId,
    EconomyConfigKey,
    EconomyConfigSchema.parse(config),
  );
}

export async function getGlobalShopItems(
  services: ShopDataServices,
): Promise<ShopPerkItem[]> {
  const stored = await services.data.global().get<unknown>(GlobalShopKey);
  if (stored === null) return [];
  const parsed = z.array(ShopPerkItemSchema).safeParse(stored);
  if (parsed.success) return parsed.data;

  services.observability?.logger?.warn?.(
    "[economy] invalid global shop, ignoring it",
    { issues: parsed.error.issues },
  );
  return [];
}

export async function saveGlobalShopItems(
  services: ShopDataServices,
  items: readonly ShopPerkItem[],
): Promise<void> {
  const parsed = z.array(ShopPerkItemSchema).parse(items);
  await services.data.global().set(GlobalShopKey, parsed);
}

export async function getShopListings(
  services: ConfigServices & ShopDataServices,
  guildId: string,
): Promise<{ config: EconomyConfig; listings: ShopListing[] }> {
  const config = await getEconomyConfig(services, guildId);
  const globalItems = await getGlobalShopItems(services);
  const taken = new Set(config.shopItems.map((item) => item.id));
  const listings: ShopListing[] = config.shopItems.map((item) => ({
    item,
    source: "guild",
  }));
  for (const item of globalItems) {
    if (taken.has(item.id)) continue;
    taken.add(item.id);
    listings.push({ item, source: "global" });
  }
  return { config, listings };
}

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 40) || "item"
  );
}

export function shopItemId(
  items: readonly ShopItem[],
  name: string,
): string {
  const base = slugify(name);
  const taken = new Set(items.map((item) => item.id));
  let candidate = base;
  let suffix = 2;
  while (taken.has(candidate)) {
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
  return candidate;
}

export interface ShopItemDraft {
  type: ShopItem["type"];
  name: string;
  description: string;
  price: number;
  durationDays: number;
  stock: number | null;
  perUserLimit: number;
  salePrice: number | null;
  saleEndsAt: number | null;
  roleId?: string;
  perkKey?: string;
  quantity?: number;
}

export type ShopItemPatch = Partial<Omit<ShopItemDraft, "type">>;

export function createShopItem(
  items: readonly ShopItem[],
  draft: ShopItemDraft,
): ShopItem {
  const base = {
    id: shopItemId(items, draft.name),
    name: draft.name,
    description: draft.description,
    price: draft.price,
    durationDays: draft.durationDays,
    stock: draft.stock,
    perUserLimit: draft.perUserLimit,
    salePrice: draft.salePrice,
    saleEndsAt: draft.saleEndsAt,
  };
  if (draft.type === "role") {
    return ShopRoleItemSchema.parse({
      ...base,
      type: "role",
      roleId: draft.roleId,
    });
  }
  return ShopPerkItemSchema.parse({
    ...base,
    type: "perk",
    perkKey: draft.perkKey,
    quantity: draft.quantity ?? 1,
  });
}

export function updateShopItem(
  items: readonly ShopItem[],
  id: string,
  patch: ShopItemPatch,
): ShopItem[] {
  return items.map((item) => {
    if (item.id !== id) return item;
    const next = {
      ...item,
      ...Object.fromEntries(
        Object.entries(patch).filter(([, value]) => value !== undefined),
      ),
    };
    return ShopItemSchema.parse(next);
  });
}

export function removeShopItem(
  items: readonly ShopItem[],
  id: string,
): { items: ShopItem[]; removed: ShopItem | null } {
  const removed = items.find((item) => item.id === id) ?? null;
  return {
    items: items.filter((item) => item.id !== id),
    removed,
  };
}
