# Load testing

`tests/load/load.ts` is an HTTP smoke load test against a running bot.
`tests/load/synthetic.ts` is the synthetic-guild harness: it seeds disposable
guilds, module rows, moderation cases, and reminders into a test database, then
drives the same service and repository calls the RPC router uses.

It measures **database and cache behaviour**, not Discord gateway load. Shard
capacity, identify budgets, and gateway failover are covered by
[sharding.md](../../agents/workflows/sharding.md).

---

## Safety rails

The harness refuses to start unless both the host and the database name look
disposable:

- host: loopback, `postgres`/`db`/`host.docker.internal`, or an RFC 1918 address;
- database name: contains `test`, `loadtest`, `load`, or `bench`.

It prunes rows left by earlier runs, deletes everything it seeded in a
`finally` block, and clears the `lumi-loadtest:*` cache namespace. Rows are
marked in `guilds.settings.__loadTest`, `moderation_cases.reason`, and
`reminders.message`, so a crashed run is cleaned up by the next one. Run one
harness at a time against a given database: startup pruning removes every
synthetic run, including one that is still in flight.

Create a disposable database once:

```sh
createdb -h 127.0.0.1 -U lumi lumi_loadtest
DATABASE_URL=postgresql://lumi:lumi@127.0.0.1:5432/lumi_loadtest \
  bun run db:migrate:deploy
```

Redis is only used through the `lumi-loadtest` namespace; a dedicated logical
database (`/13`) is still preferable so a load run cannot disturb a live bot's
cache.

---

## Running

```sh
DATABASE_URL=postgresql://lumi:lumi@127.0.0.1:55432/lumi_loadtest \
REDIS_URL=redis://127.0.0.1:56379/0 \
bun tests/load/synthetic.ts \
  --guilds 10000 --concurrency 32 --duration 30 \
  --out /tmp/synthetic-10k.json
```

| Flag | Default | Meaning |
| :--- | :--- | :--- |
| `--guilds` | `1000` | Synthetic guilds to seed (1–100000). |
| `--concurrency` | `32` | Parallel workers. |
| `--duration` | `30` | Measured window in seconds. |
| `--out` | `synthetic-load-results.json` | JSON report path. |
| `--p95-ms` | `250` | Overall p95 budget. |
| `--p99-ms` | `750` | Overall p99 budget. |
| `--max-error-rate` | `0.01` | Error budget (0–1). |
| `--rpc-url` | unset | Optional live bot RPC origin. |
| `--rpc-token` | unset | Bearer token; required with `--rpc-url`. |
| `--request-timeout` | `5000` | Per-RPC-request timeout in ms. |

Exit code is `1` when any budget is exceeded, when no request completes, or
when seeding/cleanup fails.

### What is exercised

| Operation | Code path |
| :--- | :--- |
| `config.read` | `ConfigService.get(guildId, "prefix")` — L1, Redis L2, then `guilds.settings`. |
| `config.invalidate` | `ConfigCache.delete(guildId)`, the same invalidation the dashboard route performs; forces later reads back to Postgres. |
| `module.enablement` | `guild_modules` projection query used by `syncModules` and guild settings views. |
| `cases.list` | `db.moderation.listForTarget(guild, target, 0, 25)`. |
| `scheduler.enqueue` | `db.utility.reminders.create(...)`, the reminder queue write. |
| `scheduler.claim` | `findDue` + `claim` + `markDelivered`, the reminder delivery loop. |
| `rpc.modules` | `GET /api/v1/guilds/:id/modules` (optional). |
| `rpc.status` | `GET /api/v1/status` (optional). |

The boot-time module-enablement projection is timed separately: the harness
calls the real `guildSync.seedModuleEnablement` once after seeding. It is
`O(guilds × modules)` and runs on every `clientReady`.

The workload picks guilds uniformly at random. That is a deliberately
pessimistic cache-locality model: real traffic is skewed toward hot guilds, so
production L1/L2 hit rates are higher than the report shows.

### RPC lane

Point the harness at a live bot to include the HTTP path:

```sh
RPC_RATE_LIMIT_MAX=1000000 \
bun tests/load/synthetic.ts --guilds 1000 --concurrency 16 --duration 30 \
  --rpc-url http://127.0.0.1:8091 --rpc-token "$RPC_INTERNAL_TOKEN"
```

The bot's default rate limit is 300 requests/minute per token, which a load
test exhausts immediately. Raise `RPC_RATE_LIMIT_MAX` for the run, or expect
most HTTP operations to report as rate limited (`429`). Rate-limited responses
are tracked separately and do not count as errors.
Seeded guild ids are unknown to the live gateway, so the RPC lane measures
transport, routing, and serialization; the direct lane measures the data paths.

The RPC lane was not exercised in the measured runs below: no live bot was
attached to the disposable database, so only the direct data paths are
measured. The lane is useful for transport and routing regressions, not for
sizing the data layer.

---

## Measured results

Environment: 4 vCPU, 7.5 GiB RAM (≈1.9 GiB available), Bun 1.4.4, PostgreSQL
18.7 in a container on localhost, Redis 8.10.3 in a container on localhost,
database `lumi_loadtest` created from the checked-in migrations. The process
uses the production wiring (`createCoreServices`) and the default 10-connection
`pg` pool.

