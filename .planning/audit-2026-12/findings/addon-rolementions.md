# addon-rolementions — Role Mentions (mention analytics + auto-silencing)

Scope: `/home/rebiz/opt/workdir/lumi-addons/rolementions/**` + `packages/module-kit/src/{helpers,data,types}.ts`, `packages/db/src/helpers/moduleData.ts`, `packages/ui/src/layout.ts`, `apps/dashboard/src/lib/server/moduleConfig.ts`, `packages/clustering/src/cachePolicy.ts` | Files: 11 (+5 read for contracts) | LOC: 2027

## Summary (max 6 bullets)

- The addon never pings anyone; it does the **inverse**: when a *protected* role is mentioned it sets `role.mentionable = false` for `autoBlockMinutes` (default 60, max 43200 = 30 days) and restores it via a 1-minute sweep. Analytics counts mentions per role per UTC day.
- The real abuse vector is **mention-suppression DoS**: any member can silence a protected role by mentioning it, and can keep re-silencing it every time the block expires. There is no per-user cooldown, no per-author authority check (no moderator bypass), no cap on roles silenced per message, no per-guild global cap, and no rate limiter at all — so no rate-limit tests exist either.
- Disabling or uninstalling the module leaves already-silenced roles silenced forever: the sweep is gated behind `modules.isEnabled`, nothing restores on `onUnload`, and the block record expires 30 days later.
- Hot path is bad: one message mentioning N protected roles performs N sequential `PATCH /guilds/roles` + N log sends + N lock/DB round-trips inline on `MessageCreate`.
- Config is written by two incompatible writers: the slash command stores `{roleId, autoBlockMinutes}[]`, the dashboard `multi-role` field stores `string[]`. Any dashboard save wipes all per-role overrides.
- No core overlap: nothing in `modules/roles/*` or `modules/role-menus` toggles `mentionable`; `modules/shared/backup-store` is the only other writer. The addon is genuinely unique — the duplication is *within* the addon.

## Findings

### F1 — Any member can silence a protected role; add throttles, authority bypass and a hard cap

- Severity: high
- Category: security
- Where: `listeners/messageCreate.ts:38-72`; `protection.ts:126-219`; `config.ts:11`; `commands/rolementions.ts:575-582`
- Problem: `messageCreate` sees a mention of a protected role and calls `applyBlock` with no check on who wrote the message. A single member can make `@Staff`/`@Announcements` non-mentionable for 60 minutes, and repeat it every hour forever; with the `/protect … minutes` maximum or `autoBlockMinutes=43200` a guild can be silenced for 30 days. Nothing limits how many protected roles one message silences, nothing limits blocks per guild, there is no bypass for staff, and no cooldown — so the module is a free griefing tool against the guild's own announcement roles, and the triggering author is never recorded, so the griefer is invisible.
- Fix: in `messageCreate`, before any `applyBlock`: (1) skip messages from authors with `ManageRoles` or a `mod.rolementions` permit (`hasPermitAccess`) — a documented moderator bypass; (2) `claimCooldown(services, "rolementions:trigger:${guildId}:${userId}", 60_000)` so one member cannot re-trigger within a minute; (3) cap `protectedMentions` to a configurable `maxRolesPerMessage` (default 3) and log the truncation; (4) add a per-guild `incrBounded` guard so at most N roles can be blocked concurrently, falling back to a log-only alert; (5) set the default `autoBlockMinutes` to ≤15 and cap `MaxAutoBlockMinutes` at 1440 unless the admin explicitly opts into longer. Record the triggering author id in the block record and emit a `services.modlog` case so admins can act.
- Effort: M
- Confidence: high
- Dedupe-key: rolementions-unauth-block-dos

### F2 — Disabling or uninstalling the module permanently silences roles

- Severity: high
- Category: bug
- Where: `tasks/sweep.ts:15`; `index.ts:26`; `data.ts:181-184`
- Problem: The only restore path is the sweep, and the sweep `continue`s for guilds where `modules.isEnabled` is false. Toggling the module off (or uninstalling the addon, which cascades `module_data`) therefore leaves every currently blocked role non-mentionable with no code left that can restore it. `onUnload` is empty, there is no `dataLifecycle`/disable hook, and the record's TTL is `expiresAt + BlockSafetyTtlMs` (30 days) — after which even the evidence is gone.
- Fix: make disable a two-phase operation. Add a `reconcileAll`/`restoreAllForGuild` call on the module-disable path (module host should expose an `onGuildDisable`/`onUnload(guildId)`; if it does not, that is a `CROSS:` module-kit gap worth adding), and have `sweep` restore expired blocks **even for disabled guilds** (only the *granting* of new blocks should respect `isEnabled`). On `onUnload` with no guild context, restore nothing but log a warning listing guilds with live blocks. Do not rely on TTL as cleanup.
- Effort: M
- Confidence: high
- Dedupe-key: module-disable-leaves-role-state

