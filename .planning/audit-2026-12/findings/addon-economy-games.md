# addon-economy-games — Casino/gambling addon on the shared ledger

Scope: `/home/rebiz/opt/workdir/lumi-addons/economy-games/**` (all 12 files, read in full) + reference reads in `lumi-v2`: `packages/module-kit/src/{types,lock,helpers}.ts`, `packages/db/src/helpers/economy.ts`, `src/core/{dispatch,commandGuards,modules}.ts`, `modules/community/economy/{store,config,commands/*}.ts` | Files: 12 | LOC: 3875 TS (+138 manifest, +80 README)

## Summary (max 6 bullets)

- Money model is **correct in direction** (crypto RNG, bigint, atomic `debit`, `incrBounded` stock, per-user locks) but the addon **writes into a wallet it does not own** and never calls `getOrCreate`, so it silently bypasses the core module's `startingBalance`/`currencySymbol`.
- **`/work` is a hard command-name collision** with the core economy module; one of the two is dropped at registration with only a log line.
- `deleteUserData` **destroys core-owned balances and anonymises core-owned ledger rows** — an addon GDPR erase wipes player money earned from `/daily`.
- Blackjack is the only real state machine and is mostly sound; roulette/crime/grind are single-shot and split debit from payout with no compensation on payout failure.
- ~150 lines of the 2765 source lines are verbatim-duplicated command prologue/validation; the 3 stateless games collapse into one engine, blackjack should stay separate (a "generic engine" over all 8 commands would be over-abstraction).
- 775 test lines exercise pure functions only — the money functions (`settleBlackjack`, `sweepBlackjacks`) and every lock/idempotency path are untested.

## Findings

### F1 — Delete the addon `/work`; it collides with core `/work` and is silently dropped
- Severity: critical
- Category: coherence
- Where: `/home/rebiz/opt/workdir/lumi-addons/economy-games/commands/grind.ts:99-103`, `.../index.ts:109`, `/home/rebiz/opt/workdir/lumi-v2/modules/community/economy/commands/rewards.ts:131-133`, `/home/rebiz/opt/workdir/lumi-v2/src/core/modules.ts:941-947`
- Problem: Both the addon and `modules/community/economy` register a top-level `work` command. `ModuleRegistry.add` returns false on a name collision and only `logger.warn`s, so whichever loads second disappears from `/` and from help — silently, with no operator-visible error. The two also implement different payouts (addon: 80-200 + 12% bonus; core: `workAmount`), so the observed `/work` behaviour depends on load order.
- Fix: Delete `workCommand` and `Grinds.work` + `workCooldownMinutes` from the addon (keep `/beg`, `/fish`, `/mine` which do not collide). If the richer grind is wanted, move it into `modules/community/economy` and delete the core `workDef` in the same change. Additionally make `ModuleRegistry.add` throw (not warn) on collision for module commands so this class of bug cannot recur.
- Effort: S
- Confidence: high
- Dedupe-key: work-command-name-collision

### F2 — Addon mints wallet rows without `getOrCreate`, ignoring `startingBalance` and the configured currency
- Severity: high
- Category: coherence
- Where: `commands/blackjack.ts:104`, `commands/roulette.ts:83`, `commands/grind.ts:69-76`, `commands/crime.ts:79`, `data.ts:76-78`; reference `/home/rebiz/opt/workdir/lumi-v2/packages/db/src/helpers/economy.ts:466-497` (`debit`, `updateMany` only) vs `:500-535` (`credit`, `upsert`), `/home/rebiz/opt/workdir/lumi-v2/modules/community/economy/config.ts:16-18`
- Problem: `economy.debit` never creates a wallet; `economy.credit` upserts one with `balance = amount` only. The addon never calls `economy.getOrCreate(...startingBalance)`, so (a) a fresh member who has not run a core economy command gets "Insufficient Funds" even when the guild grants a `startingBalance`, and (b) the first addon payout creates the row and permanently forfeits that starting balance. `formatMoney` also hardcodes `🪙` while the core module exposes `currencySymbol`/`currencyName` (defaults `💰`/`Credits`), so the same server shows two currencies.
- Fix: Add one canonical entry point for money on the addon side — `const eco = await resolveEconomy(services, guildId, userId)` calling `services.helpers.economy.getOrCreate(guildId, userId, startingBalance)` before any debit/credit, and format via the economy config (`getConfig` of the economy module) instead of `formatMoney`'s literal. Longer term, expose this as a real capability (`services.capabilities.get("economy")` → `{ getOrCreate, debit, credit, refund, format }`) owned by `modules/community/economy` and delete the addon's `formatMoney`.
- Effort: M
- Confidence: high
- Dedupe-key: economy-wallet-getorcreate-divergence

