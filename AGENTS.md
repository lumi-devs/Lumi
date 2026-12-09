# AGENTS.md

Machine-oriented operating specification for AI agents working in `lumi-v2`.

## 1. Repository Map & Read Order

- `src/`: Bot entrypoint (composition root `main()` in `src/index.ts`, service construction in `src/core/services.ts`, module projection in `servicesForModule()`), core runtime (`src/core/`), admin panel router (`src/admin/panel/`).
- `packages/`: Workspace libraries:
  - `@lumi/observability` (metrics, health, logging)
  - `@lumi/db` (Prisma client + `DatabaseServices`), with `tickets`, `economy`, `moderation`, `roles`, `community` and `analytics` subpaths; `@lumi/redis`, `@lumi/cache` (`NamespacedCache`)
  - `@lumi/permits`, `@lumi/scheduler`, `@lumi/cron`, `@lumi/ui` (Components V2)
  - `@lumi/module-contracts` (type-only module, manifest and service contracts), `@lumi/module-runtime` (DAG loader, manifest schema), `@lumi/module-kit` (runtime module SDK + `testing`), `@lumi/addon-kit` (add-on SDK), `@lumi/downloader` (addon git/install)
- `modules/<category>/<module>/`: First-party toggleable modules (`manifest.json`, entry, feature files, optional `components` handlers).
- `apps/dashboard/`: SvelteKit SSR dashboard (communicates with bot via internal HTTP RPC).
- `agents/00-index.md`: Internal architecture, domain, convention, and workflow index.
- `docs/README.md`: Public operator & module-author docs.

**Doc sync rule:** If a change alters a documented contract, update the matching `agents/*.md` doc (and `agents/00-index.md` if adding/removing a subsystem) in the same change.

---

## 2. Hard Invariants (Non-Negotiable)

### Architecture & Modules

- **All modules are toggleable.** No privileged "core" module, no `essential`/`disableable` escape hatch. Always-on behavior belongs in `src/` as built-in commands/listeners (`module: null`).
- **Single enablement source of truth:** `GuildModule` DB table. Never dual-track or write enablement flags into `Guild.settings[configKey].enabled`.
- **Explicit discovery:** Modules are discovered from `manifest.json` and loaded from an explicit entry file. No hidden global registries, no side-effect imports.
- **Decoupled admin panels:** Module interactive admin UIs, action handlers, and modals live in the module and register through `components` on the module definition. `src/admin/panel/` is the generic `/lumi` hub and delegating router; it must not import module internals.
- **No compatibility shims or silent fallbacks.** Change callers directly; never keep legacy aliases or fallback paths.

### Security & Moderation

- **Addons are untrusted.** Install with validation, path checks, and atomic switches.
  - Banned imports in addons/modules (enforced by Biome `noRestrictedImports` in `modules/**/*.ts`): `@prisma/client`, `@lumi/db`, `@lumi/cache`, `@lumi/redis`, `ioredis`; addons must also never import `@lumi/module-runtime` or `@lumi/downloader`.
  - Addon npm deps live in `manifest.json` `requirements` and install with `bun add --production --ignore-scripts --no-save` (registry semver ranges only).
  - Discovery under `data/addons/` is strictly flat (depth 1 direct child directories only; symlinks are skipped); `..` traversal is banned.
- **Command & component permission gates:**
  - Declare `botPermissions`, `userPermissions`, `requiredPermit`, `requiresAdmin`, `ownerOnly`, `guildOnly`, `cooldownSeconds`, `concurrency` on `CommandDefinition` for pre-execution enforcement in `src/core/dispatch.ts` and `src/core/prefix.ts`.
  - Bot owners are resolved from `OWNER_IDS` plus the Discord application owner(s) auto-detected via `setApplicationOwnerIds` in `src/core/clientEvents.ts`.
  - Moderation and role mutations must check role hierarchy and bot permissions via `@lumi/module-kit` helpers (`canManageMember`, `canManageRole`, `resolveManageableRole`, `findMissingPermissions`, `hasPermitAccess`).

### UI, DB, and Cache

- **Components V2 only (`@lumi/ui`):** **Never use `EmbedBuilder` or pass `embeds:`** to Discord API calls. All user-facing replies use `makeCard`, `makeInfoCard`, `makeSuccessCard`, `makeErrorCard`, `makeWarningCard` with `MessageFlags.IsComponentsV2`, or `ephemeralCard()`.
- **Database:** PostgreSQL via Prisma with versioned migrations only (never idempotent DDL). `module_data.target_id` is `VARCHAR(191)` to support composite target keys; its `scope` column (`guild | user | global`) is check-constrained against `guild_id` nullability and uses partial unique indexes per scope.
- **Redis & Cache:** Single Redis endpoint (no Cluster/Sentinel). Multi-replica consistency via exact-key pub/sub invalidation. Core cache reads use an explicit namespace (`namespace(name)`); `services.db.cache` is the un-namespaced module facade, so module code prefixes its own keys. Never derive metrics labels from key segments.

---

## 3. Core & `@lumi/module-kit` Contracts

### Caches: two APIs, no overlap

