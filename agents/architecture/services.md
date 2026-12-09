# Services and dependency injection

Lumi has two service contracts. Keep them separate; do not merge them, alias
them, or add compatibility re-exports.

## The two contracts

| Contract         | Lives in                                                                    | Audience                       | Shape                                              |
| ---------------- | --------------------------------------------------------------------------- | ------------------------------ | -------------------------------------------------- |
| `BotServices`    | `src/core/contracts.ts`                                                     | built-in code under `src/`     | wide: every long-lived dependency the process owns |
| `ModuleServices` | `packages/module-contracts/src/types.ts` (`@lumi/module-kit` re-exports it) | first-party modules and addons | narrow: the public API modules are allowed to use  |

`BotServices` intentionally has fields that modules must never see:
`redis`, `prisma`, `moduleLoader`, `moduleManager`, `addons`, `configService`.

`ModuleServices` is the boundary. Its authoritative shape is the interface in
`packages/module-contracts/src/types.ts`; do not restate it from memory. Required
members are `discord`, `permits`, `config` (a `ModuleConfigAccess`, implemented
by the core `ConfigService`), `moduleConfig`, `ui`, `scheduler`, `observability`
(`logger` plus optional `healthMonitor`), `client`, `modules`, `db` (first-party
only), `locks`, and `data` (`ScopedDataStore`). Optional members are `cache`
(`NamespacedCache` scoped to `mod:<name>`), `paths`, `capabilities`, `shop`,
`modlog`, `rpc`, and `moduleName`.

`services.db` is stripped to `{ cache }` for add-ons by `servicesForModule(..., "addon")`. Add-ons use
`services.data`, `services.cache`, and `services.locks`.

First-party modules cache through `services.db.cache` (not namespaced, prefix keys yourself).
Add-ons use `services.cache` (already scoped to `mod:<name>`).

## The single projection

`servicesForModule()` in `src/core/modules.ts` is the **only** place that turns
`BotServices` into `ModuleServices`:

```ts
const view: ModuleServices = {
  client: services.client,
  permits: services.permits,
  config: services.configService,
  moduleConfig: services.moduleConfig,
  ui: services.ui,
  scheduler: services.scheduler,
  observability,
  modules: services.modules,
  db: services.db,
  locks,
  discord: services.discord,
  cache,
  paths,
  capabilities,
  shop,
  modlog,
  ...(moduleName != null ? { moduleName } : {}),
};
```

`observability` is `services.observability` with the logger wrapped by `createModuleLogger`.
`cache` is `services.cacheRoot` namespaced to `mod:` plus the module name. `paths` is
`createModulePaths(moduleName)`. `capabilities` is `services.capabilities.forModule(moduleName)`.
`shop` is `services.shop.forModule(moduleName)`, a core-owned registry that lets modules and add-ons
register shop perks without loading before economy. `data` is added afterwards via
`createScopedDataStore(services.db.moduleData, moduleName, view)`, and `rpc` is added when
`services.rpcRegistry` exists.

Rules:

- Never pass `BotServices` directly to a module's `execute`, `autocomplete`,
  listener, or `onLoad` hook. Project first. Built-in commands are the exception;
  they are typed to receive `BotServices` (see below).
- Never introduce a second projection or a `{ ...services }` spread that leaks
  `prisma`/`redis`.
- A module that needs something new gets it added to `ModuleServices`, the
  projection, and this doc in the same change. Do not hand a module the wide bag.

## Command services

`CommandDefinition<S = ModuleServices>` is generic over the bag its `execute` and
`autocomplete` receive:

- module commands use the default, `CommandDefinition<ModuleServices>`;
- built-in commands use `BuiltinCommandDefinition = CommandDefinition<BotServices>`
  from `src/core/modules.ts`.

`CommandRegistry` stores `RegisteredCommand`, a union discriminated by `module`:
`RegisteredBuiltinCommand` (`module: null`) and `RegisteredModuleCommand`
(`module: string`). Dispatch and prefix narrow on `command.module === null` and
pass the matching bag. Do not cast built-ins to `CommandDefinition<ModuleServices>`.

## Adding a service

1. Construct it in `src/index.ts` (the composition root) or in
   `createCoreServices()` if it is infrastructure that needs `prisma` or
   `redis`.
2. Add it to `BotServices` if built-in code needs it.
3. If modules need it, add it to `ModuleServices` and to `servicesForModule()`.
4. Update this doc and the boot order in `architecture.md`.

Prefer a narrow behavioural interface over a concrete class when a service is
only used for one operation (see `modules` / `ModuleRegistryAccess`).

## Composition root

`src/index.ts` is the only place that builds the object graph. It:

1. Opens Redis, the database, and the Discord client.
2. Calls `createCoreServices({ redis, clusterId, cacheNamespace })` for the
   infrastructure tree (`prisma`, `db`, `configService`, `permits`, `scheduler`,
   `healthMonitor`, `invalidation`, `cacheRoot`, `configCache`).
3. Builds the loader, RPC router, command sync, guild sync, addon manager, and
   module host.
4. Assembles a single `BotServices` object and passes it down.
5. Wires the process at the edges using focused helpers so `main()` stays
   linear:
   - `registerClientEvents()`: `src/core/clientEvents.ts`
   - `createRpcRouter()`: `src/core/rpcRouter.ts`
   - `createShutdownCoordinator()`: `src/core/shutdown.ts` (phase-aware teardown)

Nothing else may construct these services. Packages receive their dependencies
as constructor/function arguments and never import `src/`.

## Late-bound dependencies

Some services need each other in a cycle (the addon manager needs the module
host, the host needs the addon manager). Break the cycle with a provider
function, not a mutable field on the consumer:

```ts
const runtimeRef: { host?: ModuleHost } = {};
const addonManager = new AddonManager({
  // ...
  runtime: () => {
    if (!runtimeRef.host)
      throw new Error(
        "Add-on runtime requested before the module host exists.",
      );
    return runtimeRef.host;
  },
});
// ...host is built...
runtimeRef.host = host;
```

Providers are `() => T`. Do not widen them to `T | (() => T)`.

## Tests

Unit tests may construct a partial service object and cast it at the boundary
(`as never`). That is a fixture convenience, not a licence to add optional
fields or shims to the real contracts.
