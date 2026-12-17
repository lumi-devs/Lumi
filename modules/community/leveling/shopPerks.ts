import type {
  ModuleServices,
  ShopPerkDefinition,
  ShopPerkPurchase,
} from "@lumi/module-kit";

export const BoostKey = "shop:xp-boost";

interface BoostStack {
  multiplier: number;
  expiresAt: number | null;
}

interface BoostState {
  stacks: Record<string, BoostStack>;
}

const Boosts: readonly {
  key: string;
  name: string;
  description: string;
  multiplier: number;
  price: number;
  days: number;
}[] = [
  {
    key: "leveling.xp_boost_2x",
    name: "2x XP Boost",
    description: "Double XP from messages and voice for a while.",
    multiplier: 2,
    price: 500,
    days: 7,
  },
  {
    key: "leveling.xp_boost_3x",
    name: "3x XP Boost",
    description: "Triple XP from messages and voice for a while.",
    multiplier: 3,
    price: 1200,
    days: 7,
  },
  {
    key: "leveling.xp_boost_5x",
    name: "5x XP Boost",
    description: "Five times the XP from messages and voice for a while.",
    multiplier: 5,
    price: 3000,
    days: 3,
  },
];

async function readState(
  services: ModuleServices,
  guildId: string,
  userId: string,
): Promise<BoostState> {
  return (
    (await services.data
      .member(guildId, userId)
      .get<BoostState>(BoostKey)) ?? { stacks: {} }
  );
}

async function writeState(
  services: ModuleServices,
  guildId: string,
  userId: string,
  state: BoostState,
): Promise<void> {
  if (Object.keys(state.stacks).length === 0) {
    await services.data.member(guildId, userId).delete(BoostKey);
    return;
  }
  await services.data.member(guildId, userId).set(BoostKey, state);
}

export async function xpBoostMultiplier(
  services: ModuleServices,
  guildId: string,
  userId: string,
): Promise<number> {
  const state = await readState(services, guildId, userId);
  const now = Date.now();
  let best = 1;
  for (const stack of Object.values(state.stacks)) {
    if (stack.expiresAt !== null && stack.expiresAt <= now) continue;
    best = Math.max(best, stack.multiplier);
  }
  return best;
}

function boostHandler(
  services: ModuleServices,
  multiplier: number,
): Pick<ShopPerkDefinition, "grant" | "revoke"> {
  return {
    async grant(purchase: ShopPerkPurchase) {
      const store = services.data.member(purchase.guildId, purchase.userId);
      await store.withLock(BoostKey, async () => {
        const state = await readState(
          services,
          purchase.guildId,
          purchase.userId,
        );
        state.stacks[purchase.purchaseId] = {
          multiplier,
          expiresAt: purchase.expiresAt,
        };
        await writeState(services, purchase.guildId, purchase.userId, state);
      });
      return {
        ok: true as const,
        detail: `${multiplier}x XP active.`,
      };
    },
    async revoke(purchase: ShopPerkPurchase) {
      const store = services.data.member(purchase.guildId, purchase.userId);
      await store.withLock(BoostKey, async () => {
        const state = await readState(
          services,
          purchase.guildId,
          purchase.userId,
        );
        delete state.stacks[purchase.purchaseId];
        await writeState(services, purchase.guildId, purchase.userId, state);
      });
    },
  };
}

export function registerXpBoosts(services: ModuleServices): (() => void)[] {
  const shop = services.shop;
  if (!shop) return [];
  return Boosts.map((boost) =>
    shop.register({
      key: boost.key,
      name: boost.name,
      description: boost.description,
      defaultPrice: boost.price,
      defaultDurationDays: boost.days,
      ...boostHandler(services, boost.multiplier),
    }),
  );
}
