# `@lumi/module-kit` API Reference

```ts
import { defineModule, TTL, withKeyLock } from "@lumi/module-kit";
import { createMockModuleServices } from "@lumi/module-kit/testing";
```

`@lumi/module-kit` (`packages/module-kit/`) is the public contract between Lumi and first-party modules (`modules/*`) or third-party addons (`data/addons/*`). Modules should only import from `@lumi/module-kit`, never from host internals.

---

## 1. Module Definition & Lifecycle

```ts
export type Disposer = () => void | Promise<void>;

export function defineModule<T extends ModuleDefinition>(def: T): T;
```

| Field                                                    | Type                                                | Notes                                                                     |
| :------------------------------------------------------- | :-------------------------------------------------- | :------------------------------------------------------------------------ |
| `name`, `displayName`, `emoji`, `description`, `version` | `string`                                            | Required metadata.                                                        |
| `config`                                                 | `unknown`                                           | Module config schema/fields.                                              |
| `commands`                                               | `readonly CommandDefinition[]`                      | Slash and prefix commands (`src/core/dispatch.ts`, `src/core/prefix.ts`). |
| `components`                                             | `readonly ComponentHandlerDefinition[]`             | Declarative button, select menu, and modal handlers.                      |
| `rpcRoutes`                                              | `readonly ModuleRpcRoute[]`                         | HTTP RPC routes mounted while the module is loaded.                       |
| `listeners`                                              | `readonly ListenerDefinition[]`                     | Discord.js event listeners (`event`, `handler`, `once`).                  |
| `tasks`                                                  | `readonly TaskDefinition[]`                         | Cron jobs, run once per replica per due minute (`name`, `cron`, `handler`, `timezone`). Iterate only your own shard set. |
| `permitNodes`                                            | `readonly string[]`                                 | Custom permit nodes exposed via `GET /api/v1/permits/nodes`.              |
| `dataLifecycle`                                          | `ModuleDataLifecycle`                               | Optional GDPR `exportUserData` / `deleteUserData` hooks.                  |
| `dependencies`                                           | `Readonly<Record<string, string>>`                  | Module dependency version constraints.                                    |
| `requirements`, `conflicts`                              | `readonly string[]`                                 | Required or conflicting module names.                                     |
| `onLoad(services)`                                       | `(services: ModuleServices) => Promise<Disposer[]>` | Runs on load; returned disposers run in reverse/cleanup order on unload.  |
| `onUnload(services)`                                     | `(services: ModuleServices) => Promise<void>`       | Runs on unload after disposers finish.                                    |
| `onReady(services)`                                      | `(services: ModuleServices) => Promise<void>`       | Optional; runs once the Discord client is ready.                          |
| `onCommandError(error, interaction, services)`           | `(...) => Promise<boolean>`                         | Optional; return `true` to suppress default error handling.               |

---

## 2. `ScopedDataStore` (`services.data`)

Isolated key-value persistence backed by `moduleData` (L1+L2 cached) with per-key locking.

### Scopes

- `guild(guildId): ScopedDataAccessor`
- `user(userId): ScopedDataAccessor`
- `member(guildId, userId): ScopedDataAccessor`
- `channel(guildId, channelId): ScopedDataAccessor`
- `role(guildId, roleId): ScopedDataAccessor`
- `global(): ScopedDataAccessor`
- `custom(namespace, ...ids): ScopedDataAccessor`
- `defineSchema<S extends Record<string, unknown>>(scope, defaults): TypedDataStore<S>`

### `ScopedDataAccessor`

```ts
get<T>(key: string, defaultValue?: T): Promise<T | null>
getMany<T>(keys: readonly string[]): Promise<Map<string, T | null>>
getOrDefault<T>(key: string, defaultValue: T): Promise<T>
set<T>(key: string, value: T, options?: { ttlMs?: number }): Promise<void>
delete(key: string): Promise<boolean>
incr(key: string, delta?: number, options?: { ttlMs?: number }): Promise<number>
incrBounded(key: string, delta: number, options: { min?: number; max?: number; ttlMs?: number }): Promise<{ ok: boolean; value: number }>
take<T>(key: string): Promise<T | null>
takeIf<T>(key: string, predicate: (value: T) => boolean): Promise<T | null>
list<T>(options?: { prefix?: string; limit?: number; after?: string }): Promise<{ rows: Array<{ id: string; key: string; value: T }>; hasMore: boolean }>
clear(): Promise<number>
withLock<T>(key: string, fn: () => Promise<T>, ttlMs?: number): Promise<T>
```

