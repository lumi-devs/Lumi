# core-dispatch — Command pipeline, guards, and built-in commands

Scope: `src/core/{dispatch,commands,prefix,commandGuards,commandSync,help,about,ownerCommands,access,blacklist,errorStore,errors,syntheticInteraction,index}.ts` (+ `modules.ts` and `clientEvents.ts` read for wiring) | Files: 15 | LOC: 2,742

## Summary (max 6 bullets)

- Slash and prefix paths are **two hand-copied execution cores** (~50 duplicated lines of lookup → guards → `servicesForModule` → execute → error record → metrics → release); they already disagree on `onCommandError`, error-store failures, and metrics.
- "Can this user run this command?" is implemented **three times** (`commandGuards.ts`, `dispatch.handleAutocomplete`, `help.ts`) and they disagree — autocomplete ignores `requiredPermit` and module panic-locks.
- Built-in (`module: null`) commands cannot own component handlers, so `dispatch.ts` carries **three hard-coded escape hatches** (`handlePingButton`, `handleComponentInteraction` callback, `permit_` prefix branch).
- `src/core/access.ts` is a **second permit-gate implementation** that diverges from `@lumi/module-kit`'s (role-id filtering, error handling).
- `ownerCommands.ts` is a 513-line, 15-subcommand god-command that belongs in the admin/dashboard RPC surface; `about.ts` and `commands.ts` duplicate status/metrics rendering.
- Cooldowns/locks are process/Redis scoped per user-command, but `concurrency` is never honoured as a number and the lock TTL (60 s) can expire mid-execution.

## Findings

### F1 — Collapse slash and prefix dispatch into one execution core
- Severity: high
- Category: coherence
- Where: `src/core/dispatch.ts:153-237`, `src/core/prefix.ts:75-143`
- Problem: Both paths independently do `registry.get` → guard call → `command.module === null ? command.execute(interaction, services) : command.execute(i, servicesForModule(...))` → `commandsExecuted.inc` → `errorStore.record` → `logger.error` → error card → `release()`. The copies have already drifted: prefix never calls `definition.onCommandError` (`dispatch.ts:188-213`), prefix error recording is optional (`prefix.ts:120` `context.errorStore?.record?.`) so errors vanish when unwired, and only slash counts a handled hook error. Any new pre/post-command concern must be written twice.
- Fix: add `executeCommand({ command, invocation, replyError, errorStore, logger })` in `src/core/commandGuards.ts` (or a new `src/core/execute.ts`) that owns guards + execute + error handling + metrics + release; `handleChatInput` and `handlePrefixMessage` become thin adapters (interaction vs. synthetic). Delete the duplicated blocks.
- Effort: M
- Confidence: high
- Dedupe-key: slash-prefix-execute-core-dup

### F2 — Honour `concurrency` and stop the 60 s lock expiring under running commands
- Severity: high
- Category: bug
- Where: `src/core/commandGuards.ts:283-307`, `packages/module-kit/src/types.ts:178`
- Problem: `command.concurrency !== undefined` is used as a boolean — `concurrency: 3` behaves exactly like `concurrency: 1`, so the declared contract is a lie. The lock is taken with a hard-coded `60_000` TTL; any command that legitimately runs >60 s (media/export/voice) silently loses its lock and a second invocation proceeds concurrently. The cooldown counter is also incremented *before* the lock check, so a rejected concurrent attempt still burns cooldown.
- Fix: rename to `exclusive?: boolean` (or implement `concurrency` as a real counter via `incrBounded`), take the lock before the cooldown `incr`, and derive the lock TTL from a declared `timeoutMs` (default 300 s) with the value passed by the definition instead of the literal.
- Effort: S
- Confidence: high
- Dedupe-key: concurrency-lock-ignored-value

### F3 — Autocomplete permission gate drifts from the command gate
- Severity: high
- Category: security
- Where: `src/core/dispatch.ts:62-116` (vs `src/core/commandGuards.ts:155-230`)
- Problem: `handleAutocomplete` only checks `ownerOnly` and `requiresAdmin`. A command declaring `requiredPermit` (or living in a module that is panic-locked via `isModuleLocked`) still runs its autocomplete for users who cannot execute it, leaking option values (e.g. role/member/queue names). It is also the only path that never consults the module lock.
- Fix: expose a `evaluateAccess(command, actor, { silent: true })` from `commandGuards` returning `{allowed, reason}` and call it from both `handleAutocomplete` and `help.ts` (see F5); reply `[]` when denied. Do not duplicate the permit check inline.
- Effort: S
- Confidence: high
- Dedupe-key: autocomplete-skip-required-permit

