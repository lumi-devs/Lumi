# Database

Package: `@lumi/db` (`packages/db`). Postgres + Prisma 7 + `@prisma/adapter-pg`.

## Layout

- `packages/db/src/index.ts` — builds the `pg.Pool`, the `PrismaPg` adapter, and
  the `prisma` singleton; exports `createDatabaseServices(redis)`. The bare
  specifier is client + context only.
- `packages/db/src/cache.ts` — the Redis-backed `CacheFacade` used by repositories.
- Domain subpaths, each its own directory with a barrel: `@lumi/db/tickets`,
  `@lumi/db/economy`, `@lumi/db/moderation` (`moderation`, `security`,
  `verification`), `@lumi/db/roles` (`roles`, `roleMenus`), `@lumi/db/community`
  (`audio`, `leveling`, `utility`, `moduleData`), `@lumi/db/analytics` (`stats`).
- `packages/db/src/scheduler/` — `createSchedulerStore(prisma)`, the durable
  one-off job store used by `@lumi/scheduler` (`scheduled_jobs` table). It owns
  the atomic `FOR UPDATE SKIP LOCKED` claim, lease tokens, retry/backoff writes,
  and cancellation; it is exported from the `@lumi/db` root and wired in
  `src/core/services.ts`.
- `packages/db/prisma/schema.prisma` — models.
- `packages/db/prisma/migrations/` — versioned SQL migrations.
- `prisma.config.ts` (repo root) — points the Prisma CLI at the schema and
  migrations and reads the connection URL from `DATABASE_URL`.

There is no `client.ts`, `createDatabase()`, or `DatabaseService`. The generated
client is the default `@prisma/client` output.

## Client

`packages/db/src/index.ts` constructs the pool and client lazily, but nothing
connects until the first query or `connectDatabase()`. Exports:
`configureDatabase`, `getDatabasePool`, `getPrismaClient`, `prisma`,
`connectDatabase()`, `disconnectDatabase()`, `createDatabaseServices()`, and
the `PrismaClient` / `Prisma` types. `disconnectDatabase()` disconnects Prisma,
then ends the pool, logging (not rethrowing) failures; `src/index.ts` calls both
during boot and shutdown.

Schema and migration commands: `bun run db:generate` (generate client) and
`bun run db:migrate` (development). Apply versioned migrations in
production/CI with `prisma migrate deploy`; never use Redbot-style idempotent
DDL at boot. Additive changes first; destructive changes need an explicit
migration.

## Helpers

`createCoreServices()` builds one `DatabaseServices` tree and exposes it as
`services.db`. It is the only database/cache surface available to first-party
modules; add-ons see only `db.cache`:

```ts
services.db.economy.getBalance(guildId, userId);
services.db.leveling.applyXpBatch([
  {
    guildId,
    userId,
    xp,
    messageCount: 1,
    voiceMinutes: 0,
    lastXpAt: new Date(),
  },
]);
services.db.stats.addMessageCounts([
  { guildId, channelId, userId, bucketStart, count },
]);
services.db.tickets.findTicketByChannel(channelId);
services.db.cache.incr(`key`, 60_000);
```

Helpers own Prisma access, validation, transactions, cache invalidation, and
the Redis key layout. Modules never import `@prisma/client`, `@lumi/db`,
`@lumi/cache`, `@lumi/redis`, or `ioredis` directly; Biome enforces this for
`modules/**` through `noRestrictedImports`.

## Repositories

Persistence lives with its domain:

- `packages/db/src/<domain>/` — the module-facing database/cache API
  (`tickets`, `economy`, `moderation`, `roles`, `community`, `analytics`), one
  subpath export per domain.
- `packages/permits/src/repository.ts` — `PermitRepository`: permits,
  assignments, the per-target Redis quarantine marker, audit log, export/import.
- `src/core/ConfigService.ts` — per-guild settings stored as JSON in
  `Guild.settings`, cached and invalidated through `NamespacedCache`.
- `src/core/ModuleManager.ts` — per-guild enablement in `GuildModule`, mirrored
  into the in-process `ModuleLoader`.

Rules:

- Writes invalidate cache entries after the transaction commits.
- Use `$transaction` for multi-row invariants; do not read-modify-write counters.
- Use conditional `updateMany` plus a `count` check for claims, leases, and
  progress transitions (tickets, bulk-role jobs, leveling) instead of reading a
  row and then writing it unconditionally. A zero count means another worker
  won the race; do not report success.
- Never `upsert` on a read path; create rows on write.
- Do not import `@lumi/db` from addons; it is an internal package.
- Add a new helper instead of exposing Prisma to a module.

## Schema

Core: `Guild`, `Permit`, `PermitAssignment`, `GuildModule`, `ModuleData`,
`ScheduledJob`, `AuditLog`, `SecurityBackup`, `DownloaderRepo`,
`DownloaderModule`.

Feature domains: `LevelingConfig`/`LevelingUser`,
`EconomyConfig`/`EconomyUser`/`EconomyTransaction`, `TempVcConfig`/
`TempVcChannel`, `AfkEntry`, `Reminder`, `StatsSnapshot`/`StatsMessageBucket`/
`StatsVoiceBucket`/`StatsEvent`, `TicketCategory`/`TicketPanel`/`Ticket`/
`TicketMessage`/`TicketNote`/`TicketBlacklist`/`TicketTag`/
`TicketTagApplication`, `RoleMenuGroup`/`RoleMenuOption`/`RoleMenuMessage`/
`RoleMenuTempRole`, `AutorolePending`, `VoiceRole`/`VoiceRoleSession`,
`BulkRoleJob`, `VerificationToken`, `ModerationCase`, `GuildBlacklist`/
`UserBlacklist`, and `AudioSavedTrack`/`AudioHistory`.

## Indexes

Indexes follow measured query shapes, not columns that merely look important:

- `scheduled_jobs (status, run_at)` drives the claim scan and `(guild_id)` drives
  per-guild cancellation/listing.
- `moderation_cases (guild_id, target_id, type, active)` serves `findActive` and
  `countActive`; the older `(guild_id, target_id)` and `(guild_id, type)` stay for
  the other read paths.
- `module_data` reads by full key are covered by the partial unique indexes
  `module_data_guild_scope_key` / `module_data_global_scope_key`; `guild_modules`
  is covered by `(guild_id)` and its `(guild_id, module)` unique index. No
  duplicate indexes are added for those tables.
