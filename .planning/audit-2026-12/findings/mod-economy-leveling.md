# mod-economy-leveling — Currency ledger, XP engine, and two leaderboards

Scope: `modules/community/economy/**`, `modules/community/leveling/**`, `packages/db/src/helpers/{economy,leveling}.ts`, `packages/module-kit/src/{helpers,lock}.ts`, `src/core/{modules,commandSync}.ts`, `lumi-addons/economy-games/**`, `packages/db/prisma/schema.prisma` | Files: 21 (+9 read for cross-checks) | LOC: ~2960

## Summary (max 6 bullets)

- **Balances are Postgres-authoritative and mutations are atomic.** I found no Redis-cached balance and every wallet mutation is a single `$transaction` with a conditional `updateMany ... where balance >= amount`. A Redis flush cannot lose money, and the addon does **not** keep a parallel ledger — it calls the same `services.helpers.economy`. The currency-integrity risk lives entirely in the *command* layer: charge-then-deliver windows, not the ledger.
- **`/buy` takes money and delivers nothing** for shop items of `type: "item" | "custom"` — the config schema and `/shop` both advertise them; `buy` only handles `role`.
- **Charge-before-deliver has no idempotency**: `/buy` double-click debits twice for one role, and a crash between debit and `roles.add` leaves the user paid-and-empty with no recovery record. Daily/work invert it: cooldown is burned before the credit.
- **Leveling reads the DB on every message** and checks the XP cooldown non-atomically — the hottest path in the repo does a `findUnique` per message and can be raced past the cooldown.
- **`leveling/config.ts` (301 lines) is not configuration, it is a hand-written zod replacement** (a manual `clamp` + per-field `typeof` ladder + private 15s L1 `Map`). The repo already has `readTypedConfig` + zod as the canonical idiom; leveling is the only pair that ignores it (economy uses zod, addons use `readTypedConfig`).
- **No economy tests exist at all** (leveling has formulas/config/voice/rank-card); nothing covers debit/transfer/claim/buy, which is exactly where the bugs are.

## Findings

### F1 — `/buy` debits and silently delivers nothing for non-role shop items
- Severity: critical
- Category: bug
- Where: `modules/community/economy/commands/shop.ts:212-262`, `modules/community/economy/config.ts:10-12`, `modules/community/economy/commands/shop.ts:62-65`
- Problem: `ShopItemSchema.type` permits `"item"` and `"custom"`, and `/shop` lists every entry, but `buyDef` only branches on `item.type === "role"`. For any other type the debit succeeds, `roleId` stays `null`, the grant block is skipped, and the user gets "Purchase complete" — currency destroyed, nothing received, no refund, no log. `customData` (config.ts:12) is never read anywhere in the repo.
- Fix: make the schema `z.discriminatedUnion("type", [roleItem, …])` and either implement `item`/`custom` delivery or delete those variants (`type: z.literal("role")`). Add an exhaustive switch in `buyDef` so an unhandled type throws before the debit. Drop `customData`.
- Effort: S
- Confidence: high
- Dedupe-key: economy-shop-buy-no-delivery

### F2 — `/buy` can charge twice for one role and cannot recover a half-completed purchase
- Severity: high
- Category: bug
- Where: `modules/community/economy/commands/shop.ts:200-218`, `modules/community/economy/commands/shop.ts:231-233`, `modules/community/economy/commands/shop.ts:124-134`
- Problem: the ownership check reads `member.roles.cache` and then debits in a separate step. Two clicks / a retried interaction both see "not owned", both debit (the `debit` conditional only guards the balance), and `roles.add` for an already-owned role is idempotent — so the user pays twice for one role and sees two "Purchase complete" cards. Also, if the shard dies between line 218 and 233, the charge stands with no role and no compensating path (the refund only runs on a caught Discord error). `buyDef` declares no `concurrency` guard, no `botPermissions`, and never checks `canManageRole`/`canManageMember` as AGENTS §2 requires.
- Fix: wrap the whole purchase in `tryKeyLock` on `economy:buy:${guildId}:${userId}` (module-kit `lock.ts:253`; the addon already does this everywhere) and declare `concurrency: { per: "user", limit: 1 }` on the command. Check `canManageRole(botMember, role)` and return a proper error before debiting instead of catching and refunding. Persist a short-lived pending-purchase record (or re-read ownership *inside* the lock, after debiting) so the role-add step is retriable rather than lost.
- Effort: M
- Confidence: high
- Dedupe-key: economy-buy-idempotency

