# Permits & Internal HTTP RPC Reference

---

## 1. Numbered Permit System (`@lumi/permits`)

Lumi v2 uses an ordered chain of numbered **Permits** per guild (`PermitRepository` + `evaluatePermit`):

- **Built-in vs Custom Permits**: Built-in permits (`Extra Owner`, `Trusted Admin`, etc.) are protected against deletion, reordering, or overwrite during both `updatePermit` and `importPermits`.
- **Node Hierarchy & Wildcards**: Nodes follow dot-separated hierarchies (e.g., `mod.*`, `mod.ban`, `tickets.claim`). `*` is reserved for owner-tier permits (`allowOwnerNodes`).
- **Evaluation Context**: `explainPermit` evaluates:
  1. Guild owner / built-in manager bypass (respecting `enforcePermits` and `memberPermissions` even when members are not in Discord.js cache).
  2. Ordered permit chain (`allow` / `deny` nodes, role & user assignments, channel scopes, time schedules, and conditions).
- **Transfer (Import/Export)**: Permits can be exported and imported as JSON with node trimming, `*` protection, and built-in permit guards.

---

## 2. Internal HTTP RPC Contract (`:8091`)

The bot daemon exposes an internal HTTP RPC server (`src/core/rpc.ts`, `src/core/rpcRouter.ts`, `src/core/rpcRoutes.ts`) used by the SvelteKit dashboard.

### Authentication & Hardening

- **Bearer Token**: Requests must include `Authorization: Bearer <RPC_INTERNAL_TOKEN>`, compared in constant time via SHA-256 digests (`timingSafeEqual`).
- **Loopback Fallback**: If `RPC_INTERNAL_TOKEN` is unset, only loopback sockets (`127.0.0.1`, `::1`) are authorized.
- **Timeouts & Limits**: `requestTimeout` (`30s`), `headersTimeout` (`10s`), `10KB` JSON body limit with `10s` read timeout, and fixed-base URL parsing.

### Endpoints

| Method & Path                                            | Purpose                                                                                                             |
| :------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------ |
| `GET /api/v1/status`                                     | Bot uptime, guild count, and loaded module summary                                                                  |
| `GET /api/v1/permits/nodes`                              | Registered permit nodes across core and loaded modules                                                              |
| `GET /api/v1/guilds/:guildId`                            | Guild metadata, roles, and channels                                                                                 |
| `POST /api/v1/guilds/:guildId/config/invalidate`         | Evicts local `configCache` and publishes `"config"` invalidation                                                    |
| `GET /api/v1/guilds/:guildId/modules`                    | Guild module catalog and enablement states                                                                          |
| `PUT /api/v1/guilds/:guildId/modules/:module`            | Toggles module enablement in `GuildModule`, updates runtime, syncs commands, and publishes `"modules"` invalidation |
| `POST /api/v1/guilds/:guildId/backups/:backupId/restore` | Restores guild backup and invalidates `"config"` + `"modules"` caches                                               |
| `GET /api/v1/addons`                                     | Lists installed addons and repositories                                                                             |
| `POST /api/v1/addons/repos`                              | Adds a validated HTTPS addon repository                                                                             |
| `DELETE /api/v1/addons/repos/:repo`                      | Removes an addon repository                                                                                         |
| `POST /api/v1/addons/repos/:repo/update`                 | Updates repository and reloads affected addons                                                                      |
| `POST /api/v1/addons/install`                            | Installs and mounts an addon from a registered repo                                                                 |
| `DELETE /api/v1/addons/modules/:module`                  | Unmounts and uninstalls an addon                                                                                    |
| `POST /api/v1/addons/modules/:module/pin`                | Pins/unpins an addon commit                                                                                         |
