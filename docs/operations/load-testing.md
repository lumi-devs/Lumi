---
description: "Measure Lumi's data paths with the HTTP and synthetic-guild load harnesses: safety guard, flags, exercised operations, and recorded results."
---

# Load testing

Lumi ships two load harnesses: `tests/load/load.ts` sends HTTP traffic to a running bot, and
`tests/load/synthetic.ts` seeds disposable guilds, module rows, moderation cases, and reminders into a
test database before driving the same service and repository calls the RPC router uses. The synthetic
harness measures database and cache behaviour, not Discord gateway load. Shard capacity,
identify budgets, and gateway failover are covered by
[the sharding runbook](../../agents/workflows/sharding.md).

## Load-test prerequisites

- Bun 1.4.4 or newer.
- A disposable PostgreSQL 18 database and a Redis instance. Do not point the harness at production.
- Migrations applied to that database.
- For the RPC lane, a running bot and its `RPC_INTERNAL_TOKEN`.

Create the test database once. The examples assume a local role named `lumi`; use your own role and
password if they differ.

```sh
createdb -h 127.0.0.1 -U lumi lumi_loadtest
DATABASE_URL=postgresql://lumi:lumi@127.0.0.1:5432/lumi_loadtest \
  bun run db:migrate:deploy
```

Redis is used through the `lumi-loadtest` cache namespace. A dedicated logical database such as `/13`
is still preferable, so a load run cannot disturb a live bot's cache.

## Harness safety rails

The harness refuses to start unless both the host and the database name look disposable:

- host: loopback, `postgres`, `db`, `host.docker.internal`, or an RFC 1918 address;
- database name: contains `test`, `loadtest`, `load`, or `bench`.

The harness prunes rows left by earlier runs, deletes everything it seeded in a `finally` block, and
clears the `lumi-loadtest:*` cache namespace. Rows are marked in `guilds.settings.__loadTest`,
`moderation_cases.reason`, and `reminders.message`, so a crashed run is cleaned up by the next one. Run
one harness at a time against a given database: startup pruning removes every synthetic run, including
one that is still in flight.

## Running the synthetic harness

```sh
DATABASE_URL=postgresql://lumi:lumi@127.0.0.1:55432/lumi_loadtest \
REDIS_URL=redis://127.0.0.1:56379/0 \
bun tests/load/synthetic.ts \
  --guilds 10000 --concurrency 32 --duration 30 \
  --out /tmp/synthetic-10k.json
```

| Flag                | Default                       | Meaning                                 |
| :------------------ | :---------------------------- | :-------------------------------------- |
| `--guilds`          | `1000`                        | Synthetic guilds to seed (1–100000)     |
| `--concurrency`     | `32`                          | Parallel workers (1–512)                |
| `--duration`        | `30`                          | Measured window in seconds (1–3600)     |
| `--out`             | `synthetic-load-results.json` | JSON report path                        |
| `--p95-ms`          | `250`                         | Overall p95 budget                      |
| `--p99-ms`          | `750`                         | Overall p99 budget                      |
| `--max-error-rate`  | `0.01`                        | Error budget (0–1)                      |
| `--rpc-url`         | unset                         | Optional live bot RPC origin            |
| `--rpc-token`       | unset                         | Bearer token; required with `--rpc-url` |
| `--request-timeout` | `5000`                        | Per-RPC-request timeout in milliseconds |

The process exits with code `1` when any budget is exceeded, when no request completes, or when
seeding or cleanup fails.

## Operations exercised

| Operation           | Code path                                                                         |
| :------------------ | :-------------------------------------------------------------------------------- |
| `config.read`       | `ConfigService.get(guildId, "prefix")`: L1, Redis L2, then `guilds.settings`      |
| `config.invalidate` | `ConfigCache.delete(guildId)`, the same invalidation the dashboard route performs |
| `module.enablement` | The `guild_modules` projection used by `syncModules` and guild settings views     |
| `cases.list`        | `db.moderation.listForTarget(guild, target, 0, 25)`                               |
| `scheduler.enqueue` | `db.utility.reminders.create(...)`, the reminder queue write                      |
| `scheduler.claim`   | `findDue` + `claim` + `markDelivered`, the reminder delivery loop                 |
| `rpc.modules`       | `GET /api/v1/guilds/:id/modules` (optional)                                       |
| `rpc.status`        | `GET /api/v1/status` (optional)                                                   |

The boot-time module-enablement projection is timed separately. The harness calls the real
`guildSync.seedModuleEnablement` once after seeding; the projection is `O(guilds × modules)` and runs
on every `clientReady`.

The workload picks guilds uniformly at random. That is a deliberately pessimistic cache-locality
model: real traffic is skewed toward hot guilds, so production L1 and L2 hit rates are higher than the
report shows.

## RPC lane

Point the harness at a live bot to include the HTTP path:

```sh
RPC_RATE_LIMIT_MAX=1000000 \
bun tests/load/synthetic.ts --guilds 1000 --concurrency 16 --duration 30 \
  --rpc-url http://127.0.0.1:8091 --rpc-token "$RPC_INTERNAL_TOKEN"
```

