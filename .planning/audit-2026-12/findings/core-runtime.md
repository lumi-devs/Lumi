# core-runtime — Boot, DI, module DAG, enablement truth

Scope: `src/index.ts`, `src/cluster.ts`, `src/core/{lifecycle,ModuleManager,modules,services,contracts,moduleConfig,ConfigService,dataLifecycle,locks,shutdown,gateway,index,clientEvents,commandSync}.ts`, plus `packages/module-runtime/src/loader.ts`, `packages/db/src/helpers/moderation.ts`, `packages/redis/src/keys.ts` for cross-checks | Files: 18 | LOC: ~3,400

## Summary (max 6 bullets)

- `src/container.ts` does not exist. The real composition root is a 360-line `main()` in `src/index.ts` that mixes DI, health checks, RPC wiring, cluster IPC, static commands and shutdown ordering.
- Module enablement has a **second in-memory truth** (`guildsDisabled` negative set) that defaults everything to *enabled* until a full-table sync runs post-ready — disabled modules execute before that.
- Boot cannot fail on a broken module or addon: `loadSingleModule` returns `null`, the loaded list is discarded, and the process logs "ready". Zombie bot by design.
- Core module load/full command sync happens before login (0 guilds) and is repeated on `clientReady`; on a large bot that is a duplicated REST sweep over every guild.
- Shutdown handlers are registered **after** boot, so a SIGTERM during module load runs with no cleanup; a boot failure leaks Redis/RPC and leaves a ghost cluster row.
- Heavy dead surface: `createNamespace`, `CoreServices.cache`, `CommandRegistry.payload/aliasCount`, `ComponentRegistry.all/size`, local `mapWithConcurrency` duplicate, 3-way branched modlog case creation.

## Findings

### F1 — Make module enablement fail closed instead of an in-memory "enabled-by-default" set
- Severity: critical
- Category: bug
- Where: packages/module-runtime/src/loader.ts:627-635 (`isEnabled`/`isActive`), packages/module-runtime/src/loader.ts:612-625 (`setEnabled`), src/core/modules.ts:717-732, src/core/modules.ts:854-869, src/core/clientEvents.ts:176-181
- Problem: `isEnabled` returns `true` for any guild absent from `module.guildsDisabled`. That set is only seeded by a full `guildModule.findMany({ module, enabled: false })` scan at mount/reload, or by `guildSync.syncAllModules` on `clientReady` — i.e. **after** `host.load()` has attached every listener and the gateway is already delivering messages. Any guild with a module disabled in DB runs that module's commands/listeners until the ready sweep completes; if the sweep fails (it is `try/catch`-logged), it runs for the process lifetime. `setEnabled` also silently no-ops for an unknown module name, so invalidation can be lost with no error.
- Fix: remove the `guildsDisabled` negative cache. Enablement lookups must resolve `GuildModule` through `NamespacedCache` (namespace `modules`) with a small per-module load, and unknown = disabled. Alternatively seed from DB **before** `host.load()` and make `isEnabled` throw/deny when the seed has not run. Delete the duplicate DB scans in `mount`/`reload` once that exists.
- Effort: L
- Confidence: high
- Dedupe-key: module-enablement-default-enabled

### F2 — Abort or loudly degrade when a module/addon fails to load
- Severity: high
- Category: bug
- Where: packages/module-runtime/src/loader.ts:504-512, packages/module-runtime/src/loader.ts:537-560, src/core/modules.ts:685-701, src/index.ts:357-361
- Problem: `loadSingleModule` catches `onLoad` errors, logs, and returns `null`; `loadAll` ignores the result, and `ModuleHost.load` returns a list nobody inspects (`const loaded` is discarded by the caller except for iteration). Dependency cycles are likewise only logged (loader.ts:540). `main()` then prints "Lumi v2 is ready!" over a bot missing arbitrary modules — the Lavalink-missing audio case is exactly this path, so "music is silently dead" is the normal outcome, not an exception.
- Fix: return `{ loaded, failed: Array<{name, error}> }` from `loadAll`, surface it through `healthMonitor.register({ name: "modules" })`, and in production throw on any failure unless `LUMI_ALLOW_DEGRADED_MODULES=1`. Cycles must be a hard error.
- Effort: M
- Confidence: high
- Dedupe-key: silent-module-load-failure