- `get` returns `null` when missing and no `defaultValue` is passed; `getOrDefault` always returns `T`.
- `incrBounded` performs an atomic check-and-increment; when out of bounds, `ok` is `false` and `value` is unchanged.
- `take` and `takeIf` atomically read and delete matching entries, returning `null` if absent or predicate returns `false`.

### `TypedDataStore<S>`

Created via `services.data.defineSchema(scope, defaults)` or `createTypedStore(scope, defaults)`:

```ts
get<K extends keyof S & string>(key: K): Promise<S[K]>
set<K extends keyof S & string>(key: K, value: S[K], options?: { ttlMs?: number }): Promise<void>
delete<K extends keyof S & string>(key: K): Promise<boolean>
update<K extends keyof S & string>(key: K, updater: (current: S[K]) => S[K] | Promise<S[K]>, options?: { ttlMs?: number }): Promise<S[K]>
getAll(): Promise<S>
reset<K extends keyof S & string>(key: K): Promise<void>
clear(): Promise<number>
```

---

## 3. `ModuleServices` Extension Points

| Service                 | Type                       | Contract                                                                                                                                                 |
| :---------------------- | :------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `services.cache`        | `NamespacedCache<unknown>` | L1+L2 cache already scoped to `mod:<module>` (`getOrLoad`, `set`, `delete`, `namespace`, `close`). Add-ons use this; first-party modules use `services.db.cache`. |
| `services.paths`        | `ModulePaths`              | Module-scoped filesystem paths (`dataDir`, optional `bundledDir`, `resolveData(...parts)`).                                                              |
| `services.capabilities` | `ModuleCapabilityRegistry` | Cross-module registry (`provide<T>(name, api, version?): () => void`, `get<T>(name): T                                                                   | undefined`, `has(name): boolean`). Provided capabilities are auto-removed on unload. |
| `services.shop`         | `ModuleShopService`        | Register `ShopPerkDefinition` entries the economy shop can sell (`register`, `get`, `list`). Entries are auto-removed on unload.                         |
| `services.modlog`       | `ModuleModlogService`      | `registerCaseType(def)` and `createCase(input): Promise<ModlogCaseRecord                                                                                 | null>`.                                                                              |
| `services.rpc`          | `ModuleRpcService`         | `registerRoute(route): () => void` for imperative HTTP RPC routes (auto-cleaned on unload), alongside declarative `rpcRoutes`.                           |

---

## 4. Declarative `components` Routing

Declare `components` on `ModuleDefinition` instead of wiring raw `interactionCreate` listeners:

```ts
components: [
  {
    customIdPrefix: "mymod:confirm:",
    guildOnly: true,
    userPermissions: [PermissionFlagsBits.ManageGuild],
    cooldownSeconds: 3,
    async handler(interaction, services) {
      // MessageComponentInteraction | ModalSubmitInteraction
    },
  },
];
```

`ComponentHandlerDefinition` fields: `customIdPrefix`, `customIdPattern`, `guildOnly`, `requiresAdmin`, `ownerOnly`, `requiredPermit`, `botPermissions`, `userPermissions`, `cooldownSeconds`, `handler`.

---

## 5. Helpers (`@lumi/module-kit`)

### Config

Read guild-level settings through `services.config` (`get`, `getAll`, `set`, `update`, `reset`).
Module config lives in `services.moduleConfig.read(guildId, configKey)` and
`services.moduleConfig.save(guildId, configKey, value)`. The module owns its Zod schema;
the dashboard validates patches against `definition.config` before storing them, so `config` must be
a Zod schema for the settings RPC to accept writes.

Caches are split: first-party modules use `services.db.cache` (`CacheFacade`, not namespaced,
prefix keys yourself), add-ons use `services.cache` (`NamespacedCache`, already scoped).

Permit checks live in `@lumi/permits`, not this package:
`hasPermitAccess(services, actor, node, { memberPermissions })` is the single gate.

### `TTL`

`TTL` (`@lumi/module-kit`) is the only source of cache budgets, in milliseconds:
`cacheL1`, `cacheNegative`, `guildConfig`, `moduleConfig`, `moduleData`,
`moduleDataL1`, `moduleDataNegative`, `moduleDataVersion`, `blacklist`.
`packages/module-kit/tests/ttl.test.ts` pins the membership.

