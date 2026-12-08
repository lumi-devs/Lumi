# mod-menu — Role Menus module (menus, selection, temp roles, authoring UI)

Scope: `modules/role-menus/menu/**`, `agents/domains/role-menus.md`, plus read-only context: `modules/shared/{lock,roles}.ts`, `packages/db/src/helpers/roleMenus.ts`, `packages/db/prisma/schema.prisma` (RoleMenu*), `src/admin/panel/{registry,roles/*,moduleSettings}.ts`, `src/index.ts`, `apps/dashboard/src/lib/server/features.ts`, `tests/unit/role-menus-*.test.ts` | Files: 26 | LOC: 3704 (module) + ~600 context

## Summary (max 6 bullets)

- **`admin.ts` (1143 LOC) is unreachable dead code.** No file imports it, the module never sets `admin:` in `defineModule`, and `AdminRegistry.moduleAdmins` is never populated — so `/config role-menus` (as documented) cannot open it. The whole module-admin registration mechanism is inert.
- Three interaction implementations: buttons + selects share `handleComponent`; reactions are a parallel pipeline with inverted semantics (remove = revoke), no ephemeral replies (DM fallback), and no way to keep reaction state in sync with roles. Kill reactions.
- Selects are treated as toggles (same planner as buttons) although a select menu is an absolute set; members cannot see or clear their current selection.
- Role changes are applied one REST call per role under a 15 s lock, non-atomically; a mid-plan failure leaves roles half-applied with temp-role rows already deleted.
- The temp-role sweeper takes no lock and `role_menu_temp_roles` has no `groupId`, so it can strip a role a member just re-selected.
- The dashboard is a fourth write path with different limits (≤50 selections, 365-day temp), no `role-menus:group:` cache invalidation, and no posted-message or temp-row cleanup.

## Findings

### F1 — Delete `modules/role-menus/menu/admin.ts` (1143 LOC of never-executed code) and the inert module-admin registry path
- Severity: critical
- Category: bloat
- Where: `modules/role-menus/menu/admin.ts:91`, `:703`, `:1100`; `modules/role-menus/menu/index.ts:11-33` (no `admin` field); `packages/module-kit/src/index.ts:51,54`; `src/core/modules.ts:692`; `src/index.ts:255`; `src/admin/panel/registry.ts:32,38,67-78`; `src/admin/panel/roles/{index,actions,modals}.ts`; `src/admin/panel/roles/shared.ts:25-29`
- Problem: `roleMenuCreateModal`/`renderRoleMenusPanel`/`handleRoleMenusAction` are exported but no file imports this module, and `ModuleHost` only calls `onAdminContribution` when `definition.admin` exists — no module in `modules/**` sets it (grep for `admin: {` returns nothing), so `adminRegistry.moduleAdmins` is always empty and `getButtons()` always `[]`. The panel described in `agents/domains/role-menus.md:31-38` does not exist at runtime. Evidence of drift inside the dead code: `createRoleMenuGroup` ignores `config.defaultMode`/`defaultMaxSelections`/`defaultTempDurationSeconds` and hardcodes `multiple`/`0` (`admin.ts:172-196,540-548`), unlike the live prefix path.
- Fix: **Delete** `admin.ts`, `src/admin/panel/roles/index.ts`, `actions.ts`, `modals.ts`. Delete `src/admin/panel/roles/shared.ts` after removing its only importers (`role-menus/admin.ts`, `roles/autorole/admin.ts`, `roles/voiceroles/admin.ts` — all dead). Then delete `ModuleAdminDefinition.admin` (`packages/module-kit/src/index.ts:51,54`), `AdminRegistry.moduleAdmins`/`registerModuleAdmin`/the `moduleAdmins` branches (`registry.ts:32,38,67-78`), and `onAdminContribution` (`src/index.ts:255`, `src/core/modules.ts:692`). Authoring stays on `,role-menu` (definition.ts:17-334), which is the only surface that actually works. Update `agents/domains/role-menus.md:31-38`.
- Effort: S
- Confidence: high
- Dedupe-key: module-admin-registry-dead

