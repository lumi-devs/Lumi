# addon-booster-roles — Booster Roles addon (3 969 LOC)

Scope: `lumi-addons/booster-roles/**` (all .ts, manifest.json, README.md) + core `packages/db/src/helpers/moduleData.ts`, `packages/module-kit/src/helpers.ts`, `packages/ui/src/panels.ts`, `src/core/permitNodes.ts` | Files: 13 ts (+manifest, README) | LOC: 3 969

## Summary (max 6 bullets)

- Feature inventory: create/rename/recolour/delete own role (core value), share to N members, unshare/renounce, grace period + 15-min sweep, showcase announce, moderation log, blacklist (3 subcommands), admin stats/list/info/delete/delete-role. Roughly **45 % of the code exists only for "share my role with friends"** (`shares` array, per-user `shared` index, `pendingRemovals` retry machine, renounce/unshare flows, member-remove listener, share cleanup on delete).
- The addon is **clean on the data boundary**: only `services.helpers.moduleData` (12 call sites), no raw Prisma/Redis, no `EmbedBuilder`, Components V2 everywhere. The `services.helpers` raw-Prisma issue from the module-kit slice does **not** occur here.
- Two genuine lifecycle bugs: a **failed config read silently degrades to defaults and starts deleting role-based boosters' roles**, and **partial `GuildMember`s make real boosters look ineligible** (immediate deletion when `graceHours: 0`).
- One serious scale bug: every role deletion can trigger a **full `guild.members.fetch()`** of the guild; `LEAN_MEMORY` defaults make the "cache is complete" guard almost never true.
- Records for roles the bot can no longer manage are **never cleaned and never backed off** — permanent 15-minute retry loop per record.
- `listRoleRecords` scans the wrong key prefix, so at ≥5 000 rows a guild silently stops being swept; stats/list under-report too. Tests are largely theatre (constant assertions, `expect(true).toBe(true)`).

## Findings

### F1 — Do not fall back to schema defaults when config read fails (it triggers role deletion)

- Severity: critical
- Category: bug
- Where: `lumi-addons/booster-roles/config.ts:24-37`, consumed at `tasks/sweep.ts:46-49`, `tasks/sweep.ts:80-89`, `listeners/member-update.ts:55`
- Problem: `getConfig` catches every error and returns `ConfigSchema.parse({})`. With defaults `qualifyingRoleIds: []` a guild whose boosters qualify via a **role** (not native boost) suddenly has every owner `!isEligible`, so `sweepRole` sets `graceUntil = now + 24h` and 24 h later deletes every custom role; with `graceHours: 0` it deletes on the next 15-minute tick. One bad stored value (`qualifyingRoleIds` not an array → zod failure) or one DB/Redis blip is enough. `readTypedConfig` already logs and rethrows (`packages/module-kit/src/helpers.ts:94-105`), so this is a second, destructive fallback.
- Fix: make `getConfig` throw (delete the try/catch) and add a guard in `sweepGuild`/`sweepRole`/`member-update` that aborts the guild's pass when config load fails — fail closed (do nothing) instead of fail-open-to-defaults.
- Effort: S
- Confidence: high
- Dedupe-key: config-default-fallback-destructive

### F2 — Evaluate eligibility on a resolved member, not the partial from `guildMemberUpdate`

- Severity: high
- Category: bug
- Where: `lumi-addons/booster-roles/listeners/member-update.ts:20-26`, `listeners/member-update.ts:55`, `listeners/member-update.ts:76-101`
- Problem: `getProductionClientOptions` enables `Partials.GuildMember` (`packages/clustering/src/cachePolicy.ts:57-63`) and `LEAN_MEMORY` keeps the member cache thin, so `newMember` can be a `PartialGuildMember` with `premiumSinceTimestamp` undefined and an empty `roles.cache`. `isEligible(newMember, config)` then returns false and the handler starts a grace countdown — or deletes the role outright when `graceHours <= 0` — for a member who is actively boosting. The parameter is even typed `GuildMember`, hiding the case.
- Fix: at the top of the handler, `const member = await resolveMember(newMember.guild, newMember.id); if (!member) return;` (fetch on cache miss) and use `member` for `isEligible`, `roles.add` and the share re-grant loop.
- Effort: S
- Confidence: medium
- Dedupe-key: partial-member-eligibility