### F3 — Reward cooldown is committed before the money moves
- Severity: high
- Category: bug
- Where: `modules/community/economy/commands/rewards.ts:58-85`, `modules/community/economy/commands/rewards.ts:158-182`, `packages/db/src/helpers/economy.ts:532-549`
- Problem: `claimReward` does an atomic conditional `updateMany` on `lastDailyAt`/`lastWorkAt` and commits; the credit is a *second, independent* transaction (`addBalance`) afterwards. Any failure or shutdown in between — DB blip, `addBalance` upsert error, unhandled throw — consumes the cooldown and pays nothing, with the user told "Already claimed" on the retry. The claim/cancel pattern is one-way: there is no rollback of the timestamp.
- Fix: add `creditRewardIfDue(guildId, userId, field, now, cooldownMs, amount, ledger)` to `helpers/economy.ts` that performs the conditional `updateMany` **and** the balance increment inside one `$transaction`, returning `{ok, amount, nextAt}`; make `/daily`, `/weekly`, `/work` call only that. Delete `claimReward` + `addBalance`-after-claim.
- Effort: M
- Confidence: high
- Dedupe-key: economy-reward-claim-credit-split

### F4 — Leveling hits the database on every message with a non-atomic cooldown check
- Severity: high
- Category: perf
- Where: `modules/community/leveling/index.ts:321-379`, `modules/community/leveling/index.ts:356-361`, `packages/db/src/helpers/leveling.ts:16-20`
- Problem: `messageCreate` in any guild with leveling enabled does `findUser` (`levelingUser.findUnique`) before deciding whether the user is even off cooldown — a per-message DB round-trip for the entire guild, including users who will be rejected. The cooldown decision is read-then-write, so a burst of 3 messages from one user (all in flight before the first `addXp` commits) grants 3× XP inside one 60s cooldown. This is the single most expensive hot path in the codebase; `/rank` and `/leaderboard` are irrelevant next to it.
- Fix: gate with `claimCooldown(services, \`leveling:xp:${guildId}:${userId}\`, cooldownSeconds*1000)` from module-kit (`packages/module-kit/src/lock.ts:253`, Redis `SET NX` + expiry, already distributed-safe) and drop `findUser` from the message path entirely. Keep the DB `lastXpAt` write for export/recovery only. Same treatment for the voice path if session state ever moves to Redis.
- Effort: M
- Confidence: high
- Dedupe-key: leveling-per-message-db-cooldown

### F5 — The canonical economy API is undocumented, ungated, and only works by accident
- Severity: high
- Category: coherence
- Where: `modules/community/economy/manifest.json:156-162`, `modules/community/leveling/manifest.json:185-191`, `lumi-addons/economy-games/manifest.json:135-137`, `lumi-addons/economy-games/commands/roulette.ts:45-52`, `packages/module-runtime/src/manifest.ts:74-75`, `src/core/modules.ts:90-118`
- Problem: good news first — `economy-games` has **no** private ledger; it calls `services.helpers.economy.{debit,credit,refund}` so both modules share one Postgres ledger, and `deleteUserData` even composes the economy erasure. The divergence is *governance*: (a) the addon neither depends on nor checks the `economy` module, so it happily mints/burns currency in guilds where economy is disabled (invisible balances, no `/balance`); (b) both core manifests advertise `capabilities: [{name:"economy"}]` but nothing calls `services.capabilities.provide("economy", …)` — only `audio` does (`modules/community/audio/index.ts:83`), so those declarations are inert metadata; (c) `manifest.requirements` is parsed (`manifest.ts:75`) and read by **nothing** in the repo.
- Fix: declare the contract once and enforce it. Add `"dependencies": { "economy": "^2.0.0" }` to `economy-games/manifest.json` (`dependencies` *is* enforced — `packages/module-runtime/src/loader.ts:183-200`), so the loader refuses to enable it without economy. Have the economy module `services.capabilities.provide("economy", { getBalance, debit, credit, transfer, refund, claimReward }, "2.0.0")` in `onLoad` and have consumers `capabilities.get("economy")` instead of the ambient `helpers.economy`; then either register `manifest.capabilities` automatically in the loader or delete the field. Delete `requirements` from the schema.
- Effort: M
- Confidence: high
- Dedupe-key: economy-capability-contract

