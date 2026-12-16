# RPC and dashboard contracts

The bot exposes an internal HTTP RPC server that the SvelteKit dashboard uses for
live Discord data and every mutation. All routes are under `/api/v1/`, except the
`/healthz`, `/ready`, and `/readyz` probes.

## Transport, authentication, and limits

- The server binds to `RPC_HTTP_HOST` (default `127.0.0.1`) and `RPC_HTTP_PORT`
  (default `8091`). With `CLUSTER_PORT_OFFSET=true`, a replica adds its
  `CLUSTER_ID` to the port.
- `RPC_INTERNAL_TOKEN` is compared in constant time against
  `Authorization: Bearer <token>`. When no token is configured, only loopback
  callers (`127.0.0.1`, `::1`, `::ffff:127.0.0.1`) are authorized. A non-loopback
  bind without a token is a boot error.
- Every request, including probes, passes through a Redis fixed-window limiter
  (`RPC_RATE_LIMIT_MAX` per `RPC_RATE_LIMIT_WINDOW`, default 300 per 60 s). The
  window is shared by all replicas. Responses carry `X-RateLimit-Limit`,
  `X-RateLimit-Remaining`, and `X-RateLimit-Reset` (epoch seconds); a rejected
  request returns `429` with `Retry-After`.
- JSON bodies are read with a 10 s timeout and a 128 KB cap.
- Errors are `{ "error": string }`. Core handlers use stable codes such as
  `unauthorized`, `invalid_body`, `method_not_allowed`, `not_found`,
  `guild_not_found`, `module_not_found`, and `internal_error`. Module handlers may
  add route-specific codes.
- Unauthenticated `/healthz` exposes check names and booleans only; an
  authenticated call receives messages and durations.
- The dispatcher runs the core routes first, then module routes registered
  through `services.rpc.registerRoute`, then the generic guild fallback and
  status handler. A module route exists only while its module is loaded; unload
  removes it.

## Status and health

| Method | Path                  | Auth                       | Response                                                                                                                   |
| ------ | --------------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `GET`  | `/healthz`            | Optional token for details | `{ ok, ready, checks: [{ name, healthy, message?, durationMs? }] }`; `503` when unhealthy                                  |
| `GET`  | `/ready` or `/readyz` | None                       | `{ ready }`; `503` when the gateway is not ready                                                                           |
| `GET`  | `/api/v1/status`      | Bearer                     | `{ bot, guilds, users, clusters, modules }`; cluster totals come from `ClusterRegistry` when more than one replica is live |

## Guild and module endpoints

| Method   | Path                                            | Input                  | Notes                                                                                     |
| -------- | ----------------------------------------------- | ---------------------- | ----------------------------------------------------------------------------------------- |
| `GET`    | `/api/v1/guilds/:guildId`                       | —                      | Local cache first, then `ClusterIpc.GET_GUILD_INFO`; `404 guild_not_found`                |
| `GET`    | `/api/v1/guilds/:guildId/roles`                 | —                      | `{ roles: [{ id, name, color, position }] }`                                              |
| `GET`    | `/api/v1/guilds/:guildId/channels`              | —                      | `{ channels: [{ id, name, type, position, parentId }] }`                                  |
| `GET`    | `/api/v1/guilds/:guildId/members/:userId`       | —                      | `{ id, username, globalName, avatar }`; `404 member_not_found`                            |
| `GET`    | `/api/v1/guilds/:guildId/modules`               | —                      | Loaded module catalog with per-guild `enabled`                                            |
| `POST`   | `/api/v1/guilds/:guildId/modules/:module/state` | `{ enabled, actorId }` | Upserts `GuildModule`, updates the loader, publishes the module key, syncs guild commands |
| `DELETE` | `/api/v1/guilds/:guildId/modules/:module`       | `{ actorId }`          | Deletes a stale enablement row for a module that is no longer loaded                      |

Module state changes go through `setGuildModuleEnabled` in
`src/core/ModuleManager.ts`: the database write, `moduleLoader.setEnabled`, the
invalidation publish, and `syncCommands(guildId)` happen in that order.

### Module catalog types

