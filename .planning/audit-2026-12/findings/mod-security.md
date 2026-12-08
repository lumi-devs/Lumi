# mod-security — Security modules (anti-nuke, automod, panic, verification, betrayal, autorecovery, join-gate)

Scope: `modules/security/{antinuke,automod,autorecovery,betrayal,core,join-gate,panic,verification}/**`, `modules/shared/security.ts` (+ cross-slice reads: `modules/shared/{lock,regex}.ts`, `packages/db/src/cache.ts`, `packages/permits/src/repository.ts`, `packages/redis/src/keys.ts`, `src/core/{ConfigService,moduleConfig,modules}.ts`, `apps/dashboard/src/routes/verify/[token]/+page.server.ts`) | Files: 13 | LOC: ~3,405

## Summary (max 6 bullets)

- **Anti-nuke is structurally sound but fails open twice**: it silently disables itself when Redis is absent/erroring (unguarded `setNx`→`false`, `incrBy`→`0`), and it silently falls back to `enabled:false` when a config read throws.
- **The per-action window is the real detection hole**: 21 destructive actions/60 s are allowed before any guard trips, and a nuke that alternates ban→kick→channel-delete→role-delete never trips one. The aggregate counter that would catch this lives in `panic/` and its only effect is a cache flag nobody acts on.
- **Panic mode is a no-op kill switch**: its state is read by exactly one place — automod's heat multiplier. `lumi:lock:module:<guild>:mod` is written by both panic and the dashboard and read by *nothing* in the bot.
- **Automod re-implements Discord native Automod in a per-message JS path** (35 config fields, ~8 Redis round-trips + 1 *uncached* Postgres permit query per message) while native rules do keyword/regex/link/mention-spam server-side for free.
- **`verification` "emoji captcha" is one button click** (no challenge); the web branch (captcha + single-use token + `updateMany usedAt:null`) is the only real verification and is owned by the dashboard, not the module.
- **~580 LOC of `betrayal` + `core` is redundant**: `core/` is a phantom module with an inert enable toggle, `betrayal` is anti-nuke with a second response action.

## Findings

### F1 — Make anti-nuke fail *closed* (or loud) when Redis is missing or erroring
- Severity: critical
- Category: security
- Where: `modules/security/antinuke/index.ts:236-244` (`setNx` gate), `modules/security/antinuke/index.ts:222-227` (`incrementWindow`), `packages/db/src/cache.ts:228-238` (`setNx` returns `false` when `redis` is undefined), `packages/db/src/cache.ts:89-104` (`incrementBy` returns `0` when `redis` is undefined)
- Problem: with no Redis (single-process deploy, or the facade constructed without Redis) `incrementWindow` returns `0`, so `count <= guard.max` returns early; and if it ever passed, `setNx` returns `false` and the handler returns before `applyResponse`. Detection code runs, nothing happens, and nothing is logged. Same shape in `panic/index.ts:84-85` (`setNx` lock → `return false` ⇒ panic never engages) and `betrayal/index.ts:132-137`.
- Fix: at `onLoad`, if `!services.helpers.cache.distributed`, log an error and refuse to report the module as active (surface "degraded: no distributed cache" in `/antinuke` status). For the trigger latch, fall back to an in-process `Set` with a timer instead of returning `false`. Never treat a cache failure as "no threat".
- Effort: M
- Confidence: high
- Dedupe-key: security-fails-open-without-redis

### F2 — Add an aggregate destructive-action guard; anti-nuke's per-action windows are evadable
- Severity: critical
- Category: bug
- Where: `modules/security/antinuke/index.ts:216-227` (window key includes `guard.action`), `modules/security/antinuke/index.ts:40-59` (defaults), `modules/security/panic/index.ts:55-60,144-157` (the guild-wide aggregate counter that has no teeth)
- Problem: each action type gets its own budget, so with default config an attacker gets 5 bans + 5 kicks + 3 channel deletes + 3 role deletes + 3 webhooks = 21 destructive actions in 60 s with zero response, and interleaving action types never accumulates past any single `max*`. The only cross-action counter (`panic`) is guild-wide, has no executor scoping, and merely writes a state blob.
- Fix: keep per-action windows but add one `securityKey("antinuke","total",guildId,executorId)` window with a `maxTotal` (default 5) that routes into the *existing* `applyResponse` path; then delete `panic`'s burst listener (F4). Also account for the response action itself so one executor cannot be counted twice.
- Effort: S
- Confidence: high
- Dedupe-key: antinuke-no-aggregate-window

