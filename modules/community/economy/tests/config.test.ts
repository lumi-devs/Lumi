import { createMockModuleServices } from "@lumi/module-kit/testing";
import { describe, expect, it } from "vitest";
import {
  createShopItem,
  EconomyConfigSchema,
  effectivePrice,
  getGlobalShopItems,
  getShopListings,
  onSale,
  removeShopItem,
  type ShopItem,
  type ShopPerkItem,
  saveGlobalShopItems,
  shopItemId,
  updateShopItem,
} from "../config.js";
import { GlobalShopKey } from "../constants.js";

const perk: ShopPerkItem = {
  id: "global:boost",
  name: "2x XP",
  description: "",
  price: 500,
  type: "perk",
  perkKey: "leveling.xp_boost_2x",
  quantity: 1,
  durationDays: 7,
  stock: null,
  perUserLimit: 0,
  salePrice: null,
  saleEndsAt: null,
};

describe("shop pricing", () => {
  it("uses a sale price only while the sale is running", () => {
    const item = { price: 100, salePrice: 40, saleEndsAt: 5_000 };
    expect(effectivePrice(item, 4_000)).toBe(40);
    expect(effectivePrice(item, 5_000)).toBe(100);
  });

  it("treats a sale without an end as running", () => {
    const item = { price: 100, salePrice: 40, saleEndsAt: null };
    expect(effectivePrice(item)).toBe(40);
    expect(onSale(item)).toBe(true);
  });
});

describe("shop item helpers", () => {
  it("creates unique ids from names", () => {
    const first = createShopItem([], {
      type: "role",
      name: "VIP Access",
      description: "",
      price: 100,
      durationDays: 0,
      stock: null,
      perUserLimit: 0,
      salePrice: null,
      saleEndsAt: null,
      roleId: "100000000000000001",
    });
    expect(first.id).toBe("vip-access");
    expect(shopItemId([first], "VIP Access")).toBe("vip-access-2");
  });

  it("creates a perk item with its key", () => {
    const item = createShopItem([], {
      type: "perk",
      name: "2x XP",
      description: "Double",
      price: 500,
      durationDays: 7,
      stock: 5,
      perUserLimit: 1,
      salePrice: 300,
      saleEndsAt: null,
      perkKey: "leveling.xp_boost_2x",
      quantity: 1,
    });
    expect(item.type).toBe("perk");
    if (item.type !== "perk") return;
    expect(item.perkKey).toBe("leveling.xp_boost_2x");
    expect(item.stock).toBe(5);
  });

  it("patches only the requested fields", () => {
    const items: ShopItem[] = [
      {
        id: "vip",
        name: "VIP",
        description: "",
        price: 100,
        type: "role",
        roleId: "100000000000000001",
        durationDays: 0,
        stock: null,
        perUserLimit: 0,
        salePrice: null,
        saleEndsAt: null,
      },
    ];
    const next = updateShopItem(items, "vip", { price: 200, durationDays: 7 });
    expect(next[0]).toMatchObject({ id: "vip", price: 200, durationDays: 7 });
  });

  it("removes an item and reports what was removed", () => {
    const items: ShopItem[] = [
      {
        id: "vip",
        name: "VIP",
        description: "",
        price: 100,
        type: "role",
        roleId: "100000000000000001",
        durationDays: 0,
        stock: null,
        perUserLimit: 0,
        salePrice: null,
        saleEndsAt: null,
      },
    ];
    const result = removeShopItem(items, "vip");
    expect(result.removed?.name).toBe("VIP");
    expect(result.items).toEqual([]);
  });
});

describe("global shop", () => {
  it("round-trips global perk items", async () => {
    const services = createMockModuleServices({ moduleName: "economy" });
    await saveGlobalShopItems(services, [perk]);
    expect(await getGlobalShopItems(services)).toHaveLength(1);
  });

  it("ignores corrupt global data instead of throwing", async () => {
    const services = createMockModuleServices({ moduleName: "economy" });
    await services.data.global().set(GlobalShopKey, [{ nope: true }]);
    expect(await getGlobalShopItems(services)).toEqual([]);
  });

  it("merges guild and global items and lets guild items win id clashes", async () => {
    let stored: unknown = null;
    const services = createMockModuleServices({
      moduleName: "economy",
      moduleConfig: {
        read: async () => stored,
      },
    });
    stored = EconomyConfigSchema.parse({
      shopItems: [
        {
          id: "global:boost",
          name: "Local boost",
          description: "",
          price: 1,
          type: "role",
          roleId: "100000000000000001",
        },
      ],
    });
    await saveGlobalShopItems(services, [perk]);

    const { listings } = await getShopListings(services, "guild-1");
    expect(listings).toHaveLength(1);
    expect(listings[0]?.source).toBe("guild");
    expect(listings[0]?.item.name).toBe("Local boost");
  });
});
