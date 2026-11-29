# `@lumi/module-kit` & First-Class Add-on APIs

`@lumi/module-kit` (`packages/module-kit/`) is the public SDK for both first-party modules (`modules/*`) and third-party addons (`data/addons/*`). It provides a neutral core contract so modules can register commands, components, RPC routes, capabilities, modlog case types, and scoped persistence without importing host internals.

---

## 1. Module Definition & Lifecycle (`defineModule`)

Modules export a default object created with `defineModule(...)`:

| Property / Hook | Purpose |
| :--- | :--- |
| `commands` | Slash and prefix `CommandDefinition[]` dispatched through `src/core/dispatch.ts` and `src/core/prefix.ts`. |
| `components` | Declarative `ComponentHandlerDefinition[]` routed by `customIdPrefix` or `customIdPattern`. |
| `rpcRoutes` | Declarative `ModuleRpcRoute[]` mounted on the internal HTTP RPC server while the module is loaded. |
| `listeners` | Discord.js event `ListenerDefinition[]` (`event`, `handler`, `once`). |
| `tasks` | Distributed cron `TaskDefinition[]` (`name`, `cron`, `handler`, `timezone`). |
| `permitNodes` | Custom permit node strings exposed via `GET /api/v1/permits/nodes`. |
| `dataLifecycle` | GDPR `exportUserData` and `deleteUserData` hooks. |
| `onLoad(services)` | Called on module load; returns `Disposer[]` cleaned up on unload. |
| `onUnload(services)` | Called on module unload after disposers run. |
| `onReady(services)` | Optional hook invoked once the Discord client is ready. |
| `onCommandError(error, interaction, services)` | Optional command error hook; return `true` if handled to suppress default error reporting. |

---

## 2. `ScopedDataStore` (`services.data` / `createScopedDataStore`)

`ScopedDataStore` provides isolated key-value persistence backed by `moduleData` (with L1+L2 caching) and per-key locking:

### Scopes

- `guild(guildId)`
- `user(userId)`
- `member(guildId, userId)`
- `channel(guildId, channelId)`
- `role(guildId, roleId)`
- `global()`
- `custom(namespace, ...ids)`
- `defineSchema(scope, defaults)` — wraps any `ScopedDataAccessor` in a Redbot-style `TypedDataStore<S>` (`get`, `set`, `delete`, `update`, `getAll`, `reset`, `clear`).

### `ScopedDataAccessor` Methods

- `get<T>(key, defaultValue?)` / `getOrDefault<T>(key, defaultValue)`
- `getMany<T>(keys)` — batch lookup returning `Map<string, T | null>`
- `set<T>(key, value, { ttlMs? })`
- `delete(key)`
- `incr(key, delta?, { ttlMs? })`
- `incrBounded(key, delta, { min?, max?, ttlMs? })` — atomic bounded increment returning `{ ok, value }`
- `take<T>(key)` — atomic read-and-delete
- `takeIf<T>(key, predicate)` — conditional atomic read-and-delete
- `list<T>(prefix?, limit?)`
- `clear()`
- `withLock<T>(key, fn, ttlMs?)`

---

## 3. `ModuleServices` Extension Points

When `onLoad`, `commands`, `components`, `tasks`, or `rpcRoutes` run, the host injects `ModuleServices`:

| Service | Type | Capabilities |
| :--- | :--- | :--- |
| `services.cache` | `NamespacedCache<unknown>` | Module-namespaced L1+L2 cache (`get`, `has`, `getOrLoad`, `getMany`, `getManyOrLoad`, `set`, `setMany`, `delete`, `clear`, `onInvalidate`, `namespace`). |
| `services.paths` | `ModulePaths` | Safe module-scoped filesystem paths (`dataDir`, optional `bundledDir`, and `resolveData(...parts)`). |
| `services.capabilities` | `ModuleCapabilityRegistry` | Cross-module service registry (`provide(name, api, version?)`, `get(name)`, `has(name)`). Provided capabilities are automatically removed when the owning module unloads. |
| `services.modlog` | `ModuleModlogService` | Register custom moderation case types (`registerCaseType`) and create modlog cases (`createCase`). |
| `services.rpc` | `ModuleRpcService` | Imperatively register HTTP RPC routes (`registerRoute(route)`) with automatic disposer cleanup, alongside declarative `rpcRoutes` on `ModuleDefinition`. |

