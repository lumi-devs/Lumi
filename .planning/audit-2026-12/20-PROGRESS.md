# Execution Progress — Lumi v2 refactor

Plan: `.planning/audit-2026-12/10-MASTER-PLAN.md` (12 phases, 333 items, target −33,068 LOC).
Baseline @ `e91acf18`: typecheck ✓, dashboard typecheck ✓, biome 19 (auto-fixable), 678 tests ✓.

Gate for every phase:

```sh
nix develop --command bun run typecheck   # tsc --noEmit && dashboard:typecheck
nix develop --command bunx biome check .  # whole repo
nix develop --command bun run test        # vitest run
```

## Status

| Phase | Name | Status | Notes |
|---|---|---|---|
| 0 | Checks & gates | **DONE** | see below |
| 1 | Enablement = `GuildModule` | in progress | |
| 2 | Runtime: scheduler, cluster, boot, loader | not started | |
| 3 | Module live breakage | in progress (tickets) | |
| 4 | Security & trust boundaries | not started | |
| 5 | Data integrity & DB surface | not started | |
| 6 | Package restructure | not started | |
| 7 | Addon platform v3 | not started | separate repo |
| 8 | Module debloat & coherence | not started | |
| 9 | Dashboard RPC-only writes | not started | |
| 10 | UI programme | not started | |
| 11 | Docs & gates closeout | not started | |

## Phase 0 — done

- [x] `package.json`: `typecheck` now includes `dashboard:typecheck`; `lint` = `biome check .`; new `verify` script.
- [x] `tsconfig.json`: explicit `include` (src, packages, modules, scripts, tests, prisma.config.ts) + `exclude` (data, .lumi-audio).
- [x] `biome.json`: `data/addons/**` covered; `EmbedBuilder` banned via `noRestrictedImports` (error) in base + addon override; addon DB-import ban now also applies to `data/addons/**`.
- [x] Fixed 19 `organizeImports` errors (repo is lint-clean).
- [x] Corrected two audit claims: vitest's 8 "uncollected" files are intentionally excluded vendored trees; `biome.json` already included `modules/` — the gap was the documented command.
- [ ] Remaining P0: `scripts/gates/*` (imports, permit-nodes, no-enabled-key, no-embed, migrations, loc), coverage thresholds, delete `.lumi-audio`, package `exports` pointing at nonexistent `dist/`.

## Verified defects fixed so far

- (P0) Lint/typecheck coverage holes.
- (P2) `git-redirect-ssrf`: `packages/downloader/src/git.ts` now passes `fetchOptions.followRedirects: false`, so isomorphic-git can no longer bounce a clone to a link-local address after the SSRF check.
- (P3) **Tickets — 7 items done, triple green.** New `routing.ts` with a single `tickets:<kind>:<action>[:args]` layout, a total `Record<TicketRouteKey, handler>` dispatcher, and parser tests. Panel opens again (`tickets:panel:select:<panelId>` / `tickets:panel:open:<panelId>:<categoryId>`). Command-wide `requiredPermit` removed, `permitNodes` declared. Thread visibility hard-fails without Create Private Threads + Manage Threads and adds ≤25 staff members. Close is a `updateMany` CAS (no duplicate transcripts). Thread/channel delete closes rows; closed rows stop consuming `maxOpenPerUser`. Transcripts stream with a 5 MiB cap + banner, `transcriptUrl` nullable. Thread message path does one tag load + `createMany({skipDuplicates})`. 5 new test files, 31 ticket tests.
- (P1) **Enablement single truth — 6 items done, triple green.** `enabled` config field deleted from 12 manifests + schemas; every `if (!config.enabled)` read gone; panel special case gone; dashboard dual-write gone. `isEnabled` is a fail-closed `GuildModule` projection seeded **before** `load()`; `guildsDisabled`/`isActive`/post-ready sweep deleted; guild-join inserts explicit `enabled=true` rows (batched `createMany`), zero-row guilds seeded enabled. Migration `20261208120000_guild_module_enablement` validated against real PG 18 (false/true/absent/existing-row). `loadAll` now throws on any load failure or cycle; `available` seeded only after `onLoad`. Four music gates deleted (health reports `unavailable: no Lavalink`). `readModuleConfig` returns a discriminated result; all 8 security callers handle failure. Tests: `tests/unit/module-enablement.test.ts`.
- (P9 pre-emptive) **Dashboard security holes closed, triple green.**
  - `verify-unauth-grant`: the public `/verify/[token]` route no longer issues captchas, writes Prisma tokens, or mutates roles with the bot token — it returns **410 Gone**; role-mutation helpers deleted from `lib/server/discord.ts`; contract for the bot-owned endpoints written to `apps/dashboard/VERIFICATION-HANDOFF.md`.
    **Follow-up (not done): web verification must be reimplemented as a bot RPC endpoint** (`GET` renderer + `POST …/complete`), and the dashboard `/security` page must stop minting dead `/verify/…` links.
  - CSRF now validates `Origin` against both adapter origin and `WEB_BASE_URL`; HSTS when either side is https; prod boot fails fast with no origin source. Dockerfile sets `PROTOCOL_HEADER`/`HOST_HEADER`/`ADDRESS_HEADER`/`XFF_DEPTH`.
  - Module-internal Redis keys moved to one typed `lib/server/botKeys.ts`; panic now iterates the actual locked-module list; dead `verification:pending*` deletes removed.
  - `/music` now renders action errors (audit `dash-ux` F2).