### F2 — Remove the reaction menu style entirely
- Severity: high
- Category: bloat
- Where: `modules/role-menus/menu/reactions.ts:1-72`; `listeners.ts:135-168,177-233`; `posting.ts:62-67,96-111,177-187,219-228`; `ui.ts:73-78`; `admin.ts:422,1067-1081`; `selection.ts:117-151`
- Problem: reaction menus cost 20 sequential `PUT …/reactions/@me` calls per post (`posting.ts:97-110`) and up to 40 REST calls per refresh (20 DELETE + 20 PUT, `posting.ts:180-186`); every reaction on *any* message in an enabled guild then pays `findMenuMessage` (`service.ts:135-142` → 1 Redis GET, miss → `role_menu_messages` SELECT) plus `findGroupById` before it can prove the message is a menu — ~1k guilds × ~50 reactions/min ≈ 830 Redis GET/s of pure waste, where buttons/selects cost zero I/O for foreign components (`ids.ts:18-29` returns null in memory). Reactions also fetch twice for partials (`listeners.ts:145-148`), cap out at 20 of the 25 available options, cannot reply ephemerally (DM fallback `listeners.ts:196-201`, silently dropped when DMs are closed), and cannot keep reaction state consistent with roles: a refused removal leaves the reaction gone but the role held, and `single`-mode swaps leave stale reactions on the message.
- Fix: **Delete** `reactions.ts`, both reaction listeners, `reactionForOption`, the `reactions` arm of `buildRoleMenuCard`/`validateStyle`, the `RoleMenuStyle` member = `"buttons" | "select"`, and the post-style choice. One versioned migration: `DELETE FROM role_menu_messages WHERE style = 'reactions'` (staff repost). Breaking change, explicitly authorised.
- Effort: M
- Confidence: high
- Dedupe-key: role-menu-kill-reactions

### F3 — Treat select-menu submissions as an absolute selection set, not toggles
- Severity: high
- Category: bug
- Where: `modules/role-menus/menu/ui.ts:99-113`; `listeners.ts:82-97`; `selection.ts:74-95`; `service.ts:351-393`
- Problem: `createStringSelectMenu` renders with `minValues: 1` and no `default:` values, then the handler feeds `interaction.values` into the same toggle planner used by buttons. Members therefore (a) cannot see which roles they currently hold, (b) cannot clear their roles at all when `requireOne` is false (Discord rejects a zero-value submit), and (c) get the opposite of what a select implies — picking a role they already hold *removes* it while leaving other held roles in place.
- Fix: add `planReplace(rules, current, requested)` in `selection.ts` (requested = desired set; diff against `current`; apply `maxSelections`/`requireOne`), route `parsed.kind === "select"` to it in `listeners.ts:82-97`, and render `default: currentOptionRoleIds(member, options)` per option in `ui.ts:105-110`. Keep the toggle planner for buttons only.
- Effort: M
- Confidence: high
- Dedupe-key: role-menu-select-toggle-semantics

### F4 — Apply role plans in one call per direction with rollback; the current per-role loop breaks rate limits, the 15 s lock and atomicity
- Severity: high
- Category: bug
- Where: `modules/role-menus/menu/service.ts:304-339` (`:307-316` per-role await, `:317-329` error path), `:359-362` (15 s lock)
- Problem: a 25-option plan issues 25 sequential `roles.remove` + 25 `roles.add` calls — Discord's per-guild member-role bucket is ~1 op/s, so a select-all exceeds the 15 000 ms lock TTL and a second click re-enters the critical section while the first is still mutating. On any mid-plan failure the handler returns before building `removed`/`added`, so the caller never learns which roles were changed, and temp-role rows for already-removed roles were deleted (`:310`) — the member is left half-converted from temporary to permanent with no recovery path.
- Fix: `member.roles.remove(plan.removeRoleIds)` / `member.roles.add(plan.addRoleIds)` (array form = one REST call each); on add failure re-add `removed` and return a partial-change message listing what was applied; write/clear temp rows only after the role calls succeed; raise the lock TTL above the worst-case request time or split the plan.
- Effort: M
- Confidence: high
- Dedupe-key: role-menu-non-atomic-plan

### F5 — Lock the temp-role sweeper against live selections (add `groupId` to `role_menu_temp_roles`)
- Severity: high
- Category: bug
- Where: `modules/role-menus/menu/temp-roles.ts:23-27`; `service.ts:359-362` (lock key); `packages/db/prisma/schema.prisma:504-514`
- Problem: the sweeper claims (deletes) an expired row and then removes the role with no lock, while `applyRoleSelection` serialises on `role-menu:{guild}:{member}:{group}`. Interleaving: sweep claims row for role R → member re-submits R in `multiple` mode with `autoToggle` off → plan is a no-op and `recordTempRole` recreates R with a fresh expiry (`service.ts:331-339`) → sweep then removes R anyway, leaving a member without a role the DB still tracks. The sweeper cannot take the same key because the row has no group id.
- Fix: add `groupId` (and `optionId`) to `RoleMenuTempRole` via one versioned migration; in `sweepGuild`, acquire `tryWithLock('role-menu:{guild}:{user}:{group}')` first, skip on `busy` (row stays for the next minute), *then* claim and remove.
- Effort: M
- Confidence: medium
- Dedupe-key: temp-role-sweep-race

