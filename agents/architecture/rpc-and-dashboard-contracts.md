# Lumi v2 RPC & Dashboard Contract Specification

This document comprehensively specifies all HTTP RPC endpoints, the cache invalidation flow between Dashboard mutations and Bot TieredCache/Redis PubSub, and documents architectural violations with their clean resolutions.

---

## 1. HTTP RPC Endpoints

All endpoints are mounted under `/api/v1/` on the bot's HTTP server (typically port 3001). Authentication uses a shared `RPC_INTERNAL_TOKEN` via `Authorization: Bearer <token>` header. The bot also accepts requests from loopback addresses (`127.0.0.1`, `::1`, `::ffff:127.0.0.1`) without a token.

### 1.1 Status & Health Endpoints

| Method | Path                  | Auth                              | Input | Response                                                                                                                    | Errors                                                           | Side Effects       |
| ------ | --------------------- | --------------------------------- | ----- | --------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------ |
| GET    | `/healthz`            | Optional (token for full details) | —     | `{ ok: boolean, ready: boolean, checks: Array<{ name: string, healthy: boolean, message?: string, durationMs?: number }> }` | 503 if unhealthy                                                 | Runs health checks |
| GET    | `/ready` or `/readyz` | None                              | —     | `{ ready: boolean }`                                                                                                        | 503 if not ready                                                 | None               |
| GET    | `/api/v1/status`      | Required                          | —     | `{ bot: string                                                                                                              | null, guilds: number, users: number, modules: ModuleSummary[] }` | 401 unauthorized   | None |

### 1.2 Guild Endpoints

| Method | Path                      | Auth     | Input                       | Response                                  | Errors                       | Side Effects             |
| ------ | ------------------------- | -------- | --------------------------- | ----------------------------------------- | ---------------------------- | ------------------------ |
| GET    | `/api/v1/guilds/:guildId` | Required | `guildId` (path, snowflake) | `{ id: string, name: string, icon: string | null, memberCount: number }` | 401, 404 guild_not_found | None |

### 1.3 Module Endpoints

| Method | Path                                                | Auth     | Input                                                        | Response                                                         | Errors                                           | Side Effects                                                                                                                                                                                                     |
| ------ | --------------------------------------------------- | -------- | ------------------------------------------------------------ | ---------------------------------------------------------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/v1/guilds/:guildId/modules`                   | Required | `guildId` (path, snowflake)                                  | `{ modules: ModuleSummary[] }` where each has `enabled: boolean` | 401, 405, 404                                    | None                                                                                                                                                                                                             |
| POST   | `/api/v1/guilds/:guildId/modules/:moduleName/state` | Required | `guildId`, `moduleName` (path), body: `{ enabled: boolean }` | `{ module: string, enabled: boolean }`                           | 400 invalid_body, 401, 404 module_not_found, 405 | 1. Upserts `guild` and `guildModule` in Prisma<br>2. Calls `ModuleLoader.setEnabled()`<br>3. Triggers `syncCommands(guildId)`<br>4. Publishes invalidation to `lumi:invalidation` channel on `modules` namespace |

#### ModuleSummary Type

```typescript
interface ModuleSummary {
  name: string;
  displayName: string;
  emoji: string;
  description: string;
  version: string;
  category: string | null;
  configFields: ConfigField[];
  configKey: string;
  origin: "bundled" | "addon";
}
```

#### ConfigField Type

```typescript
interface ConfigField {
  key: string;
  label: string;
  type:
    | "string"
    | "number"
    | "boolean"
    | "channel"
    | "role"
    | "multi-channel"
    | "multi-role"
    | "multi-string"
    | "json"
    | "escalation"
    | "select";
  description?: string;
  required?: boolean;
  default?: unknown;
  choices?: string[];
  category?: string;
  min?: number;
  max?: number;
  integer?: boolean;
  channelTypes?: number[];
}
```

### 1.4 Config Invalidation Endpoint

| Method | Path                                        | Auth     | Input                       | Response       | Errors        | Side Effects                                                                                                              |
| ------ | ------------------------------------------- | -------- | --------------------------- | -------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/api/v1/guilds/:guildId/config/invalidate` | Required | `guildId` (path, snowflake) | `{ ok: true }` | 401, 404, 405 | Calls `configCache.delete(guildId)` — **only clears Dashboard's local cache**, does NOT publish to bot's invalidation bus |

