# Version Guarantees & Compatibility Policy

Lumi v2 maintains explicit compatibility contracts between the core bot runtime, first-party modules, third-party addons, and the SvelteKit dashboard.

---

## 1. Module API Version (`apiVersion`)

Every `manifest.json` must declare `"apiVersion": 2`.

- **Within `apiVersion: 2`**:
  - `defineModule()` and `ModuleServices` (`prisma`, `redis`, `cache`, `permits`, `data`, `logger`, `modules`, `client`) remain backward-compatible across minor releases.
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
  "apiVersion": 2,
  "entry": "index.ts",
  "minBotVersion": ">=2.0.0",
  "maxBotVersion": "<3.0.0",
  "endUserDataStatement": "Stores per-guild reaction counters in scoped module data."
}
```

- When `ModuleLoader` is configured with `botVersion`, it evaluates `minBotVersion` and `maxBotVersion` against the running bot version during discovery/loading.
- Incompatible modules are skipped with a diagnostic log entry rather than crashing the boot sequence.

---

## 3. Dashboard & Bot Coupling

The SvelteKit dashboard (`apps/dashboard`) and bot daemon (`src/index.ts`) share the PostgreSQL schema and internal HTTP RPC contract (`/api/v1/*`):

- **Deploy the same release tag** for both the bot and dashboard containers.
- Always run database migrations (`docker compose --profile migrate run --rm migrate` or `bun run db:migrate:deploy`) **before** starting updated bot or dashboard replicas.

---

## 4. Compatibility Shims Policy

Per `AGENTS.md`, Lumi v2 does **not** retain silent legacy compatibility shims (such as dual-tracking `Guild.settings[configKey].enabled` alongside `GuildModule`). Schema and contract changes are applied cleanly across callers with versioned Prisma migrations.