### F3 — Order anti-nuke's cheap filter before its I/O
- Severity: high
- Category: perf
- Where: `modules/security/antinuke/index.ts:188-215`
- Problem: for **every** audit-log entry in the guild (message deletes, nick/member updates, role updates, invites) the handler does 2 config reads, a Discord REST `guild.members.fetch(executorId)` and a `hasPermit` → `PermitRepository.getPermitChain` (uncached `prisma.permit.findMany`, `packages/permits/src/repository.ts:302-341`) *before* calling `guardFor`, which is pure and free. Most entries are then discarded as unguarded.
- Fix: call `guardFor(entry, config, quarantineRoleId)` immediately after the config read and `return` on `null`; resolve the executor/permit only for guarded entries. Better: resolve `security` config lazily — it is only needed for the permit/trust check. `betrayal/index.ts:96-109` already does this correctly; copy that order.
- Effort: S
- Confidence: high
- Dedupe-key: audit-log-io-before-filter

### F4 — Delete `panic/` or make lockdown real; today it is a 451-LOC placebo
- Severity: high
- Category: bloat
- Where: `modules/security/panic/index.ts:125-158`, `modules/security/panic/state.ts:12,82-93`, only reader `modules/security/automod/index.ts:359-361`; `lumi:lock:module:*` has no reader anywhere (`grep` finds only writers at `panic/state.ts:85,104` and `apps/dashboard/src/lib/server/security.ts:456,477`)
- Problem: `/panic start` reports "Panic Mode Engaged" and changes nothing. Its only observable effect is automod's heat multiplier; `lockModCommands` writes a Redis key no dispatcher consults. It also fires on a guild-wide burst that includes the *owner* and trusted admins (no `isTrusted`/executor filter at `panic/index.ts:132-149`), so an owner cleaning up a raid trips "panic" and DMs themselves. The dashboard independently writes the same key (`startPanicMode`), so there are two owners of one state with no shared code.
- Fix: delete `panic/` and the dashboard `startPanicMode`/`endPanicMode`; move the aggregate detection into anti-nuke (F2). If a lockdown feature is wanted, build it once: a `services.capabilities.provide("security.lockdown")` API that the dispatcher and moderation commands actually consult, owned by anti-nuke.
- Effort: M
- Confidence: high
- Dedupe-key: panic-is-a-noop

### F5 — Fix the permission-grant guard: unconfigurable response + wrong target scope = role-stripping real admins
- Severity: high
- Category: bug
- Where: `modules/security/antinuke/index.ts:138-153`, `modules/security/antinuke/index.ts:36-38` (`SecurityResponseSchema` default `"quarantine"`), `modules/security/antinuke/manifest.json:135-143`, `modules/security/antinuke/index.ts:310-318` (status card advertises settings the panel cannot set)
- Problem: the guard fires on `RoleUpdate` for **any** role, but the manifest text promises "times `@everyone` can be granted dangerous permissions". Response defaults to `quarantine`, which calls `applyQuarantineRoles` → `member.roles.set([quarantine, ...])` and strips every role the bot outranks. `responsePermissionGrant`, `responseVanity` and `responseQuarantineBypass` exist in Zod but are **missing from `configFields`** (manifest has 15 fields, schema has 10 configurable keys), so an operator cannot turn it down to `log` from the panel while `/antinuke` displays "Quarantine". Two permission edits to any role in 60 s silently demotes a second admin.
- Fix: add the 3 missing `configFields`; default `responsePermissionGrant` to `log`; require the changed role to be `@everyone` (or `guild.roles.everyone.id` cross-check) to match the documented contract; and record the pre-quarantine role set (see F6) so the action is reversible.
- Effort: S
- Confidence: high
- Dedupe-key: antinuke-permission-grant-overbroad