### F6 — `economy/store.ts` is a 132-line pass-through nothing shares
- Severity: medium
- Category: bloat
- Where: `modules/community/economy/store.ts:33-132`
- Problem: every export is a 3-line forward to `services.helpers.economy` (`addBalance`→`addBalance`, `debitWallet`→`debit`, `refundWallet`→`refund`, `depositToBank`/`withdrawFromBank`/`claimReward`→same names) with a second, different vocabulary (`debitWallet` vs `debit`) that no other module uses. Only `getOrCreateUser` adds logic (starting-balance coercion). It makes readers believe there is an economy domain layer between commands and Prisma; there isn't.
- Fix: delete `store.ts`; call `services.helpers.economy.*` directly from the six commands and move the starting-balance coercion into `getEconomyConfig`'s caller or into `helpers.economy.getOrCreate(guildId, userId, BigInt(config.startingBalance))` at each of the 4 call sites. Also delete the duplicated `failureMessages` tables (`commands/transfer.ts:12-20` and `commands/bank.ts:8-16` are identical) into one exported map.
- Effort: S
- Confidence: high
- Dedupe-key: economy-store-passthrough

### F7 — Two modules register `/work`; the registry silently drops the loser
- Severity: medium
- Category: coherence
- Where: `modules/community/economy/commands/rewards.ts:129-133`, `lumi-addons/economy-games/commands/grind.ts:89-101`, `src/core/modules.ts:468-470`
- Problem: `CommandRegistry.add` returns `false` for a duplicate name and the caller ignores it, so whichever of economy / economy-games loads second loses `/work` with no log and no admin signal. The addon still owns `workCooldownMinutes` and its own payout range in config, which then drives nothing — an operator tunes a dial that does nothing. Command-sync posts the deduped set (`commandPayloadForGuild`, `src/core/modules.ts:172-185`), so Discord never shows the collision either.
- Fix: rename the addon command to `/grind` (`createGrindCommand("work", "grind", …)`) or drop it and point users at `/work`; and make `CommandRegistry.add` log a warning with both module names on collision at minimum (CROSS: registry-level, same pattern will bite other slices).
- Effort: S
- Confidence: high
- Dedupe-key: command-name-collision-silent

### F8 — Three canvas PNG renderers duplicate the Components V2 card they ship with
- Severity: medium
- Category: bloat
- Where: `modules/community/economy/balanceCard.ts:1-175`, `modules/community/economy/shopCard.ts:1-221`, `modules/community/leveling/rankCard.ts:1-137`, `modules/community/economy/commands/balance.ts:38-77`, `modules/community/economy/commands/shop.ts:92-120`, `modules/community/leveling/index.ts:111-146`
- Problem: `balance.ts` already builds the full text card (lines 26-36) and *then* generates a 800×400 PNG of the same four numbers to use as `headerImages`; the canvas path is pure decoration that must be maintained twice, breaks accessibility/search/copy, costs ~100-300ms CPU per invocation, and pins the native `canvas@3` dependency (`package.json:44`, plus `--external canvas` in the build) for Docker reproducibility. Three near-copies of the same gradient/avatar/clip-boilerplate live in two modules. Same pattern in `modules/community/stats/statsCard.ts` (CROSS).
- Fix: delete `balanceCard.ts`, `shopCard.ts`, `rankCard.ts`, their `attachment` branches and `attachment://` option plumbing; render via `makeCard`/`makeListCard` only, and drop `canvas` from `package.json`. Keep the `@lumi/ui` bar/progress primitives (`modules/community/leveling/index.ts:93-94` already draws the bar in text and reads fine).
- Effort: L
- Confidence: high
- Dedupe-key: canvas-card-renderers-dup

### F9 — `LevelingUser.xp` duplicates `totalXp`, ranks by one and displays the other
- Severity: medium
- Category: bloat
- Where: `packages/db/prisma/schema.prisma:121-138`, `packages/db/src/helpers/leveling.ts:22-32`, `modules/community/leveling/index.ts:180-207`, `packages/db/src/helpers/leveling.ts:45-51`
- Problem: `addXp` increments `xp` and `totalXp` by the identical amount on every call, so `xp` is a synonym that can only ever diverge through a manual import. It already causes a real mismatch: the leaderboard orders by `xp` (`index.ts:182`) but renders `totalXp` (line 205) and `@@index([guildId, xp])` backs the wrong column. `setLevel` (`helpers/leveling.ts:45`) has zero callers.
- Fix: versioned migration dropping `xp` and `@@index([guildId, xp])`, add `@@index([guildId, totalXp])` if global ranking is wanted; order by `totalXp`; delete `setLevel`; keep `Number(user.totalXp)` conversions only at render time.
- Effort: M
- Confidence: high
- Dedupe-key: leveling-xp-totalxp-duplicate