- (P2b) **Manifest / loader / downloader — 9 rows, triple green (+ bun-only suites).**
  - `manifest.ts` `.strict()` on manifest/config-field/capability objects; dependency ranges validated by one shared `semver.ts` (grammar-limited, used by both the schema refine and `satisfiesRange`, so prod and tests cannot diverge; fail-open `"" ⇒ true` gone). All 26 first-party and 11 addon manifests verified to parse.
  - `loader.ts`: single semver path, `discoverModule`/`DependencyIssue.module`/duplicated reason mapping deleted, addons re-validated at discover/reload via `ModuleHost.setAddonValidator` (no downloader↔module-runtime cycle).
  - `validate.ts` rewritten as **blocked vs advisory findings** — the fake sandbox is gone; docs describe it as a guideline check.
  - `manager.ts`: staged-only validation, unmount-before-`rm` rollback, uninstall aborts when unmount throws, swap-based rollback, Zod+hash+`SET NX PX` auto-update state in Redis (`lumi:addons:autoupdate:state`).
  - `scripts/create-addon.ts` was generating non-compliant manifests (`{name, defaultValue}`, `key:"enabled"`) — fixed; scaffold round-trips the validator.
  - New tests: `semver`, `install-lifecycle`, `addon-load-guard`, `autoupdate-state` (464 LOC; they need `Bun.Transpiler` so vitest skips them, `bun test` runs them).
- (P5) **module_data integrity — migration `20261208130000_module_data_scope`, triple green + real PG.**
  - `scope` enum (`guild|user|global`) check-constrained against `guild_id` nullability; two partial unique indexes; old composite unique dropped; invalid `guild_id='global'` rows removed.
  - `data.ts`: `services` required, duck-typed casts and `ScopedDataOptions.lock` deleted, writes surface errors instead of swallowing; user/global now actually persist.
  - `moduleData.list()` → `{ rows, hasMore }` with an id keyset cursor + saturation warning; `sweepExpired()` added and scheduled as `module-data-retention` every 5 min in `src/index.ts`.
  - Audio sessions: per-guild `activeSession` under `withLock`, cursor-based restore, failures logged.
  - `scripts/sync-prisma.ts` was copying the *first* generated client over the newest, so `db:generate` reverted itself and broke typecheck — fixed.
  - Verified against a real PG 18: `migrate deploy`, backfill replay, CHECK rejection, partial-unique rejection, cross-guild isolation.
  - **Pending:** the separate addons repo has 21 `moduleData.list()` call sites on the old shape (paired P7 change).
- (P2a) **Runtime / cluster / boot / guards — 12 rows, triple green.**
  - Scheduler job name + lock key now carry the cluster id (`DistributedScheduler(redis, clusterId)`), with the task contract documented; `tests/unit/scheduler-cluster.test.ts`.
  - `src/cluster.ts` (365) and `packages/clustering` (997) deleted; only `clientOptions`, `registry`, `ipc`, `shards` moved to `src/core/cluster/`; `cluster`/`dev:cluster` scripts gone; guild RPC broadcasts + takes first reply (no shard-index routing).
  - `createShutdownCoordinator()` with reverse-order teardown, registered per acquired resource, signals installed right after IPC start, same path for `main().catch`/`uncaughtException`.
  - Command sync only when ready; `CommandRegistry.add` **throws** naming both owners; modlog key is one typed `settings.security.logChannelId`.
  - `concurrency` is a real Redis counter acquired before cooldown, TTL from `timeoutMs`; `findMissingPermissions` returns `[]` for admins; module commands in DMs rejected as Server Only.
  - `ping` pagination moved into the customId (`ping:p:<page>:<dbMs>`); process-local Map deleted.
  - `src/admin/permits/flows.ts` deleted; permit wizards are stateless via card payload.
  - `src/core/health.ts` wires postgres/redis/gateway/modules/cache/scheduler into `/healthz`.