### F6 — Anti-nuke responses are destructive and unrecoverable; record the role set before quarantining
- Severity: high
- Category: bug
- Where: `modules/shared/security.ts:192-227` (`applyQuarantineRoles`), `modules/shared/security.ts:214-216` (quarantine flag written with no TTL), `modules/security/antinuke/index.ts:254-263` (recovery flag set even when `outcome === "failed"` or `"logged"`)
- Problem: `roles.set()` removes all roles in one call and the previous set is never stored, so neither the bot nor an admin can undo an erroneous quarantine ("rollback capability" = none). The quarantine flag at `lumi:mod:<g>:quarantine:<u>` has no TTL, so if an admin manually restores roles, `PermitRepository` still treats the member as quarantined forever (`packages/permits/src/repository.ts:341,344`) and denies every permit. Separately, the `recovery` flag is written unconditionally, so a `log`-only or *failed* response still triggers autorecovery's full backup restore when `triggerOnNuke` is on.
- Fix: persist `{roles, at}` to `securityKey("antinuke","pre-quarantine",guildId,userId)` with the same TTL as the window and add `/antinuke restore <user>`; clear the quarantine key in that path. Only set the recovery flag when `outcome === "banned" || outcome === "quarantined"`.
- Effort: M
- Confidence: high
- Dedupe-key: antinuke-irreversible-quarantine

### F7 — Automod's per-message path does a Postgres query; cache the bypass decision and drop the JS filter duplication
- Severity: high
- Category: perf
- Where: `modules/security/automod/index.ts:335-352` (`getSecurityConfig` + inline trusted check + `hasPermit`), `modules/security/automod/index.ts:359-371,210-235` (heat path), `packages/permits/src/repository.ts:302-341` (permit chain is never cached)
- Problem: every message in an enabled guild costs ~8 Redis round-trips (`takeLock` SET+EVAL, `getString/setString` for `last`, `get/set` for `heat`, `get` for panic state, optional `incrBy`) plus one uncached `prisma.permit.findMany` and 2–3 full guild-settings reads (`ConfigService.read` `structuredClone`s the whole settings blob per call, `src/core/ConfigService.ts:54-63`). On a busy guild this is the hottest DB path in the bot, caused by features Discord already provides natively.
- Fix: (a) resolve bypass once per member with `cache.getOrLoad(bypassKey, 60_000, …)` and skip the permit query entirely when the guild has zero whitelist rows; (b) drop `perMessage/perMention/perDuplicate/perSimilar/perZalgo/perEmoji/perAttachment/perFilterHit` from the per-message path in favour of one heat delta; (c) let Discord native Automod rules do keywords/regex/invites/links/mention-spam and keep only heat + escalation + quarantine. That alone removes most of the 35 config fields.
- Effort: L
- Confidence: high
- Dedupe-key: automod-per-message-db

### F8 — Delete the `security/core` phantom module; keep only its config
- Severity: high
- Category: bloat
- Where: `modules/security/core/index.ts:4-23` (no commands/listeners/tasks), `modules/security/core/manifest.json:13-19` (capability `security.config` with zero consumers), `modules/security/core/config.ts:17-28`, `packages/module-runtime/src/loader.ts:627-632` (enablement is per-module, no cascade)
- Problem: "Security Core" is a toggleable module with no behaviour. Disabling it in the panel changes nothing (`getSecurityConfig` never checks enablement), so the GuildModule truth table advertises an off switch that is inert; the `security.config` capability it provides is never resolved by any module (`capabilities.get` has no call sites in `modules/`). Its 51 LOC are 40 LOC of real shared config plus 23 LOC of ceremony.
- Fix: delete `modules/security/core/` and move `config.ts` to `modules/shared/security-config.ts`; drop `"dependencies": {"security": "^2.0.0"}` from `antinuke`, `automod`, `autorecovery`, `betrayal`, `join-gate`, `panic`, `verification`, `join-gate` manifests (load-order-only today, so removal is safe).
- Effort: S
- Confidence: high
- Dedupe-key: security-core-phantom-module