### F3 — Stop syncing slash commands twice at boot, and stop syncing before login
- Severity: high
- Category: perf
- Where: src/core/modules.ts:699 (inside `load()`), src/index.ts:256, src/core/clientEvents.ts:176-181, src/core/commandSync.ts:99-109
- Problem: `host.load()` calls `syncCommands()` → `commandSync.syncAll()` while `client.guilds.cache` is empty (login happens later at src/index.ts:382), so it walks zero guilds and burns a `client.application.commands.fetch()` no-op. Then `clientReady` runs the identical `syncAll()` — for a 5k-guild bot that is 1,000 REST batches of guild command registration at every boot, twice the necessary work if any path is ever reordered.
- Fix: `ModuleHost.load()/mount()/reload()` must not call `syncCommands` unless `client.isReady()`; command sync belongs to `clientReady` + explicit guild mutations. Delete the `await this.options.syncCommands()` at modules.ts:699 (and gate the mount/reload ones on `isReady`).
- Effort: S
- Confidence: high
- Dedupe-key: duplicate-boot-command-sync

### F4 — Register shutdown handlers before boot; make boot failure clean up
- Severity: high
- Category: bug
- Where: src/index.ts:385-401 (registered after `boot()`), src/index.ts:404-411, src/core/shutdown.ts:9-47
- Problem: handlers are attached only after `boot()` resolves. A SIGTERM during module load or the initial command sync hits Node's default handler: no `host.unloadAll()`, no `disconnectDatabase`, no `clusterRegistry.unregister` — and `shutdown.ts` never clears/invalidates the in-flight module work it was designed to drain. Separately, `main().catch` only calls `process.exit(1)`, leaking the Redis connection and the started RPC server, and leaving this cluster's heartbeat row until TTL for the dashboard to display as a live ghost cluster.
- Fix: register the handlers immediately after `clusterIpc.start()` with a phase-aware step list (skip not-yet-created servers), and wrap the body of `main` in `try/catch` that runs the same teardown before `process.exit(1)`.
- Effort: M
- Confidence: high
- Dedupe-key: shutdown-after-boot

### F5 — Delete the duplicate moderation-case insert path in core
- Severity: medium
- Category: bloat
- Where: src/core/modules.ts:282-351 (three branches), packages/db/src/helpers/moderation.ts:55-95
- Problem: `createModuleModlog.createCase` reimplements case-number allocation (`findFirst orderBy caseNumber desc` + P2002 retry loop, `MaxCaseNumberAttempts = 5`) that `helpers.moderation.create` already implements. The third branch (modules.ts:341-350) is reachable only when `services.prisma` is missing and casts an arbitrary addon action string to `ModerationCaseKind` — writing an invalid enum value.
- Fix: delete the raw-prisma branch and the third branch; route every case through `services.helpers.moderation.create` with a widened `kind` (or a `type` string param) so custom case types are first-class. `BuiltinModerationKinds` then disappears.
- Effort: M
- Confidence: high
- Dedupe-key: modlog-case-number-dup

### F6 — One canonical modlog channel key, no swallowing
- Severity: medium
- Category: coherence
- Where: src/core/modules.ts:246-265
- Problem: channel resolution tries `settings.modLogChannelId ?? settings.modlogChannelId ?? settings.security.logChannelId` and returns `null` on any throw. Three legacy spellings kept alive with no writer that migrates them; a failed `configService.getAll` silently means "no modlog" with no log line, so moderation actions look successful but produce no log card.
- Fix: single key from the typed config schema (`logging.logs` module owns it), no fallbacks; on failure log a `warn` with guildId. Delete the other two key reads.
- Effort: S
- Confidence: high
- Dedupe-key: modlog-channel-key-fallback

### F7 — Make `ModuleConfigService` actually namespaced, or delete it
- Severity: medium
- Category: bloat
- Where: src/core/moduleConfig.ts:10-23, src/core/ConfigService.ts:78-87, packages/module-kit/src/types.ts:40-48
- Problem: `read`/`save` ignore `moduleName` entirely and write flat keys into the single `Guild.settings` JSON blob, so any two modules (or a core command) using the same key collide, and there is no way to enumerate/erase one module's config. Every read goes through `ConfigService.read`, which `structuredClone`s the **entire** guild settings object — on any per-message config read that is a deep clone of an arbitrarily large blob.
- Fix: store module config under `settings.modules[moduleName]` (or move to `module_data` with `custom(moduleName)` scope), keyed and cached per `(guildId, moduleName)`; return a frozen/`null`-prototype copy rather than `structuredClone` of the whole doc. Update the `ModuleConfigService` impl, not the `apiVersion: 2` signature.
- Effort: M
- Confidence: high
- Dedupe-key: module-config-not-namespaced

### F8 — Extract the composition root out of `src/index.ts` and kill the core barrel
- Severity: medium
- Category: bloat
- Where: src/index.ts:49-402, src/core/index.ts:1-62
- Problem: `container.ts` was expected but does not exist; `main()` is the god-object: env parsing, Redis/DB/IPC/RPC/metrics wiring, inline `GET_GUILD_INFO` cluster handler, three health checks, static command construction, and the shutdown table all in one function with no seam to unit-test. `src/core/index.ts` re-exports ~60 symbols (17 from `permitNodes` alone) so every consumer pulls the whole surface and unused exports never show up as dead.
- Fix: `src/bootstrap/{services,registries,transports,commands}.ts` returning one `Bot` object (`{ client, services, registries, start(), stop() }`); `src/index.ts` becomes ~30 lines. Delete `src/core/index.ts` and import from the concrete modules. Move the cluster IPC handler next to `src/cluster.ts`.
- Effort: L
- Confidence: high
- Dedupe-key: index-god-composition-root