> **CRITICAL VIOLATION**: This endpoint is called by Dashboard after config writes but only invalidates the Dashboard's own cache. The bot's `ConfigService` cache is NOT invalidated because it doesn't subscribe to the invalidation bus.

### 1.5 Permit Nodes Endpoint

| Method | Path                    | Auth     | Input                                  | Response              | Errors   | Side Effects                                                                   |
| ------ | ----------------------- | -------- | -------------------------------------- | --------------------- | -------- | ------------------------------------------------------------------------------ |
| GET    | `/api/v1/permits/nodes` | Required | `guild_id` (query, optional snowflake) | `{ nodes: string[] }` | 401, 500 | Queries `PermitRepository` for all permit nodes, filtered by guild if provided |

### 1.6 Addon Endpoints

| Method | Path                                | Auth     | Input                                                  | Response                                                                                    | Errors        | Side Effects                                             |
| ------ | ----------------------------------- | -------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------- | ------------- | -------------------------------------------------------- |
| GET    | `/api/v1/addons`                    | Required | —                                                      | `{ repos: RepoWithCandidates[], installed: InstalledAddon[], autoUpdate: AutoUpdateState }` | 401, 405      | Lists all repos, installed addons, and auto-update state |
| POST   | `/api/v1/addons/repos`              | Required | body: `{ name: string, url: string, branch?: string }` | `{ repo: Repo }`                                                                            | 400, 401, 405 | Adds new addon repo                                      |
| DELETE | `/api/v1/addons/repos/:name`        | Required | `name` (path)                                          | `{ ok: true }`                                                                              | 400, 401, 405 | Removes addon repo                                       |
| POST   | `/api/v1/addons/repos/:name/update` | Required | `name` (path)                                          | `{ result: RepoUpdateResult }`                                                              | 400, 401, 405 | Updates addon repo (git pull)                            |
| POST   | `/api/v1/addons/install`            | Required | body: `{ repo: string, module: string }`               | `{ ok: true }`                                                                              | 400, 401, 405 | Installs addon module                                    |
| DELETE | `/api/v1/addons/modules/:name`      | Required | `name` (path)                                          | `{ ok: true }`                                                                              | 400, 401, 405 | Uninstalls addon module                                  |
| POST   | `/api/v1/addons/modules/:name/pin`  | Required | `name` (path), body: `{ pinned: boolean }`             | `{ ok: true }`                                                                              | 400, 401, 405 | Pins/unpins addon module                                 |

### 1.7 Backup Endpoints

| Method | Path                                                | Auth     | Input                        | Response                                                 | Errors                                              | Side Effects                                                                                |
| ------ | --------------------------------------------------- | -------- | ---------------------------- | -------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| GET    | `/api/v1/guilds/:guildId/backups/:backupId/preview` | Required | `guildId`, `backupId` (path) | `{ backup: BackupSummary, diff: BackupDiff }`            | 401, 404 guild_not_found/backup_not_found, 405, 500 | Builds diff of backup vs current guild state                                                |
| POST   | `/api/v1/guilds/:guildId/backups/:backupId/restore` | Required | `guildId`, `backupId` (path) | `{ backup: BackupSummary, result: BackupRestoreResult }` | 401, 404, 405, 500                                  | Restores guild from backup via `restoreBackup()` — writes to Prisma, creates roles/channels |

---

## 2. Cache Invalidation Flow

### 2.1 Architecture Overview

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                         DASHBOARD (SvelteKit)                               │
│  ┌─────────────┐    ┌──────────────────┐    ┌────────────────────────────┐  │
│  │ Form Action │───▶│ mutateSettings() │───▶│ Prisma (PostgreSQL)        │  │
│  │ (save/reset)│    │ Serializable tx  │    │ guild.settings JSON        │  │
│  └─────────────┘    └────────┬─────────┘    └────────────────────────────┘  │
│                              │                                              │
│                              ▼                                              │
│                     ┌──────────────────┐    ┌────────────────────────────┐  │
│                     │ rpcRequest()     │───▶│ BOT RPC: POST              │  │
│                     │ POST /config/    │    │ /guilds/:id/config/        │  │
│                     │ invalidate       │    │ invalidate                 │  │
│                     └────────┬─────────┘    └────────────────────────────┘  │
│                              │                                              │
│                              ▼                                              │
│                     ┌──────────────────┐                                    │
│                     │ invalidateModule │                                    │
│                     │ Catalog()        │                                    │
│                     └──────────────────┘                                    │
└─────────────────────────────────────────────────────────────────────────────┘
                                              │
                                              ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                           BOT (Node.js)                                     │