### F4 — Delete `src/core/access.ts` and keep one permit gate
- Severity: high
- Category: coherence
- Where: `src/core/access.ts:26-47,53-67` vs `packages/module-kit/src/helpers.ts:121-183`
- Problem: Two `hasPermitAccess` implementations and two role-id extractors. Core's `roleIdsFrom` filters out the guild id (`access.ts:60,64`); module-kit's `extractMemberRoleIds` keeps the `@everyone` role id (`helpers.ts:130-132`), so a permit granted to `@everyone` is honoured for module gates but not for core/prefix gates. Core's version also does not `try/catch` `explainPermit`, so a permit-store error becomes a user-facing "Unexpected Error" in core but a deny+log in modules. `hasAdminAccess` exists only in core.
- Fix: move the single implementation into `@lumi/permits` (it owns `explainPermit`), have `@lumi/module-kit` re-export it, delete `access.ts`, and update its ~6 importers (`dispatch.ts:13-17`, `prefix.ts`, `commandGuards.ts:5-9`, `help.ts:7-12`, `index.ts:9-14`). Normalise on *one* role-id policy (recommended: keep `@everyone`, matching Discord's permission model).
- Effort: M
- Confidence: high
- Dedupe-key: permit-gate-duplicate-impl

### F5 — Give built-in commands component handlers and delete dispatch's escape hatches
- Severity: medium
- Category: bloat
- Where: `src/core/dispatch.ts:293-304,389-414`, `src/core/commands.ts:210-233`, `src/core/clientEvents.ts:39-42,74`, `src/index.ts:379`
- Problem: `RegisteredComponent` requires `module: string`, so built-ins cannot register components. `dispatch.handleComponent` therefore hard-codes, in order: `handlePingButton` (a `ping:p:` customId smuggled through `commands.ts`), a generic `handleComponentInteraction` callback that `@lumi/admin`'s `handleHubInteraction` fills (`src/index.ts:379`), and a `permit_` prefix branch that bypasses the registry entirely. Admin-panel ids shadow module component ids because the callback runs before `ComponentRegistry.match`.
- Fix: allow `module: null` in `RegisteredComponent`/`ComponentRegistry`, register ping/permit-panel/hub handlers as static components via `ModuleHost.addStatic`-equivalent (`modules.ts:679-683`), then delete `handlePingButton` export, `DispatchContext.handleComponentInteraction`, `ClientEventsOptions.handleComponentInteraction`, and the `permit_` branch.
- Effort: M
- Confidence: high
- Dedupe-key: builtin-components-missing

### F6 — `/ping` pagination state is a process-local map keyed by user
- Severity: medium
- Category: bug
- Where: `src/core/commands.ts:20-33,152-167,210-233`
- Problem: `pingUserPages` is a module-level `Map<userId, page>`; two `/ping` panels opened by the same user share one cursor, so pressing ▶ on an old message jumps the newest panel. In a clustered deployment each cluster has its own map, and the map is capped by dropping the oldest key (200 entries), so pagination silently resets. The page is not encoded in the customId although the button already carries `delta` and `userId`.
- Fix: put the absolute page in the customId (`ping:p:<page>`) and delete `pingUserPages`, `pingPage`, `setPingPage`. Also drop the `getDbLatency` `SELECT 1` from `handlePingButton` (a DB round trip per page click) or cache it for the panel lifetime.
- Effort: S
- Confidence: high
- Dedupe-key: ping-pagination-user-map

### F7 — Merge `/about` and `/ping`; they render the same process metrics
- Severity: medium
- Category: bloat
- Where: `src/core/about.ts:127-162`, `src/core/commands.ts:84-180`
- Problem: Both compute CPU% with the identical expression (`about.ts:129-133`, `commands.ts:116-119`), both report RSS/uptime/gateway ping, both probe a backing service synchronously on open (`postgresVersion`/`redisVersion` vs `getDbLatency`), and both ship their own formatters (`formatMb`, `formatUptime`). Two status cards for one concept is exactly the "same concern, 2-3 ways" the audit asks about.
- Fix: delete `about.ts`, fold version/stack/links (repo, docs, invite — everything after the metrics block) into `/ping` as a second page of the existing pager, or move status entirely to the dashboard's health page and keep a single `/about` card with no probes.
- Effort: M
- Confidence: medium
- Dedupe-key: about-ping-status-dup

### F8 — Reduce `ownerCommands.ts` to dashboard RPC and stop writing unvalidated config
- Severity: medium
- Category: bloat
- Where: `src/core/ownerCommands.ts:51-513` (`config_import` at `:396-432`)
- Problem: 513 lines / 15 subcommands of owner-only operations (privacy export+delete, blacklist CRUD, config import/export, error browsing, module reload) live in a slash command, duplicating `@lumi/db` repositories with inline `prisma.guildBlacklist.findMany` / `userBlacklist.findMany` (`:343-357,371-386`) and using the deprecated `user.tag` (`:362,368`). `config_import` accepts any JSON object and passes it straight to `configService.replaceAll(... as GuildSettings)` (`:426`) with no per-key validation, so a typo'd import can persist arbitrary keys into guild settings.
- Fix: move these operations behind the existing admin RPC router (the dashboard already authenticates for this), keep `/owner` limited to `reload` + `errors_trace`, use repo functions instead of raw Prisma, and validate imported settings against the `GuildSettings` schema before `replaceAll`.
- Effort: L
- Confidence: high
- Dedupe-key: owner-command-god-command

### F9 — Prefix guard denials are public and chatty
- Severity: medium
- Category: ui
- Where: `src/core/prefix.ts:88-94`, `src/core/commandGuards.ts:44-48,136-140`
- Problem: The prefix `replyError` posts a normal (non-ephemeral) message and `prefix.ts:88` sets `silentIfModuleDisabled: false`, directly contradicting the documented contract on `commandGuards.ts:44` ("prefix commands silently ignore disabled modules"). Result: every attempt at a disabled module, every cooldown hit, and every missing-permit denial is broadcast in the channel.
- Fix: for prefix, reply only for actionable denials (missing bot permissions) and keep cooldown/disabled denial silent or DM-based; set `silentIfModuleDisabled: true` and fix the comment. Long term F1 removes the per-path flag entirely.
- Effort: S
- Confidence: high
- Dedupe-key: prefix-error-public-noise

### F10 — Delete speculative extension points nobody uses
- Severity: medium
- Category: bloat
- Where: `src/core/dispatch.ts:188-213`, `packages/module-kit/src/types.ts:174`, `src/core/commandGuards.ts:233-249`
- Problem: `ModuleDefinition.onCommandError` is implemented in dispatch but **no module or addon defines it** (only `tests/unit/core-extensibility.test.ts:371` fakes it), yet it adds a loader lookup and 25 lines in the hot error path. Likewise `CommandDefinition.defaultMemberPermissions` is never set by any command, and guards read `data.default_member_permissions` from the builder JSON instead (`commandGuards.ts:234-241`), so the declared field is dead and misleading.
- Fix: delete `onCommandError` from the module contract and its dispatch branch (error UX belongs to the shared executor from F1); delete `defaultMemberPermissions` from `CommandDefinition` and keep only the builder-derived value, or make guards read the field and drop the JSON sniffing.
- Effort: S
- Confidence: high
- Dedupe-key: dead-module-extension-hooks

### F11 — Module commands bypass the enablement gate outside a guild
- Severity: low
- Category: bug
- Where: `src/core/commandGuards.ts:133-153`
- Problem: `if (command.module && guildId)` means a module command used in a DM skips module-active *and* panic-lock checks entirely, then executes with `guildId === null`. The only protection is that individual commands happen to set `guildOnly`. A module author who forgets it gets a handler running against a null guild with no enablement check available at all.
- Fix: reject any `command.module !== null` invocation without a `guildId` ("Server Only") in the guard, instead of relying on per-command `guildOnly`.
- Effort: S
- Confidence: high
- Dedupe-key: module-gate-skipped-in-dm

### F12 — `/help` silently truncates instead of paginating
- Severity: low
- Category: ui
- Where: `src/core/help.ts:48-94`
- Problem: The tree is correctly derived from `CommandRegistry` (good — not hand-maintained), but the whole thing is flushed into one `fitLines` body capped at 4000 chars (`packages/ui/src/cards.ts:241-267`). Past ~60 registered commands the tail is replaced by "…and N more item(s)" with no way to see them, and aliases/prefix-only commands are never listed at all.
- Fix: paginate with the same action-row pattern as `/ping` (or one select menu of module groups), and list aliases inline (`**/info** (`/av`)`). Delete the `command.prefixOnly` skip only if prefix support is advertised; otherwise label the section.
- Effort: S
- Confidence: high
- Dedupe-key: help-tree-truncation

## Long tail

- `src/core/commandSync.ts:60-61` – `setTimeout(resolve, waitMs)` is not `unref()`ed and `lastSyncTime` is only pruned above 500 entries (`:51-56`); a stable guild count grows the map forever.
- `src/core/commandSync.ts:84-97` – `clearGlobalCommands` issues a `fetch` + `set([])` REST round trip on every `syncAll` (every ready, every `syncCommands` from module load/unload).
- `src/core/modules.ts:499-503` `CommandRegistry.payload()` vs `commandPayloadForGuild` (`:172-185`) – two "what do we register" filters; `payload()` is only used by tests, delete it.
- `src/core/commandGuards.ts:73-92` – `runComponentGuards` fabricates a `RegisteredCommand` (`as unknown as RegisteredCommand`) with a fake `data.toJSON`; split guards into a command-agnostic `runGuards({module, cooldownScope, ...})` instead.
- `src/core/syntheticInteraction.ts:127` – `flags: (card.flags ?? 32768) & ~64` uses raw numeric masks for `IsComponentsV2`/`Ephemeral`; import the enums.
- `src/core/blacklist.ts` + `src/core/dispatch.ts:421-452` – interaction blacklist costs 2 Redis `getOrLoad`s on **every** button/modal press; combine into one key `blocked:<guild|->:<user>` or check only on command/module entry.
- `src/core/dispatch.ts:294-297` – `handlePingButton` claims any button whose customId splits to action `p`, hijacking module components under a `ping:` prefix.
- Missing tests: cooldown/concurrency ordering (no test covers `commandGuards.ts:283-307`), autocomplete `requiredPermit`, prefix `onCommandError` parity, and `/help` output when the tree exceeds the text budget.

## Deletion candidates (table)

| path | reason | risk |
| --- | --- | --- |
| `src/core/access.ts` | second permit-gate impl; replaced by one `@lumi/permits` function (F4) | low — 6 import sites, all in this slice |
| `src/core/about.ts` | duplicate of `/ping` status rendering (F7) | low — keep links/stack block somewhere |
| `src/core/commands.ts:20-33` (`pingUserPages`) | replaced by page-in-customId (F6) | low |
| `src/core/commandGuards.ts:73-92` (`runComponentGuards` fake-command shim) | removed by F1/F5 refactor | medium — dispatch call site only |
| `src/core/dispatch.ts:299-304` + `DispatchContext.handleComponentInteraction` | dead once built-ins own components (F5) | low |
| `src/core/commands.ts:210-233` (`handlePingButton`) | becomes a registered static component (F5) | low |
| `src/core/ownerCommands.ts` (all but `reload`, `errors_trace`) | move to admin RPC (F8) | medium — operator workflow change |
| `packages/module-kit` `onCommandError` + `CommandDefinition.defaultMemberPermissions` | unused extension points (F10) | low |
| `src/core/modules.ts:499-503` (`CommandRegistry.payload`) | test-only duplicate of `commandPayloadForGuild` | none |
| `src/core/index.ts` (60-symbol barrel) | god barrel; consumers should import `@lumi/core/<area>` subpaths | medium — touches `src/index.ts` imports |

## Do-not-touch

- `src/core/syntheticInteraction.ts` as a whole: adapting prefix messages to `ChatInputCommandInteraction` is what keeps the `apiVersion: 2` addon contract intact. Shrink it (drop the Proxy fallback and numeric flag masks), but do not replace the interaction surface without a module-contract major bump.
- Guard **ordering** (module state → owner → guild → admin/permit → Discord perms → cooldown → lock): intentional so cheap denials precede Redis writes.
- `isBotOwner` short-circuit on blacklists (`dispatch.ts:422`, `clientEvents.ts:83`): deliberate owner escape hatch.
- `errors.ts` Discord-code mapping: correct use of `RESTJSONErrorCodes`; do not replace with raw message matching.
- `/help` deriving groups from `manifest.displayName` (`help.ts:76-82`): this is the right source of truth — do not reintroduce a static command list.
