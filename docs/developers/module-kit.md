# `@lumi/module-kit` reference

`@lumi/module-kit` (`packages/module-kit/`) is the runtime SDK shared by first-party modules and add-ons. It provides `defineModule`, the scoped data store, lock and cooldown helpers, Discord guards, text filters, and a test mock. Modules should import from `@lumi/module-kit` rather than host internals.

```ts
import { defineModule, TTL, withKeyLock } from "@lumi/module-kit";
import { createMockModuleServices } from "@lumi/module-kit/testing";
```

## Module definition and lifecycle

```ts
export type Disposer = () => void | Promise<void>;

export function defineModule<T extends ModuleDefinition>(def: T): T;
```

`defineModule` is an identity function that preserves the literal type, so a misspelled field fails the build.

| Field                                                    | Type                                                 | Notes                                                                                                                                    |
| :------------------------------------------------------- | :--------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------- |
| `name`, `displayName`, `emoji`, `description`, `version` | `string`                                             | Required metadata. `name` must match the manifest.                                                                                       |
| `config`                                                 | `unknown`                                            | Module config schema. The settings RPC requires a Zod schema to accept writes.                                                           |
| `commands`                                               | `readonly CommandDefinition[]`                       | Slash and prefix commands, dispatched by `src/core/dispatch.ts` and `src/core/prefix.ts`.                                                |
| `components`                                             | `readonly ComponentHandlerDefinition[]`              | Optional button, select menu, and modal handlers.                                                                                        |
| `rpcRoutes`                                              | `readonly ModuleRpcRoute[]`                          | Optional HTTP routes mounted while the module is loaded.                                                                                 |
| `listeners`                                              | `readonly ListenerDefinition[]`                      | Discord.js event listeners with `event`, `handler`, and optional `once`.                                                                 |
| `tasks`                                                  | `readonly TaskDefinition[]`                          | Cron jobs with `name`, `cron`, `handler`, and optional `timezone`.                                                                       |
| `permitNodes`                                            | `readonly string[]`                                  | Optional nodes exposed through `GET /api/v1/permits/nodes`.                                                                              |
| `dataLifecycle`                                          | `ModuleDataLifecycle`                                | Optional `exportUserData` and `deleteUserData` hooks.                                                                                    |
| `onLoad(services)`                                       | `(services: ModuleServices) => Promise<Disposer[]>`  | Runs on load. Returned disposers run in array order on unload and on reload before the next `onLoad`. The hook is limited to 30 seconds. |
| `onUnload(services)`                                     | `(services: ModuleServices) => Promise<void>`        | Optional. Runs before disposers during unload and reload.                                                                                |
| `onReady(services)`                                      | `(services: ModuleServices) => Promise<void>`        | Optional. Runs when the Discord client is ready and again after a reload if it is already ready.                                         |
| `onCommandError(error, interaction, services)`           | `(error, interaction, services) => Promise<boolean>` | Optional. Return `true` to suppress the default error card and error-store record.                                                       |

## `ScopedDataStore`

`services.data` is the only persistence surface for module state. It wraps `module_data` with L1 and L2 caching and per-key locking. The available scopes are:

- `guild(guildId)`
- `user(userId)`
- `member(guildId, userId)`
- `channel(guildId, channelId)`
- `role(guildId, roleId)`
- `global()`
- `custom(namespace, ...ids)`
- `defineSchema(accessor, defaults)` returns a typed store built with `createTypedStore`.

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

`get` returns `null` when a key is missing and no default is given. `incrBounded` is atomic: when the result would leave the range, it returns `ok: false` and the unchanged value. `take` and `takeIf` delete the entry as they read it.

### `TypedDataStore`

Created with `services.data.defineSchema(scope, defaults)` or `createTypedStore(scope, defaults)`. Every read falls back to the schema default, `update` serializes through a key lock, and `getAll` pages through stored rows to build a full object. Use it instead of parsing stored JSON by hand:

```ts
get<K extends keyof S & string>(key: K): Promise<S[K]>
set<K extends keyof S & string>(key: K, value: S[K], options?: { ttlMs?: number }): Promise<void>
delete<K extends keyof S & string>(key: K): Promise<boolean>
update<K extends keyof S & string>(key: K, updater: (current: S[K]) => S[K] | Promise<S[K]>, options?: { ttlMs?: number }): Promise<S[K]>
getAll(): Promise<S>
reset<K extends keyof S & string>(key: K): Promise<void>
clear(): Promise<number>
```