### F3 — Never fan out `guild.members.fetch()` to find role holders

- Severity: high
- Category: perf
- Where: `lumi-addons/booster-roles/roles.ts:556-577` (guard at `:562-564`), called from `roles.ts:621` and `roles.ts:626`
- Problem: `guild.members.cache.size >= guild.memberCount` is the only thing preventing a full member fetch, and under the default lean-memory cache that is essentially never true — so every grace-expiry deletion tries to download every member of the guild (25k-member guilds included) before falling back. On the `!roleCheck.ok` path this repeats forever (see F4). It also fills the member cache and defeats lean memory.
- Fix: delete the role only via `member.roles.remove` for `record.ownerId` + `record.shares` + `record.pendingRemovals` (bounded, already known), and when the role cannot be deleted, leave the Discord role alone and let the log card say so — do not enumerate the guild.
- Effort: M
- Confidence: high
- Dedupe-key: strip-role-full-member-fetch

### F4 — Stuck records: an unmanageable role is retried forever with no cleanup or backoff

- Severity: high
- Category: bug
- Where: `lumi-addons/booster-roles/roles.ts:613-641` (branch `:623-627`, cleanup gate `:637`), driver `tasks/sweep.ts:68-92`
- Problem: when `resolveManageableRole` fails but the role still exists (anchor/owner role moved above the bot, `Manage Roles` revoked), the code strips holders, sets `shouldCleanup = false`, and returns `false` — the `RoleRecord` is never deleted or marked, so the sweep retries the same record (each time attempting the full member fetch from F3) every 15 minutes forever. Nothing is logged, so the orphan is invisible.
- Fix: add a `failedAttempts`/`unmanageableAt` field (or delete the record and write one log line), stop retrying after N attempts, and emit a single `logChannelId` card so an admin can fix hierarchy and re-run.
- Effort: M
- Confidence: high
- Dedupe-key: unmanageable-role-infinite-retry

### F5 — `listRoleRecords` filters by the wrong prefix and silently truncates

- Severity: medium
- Category: bug
- Where: `lumi-addons/booster-roles/data.ts:8`, `data.ts:221-239`
- Problem: `prefix: "role"` is applied to the **key** column (`packages/db/src/helpers/moduleData.ts:849-854`), so it matches both `role` and `roles` records — every per-user index row is fetched, parsed with zod and thrown away at `:234`. Because the query is capped at `limit: 5_000` (`MaxLimit`) and ordered by targetId, any guild with ≥5 000 role+index rows gets a truncated role list: those roles are never swept, never cleaned, and `admin stats`/`list` under-report.
- Fix: replace `prefix: RoleListPrefix` with `key: RoleKey`, delete `RoleListPrefix`, and paginate with the `after` cursor instead of relying on one 5 000-row page.
- Effort: S
- Confidence: high
- Dedupe-key: listrole-prefix-truncation

### F6 — Blacklist admin page has no permit check

- Severity: medium
- Category: security
- Where: `lumi-addons/booster-roles/interactions.ts:433-451`, permit only enforced in `commands/boosterrole.ts:473-484`
- Problem: `admin-blacklist-page` is dispatched before any `hasPermitAccess(services, interaction, PermitNode)` call. Any user holding a stale blacklist card (or a card from when they still had the permit) can keep listing blocked members, their moderators and reasons indefinitely; the slash command is the only place the permit is enforced, contrary to the module-kit rule that component handlers re-check.
- Fix: inside the `admin-blacklist-page` branch, `if (!(await hasPermitAccess(services, interaction, PermitNode))) return ephemeral deny;` before `listBlacklist`.
- Effort: S
- Confidence: high
- Dedupe-key: booster-blacklist-component-permit

### F7 — `admin delete-role` can force-delete any role the bot can manage

