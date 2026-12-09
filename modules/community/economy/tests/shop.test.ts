import type { ShopPerkPurchase } from "@lumi/module-kit";
import { createMockModuleServices } from "@lumi/module-kit/testing";
import { describe, expect, it, vi } from "vitest";
import {
  EconomyConfigSchema,
  type ShopListing,
  type ShopPerkItem,
  type ShopRoleItem,
} from "../config.js";
import {
  purchaseCountKey,
  purchaseShopItem,
  stockKey,
} from "../purchase.js";

function roleItem(overrides: Partial<ShopRoleItem> = {}): ShopRoleItem {
  return {
    id: "vip",
    name: "VIP",
    description: "",
    price: 100,
    type: "role",
    roleId: "role-1",
    durationDays: 0,
    stock: null,
    perUserLimit: 0,
    salePrice: null,
    saleEndsAt: null,
    ...overrides,
  };
}

function perkItem(overrides: Partial<ShopPerkItem> = {}): ShopPerkItem {
  return {
    id: "boost",
    name: "XP Boost",
    description: "",
    price: 50,
    type: "perk",
    perkKey: "leveling.xp_boost_2x",
    quantity: 1,
    durationDays: 7,
    stock: null,
    perUserLimit: 0,
    salePrice: null,
    saleEndsAt: null,
    ...overrides,
  };
}

function listing(item: ShopRoleItem | ShopPerkItem): ShopListing {
  return { item, source: "guild" };
}

interface FakeGuildOptions {
  owned?: readonly string[];
  failAdd?: boolean;
}

function fakeGuild(options: FakeGuildOptions = {}) {
  const owned = new Set(options.owned ?? []);
  const role = { id: "role-1", managed: false, position: 1 };
  const add = vi.fn(async (roleId: string) => {
    if (options.failAdd) throw new Error("missing permissions");
    owned.add(roleId);
  });
  const member = {
    id: "user-1",
    user: { bot: false },
    roles: {
      highest: { position: 1 },
      cache: { has: (roleId: string) => owned.has(roleId) },
      add,
    },
  };
  const me = {
    id: "bot-1",
    permissions: { has: () => true },
    roles: { highest: { position: 100, comparePositionTo: () => 1 } },
  };
  const fetch = vi.fn(async () => member);
  const guild = {
    id: "guild-1",
    ownerId: "owner-1",
    roles: { cache: new Map([["role-1", role]]), fetch: async () => role },
    members: {
      me,
      fetch,
      cache: new Map([["user-1", member]]),
    },
  };
  return { guild, owned, add, member };
}

function economyServices(overrides: Record<string, unknown> = {}) {
  const helpers = {
    debit: vi.fn(async () => true),
    refund: vi.fn(async () => undefined),
    getOrCreate: vi.fn(async () => ({ balance: 100n })),
    getBalance: vi.fn(async () => ({ balance: 0n })),
    ...overrides,
  };
  const services = createMockModuleServices({
    moduleName: "economy",
    db: { economy: helpers as never },
  });
  return { services, helpers };
}

describe("shop item validation", () => {
  it("rejects item types the shop cannot deliver", () => {
    const base = {
      id: "vip",
      name: "VIP",
      description: "",
      price: 100,
    };
    expect(
      EconomyConfigSchema.safeParse({
        shopItems: [{ ...base, type: "item" }],
      }).success,
    ).toBe(false);
    expect(
      EconomyConfigSchema.safeParse({
        shopItems: [{ ...base, type: "custom", customData: {} }],
      }).success,
    ).toBe(false);
  });

  it("requires a role id on role items and a perk key on perk items", () => {
    const base = {
      id: "vip",
      name: "VIP",
      description: "",
      price: 100,
      type: "role",
    };
    expect(
      EconomyConfigSchema.safeParse({ shopItems: [{ ...base }] }).success,
    ).toBe(false);
    expect(
      EconomyConfigSchema.safeParse({
        shopItems: [{ ...base, roleId: "100000000000000001" }],
      }).success,
    ).toBe(true);
    expect(
      EconomyConfigSchema.safeParse({
        shopItems: [{ ...base, type: "perk" }],
      }).success,
    ).toBe(false);
    expect(
      EconomyConfigSchema.safeParse({
        shopItems: [{ ...base, type: "perk", perkKey: "leveling.xp_boost_2x" }],
      }).success,
    ).toBe(true);
  });
});