### F9 — Delete dead registry/cache API surface
- Severity: medium
- Category: bloat
- Where: src/core/services.ts:30+62 (`createNamespace`, zero callers), src/core/services.ts:31+49 (`CoreServices.cache` — assigned and never passed to `BotServices`; only `coreServices.cacheRoot` is), src/core/modules.ts:499-503 (`payload()`), src/core/modules.ts:509-511 (`aliasCount`), src/core/modules.ts:163-169 (`ComponentRegistry.all`/`size`), src/core/modules.ts:128-140 (`add` re-sorts on every insert)
- Problem: all of these are unused outside their own file (verified by grep across `src/`, `packages/`, `modules/`). `cache` is a misleading duplicate of `cacheRoot` with a lying cast `<GuildSettings>`; `payload()` duplicates `commandPayloadForGuild`, which is the one that actually filters per-guild.
- Fix: delete each symbol. Keep `commandPayloadForGuild`. Sort components once in `match()` (or insert-sorted) instead of on every `add`, and pick a rule for pattern-vs-prefix ordering instead of the accidental `-1`.
- Effort: S
- Confidence: high
- Dedupe-key: dead-registry-api

### F10 — Move `sharedModlogCaseTypes` into the host instance
- Severity: medium
- Category: bug
- Where: src/core/modules.ts:64-67, src/core/modules.ts:1012-1016, src/core/modules.ts:276-281
- Problem: a module-level `Map` shared by every `ModuleHost` in the process (and across tests) with no size bound. `detach` only removes entries whose `owner === name`, so builtin (ownerless) registrations and any registration made via a `servicesForModule(services, undefined)` call accumulate forever; `registerCaseType` silently overwrites an existing type of the same name.
- Fix: make it a field of `ModuleHost`, key registrations by `{owner, type}`, and reject duplicate names with an error instead of overwriting. Have `createModuleModlog` receive the host's map rather than a module global.
- Effort: S
- Confidence: high
- Dedupe-key: modlog-case-type-global-map

### F11 — Remove the hardcoded `audio` special case from the bootstrap
- Severity: medium
- Category: coherence
- Where: src/index.ts:2, src/index.ts:358-360
- Problem: core boot filters discovered modules by literal name (`m.manifest.name !== "audio"`) based on an env-derived `isMusicEnabled()`. That is a privileged core module path by another name, contradicting "all modules toggleable, discovery is explicit" — the same env would otherwise just produce an unloadable audio module (F2) rather than a different discovery set.
- Fix: delete the filter. Let `modules/community/audio` decide in its own `onLoad` (returning no-op/self-unload when Lavalink env is absent) and report status through the health/module-status surface so the dashboard shows "unavailable: no Lavalink" instead of the module being invisible.
- Effort: S
- Confidence: high
- Dedupe-key: audio-hardcoded-boot-filter

### F12 — Orphan cluster: spurious double pacing, no readiness handshake, silent shard-count fallback
- Severity: medium
- Category: bug
- Where: src/cluster.ts:36-40, src/cluster.ts:62-83, src/cluster.ts:136-180, src/cluster.ts:185-228, src/cluster.ts:233-253
- Problem: `spawnDelayMs = 5300` is applied serially *inside* every concurrency bucket (cluster.ts:167-172) on top of `calculateConcurrencyBuckets`, so startup is `clusters × 5.3 s` regardless of Discord's actual `max_concurrency`. `spawnWorker` sets `status = "running"` the moment `spawn()` returns; there is no "identified/ready" handshake or timeout, so a child that hangs before `client.login` is never respawned — a shard permanently offline with the orchestrator reporting success ("All clusters spawned successfully"). And when `/gateway/bot` fails, `fetchGatewayBot` warns and `initialize` silently keeps `totalShards = 1` (cluster.ts:36/90-93) — a large bot boots single-shard with no operator-visible failure. Respawn backoff is capped at 30 s but unbounded in attempts, so a crash loop can burn identify budget indefinitely.
- Fix: drop the fixed spawn delay and pace per bucket only; require an IPC/Redis "shard ready" ack (or a `clientReady` heartbeat) with a timeout → kill+respawn; make gateway fetch failure fatal unless `TOTAL_SHARDS` is set explicitly; cap respawns and exit non-zero for the supervisor after N.
- Effort: M
- Confidence: high
- Dedupe-key: orchestrator-no-readiness-handshake