The bot's default rate limit is 300 requests per minute per token, which a load test exhausts
immediately. Raise `RPC_RATE_LIMIT_MAX` for the run, or expect most HTTP operations to report as rate
limited (`429`). Rate-limited responses are tracked separately and do not count as errors.

Seeded guild IDs are unknown to the live gateway, so the RPC lane measures transport, routing, and
serialization. The direct lane measures the data paths. The recorded runs below used only the direct
lane because no live bot was attached to the disposable database.

## Recorded results

The results below come from one recorded run, not a benchmark suite. Environment: 4 vCPU, 7.5 GiB RAM
(about 1.9 GiB available), Bun 1.4.4, PostgreSQL 18.7 and Redis 8.10.3 in containers on localhost,
database `lumi_loadtest` created from the checked-in migrations. The process uses the production wiring
(`createCoreServices`) and the default 10-connection pool.

| Metric             |     1,000 guilds (20 s) |    10,000 guilds (30 s) |
| :----------------- | ----------------------: | ----------------------: |
| Requests           |                  44,011 |                  47,301 |
| Throughput         |             2,199 req/s |             1,574 req/s |
| p50                |                 10.7 ms |                 15.9 ms |
| p95                |                 46.7 ms |                 56.0 ms |
| p99                |                 83.1 ms |                 91.1 ms |
| Errors             |                       0 |                       0 |
| Boot projection    |                  180 ms |                  867 ms |
| Seed time          |                  12.1 s |                  84.4 s |
| DB transactions    |                  29,583 |                  36,677 |
| DB tuples returned |                  2.11 M |                  3.53 M |
| DB pool            | 10 max, 22 peak waiting | 10 max, 22 peak waiting |

Per-operation p95 and p99:

| Operation           |    1k p95 / p99 |   10k p95 / p99 |
| :------------------ | --------------: | --------------: |
| `config.read`       |  24.6 / 48.9 ms |  46.7 / 75.7 ms |
| `config.invalidate` |  18.4 / 26.0 ms |  26.5 / 44.3 ms |
| `module.enablement` |  35.7 / 55.9 ms |  43.2 / 68.3 ms |
| `cases.list`        |  36.2 / 56.0 ms |  44.1 / 69.1 ms |
| `scheduler.enqueue` |  46.8 / 89.7 ms |  49.7 / 78.1 ms |
| `scheduler.claim`   | 89.7 / 140.5 ms | 98.8 / 149.1 ms |

## Reading the numbers

- **The 10-connection pool is the first saturation point.** With 32 workers, both runs peaked at 22
  waiters, and every operation's p95 includes pool queueing. Four clusters get four independent pools
  (up to 40 connections), still inside PostgreSQL's default `max_connections=100`.
- **`scheduler.claim` is the slowest operation** because `findDue` scans `reminders(remind_at, status)`
  while delivered rows accumulate. Watch it when the reminder table grows.
- **Uniform random reads make the 10k run colder than production.** The 1k run reuses the same 1,000
  keys inside the L1 window; the 10k run touches each key roughly once, so most `config.read` calls are
  real L2 or database loads.
- **Boot cost grows with guilds × modules.** 25k module rows took 180 ms; 250k took 867 ms. At 100k
  guilds the projection is 2.6 M rows, which delays `clientReady` hooks and scheduler start.

`pg_stat_statements` is reported when the extension is installed. It was not available in the recorded
environment, so the JSON report contains `"statements": null`.

## Extrapolation to 100,000 guilds

The harness was not run at 100k. Seeding 3.4 M rows takes roughly 10–15 minutes on the recorded host,
needs several GB of disk, and would still measure one Postgres instance rather than a production
topology. The model below fits the two measured points; it is not a guarantee.

Per-decade throughput factor: `1574 / 2199 = 0.716`, so `T(N) ≈ 2199 × (N / 1000)^-0.145`.

| Quantity        | 1k measured | 10k measured |           100k extrapolated |
| :-------------- | ----------: | -----------: | --------------------------: |
| Throughput      | 2,199 req/s |  1,574 req/s |              1.0–1.3k req/s |
| p95             |     46.7 ms |      56.0 ms |                   70–100 ms |
| p99             |     83.1 ms |      91.1 ms |                  110–160 ms |
| Boot projection |      180 ms |       867 ms | 5–15 s (allow 30 s with GC) |
| Seed time       |        12 s |         84 s |                   10–15 min |
| Rows in fixture |         34k |         340k |                       3.4 M |

The model assumes one process, the same 10-connection pool, 32 workers, and uniform guild access. Index
depth grows `O(log N)`, but the dominant cost is the pool and cache misses rather than B-tree depth.
No Discord gateway, command dispatch, permission evaluation, REST calls, or UI rendering are included.
Four 25-shard processes split guild traffic; aggregate capacity is about four times the per-process
figure because each process has its own pool and cache.

## What real 100k validation still needs

1. A 100-shard staging token and a gateway run: identify budget, resume after a forced disconnect, and
   the `clientReady` boot scan with real guild caches.
2. Discord REST rate-limit behaviour for bulk command sync and module admin actions.
3. Production-shaped data volume, so autovacuum, index bloat, and cache skew are representative.
4. Monitoring for per-shard ping and pool saturation; neither has a Prometheus metric today.