### F3 — `dataLifecycle.deleteUserData` deletes the core-owned balance and anonymises the core ledger
- Severity: high
- Category: bug
- Where: `index.ts:83-103`; reference `/home/rebiz/opt/workdir/lumi-v2/packages/db/src/helpers/economy.ts:556-594`
- Problem: The addon's GDPR erase calls `economy.deleteUserData(guildId, userId)`, which `deleteMany`s the `EconomyUser` row (destroying coins the player earned through core `/daily`, `/pay`, `/battle`) and nulls `fromUserId`/`toUserId` on every ledger row in the guild. Erasing addon data — or uninstalling the addon and running its data lifecycle — therefore wipes data the addon does not own, and the addon cannot restore it.
- Fix: Drop the `economy.deleteUserData` call from the addon's `deleteUserData`; keep only `exportUserData` (read-only) and delete `moduleData` rows + inventory/stock keys. The economy module already owns erasure of its own tables; guild-level erasure must be orchestrated in `src/core/dataLifecycle.ts`, not per-addon.
- Effort: S
- Confidence: high
- Dedupe-key: addon-gdpr-deletes-foreign-ledger

### F4 — Roulette/crime/grind split stake and payout across two transactions with no compensation on payout failure
- Severity: medium
- Category: bug
- Where: `commands/roulette.ts:83-112`, `commands/grind.ts:69-76`, `commands/crime.ts:58-81`
- Problem: `debit` commits, then `spinRoulette`/`rollGrind` run in memory, then `credit` is a second transaction. If `credit` throws (DB/Redis hiccup, `replyError` path) the stake is gone and the player sees an interaction error; there is no `refund` in a `catch` (blackjack has one at `commands/blackjack.ts:142-150`, these do not). Conversely a grind cooldown is claimed at `grind.ts:48-54` before the payout, so a failed credit also burns the cooldown. Nothing is locked or idempotent, so two concurrent invocations for the same user are only serialised by the balance itself.
- Fix: Wrap each round in `try { credit } catch { refund; throw }` and give each round a `nonce` used as the ledger `description`/idempotency key, or move the whole round into one `economy.settle({debit, credit})` transaction helper. Declare `concurrency: 1` and `cooldownSeconds` on these `CommandDefinition`s (see F6) instead of relying on in-handler ordering.
- Effort: M
- Confidence: high
- Dedupe-key: split-debit-credit-no-compensation

### F5 — Delete `sweepBlackjacks` and its cron task; they move no money and only exist because a TTL is too long
- Severity: medium
- Category: bloat
- Where: `data.ts:442-457` (`saveBlackjack` TTL = `max(1h, remaining)`), `data.ts:459-502` (`sweepBlackjacks`), `index.ts:45-57` (`*/5 * * * *` task)
- Problem: The sweep takes expired records, increments a counter and drops them — no refund, no notification, no state repair (the bet was forfeited the moment it was debited). Its only effect is `logger.info("Forfeited expired blackjack games")`. Meanwhile it runs a cross-guild `moduleData.list` (no `guildId`, `DefaultLimit` 1000, no `after` cursor at `/home/rebiz/opt/workdir/lumi-v2/packages/db/src/helpers/moduleData.ts:847-884`) so it fetches up to 1000 live games every 5 minutes forever and silently skips everything past the first page.
- Fix: Delete `sweepBlackjacks`, the `blackjackSweepTask`, `TaskDefinition` import and the `tasks: [...]` entry. Set `saveBlackjack`'s TTL to `state.expiresAt - Date.now() + 60_000` so `moduleData` expiry reclaims the row. If forfeits must be observable, log them from the button/lock path where the expiry is already detected (`commands/blackjack.ts:257-259`).
- Effort: S
- Confidence: high
- Dedupe-key: blackjack-sweep-log-only