│  ┌──────────────────────────────────────────────────────────────────────┐   │
│  │ RPC Handler: /api/v1/guilds/:guildId/config/invalidate               │   │
│  │   → configCache.delete(guildId)  ◀── Dashboard's cache only!        │   │
│  └──────────────────────────────────────────────────────────────────────┘   │
│                                                                             │
│  ┌──────────────────────────────────────────────────────────────────────┐   │
│  │ ConfigService (Bot)                                                  │   │
│  │   - Cache: NamespacedCache<GuildSettings> (L1 LRU + L2 Redis)        │   │
│  │   - TTL: 60 seconds                                                  │   │
│  │   - invalidate() called on mutate → **NOT SUBSCRIBED TO BUS** ❌    │   │
│  └──────────────────────────────────────────────────────────────────────┘   │
│                                                                             │
│  ┌──────────────────────────────────────────────────────────────────────┐   │
│  │ InvalidationBus (@lumi/redis)                                        │   │
│  │   - Channel: "lumi:invalidation"                                     │   │
│  │   - Message: { namespace, keys[], timestamp }                        │   │
│  │   - Publisher + Subscriber Redis connections                         │   │
│  │   - Local listener registry per namespace                            │   │
│  └──────────────────────────────────────────────────────────────────────┘   │
│                                                                             │
│  ┌──────────────────────────────────────────────────────────────────────┐   │
│  │ ModuleLoader.setEnabled() → publishes to "modules" namespace         │   │
│  │   if (invalidation) await invalidation.invalidate("modules", [guildId])│
│  └──────────────────────────────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────────────────────────────┘
```

### 2.2 Message Sequences

#### Sequence 1: Dashboard Module Enable/Disable (WORKING)

```
Dashboard                          Bot RPC                          Bot Services
   │                                  │                                  │
   │──── POST /guilds/:id/modules/    │                                  │
   │      /:name/state {enabled} ────▶│                                  │
   │                                  │                                  │
   │                                  │── Prisma upsert guildModule ────▶│
   │                                  │                                  │
   │                                  │── ModuleLoader.setEnabled() ────▶│
   │                                  │                                  │
   │                                  │── syncCommands(guildId) ────────▶│
   │                                  │                                  │
   │                                  │── InvalidationBus.invalidate(    │
   │                                  │     "modules", [guildId]) ──────▶│
   │                                  │                                  │
   │◀─── 200 {module, enabled} ───────│                                  │
   │                                  │                                  │
   │                                  │              ┌──────────────────┐
   │                                  │              │ Other Bot        │
   │                                  │              │ Instances        │
   │                                  │              │ (subscribed to   │
   │                                  │              │  "modules" ns)   │
   │                                  │              │                  │
   │                                  │◀─── Pub/Sub ──│ Invalidate L1   │
   │                                  │              │ cache for guild  │
   │                                  │              └──────────────────┘
   │                                  │                                  │
