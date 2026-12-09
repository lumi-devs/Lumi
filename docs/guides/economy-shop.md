---
description: "Enable Lumi modules from /lumi, then create shop roles, rentals, sales, stock limits, and module perks with /shop-admin."
---

# Set up features and the shop

Server owners and admins can use this guide to turn modules on and sell roles or perks through the
economy shop, including rentals, stock limits, and sales. Every step happens inside Discord.

## Prerequisites

- Lumi is installed and online, with its slash commands registered; [Setup](../../SETUP.md) covers the
  install. If no command appears, wait a few minutes after inviting the bot or re-check the invite
  scopes.
- You have **Manage Server** or **Administrator**, or the matching admin permit. `/lumi` and
  `/shop-admin` both require it.
- The bot's highest role sits above any role you plan to sell.
- For perk sales, the module that owns the perk is enabled. `/shop-admin perks` shows the keys the
  server can sell right now.

The economy module must be enabled before `/shop` or `/buy` works.

## Turn modules on

1. Run `/lumi`.
2. Open **Modules**.
3. Press **Open** on a module.
4. Press **Enable module**.

Each module has its own settings page under `/lumi` → **Modules** → your module. The dashboard exposes
the same settings. Members only see commands for modules that are enabled on the server, so a command
that is missing may belong to a disabled module rather than a permission you lack.

Some modules need extra setup before they are useful:

- **Moderation** needs `quarantineRoleId` before `/quarantine` works, and `appealChannelId` before
  `/appeal` can open a thread. Restriction roles must exist in Discord with their deny configured.
- **Automod** is disabled by default. It uses zero heat thresholds until you set them, so review the
  filters and thresholds before enabling it.
- **Tickets** needs at least one category and a posted panel before members can open a ticket.
- **Logging** posts nothing until you set at least one category channel.
- **Leveling** announces level-ups in `announceChannel` when set. With no announce channel it uses the
  channel where the member leveled up, then the server's system channel.

## Find the admin commands

Run `/admin`. It lists administrative commands you can use, grouped by module, with the permit each
one needs. A command is hidden when you lack its permit, when its module is disabled, or when it is a
bot-owner command.

Bot owners see owner commands in a separate group. Those use the message prefix rather than slash
commands, so they do not appear in the normal slash list.

## Add an item to the shop

With the economy module enabled, run `/shop-admin perks` to see the perk keys this server can sell.
Items are paid from the member's wallet in the server currency; the shop has no external payment
provider.

### Sell a role

```
/shop-admin add kind:role role:@VIP price:500
```

The item name and ID come from the role name unless you pass `name`. The ID is a lowercase slug, so
`@VIP` becomes `vip`. Use that ID for later edits and removals.

Useful options:

- `duration_days` makes it a rental. The bot removes the role when the time is up.
- `stock` limits how many can be sold. Leave it empty or set `0` for unlimited.
- `per_user_limit` stops one person buying repeatedly. `1` means once per member; `0` is unlimited.
- `sale_price` marks it down. `sale_hours` ends the sale automatically.
- `description` appears under the item in `/shop`.

A sale price must be lower than the normal price. The bot refuses a role it cannot manage, so move the
bot's role above the role you are selling and try again.

## Sell a perk

```
/shop-admin add kind:perk perk:leveling.xp_boost_2x price:500 duration_days:7
```

Perks are features owned by other modules. The economy module charges the member, and the module that
owns the perk delivers it. If the owning module is disabled, the item shows as unavailable rather than
charging for nothing.

Available out of the box:

| Perk                    | What it does                                                                                                         |
| :---------------------- | :------------------------------------------------------------------------------------------------------------------- |
| `leveling.xp_boost_2x`  | Doubles message and voice XP.                                                                                        |
| `leveling.xp_boost_3x`  | Triples XP.                                                                                                          |
| `leveling.xp_boost_5x`  | Five times XP.                                                                                                       |
| `moderation.quiet_mode` | Mutes the buyer for the duration. Administrators, members with Moderate Members, and the server owner cannot use it. |
| `automod.exemption`     | The buyer's messages skip automod filters and punishments.                                                           |

A perk item needs `duration_days` if it should end. Keep quiet mode short because it applies a
Discord timeout.

## Edit, remove, or widen items

### Change or delete an item

```
/shop-admin list
/shop-admin edit item:vip price:750 stock:20
/shop-admin remove item:vip
```

`item` takes the item ID from autocomplete, not the display name. `stock:0`, `per_user_limit:0`,
`sale_price:0`, `sale_hours:0`, and `duration_days:0` clear the value. Editing keeps the item ID, so
purchases and counts still apply. Removing an item does not take anything away from members who
already bought it.

### Bot-wide items

Bot owners can add a perk that appears in every server:

```
/shop-admin add scope:global kind:perk perk:leveling.xp_boost_2x price:1000
```

Global items must be perks because roles exist inside one server. Server admins cannot edit or remove
global items. A server item with the same ID takes priority over a global item.

## What members see

- `/shop` shows items with sale prices, stock, limits, and whether the member already owns the role.
- `/buy` opens a confirmation card. Nothing is charged until the member presses **Buy**.
- If delivery fails, the charge is refunded.
- A rental role is removed when it expires. A perk is revoked when it expires.
- Sold out, limit reached, and a disabled perk all refuse the purchase without charging.

## Common problems

**"Role not manageable"**: the bot's highest role is below the role you are selling. Move the bot's
role up.

**"Item unavailable"**: the module that owns the perk is disabled. Enable it, or remove the shop item.

**A rental role did not disappear**: the sweep runs every five minutes and needs the economy module
enabled. Check that the bot still has Manage Roles.

**A global item is missing**: a server item with the same ID takes priority. Rename or remove the
server item.
