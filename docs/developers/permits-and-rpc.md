# Permits and the internal RPC

Lumi authorizes guild actions with numbered permits and exposes the dashboard API over a loopback-or-token HTTP server. This page documents both contracts: how a permit node is evaluated, which routes the bot serves, and what a caller must send to use them.

## Numbered permits

Each guild has an ordered chain of permits managed by `PermitRepository` and evaluated by `explainPermit`. Two built-in permits are seeded per guild and cannot be deleted, reordered, or overwritten:

| Number | Name          | Nodes     | Whitelist scopes                                          |
| :----- | :------------ | :-------- | :-------------------------------------------------------- |
| 1      | Extra Owner   | `*`       | `security.total`, `security.antinuke`, `security.automod` |
| 2      | Trusted Admin | `admin.*` | None                                                      |

The repository exports the same list as `WhitelistScopes`. Custom permits start at number 3 (`MinCustomPermitNumber`).

Nodes are dot-separated: `mod.ban`, `tickets.claim`, `my-module.manage`. A permit grants an exact node, a namespace (`mod.*` matches `mod.ban`), or `*`. `*` and the security whitelist scopes are bot-owner only, enforced when a permit is created or updated.

## Evaluation order

`hasPermitAccess(services, actor, node, { memberPermissions })` is the single gate for commands, components, listeners, and RPC handlers. It builds the actor from the interaction, then calls `explainPermit` with the guild owner, user ID, channel, role IDs, and resolved member permissions.

The chain checks tiers in order: user, channel, then each role. The first non-pass verdict decides, so a deny on an earlier tier wins. Bot owners and the guild owner are always allowed. While a guild leaves `enforcePermits` off, a member with Administrator or Manage Server is also allowed; setting `enforcePermits` to `true` removes that bypass, so managers need a real permit.

If the chain denies and the node maps to a whitelist scope (`security.total`, `security.antinuke`, `security.automod`), the whitelist is checked before returning `false`. Any error inside the check is logged and treated as `false`.

The per-guild chain lives in the `permits` cache namespace and is invalidated by exact key on every mutation.

## RPC server and authentication

`src/core/rpc.ts` starts the HTTP listener on `RPC_HTTP_HOST` and `RPC_HTTP_PORT` with a 30-second request timeout and a 10-second header timeout. `src/core/rpcRouter.ts` dispatches; handlers live in `src/core/rpc/`.

A request is authorized when it sends `Authorization: Bearer <RPC_INTERNAL_TOKEN>` and the token matches. Both sides are hashed with SHA-256 and compared with `timingSafeEqual`. When the bot runs without a token, only loopback sockets (`127.0.0.1`, `::1`, `::ffff:127.0.0.1`) are accepted; outside production the bot refuses to bind a non-loopback host without a token, and production requires the token at startup.

Requests are rate-limited per caller: bearer callers are keyed by a hash of the token, unauthenticated callers by IP. The defaults are 300 requests per 60 seconds (`RPC_RATE_LIMIT_MAX`, `RPC_RATE_LIMIT_WINDOW`); exceeding them returns `429` with `{"error":"rate_limited"}` and a `retry-after` header. JSON bodies are limited to 128,000 bytes and a 10-second read timeout.

## Core routes