## `ModuleServices` fields

| Service         | Type                                  | Contract                                                                            |
| :-------------- | :------------------------------------ | :---------------------------------------------------------------------------------- |
| `client`        | `Client`                              | Discord.js client.                                                                  |
| `discord`       | `{ PermissionFlagsBits }`             | Permission constants without importing discord.js internals.                        |
| `permits`       | `PermitRepository`                    | Permit chains. Prefer `hasPermitAccess` for checks.                                 |
| `config`        | `ModuleConfigAccess`                  | Guild settings: `get`, `getAll`, `set`, `update`, `reset`.                          |
| `moduleConfig`  | `ModuleConfigService`                 | JSON config read and write under a module key.                                      |
| `db`            | `DatabaseServices`                    | Typed repositories plus the Redis `cache` facade. Add-ons receive only `{ cache }`. |
| `data`          | `ScopedDataStore`                     | Scoped state on `module_data`.                                                      |
| `locks`         | `ModuleLockService`                   | Distributed lock, `setNx`, and `getString`, used by the lock helpers.               |
| `scheduler`     | `DistributedScheduler`                | Cron registration and durable one-off jobs.                                         |
| `observability` | `{ logger, healthMonitor? }`          | Structured logging and health registration.                                         |
| `modules`       | `{ isEnabled(guildId, name) }`        | Read-only enablement view.                                                          |
| `ui`            | `typeof @lumi/ui`                     | Card builders.                                                                      |
| `cache`         | `NamespacedCache<unknown>` (optional) | L1 and L2 cache already scoped to `mod:<module>`.                                   |
| `paths`         | `ModulePaths` (optional)              | `dataDir` and `resolveData(...parts)`, which rejects traversal.                     |
| `capabilities`  | `ModuleCapabilityRegistry` (optional) | `provide`, `get`, `has`; entries are removed on unload.                             |
| `shop`          | `ModuleShopService` (optional)        | `register`, `get`, `list`; entries are removed on unload.                           |
| `modlog`        | `ModuleModlogService` (optional)      | `registerCaseType`, `createCase`, `closeCase`, `listExpiredCases`.                  |
| `rpc`           | `ModuleRpcService` (optional)         | `registerRoute`, which returns a disposer.                                          |
| `moduleName`    | `string` (optional)                   | Set when the host acts on behalf of a module.                                       |

## Declarative component routing

Declare `components` on the module instead of wiring raw `interactionCreate` listeners:

