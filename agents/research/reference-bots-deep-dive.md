# Comprehensive Reference Bot Architecture Deep Dive

> Historical point-in-time study. This file records the state at the time of writing, not current Lumi v2 behavior; verify claims against the code before relying on them.

This document unifies the deep-dive architectural analyses of the three major reference bot codebases: **YAGPDB** (Go), **Skyra / Sapphire** (Node.js/TypeScript), and **Red-DiscordBot** (Python). It serves as the canonical comparative foundation for Lumi v2's modern architecture.

---

## 1. High-Level Architecture Comparison Matrix

| System Vector              | YAGPDB (Go)                                        | Skyra / Sapphire (TS)                        | Red-DiscordBot (Python)                       | Lumi v2 Architecture                                              |
| :------------------------- | :------------------------------------------------- | :------------------------------------------- | :-------------------------------------------- | :---------------------------------------------------------------- |
| **Language & Runtime**     | Go 1.22+ (`discordgo` fork)                        | Node.js / TypeScript (Sapphire)              | Python 3.8+ (`discord.py` v2)                 | **Bun 1.4+ / TypeScript / Discord.js v14**                        |
| **Process Model**          | Multi-process: Web, Bot, Feeds, Orchestrator       | Single/Multi-worker with Worker Threads      | Monolithic with embedded JSON-RPC server      | **Bot Process + SvelteKit Dashboard + Worker Tasks**              |
| **State & Storage**        | PostgreSQL (SQLBoiler) + Redis                     | PostgreSQL (TypeORM/Prisma) + Redis          | Pluggable drivers (JSON, MongoDB, PostgreSQL) | **PostgreSQL (Prisma) + Redis 8**                                 |
| **Caching Hierarchy**      | 3-tier: L1 ccache (1m), L2 Redis, L3 cacheset (1h) | In-memory Sapphire stores + Redis L2         | In-memory Cog caches + Redis backends         | **TieredCache: L1 In-Process LRU (60s) + L2 Redis Codec**         |
| **Invalidation Mechanism** | Redis Pub/Sub (`evict_cache_set`)                  | Event-driven pub/sub invalidation            | Driver event notifications                    | **Redis Pub/Sub (`invalidation.subscribe`/`invalidate`)**         |
| **Command Architecture**   | Hybrid (Text prefix + Slash via state machine)     | Sapphire Command interaction + Preconditions | Dynamic command tree + `@commands.command`    | **Slash Commands (Primary) + Type-Safe Synthetic Prefix Adapter** |
| **Permission Engine**      | Role/Channel override bitmasks                     | Sapphire Preconditions & Bitfield checking   | Hierarchical `Requires` rules + Predicates    | **Permit Node Tree with Wildcard Resolution (`*`)**               |
| **Plugin / Cog System**    | Static compiled plugin registry                    | Sapphire Piece/Store plugins with loader     | Dynamic Cogs with hot-reload & Git Downloader | **Dynamic Modules (`defineModule`) + Addon Git Downloader**       |
| **Concurrency Control**    | Redis distributed locks & worker pools             | Per-guild asynchronous promise queues        | Asyncio tasks & asyncio locks                 | **Redis Distributed Mutex (`helpers.takeLock`)**                  |
| **Web Dashboard**          | Server-rendered Gin templates                      | REST API backend for Next.js frontend        | Embedded JSON-RPC 2.0 daemon (`_rpc.py`)      | **Decoupled SvelteKit Dashboard via HTTP RPC Client**             |

---

## 2. In-Depth Subsystem Analyses

### 2.1 Caching & Cache Invalidation

- **YAGPDB**: Employs an aggressive multi-tiered cache. Hot guild configurations live in an in-process LRU cache (`ccache`) with a 60-second TTL. When any shard or the web panel modifies a configuration, a message is published to the `evict_cache_set` Redis pub/sub channel. All nodes subscribe to this channel and evict the matching L1 entry immediately.
- **Skyra**: Isolates cache retrieval behind unified store providers. Expensive queries (such as guild settings, member permissions, and moderation logs) are cached in Redis with strict serialization codecs, protected against stampedes via single-flight load coalescing.
- **Lumi v2 Application**: Fixed `packages/cache` where `l1MaxTtlMs` was arbitrarily capped at 5 seconds. Defaulted L1 TTL to `60_000ms`, relying on the active Redis `InvalidationBus` to purge stale keys across bot and dashboard processes.

### 2.2 Command Dispatch & Adapters

- **Red-DiscordBot**: Provides seamless dual-dispatch: commands can execute via slash commands or message prefixes with identical context APIs.
- **Skyra**: Treats interactions as first-class citizens while maintaining synthetic command message wrappers.
- **Lumi v2 Application**: Refactored `src/core/prefix.ts` from duck-typed shims with unsafe `as never` casts into `createSyntheticInteraction()`. It returns a fully compliant `ChatInputCommandInteraction` adapter equipped with boolean getters (`replied`, `deferred`), member permissions, and proxy fallbacks.

### 2.3 Modular Extensibility & Downward Decoupling

- **Red-DiscordBot Cog Architecture**: Cogs operate in isolation. The core bot framework never references individual cogs; cogs hook into listener registries, command trees, and dashboard RPC handlers dynamically.
- **Lumi v2 Application**: Inverted admin dashboard coupling in `@lumi/admin`. Eliminated hardcoded `tempvc`, `autorole`, `voiceroles`, and `role-menus` switches in `moduleSettings.ts` and direct downward imports in `HubPanel.ts` and `moduleActions.ts`. Created `AdminRegistry` (`src/admin/panel/registry.ts`) for modular UI action and modal registration.

---

## 3. Related Deep-Dive References

For granular line-by-line audits and code analyses of each individual system, refer to:

- [YAGPDB Deep Architectural Analysis](./002-yagpdb-deep-dive.md)
- [Skyra Architecture Deep Dive](./003-skyra-deep-dive.md)
- [Red-DiscordBot Architecture Deep Dive](./004-redbot-deep-dive.md)
- [Reference Bots Reconnaissance & Code Patterns](./reference-bots-reconnaissance.md)
