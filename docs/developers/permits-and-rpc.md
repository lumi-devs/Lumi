# Permits & internal HTTP RPC reference

## 1. Numbered permit system (`@lumi/permits`)

Each guild has an ordered chain of numbered **permits** (`PermitRepository` plus `explainPermit`):

- **Built-in permits** (`Extra Owner`, `Trusted Admin`, and the other seeded entries) cannot be
  deleted, reordered, or overwritten by an `updatePermit` call.
- **Nodes** are dot-separated (`mod.*`, `mod.ban`, `tickets.claim`). `*` and the security whitelist
  scopes are bot-owner only and enforced by the repository.
- **Evaluation** goes through `hasPermitAccess` in `@lumi/permits`. It builds the actor from the
  interaction, computes `managerBypass` from the guild's `enforcePermits` setting, and calls
  `explainPermit` with the guild owner, role IDs, channel, and resolved member permissions. When the
  node maps to a whitelist scope and the chain denies, the whitelist is checked before returning
  `false`.
- **Failure mode**: any error inside the check is logged and treated as `false`.
- **Cache**: the per-guild chain lives in the `permits` cache namespace and is invalidated by exact
  key on every mutation.

Command definitions use `requiredPermit` and get the gate for free. Listener and component code calls
`hasPermitAccess` directly.

## 2. Internal HTTP RPC (`:8091`)

The bot exposes an internal HTTP server used by the dashboard:

- `src/core/rpc.ts` starts the listener (`RPC_HTTP_HOST`, `RPC_HTTP_PORT`).
- `src/core/rpcRouter.ts` dispatches, and `src/core/rpc/{addons,guilds,permits,settings,shared,authz}.ts`
  hold the handlers. Module routes are registered in `RpcRouteRegistry` and matched before the core
  guild route.

### Authentication and hardening

- **Bearer token**: requests must send `Authorization: Bearer <RPC_INTERNAL_TOKEN>`. The comparison
  hashes both sides with SHA-256 and uses `timingSafeEqual`.
- **Loopback fallback**: when `RPC_INTERNAL_TOKEN` is unset, only loopback sockets (`127.0.0.1`,
  `::1`, `::ffff:127.0.0.1`) are authorized, and binding to a non-loopback host is refused at boot.
- **Limits**: 30 s request timeout, 10 s header timeout, 10,000 byte JSON body with a 10 s read
  timeout.

### Endpoints

| Method and path | Purpose |
| :--- | :--- |
| `GET /healthz` | Health checks; `200` when healthy, `503` otherwise. Check details are returned only to a token-authenticated caller. |
| `GET /readyz` (also `/ready`) | `200` with `{"ready":boolean}`. |
| `GET /api/v1/status` | Bot tag, guild/user counts, cluster count, and the module catalog. |
| `GET /api/v1/permits/nodes?guild_id=` | Registered permit nodes across core and loaded modules. |
| `GET /api/v1/guilds/:guildId` | Guild metadata, roles, and channels. |
| `GET /api/v1/guilds/:guildId/modules` | Module catalog plus per-guild enablement. |
| `POST /api/v1/guilds/:guildId/modules/:module/state` | Toggles a module. Body `{"enabled": boolean}`. Writes `GuildModule`, updates the loader, syncs commands, publishes the `modules` invalidation. |
| `POST /api/v1/guilds/:guildId/settings` | Merges and validates a module config patch. Body `{"module": string, "patch": object}`. Returns `400` with `"<path>: <message>"` when the module's Zod schema rejects it, `500 module_config_schema_missing` when `definition.config` is not a Zod schema. |
| `DELETE /api/v1/guilds/:guildId/settings/:module` | Clears a module's stored config. |
| `POST /api/v1/guilds/:guildId/config/invalidate` | Evicts the local config cache and publishes the `config` invalidation. |
| `POST /api/v1/guilds/:guildId/permits` | Creates a permit. Body: `name`, `nodes`, optional `whitelistScopes`, `polarity`, `expiresAt`. |
| `PATCH /api/v1/guilds/:guildId/permits/:number` | Updates a permit. |
| `DELETE /api/v1/guilds/:guildId/permits/:number` | Deletes a permit. |
| `POST /api/v1/guilds/:guildId/permits/:number/assignments` | Assigns a role or user to a permit. |
| `DELETE /api/v1/guilds/:guildId/permits/:number/assignments/:id` | Removes an assignment. |
| `GET /api/v1/addons` | Repositories, installed add-ons, candidates, and auto-update state. |
| `POST /api/v1/addons/repos` | Adds a repository. Body `{"name","url","branch"?}`. Returns `201`. |
| `DELETE /api/v1/addons/repos/:repo` | Removes a repository with no installed add-ons. |
| `POST /api/v1/addons/repos/:repo/update` | Fetches, validates, swaps, and reloads the repository's add-ons. |
| `POST /api/v1/addons/install` | Installs an add-on. Body `{"repo","module"}`. |
| `DELETE /api/v1/addons/modules/:module` | Unmounts and uninstalls an add-on. |
| `POST /api/v1/addons/modules/:module/pin` | Pins or unpins. Body `{"pinned": boolean}`. |

### Module-provided routes

Modules register their own paths, so these disappear when the module is disabled or unloaded:

- `security/backups`: `POST /api/v1/guilds/:guildId/backups/:backupId/preview` and
  `/restore`.
- `community/audio`: `GET /api/v1/guilds/:guildId/audio` and
  `POST /api/v1/guilds/:guildId/audio/control`.
- `community/economy`: `GET /api/v1/guilds/:guildId/economy/state`,
  `GET /api/v1/guilds/:guildId/economy/leaderboard`, and
  `POST /api/v1/guilds/:guildId/economy/adjust`.
- `community/tickets`: `/api/v1/guilds/:guildId/ticket-categories`,
  `/ticket-panels`, and `/tickets/:ticketId/{close,reopen,claim,assign,sla}`.
- `logging/logs`: `GET` and `POST /api/v1/guilds/:guildId/logs/config`.

Reads on the economy, tickets, and logging routes take `actorId` as a query
parameter; writes take it in the body. The bot re-checks guild membership and
admin or ticket staff access for every call, so the internal bearer alone does
not authorize a guild change.

Module routes are matched before the core guild routes, and `auth` defaults to `true`.

### Errors

Failures return a JSON body with an `error` string and one of `400`, `401`, `404`, `405`, or `500`:
`unauthorized`, `invalid_body`, `invalid_path`, `method_not_allowed`, `module_not_found`,
`permit_not_found`, `module_config_schema_missing`, `internal_error`.