### F10 — XP curve is recomputed from level 1 on every call, and level never goes down
- Severity: medium
- Category: perf
- Where: `modules/community/leveling/formulas.ts:60-66`, `modules/community/leveling/formulas.ts:68-113`, `modules/community/leveling/level-up.ts:154-163`, `modules/community/leveling/index.ts:204-207`
- Problem: `totalXpForLevel` loops `1..level` summing `xpForLevel` with `MaxLevel = 1000`; `levelProgress` calls it, so each leaderboard page does 10 full-curve walks and each level-up announcement does another. `levelForTotalXp` walks the curve again separately in the same request. Separately, `grantXp` early-returns when `level <= user.level`, so lowering `levelFormula` in config can never demote anyone — the stored `level` column and the computed level silently disagree forever, and reward roles are never re-resolved against the new curve.
- Fix: build one prefix-sum table per formula lazily (or memoize `totalXpForLevel` with a `Map<formula, number[]>` grown to `MaxLevel`) and have `levelForTotalXp`/`levelProgress` read it. Add an explicit `reconcileLevels(guildId, formula)` task that recomputes `level` from `totalXp` and applies/removes reward roles, so config changes converge instead of ossifying.
- Effort: M
- Confidence: high
- Dedupe-key: leveling-curve-recompute

### F11 — Both leaderboards print `Unknown (<snowflake>)` instead of resolving members
- Severity: medium
- Category: ui
- Where: `modules/community/economy/commands/leaderboard.ts:58-64`, `modules/community/leveling/index.ts:194-209`, `modules/community/economy/commands/leaderboard.ts:15-43`
- Problem: names come from `guild.members.cache.get(userId)` only; anyone not in cache (the normal case for a large guild after a restart) renders as `Unknown (123456789012345678)` — raw IDs in a "richest users" board, which is both ugly and unusable. This is the most-visible failure state of the feature. Pagination is also two different designs: leveling ships `createPaginationRow` buttons (`index.ts:218-224`), economy is page-argument-only, and `/baltop` never links the two.
- Fix: one batched resolution per render — `guild.members.fetch({ user: ids })` (single API call for 10 IDs) with a `users.fetch` fallback for left members, and show `@username` from the resolved user. Reuse the same paginated-card helper for both boards (single `renderLeaderboard(guildId, kind, page)` in `@lumi/ui` or a shared module helper), and expose buttons on `/baltop` the same way.
- Effort: S
- Confidence: high
- Dedupe-key: leaderboard-unknown-member

### F12 — Daily-cap check is read-then-act, and the ledger index it needs does not exist
- Severity: medium
- Category: bug
- Where: `packages/db/src/helpers/economy.ts:136-177`, `packages/db/src/helpers/economy.ts:197-210`, `packages/db/src/helpers/economy.ts:413-426`, `packages/db/prisma/schema.prisma:180-192`
- Problem: `exceedsDailyCap` aggregates `EconomyTransaction` and then debits in the same transaction, but under READ COMMITTED two concurrent `/pay` calls by the same user both read the pre-transfer total and both pass — the cap can be exceeded by one full transfer (repeat as many parallel calls as the shard accepts; `payDef` has no `concurrency` guard). The aggregate also filters `guildId + fromUserId + createdAt >= now-24h` with only separate `[guildId, fromUserId]` and `[createdAt]` indexes, so it scans.
- Fix: serialize per user — take `withKeyLock(\`economy:cap:${guildId}:${userId}\`)` (or `SELECT … FOR UPDATE` the `EconomyUser` row) around cap-check + debit, and add `@@index([guildId, fromUserId, createdAt])` / `@@index([guildId, toUserId, createdAt])`. Do the same for `deposit`/`withdraw` caps.
- Effort: M
- Confidence: high
- Dedupe-key: economy-daily-cap-race

## Deletion candidates (table)

