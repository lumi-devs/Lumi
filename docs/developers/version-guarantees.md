# Version Guarantees & Compatibility Policy

Lumi v2 maintains explicit compatibility contracts between the core bot runtime, first-party modules, third-party addons, and the SvelteKit dashboard.

---

## 1. Module API Version (`apiVersion`)

Every `manifest.json` must declare `"apiVersion": 3`.

- **Within `apiVersion: 3`**:
  - `defineModule()` and `ModuleServices` keep their existing members across minor releases. The
    authoritative member list is the `ModuleServices` interface in
    [`packages/module-kit/src/types.ts`](../../packages/module-kit/src/types.ts): `discord`, `permits`,
    `config`, `moduleConfig`, `ui`, `scheduler`, `observability`, `client`, `modules`, `helpers`, plus
    the optional `data`, `cache`, `paths`, `capabilities`, `modlog`, `rpc`, and `moduleName`.
  - `prisma`, `redis`, and raw loggers are never exposed to modules or add-ons. Logging goes through
    `observability.logger`.
  - `@lumi/module-kit` and `@lumi/ui` card builders (`makeCard`, `makeInfoCard`, `makeSuccessCard`, `makeErrorCard`, `makeWarningCard`, `ephemeralCard`) preserve their public signatures.
- **Breaking runtime changes**:
  - Any breaking change to `ModuleServices`, `ModuleDefinition`, or manifest validation bumps `apiVersion` or is gated behind a major release.

---

## 2. Bot Version Gating (`minBotVersion` / `maxBotVersion`)

Modules and third-party addons may optionally declare semver bounds in `manifest.json`:

```json
{
  "name": "example-addon",
  "version": "1.2.0",
  "apiVersion": 3,
  "entry": "index.ts",
  "minBotVersion": ">=2.0.0",
  "maxBotVersion": "<3.0.0",
  "endUserDataStatement": "Stores per-guild reaction counters in scoped module data."
}
```

- `ModuleLoader` requires a `botVersion` (`createModuleLoader({ botVersion })`) and throws at
  construction without one, so version bounds cannot silently stop being enforced. The bot passes
  its own version from the root `package.json`. A manifest outside that range fails the load with
  both versions named in the error.
- Dependencies, conflicts, and `onLoad` failures are enforced. `loadAll()` collects them and throws
  `ModuleLoadError`, the bot logs `Failed to load N module(s): …`, and the process exits. There is no
  partial boot and no silent skip.

---

## 3. Dashboard & Bot Coupling

The SvelteKit dashboard (`apps/dashboard`) and bot daemon (`src/index.ts`) share the PostgreSQL schema and internal HTTP RPC contract (`/api/v1/*`):

- **Deploy the same release tag** for both the bot and dashboard containers.
- Web verification: enable it only after the bot has **Manage Roles** and a role above the verified
  and pending roles. See `agents/architecture/dashboard.md`.
- Database migrations run before the new bot starts when using the Compose stack: the one-shot
  `migrate` service must exit `0` and the `bot` service depends on it with
  `condition: service_completed_successfully`. Outside Compose, run `bun run db:migrate:deploy`
  **before** starting updated bot or dashboard replicas.

---

## 4. Compatibility Shims Policy

Per `AGENTS.md`, Lumi v2 does **not** retain silent legacy compatibility shims (such as dual-tracking `Guild.settings[configKey].enabled` alongside `GuildModule`). Schema and contract changes are applied cleanly across callers with versioned Prisma migrations.