### F9 — Make verification actually verify, and stop silently kicking closed-DM users
- Severity: high
- Category: security
- Where: `modules/security/verification/index.ts:113-140` (`verifyCard` = one button), `modules/security/verification/index.ts:330-359` (join flow), `modules/security/verification/index.ts:542-550` (timeout kick)
- Problem: the `emoji` mode is a single `ButtonStyle.Success` click with `customId = lumi:verify:<guild>:<user>` — a selfbot satisfies it in one API call, so it adds no cost to a raider and cannot be described as a "captcha" (`manifest.json` description says "emoji captcha"). Delivery is DM-only: `dmMemberCard` failure is logged and the member stays pending, then the sweep **kicks** them if `kickOnTimeout` is on — i.e. legitimate members with DMs closed are removed while a raider who clicks the button passes. Also no `isTrusted` short-circuit at `verification/index.ts:333-337`, so staff joining get the pending role and a DM.
- Fix: either (a) require the web mode for any real gate (the dashboard flow is genuinely good: arithmetic captcha, `getdel` nonce, `updateMany where usedAt:null`, role grant rollback) and delete `mode: "emoji"`, or (b) keep the button but post the card in a configured channel instead of DMs so delivery cannot fail silently. Add `isTrusted` early-return.
- Effort: M
- Confidence: high
- Dedupe-key: verification-button-not-captcha

### F10 — Stop anti-nuke/automod/join-gate/betrayal from each re-deriving "who is exempt"
- Severity: medium
- Category: coherence
- Where: `modules/shared/security.ts:97-116` (`isTrusted`, `isStaff` — `isStaff` has **zero** call sites), `modules/security/antinuke/index.ts:204-211`, `modules/security/betrayal/index.ts:114`, `modules/security/join-gate/index.ts:123`, `modules/security/automod/index.ts:336-352` (inline trusted check instead of `isTrusted`)
- Problem: four different exemption policies: anti-nuke = trusted roles + owner + `security.antinuke.bypass` permit; betrayal = trusted roles only; join-gate = trusted roles only; automod = owner + trusted roles + `automod.bypass` permit, re-implemented inline (it skips the `isTrusted` helper that also checks `guild.ownerId`). `isStaff` — which would also exempt `ManageGuild` holders — is dead code that suggests a fifth policy. `whitelistScopeForNode` (`shared/security.ts:159-168`) adds a second, string-matching layer on top of `hasPermit`, including a legacy `"security.bypass"` alias banned by invariant 4.
- Fix: one `securityPolicy(services).exempt(member, node)` that resolves owner → trusted roles → permit (via `explainPermitNodes`) once per event; delete `isStaff` and the `"security.bypass"`/`"automod.bypass"` aliases from `whitelistScopeForNode`. Have all four modules call it.
- Effort: M
- Confidence: high
- Dedupe-key: security-exemption-duplicated

### F11 — Stop `readModuleConfig` from swallowing errors into "module disabled"
- Severity: medium
- Category: bug
- Where: `modules/shared/security.ts:25-54` (`catch` → `schema.parse({})`), consumed by `modules/security/antinuke/index.ts:188-195`
- Problem: a transient Postgres/Redis failure turns into the schema defaults, and for anti-nuke the default is `enabled: false` — the crown jewel disables itself on a cache blip, with one `warn` line. The same fallback erases a guild's custom thresholds, briefly restoring "5 bans allowed". Missing-key and read-error are conflated.
- Fix: return a discriminated result (`{ ok: true, value } | { ok: false, error }`); callers of security modules must treat `ok: false` as "keep last known config and alert", not "use defaults". Cache the last-good config per guild in-process.
- Effort: S
- Confidence: high
- Dedupe-key: config-read-swallows-errors