### F3 — `MessageCreate` does N sequential Discord writes and N log sends per message

- Severity: high
- Category: perf
- Where: `listeners/messageCreate.ts:58-72`; `protection.ts:92-98`, `protection.ts:206-216`
- Problem: The `for` loop `await`s `applyBlock` per protected role; each iteration takes a distributed lock, reads the block, PATCHes the role, writes the DB, `channels.fetch`es the log channel (an API call) and sends a card. A message pinging 20 protected roles = 20 sequential HTTP writes + 20 fetch + 20 cards inline in the gateway event handler, which also re-orders the user's own mentions into 20 log messages. Same pattern in `restoreBlockLocked`, which `fetch`es the log channel on every event instead of using `guild.channels.cache`.
- Fix: coalesce — collect the roles to block, do one `applyBlock` batch (or `mapWithConcurrency(…, 2, …)`), emit exactly one digest card ("3 roles silenced for 60m") and resolve the log channel from `guild.channels.cache` first. Cap the batch per F1.
- Effort: M
- Confidence: high
- Dedupe-key: rolementions-per-message-fanout

### F4 — Crash between `setMentionable(false)` and the record write leaves unrecoverable silence

- Severity: medium
- Category: bug
- Where: `protection.ts:165-204`
- Problem: The role is mutated first and the intent record is written afterwards; the in-process rollback only covers a `setBlock` *rejection*, not a process kill/pod eviction in between. Result: a role that is non-mentionable with no record, which the sweep cannot find, and no startup reconciliation exists (a startup scan cannot distinguish it from an intentionally non-mentionable role either).
- Fix: write the intent first (`pending: true`), then PATCH, then flip to applied. `sweep`/startup treats `pending` records older than a few minutes as "restore to `previousMentionable`". This also gives F2 a discoverable work list.
- Effort: M
- Confidence: medium
- Dedupe-key: role-write-before-intent

### F5 — Dashboard saves wipe every per-role `autoBlockMinutes` override

- Severity: medium
- Category: coherence
- Where: `manifest.json:20-26`; `config.ts:19-25`; `commands/rolementions.ts:312-323`; `apps/dashboard/src/lib/server/moduleConfig.ts:61`
- Problem: `multi-role` fields are parsed as `z.array(IdSchema)` (plain `string[]`), while `/rolementions protect role minutes:1440` persists `[{ roleId, autoBlockMinutes: 1440 }]`. Saving the module settings in the dashboard (even just the log channel) rewrites `protectedRoleIds` as strings and silently resets all overrides to `autoBlockMinutes`. The `z.preprocess` at `config.ts:19-24` exists only to swallow that lossy shape, and the dashboard cannot display or edit overrides at all — the manifest description promises a feature the UI cannot configure.
- Fix: delete the per-role override (one guild-wide `autoBlockMinutes` is enough and is the only thing the dashboard can express), or introduce a real `multi-role-duration` field type handled in both `apps/dashboard` and `src/admin/panel/moduleSettings.ts`. Prefer deletion: it removes `ProtectedRoleSchema`'s preprocess, `findProtectedRole`'s override branch and the `minutes` slash option.
- Effort: S
- Confidence: high
- Dedupe-key: multi-role-object-vs-string

### F6 — `previousMentionable` is invariantly `true`; dead branch and dead field

- Severity: medium
- Category: bloat
- Where: `protection.ts:152-163`, `protection.ts:93`; `commands/rolementions.ts:483-490`; `data.ts:100`
- Problem: `applyBlock` returns early when `!role.mentionable`, so at `protection.ts:163` `previousMentionable` is always `true`. Consequently `if (role.mentionable !== block.previousMentionable)` is always true, the `"not mentionable"` text in `/rolementions unblock` is unreachable, and the schema field plus the `RoleView`-style "State" line in `buildRestoreCard` are dead.
- Fix: delete `previousMentionable` from `BlockRecordSchema`, set the role mentionable unconditionally on restore, and simplify the unblock copy.
- Effort: S
- Confidence: high
- Dedupe-key: rolementions-dead-previous-mentionable

### F7 — Three copies of the same "top mentions" composition