## Long tail

- `src/core/dataLifecycle.ts:66-88` — local `mapWithConcurrency` is a copy of `@lumi/module-kit`'s (`packages/module-kit/src/helpers.ts:347`); delete and import.
- `src/core/dataLifecycle.ts:44-62` — `withTimeout` duplicated; move to module-kit alongside the above.
- `src/core/modules.ts:644-656` — `drainInFlight` snapshots the pending set; promises added during the drain are not awaited.
- `src/core/shutdown.ts:31-45` — sequential steps with unbounded per-step awaits vs a single 15 s global timer; `host.unloadAll()` can itself take `modules × 5 s` drains, so teardown is silently truncated.
- `src/core/ModuleManager.ts:8,28-39,44` — `prisma?`/`syncCommands?`/`invalidation?` optional with silent skip: without `prisma` you get a runtime-only toggle that never persists.
- `src/core/commandSync.ts:47-48` — a toggle arriving while a guild sync is in flight returns the stale promise and is never re-synced.
- `src/core/modules.ts:828-832` — `eventListeners.clear()`/`disposers.clear()`/`inFlight.clear()` after per-module detach are dead (nothing left); `unloadAll` also never resets `readyNotified`.
- `src/core/index.ts:1-6` — re-export of `createLogger`, `isBotOwner`, `ownerIds` no longer used by any caller.
- `src/lifecycle.ts`… `src/core/lifecycle.ts:9-21` — `boot()` with an empty `BOT_TOKEN` produces discord.js's "invalid token" instead of a named config error; add the check where `start.sh`/`cluster.ts` already check it.
- `src/core/contracts.ts:42,44-47` — optional `healthMonitor`, `cacheRoot`, `invalidation`, `capabilities`, `rpcRegistry` are always provided by `main()`; the optionals just force `?.` at every use site.
- `src/core/ModuleManager.ts:16-45` + `src/core/modules.ts:596-615` — the same `modules:guild:module:flag` string is encoded/decoded in two files; move to `@lumi/redis` keys/toKey.
- `src/cluster.ts:258-274` — `rollingRestart` kills then sleeps a fixed 10 s and relies on the crash handler to respawn; not awaited, so "Rolling restart completed!" can print with clusters down.

## Deletion candidates (table)

| path | reason | risk |
| --- | --- | --- |
| `src/core/services.ts:30,62` `createNamespace` | zero callers (grep `src/ packages/ modules/`) | none |
| `src/core/services.ts:31,49` `CoreServices.cache` | never passed to `BotServices`; duplicate of `cacheRoot` with a false cast | none |
| `src/core/modules.ts:499-503` `CommandRegistry.payload()` | superseded by `commandPayloadForGuild` | none |
| `src/core/modules.ts:509-511` `aliasCount` | zero callers | none |
| `src/core/modules.ts:163-169` `ComponentRegistry.all()/size` | zero callers | none |
| `src/core/dataLifecycle.ts:44-88` `withTimeout`, `mapWithConcurrency` | duplicates `@lumi/module-kit` helpers | none |
| `src/core/modules.ts:50-62` `BuiltinModerationKinds` + branch 3 (341-350) | subsumed by `helpers.moderation.create` (F5) | low |
| `src/core/modules.ts:582-586` `?? new ComponentRegistry()` / `?? new CapabilityRegistry()` fallbacks | silent private registries nobody reads when options are omitted; both are always passed in `index.ts` | low |
| `src/core/index.ts` barrel | ~60 re-exports, most internal; hides dead exports | medium (mechanical import rewrite) |
| `src/core/moduleConfig.ts` | one-impl wrapper that discards `moduleName` (F7) | medium (public addon contract — replace, don't just delete) |
| `src/cluster.ts:35` `export class` | only instantiated by the same file's CLI; no importer | none |

## Do-not-touch

- `packages/module-runtime/src/loader.ts:741-760` reload rollback (`previousDefinition.onLoad` restore) — looks like duplicated onLoad, but it is deliberate failure recovery; leave until F2's aggregate-failure model lands.
- `src/core/ConfigService.ts:93-122` Serializable-transaction retry loop — correct as is, including the 5-attempt cap; do not replace with an advisory lock here (per-guild cold config writes are rare).
- `src/core/modules.ts:532-557` `guildIdFrom` duck-typing — ugly but it is what makes one listener signature work for message/interaction/member events; only touch it together with the `ModuleServices` listener contract.
- `src/core/gateway.ts` thin `createClient` wrapper — reads `LEAN_MEMORY` twice (here and `index.ts:92`) but it is the only place in the cluster-options path; not worth churn.
- `modules/security/panic/state.ts:14` hand-rolled lock key — duplicates `keys.moduleLock` but modules may not import `@lumi/redis`; keep until a kit-level key builder exists.