```ts
import { PermissionFlagsBits } from "discord.js";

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

`ComponentHandlerDefinition` accepts `customIdPrefix`, `customIdPattern`, `guildOnly`, `requiresAdmin`, `ownerOnly`, `requiredPermit`, `botPermissions`, `userPermissions`, `cooldownSeconds`, and `handler`. At least one of `customIdPrefix` or `customIdPattern` is required; when both are present, the pattern is matched first. Prefix handlers are sorted longest-first.

## Config and cache access

Read guild-level settings through `services.config`. Read module config with `services.moduleConfig.read(guildId, key)` and write it with `services.moduleConfig.save(guildId, key, value)`. The module owns the Zod schema. The dashboard validates patches against `definition.config` before storing, so `config` must be a Zod schema for the settings RPC to accept writes.

The two cache APIs are not interchangeable:

- First-party modules use `services.db.cache` (`CacheFacade`). It is a plain Redis JSON facade with no namespace, so prefix every key with the module name.
- Add-ons use `services.cache` (`NamespacedCache`), already scoped to `mod:<module>`, with `getOrLoad`, `set`, `delete`, `namespace`, and `close`.

Permit checks live in `@lumi/permits`: `hasPermitAccess(services, actor, node, { memberPermissions })` is the single gate. `permitActorFromInteraction(interaction)` builds the actor.

## `TTL`

`TTL` is the only source of cache budgets, in milliseconds:

| Key                  | Value   |
| :------------------- | :------ |
| `cacheL1`            | 5,000   |
| `cacheNegative`      | 15,000  |
| `guildConfig`        | 60,000  |
| `moduleConfig`       | 15,000  |
| `moduleData`         | 60,000  |
| `moduleDataVersion`  | 120,000 |
| `moduleDataNegative` | 10,000  |
| `moduleDataL1`       | 10,000  |
| `blacklist`          | 60,000  |

`packages/module-kit/tests/ttl.test.ts` pins this membership.

## Discord guards

- `resolveGuild(services, guildId)`: cache first, then fetch; returns `null` on failure.
- `resolveMember(guild, userId)`: cache first, then fetch; returns `null` on failure.
- `resolveBotMember(guild)`: `guild.members.me`, then `fetchMe()`; returns `null` on failure.
- `canManageMember(guild, member, me?)`: rejects bots, the guild owner, a missing bot member, a missing Manage Roles permission, and a member whose highest role is at or above the bot's.
- `canManageRole(guild, role, me?)`: rejects `@everyone`, integration-managed roles, a missing bot member, a missing Manage Roles permission, and a role at or above the bot's highest role.
- `resolveManageableRole(guild, roleId)`: fetches the role and bot member, then applies `canManageRole`.
- `findMissingPermissions(required, held)`: returns missing Discord permission names. An Administrator holder is missing nothing.
- `isDiscordErrorCode(error, ...codes)`: matches `error.code` or `error.rawError.code`.

## Guards, concurrency, and network

- `isSnowflake(value)`: matches `/^\d{17,20}$/`.
- `requireGuild(interaction, message?)`: returns the guild or throws.
- `requireGuildId(guildId)`: returns the id, or `null` for an empty or non-string value.
- `asIdList(value, options?)`: keeps valid snowflakes, optionally deduplicated.
- `clamp(value, min, max)`: clamps to an inclusive range.
- `errorMessage(error)`: the message for an `Error`, otherwise `String(error)`.
- `AppError`: error subclass with a stable `code`.
- `compileSafeRegex`, `safeRegexTest`, `invalidRegexPatterns`, `RegexMaxLength`: bounded regular-expression compilation and testing.
- `findInvites`, `findLinks`, `isHostAllowed`, `countZalgo`, `similarity`, `countMentions`: text filters.
- `DefaultPrefix`: `DEFAULT_PREFIX` with a `,` fallback.
- `mapWithConcurrency(items, limit, fn)`: bounded async map that preserves input order.
- `safeFetchImage(url, options?)`: DNS-pinned image fetch with `maxBytes` (8 MiB) and `timeoutMs` (10 seconds), at most three redirects. It throws on private, loopback, link-local, or metadata addresses, too many redirects, a non-2xx response, a non-`image/*` content type, a timeout, or an oversized body.

## Locks and cooldowns

- `withKeyLock(services, key, task, options?)`: takes the distributed lock and throws when it is not acquired before `deadlineMs`. Defaults are `deadlineMs = 5_000`, `lockTtlMs = 30_000`, and `pollMs = 20`.
- `tryKeyLock(services, key, ttlMs)`: single non-blocking attempt; returns a release function or `null`.
- `withTryKeyLock(services, key, ttlMs, fn)`: runs `fn` only when the lock is acquired and returns `{ acquired: true, result }` or `{ acquired: false }`.
- `withCoalescedKeyLock(key, input, fn, services?, ttlMs?)`: one in-flight slot per key where the latest input wins, optionally serialized with `withKeyLock`.
- `claimCooldown(services, key, ttlMs)`: returns `{ ok, remainingMs, expiresAt }` from the distributed `setNx`/`getString` pair.

## Testing mock

`@lumi/module-kit/testing` exports `createMockModuleServices(overrides?)`. It returns a `ModuleServices` with an in-memory `module_data` helper, an in-memory `CacheFacade` and `NamespacedCache`, `locks`, `config` and `moduleConfig` maps, `modules.isEnabled` returning `true`, a silent logger, and a minimal client object. No PostgreSQL, Redis, or gateway connection is used.

```ts
import { createMockModuleServices } from "@lumi/module-kit/testing";
import { describe, expect, it } from "vitest";
import myModule from "../index.ts";

describe("my-module", () => {
  it("runs its scheduled task", async () => {
    const services = createMockModuleServices();
    for (const task of myModule.tasks) {
      await task.handler(services);
    }
    expect(services.data).toBeDefined();
  });
});
```
