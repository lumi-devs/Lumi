# Version guarantees and compatibility

Lumi keeps two explicit contracts: `apiVersion` for the module surface, and semver ranges for the bot version a manifest supports. This page states what each one covers, how breaking changes are handled, and which deployment assumptions the dashboard and bot share.

## Module API version

Every `manifest.json` must declare `"apiVersion": 3`. The manifest schema rejects any other literal.

Within `apiVersion: 3`:

- `defineModule()` and `ModuleServices` keep their existing members across minor releases. The authoritative list is the `ModuleServices` interface in `packages/module-contracts/src/types.ts`: required `client`, `discord`, `permits`, `config`, `moduleConfig`, `db`, `data`, `locks`, `scheduler`, `observability`, `modules`, and `ui`, plus optional `cache`, `paths`, `capabilities`, `shop`, `modlog`, `rpc`, and `moduleName`.
- `prisma`, `redis`, and raw loggers are never exposed. Logging goes through `observability.logger`.
- `@lumi/module-kit` exports and the `@lumi/ui` card builders (`makeCard`, `makeInfoCard`, `makeSuccessCard`, `makeErrorCard`, `makeWarningCard`, `ephemeralCard`) keep their public signatures.
- Add-ons receive the same contracts with `db` narrowed to `{ cache }`.

A breaking change to `ModuleServices`, `ModuleDefinition`, a manifest field, or a command/component field bumps `apiVersion` or ships only in a major release.

## Bot version gating

A manifest may declare semver bounds:

```json
{
  "apiVersion": 3,
  "name": "example-addon",
  "displayName": "Example Add-on",
  "emoji": "🧩",
  "description": "Stores per-guild reaction counters in scoped module data.",
  "version": "1.2.0",
  "entry": "index.ts",
  "minBotVersion": ">=2.0.0",
  "maxBotVersion": "<3.0.0",
  "endUserDataStatement": "Stores per-guild reaction counters in scoped module data."
}
```

`createModuleLoader({ botVersion })` throws at construction when no version is supplied, so bounds cannot silently stop being enforced. The bot passes the version from the root `package.json`. A manifest outside the declared range fails the load, and the error names both the required range and the running version.

Dependencies, conflicts, and `onLoad` failures are enforced the same way. `loadAll()` collects failures and throws `ModuleLoadError`; the bot logs `Failed to load N module(s): …` and exits. There is no partial boot and no silent skip. A duplicate module name is logged and the later copy is skipped during discovery, before this stage.

## Dashboard and bot coupling

`apps/dashboard` and the bot share the PostgreSQL schema and the `/api/v1/*` RPC contract. Deploy both from the same release tag. A dashboard newer than the bot can call routes the bot does not serve, and an older dashboard can miss fields the bot now returns.

Database migrations run before the new bot starts in Compose: the one-shot `migrate` service must exit `0`, and `bot` depends on it with `condition: service_completed_successfully`. Outside Compose, run `bun run db:migrate:deploy` before starting updated bot or dashboard replicas.

Web verification requires the bot to hold Manage Roles and a role above the verified and pending roles. See `agents/architecture/dashboard.md` for the token and role flow.

## Compatibility shims

Lumi does not keep silent legacy compatibility paths. Enablement lives only in `GuildModule`; there is no fallback that reads `Guild.settings[configKey].enabled`, and no alias keeps an old command name working. Schema and contract changes are applied to every caller with versioned Prisma migrations.