Command:

```sh
DATABASE_URL=postgresql://lumi:lumi@localhost:55432/lumi_loadtest \
REDIS_URL=redis://localhost:56379/0 \
bun tests/load/synthetic.ts --guilds <N> --concurrency 32 --duration <D> \
  --out /tmp/opencode/synthetic-<N>.json
```

| Metric | 1,000 guilds (20 s) | 10,000 guilds (30 s) |
| :--- | ---: | ---: |
| Requests | 44,011 | 47,301 |
| Throughput | 2,199 req/s | 1,574 req/s |
| p50 | 10.7 ms | 15.9 ms |
| p95 | 46.7 ms | 56.0 ms |
| p99 | 83.1 ms | 91.1 ms |
| Errors | 0 | 0 |
| Boot projection | 180 ms | 867 ms |
| Seed time | 12.1 s | 84.4 s |
| DB transactions | 29,583 | 36,677 |
| DB tuples returned | 2.11 M | 3.53 M |
| DB pool | 10 max, 22 peak waiting | 10 max, 22 peak waiting |

Per-operation p95/p99:

| Operation | 1k p95 / p99 | 10k p95 / p99 |
| :--- | ---: | ---: |
| `config.read` | 24.6 / 48.9 ms | 46.7 / 75.7 ms |
| `config.invalidate` | 18.4 / 26.0 ms | 26.5 / 44.3 ms |
| `module.enablement` | 35.7 / 55.9 ms | 43.2 / 68.3 ms |
| `cases.list` | 36.2 / 56.0 ms | 44.1 / 69.1 ms |
| `scheduler.enqueue` | 46.8 / 89.7 ms | 49.7 / 78.1 ms |
| `scheduler.claim` | 89.7 / 140.5 ms | 98.8 / 149.1 ms |

### What the numbers mean

- **The 10-connection pool is the first saturation point.** With 32 workers,
  both runs peaked at 22 waiters, and every operation's p95 includes pool
  queueing. Four clusters get four independent pools (up to 40 connections),
  which is still well inside PostgreSQL's default `max_connections=100`.
- **`scheduler.claim` is the slowest operation** because `findDue` scans
  `reminders(remind_at, status)` while delivered rows accumulate, exactly as
  the production retention window does. It is the operation to watch when the
  reminder table grows.
- **Uniform random reads make the 10k run colder than production.** The 1k run
  reuses the same 1,000 keys inside the 5 s L1 window; the 10k run touches each
  key roughly once, so most `config.read`s are real L2/DB loads. Production
  skew makes the cache look much better.
- **Boot cost grows with guilds × modules.** 25k module rows took 180 ms; 250k
  took 867 ms. At 100k guilds the projection is 2.6 M rows. Plan for `clientReady`
  hooks and the scheduler start to be delayed by that scan.

`pg_stat_statements` is reported when the extension is installed; it was not
available in this environment, so the JSON report contains `"statements": null`.

---

## Extrapolation to 100,000 guilds

The harness was not run at 100k here: seeding 3.4 M rows takes roughly 10–15
minutes on this box, needs several GB of disk, and would still measure the same
single Postgres instance rather than a production topology. The model below is
a fit to the two measured points, not a guarantee.

Per-decade throughput factor: `1574 / 2199 = 0.716`, i.e.
`T(N) ≈ 2199 × (N / 1000)^-0.145`.

| Quantity | 1k (measured) | 10k (measured) | 100k (extrapolated) |
| :--- | ---: | ---: | ---: |
| Throughput | 2,199 req/s | 1,574 req/s | **1.0–1.3k req/s** |
| p95 | 46.7 ms | 56.0 ms | **70–100 ms** |
| p99 | 83.1 ms | 91.1 ms | **110–160 ms** |
| Boot projection | 180 ms | 867 ms | **5–15 s** (allow 30 s with GC) |
| Seed time (fixture only) | 12 s | 84 s | **10–15 min** |
| Rows in fixture | 34k | 340k | **3.4 M** |

Assumptions:

- One process, the same 10-connection pool, 32 workers, uniform guild access.
- Index depth grows `O(log N)`; the dominant cost is still the pool and cache
  misses, not B-tree depth.
- No Discord gateway, command dispatch, permission evaluation, REST calls, or
  UI rendering is included. Those add CPU and latency that this harness cannot
  see.
- Four 25-shard processes split guild traffic. Aggregate bot CPU is roughly the
  same; each process has its own pool and cache, so per-process throughput is
  what the table shows while aggregate capacity is about 4×.
- A production 100k deployment should also be validated with a real gateway
  session (identify ramp, `GUILD_CREATE` replay, shard latency) and with
  PostgreSQL on production hardware.

## What real 100k validation still needs

1. A 100-shard staging token and a gateway run: identify budget, resume after a
   forced disconnect, and the `clientReady` boot scan with real guild caches.
2. Discord REST rate-limit behaviour for bulk command sync and module admin
   actions.
3. Production-shaped data volume (not synthetic rows) so autovacuum, index
   bloat, and cache skew are representative.
4. Monitoring for per-shard ping (there is no gauge today) and pool saturation
   (no Prometheus metric today).