- Severity: medium
- Category: security
- Where: `lumi-addons/booster-roles/commands/boosterrole.ts:180-258` (guards `:207-220`, fallback delete `:233-238`)
- Problem: the only exclusions are the configured anchor/qualifying roles. If no `RoleRecord` exists for the given role, the command deletes the Discord role directly — so a holder of `roles.boosterroles` (a "manage booster cosmetics" permit) can delete arbitrary member/permission roles, e.g. `Staff`. The permit is far weaker than what the action can do, and the command name says "booster role".
- Fix: require a `getRoleById` record, drop the `else` force-delete branch entirely, and keep `admin delete <user>` as the only user-facing deletion path.
- Effort: S
- Confidence: high
- Dedupe-key: delete-role-arbitrary-role

### F8 — Cut the sharing feature (or make it explicit that it is the addon's second product)

- Severity: medium
- Category: bloat
- Where: `roles.ts:377-448` (`shareRoleWithMember`), `roles.ts:450-494` (`removeShareFromRole`), `roles.ts:496-531` (`retryPendingRemovals`), `roles.ts:533-554` (`removeUserFromShares`), `listeners/member-remove.ts:11-37`, `data.ts:16` + `data.ts:323-343`, `interactions.ts:233-392` (share/manage/unshare/renounce), `ui.ts:169-253`
- Problem: ~1 700 LOC (43 %) and 6 of 7 config fields exist so one member can give their personal role to up to 25 others: `shares`, a second per-user index, a `pendingRemovals` rollback machine, two extra select menus, a whole listener, share-stripping in delete, and share fan-out in the sweep. The feature also makes role identity meaningless (several members share one "personal" role) and is the source of every rollback path in the addon.
- Fix: delete sharing (and `pendingRemovals` with it). If it is a product requirement, keep only `shares` + assign/remove, drop `pendingRemovals`/`member-remove` retry machinery and rely on the existing 15-minute sweep for convergence.
- Effort: L
- Confidence: medium
- Dedupe-key: booster-role-sharing-bloat

### F9 — Collapse the 8 admin subcommands into the standard admin panel surface

- Severity: low
- Category: bloat
- Where: `lumi-addons/booster-roles/commands/boosterrole.ts:44-130` (`runList`, `runInfo`, `runStats`), `:334-345`, `:356-447`
- Problem: `stats`, `list` and `info` are three renderings of the same `listRoleRecords` scan with overlapping copy; `blacklist-list` duplicates `buildBlacklistPageCard` already reachable from a button. 8 subcommands + ~220 LOC of option plumbing for what core role modules expose as an `admin.ts` panel. Nothing here is reachable from the dashboard.
- Fix: keep `admin stats` as one card that embeds the role list and blacklist link; move the rest to an admin panel (this is the argument for F10).
- Effort: M
- Confidence: high
- Dedupe-key: booster-admin-subcommand-sprawl

### F10 — Promote this addon to first-party `modules/roles/boosterroles`

- Severity: medium
- Category: coherence
- Where: `lumi-addons/booster-roles/index.ts:100`, `config.ts:6`, `manifest.json:6`
- Problem: it is category `Roles`, and it is the **only** source of the top-level `roles` permit namespace (`src/core/permitNodes.ts:29-56` auto-adds `roles.*` from addon `permitNodes`), so uninstalling the addon orphans every permit granted on `roles.*`. Meanwhile core ships `modules/roles/{autorole,bulkrole,voiceroles}` with `admin.ts` panels and dashboard config; this addon — 4× larger than any of them — is stuck with slash-command admin and a generic config form.
- Fix: move to `modules/roles/boosterroles/` with an `admin.ts` panel (role browser, blacklist, delete), keeping `ModuleName`/`configKey`. If it must stay an addon, rename the permit node to `addons.boosterroles` so it cannot own a first-party namespace.
- Effort: M
- Confidence: high
- Dedupe-key: booster-first-party-promotion

### F11 — Delete the constant-assertion "tests"; cover the lifecycle instead