describe("shop purchase", () => {
  it("debits once and grants the role", async () => {
    const { guild } = fakeGuild();
    const { services, helpers } = economyServices();

    const result = await purchaseShopItem(
      services,
      guild as never,
      "user-1",
      listing(roleItem()),
      0n,
    );

    expect(result).toMatchObject({ ok: true, balance: 0n, expiresAt: null });
    expect(helpers.debit).toHaveBeenCalledTimes(1);
    expect(helpers.getOrCreate).toHaveBeenCalledWith("guild-1", "user-1", 0n);
    expect(helpers.refund).not.toHaveBeenCalled();
  });

  it("does not charge twice when the member already owns the role", async () => {
    const { guild, add } = fakeGuild();
    const { services, helpers } = economyServices();

    await purchaseShopItem(
      services,
      guild as never,
      "user-1",
      listing(roleItem()),
      0n,
    );
    const second = await purchaseShopItem(
      services,
      guild as never,
      "user-1",
      listing(roleItem()),
      0n,
    );

    expect(second).toEqual({ ok: false, reason: "already_owned" });
    expect(helpers.debit).toHaveBeenCalledTimes(1);
    expect(add).toHaveBeenCalledTimes(1);
  });

  it("refunds when the role cannot be granted", async () => {
    const { guild } = fakeGuild({ failAdd: true });
    const { services, helpers } = economyServices();

    const result = await purchaseShopItem(
      services,
      guild as never,
      "user-1",
      listing(roleItem()),
      0n,
    );

    expect(result).toMatchObject({ ok: false, reason: "delivery_failed" });
    expect(helpers.refund).toHaveBeenCalledTimes(1);
  });

  it("keeps the purchase retriable when the refund also fails", async () => {
    const failing = fakeGuild({ failAdd: true });
    const { services, helpers } = economyServices({
      refund: vi.fn(async () => {
        throw new Error("db down");
      }),
    });

    const first = await purchaseShopItem(
      services,
      failing.guild as never,
      "user-1",
      listing(roleItem()),
      0n,
    );
    expect(first).toEqual({ ok: false, reason: "refund_failed" });

    failing.add.mockImplementation(async (roleId: string) => {
      failing.owned.add(roleId);
    });
    const retry = await purchaseShopItem(
      services,
      failing.guild as never,
      "user-1",
      listing(roleItem()),
      0n,
    );

    expect(retry.ok).toBe(true);
    expect(helpers.debit).toHaveBeenCalledTimes(1);
    expect(helpers.refund).toHaveBeenCalledTimes(1);
  });

  it("does not charge when the wallet is short", async () => {
    const { guild } = fakeGuild();
    const { services, helpers } = economyServices({
      debit: vi.fn(async () => false),
    });

    const result = await purchaseShopItem(
      services,
      guild as never,
      "user-1",
      listing(roleItem()),
      0n,
    );

    expect(result).toEqual({ ok: false, reason: "insufficient_funds" });
    expect(helpers.refund).not.toHaveBeenCalled();
  });

  it("charges the sale price instead of the normal price", async () => {
    const { guild } = fakeGuild();
    const { services, helpers } = economyServices();

    await purchaseShopItem(
      services,
      guild as never,
      "user-1",
      listing(roleItem({ salePrice: 40, saleEndsAt: Date.now() + 60_000 })),
      0n,
    );

    expect(helpers.debit).toHaveBeenCalledWith(
      "guild-1",
      "user-1",
      40n,
      expect.anything(),
    );
  });

  it("uses the normal price after the sale ends", async () => {
    const { guild } = fakeGuild();
    const { services, helpers } = economyServices();

    await purchaseShopItem(
      services,
      guild as never,
      "user-1",
      listing(roleItem({ salePrice: 40, saleEndsAt: Date.now() - 1 })),
      0n,
    );

    expect(helpers.debit).toHaveBeenCalledWith(
      "guild-1",
      "user-1",
      100n,
      expect.anything(),
    );
  });

  it("refuses to sell when stock is gone", async () => {
    const { guild } = fakeGuild();
    const { services, helpers } = economyServices();
    await services.data
      .guild("guild-1")
      .incrBounded(stockKey("vip"), 1, { max: 1 });

    const result = await purchaseShopItem(
      services,
      guild as never,
      "user-1",
      listing(roleItem({ stock: 1 })),
      0n,
    );

    expect(result).toEqual({ ok: false, reason: "out_of_stock" });
    expect(helpers.debit).not.toHaveBeenCalled();
  });

  it("refuses to sell past the per-user limit", async () => {
    const { guild } = fakeGuild();
    const { services, helpers } = economyServices();
    await services.data
      .guild("guild-1")
      .incr(purchaseCountKey("user-1", "vip"), 1);

    const result = await purchaseShopItem(
      services,
      guild as never,
      "user-1",
      listing(roleItem({ perUserLimit: 1 })),
      0n,
    );

    expect(result).toEqual({ ok: false, reason: "limit_reached" });
    expect(helpers.debit).not.toHaveBeenCalled();
  });

  it("records a lease for a timed role", async () => {
    const { guild } = fakeGuild();
    const { services } = economyServices();

    const result = await purchaseShopItem(
      services,
      guild as never,
      "user-1",
      listing(roleItem({ durationDays: 7 })),
      0n,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.expiresAt).toBeGreaterThan(Date.now());
    const lease = await services.data
      .guild("guild-1")
      .get<{ roleId: string; expiresAt: number }>("lease:user-1:role-1");
    expect(lease?.roleId).toBe("role-1");
  });

  it("delivers a perk and records the purchase", async () => {
    const { services, helpers } = economyServices();
    const grant = vi.fn(async (_purchase: ShopPerkPurchase) => ({
      ok: true as const,
    }));
    const revoke = vi.fn(async () => undefined);
    services.shop?.register({
      key: "leveling.xp_boost_2x",
      name: "2x XP",
      description: "Double XP",
      grant,
      revoke,
    });

    const result = await purchaseShopItem(
      services,
      { id: "guild-1" } as never,
      "user-1",
      listing(perkItem()),
      0n,
    );

    expect(result.ok).toBe(true);
    expect(grant).toHaveBeenCalledWith(
      expect.objectContaining({
        guildId: "guild-1",
        userId: "user-1",
        quantity: 1,
        expiresAt: expect.any(Number),
      }),
    );
    expect(helpers.refund).not.toHaveBeenCalled();
    const record = await services.data
      .guild("guild-1")
      .get<{ perkKey: string }>(`perk:user-1:${grant.mock.calls[0]?.[0]?.purchaseId}`);
    expect(record?.perkKey).toBe("leveling.xp_boost_2x");
  });

  it("refunds when the perk cannot be delivered", async () => {
    const { services, helpers } = economyServices();
    services.shop?.register({
      key: "leveling.xp_boost_2x",
      name: "2x XP",
      description: "Double XP",
      grant: async () => ({ ok: false as const, detail: "Leveling is off." }),
    });

    const result = await purchaseShopItem(
      services,
      { id: "guild-1" } as never,
      "user-1",
      listing(perkItem()),
      0n,
    );

    expect(result).toMatchObject({ ok: false, reason: "delivery_failed" });
    expect(helpers.refund).toHaveBeenCalledTimes(1);
  });

  it("refuses a perk whose module is not loaded", async () => {
    const { services, helpers } = economyServices();

    const result = await purchaseShopItem(
      services,
      { id: "guild-1" } as never,
      "user-1",
      listing(perkItem()),
      0n,
    );

    expect(result).toEqual({ ok: false, reason: "perk_unavailable" });
    expect(helpers.debit).not.toHaveBeenCalled();
  });
});