- (P3) **Role automation — 7 rows, roles slice green.**
  - `autorole-run-user-noop`: an explicit `/autorole run user` evaluates with `isJoin: true`; `onlyOnJoin` is a backfill guard, not a block on a deliberate one-member run.
  - `autorole-queue-unbounded-retry`: `autorole_pending` gains `attempts` + `next_attempt_at` (index replaces the `assign_at` one); `listDue` orders by `next_attempt_at`; failures back off 1m→5m→1h→24h and the row is hard-deleted at five attempts with a warn. Disabled-module rows are purged; a paused queue is parked for an hour and released by `resume`.
  - `autorole-immediate-failure-swallowed`: every assignment is enqueued, delay 0 included; the worker assigns (and immediately drains the row) so failures are counted, retried and logged.
  - `autorole-pending-unique-race`: `enqueueAutorole` writes through one `upsertPending` on `(guild, user)`; the find-then-create race is gone.
  - `voiceroles-no-reconcile`: `*/10 * * * *` reconcile task strips roles from holders no longer in the session's channel (grace windows and same-role other channels excepted, cap 1,000/guild); deleting a mapping (or its channel) strips roles from session holders first and keeps unresolvable sessions for the reconciler.
  - `bulkrole-dry-run-default`: `dry_run` defaults to `false` and stays an explicit flag.
  - `bulkrole-progress-accounting`: jobs freeze `targets` + `target_cursor`; the worker pages the frozen IDs (no full member fetch), counts each target once (`processed <= total`), resets `attempts` on success and fails the job after five fruitless batches. A 190/200 job completes; only an all-failed job is `failed`.
  - Migrations `20261208140000_autorole_pending_retry`, `20261208140100_bulk_role_job_targets`. Tests: `autorole/tests/{logic,store}.test.ts`, `voiceroles/tests/reconcile.test.ts`, `bulkrole/tests/worker-logic.test.ts` (55 tests in the roles slice).
- (P3 roles) **Role automation — 7 rows, migrations `20261208140000_autorole_pending_retry` + `20261208140100_bulk_role_job_targets`.**
  - Autorole: explicit user run evaluates as join; always enqueue (delay 0 included); upsert instead of find-then-create; `attempts`/`next_attempt_at` with 1m→5m→1h→24h backoff, drop at 5 with a warn, so one bad row no longer blocks the queue.
  - Voiceroles: 10-minute reconcile task; deleting a mapping strips the role from every session holder first.
  - Bulkrole: frozen target set + cursor, count each target once, 190/200 now classified as completed, dry-run defaults false.
  - Verified against throwaway PG 18 with zero `migrate diff` drift.
