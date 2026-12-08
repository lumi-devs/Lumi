# Economy and shop

The economy module owns currency, rewards, gambling-free rewards, banking, and the shop. Other
modules and add-ons can sell perks through it without importing economy code.

Source: `modules/community/economy/`.

## Module layout

| File | Purpose |
| :--- | :--- |
| `config.ts` | Zod config, shop item schemas, global catalogue, item helpers. |
| `purchase.ts` | Debit, delivery, refund, stock, limits, leases, and the expiry sweep. |
| `commands/shop.ts` | `/shop` and `/buy`, including the confirmation card. |
| `commands/shopAdmin.ts` | `/shop-admin add`, `edit`, `remove`, `list`, `perks`. |
| `tasks.ts` | Five-minute sweep for expired role leases and perk purchases. |
| `capability.ts` | `economy` ledger capability used by add-ons and other modules. |

## Shop items

`ShopItemSchema` is a discriminated union on `type`:

- `role` items carry `roleId`, add the role, and can be permanent or timed.
- `perk` items carry `perkKey` and `quantity`, and are delivered by the module or add-on that owns
  the feature.

Shared fields:

| Field | Meaning |
| :--- | :--- |
| `id` | Stable id used by `/buy`, leases, and stock counters. Generated from the name. |
| `price` | Normal price in server currency. |
| `salePrice` / `saleEndsAt` | Optional discount and its end. An expired sale uses `price`. |
| `durationDays` | `0` is permanent. A timed role is removed by the sweep; a timed perk is revoked. |
| `stock` | `null` is unlimited. The sold counter reserves stock before charging. |
| `perUserLimit` | `0` is unlimited. Counted per guild and member. |

Global items live once for every server and are stored in the economy module's global data under
`shop:global`. Only bot owners can add them, and they must be perks: roles exist inside one server.
Global ids are prefixed with `global:` so a guild item can never shadow them.

Guild items live in the economy module config (`shopItems`). `/shop` merges guild items first, then
global items, and skips a global item if its id is already used.

## Purchase invariants

`purchaseShopItem()` in `purchase.ts` must keep these rules:

1. A confirmation card is mandatory. Nothing is charged from `/buy` directly.
2. Debit and delivery are one operation. If delivery fails, the charge is refunded. If the refund
   also fails, the pending record stays and a retry finishes the same purchase instead of charging
   again.
3. Stock is reserved with an atomic bounded increment before the debit. A failed purchase releases
   the reservation.
4. Per-user limits are checked and incremented inside the per-member key lock.
5. Role delivery re-checks that the bot can manage the role and the member, and skips the role add if
   the member already has it.
6. Perk delivery calls the registered handler with a stable `purchaseId`. Retries reuse the same id.
7. Timed roles get a `lease:<userId>:<roleId>` record. Timed and permanent perks get a
   `perk:<userId>:<purchaseId>` record. The five-minute task removes the role or calls
   `revoke`.
8. A missing perk handler means the feature module is disabled. Purchases fail with
   `perk_unavailable`; `/shop` hides the item.

All shop state lives in `module_data` (`services.data`), so no Prisma migration is needed. Do not add
a shop table unless the state has to be queried outside the module.

## Adding a perk from a module

Register on load and return the disposer so a reload removes it:

```ts
import { defineModule, type ShopPerkDefinition } from "@lumi/module-kit";

export default defineModule({
  // ...manifest fields...
  async onLoad(services) {
    if (!services.shop) return [];
    return [
      services.shop.register({
        key: "leveling.xp_boost_2x",
        name: "2x XP Boost",
        description: "Double XP from messages and voice.",
        defaultPrice: 500,
        defaultDurationDays: 7,
        async grant(purchase) {
          await saveBoost(services, purchase);
          return { ok: true };
        },
        async revoke(purchase) {
          await clearBoost(services, purchase);
        },
      }),
    ];
  },
});
```

The registry is owned by the core, not by economy, so modules load in any order. The key must match
`^[a-z0-9]+([._-][a-z0-9]+)*$` and must be unique. Throw from `grant` only for unexpected errors;
return `{ ok: false, detail }` when the purchase cannot be delivered. `revoke` runs on expiry and must
be idempotent. Return the perk from `services.shop.list()` for `/shop-admin perks`.

Perk handlers should store their own state through `services.data`, scoped to their module. The
economy module owns pricing, charging, refunds, and the ledger only.

## Adding a perk from an add-on

The add-on surface is the same. Import types from `@lumi/addon-kit`:

```ts
import { defineAddon, type ShopPerkDefinition } from "@lumi/addon-kit";

const perk: ShopPerkDefinition = {
  key: "confessions.anonymous_slot",
  name: "Anonymous Slot",
  description: "Post one anonymous confession without the queue.",
  defaultPrice: 750,
  defaultDurationDays: 3,
  async grant(purchase) {
    await services.data
      .guild(purchase.guildId)
      .set(`slot:${purchase.userId}`, { expiresAt: purchase.expiresAt });
    return { ok: true };
  },
  async revoke(purchase) {
    await services.data.guild(purchase.guildId).delete(`slot:${purchase.userId}`);
  },
};

export default defineAddon({
  // ...manifest fields...
  async onLoad(services) {
    return services.shop ? [services.shop.register(perk)] : [];
  },
});
```

Add-ons cannot use `services.db`; `services.data` is the durable store. Add-on perks are removed
from the registry when the add-on is unloaded, so a disabled add-on cannot receive new purchases.
Existing purchases stay recorded; the economy sweep keeps retrying `revoke` until the add-on is
enabled again or the record is cleared with the user's data.

## Shipped perks

| Key | Module | What it does |
| :--- | :--- | :--- |
| `leveling.xp_boost_2x` | Leveling | Doubles message and voice XP for the duration. |
| `leveling.xp_boost_3x` | Leveling | Triples XP. |
| `leveling.xp_boost_5x` | Leveling | Five times XP. |
| `moderation.quiet_mode` | Moderation | Applies a Discord timeout to the buyer. Staff and the server owner are refused. |
| `automod.exemption` | Automod | Skips automod filters and punishments for the buyer. |

XP boosts stack by purchase and apply the strongest active multiplier. Buying another boost extends
the coverage without changing the multiplier of the first purchase.

## Owner commands

- `/shop-admin add kind:Role|Perk ...` adds a guild item, or a global perk for bot owners.
- `/shop-admin edit item:<name> ...` changes fields. `stock`, `per_user_limit`, `sale_price`, and
  `sale_hours` use `0` to clear or disable the value.
- `/shop-admin remove item:<name>` removes an item. Existing purchases are kept.
- `/shop-admin list [scope]` shows prices, stock, limits, and ids.
- `/shop-admin perks` lists registered perk keys and defaults.

Item creation rejects roles the bot cannot manage, integration roles, duplicate roles, and sale
prices that are not below the normal price. The command requires Manage Server or an admin permit.

## Tests

- `modules/community/economy/tests/config.test.ts`: pricing, item helpers, global merge.
- `modules/community/economy/tests/shop.test.ts`: stock, limits, sales, retries, timed roles, perks.

Use `createMockModuleServices({ moduleName: "economy", db: { economy: ... } })`. It includes an
in-memory `services.shop` registry and `services.data`.