- Severity: medium
- Category: bloat
- Where: `commands/rolementions.ts:89-131` (`showTop`), `commands/rolementions.ts:197-256` (`showStats`), `listeners/statsPagination.ts:75-100`
- Problem: `[...counts].map(roleName).sort(count desc, id asc)` plus `totalMentions` reduce is copy-pasted three times, and `showTop` is `showStats` with a different limit. `showStats` even rebuilds the same card twice.
- Fix: one `buildTopEntries(services, guild, counts)` in `data.ts`/`ui.ts`; delete `showTop` and let `stats` take the `limit` option; the pagination listener calls the same builder. Removes ~60 LOC.
- Effort: S
- Confidence: high
- Dedupe-key: rolementions-top-stats-dup

### F8 — Sweep issues one `module_data` scan per guild per minute

- Severity: low
- Category: perf
- Where: `tasks/sweep.ts:13-42`
- Problem: Every minute, for every guild the bot is in, `listBlocks` runs a `module_data` `findMany` even in the (normal) case where no guild has a block. `list()` already supports omitting `guildId`.
- Fix: one query without `guildId` (`list({ moduleName, key: "block", limit: 5_000 })`), group by `entry.guildId`, then only fetch guilds that actually have live blocks.
- Effort: S
- Confidence: high
- Dedupe-key: sweep-per-guild-scan

### F9 — `rolementions` command and its pagination buttons have no cooldown/concurrency

