# Reference bot architectures

Lumi v2 borrows specific patterns from three mature Discord bots: YAGPDB (Go), CorwinDev/Discord-Bot (Node.js), and Red-DiscordBot (Python), with additional notes on Skyra and the Sapphire framework. The comparison is design-level; the notes behind it live in `agents/research/`, and the Lumi column is verifiable in this repository.

## What each reference contributed

| Area             | YAGPDB                                                                   | CorwinDev/Discord-Bot             | Red-DiscordBot                                   | Lumi v2                                                                                   |
| :--------------- | :----------------------------------------------------------------------- | :-------------------------------- | :----------------------------------------------- | :---------------------------------------------------------------------------------------- |
| Runtime          | Go single binary with plugin packages                                    | Node.js with `discord.js` v14     | Python with `discord.py`                         | TypeScript on Bun, `discord.js` v14                                                       |
| Persistence      | PostgreSQL                                                               | MongoDB with Mongoose             | JSON files or PostgreSQL through a config driver | PostgreSQL with Prisma and versioned migrations                                           |
| Caching          | In-memory cache, Redis cache, single-flight cache sets, pub/sub eviction | In-memory query cache             | In-process config caches                         | L1 LRU, L2 Redis, generation-guarded single flight, circuit breaker, pub/sub invalidation |
| Extension model  | Plugins compiled into the binary                                         | Dynamic command and event loaders | Cogs loaded and unloaded at runtime              | `manifest.json` plus a topological loader for modules and add-ons                         |
| Third-party code | Not supported                                                            | Not supported                     | Git-backed cog downloader with pinned commits    | Git-backed add-on manager with static validation, pinned commits, atomic swaps            |
| Web control      | Embedded web panel and internal API                                      | Webhook alerts                    | JSON-RPC on loopback                             | SvelteKit dashboard plus a bearer-authenticated HTTP API                                  |
| Permissions      | Role and channel command overrides                                       | Permission bitfield helpers       | Privilege levels and command checks              | Numbered permits with wildcard nodes and whitelist scopes                                 |
| Process health   | Metrics endpoint and request drain flag                                  | Shard lifecycle alerts            | Graceful cog unload and RPC cleanup              | `/healthz`, `/readyz`, drain flag, Prometheus metrics, shard heartbeat                    |

## Patterns Lumi implements

The table above names ideas; these are the concrete implementations.

- **Tiered cache with single flight.** `packages/cache/src/cache.ts` keeps an L1 LRU, writes L2 with ±10% TTL jitter, coalesces concurrent loads per key with a generation counter, caches negative results for a bounded time, and uses a circuit breaker that fails open to the loader. YAGPDB's `cacheset` and pub/sub eviction are the closest analogue.
- **Separate liveness and readiness.** `packages/observability/src/server.ts` serves `/healthz` and `/readyz`, and the shutdown coordinator sets the draining flag before stopping anything. `/readyz` returns 503 during drain, so a load balancer stops routing before the process closes connections.
- **Exact-key invalidation.** `packages/redis/src/invalidation.ts` publishes the keys that changed; every replica drops those L1 entries and discards in-flight fills for them. This follows YAGPDB's pub/sub eviction rather than clearing whole namespaces.
- **Manifest-driven loading with rollback.** `packages/module-runtime/src/loader.ts` validates each manifest, sorts modules by dependency, checks bot version bounds, and reloads transactionally: the previous definition is restored when the new `onLoad` throws. Red-DiscordBot's `load_extension` rollback is the model.
- **Declarative command preconditions.** `src/core/commandGuards.ts` runs the same checks for slash and prefix commands: module enablement, command policy, panic and module locks, permits, admin access, Discord permissions, cooldowns, and concurrency. CorwinDev's permission helpers and Red's command checks cover the same ground with less shared code.
- **Untrusted extension handling.** `packages/downloader/` validates the manifest, entry path, imports, symlinks, and vendored files; installs only registry dependencies with lifecycle scripts disabled; stages each install; and swaps directories atomically with rollback. Red's downloader is the origin of the git-and-pin model.
- **Scoped configuration.** `ConfigService` holds guild settings behind one cache namespace, and `ScopedDataStore` gives each module typed access to guild, user, member, channel, role, global, or custom scopes. Red's `Config` categories are the inspiration; Lumi keeps enablement in `GuildModule` instead of in config.
- **Dashboard request hardening.** `apps/dashboard/src/hooks.server.ts` rejects cross-origin mutating requests by checking `Origin` and then `Sec-Fetch-Site`, on top of per-form CSRF tokens. YAGPDB's web panel uses the same layered check.

## Where the research notes live

- `agents/research/002-yagpdb-deep-dive.md` covers YAGPDB's cache tiers, pub/sub, shard handling, and web process.
- `agents/research/003-skyra-deep-dive.md` covers Sapphire stores, container usage, workers, and scheduling.
- `agents/research/004-redbot-deep-dive.md` covers config scopes, cog loading, the downloader, and RPC.
- `agents/research/reference-bots-deep-dive.md` and `agents/research/reference-bots-reconnaissance.md` compare the three bots side by side.

Those notes describe external repositories that are not vendored in this workspace. The Lumi behaviour they influenced is tested in this repository, so the tests and source are the authority when a note and the code disagree.