### F6 — Remove the five unreachable `modules.isEnabled` guards from commands
- Severity: medium
- Category: bloat
- Where: `commands/blackjack.ts:66-73`, `commands/roulette.ts:38-45`, `commands/crime.ts:122-129`, `commands/grind.ts:35-42`, `commands/shop.ts:117-124`; gate already at `/home/rebiz/opt/workdir/lumi-v2/src/core/commandGuards.ts:134-142` via `src/core/dispatch.ts:153`
- Problem: `runCommandGuards` runs before `execute` and returns `{allowed:false}` after replying "Module Disabled … Open `/lumi` to enable it" whenever the module is inactive for the guild. The five in-command copies are dead code (~35 lines) and, worse, they use a different message ("Economy Games is disabled here.") that can never be seen. Only the two component paths (`blackjack.ts:226-233`, `crime.ts:182-189`) actually need the check, because listener-dispatched interactions bypass the guard.
- Fix: Delete the five command-level blocks. Keep the two component checks (or convert those handlers to `components` routing, which would apply the same guard — F11).
- Effort: S
- Confidence: high
- Dedupe-key: redundant-isEnabled-in-commands

### F7 — Replace local `withLock` and `resolveManageableRole` with the `@lumi/module-kit` primitives they duplicate
- Severity: medium
- Category: bloat
- Where: `data.ts:88-101` vs `/home/rebiz/opt/workdir/lumi-v2/packages/module-kit/src/lock.ts:83-99` (`withTryKeyLock`); `data.ts:1009-1029` + `1031-1067` vs `/home/rebiz/opt/workdir/lumi-v2/packages/module-kit/src/helpers.ts:291-316` (`resolveManageableRole`) and `resolveMember`
- Problem: `lumi-addons/AGENTS.md` §5/§9 ban wrapping kit primitives, yet `withLock` re-implements `withTryKeyLock` and returns `T | null`, conflating "lock not acquired" with a legitimate `null` result. The private `resolveManageableRole(guild, userId, roleId)` shadows the kit function of the same name, duplicates `resolveMember` + `canManageRole`, and adds a 40-line reason enum (`RoleGrantFailure`) only to feed `roleGrantNote`.
- Fix: Use `withTryKeyLock(services, key, ttlMs, fn)` and branch on `acquired`. Replace the private helper with `kitResolveManageableRole(guild, roleId)` + `resolveMember(guild, userId)`; map the kit's string `reason` directly into the note text and delete `RoleGrantFailure`/`roleToggleNote`'s enum switch.
- Effort: M
- Confidence: high
- Dedupe-key: addon-wraps-kit-lock-and-role-helpers

### F8 — `/gameshop use` reward is a global band, so any item priced under `consumableMax` is an infinite money printer
- Severity: medium
- Category: bug
- Where: `commands/shop.ts:361-386`, `data.ts:758-760`, `data.ts:34-35`
- Problem: Using a consumable credits `randomInt(consumableMin..consumableMax)` regardless of the item's price or how many were bought. With defaults (20-120) any configured item priced ≤ 120 has positive expected value (avg 70), and the loop is buy → use → credit with no cooldown, so a 100-coin "Mystery Box" returns ~70% of its price on average but a 50-coin one returns 140%. Inventory and stock counters are atomic, so nothing stops the loop.
- Fix: Make the reward per item (`consumableReward` field in the `shopItems` line grammar) and clamp it to `min(reward, price)` at credit time; delete the two global `consumableMin`/`consumableMax` config keys. Add a per-user `claimCooldown(..., "shop-use", 5_000)` around the use path.
- Effort: S
- Confidence: high
- Dedupe-key: shop-consumable-reward-faucet

### F9 — `releaseStock` can decrement below zero; stock/sold counters have no floor
- Severity: low
- Category: bug
- Where: `data.ts:901-915`, `data.ts:844-865` (`listSold` clamps for display only)
- Problem: `releaseStock` uses `moduleData.incr(..., -1)` with no `min`, while the paired reservation used `incrBounded(..., {max: stock})`. Any future double-release path (e.g. a retry added to the refund branch at `commands/shop.ts:221-230`) drops the counter negative, and because `reserveStock`'s bound is `max: stock` an under-counted `sold` lets extra units be sold past configured stock.
- Fix: Use `incrBounded(..., -1, { min: 0 })` in `releaseStock` and have `reserveStock`/`releaseStock` return the bounded value so `stockLeft` is derived from the atomic result instead of a second `getSold` round-trip at `commands/shop.ts:232-238`.
- Effort: S
- Confidence: medium
- Dedupe-key: stock-counter-no-floor