---

## 4. Declarative `components` Routing

Instead of wiring raw `interactionCreate` listeners for buttons, select menus, or modals, declare `components` on `ModuleDefinition`:

```ts
components: [
  {
    customIdPrefix: "mymod:confirm:",
    guildOnly: true,
    userPermissions: [PermissionFlagsBits.ManageGuild],
    cooldownSeconds: 3,
    async handler(interaction, services) {
      // Handles matching MessageComponentInteraction or ModalSubmitInteraction
    },
  },
]
```

Supported preconditions on `ComponentHandlerDefinition`: `customIdPrefix`, `customIdPattern`, `guildOnly`, `requiresAdmin`, `ownerOnly`, `requiredPermit`, `botPermissions`, `userPermissions`, and `cooldownSeconds`.

---

## 5. Built-in Helper Functions (`@lumi/module-kit`)

Exported from `packages/module-kit/src/helpers.ts` and `packages/module-kit/src/lock.ts`:

- `readTypedConfig(services, schema, key?, guildId?, options?)` — Reads `services.moduleConfig.read(...)`, caches via `services.cache.getOrLoad` (`10s` default TTL, configurable via `options.ttlMs`), and validates with a Zod schema. When `options.fallback` is provided, read/parse errors are logged and the fallback is returned.
- `invalidateTypedConfig(services, key?, guildId?)` — Invalidates the cached entry for `readTypedConfig`.
- `hasPermitAccess(services, interaction, node)` — Evaluates a permit node via `services.permits.explainPermit`, respecting the guild's `enforcePermits` setting and manager bypass rules.
- `resolveGuild(services, guildId)`, `resolveMember(guild, userId)`, `resolveBotMember(guild)` — Cache-first Discord entity resolution with safe `fetch` fallbacks returning `null` on failure.
- `canManageMember(guild, member)`, `canManageRole(guild, role)`, `resolveManageableRole(guild, roleId)` — Verifies bot status, ownership, `@everyone` / integration-managed status, `ManageRoles` permission, and bot role hierarchy.
- `isDiscordErrorCode(error, ...codes)` — Matches Discord API/HTTP error codes (`error.code` or `error.rawError.code`).
- `mapWithConcurrency(items, limit, fn)` — Bounded concurrent async mapper preserving input order.
- `defineListener(def)` — Typed `ClientEvents` listener helper returning a `ListenerDefinition`.
- `safeFetchImage(url, options?)` — SSRF-hardened, DNS-pinned image fetcher that blocks private, loopback, link-local, and metadata IP ranges across up to 3 redirects and validates `image/*` content types (`8 MiB` / `10s` defaults).
- `isSnowflake(value)`, `requireGuild(interaction)`, `requireGuildId(interaction)` — Input and context guards.
- `withKeyLock(services, key, task, options?)`, `tryKeyLock(services, key, ttlMs)`, `withTryKeyLock(services, key, ttlMs, fn)` — Local + distributed key lock helpers.
- `withCoalescedKeyLock(key, input, fn, services?, ttlMs?)` — Single-slot in-flight coalescing (latest input wins) with optional `withKeyLock` serialization.
- `claimCooldown(services, key, ttlMs)` — Distributed `setNx`/`getString` cooldown claimer with bounded local fallback, returning `{ ok, remainingMs, expiresAt }`.

---

## 6. Testing Utilities (`@lumi/module-kit/testing`)

Exported from `packages/module-kit/src/testing.ts`:

- `createMockModuleServices(overrides?)` — Builds a full in-memory `ModuleServices` mock with working `moduleData` (including `getMany`, `incrBounded`, `takeIf`, TTLs, and deletion helpers), `data` (`ScopedDataStore`), `cache` (`NamespacedCache`), `helpers.cache` (`setNx`, `getString`, `setString`, `takeLock`), `moduleConfig`, `modules.isEnabled`, `observability.logger`, and `client`.