- (P3 security, subagent) **Security modules — 8 items, triple green.** Anti-nuke windows now fail closed: a missing/erroring counter store falls back to an in-process window, flips `/healthz` (`antinuke-counter-store`), and posts one degradation notice per guild/10 min instead of no-op. Added one aggregate window across every destructive action type (`maxTotal`/`responseTotal`, default 5) plus `responseTrustedAbuse` (`revoke-trust`) that replaces the deleted `betrayal` module; trusted-role revocation stores the removed roles for 7 days. Permission-grant guard now matches only `@everyone` (`RoleUpdate.targetId === guildId`), defaults to `log`, and exposes `responseVanity`/`responsePermissionGrant`/`responseQuarantineBypass` in `configFields`. Panic is a real kill switch: it writes one state record plus module locks, exposes `security.lockdown` (used by anti-nuke and automod), and the command gate refuses mutating commands for everyone but the guild owner/bot owners/`/panic`. Verification is a typed challenge (arithmetic or reversed word) submitted through a modal with 3 attempts; DM failure falls back to the configured/system channel; undelivered prompts never kick. `security/core` deleted (config → `modules/shared/security-config.ts`), `betrayal` deleted. Automod reads one settings blob per message (was 3) and caches the permit bypass decision for 60 s. Tests: antinuke fail-closed/aggregate/permission/trusted/lockdown (7), panic state+gate (9), verification challenge+fallback (6), automod cost (2).
- (P3 role-menus) **Reaction menus deleted (−172 core), selects are absolute-set, atomic plans.** `RoleMenuStyle = buttons|select`; `planReplace` + per-option `default`; one `roles.add`/`roles.remove` per plan with rollback; temp rows written after success with `groupId`/`optionId`; sweep takes `role-menu:{guild}:{user}:{group}`; hints emit the real prefix. Migration `20261208143000_role_menu_temp_role_group` verified on PG 18 (deletes `style='reactions'` rows, backfills group/option).
- (P3 tempvc) **Lifecycle rebuilt.** Panel is a live edited message (`panel_message_id`); an empty channel always gets `expiresAt` even on a cache miss, and delete re-fetches with `force: true` and re-checks occupancy inside the channel lock; shard-foreign guilds are never treated as gone; one `transferOwnership()` with CAS + revoke-before-grant; hourly `tempvc-reconcile` + `guildDelete` cleanup; cap/create failures DM the member instead of returning null; sweep lock + `orderBy expiresAt` + `take 200` + `@@index([expiresAt])`. Migration `20261208144000`. 13 new tests.
- (P3 security) **Fail-closed + panic made real.** Anti-nuke no longer no-ops without Redis (in-process window + `/healthz` degradation + owner card); aggregate `maxTotal` across action types; permission-grant guard only matches `@everyone`, defaults to `log`, exposes its 3 response keys; verification uses a typed modal challenge with a 3-attempt cap and a channel fallback that never kicks; `security/core` and `betrayal` modules deleted and folded; automod does one settings read and caches the bypass decision per member/minute. Panic now writes module locks and the command gate rejects commands of locked modules, refuses mutating commands server-wide except owner/bot-owner/`/panic`, and never trips on the owner. 24 new tests.
- (UX) `/unlockdown` replaced by `/lockdown on` / `/lockdown off`; card copy rewritten.
- (P3 stats/economy/leveling) **Hot paths batched, shop leak closed.**
  - New `modules/shared/delta-sink.ts` (merge by key, 5 s unref'd flush, cap 10k, failed chunks re-merged so an outage cannot double count, flush on shardDisconnect/unload). Stats message+voice counters and leveling XP now go through it — **no Postgres write per message**.
  - Stats voice sessions advance every 5 min (`startedAt = now`) and clamp on disable; totals/snapshots are single SQL aggregates (`periodTotals`, `snapshotAverages`); render loads only what `state.sub` needs; Next is capped; boosts render.
  - Economy shop: items must be `roleId`-backed (schema rejects `item`/`custom`), purchase is one idempotent unit (lock → ownership → pending nonce → debit → grant → refund on failure). The currency-destroying path is gone.
  - `/baltop` + leveling leaderboards share `modules/shared/leaderboard.ts` with one batched `members.fetch`.
  - 30 new tests.
- (security) Trusted-executor velocity guard re-added to anti-nuke: `trustedMaxPerMinute` (8) / `trustedMaxPerHour` (40), `0` disables, response `responseTrustedAbuse` (default `revoke-trust`), pure `trustedVelocityBreach()` + manifest fields + tests.
- **Gate after P1–P3 wave:** typecheck ✓, biome 521 ✓, tests 836 passed / 54 skipped (127 files).
- (P10 dashboard) **Design system shipped, dark-first.**
  - Full token layer (`--color-*`, `--space-1..7`, `--radius-*`, `--text-*`, `--leading-*`, `--motion-*`+`--ease`, `--shadow-1`, `--sidebar-w`, `--content-max`, `--tap`) with the old `--radius`/`--shadow` deleted, no aliases. Zero raw hex/rgb outside `app.css` (verified by grep).
  - Primitives in `lib/components/ui/`: `Button`, `Panel`, `Badge`, `Notice`, `Field`, `Table` (caption + `scope` + sr-only actions header), `EmptyState`, `Skeleton`, `FormFeedback`.
  - All 15 route surfaces migrated; the music page's second button/input system deleted; `TimezoneSelect` rewritten as a native select (keyboard accessible).
  - Contrast measured with WCAG luminance: danger/on-danger **7.32:1 dark, 6.54:1 light** (was 2.43:1); accent 11.24:1 / 6.13:1; muted 7.69:1 / 5.81:1.
  - a11y: labels on every input, `aria-label` on icon-only controls, `aria-live` on async regions, focus trap/restore on confirm, `prefers-reduced-motion`, `--tap` targets, sidebar `<details>` disclosure <1024px, single-column forms <640px.
  - Every route now has empty/loading/error/no-permission/bot-not-in-guild states.
  - `dashboard:build` passes.
- (P10 in-bot) **Card library + full redesign shipped.**
  - `@lumi/ui`: semantic accents (`info #5865F2 / success #3BA55D / warning #FAA61A / danger #ED4245 / muted #4E5058`), status glyphs, limits enforced *inside* the library (4000 chars, 40 components, 3 sections × 5 rows, 5×5 buttons; throw in dev, clip in prod), new builders `settingsCard` / `paginatedCard` / `detailCard` / `confirmCard` / `mediaCard` / `makeEmptyCard`, dead surface deleted, `noPingCard` (provable no-op) removed. 41 package tests; `packages/ui` test script finally collects.
  - `renderImage` size guard: PNG passthrough → JPEG 92/80/65 → one 0.75 downscale → typed `ImageTooLargeError`; adopted by rank, shop, balance, stats and quote renders.
  - Built-ins: `/help` is now a paged module catalogue (summary → categories → commands), `/about` is a pitch card with a `versions` subcommand, admin hub/module settings/add-ons/permits rebuilt on the builders, destructive flows use danger `confirmCard` with Cancel first.
  - Community: ticket panel/info/close/transcript/feedback, stats, economy wallet/shop/purchase, leveling rank, quote.
  - Security/roles: 7 security status cards with `● ◐ ○` degradation states, danger confirms for panic/restore/recovery, role-automation counters, role-menu preview + delete confirm, verification challenge.
  - Utility/mod/logs/audio: tempvc 4-button control panel, reminders/afk/nick/info profile cards, moderation case/warn/purge/lock/lockdown/quarantine, compact per-category log cards, **audio `ui.ts` 24 raw components → 0** (`wrapContainer` deleted).
  - Locale: single language (English). Dashboard dates `en-GB` → **`en-US`**; no i18n, no locale config, no system-locale calls anywhere.
- **Final gate:** typecheck ✓ · biome 535 files ✓ · 920 tests passed / 54 skipped (139 files). Baseline was 678.
- **Diff:** 367 files, +22,540 / −16,735 (net +5,805, of which the bulk is new tests and the bug fixes themselves; the plan's −33k target depended on P6/P7/P8, which are not done).
- (P6 deletions) **Packages cut.**
  - `@lumi/foundation` deleted (539): logger → `@lumi/observability`, `AppError`/`errorMessage`/`regex`/`filters`/`isSnowflake`/`asIdList`/`clamp`/`DefaultPrefix` → `@lumi/module-kit`; kept the nullable `requireGuildId` (30 call sites) and deleted the throwing duplicate with zero production callers. `grep '@lumi/foundation'` = 0.
  - `@lumi/audio` deleted (1,137) → `modules/community/audio/lib/`; 12 call sites repointed; root deps `opusscript`, `libsodium-wrappers`, `@distube/ytdl-core`, `@discordjs/voice` removed (0 imports).
  - `src/core/index.ts` barrel deleted (62); `src/index.ts` imports concrete modules.
  - Downloader IPv6 parser replaced with `node:net` BlockList (122 → 56) with a `::ffff:127.0.0.1` test.
  - `@lumi/cache`: 1068 → 489 (−579) — multi-key surface, `get`/`has`/`clear`/`onInvalidate` and the optional-Redis `mget`/`pipeline`/`pttl`/`scan`/`eval` branches deleted; tests −132.
  - **Config invalidation never worked**: publisher used label `lumi:config`, subscriber listened on `config`, with triple-publish compensation. Now one qualified-key bus (`{keys,timestamp}`), subscriber deleted, `ConfigService.close()` gone, invalidation rides `Cache.delete()`.
  - Cache hardening: per-namespace epochs, L1 TTL 5s explicit, disposers + `close()`, one metric per probe, one `TTL` table in module-kit (pinned by a test), one blacklist key per press.
  - `module-kit/lock.ts` deletion **not** done — the audit premise was wrong (19 live call sites, 4 lock semantics). Reported instead of forcing a rewrite of security paths.
- **Gate after P6 deletions:** typecheck ✓ · biome 534 ✓ · 923 tests passed / 54 skipped (141 files).
- (P9) **Dashboard is now read-only Prisma.**
  - RPC routes added and registered by the owning module: settings (`POST /guilds/:id/settings`, `DELETE …/settings/:module`, `POST …/settings/core`), permits CRUD + assignments, role menus, ticket categories/panels/close/claim, verification (`GET`/`POST …/verification/:token[/complete]`), panic, backup delete. Every mutating route re-checks the supplied actor (Manage Server or `admin.*` permit) on the bot side; bot owners get `privileged`.
  - Dashboard write helpers deleted: module-toggle upsert, stale-row delete, `Guild.settings` setters, role-menu/ticket/permit CRUD (including its own `max(number)+1`), verification token minting, panic Redis writes, backup delete, public `/verify` role grant. `VERIFICATION-HANDOFF.md` and the 410 tombstone route are gone; the member verification page now runs against the bot.
  - Web verification is a real flow again: policy, captcha answer, nonce consumption, CAS claim, hierarchy check, role grant, modlog, per-IP rate limit.
  - The `config`-as-plain-object duality in `rpc/settings.ts` is deleted: `asConfigSchema`, the manifest-key fallback and the comment are gone, `mod` and `leveling` got real schemas, and boot now throws if `configFields` exist without a Zod `config`.
- (P11) **Docs, authoring and packaging.**
  - `docs/authoring/{module,addon,packaging}.md`, each ending in an example that exists as a tested fixture (`tests/unit/fixtures/authoring-*`, the addon one runs `validateAddon()`).
  - `SETUP.md` rewritten **Docker-first**, `README.md` rewritten (banner, real badges, Docker quickstart, capability table), 15 drift rows fixed, six old audit scouts archived out of the public tree.
  - Docker path actually executed under podman: `config` resolves, `postgres`+`redis` healthy, `migrate` job runs. First attempt failed on auth because `lumi-v2_postgres_data` was created 2026-10-25 with another password, not because of the compose file.
  - `scripts/link-addon.ts` symlinked into `data/addons` while discovery skips symlinks, so linked add-ons could never load. It now copies, and `addon:unlink` removes the copy; docs updated.
- (fix) **`botVersion` is enforced.** `createModuleLoader({ botVersion })` is now required (throws without it), the bot reads its version from the root `package.json`, and the bundled `dist` carries it (verified in build output). `minBotVersion`/`maxBotVersion` are a real gate; docs corrected.
- **Final gate:** typecheck ✓ · biome 552 files ✓ · **947 tests passed** / 54 skipped (147 files).
- (P6) **Package restructure landed.**
  - `@lumi/module-contracts` owns manifest/config/command/component/listener/task/RPC/data/service types with no runtime values; `module-kit` is runtime-only; `module-runtime` keeps the Zod schema and re-exports the types. The dashboard imports contracts.
  - `@lumi/db` split into `tickets`, `economy`, `moderation`, `roles`, `community`, `analytics` (barrels per domain, root keeps client + composition).
  - `services.helpers` is gone: `services.db.<domain>` (`DatabaseServices`), `services.locks` for lock/cooldown primitives. 81 files migrated.
  - `botVersion` is required by the loader, so manifest version bounds are enforced.
- (P7, bot side) **Add-on API v3.**
  - `ModuleManifestSchema` is `apiVersion: 3`; all 35 manifests bumped; `capabilities` removed from the schema and manifests; the add-on validator now imports the bot schema instead of hand-rolling it.
  - `@lumi/addon-kit`: `defineAddon`, `defineConfig`, `hasPermit`, `deleteGuildUserData`, `deleteUserData`.
  - Add-on services have `db` stripped to `{ cache }` at load time, so no repository/Prisma path; `data` is required.
  - `scripts/link.sh` in the add-ons repo copies instead of symlinking (discovery skips symlinks).
- (P8) **Debloat.**
  - Deleted the `/logging` slash surface; `onLoad`/`onUnload` are optional, and 14 log-only hooks removed.
  - `ModuleConfigService.read/save` dropped the dead `moduleName` parameter (15 call sites).