- Severity: medium
- Category: test
- Where: `tests/roles.test.ts:352-385`, `tests/roles.test.ts:387-402`, `tests/roles.test.ts:404-423`, `tests/data.test.ts:81-155`
- Problem: 7 of the 42 assertions test nothing (`expect(true).toBe(true)`, `expect(shares.length >= maxShares).toBe(true)`, re-testing `Math.max`), and `data.test.ts` only covers cache/negative-cache and index locking. Untested: grace start/clear/expiry transitions, `deleteBoosterRoleUnlocked` on the unmanageable path (F4), eligibility with `premiumSinceTimestamp` vs qualifying roles, `listRoleRecords` truncation (F5), `removeShareFromRole` rollback into `pendingRemovals`, and `dataLifecycle.deleteUserData` guild fan-out.
- Fix: delete lines 352-423 of `roles.test.ts`; add table-driven tests for the grace state machine and the unmanageable-role branch using `createMockModuleServices` with a fake `Guild`/`GuildMember`.
- Effort: M
- Confidence: high
- Dedupe-key: booster-fake-tests

### F12 — Drop the showcase announcement

- Severity: nit
- Category: bloat
- Where: `lumi-addons/booster-roles/interactions.ts:76-95`, `manifest.json:28-39`, `config.ts:11`
- Problem: a config field, a manifest field, a channel fetch and an extra card per creation, purely to advertise "boost the server". It is the least-used surface of the module and the only feature that sends unsolicited public messages.
- Fix: delete `showcaseChannelId` end-to-end (schema, manifest entry, README table row, `announceCreation`).
- Effort: S
- Confidence: medium
- Dedupe-key: booster-showcase-channel

## Deletion candidates (table)

| path | reason | risk |
|---|---|---|
| `tests/roles.test.ts:352-423` | constant assertions + `expect(true).toBe(true)`; test no production code | none |
| `roles.ts:496-531`, `data.ts:16`, `:473-489`, sweep/listener retry calls | `pendingRemovals` rollback machine; the 15-min sweep already converges drift | low — unshare failure then converges within 15 min |
| `roles.ts:377-448`, `:450-494`, `:533-554`, `listeners/member-remove.ts`, `interactions.ts:233-392` | the sharing feature (F8) | product decision; biggest single LOC win |
| `commands/boosterrole.ts:70-101` (`runInfo`) | duplicates `runList`/`runStats` output | low |
| `commands/boosterrole.ts:233-238` | force-delete of arbitrary roles (F7) | intended removal |
| `interactions.ts:76-95`, `config.ts:11`, `manifest.json:28-39` | showcase announcement (F12) | low |
| `roles.ts:97-99` (`colorToHex`) | used only for an audit-log reason string; inline it | none |
| `config.ts:20-22` (`moduleNameOf`) | `services.moduleName ?? ModuleName` fallback; `ModuleName` is the truth | low — mocks must set `moduleName` |
| `data.ts:8` (`RoleListPrefix`) | wrong-key prefix (F5) | none |

## Do-not-touch

- `services.helpers.moduleData` usage (`data.ts`, `index.ts`) — this is the sanctioned addon data path; no raw Prisma/Redis appears anywhere in the addon. Do not "fix" it towards a new abstraction.
- Pagination IDs: `parseInteractionId` `rest[1]` **is** correct for `createPaginationRow`, which emits `<prefix>:prev:<page>` / `:next:<page>` (`packages/ui/src/panels.ts:92-110`). Looks off by one, is not.
- `setPosition(Math.max(1, anchor.position))` (`roles.ts:280`) — Discord renumbers, so the new role lands directly *below* the anchor. Intended.
- `guildMemberRemove` **not** deleting the owner's record — grace + sweep handle it deliberately.
- `reserved name` stripping only for the `@everyone`/`@here` check while returning the raw `@`-prefixed name — deliberate, tested behaviour.
- No reconciliation needed for "boosted while the bot was offline": creation is user-initiated and existing records are re-checked every 15 minutes by `sweepRole`.
- No remaining `EmbedBuilder` / `embeds:` in this addon; all replies are `@lumi/ui` cards with `MessageFlags.Ephemeral`.