### F6 — Stop swallowing temp-role write failures
- Severity: medium
- Category: bug
- Where: `modules/role-menus/menu/service.ts:240-247`, `:233-236`, `:250-259`
- Problem: `recordTempRole`'s upsert failure is logged and ignored, so the member keeps the role permanently while every surface claims it expires; the symmetric `.catch(() => undefined)` on delete leaves stale rows that later strip a role the member was told was permanent. Temporary roles have no reconciliation job, so this is invisible until a member reports it.
- Fix: make `applyPlan` return `ok: false` with "roles updated but expiry tracking failed — ask staff" and re-delete the just-added role, or retry the upsert once; log at error level.
- Effort: S
- Confidence: high
- Dedupe-key: temp-role-record-swallow

### F7 — Collapse the duplicated group CRUD/summary into one service layer
- Severity: medium
- Category: coherence
- Where: `modules/role-menus/menu/admin.ts:466-492` vs `commands/groups.ts:220-250` (`deleteGroup`); `admin.ts:72-89` vs `commands/shared.ts:134-148` (`groupSummary`); `admin.ts:531-701` vs `commands/groups.ts:24-218` (create/edit validation); `admin.ts:761-855` vs `commands/options.ts:15-142` (add-option validation)
- Problem: the same operation is implemented twice with divergent behaviour — the two `deleteGroup`s differ only in return type, the two `groupSummary`s format differently, option creation in the panel hardcodes `label: role.name, emoji: null, description: null` (`admin.ts:832-839`) while the command path accepts label/emoji/description (`options.ts:114-131`), and role-eligibility checks are a hand-rolled 8-branch ternary in the panel (`admin.ts:784-798`) versus ordered early returns in the command.
- Fix: create `menu/repository.ts` with `deleteGroupWithMessages`, `postGroupToChannel`, `addGroupOption(services, group, role, {label,emoji,description})`, `describeGroup`; both authoring paths call it. (Folds away entirely if F1 deletes `admin.ts`.)
- Effort: M
- Confidence: high
- Dedupe-key: role-menu-group-crud-dup

### F8 — Dashboard writes bypass module limits, cache invalidation and message/temp cleanup
- Severity: medium
- Category: coherence
- Where: `apps/dashboard/src/lib/server/features.ts:24-33`, `:203-289` (`:270` raw `deleteMany`, `:259`/`:284` `invalidateGuildConfig` only)
- Problem: dashboard validation allows `maxSelections` ≤ 50 and `tempDurationSeconds` ≤ 31 536 000 while the bot caps at 25 and `MaxTempDurationSeconds = 30d` (`menu/config.ts:4`) — a 1-year temp role silently becomes 30 days (`selection.ts:153-160` clamps), and 26–50 selections are unreachable. It also writes via raw Prisma (no `roleMenus` helper), so `role-menus:group:{guild}:{id}` (`service.ts:47-53`) is never invalidated (up to 60 s of stale mode/temp settings on clicks) and `deleteRoleMenu` cascades DB rows while posted Discord messages stay live with dead buttons and temp rows are orphaned.
- Fix: one RPC route (`role-menus.admin.*`) owned by the module, called by the dashboard; the route reuses `MenuGroup` validation and calls `invalidateGroupCache` + `deleteRoleMenuMessage`. CROSS: dashboard slice.
- Effort: M
- Confidence: high
- Dedupe-key: dashboard-role-menu-bypass

### F9 — Fix copy that points at a slash command that is never registered
- Severity: medium
- Category: ui
- Where: `modules/role-menus/menu/ui.ts:189`; `commands/groups.ts:116,138,214`; `commands/options.ts:139,174`; `agents/domains/role-menus.md:31-38`
- Problem: `roleMenuListCard` footers say "Use /rolemenu post", success cards say "Add roles with `/rolemenu add-option`" and "Run `/rolemenu refresh`", but the command is `prefixOnly: true` (`definition.ts:243-245`, filtered out at `src/core/modules.ts:181,501`) and is invoked as `,role-menu` / `,rolemenu`. Every prompt sends operators to a non-existent slash command.
- Fix: replace with `,role-menu post` / `,role-menu add-option` / `,role-menu refresh` (or derive from the resolved prefix); fix doc lines 31-38 in the same change.
- Effort: S
- Confidence: high
- Dedupe-key: role-menu-stale-slash-copy