```

#### Sequence 2: Dashboard Module Config Save (BROKEN - No Bot Invalidation)

```
Dashboard                          Bot RPC                          Bot Services
   │                                  │                                  │
   │── setGuildSetting() ────────────▶│                                  │
   │   (Prisma transaction)           │                                  │
   │                                  │                                  │
   │── rpcRequest(                    │                                  │
   │   POST /guilds/:id/              │                                  │
   │   config/invalidate) ───────────▶│                                  │
   │                                  │                                  │
   │                                  │── configCache.delete(guildId)    │
   │                                  │   (Dashboard's cache ONLY!)      │
   │                                  │                                  │
   │◀─── 200 {ok: true} ─────────────│                                  │
   │                                  │                                  │
   │                                  │   ❌ ConfigService cache         │
   │                                  │      NOT invalidated!            │
   │                                  │   ❌ No Pub/Sub message sent     │
   │                                  │                                  │
   │                                  │              ┌──────────────────┐
   │                                  │              │ Other Bot        │
   │                                  │              │ Instances        │
   │                                  │              │                  │
   │                                  │              │ Stale config     │
   │                                  │              │ served for 60s   │
   │                                  │              │ (TTL expiry)     │
   │                                  │              └──────────────────┘
   │                                  │                                  │
```

#### Sequence 3: Dashboard Security Config Save (BROKEN - Same Issue)

```
Dashboard                          Bot                                  Bot Services
   │                                  │                                  │
   │── setGuildSetting(guildId,       │                                  │
   │     "security", data)            │                                  │
   │   (Prisma transaction)           │                                  │
   │                                  │                                  │
   │                                  │   ❌ No RPC call at all!         │
   │                                  │   ❌ No invalidation published   │
   │                                  │                                  │
   │                                  │   Bot ConfigService cache        │
   │                                  │   serves stale data for 60s      │
   │                                  │                                  │
```

### 2.3 Invalidation Bus Protocol

**Channel**: `lumi:invalidation`

**Message Format**:

```typescript
interface InvalidationMessage {
  namespace: string; // "config" | "modules" | "permits" | custom
  keys: string[]; // Guild IDs or cache keys to invalidate
  timestamp: number; // Unix ms
}
```

**Namespaces Used**:

- `config` — Guild configuration (guild.settings JSON) — **published by ConfigService.mutate() but never subscribed**
- `modules` — Module enable/disable state — **published by ModuleLoader.setEnabled(), subscribed by Dashboard only**
- `permits` — Permit node catalog — not currently published

---

## 3. Architectural Violations & Resolutions

### 3.1 VIOLATION: ConfigService Cache Not Subscribed to Invalidation Bus

**Location**: `lumi-v2/src/core/ConfigService.ts`

**Problem**: `ConfigService` accepts an optional `invalidation: InvalidationBus` in options and calls `invalidation.invalidate("config", [guildId])` on mutation (line 73), but **never subscribes** to the bus to receive invalidations from other instances or from the Dashboard.

**Evidence**:

```typescript
// ConfigService.ts:72-73 - Publishes but doesn't subscribe
await this.options.cache?.delete(guildId);
await this.options.invalidation?.invalidate("config", [guildId]);
```

**Impact**:

- Bot instances serve stale config for up to 60s (TTL) after Dashboard changes
- No cross-instance cache coherence for config changes
- Dashboard's `invalidateGuildConfig()` RPC only clears Dashboard's own cache

**Resolution**:

```typescript
// In ConfigService constructor:
constructor(private readonly options: ConfigServiceOptions) {
  if (options.invalidation) {
    this.unsubscribeConfig = options.invalidation.subscribe("config", (keys) => {
      for (const key of keys) {
        this.options.cache?.delete(key);
      }
    });
  }
}

// Add cleanup:
private unsubscribeConfig?: () => void;

async close(): Promise<void> {
  this.unsubscribeConfig?.();
}
```

---

### 3.2 VIOLATION: Dashboard Config Writes Don't Publish Invalidation to Bot

**Location**: `lumi-v2/apps/dashboard/src/lib/server/settings.ts:63`, `lumi-v2/apps/dashboard/src/routes/guilds/[guildId]/modules/[module]/+page.server.ts:226`

**Problem**: Dashboard calls `invalidateGuildConfig(guildId)` after config writes, which calls `POST /api/v1/guilds/:id/config/invalidate` on the bot. This endpoint only calls `configCache.delete(guildId)` — the **Dashboard's** cache. It does NOT publish to the invalidation bus.

**Impact**: Bot's ConfigService cache never invalidated on config changes.

**Resolution**: Change the bot's config invalidate handler to publish to the bus:

```typescript
// rpcRoutes.ts createConfigHandler - ADD invalidation bus parameter
export interface ConfigRouteOptions {
  configCache: { delete(...keys: string[]): Promise<void> };
  invalidation?: InvalidationBus; // ADD THIS
  token: string | undefined;
}

// In handler:
await configCache.delete(match[1]!);
if (invalidation) {
  await invalidation.invalidate("config", [match[1]!]); // PUBLISH TO BUS
}
finish(200, { ok: true });
```

---

### 3.3 VIOLATION: Direct Prisma Writes Bypassing Invalidation

**Locations**:

- `lumi-v2/apps/dashboard/src/routes/guilds/[guildId]/security/+page.server.ts` lines 252, 276, 297, 396, 453, 474, 515, 542, 562
- `lumi-v2/apps/dashboard/src/routes/guilds/[guildId]/modules/[module]/+page.server.ts` lines 203, 240, 354, 391
- `lumi-v2/apps/dashboard/src/routes/guilds/[guildId]/modules/+page.server.ts` line 120

**Problem**: Dashboard writes directly to Prisma via `setGuildSetting()`, `deleteGuildSetting()`, `getPrisma().guildModule.upsert()`, `getPrisma().securityBackup.deleteMany()`, etc. These bypass:

1. Bot's `ConfigService.mutate()` (which has retry logic and invalidation)
2. Any invalidation publication
3. Audit logging consistency

**Specific Cases**:

| File                             | Line | Operation                                                            | Missing                           |
| -------------------------------- | ---- | -------------------------------------------------------------------- | --------------------------------- |
| security/+page.server.ts         | 252  | `setGuildSetting(guildId, "security", ...)`                          | No RPC invalidate, no module sync |
| security/+page.server.ts         | 276  | `setGuildSetting(guildId, "panic", ...)`                             | No RPC invalidate                 |
| security/+page.server.ts         | 297  | `setGuildSetting(guildId, "backups", ...)`                           | No RPC invalidate                 |
| security/+page.server.ts         | 396  | `setGuildSetting(guildId, "verification", ...)`                      | Has RPC + invalidate ✓            |
| security/+page.server.ts         | 453  | `redis.set(panicKey...)`                                             | Direct Redis, no invalidation     |
| security/+page.server.ts         | 474  | `redis.del(panicKey...)`                                             | Direct Redis, no invalidation     |
| modules/[module]/+page.server.ts | 203  | `setGuildSetting(guildId, module.configKey, ...)`                    | Has RPC + invalidate ✓            |
| modules/[module]/+page.server.ts | 240  | `deleteGuildSetting(guildId, module.configKey)`                      | Has RPC + invalidate ✓            |
| modules/[module]/+page.server.ts | 354  | `setGuildSetting(guildId, module.configKey, ...)` (generator)        | **Missing RPC invalidate!**       |
| modules/[module]/+page.server.ts | 391  | `setGuildSetting(guildId, module.configKey, ...)` (generator remove) | **Missing RPC invalidate!**       |
| modules/+page.server.ts          | 120  | `getPrisma().guildModule.deleteMany()`                               | **Missing RPC invalidate!**       |

**Resolution**:

1. All config writes must go through a unified `ConfigService`-like abstraction that handles Prisma + invalidation atomically
2. Or: Every direct Prisma write must be followed by `invalidateGuildConfig(guildId)` RPC call
3. Better: Move config writes to bot-side RPC endpoints so bot owns the mutation + invalidation

---

### 3.4 VIOLATION: Hardcoded Module Paths & Regex Sharing

**Locations**:

- `lumi-v2/src/core/rpcRoutes.ts:149` — `/^\/api\/v1\/guilds\/([0-9]+)\/modules$/`
- `lumi-v2/src/core/rpcRoutes.ts:164` — `/^\/api\/v1\/guilds\/([0-9]+)\/modules\/([^/]+)\/state$/`
- `lumi-v2/src/core/rpcRoutes.ts:249` — `/^\/api\/v1\/guilds\/([0-9]+)\/config\/invalidate$/`
- `lumi-v2/src/core/rpcRoutes.ts:565` — `/^\/api\/v1\/guilds\/([0-9]+)\/backups\/([^/]+)\/(preview|restore)$/`
- `lumi-v2/apps/dashboard/src/routes/guilds/[guildId]/modules/+page.server.ts:12` — `z.string().regex(/^[a-z][a-z0-9-]*$/)`
- `lumi-v2/apps/dashboard/src/lib/server/rpc.ts:316` — `/api/v1/guilds/${encodeURIComponent(guildId)}/config/invalidate`

**Problem**: Route patterns duplicated between bot (handler regex) and dashboard (client URL construction). Module name validation regex duplicated. No single source of truth for API contract.

**Resolution**: Extract shared route definitions:

```typescript
// shared/api-contract.ts
export const ApiRoutes = {
  modules: {
    list: (guildId: string) => `/api/v1/guilds/${guildId}/modules`,
    state: (guildId: string, moduleName: string) =>
      `/api/v1/guilds/${guildId}/modules/${encodeURIComponent(moduleName)}/state`,
  },
  config: {
    invalidate: (guildId: string) =>
      `/api/v1/guilds/${guildId}/config/invalidate`,
  },
  backups: {
    preview: (guildId: string, backupId: string) =>
      `/api/v1/guilds/${guildId}/backups/${encodeURIComponent(backupId)}/preview`,
    restore: (guildId: string, backupId: string) =>
      `/api/v1/guilds/${guildId}/backups/${encodeURIComponent(backupId)}/restore`,
  },
  // ...
} as const;

export const ModuleNameRegex = /^[a-z][a-z0-9-]*$/;
```

---

### 3.5 VIOLATION: No Optimistic Locking / Concurrent Edit Protection

**Location**: `lumi-v2/apps/dashboard/src/lib/server/settings.ts:40-69`, `lumi-v2/src/core/ConfigService.ts:49-85`

**Problem**: Both Dashboard and Bot use Serializable isolation transactions but no version/ETag checking. Last-write-wins across tabs/instances.

**Evidence**:

- Prisma `guild.settings` is JSON field with no version column
- `mutateSettings()` retries only on P2002/P2034 (unique constraint), not on concurrent modification
- No `If-Match` / ETag headers on config reads
- CSRF token is per-session, not per-form

**Resolution**: Add version field to guild settings:

```prisma
// prisma/schema.prisma
model Guild {
  // ...
  settings     Json    @default("{}")
  settingsVersion Int   @default(0)  // ADD
}
```

```typescript
// ConfigService.mutate() - add version check
const settings = await this.options.prisma.$transaction(
  async (tx) => {
    const guild = await tx.guild.findUnique({
      where: { id: guildId },
      select: { settings: true, settingsVersion: true },
    });
    const next = mutate(asSettings(guild?.settings));
    await tx.guild.update({
      where: { id: guildId, settingsVersion: guild?.settingsVersion ?? 0 },
      data: {
        settings: next as Prisma.InputJsonValue,
        settingsVersion: { increment: 1 },
      },
    });
    return next;
  },
  { isolationLevel: "Serializable" },
);
```

---

### 3.6 VIOLATION: Dashboard Module Catalog Cache Invalidation Incomplete

**Location**: `lumi-v2/apps/dashboard/src/routes/guilds/[guildId]/modules/[module]/+page.server.ts:354-366, 384-402`

**Problem**: TempVC generator add/remove actions write to Prisma via `setGuildSetting()` but **do not call** `invalidateModuleCatalog(guildId)` or any RPC invalidation.

**Impact**: Dashboard shows stale generator list until cache TTL expires (60s).

**Resolution**: Add `await invalidateModuleCatalog(guildId)` after generator mutations.

---

### 3.7 VIOLATION: Bot Module Enable Publishes Invalidation But Config Changes Don't

**Location**: `lumi-v2/src/core/rpcRoutes.ts:215-216`

**Problem**: Module enable/disable correctly publishes to `modules` namespace:

```typescript
await moduleLoader.setEnabled(moduleName, guildId, enabled);
await syncCommands?.(guildId);
if (invalidation) {
  await invalidation.invalidate("modules", [guildId]);
}
```

But config changes (via `POST /config/invalidate`) don't publish to `config` namespace.

**Resolution**: Add invalidation bus to config handler (see 3.2).

---

### 3.8 VIOLATION: Security Settings (panic, backups) Written Without Any Bot Notification

**Location**: `lumi-v2/apps/dashboard/src/routes/guilds/[guildId]/security/+page.server.ts:276, 297, 453, 474`

**Problem**:

- Panic mode: Written directly to Redis (`redis.set(panicKey...)`) — bot reads from same Redis key so it works, but no invalidation event
- Backups: Written to Prisma `guild.settings` — bot cache not invalidated
- Security config: Written to Prisma — bot cache not invalidated

**Resolution**:

1. For Redis-based settings (panic): Add Pub/Sub notification on same channel
2. For Prisma-based settings: Use ConfigService or RPC invalidate

---

### 3.9 VIOLATION: Backup Restore Bypasses ConfigService/Invalidation

**Location**: `lumi-v2/src/core/rpcRoutes.ts:625`

**Problem**: `restoreBackup()` writes directly to Prisma (roles, channels, guild settings) but does not invalidate any caches.

**Resolution**: After restore, publish invalidation for `config`, `modules`, and any affected namespaces.

---

### 3.10 VIOLATION: TieredCache Implementation Missing

**Status**: Per audits (`scout-existing-agents.md`, `001-caching-patterns.md`), the `TieredCache` (L1 LRU + L2 Redis + single-flight + Pub/Sub) was designed but **never implemented**. Current `@lumi/cache` package has basic L1+L2 but:

- No single-flight deduplication
- L1 is simple Map, not LRU with max size
- Invalidation bus integration exists but not used by ConfigService

**Files**:

- `lumi-v2/packages/cache/src/cache.ts` — Has L1 Map, L2 Redis, invalidation bus integration
- `lumi-v2/packages/redis/src/invalidation.ts` — Pub/Sub bus implemented
- `lumi-v2/src/core/ConfigService.ts` — Uses `NamespacedCache` but doesn't subscribe

**Resolution**: Complete TieredCache implementation per RFC 0001 and wire ConfigService to subscribe.

---

## 4. Invariant Rules

### 4.1 Cache Coherence Invariants

| Invariant                                                             | Current Status | Required Fix                                                                 |
| --------------------------------------------------------------------- | -------------- | ---------------------------------------------------------------------------- |
| **I1**: All guild config mutations invalidate bot ConfigService cache | ❌ Broken      | Subscribe ConfigService to invalidation bus; publish from all mutation paths |
| **I2**: All module enable/disable invalidate module state cache       | ✅ Working     | Maintain                                                                     |
| **I3**: Dashboard cache invalidated after bot mutations               | ⚠️ Partial     | Dashboard subscribes to `modules` ns; add `config` ns subscription           |
| **I4**: Cross-instance cache coherence via Pub/Sub                    | ❌ Broken      | Complete TieredCache + wire all services                                     |

### 4.2 Mutation Invariants

| Invariant                                                          | Current Status | Required Fix                                                        |
| ------------------------------------------------------------------ | -------------- | ------------------------------------------------------------------- |
| **M1**: All Prisma config writes go through ConfigService.mutate() | ❌ Broken      | Centralize mutations; deprecate direct Prisma writes                |
| **M2**: All mutations publish invalidation                         | ❌ Broken      | Add invalidation to config handler, backup restore, security writes |
| **M3**: Optimistic locking prevents lost updates                   | ❌ Missing     | Add version field + check                                           |
| **M4**: Audit log recorded for all mutations                       | ✅ Working     | Maintain                                                            |

### 4.3 API Contract Invariants

| Invariant                                           | Current Status | Required Fix                          |
| --------------------------------------------------- | -------------- | ------------------------------------- |
| **A1**: Single source of truth for route paths      | ❌ Duplicated  | Extract shared route constants        |
| **A2**: Input/output schemas documented & validated | ⚠️ Partial     | Add Zod schemas for all RPC endpoints |
| **A3**: Error codes consistent                      | ⚠️ Partial     | Standardize error response format     |
| **A4**: Authentication consistent                   | ✅ Working     | Maintain Bearer + loopback            |

---

## 5. Complete Endpoint Specification Summary

### 5.1 Bot → Dashboard RPC Calls (Dashboard as Client)

| Dashboard Function        | RPC Endpoint                                   | Purpose                             |
| ------------------------- | ---------------------------------------------- | ----------------------------------- |
| `fetchModules()`          | GET `/api/v1/guilds/:id/modules`               | Module catalog with enabled state   |
| `setModuleStateViaRpc()`  | POST `/api/v1/guilds/:id/modules/:name/state`  | Enable/disable module               |
| `fetchPermitNodes()`      | GET `/api/v1/permits/nodes?guild_id=`          | Permit node catalog                 |
| `fetchAddons()`           | GET `/api/v1/addons`                           | Addon repos, installed, auto-update |
| `addAddonRepo()`          | POST `/api/v1/addons/repos`                    | Add addon repository                |
| `removeAddonRepo()`       | DELETE `/api/v1/addons/repos/:name`            | Remove addon repository             |
| `updateAddonRepo()`       | POST `/api/v1/addons/repos/:name/update`       | Update addon repo                   |
| `installAddon()`          | POST `/api/v1/addons/install`                  | Install addon module                |
| `uninstallAddon()`        | DELETE `/api/v1/addons/modules/:name`          | Uninstall addon                     |
| `pinAddon()`              | POST `/api/v1/addons/modules/:name/pin`        | Pin/unpin addon                     |
| `fetchBackupPreview()`    | GET `/api/v1/guilds/:id/backups/:bid/preview`  | Backup diff preview                 |
| `restoreBackupViaRpc()`   | POST `/api/v1/guilds/:id/backups/:bid/restore` | Restore from backup                 |
| `invalidateGuildConfig()` | POST `/api/v1/guilds/:id/config/invalidate`    | Invalidate bot config cache         |

### 5.2 Dashboard → Bot Invalidation Publications (Current vs Required)

| Dashboard Action         | Current Publication                 | Required Publication                       |
| ------------------------ | ----------------------------------- | ------------------------------------------ |
| Module enable/disable    | ✅ `modules` ns via RPC handler     | ✅ Already works                           |
| Module config save       | ❌ Only Dashboard cache             | ✅ `config` ns + `modules` ns              |
| Module config reset      | ❌ Only Dashboard cache             | ✅ `config` ns + `modules` ns              |
| TempVC generator add     | ❌ Nothing                          | ✅ `config` ns                             |
| TempVC generator remove  | ❌ Nothing                          | ✅ `config` ns                             |
| Security config save     | ❌ Nothing                          | ✅ `config` ns                             |
| Panic config save        | ❌ Nothing                          | ✅ `config` ns                             |
| Backups config save      | ❌ Nothing                          | ✅ `config` ns                             |
| Verification config save | ✅ `modules` ns (via module enable) | ✅ `config` ns + `modules` ns              |
| Panic mode start/end     | ❌ Nothing (Redis direct)           | ✅ `config` ns or custom `panic` ns        |
| Backup restore           | ❌ Nothing                          | ✅ `config` ns + `modules` ns + `roles` ns |
| Stale module remove      | ❌ Nothing                          | ✅ `modules` ns                            |

---

## 6. Recommended Implementation Order

1. **Immediate (Correctness)**:
   - Wire `ConfigService` to subscribe to invalidation bus (`config` namespace)
   - Modify `createConfigHandler` to accept `invalidation` bus and publish on invalidate
   - Add `invalidateModuleCatalog()` call to TempVC generator actions

2. **High (Completeness)**:
   - Add invalidation publication to all Dashboard config writes (security, panic, backups)
   - Add invalidation publication to backup restore
   - Add `config` namespace subscription to Dashboard cache

3. **Medium (Architecture)**:
   - Extract shared API route constants
   - Add version field to `Guild` model for optimistic locking
   - Centralize config mutations through ConfigService (bot-side RPC endpoints)

4. **Low (Polish)**:
   - Complete TieredCache implementation with single-flight
   - Add Zod schemas for all RPC request/response bodies
   - Standardize error response format

---

## 7. Type Definitions Reference

### 7.1 RPC Error Response

```typescript
interface RpcError {
  error: string; // "unauthorized" | "not_found" | "invalid_body" | "method_not_allowed" | "module_not_found" | "guild_not_found" | "backup_not_found" | "internal_error" | "restore_failed" | string
}
```

### 7.2 Module State Result

```typescript
interface ModuleStateResult {
  ok: boolean;
  error?: string;
}
```

### 7.3 Backup Types

```typescript
interface BackupStats {
  roles: number;
  channels: number;
  settingsKeys: number;
}

interface BackupChange {
  type: "create" | "update" | "delete";
  entity: "role" | "channel" | "setting";
  name?: string;
  details?: Record<string, unknown>;
}

interface BackupDiff {
  roles: BackupChange[];
  channels: BackupChange[];
  settings: BackupChange[];
}

interface BackupSummary {
  id: string;
  reason: string;
  createdAt: string; // ISO 8601
  stats: BackupStats;
}

interface BackupPreview {
  backup: BackupSummary;
  diff: BackupDiff;
}

interface BackupRestoreResult {
  rolesCreated: number;
  rolesUpdated: number;
  channelsCreated: number;
  channelsUpdated: number;
  warnings: string[];
}
```

### 7.4 Addon Types

```typescript
interface RepoWithCandidates {
  name: string;
  url: string;
  branch: string;
  candidates: string[];
}

interface InstalledAddon {
  name: string;
  version: string;
  repo: string;
  pinned: boolean;
}

interface AutoUpdateState {
  enabled: boolean;
  intervalHours: number;
}

interface AddonCatalog {
  repos: RepoWithCandidates[];
  installed: InstalledAddon[];
  autoUpdate: AutoUpdateState;
}
```

---

_Generated from code analysis of `lumi-v2/src/core/rpcRoutes.ts`, `lumi-v2/src/core/rpcRouter.ts`, `lumi-v2/apps/dashboard/`, and related packages._