### F12 — Fold `betrayal/` into anti-nuke as a second response (or delete it)
- Severity: medium
- Category: bloat
- Where: `modules/security/betrayal/index.ts:60-66` (same `ActionNames` subset as `guardFor`), `:88-137` (same listener + `incrementWindow`), `:153-188` (irreversible trusted-role removal), `modules/security/betrayal/manifest.json` (4 config fields incl. an `actions` record the panel cannot render)
- Problem: 334 LOC that re-listens to the same audit events, re-fetches the same configs and executors, and duplicates anti-nuke's counting logic, differing only in *what it does on trigger* (strip `trustedRoleIds` from the member). Its action is irreversible, has no undo path, no member notification, and it silently disables the member's future immunity — which then makes anti-nuke quarantine them too. `config.actions` is a `z.record` exposed as a manifest field, so it is unconfigurable in practice.
- Fix: delete `betrayal/`; add `response: "revoke-trust"` to `AntiNukeConfigSchema` and implement it once in `applyResponse`, with the same pre-state record as F6. If kept, at least reuse anti-nuke's guard table and drop the `actions` config key.
- Effort: M
- Confidence: medium
- Dedupe-key: betrayal-duplicates-antinuke

## Deletion candidates (table)

| path | reason | risk |
| --- | --- | --- |
| `modules/security/core/` (index.ts + manifest.json) | phantom module: no commands/listeners/tasks, inert enable toggle, unused `security.config` capability | low — move `config.ts` to `modules/shared/`, drop 5 manifest `dependencies` entries |
| `modules/security/panic/` (451 LOC) + dashboard `startPanicMode`/`endPanicMode` | only reader is automod's heat multiplier; `lockModCommands` key has no consumer | low once F2's aggregate guard lands in anti-nuke |
| `modules/security/betrayal/` (334 LOC) | duplicate of anti-nuke detection with one extra response | low once `revoke-trust` is a response option |
| `modules/shared/security.ts:107-116` `isStaff` | zero call sites; a fifth, unused exemption policy | none |
| `modules/security/verification/token.ts:3-36,51-57` (`VerificationTokenLength`, `VerificationTokenPattern`, `isVerificationTokenUsable`, `normalizeWebBaseUrl`) | exported, never imported; the dashboard re-implements `TokenRe` and hashing | none |
| `modules/security/automod/index.ts:86` `logChannelId` + `manifest.json:336-345` | read by nothing — all logs go through `sendSecurityLog` (core config) | none, but operators currently set a channel that never receives logs |
| `modules/security/automod/manifest.json` 35 `configFields` → ~8 | 13 heat weights + 11 escalation + 10 filters, most default `0`/off; native Automod covers filters | medium — config migration for guilds that set them |
| `modules/shared/security.ts:159-168` `whitelistScopeForNode` aliases (`automod.bypass`, `security.bypass`) | legacy aliases contradict invariant 4 | low |
| `modules/security/verification/index.ts:339-350` `mode: "none"` | "verification" that auto-grants on join is a footgun, not a feature | low |

## Do-not-touch

- `parsePermissionBits` (`antinuke/index.ts:73-82`) looks over-engineered but is correct: gateway audit-log `changes` carry raw `old_value`/`new_value` (verified in `discord.js@14.28.1` `GuildAuditLogsEntry.js:178-183` and `discord-api-types` `APIAuditLogChangeKeyPermissions = string`), so the string branch is the one that fires.
- The dashboard verification action (`apps/dashboard/src/routes/verify/[token]/+page.server.ts:168-254`) is the best-written security code in this slice: `getdel` captcha nonce, `updateMany({id, usedAt: null})` for single-use, role-grant failure rollback. Don't "simplify" it.
- `tryWithLock` (`modules/shared/lock.ts`) is correct under both distributed and local modes; the `setNx`-returns-`false` handling in `panic`/`betrayal` is the caller's bug, not the lock's.
- `applyQuarantineRoles`' preserved-role predicate (managed/premium roles and roles at or above the bot's highest position, `shared/security.ts:198-210`) is deliberate — removing those would make the bot try to strip roles it cannot, failing the whole `roles.set`.
- Listener dispatch is fire-and-forget but *is* caught (`src/core/modules.ts:895-901`), so the missing `await` at `modules.ts:967` is not an unhandled-rejection hazard.
