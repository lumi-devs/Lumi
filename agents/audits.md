# Repository audit notes

The conclusions below come from the November 2026 scout pass over this repository and still hold. The
six original reports were written against a moving branch and made claims that did not survive
(`src/container.ts`, `@lumi/logger`, an admin `registry.ts`). Their full text is archived under
`.planning/audit-2026-12/archive/agents-audits-2026-11-25/`; do not treat it as a contract.

## Boundaries

- `src/` is the bot process: composition root, dispatch, module host, RPC server, admin panel router.
  Built-in commands and listeners are registered with `module: null`; every feature under `modules/` is
  toggleable.
- `packages/` holds libraries with no dependency on `src/`. `@lumi/module-runtime` discovers and
  orders modules, `@lumi/module-kit` defines what a module may call, `@lumi/downloader` owns add-on
  installs.
- `apps/dashboard` is a separate SvelteKit process. It talks to the bot through the bearer-token RPC on
  `:8091` and reads the same PostgreSQL and Redis.
- Add-ons live in `data/addons/<name>/`, are validated before install, and run in the bot process.

## What the scouts got right

- The monorepo is Bun-native and reproducible through `flake.nix`; `bun install` plus `bun run setup`
  is the whole local bootstrap.
- Cache invalidation is exact-key pub/sub, not pattern scans. Every replica keeps an L1 LRU and drops
  entries by fully qualified key.
- Module discovery is explicit: `manifest.json` plus an entry file. There is no global registry and no
  side-effect import.
- The dashboard is a thin client for configuration; state changes go through the bot so the runtime
  and the database cannot diverge.
- Add-on management is the riskiest surface. Install is staged, validated, and swapped atomically, and
  the validator is static, not a sandbox.

## Corrections applied after the scouts

- `src/container.ts` and its `ServiceContainer` were invented. Services are built by
  `createCoreServices()` and projected by `servicesForModule()`.
- There is no `@lumi/logger`. Logging is `createLogger`/`logger` from `@lumi/observability`.
- `services.db`, `services.prisma`, and `services.redis` do not exist for modules or add-ons.
- `readTypedConfig`, `invalidateTypedConfig`, and `defineListener` were removed. Use
  `services.moduleConfig` and `defineModule`.
- `@lumi/audio` and `@lumi/clustering` were folded into the bot: audio lives in
  `modules/community/audio`, sharding in `src/core/cluster/`.
- The admin panel registry was deleted; module components register through
  `components`, and `src/admin/panel/` only delegates from the generic `/lumi`
  hub.

## Where to look now

- Contracts: `AGENTS.md`, `agents/architecture/`.
- Authoring: `docs/authoring/{module,addon,packaging}.md`.
- Operations: `SETUP.md`, `docs/operations/deployment.md`.