- **First-party modules (`modules/**`) use `services.db.cache`** (`CacheFacade`, `@lumi/db`): a shared Redis JSON facade, not namespaced. Prefix every key with the module name. Biome's `noRestrictedImports` points module authors here.
- **Add-ons (`data/addons/**`) use `services.cache`** (`NamespacedCache<unknown>`, `@lumi/cache`), which is already scoped to `mod:<module>`.

`NamespacedCache` methods (the add-on-facing cache):

- `getOrLoad<V>(key, ttlMs, loader, { negativeTtlMs? })`: single-flight coalesced load
- `set<V>(key, value, ttlMs)`, `delete(...keys)`
- `namespace(name)` → child `NamespacedCache`
- `close()`

### `services.db` (`DatabaseServices`) and `services.data` (`ScopedDataStore`)

First-party modules read repositories through `services.db.<domain>` (`tickets`, `economy`,
`moderation`, `roles`, `community`, `analytics`) and the Redis `db.cache` facade. Add-ons never
receive `services.db`; the view is stripped to `db.cache` at load time. `services.locks` carries the
distributed lock and cooldown primitives used by `withKeyLock` and `claimCooldown`.

Scopes: `guild(guildId)`, `user(userId)`, `member(guildId, userId)`, `channel(guildId, channelId)`, `role(guildId, roleId)`, `global()`, `custom(namespace, ...ids)`, `defineSchema(scope, defaults)`.

Accessor methods:

- `get<T>(key, defaultValue?)`, `getOrDefault<T>(key, defaultValue)`
- `getMany<T>(keys)` → `Promise<Map<string, T | null>>` (batch L1/L2/DB fetch)
- `set<T>(key, value, { ttlMs? })`, `delete(key)`, `list<T>({ prefix?, limit?, after? })` → `{ rows, hasMore }`, `clear()`
- `incr(key, delta?, { ttlMs? })` → `Promise<number>` (atomic increment with optional TTL)
- `incrBounded(key, delta, { min?, max?, ttlMs? })` → `Promise<{ ok: boolean; value: number }>` (atomic bounded increment; never overshoots)
- `take<T>(key)` → atomic get-and-delete
- `takeIf<T>(key, predicate)` → `Promise<T | null>` (atomic claim-and-delete only when `predicate(value)` returns true)
- `withLock<T>(key, fn, ttlMs?)`

### `@lumi/module-kit` Helpers & Testing

- **Module definition:** `defineModule(def)`; add-ons use `defineAddon(def)` from `@lumi/addon-kit`
- **Guards & Discord:** `isSnowflake`, `requireGuild`, `requireGuildId`, `resolveGuild`, `resolveMember`, `resolveBotMember`, `canManageMember`, `canManageRole`, `resolveManageableRole`, `isDiscordErrorCode`, `findMissingPermissions`, `hasPermitAccess` (from `@lumi/permits`)
- **Concurrency & Locks:** `mapWithConcurrency`, `withKeyLock`, `tryKeyLock`, `withTryKeyLock`, `withCoalescedKeyLock`, `claimCooldown`
- **Media:** `safeFetchImage`
- **Testing (`@lumi/module-kit/testing`):** `createMockModuleServices(overrides?)` provides an in-memory `data` store and `db.moduleData` helper (including `getMany`, `incrBounded`, `takeIf`, `incr({ ttlMs })`), `db.cache`, `locks`, mock `NamespacedCache`, and mock `capabilities`, `modlog`, `rpc`, `permits`, `config`, `ui`, `scheduler`, `client`.

### Neutral Core Registries (`src/core/`)

- `RpcRouteRegistry` (`src/core/rpcRouter.ts`): `register(route, { module, services })`, `removeModule(name)`, `dispatch(req, res, { token, logger })`. Exposed to modules via `services.rpc.registerRoute(route)` and `ModuleDefinition.rpcRoutes`.
- `ComponentRegistry` (`src/core/modules.ts`): `add(component)` (requires `customIdPrefix` or `customIdPattern`, sorted by specificity), `removeModule(name)`, `find(customId)`. Populated from `ModuleDefinition.components`.
- `CapabilityRegistry` (`src/core/modules.ts`): `provide(name, api, version?, owner?)`, `get<T>(name)`, `has(name)`, `removeModule(name)`. Scoped to modules as `services.capabilities` (`ModuleCapabilityRegistry`).
- `ModuleModlogService` (`packages/module-contracts/src/types.ts`, `src/core/modules.ts`): `registerCaseType(def)`, `createCase(input)` (single case-creation path; inserts the row and posts the modlog card), `closeCase(input)` (guild-scoped close + closure card), and `listExpiredCases(guildId?)` via `services.modlog`, keeping modules decoupled from any specific modlog implementation.
- `ShopPerkRegistry` (`src/core/shopPerks.ts`): `register`, `get`, `list`, `removeModule`; scoped to modules as `services.shop`. Modules and add-ons register `ShopPerkDefinition` handlers; the economy module owns pricing, charging, refunds, and the expiry sweep. Keys are unique and removed on unload.

---

## 4. Verification Commands

Run all checks inside the Nix environment:

```sh
nix develop --command bun run typecheck
nix develop --command bunx biome check src/ packages/
nix develop --command bun run test
```

When touching `apps/dashboard`:

```sh
nix develop --command bun run dashboard:typecheck
```

Database-backed tests require PostgreSQL and Redis; see `agents/conventions/testing.md`.
