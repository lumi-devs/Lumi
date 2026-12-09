---
description: "Run Lumi Economy: wallets, bank deposits, daily and work rewards, taxed transfers, admin adjustments, the lottery, leaderboard, and the shop."
---

# Economy

The Economy module owns per-server wallets, bank balances, rewards, transfers, the shop, the lottery,
and the balance leaderboard. Balances are stored per guild, so the same member has a separate wallet,
bank, and leaderboard position on each server.

## Rewards and role payday

`/daily`, `/weekly`, and `/work` use compare-and-set claims, so a reward cannot be paid twice by
concurrent commands. `/work` pays a random amount between `workMinPay` and `workMaxPay` and then
enforces `workCooldown`.

`/daily` also pays one daily role bonus. `dailyRoleBonuses` maps role IDs to amounts. When a member
holds several matching roles, only the highest role by Discord position pays; bonuses never add
together. `dailyBonusCap` limits that bonus, and `0` removes the cap. A bonus of zero or a role that
no longer exists pays nothing.

## Transfers and tax

`/pay` deducts the amount from the sender and credits the amount minus `taxRate` to the recipient. The
tax is rounded half-up to a whole unit and burned: it is debited from the transfer, never credited to
either member. A 100% rate can consume the whole amount.

The configured minimum, maximum, and daily caps apply to the transfer. Bots and self-payments are
rejected before any balance changes.

## Bank deposits and withdrawals

`/deposit` moves currency from the wallet to the bank, and `/withdraw` moves it back. `bankMin`,
`bankMax`, and `bankDailyCap` bound each direction; a cap of `0` means unlimited. Both commands refuse
an amount that would exceed the wallet, the bank limit, or the daily cap, and report the limit that
blocked them.

`/balance [user]` shows the wallet and bank totals. Bank balances do not count toward `/pay`, so a
member must withdraw before sending currency.

## Admin adjustment

`/economy adjust` is available to Administrators and members with Manage Server. It accepts `add`,
`remove`, or `set` with a target member, amount, and reason.

Removals cannot push a wallet below zero, additions cannot exceed the database `BIGINT` limit, and
`set` moves only the difference. Pass `operation_id` to make the command retry-safe: the same ID and
payload returns the original audit record without moving money again. A reused ID with different
details is rejected. Audit records are stored per server.

## Economy lottery

Enable the lottery with `lotteryEnabled`. Members buy tickets with `/lottery buy tickets:<n>`, and each
ticket costs `lotteryTicketPrice`. A pool is bounded by `lotteryMaxTickets`, and each member by
`lotteryMaxTicketsPerUser` (`0` means unlimited).

A five-minute task draws a due pool, and `/lottery status` also draws one when the draw time has
passed. The draw picks one winner with probability weighted by ticket count and burns
`lotteryHouseEdge` of the pot. The last result stays available in `/lottery status`.

## Economy leaderboard

`/baltop` is paginated, excludes bot accounts, and briefly caches each page. Rankings use the wallet
balance, so currency held in the bank does not count until it is withdrawn. Members with no wallet row
do not appear. Use the buttons on the card to move between pages.

## Economy shop

The shop sells roles and module-owned perks. `/shop` lists items with sale prices, stock, purchase
limits, and ownership state. `/buy` opens a confirmation card and charges only after the member
confirms. Failed delivery refunds the charge.

`/shop-admin` creates and edits items; it requires Administrator or Manage Server, and global items
need a bot owner. The full setup walkthrough, including rentals, sales, stock, and perk keys, is in
[feature and shop setup](../guides/economy-shop.md).

## Economy dashboard

The dashboard Economy page shows account totals, a recent transaction ledger, the leaderboard, and
the current lottery pool. It can apply a balance adjustment with the same rules as `/economy adjust`
and records the dashboard actor in the audit entry.

Reads and adjustments go through the bot's RPC routes, so the dashboard cannot write balances
directly. A member outside the guild is rejected before the adjustment runs.

## Economy configuration

| Key                                                | Default      | Meaning                                  |
| :------------------------------------------------- | :----------- | :--------------------------------------- |
| `currencyName` / `currencySymbol`                  | Credits / 💰 | Display names                            |
| `startingBalance`                                  | 0            | First wallet balance                     |
| `dailyAmount`                                      | 100          | Base `/daily` reward                     |
| `dailyRoleBonuses`                                 | `{}`         | Role ID to daily bonus amount            |
| `dailyBonusCap`                                    | 0            | Maximum role bonus (0 = uncapped)        |
| `weeklyAmount`                                     | 500          | `/weekly` reward                         |
| `taxRate`                                          | 0            | `/pay` tax as a fraction of the transfer |
| `transferMin` / `transferMax` / `transferDailyCap` | 1 / 0 / 0    | Transfer limits (0 = unlimited)          |
| `bankMin` / `bankMax` / `bankDailyCap`             | 1 / 0 / 0    | Bank limits (0 = unlimited)              |
| `workCooldown`                                     | 3600         | `/work` cooldown in seconds              |
| `workMinPay` / `workMaxPay`                        | 50 / 200     | `/work` payout range                     |
| `lotteryEnabled`                                   | false        | Enable the lottery                       |
| `lotteryTicketPrice`                               | 100          | Price of one ticket                      |
| `lotteryMaxTickets`                                | 1000         | Tickets per draw                         |
| `lotteryMaxTicketsPerUser`                         | 10           | Member ticket limit (0 = unlimited)      |
| `lotteryHouseEdge`                                 | 0.1          | Fraction of the pot burned               |
| `lotteryDrawHours`                                 | 24           | Hours before a new pool draws            |