| Method and path                                      | Purpose                                                                                                                                                                                                                                                                       |
| :--------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /healthz`                                       | Health checks; `200` when healthy, `503` otherwise. Check details are returned only to an authenticated caller.                                                                                                                                                               |
| `GET /ready` or `GET /readyz`                        | `200` with `{"ready":boolean}`.                                                                                                                                                                                                                                               |
| `GET /api/v1/status`                                 | Bot tag, guild/user counts, cluster count, and the module catalog.                                                                                                                                                                                                            |
| `GET /api/v1/guilds/:guildId`                        | Guild id, name, icon, and member count. Falls back to cluster IPC when the guild is not on this replica.                                                                                                                                                                      |
| `GET /api/v1/guilds/:guildId/roles`                  | Roles with id, name, colour, and position.                                                                                                                                                                                                                                    |
| `GET /api/v1/guilds/:guildId/channels`               | Channels with id, name, type, position, and parent id.                                                                                                                                                                                                                        |
| `GET /api/v1/guilds/:guildId/members/:userId`        | Member id, username, global name, and avatar.                                                                                                                                                                                                                                 |
| `GET /api/v1/guilds/:guildId/modules`                | Module catalog plus per-guild enablement.                                                                                                                                                                                                                                     |
| `POST /api/v1/guilds/:guildId/modules/:module/state` | Toggles a module. Body `{"enabled": boolean, "actorId": string}`. Writes `GuildModule`, updates the loader, syncs guild commands, and publishes the `modules` invalidation.                                                                                                   |
| `DELETE /api/v1/guilds/:guildId/modules/:module`     | Removes a stale enablement row for a module that is no longer loaded. Body `{"actorId": string}`. Returns `400 module_still_loaded` when the module is still registered.                                                                                                      |
| `POST /api/v1/guilds/:guildId/settings`              | Merges and validates a module config patch. Body `{"actorId": string, "module": string, "patch": object}`. Returns `400` with `"<path>: <message>"` when the module's Zod schema rejects it, `500 module_config_schema_missing` when `definition.config` is not a Zod schema. |
| `POST /api/v1/guilds/:guildId/settings/core`         | Writes core settings. Body `{"actorId": string, "prefix": string, "enforcePermits": boolean, "logChannels": object}`.                                                                                                                                                         |
| `DELETE /api/v1/guilds/:guildId/settings/:module`    | Clears a module's stored config.                                                                                                                                                                                                                                              |
| `POST /api/v1/guilds/:guildId/config/invalidate`     | Evicts the local config cache and publishes the `config` invalidation.                                                                                                                                                                                                        |
| `GET /api/v1/permits/nodes?guild_id=`                | Registered permit nodes across core and loaded modules.                                                                                                                                                                                                                       |

Writes that change configuration, permits, or module state are checked against the actor. The bot fetches the member, accepts bot owners, and otherwise evaluates the `admin.*` permit through `hasAdminAccess`; while `enforcePermits` is off, Manage Server also passes. A valid bearer token alone does not authorize a guild change. The config-invalidate route only drops cache entries and needs no actor.

## Permit routes

| Method and path                                                            | Body                                                                                                                                                                                |
| :------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/guilds/:guildId/permits`                                     | `actorId`, `name`, `nodes`, optional `whitelistScopes`, `polarity` (`Grant` or `Deny`), `expiresAt`, `position`, `timezone`. Returns the new permit id, name, and number.           |
| `PATCH /api/v1/guilds/:guildId/permits/:number`                            | `actorId` plus any of `name`, `nodes`, `whitelistScopes`, `polarity`, `expiresAt`, `timezone`, `schedule`, `conditions`. Built-in permits return `404 permit_not_found_or_builtin`. |
| `DELETE /api/v1/guilds/:guildId/permits/:number`                           | `actorId`. Returns `404 permit_not_found` when the permit is missing or built in.                                                                                                   |
| `POST /api/v1/guilds/:guildId/permits/:number/assignments`                 | `actorId`, `targetType` (`USER`, `ROLE`, or `CHANNEL`), `targetId`, optional `expiresAt`.                                                                                           |
| `DELETE /api/v1/guilds/:guildId/permits/:number/assignments/:assignmentId` | `actorId`.                                                                                                                                                                          |

## Add-on routes

Add-on management is limited to bot owners on the dashboard side; the bot checks the token, and the dashboard checks `OWNER_IDS` before rendering the page.

| Method and path                           | Purpose                                                                     |
| :---------------------------------------- | :-------------------------------------------------------------------------- |
| `GET /api/v1/addons`                      | Repositories, installed add-ons, install candidates, and auto-update state. |
| `POST /api/v1/addons/repos`               | Adds a repository. Body `{"name","url","branch"?}`. Returns `201`.          |
| `DELETE /api/v1/addons/repos/:repo`       | Removes a repository that has no installed add-ons.                         |
| `POST /api/v1/addons/repos/:repo/update`  | Fetches, validates, swaps, and reloads the repository's add-ons.            |
| `POST /api/v1/addons/install`             | Installs an add-on. Body `{"repo","module"}`.                               |
| `DELETE /api/v1/addons/modules/:module`   | Unmounts and uninstalls an add-on.                                          |
| `POST /api/v1/addons/modules/:module/pin` | Pins or unpins. Body `{"pinned": boolean}`.                                 |

## Module-provided routes

Modules register their own paths, so these disappear when the module is disabled or unloaded:

- `security/backups`: `POST /api/v1/guilds/:guildId/backups/:backupId/preview` and `/restore`.
- `community/audio`: `GET /api/v1/guilds/:guildId/audio` and `POST /api/v1/guilds/:guildId/audio/control`.
- `community/economy`: `GET /api/v1/guilds/:guildId/economy/state`, `GET /api/v1/guilds/:guildId/economy/leaderboard`, and `POST /api/v1/guilds/:guildId/economy/adjust`.
- `community/tickets`: `/api/v1/guilds/:guildId/ticket-categories`, `/ticket-panels`, and `/tickets/:ticketId/{close,reopen,claim,assign,sla}`.
- `logging/logs`: `GET` and `POST /api/v1/guilds/:guildId/logs/config`.
- `moderation/mod`: `/api/v1/guilds/:guildId/moderation/cases`, `/appeals`, `/reconciliation/latest`, and `/restrictions`.
- `security/verification`: `GET /api/v1/verification/:token` and `POST /api/v1/verification/:token/complete`, used by the public verification page.

Reads on the economy, tickets, and logging routes take `actorId` as a query parameter; writes take it in the body. The bot re-checks guild membership and the relevant admin or staff access for every call.

Module routes are matched before the core guild handler, and a route's `auth` defaults to `true`.

## Error format

Failures return a JSON body with an `error` string and one of `400`, `401`, `403`, `404`, `405`, `429`, `500`, or `503`:

`unauthorized`, `forbidden`, `not_a_member`, `invalid_actor`, `invalid_guild`, `invalid_body`, `invalid_path`, `invalid_url`, `method_not_allowed`, `rate_limited`, `guild_not_found`, `member_not_found`, `module_not_found`, `module_still_loaded`, `state_not_found`, `module_config_schema_missing`, `permit_not_found`, `permit_not_found_or_builtin`, `assignment_not_found`, `authorization_unavailable`, `internal_error`.