### F10 — Tests cover the pure math and nothing that touches money
- Severity: low
- Category: test
- Where: `tests/logic.test.ts:28-775`, `tests/services.test.ts:170-335`
- Problem: 775 lines assert `handValue`, `decideOutcome`, `resolveRoulette`, `rollCrime`, `parseShopItems`. There is no test for `settleBlackjack` (the only function that calls `credit`/`refund`), for `takeBlackjack`-then-settle idempotency, for the `withLock` busy path, for `saveBlackjack`/`takeBlackjack` round-trip with a mutated deck, or for `reserveStock`/`releaseStock` pairing. Every money defect above would survive the current suite.
- Fix: Add, against `createMockModuleServices` with a call-recording economy helper: (1) push → exactly one `refund(bet)`; (2) natural → exactly one `credit` of `bet*2.5`; (3) win → one `credit(bet*2)`; (4) bust → zero credit/refund; (5) two concurrent `handleBlackjackButton` calls with the same nonce → exactly one settlement and one "missing"/"stale"; (6) expired table → no payout. Delete the `spinRoulette` distribution tests (they assert RNG, not logic).
- Effort: M
- Confidence: high
- Dedupe-key: economy-games-money-untested

### F11 — Route components through `defineModule({ components })` instead of a global `interactionCreate` listener
- Severity: low
- Category: coherence
- Where: `index.ts:28-43`
- Problem: A raw `interactionCreate` listener is invoked for every button and select in every guild, then filters by `customId.startsWith("economy-games:")`. It bypasses `ComponentRegistry` specificity ordering, the `guildOnly`/`cooldownSeconds`/`requiredPermit` gates, and forces the two hand-written `isEnabled` checks in F6.
- Fix: Declare two `components` entries (`customIdPrefix: "economy-games:blackjack:"`, `"economy-games:crime:"`) with `guildOnly: true` and delete `interactionListener`.
- Effort: S
- Confidence: high
- Dedupe-key: addon-raw-interaction-listener

### F12 — `/gameshop` duplicates core `/shop` + `/buy`; collapse to one shop
- Severity: low
- Category: coherence
- Where: `commands/shop.ts:52-113` (5 subcommands, 502 lines) vs `/home/rebiz/opt/workdir/lumi-v2/modules/community/economy/commands/shop.ts:24-40` and `:126-140`
- Problem: Two independent shop implementations, two `shopItems` config grammars (`name | price | desc | roleId | consumable | stock` here vs the core `ShopItemData`), two stock models (core has none) and two inventories. Admins must configure the same members twice and players see two shops; the addon's own inventory is invisible to the core economy UI.
- Fix: Delete the core `/shop` and `/buy` (item purchase) and keep the addon's richer model as the single shop, exposed under the canonical name `/shop` (subcommands `view|buy|inventory|use|equip`) so `/gameshop` disappears; or move the addon's inventory into `modules/community/economy` and delete `commands/shop.ts` here. Do not ship both.
- Effort: L
- Confidence: medium
- Dedupe-key: shop-duplicate-implementations

### F13 — One engine for the three stateless games; stop short of a universal engine
- Severity: low
- Category: bloat
- Where: `commands/roulette.ts:36-116`, `commands/crime.ts:28-101`, `commands/grind.ts:27-97`, `commands/blackjack.ts:64-192`
- Problem: Measured duplication in the 2765 source lines: ~35 lines of prologue (F6 makes this 0), ~24 lines of identical `getConfig`+`validateBet` (`blackjack.ts:78-89` ≈ `roulette.ts:50-61`), and three near-identical "claim cooldown → roll chance → credit → render card" bodies (~60 lines). Only blackjack has a persisted state machine; forcing it into a shared engine would add the abstraction back. Note also that `/beg`, `/fish`, `/mine` are already factory-generated at `grind.ts:82-97` — the pattern is proven, it just is not applied to crime/roulette.
- Fix: Add two small functions in `data.ts`: `runStakeRound(services, {stake, ledgerType, resolve})` and `runCooldownRound(services, {cooldownKey, roll})`, each returning `{ outcome, credited, net }` and doing the debit/credit/compensation from F4. Roulette, crime (no stake) and grinds become ~15-line call sites; blackjack keeps its own state machine and only reuses `settleBlackjack`.
- Effort: M
- Confidence: high
- Dedupe-key: economy-games-generic-round-engine

