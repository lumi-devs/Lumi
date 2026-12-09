# Economy

The economy module owns wallets, banks, rewards, transfers, the shop, the
lottery, and the balance leaderboard. Everything is per server.

## Rewards and role payday

`/daily`, `/weekly`, and `/work` use compare-and-set claims so a reward cannot be
paid twice by concurrent commands. `/daily` also pays one daily role bonus.
Configure `dailyRoleBonuses` as a JSON map of role ID to amount. When a member
holds several matching roles, only the **highest role by Discord position** pays;
bonuses never add together. `dailyBonusCap` limits the bonus (`0` disables the
cap).

## Transfers and tax

`/pay` charges `taxRate` on top of the amount. The tax is rounded half-up to a
whole unit and is burned: the sender pays it, the recipient receives only the
net amount. Existing minimum, maximum, and daily caps still apply.

## Admin adjustment

`/economy adjust` is available to Administrators and members with Manage Server.
It accepts `add`, `remove`, or `set` with a target member, amount, and reason.
Removals cannot push a wallet below zero, additions cannot exceed the database
`BIGINT` limit, and `set` moves only the difference. Pass `operation_id` to make
the command retry-safe: the same id and payload returns the original audit
record without moving money again. Audit records are stored per server.

## Lottery

Enable the lottery with `lotteryEnabled`. Members buy tickets with
`/lottery buy tickets:<n>`; each ticket costs `lotteryTicketPrice`. A pool is
bounded by `lotteryMaxTickets` and each member by `lotteryMaxTicketsPerUser`.
The five-minute draw task, or the next `/lottery status`, picks one weighted
winner and burns `lotteryHouseEdge` of the pot. The last result is available in
`/lottery status`.

## Leaderboard

`/baltop` is paginated, excludes bot accounts, and briefly caches each page.
Use the buttons on the card to move between pages.

## Configuration

| Key | Default | Meaning |
| :--- | :--- | :--- |
| `currencyName` / `currencySymbol` | Credits / 💰 | Display names |
| `startingBalance` | 0 | First wallet balance |
| `dailyAmount` | 100 | Base `/daily` reward |
| `dailyRoleBonuses` | `{}` | Role ID to daily bonus amount |
| `dailyBonusCap` | 0 | Maximum role bonus (0 = uncapped) |
| `weeklyAmount` | 500 | `/weekly` reward |
| `taxRate` | 0 | `/pay` tax as a fraction |
| `transferMin` / `transferMax` / `transferDailyCap` | 1 / 0 / 0 | Transfer limits |
| `bankMin` / `bankMax` / `bankDailyCap` | 1 / 0 / 0 | Bank limits |
| `workCooldown` | 3600 | `/work` cooldown in seconds |
| `workMinPay` / `workMaxPay` | 50 / 200 | `/work` payout range |
| `lotteryEnabled` | false | Enable the lottery |
| `lotteryTicketPrice` | 100 | Price of one ticket |
| `lotteryMaxTickets` | 1000 | Tickets per draw |
| `lotteryMaxTicketsPerUser` | 10 | Member ticket limit (0 = unlimited) |
| `lotteryHouseEdge` | 0.1 | Fraction of pot burned |
| `lotteryDrawHours` | 24 | Draw interval after a pool starts |