- Severity: low
- Category: perf
- Where: `commands/rolementions.ts:493-596`; `listeners/statsPagination.ts:72-119`
- Problem: `CommandDefinition` sets no `cooldownSeconds`/`concurrency`, and every pagination click re-runs a full `getTodayCounts` (all of the day's role keys for the guild) plus a card rebuild. Holding `next` on a busy guild is an uncapped DB read loop. Contrast: AGENTS §5 asks for `requiredPermit`/`cooldownSeconds`/`concurrency` on command definitions.
- Fix: add `cooldownSeconds: 3, concurrency: 1` to the command and a `claimCooldown(services, "rolementions:stats:${guildId}:${userId}", 1_500)` in the button handler; cache the day's counts per guild for ~30s (`services.cache.getOrLoad`) and invalidate on `reset`.
- Effort: S
- Confidence: medium
- Dedupe-key: stats-pagination-unthrottled

### F10 — Shim/duplication cleanup in `protection.ts` and `index.ts`

- Severity: low
- Category: bloat
- Where: `protection.ts:9`, `protection.ts:53-57`; `index.ts:23-25`; `data.ts:114-148`
- Problem: `export { resolveManageableRole }` is a pure re-export so `commands` can import the module-kit helper from a local file (AGENTS §9 "zero shims"). Local `resolveRole` re-implements `resolveManageableRole`'s cache→fetch step. `onLoad() { return [] }` is a no-op. `invalidateBlockCache`/`getBlock` branch on `services.cache?` although `NamespacedCache` is always supplied by the host and the only `undefined` case is the test's own `withCache: false` axis.
- Fix: import `resolveManageableRole` from `@lumi/module-kit` in the command, delete the re-export and `resolveRole`; delete `onLoad`; drop the `withCache` test knob and the `if (services.cache)` branches.
- Effort: S
- Confidence: high
- Dedupe-key: rolementions-reexport-shim

### F11 — Tests cover only counters and the lock; the abuse path is untested

- Severity: low
- Category: test
- Where: `tests/rolementions.test.ts:183-298`
- Problem: Four tests: `recordRoleMentions` counters, `readConfig` caching/fallback, `getBlock` negative caching + `applyBlock`/`restoreBlock` happy path. Nothing covers `messageCreate`, `sweep`/`reconcileBlock`, `statsPagination` customId parsing, or permission gating. The brief's "are rate limits covered?" answer: there are no rate limits in the code, so there is nothing to test — that absence is the finding (F1). Missing cases that matter: (a) a protected mention from an author with `ManageRoles` must not block (once F1 lands); (b) second mention inside the cooldown must not block; (c) a message pinging 3 protected roles yields exactly one log card and ≤ `maxRolesPerMessage` PATCHes; (d) `applyBlock` on `@everyone`, an integration-managed role, and a role at/above the bot's highest role all fail with the module-kit reason; (e) a block whose restore throws keeps the record and is retried; (f) sweep restores an expired block for a **disabled** guild (F2); (g) dashboard-shaped `["id"]` config round-trips without losing an override — or, after F5, is rejected.
- Fix: add the seven cases above at `tests/rolementions.test.ts` using the existing `makeFakeGuild` helper, extended with a `members.me.permissions.has` that can deny `ManageRoles`.
- Effort: M
- Confidence: high
- Dedupe-key: rolementions-missing-tests

### F12 — Permission copy exposes permit node names; `list` needs more access than `stats`

- Severity: nit
- Category: ui
- Where: `commands/rolementions.ts:60-68`, `commands/rolementions.ts:632-636`
- Problem: A denied moderator is told "You need the `mod.rolementions` permit" — a developer identifier a non-developer admin cannot act on, and the README repeats the same split (`list` is read-only but requires `admin.rolementions` while `stats`/`top` require only `mod`). A user who can see mention analytics cannot see which roles are protected or currently blocked.
- Fix: copy: "Ask a server admin to grant you the Role Mentions moderator permit." Move `list` under `requireMod` (it exposes no secrets and is the natural companion to `stats`); keep `reset`/`protect`/`unprotect`/`block`/`unblock` admin-only. Also paginate `list` once a guild passes ~10 protected roles or blocks.
- Effort: S
- Confidence: high
- Dedupe-key: permit-node-in-user-copy

## Deletion candidates (table)

| path | reason | risk |
| --- | --- | --- |
| `protection.ts:9` (`export { resolveManageableRole }`) | pure re-export shim so `commands` can import a module-kit helper locally | none; update `commands/rolementions.ts:38-42` to `@lumi/module-kit` |
| `protection.ts:53-57` (`resolveRole`) | duplicates `resolveManageableRole`'s cache→fetch; used only by restore/reconcile | none |
| `index.ts:23-25` (`onLoad` returning `[]`) | no-op lifecycle hook | none |
| `commands/rolementions.ts:89-131` (`showTop`) | `showStats` + a `limit` option is the same function | none after F7 |
| `config.ts:19-25` (`z.preprocess` + `autoBlockMinutes` per role) | dashboard cannot express objects; preprocess only exists to absorb the lossy shape | low; drop the `minutes` option on `/protect` too |
| `data.ts:100` `previousMentionable` + `data.ts:119-122` optional-cache branches | invariant always `true` (F6); cache is always provided | none |
| `tests/rolementions.test.ts` `withCache:false` axis | tests a state the host never produces | none |

## Do-not-touch

- `services.cache?.` / `services.moduleName ??` typing: `ModuleServices.cache` and `moduleName` are declared optional in `packages/module-kit/src/types.ts:133,139`; the guards are correct against the current SDK types. Fix the SDK, not the addon.
- `BlockSafetyTtlMs` (30 days) in `data.ts:8`: intentionally outlives `expiresAt` so a failed restore can still be retried; do not shorten to the block TTL.
- `reconcileBlock` re-PATCHing a role an admin re-enabled: this "drift heal" is the documented behaviour (`README.md:69`), not a bug — but see F1/F2 about giving admins a real bypass.
- `@everyone`/`@here` are out of scope by design: `mentionable` cannot be toggled on `@everyone`, and `canManageRole` rejects it (`packages/module-kit/src/helpers.ts:263`). Only note that analytics also ignores `@everyone` mentions.
- No `dataLifecycle`: correct — only role ids/counts are stored, no user data (`manifest.json:47`).
- Pagination customId parsing in `listeners/statsPagination.ts:29-47` looks fragile but is correct for snowflake ids (no `:` can appear), and the `userId` ownership check is the right gate.

## Long tail

- `commands/rolementions.ts:177-186`: `Promise.all` over every counted role in `reset` — unbounded fan-out; use `mapWithConcurrency(…, 5, …)`.
- `commands/rolementions.ts:139`: `listBlocks` fetches at most 5 000 rows with no pagination and renders all of them in one card (`listProtection` can exceed the 4 000-char card limit).
- `data.ts:30-41`: `recordRoleMentions` runs N `moduleData.incr` writes on the message path before any gating; batching them into one `module_data` upsert would remove N-1 round-trips.
- `data.ts:57`/`:83`/`:159`: `limit: 5_000` matches `MaxLimit` exactly, so the first guild that exceeds it truncates silently with no `hasMore` signal.
- `tasks/sweep.ts:29`: `mapWithConcurrency(blocks, 3, …)` is fine, but `reconcileBlock`'s API writes are still unbounded per guild across replicas (lock only covers a single role).
- `protection.ts:266-267`: `if (!check.ok) return;` silently abandons drift heal when the bot lost `Manage Roles` — no log, every minute, forever (contrast `protection.ts:278-283` which does log).
- `config.ts:77-79`: `invalidateTypedConfig` failure is swallowed (`catch(() => undefined)`) while `saveConfig` still reports success — a stale config survives a write.
- `README.md:32-34`: documents that `list` requires admin; if F12 lands, update it in the same change.