### F10 — Make the temp-role sweep batch instead of N+1 per row
- Severity: medium
- Category: perf
- Where: `modules/role-menus/menu/temp-roles.ts:12-51`; `packages/db/src/helpers/roleMenus.ts:98-107`
- Problem: `listExpiredTempRoles` returns up to 100 rows across all guilds with no guild filter, then each row costs a conditional DELETE, a guild fetch, a member fetch and a role-remove REST call (~400 ops/min at the cap), and rows for the first 100 members of a large guild monopolise every sweep. `sweepGuild` is also misnamed — it sweeps all guilds.
- Fix: rename to `sweepAllGuilds`; group rows by `(guildId, userId)`; `guild.members.fetch({ user: userIds })` once per guild, then `member.roles.remove(roleIds)` per member; batch the claims into one `deleteMany({ where: { id: { in } } })` and keep the `expiresAt <= now` guard (F5's lock still per member).
- Effort: M
- Confidence: high
- Dedupe-key: temp-role-sweep-nplus1

### F11 — Test the paths where the bugs live
- Severity: low
- Category: test
- Where: `tests/unit/role-menus-selection.test.ts`, `tests/unit/role-menus-lock.test.ts`, `tests/unit/role-menu-ids.test.ts`
- Problem: coverage is only pure planners and customId round-trips. Nothing exercises `applyPlan` (partial failure, temp-row ordering), `loadReactionContext`, config-default propagation, or dashboard/module divergence — i.e. every finding above is untested.
- Fix: add cases: (1) remove succeeds / add fails → roles restored and result reports partial; (2) sweeper and re-selection racing on the same member (fake lock) → role retained; (3) select submission = absolute set (F3 regression); (4) `>25` options rejected for buttons/select and `>20` for reactions (until F2 lands); (5) group cache invalidated after every mutation path.
- Effort: M
- Confidence: high
- Dedupe-key: role-menu-missing-tests

## Deletion candidates (table)
| path | reason | risk |
| --- | --- | --- |
| `modules/role-menus/menu/admin.ts` (1143) | no importer; module never registers an `admin` definition; registry always empty | low — feature never reached production |
| `src/admin/panel/roles/index.ts`, `actions.ts`, `modals.ts` (25) | no importers | low |
| `src/admin/panel/roles/shared.ts` (146) | only imported by three dead `admin.ts` files | low — move `pageItems/pageButtons/booleanLabel/styleLabel/cut` to `src/admin/panel/common.ts` if another live panel needs them |
| `modules/roles/autorole/admin.ts` (538), `modules/roles/voiceroles/admin.ts` (636) | same dead-registry pattern (out of slice, flagged for their owners) | low |
| `modules/role-menus/menu/reactions.ts` (72) + reaction listeners (`listeners.ts:135-233`) | F2 | medium — breaking, migrate `style='reactions'` rows |
| `selection.ts:162-164` `isTempRoleExpired` | zero call sites (only its own test) | low |
| `reactions.ts:56-59` overflow branch | unreachable: `validateStyle` caps reactions at 20 | low |
| `ModuleAdminDefinition.admin`, `AdminRegistry.moduleAdmins`, `registerModuleAdmin`, `onAdminContribution` | one-implementation interface, never used by any module | low |

## Do-not-touch
- `temp-roles.ts:24-27` claim-before-remove ordering is deliberate (`agents/domains/role-menus.md:95-96`): it prevents a poison row from being retried forever. Fix F5 with a lock, not by reordering the claim.
- `role_menu_messages.groupId` being nullable with `onDelete: Cascade` and `role-menu_messages` being nulled on group delete is intentional so `/config` style orphan records cannot block cleanup — don't make it `NOT NULL`.
- `prefixOnly: true` with a `SlashCommandBuilder` `data` is not dead: the prefix parser builds a synthetic interaction from `data` (`src/core/syntheticInteraction.ts`), so option typing/choices come from it.
- `service.ts:176-209` re-implements the hierarchy checks locally instead of importing `modules/shared/roles.ts` helpers; the duplication is real (long tail) but the local version is the stricter one — consolidate *onto* it, don't replace it with `canActorManageGuildRole`.

## Long tail
- `admin.ts:284` truncates the option list at `MaxGroupOptions = 20` (a dead constant in `src/admin/panel/roles/shared.ts:28`) while groups allow 25 — options 21-25 are invisible in the panel (moot after F1).
- `service.ts:55-84` hand-rolls positive/negative caching with `JSON.parse` + a `"__null__"` sentinel instead of `services.data.custom("role-menus", …)` / `getOrLoad`; two cache idioms in one module.
- No `updateOption` exists, so `role_menu_options.label/emoji/description` are write-once for panel-created options.
- `addOption` never rejects the booster role (`guild.roles.premiumSubscriberRole`) — claiming it grants Nitro perks.
- Deleted Discord roles linger as options with no health pass; members only discover it per-click ("One of this menu's roles no longer exists", `service.ts:296-298`).
- `botMember` is fetched on every apply (`service.ts:280`) although `guild.members.me` caches it.
- `menu/commands/shared.ts:18-30 roleIdsOf` duplicates `modules/shared/roles.ts:15-26` verbatim.
- `menu/service.ts:166-174 fetchMember` duplicates `modules/shared/roles.ts:258-263` (local one is better — uses cache first).