## Deletion candidates (table)

| path | reason | risk |
|---|---|---|
| `commands/grind.ts:99-103` (`workCommand`) + `Grinds.work` `data.ts:661-675` + `workCooldownMinutes` `data.ts:30` + manifest field `manifest.json:68-77` | `/work` collides with core `/work`; the addon copy is dropped at registration (F1) | none once core `/work` is confirmed as the owner |
| `data.ts:459-502` (`sweepBlackjacks`) + `index.ts:45-57` (`blackjackSweepTask`) + `tasks:` entry + `TaskDefinition` import | Moves no money; global 1000-row scan every 5 min only to log a counter (F5) | none — TTL from F5 keeps rows bounded |
| `data.ts:88-101` (`withLock`) | Re-implements `withTryKeyLock` (kit); used at 3 call sites, all convertible in one pass | low — must handle `{acquired:false}` |
| `data.ts:1009-1067` (private `resolveManageableRole`) + `RoleGrantFailure` enum `data.ts:998-1007` | Duplicates kit `resolveManageableRole` + `resolveMember` (F7) | low — note strings must keep the same wording |
| `data.ts:34-35` + `manifest.json:108-125` (`consumableMin`/`consumableMax`) | Global reward band is a faucet; replace with per-item reward (F8) | medium — needs a config migration note for existing guilds |
| `commands/*` `isEnabled` blocks (5) | Unreachable behind `runCommandGuards` (F6) | none |
| `tests/logic.test.ts:329-339` (`spinRoulette` distribution) | Asserts RNG, not behaviour | none |
| `commands/shop.ts` (502 lines) **or** core `modules/community/economy/commands/shop.ts` | One of the two shops must go (F12) | high — product decision |

## Do-not-touch

- **Forfeit on blackjack expiry** (`commands/blackjack.ts:257-259`, card text at `:328-337`): intentional and documented in `README.md:11`; it is not a lost-payout bug.
- **`refund(...)` called with `{type, description}` while `credit` uses `{ledger: …}`**: different-but-correct shapes in `@lumi/db` (`packages/db/src/helpers/economy.ts:493-497` vs `:500-535`). The inconsistency belongs to `@lumi/db`, not this addon — fix it there, not here.
- **`crime` jail length == cooldown length** (`commands/crime.ts:88-97`): deliberate, documented in `README.md:17`.
- **Blackjack payouts `2x` / `36x` / `naturalPayout(bet, 2.5)`**: all include the stake and match the README; `naturalPayout` must stay integer bigint math.
- **`Math.random` is absent** — every roll uses `node:crypto` `randomInt` (`data.ts:245`, `:545`, `:639`, `:733`); do not "simplify" these to `Math.random`.
- **`reserveStock` before `debit` with release-on-failure** (`commands/shop.ts:183-210`): correct ordering; it is the model the games should copy (F4).

## Long tail

- `data.ts:76-78` `formatMoney` lives in `data.ts` but is pure presentation — move to `ui.ts` (nit).
- `commands/crime.ts:44-55` and `:135-150` duplicate the jail-check block; `runCrimeAttempt` could own it (nit).
- `data.ts:19-20`: `BlackjackExpiryMs` 5 min vs record TTL 1 h is the only reason F5's sweep exists.
- `commands/shop.ts:498-500` "Unknown subcommand" is unreachable — every subcommand is handled (dead branch).
- `data.ts:1091-1096` `randomInclusive` is defined after its users; no behavioural issue.
- `manifest.json` is contract-clean: `apiVersion: 2`, keys match `ConfigSchema`, description < 200 chars, no forbidden imports in the addon (verified by grep across `**/*.ts`), no `EmbedBuilder`/`embeds:` anywhere.
