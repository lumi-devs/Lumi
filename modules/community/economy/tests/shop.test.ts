import { createMockModuleServices } from "@lumi/module-kit/testing";
import { describe, expect, it, vi } from "vitest";
import { EconomyConfigSchema } from "../config.js";
import { purchaseShopRole, type ShopRoleItem } from "../purchase.js";

const item: ShopRoleItem = {
  id: "vip",
  name: "VIP",
  price: 100,
  roleId: "role-1",
};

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

  it("requires a role id on role items", () => {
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
        shopItems: [{ ...base, roleId: "role-1" }],
      }).success,
    ).toBe(true);
  });
});

describe("shop purchase", () => {
  it("debits once and grants the role", async () => {
    const { guild } = fakeGuild();
    const { services, helpers } = economyServices();

    const result = await purchaseShopRole(
      services,
      guild as never,
      "user-1",
      item,
      0n,
    );

    expect(result).toEqual({ ok: true, balance: 0n });
    expect(helpers.debit).toHaveBeenCalledTimes(1);
    expect(helpers.getOrCreate).toHaveBeenCalledWith("guild-1", "user-1", 0n);
    expect(helpers.refund).not.toHaveBeenCalled();
  });

  it("does not charge twice when the member already owns the role", async () => {
    const { guild, add } = fakeGuild();
    const { services, helpers } = economyServices();

    await purchaseShopRole(services, guild as never, "user-1", item, 0n);
    const second = await purchaseShopRole(
      services,
      guild as never,
      "user-1",
      item,
      0n,
    );

    expect(second).toEqual({ ok: false, reason: "already_owned" });
    expect(helpers.debit).toHaveBeenCalledTimes(1);
    expect(add).toHaveBeenCalledTimes(1);
  });

  it("refunds when the role cannot be granted", async () => {
    const { guild } = fakeGuild({ failAdd: true });
    const { services, helpers } = economyServices();

    const result = await purchaseShopRole(
      services,
      guild as never,
      "user-1",
      item,
      0n,
    );

    expect(result).toEqual({ ok: false, reason: "delivery_failed" });
    expect(helpers.refund).toHaveBeenCalledTimes(1);
  });

  it("keeps the purchase retriable when the refund also fails", async () => {
    const failing = fakeGuild({ failAdd: true });
    const { services, helpers } = economyServices({
      refund: vi.fn(async () => {
        throw new Error("db down");
      }),
    });

    const first = await purchaseShopRole(
      services,
      failing.guild as never,
      "user-1",
      item,
      0n,
    );
    expect(first).toEqual({ ok: false, reason: "refund_failed" });

    failing.member.roles.add.mockImplementation(async (roleId: string) => {
      failing.owned.add(roleId);
    });
    const retry = await purchaseShopRole(
      services,
      failing.guild as never,
      "user-1",
      item,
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

    const result = await purchaseShopRole(
      services,
      guild as never,
      "user-1",
      item,
      0n,
    );

    expect(result).toEqual({ ok: false, reason: "insufficient_funds" });
    expect(helpers.refund).not.toHaveBeenCalled();
  });
});
