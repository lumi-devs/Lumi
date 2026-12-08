import type {
  ModuleServices,
  ShopPerkPurchase,
} from "@lumi/module-kit";

const ExemptPrefix = "shop:exempt:";

interface Exemption {
  expiresAt: number | null;
}

function key(userId: string): string {
  return `${ExemptPrefix}${userId}`;
}

export async function isShopExempt(
  services: ModuleServices,
  guildId: string,
  userId: string,
): Promise<boolean> {
  const record = await services.data
    .guild(guildId)
    .get<Exemption>(key(userId));
  if (!record) return false;
  return record.expiresAt === null || record.expiresAt > Date.now();
}

export function registerAutomodExemption(
  services: ModuleServices,
): (() => void)[] {
  if (!services.shop) return [];
  return [
    services.shop.register({
      key: "automod.exemption",
      name: "Automod Exemption",
      description:
        "Your messages skip automod filters and punishments for a while.",
      defaultPrice: 1500,
      defaultDurationDays: 3,
      async grant(purchase: ShopPerkPurchase) {
        await services.data
          .guild(purchase.guildId)
          .set<Exemption>(key(purchase.userId), {
            expiresAt: purchase.expiresAt,
          });
        return { ok: true as const, detail: "Automod will skip your messages." };
      },
      async revoke(purchase: ShopPerkPurchase) {
        await services.data
          .guild(purchase.guildId)
          .delete(key(purchase.userId));
      },
    }),
  ];
}