| path | reason | risk |
| --- | --- | --- |
| `modules/community/economy/store.ts` (132 L) | 1:1 pass-throughs to `helpers.economy`, second vocabulary (`debitWallet`) | low — 6 call sites, all inside this module |
| `modules/community/economy/balanceCard.ts` (175 L) | duplicate of the text card it decorates; canvas dep | low |
| `modules/community/economy/shopCard.ts` (221 L) | same; `/shop` text card carries all the data | low |
| `modules/community/leveling/rankCard.ts` (137 L) | same; `tests/unit/rank-card.test.ts` must go with it | low — loses the only tested visual artifact |
| `canvas` dep + `--external canvas` (`package.json:23,44`) | only the three files above | low |
| `LevelingUser.xp` + `@@index([guildId, xp])` (`schema.prisma:125,135`) | duplicate of `totalXp`, already mis-ranked | medium — needs a versioned migration |
| `setLevel` (`packages/db/src/helpers/leveling.ts:45`) | zero callers | low |
| `ShopItemSchema.customData` (`economy/config.ts:12`) | never read | low |
| `"capabilities"` / `"requirements"` manifest fields (`module-runtime/src/manifest.ts:74-87`) | declared by every module, registered by none, `requirements` read by no code | medium — decide implement-or-delete, don't leave both |
| `failureMessages` duplicate tables (`transfer.ts:12`, `bank.ts:8`) | byte-identical | low |

## Do-not-touch

- **No Redis balance cache is correct.** `store.ts`/`helpers.economy` read Postgres only; `EconomyUser.balance` is never cached anywhere. A Redis flush loses nothing, and I found no cache/DB divergence in this slice. Do not add a balance cache.
- **`isAudible` requiring ≥2 humans in the channel** (`leveling/voice-sessions.ts:57-61`) is the anti-AFK rule, not a bug.
- **`keepXpOnLeave` defaulting to `true`** and re-applying reward roles in `onMemberAddListener` (`leveling/index.ts:451-469`) is deliberate rejoin continuity.
- **Fee destruction on transfer** (`helpers/economy.ts:439-483`): the tax is minted out of existence and `totalSpent` is incremented by the gross, so the supply invariant `Σbalance + bank = Σearned − Σspent` still holds. Not double-counting.
- **`deleteUserData` anonymising ledger rows** (`helpers/economy.ts:565-594`) instead of deleting them is the GDPR design (financial history survives, identity does not). Same for the addon composing its erasure with economy's.
- **`economy-games` using `services.helpers.economy`** is the correct shared-ledger behaviour today; do not "give the addon its own ledger" to fix F5 — fix the dependency declaration instead.

## Long tail

- `helpers/economy.ts:502` `refund` uses `update` not `upsert` → throws `P2025` if the row is gone; callers swallow it (`shop.ts:235`), so a failed refund disappears silently.
- `helpers/economy.ts:550-564` `exportUserData` does an unbounded `findMany` of all transactions — a busy user's export can OOM the process; paginate or stream.
- `helpers/economy.ts:576-583` erasure does two unbounded `updateMany` over the ledger; on a large guild this is a long-running transaction.
- `leveling/config.ts` L1 `Map` is only cleared on module unload — an admin config change is invisible for up to 15s per replica and never invalidated cross-replica (unlike `readTypedConfig`'s Redis cache + pub/sub).
- `rewards.ts:66` `workCooldown * 1000` with no cap in the UI (schema min 60, no max) → a 1-year cooldown is representable.
- `leveling/index.ts:330` `message.content.length` means embeds/attachments-only messages earn nothing — likely intended, but undocumented.
- `leveling/index.ts:269-297` handles pagination buttons in a raw `interactionCreate` listener instead of `ModuleDefinition.components` (ComponentRegistry); the addon does the same — adopt the registry so every module isn't parsing `customId` strings.
- `commands/shop.ts:92-103` dynamic-imports `shopCard.js` on every call and swallows generator failure with only a warn — the fallback already covers the case, so the try/catch is load-bearing only for the canvas dep.
- `commands/rewards.ts:25-27` local `capitalize` duplicates `@lumi/foundation` helpers; `formatMoney` here (`economy/format.ts:5`) and in the addon (`economy-games/data.ts:70`) differ in shape (`symbol **n**` vs `🪙 n`).
- `commands/leaderboard.ts:35` and `leveling/index.ts:176` run an `COUNT(*)` per page render; derivable from `totalPages` only with a cap — low priority, both are index-only scans today.
- Leveling has tests for formulas/config/voice/rank-card but **none** for `grantXp`, `advanceLevel`, `applyRewardRoles` stacking/removal, `keepXpOnLeave` re-grant, or `channelEarnsXp`/`rolesEarnXp` precedence. Economy has none at all — the highest-value missing cases are: debit at exact balance, concurrent debit (double-spend), transfer with fee + daily cap boundary, `claimReward` under concurrent claim, and `buy` twice for the same role.