### Discord Entities & Permissions

- `resolveGuild(services, guildId): Promise<Guild | null>`: Cache-first, falls back to `fetch`; returns `null` on failure.
- `resolveMember(guild, userId): Promise<GuildMember | null>`: Cache-first, falls back to `fetch`; returns `null` on failure.
- `resolveBotMember(guild): Promise<GuildMember | null>`: `guild.members.me ?? fetchMe()`; returns `null` on failure.
- `canManageMember(guild, member, me?): { ok: boolean; reason?: string }`: Rejects bots, guild owner, missing `me`, missing `ManageRoles`, or role hierarchy `>= me`.
- `canManageRole(guild, role, me?): { ok: boolean; reason?: string }`: Rejects `@everyone`, integration-managed roles, missing `me`, missing `ManageRoles`, or role hierarchy `>= me`.
- `resolveManageableRole(guild, roleId): Promise<{ ok: true; role: Role } | { ok: false; role: Role | null; reason: string }>`: Fetches role and bot member, then checks `canManageRole`.
- `findMissingPermissions(required, held): string[]`: Returns missing Discord permission flag names.
- `isDiscordErrorCode(error, ...codes): boolean`: Matches `error.code` or `error.rawError.code`.

### Guards, Concurrency & Network

- `isSnowflake(value): boolean`: Matches `/^\d{17,20}$/`.
- `requireGuild(interaction, message?): Guild`: Throws `Error` when called outside a guild.
- `requireGuildId(guildId): string | null`: Returns the guild ID when it is a non-empty string, otherwise `null`.
- `asIdList(value, options?): string[]`: Filters array entries to valid snowflakes, optionally de-duplicated.
- `clamp(value, min, max): number`: Clamps a number to an inclusive range.
- `errorMessage(error): string`: Message for an `Error`, else `String(error)`.
- `AppError`: Error subclass carrying a stable `code`.
- `compileSafeRegex` / `safeRegexTest` / `invalidRegexPatterns` / `RegexMaxLength`: ReDoS-bounded user regex compilation.
- `findInvites` / `findLinks` / `isHostAllowed` / `countZalgo` / `similarity` / `countMentions`: Text filter helpers.
- `DefaultPrefix`: `DEFAULT_PREFIX` with a `,` fallback.
- `mapWithConcurrency<T, R>(items, limit, fn): Promise<R[]>`: Bounded concurrent async map preserving input order.
- `safeFetchImage(url, options?): Promise<{ buffer: Buffer; contentType: string }>`: SSRF-hardened, DNS-pinned image fetch (`maxBytes = 8 MiB`, `timeoutMs = 10_000`, max 3 redirects). Throws `Error` on private/loopback/link-local/metadata IPs, >3 redirects, non-2xx HTTP status, non-`image/*` content type, timeout, or size overflow.

### Locks & Cooldowns

- `withKeyLock<T>(services, key, task, options?): Promise<T>`: Local + distributed lock (`deadlineMs = 5_000`, `lockTtlMs = 30_000`, `pollMs = 20`). Throws `Error` if the distributed lock is not acquired before `deadlineMs`.
- `tryKeyLock(services, key, ttlMs): Promise<LockRelease | null>`: Non-blocking lock attempt; returns `null` if held.
- `withTryKeyLock<T>(services, key, ttlMs, fn): Promise<TryKeyLockResult<T>>`: Runs `fn` only if lock is acquired (`{ acquired: true, result } | { acquired: false }`), always releasing in `finally`.
- `withCoalescedKeyLock<I, R>(key, input, fn, services?, ttlMs?): Promise<R>`: Single-slot in-flight coalescing (latest `input` wins) with optional `withKeyLock` serialization.
- `claimCooldown(services, key, ttlMs): Promise<CooldownClaimResult>`: Returns `{ ok: boolean; remainingMs: number; expiresAt: number }`. Uses distributed `setNx`/`getString` when available, with a bounded (4096-entry) in-memory fallback.

---

## 6. Testing (`@lumi/module-kit/testing`)

- `createMockModuleServices(overrides?): ModuleServices`: Returns an in-memory `ModuleServices` mock with working `moduleData` (`getMany`, `incrBounded`, `takeIf`, TTLs), `data` (`ScopedDataStore`), `cache` (`NamespacedCache`), `helpers.cache`, `moduleConfig`, `modules.isEnabled`, `observability.logger`, and `client`.