```ts
interface ModuleSummary {
  name: string;
  displayName: string;
  emoji: string;
  description: string;
  version: string;
  category: string | null;
  configFields: ConfigField[];
  configKey?: string;
  origin: "bundled" | "addon";
  enabled: boolean;
}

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

### Settings

| Method   | Path                                        | Body                                               | Behavior                                                                      |
| -------- | ------------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------- |
| `POST`   | `/api/v1/guilds/:guildId/settings`          | `{ actorId, module, patch }`                       | Merges `patch`, validates against the module's Zod schema, writes `configKey` |
| `POST`   | `/api/v1/guilds/:guildId/settings/core`     | `{ actorId, prefix, enforcePermits, logChannels }` | Writes the three core settings                                                |
| `DELETE` | `/api/v1/guilds/:guildId/settings/:module`  | `{ actorId }`                                      | Resets one module config                                                      |
| `POST`   | `/api/v1/guilds/:guildId/config/invalidate` | —                                                  | Deletes the bot's cached `lumi:config:<guildId>` key                          |

The settings routes resolve the guild actor first: the caller must be a guild
member and hold Manage Server or an `admin.*`/`*` permit. Config invalidation is
token-only and carries no actor.

## Permit endpoints

| Method   | Path                                                                  | Input                                                                                                    |
| -------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `GET`    | `/api/v1/permits/nodes?guild_id=`                                     | Optional guild scope for built-in, module, and custom node names                                         |
| `POST`   | `/api/v1/guilds/:guildId/permits`                                     | `{ actorId, name, nodes, polarity, position, expiresAt?, timezone?, whitelistScopes? }`                  |
| `PATCH`  | `/api/v1/guilds/:guildId/permits/:permitId`                           | `{ actorId, name?, nodes?, polarity?, expiresAt?, timezone?, schedule?, conditions?, whitelistScopes? }` |
| `DELETE` | `/api/v1/guilds/:guildId/permits/:permitId`                           | `{ actorId }`                                                                                            |
| `POST`   | `/api/v1/guilds/:guildId/permits/:permitId/assignments`               | `{ actorId, targetType: USER\|ROLE\|CHANNEL, targetId, expiresAt? }`                                     |
| `DELETE` | `/api/v1/guilds/:guildId/permits/:permitId/assignments/:assignmentId` | `{ actorId }`                                                                                            |

The permit repository rejects edits to built-in permits and any mutation that
would create `*` or a security whitelist scope unless the actor is a bot owner.

## Module RPC routes

Module routes are registered from `ModuleDefinition.rpcRoutes` or
`services.rpc.registerRoute` during `onLoad`. Most reads take `actorId` in the
query string; writes take it in the JSON body unless the route is
token/actor-free (audio, backup preview/restore, verification).

### Role menus (`role-menus`)

`POST /api/v1/guilds/:guildId/role-menus`, `PATCH` and `DELETE` on
`/role-menus/:groupId`, `POST /role-menus/:groupId/options`, `DELETE`
`/role-menus/:groupId/options/:optionId`, `POST /role-menus/:groupId/post`, and
`POST /role-menus/:groupId/refresh`. CRUD requires Manage Server or an
`admin.*` permit through `authorizeDashboardActor`.

### Tickets (`tickets`)

| Method             | Path                                                    | Purpose                     |
| ------------------ | ------------------------------------------------------- | --------------------------- |
| `POST`             | `/api/v1/guilds/:guildId/ticket-categories`             | Create a category           |
| `PATCH` / `DELETE` | `/api/v1/guilds/:guildId/ticket-categories/:categoryId` | Edit or delete a category   |
| `POST`             | `/api/v1/guilds/:guildId/ticket-panels`                 | Create a panel              |
| `DELETE`           | `/api/v1/guilds/:guildId/ticket-panels/:panelId`        | Delete a panel              |
| `POST`             | `/api/v1/guilds/:guildId/tickets/:ticketId/close`       | Close, transcript, archive  |
| `POST`             | `/api/v1/guilds/:guildId/tickets/:ticketId/reopen`      | Reopen a closed ticket      |
| `POST` / `DELETE`  | `/api/v1/guilds/:guildId/tickets/:ticketId/claim`       | Claim or release            |
| `POST`             | `/api/v1/guilds/:guildId/tickets/:ticketId/assign`      | Assign or clear an assignee |
| `GET`              | `/api/v1/guilds/:guildId/tickets/:ticketId/sla`         | SLA record and breach flags |

Ticket staff access is `tickets.admin`, `tickets.manage`, a global staff role, or
a category staff role. Only a ticket admin may assign a member without staff
access.

### Economy (`economy`)

`GET /api/v1/guilds/:guildId/economy/state`, `GET
/api/v1/guilds/:guildId/economy/leaderboard?page=`, and `POST
/api/v1/guilds/:guildId/economy/adjust`. The adjustment body is `{ actorId,
targetId, action: add|remove|set, amount, reason, operationId? }`; the operation
id makes retries idempotent, and `add`/`remove` enforce BIGINT bounds.

### Logging (`logs`)

`GET /api/v1/guilds/:guildId/logs/config` returns the parsed config with schema
defaults. `POST /api/v1/guilds/:guildId/logs/config` accepts `{ actorId, config:
Partial<LoggingConfig> }`, validates every channel against the guild, and
rejects unknown fields.

### Moderation (`mod`)

| Method | Path                                                              | Purpose                                                                                                              |
| ------ | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `GET`  | `/api/v1/guilds/:guildId/moderation/cases`                        | Keyset case search (`targetId`, `moderatorId`, `type`, `active`, `archived`, `from`, `to`, `cursor`, `dir`, `limit`) |
| `GET`  | `/api/v1/guilds/:guildId/moderation/cases/:caseNumber`            | Case detail with link and appeal state                                                                               |
| `POST` | `/api/v1/guilds/:guildId/moderation/cases/:caseNumber/archive`    | Set `metadata.archived`                                                                                              |
| `POST` | `/api/v1/guilds/:guildId/moderation/cases/:caseNumber/unarchive`  | Clear `metadata.archived`                                                                                            |
| `GET`  | `/api/v1/guilds/:guildId/moderation/appeals`                      | Open or decided appeals                                                                                              |
| `POST` | `/api/v1/guilds/:guildId/moderation/appeals/:caseNumber/decision` | `{ decision: uphold\|reduce\|revoke, reason? }`                                                                      |
| `GET`  | `/api/v1/guilds/:guildId/moderation/reconciliation/latest`        | Latest audit-reconcile report                                                                                        |
| `GET`  | `/api/v1/guilds/:guildId/moderation/restrictions`                 | Active restrictions and configured roles                                                                             |

Reads require `mod.case` or an admin permit; appeal decisions require
`mod.manage` or an admin permit. Every case lookup is scoped by
`(guildId, caseNumber)`.

### Panic, backups, audio, and verification

- `GET`, `POST`, and `DELETE /api/v1/guilds/:guildId/security/panic` read,
  start, and end panic mode. The module owns the response.
- `GET /api/v1/guilds/:guildId/backups/:backupId/preview`, `POST .../restore`,
  and `DELETE .../:backupId`. Preview and restore return the plan result; the
  delete route removes the stored backup.
- `GET /api/v1/guilds/:guildId/audio` returns player and queue stats.
  `POST /api/v1/guilds/:guildId/audio/control` accepts the transport action
  (`play`, `pause`, `resume`, `skip`, `skipto`, `stop`, `volume`, `seek`, `loop`,
  `shuffle`, `clear`, `remove`, `move`) plus its parameters.
- `GET /api/v1/verification/:token` and `POST .../complete` render and complete
  web verification. Guild-scoped aliases under
  `/api/v1/guilds/:guildId/verification/:token` exist for module callers. The bot
  validates the token, consumes the captcha, grants `verifiedRoleId`, removes
  `pendingRoleId`, and writes the audit case; the dashboard only proxies.

## Actor authorization

`authorizeGuildActor` (`src/core/rpc/authz.ts`) is the core check. It requires a
snowflake actor and guild, resolves the member through the Discord client, and
allows bot owners unconditionally. Other members pass when `hasAdminAccess`
grants `admin.*`, which means Manage Server/Administrator while
`enforcePermits` is off, or a real permit when it is on.

`authorizeDashboardActor` in `modules/shared/dashboard-auth.ts` is the module
equivalent. Routes then apply their own staff or permit check.

## Cache invalidation

- Bot guild config: `ConfigService` reads and writes through
  `NamespacedCache<GuildSettings>` under `lumi:config`. Every mutation calls
  `cache.delete(guildId)`, which drops the local entry, `DEL`s Redis, and
  publishes the fully qualified key. Every replica drops its L1 entry and marks
  in-flight fills stale.
- Module enablement: `setGuildModuleEnabled` writes `GuildModule`, updates the
  loader, publishes `modules:<guildId>:<module>:<0|1>`, then syncs commands.
- Permit writes: `PermitRepository` invalidates the guild's permit-chain key by
  exact key.
- Dashboard reads: the dashboard caches the module catalog and user guild list
  for short intervals. Config and module mutations execute through the bot, so
  the dashboard only invalidates its own catalog cache after a successful call.
- Direct dashboard Prisma writes are limited to its `AuditLog` rows. Do not add
  direct writes to bot-owned tables; use RPC.

## Adding an RPC-backed page

1. Register the route from the module that owns the data
   (`services.rpc.registerRoute` in `onLoad`) or add a core handler in
   `src/core/rpc/` and wire it in `src/core/rpcRouter.ts`.
2. Authorize the actor in the bot: `authorizeDashboardActor` for module routes,
   `authorizeGuildActor` for core routes.
3. Add a typed client function in the external `lumi-dashboard` repository's RPC client.
4. Call it from the dashboard route; do not write Prisma directly from the dashboard.
5. Update this file and, if auth or deployment changes, `operations.md`.

## Invariants

- Guild config, module, permit, ticket, economy, logging, moderation, panic, and
  role-menu mutations carry `actorId`; the bot checks guild membership and
  access. Backup restore and audio control are token-guarded only.

- Route handlers finish exactly one response through `ctx.finish` or `finish`.
- Core handlers own `/healthz`, `/ready`, `/readyz`, `/api/v1/status`,
  `/api/v1/permits/nodes`, the module, settings, permit, and config routes under
  `/api/v1/guilds/:id/...`, and `/api/v1/addons/...`. Module routes use distinct
  guild subpaths (role menus, tickets, economy, logs, moderation, panic, backups,
  audio, verification) and are matched before the generic guild fallback.

- Never trust a dashboard-supplied guild, role, channel, or member id without
  resolving it against the guild.
- The dashboard never holds the bot token.
