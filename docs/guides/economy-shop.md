# Set up features and the shop

This guide is for server owners and admins. Everything here happens inside Discord.

## Turn features on

1. Run `/lumi`.
2. Open **Modules**.
3. Pick a module and press **Enable**.

Each module has its own settings page under `/lumi` → **Modules** → your module. Settings are also
available on the dashboard. Members only see commands for modules that are enabled on the server.

Some modules need a bit more setup:

- **Moderation** needs a mute role and a staff role before it can punish people.
- **Automod** works with its defaults, but review the filters before turning it on.
- **Leveling** only announces level-ups if you set the announce channel.

## Find the admin commands

Run `/admin`. It lists every administrative command you can use in this server, with the module it
belongs to and the permission it needs. If a command is missing, you do not have the permission for
it yet.

Bot owners see their private commands there too. Those are not in the normal slash list.

## Set up the shop

The economy module must be enabled. Run `/shop-admin perks` to see what the server can sell, then:

### Sell a role

```
/shop-admin add kind:Role role:@VIP price:500
```

Useful options:

- `duration_days` makes it a rental. The bot removes the role when the time is up.
- `stock` limits how many can be sold. Leave it empty for unlimited.
- `per_user_limit` stops one person buying it repeatedly. `1` means once per member.
- `sale_price` marks it down. Add `sale_hours` to end the sale automatically.
- `description` appears under the item in `/shop`.

The bot refuses a role it cannot manage. Move the bot's role above the role you are selling, then
try again.

### Sell a perk

```
/shop-admin add kind:Perk perk:leveling.xp_boost_2x price:500 duration_days:7
```

Perks are features owned by other modules. The economy module charges the member; the module that
owns the perk delivers it. See `/shop-admin perks` for the keys this server has.

Available out of the box:

| Perk | What it does |
| :--- | :--- |
| `leveling.xp_boost_2x` | Doubles message and voice XP. |
| `leveling.xp_boost_3x` | Triples XP. |
| `leveling.xp_boost_5x` | Five times XP. |
| `moderation.quiet_mode` | Mutes the buyer for the duration. Staff and the server owner cannot use it. |
| `automod.exemption` | The buyer's messages skip automod filters and punishments. |

A perk item needs `duration_days` if it should end. Keep quiet mode short; it is a timeout.

### Edit or remove items

```
/shop-admin list
/shop-admin edit item:VIP price:750 stock:20
/shop-admin remove item:VIP
```

`stock:0`, `per_user_limit:0`, `sale_price:0`, and `sale_hours:0` clear the value. Editing an item
keeps its id, so existing purchases and counts still apply. Removing an item does not take anything
away from members who already bought it.

### Bot-wide items

Bot owners can add a perk that appears in every server:

```
/shop-admin add scope:All servers kind:Perk perk:leveling.xp_boost_2x price:1000
```

Global items must be perks, because roles only exist inside one server. Server admins cannot edit or
remove global items.

## What members see

- `/shop` shows the items with sale prices, stock, limits, and whether they already own a role.
- `/buy` opens a confirmation card. Nothing is charged until the member presses **Buy**.
- If delivery fails, the charge is refunded.
- A rental role is removed when it expires. A perk is revoked when it expires.
- Sold out, limit reached, and a turned-off perk all refuse the purchase without charging.

## Common problems

**"Role not manageable"**: the bot's highest role is below the role you are selling. Move it up.

**"Item unavailable"**: the module that owns the perk is disabled. Enable it, or remove the shop
item.

**A rental role did not disappear**: the sweep runs every five minutes and needs the economy module
enabled. Check that the bot still has Manage Roles.

**A global item is missing**: a server item with the same id takes priority. Rename or remove the
server item.
