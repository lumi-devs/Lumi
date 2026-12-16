# Sharding runbook

Lumi runs one Discord gateway session per shard. A **cluster** is one bot
process; it owns an explicit, contiguous slice of shard ids. Nothing is
implicit: `SHARDS` decides which sessions a process may open, and
`TOTAL_SHARDS` must be identical on every process.

Read this with [operations.md](./operations.md) (environment, health) and
[deployment.md](../../docs/operations/deployment.md) (Compose, images).

---

## 1. Capacity math

Discord's sizing recommendation is **1,000 guilds per shard on average**. The
**2,500** figure is the hard ceiling that forces sharding: an unsharded session
in more than 2,500 guilds is rejected with close code `4011`, so treat it as
the per-shard limit you must never approach. Shard assignment is
`(guild_id >> 22) % TOTAL_SHARDS`, so you cannot hand-pick which guilds land on
which shard — size for the average and leave headroom for growth.

|  Guilds | Shards at 1,000/shard | Minimum at 2,500/shard | Gateway processes at 25 shards | Cold-start identifies |
| ------: | --------------------: | ---------------------: | -----------------------------: | --------------------: |
|   1,000 |                     1 |                      1 |                              1 |                     1 |
|  10,000 |                    10 |                      4 |                              1 |                    10 |
|  50,000 |                    50 |                     20 |                              2 |                    50 |
| 100,000 |                   100 |                     40 |                              4 |                   100 |

At 100k guilds, 100 shards gives exactly 1,000 guilds/shard on average. The
binomial spread across 100 shards is roughly ±100 guilds at three standard
deviations, far below the 2,500 ceiling, so no extra shards are required for
correctness. Over-shard only to delay the next `TOTAL_SHARDS` change: every
change is a full-gateway restart (see §6). A 10–20% cushion (110–120 shards,
5 processes) is a reasonable growth choice; never go below the 1,000/shard
recommendation for long.

### Identify budget

`GET /gateway/bot` returns `session_start_limit`:

- `total` defaults to **1,000 identifies per 24 hours per token**.
- A full cold start spends **one identify per shard** (`TOTAL_SHARDS`).
- `RESUME` does **not** spend an identify.

So the daily cold-start budget is `floor(1000 / TOTAL_SHARDS)`:

| Shards | Full cold starts/day |
| -----: | -------------------: |
|      1 |                1,000 |
|     10 |                  100 |
|     50 |                   20 |
|    100 |                   10 |

A crash loop is expensive at scale: at 100 shards, ten bad restarts exhaust the
day's budget and the bot cannot identify again until Discord's window resets
(close code `4008`). Fix the crash; do not keep restarting.

Startup is also rate-limited. Discord reports `max_concurrency` (roughly
`max(1, round(TOTAL_SHARDS / 16))`, but always read the live value). Shard ids
are spread over `max_concurrency` buckets, and each bucket may identify one
shard every **5 seconds**. The whole token shares those buckets, so the ramp is
global, not per process:

| Shards | Approx. `max_concurrency` | Ramp to fully connected |
| -----: | ------------------------: | ----------------------: |
|      1 |                         1 |                    ~5 s |
|     10 |                         1 |                   ~50 s |
|     50 |                         3 |                   ~85 s |
|    100 |                       6–7 |                   ~75 s |

Plan deploys around that ramp, not around container start time.

---

## 2. Layouts and exact settings

`SHARDS_PER_CLUSTER` only matters when `SHARDS` is unset: cluster `N` gets
`[N * SHARDS_PER_CLUSTER, min((N+1) * SHARDS_PER_CLUSTER, TOTAL_SHARDS))`.
Explicit `SHARDS` wins and is the supported form for production.

### 1,000 guilds — 1 shard, 1 process

| Setting              | Value         |
| :------------------- | :------------ |
| `TOTAL_SHARDS`       | `1`           |
| `SHARDS_PER_CLUSTER` | `25` (unused) |
| `CLUSTER_ID`         | `0`           |
| `SHARDS`             | `0`           |

### 10,000 guilds — 10 shards, 1 process

| Setting              | Value |
| :------------------- | :---- |
| `TOTAL_SHARDS`       | `10`  |
| `SHARDS_PER_CLUSTER` | `25`  |
| `CLUSTER_ID`         | `0`   |
| `SHARDS`             | `0-9` |

`TOTAL_SHARDS=10` with `SHARDS=0-9` in one process is valid; do not start a
second process. Without `SHARDS`, cluster 0 would claim `0-9` anyway because
the slice is clipped to `TOTAL_SHARDS`.

### 50,000 guilds — 50 shards, 2 processes

| Service     | `CLUSTER_ID` | `SHARDS` | `TOTAL_SHARDS` |
| :---------- | -----------: | :------- | -------------: |
| `cluster-1` |          `0` | `0-24`   |           `50` |
| `cluster-2` |          `1` | `25-49`  |           `50` |

Do **not** start `cluster-3` or `cluster-4`. Their default slices (`50-74`,
`75-99`) are entirely outside `TOTAL_SHARDS=50`; `parseShardList` drops
out-of-range ids, and `main()` throws at boot when a cluster receives no shards
instead of silently opening shard 0.

### 100,000 guilds — 100 shards, 4 processes

| Service     | `CLUSTER_ID` | `SHARDS` | `TOTAL_SHARDS` |
| :---------- | -----------: | :------- | -------------: |
| `cluster-1` |          `0` | `0-24`   |          `100` |
| `cluster-2` |          `1` | `25-49`  |          `100` |
| `cluster-3` |          `2` | `50-74`  |          `100` |
| `cluster-4` |          `3` | `75-99`  |          `100` |

The Compose scale profile reads these from `.env`:

```sh
TOTAL_SHARDS=100
CLUSTER_1_SHARDS=0-24
CLUSTER_2_SHARDS=25-49
CLUSTER_3_SHARDS=50-74
CLUSTER_4_SHARDS=75-99
```

Start it with explicit services so the single-node `bot` service is not also
started:

```sh
docker compose --profile scale up -d cluster-1 cluster-2 cluster-3 cluster-4
```

Never run `bot` and any `cluster-*` service together — they would both identify
shard 0.

### Ports

Shard slices get distinct ports because each process runs its own RPC and
metrics servers. The scale profile disables `CLUSTER_PORT_OFFSET` and assigns
them explicitly:

| Service             | `RPC_HTTP_PORT` | `METRICS_PORT` |
| :------------------ | --------------: | -------------: |
| `bot` (single node) |            8091 |           9090 |
| `cluster-1`         |            8092 |           9091 |
| `cluster-2`         |            8093 |           9092 |
| `cluster-3`         |            8094 |           9093 |
| `cluster-4`         |            8095 |           9094 |

When `CLUSTER_PORT_OFFSET=true` (the default in non-Compose runs), the process
adds `CLUSTER_ID` to the base ports instead. Use one scheme or the other, not
both.

---

## 3. Resume, identify, and zombies

| Event                                                                                                                                                   | Gateway behaviour                                                                            | Budget impact                                                 |
| :------------------------------------------------------------------------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------- | :------------------------------------------------------------ |
| Network blip, gateway restart                                                                                                                           | Discord.js reconnects and sends `RESUME` (opcode 6) with the stored session id and sequence. | No identify, no budget. Events replay from the last sequence. |
| Session expired or invalidated                                                                                                                          | Resume is rejected; the client sends `IDENTIFY` (opcode 2).                                  | One identify per shard.                                       |
| Process restart within the resume window (approximately 5 minutes)                                                                                      | Usually resumes; guild cache is rebuilt from `GUILD_CREATE` replay.                          | No identify if the session is still alive.                    |
| Process restart after the window                                                                                                                        | Full identify for the slice.                                                                 | One identify per shard in the slice.                          |
| Fatal close (`4004` bad token, `4010` invalid shard, `4011` sharding required because an unsharded session is over 2,500 guilds, `4013`/`4014` intents) | Reconnect cannot succeed. Fix configuration; restarting burns identify budget.               | Do not loop.                                                  |

**Zombie connections** are sessions that stop receiving heartbeat ACKs without
a clean close. Discord.js closes and reconnects them (often `1006` or `4009`).
Watch for repeated `shardReconnecting` without a following `shardResume`; that
means the session is being re-identified each time and is spending budget.

After a resume, the guild cache is repopulated from replayed `GUILD_CREATE`
events. Guild sync and the module-enablement projection run once on
`clientReady`, so a resumed process does not redo the boot scan.

---

## 4. Rolling deploy

Migrations are expand/contract: the old and new images must both work against
the new schema for the duration of the roll.

1. Pull the updated bot image (`docker compose pull`).
2. `docker compose pull` while the old version is still running.
3. Run migrations once: `docker compose run --rm migrate`.
4. Roll one cluster at a time, highest `CLUSTER_ID` first:
   ```sh
   docker compose --profile scale stop cluster-4
   docker compose --profile scale up -d --no-deps cluster-4
   ```
   `--no-deps` prevents Compose from restarting postgres/redis/migrate for a
   single replica.
5. Wait for the slice to be healthy before touching the next one:
   - `curl -fsS http://127.0.0.1:9094/healthz` returns `{"ok":true}`.
   - `curl -fsS http://127.0.0.1:8095/healthz` (authorized) reports
     `gateway`, `postgres`, `redis`, `scheduler`, `cache`, and `audio` healthy.
   - Logs show every shard in the slice either `Shard resumed` or completing
     identify without `shardError`.
6. Repeat for `cluster-3`, `cluster-2`, `cluster-1`.

Restarting all four at once spends 100 identifies and produces a ~75 s
identify ramp plus the `clientReady` boot scan; guilds are unavailable for the
duration. One replica at a time keeps 75% of shards online and usually resumes
without spending budget.

A resume after `stop` works because Compose's stop grace period is longer than
the bot's 20 s shutdown budget, so the process sends a clean gateway close
(which Discord treats as resumable) rather than being killed.

---

## 5. Failover

- A crashed process is restarted by `restart: unless-stopped`. If the session is
  still resumable, its slice comes back without identifies.
- There is **no automatic shard takeover**. If `cluster-2` is down, shards
  25–49 have no session until it returns. Other clusters do not open them.
- Scheduled jobs are scoped per cluster (`clusterId:jobName` locks, and each job
  filters to the guilds its shards can see). A dead cluster therefore delays
  reminders, role jobs, and cleanup for its slice; peers do not cover it.
- The cluster heartbeat key `lumi:cluster:status:<id>` has a 30 s TTL, so the
  dashboard shows a missing cluster within 30 s. Alerts should use that, not a
  process-level liveness probe alone.
- Identify budget exhaustion is the dangerous failure mode: a crash loop at
  100 shards can lock the bot out for 24 hours. Cap restarts
  (`docker compose` restart policy already does) and fix the crash before
  manually restarting again.

---

## 6. Rebalance and growth

Changing `TOTAL_SHARDS` changes the shard id space. Every existing session used
the old count and is invalid, so:

1. Announce the maintenance window.
2. `docker compose --profile scale stop cluster-1 cluster-2 cluster-3 cluster-4`.
3. Update `TOTAL_SHARDS` and every `CLUSTER_N_SHARDS` in `.env`.
4. Run migrations if the release needs them.
5. Start the clusters one by one, oldest `CLUSTER_ID` first. Expect a full
   identify wave across all shards.
6. Watch the backend scan: module enablement is `O(guilds × modules)` and runs
   on every `clientReady`. At 100k guilds it is tens of seconds (see
   [load-testing.md](../../docs/operations/load-testing.md)).

Moving a single shard between processes is the same operation for the two
processes involved: stop both, move the id in `SHARDS`, start both. Never let
both processes own the same shard id; a second session takes over the first and
causes reconnect churn.

Rules that prevent most incidents:

- `TOTAL_SHARDS` is identical everywhere.
- Every slice is disjoint.
- The union of slices is exactly `0..TOTAL_SHARDS-1`.
- No service is started whose slice is empty at the current `TOTAL_SHARDS`.

---

## 7. What to watch

### Identify and session health

- `GET /gateway/bot` → `session_start_limit.remaining`; alert if it drops
  faster than deployed restarts explain.
- Logs: `Shard error`, `Shard disconnected`, `Shard reconnecting`,
  `Shard resumed` (`src/core/clientEvents.ts`).
- Close codes `4004`, `4008`, `4010`, `4011`, `4013`, `4014` mean configuration
  or budget problems, not transient network faults.
- `/readyz` returns `{"ready":true}` only when `client.isReady()`; per-slice,
  not per-shard.

### Zombie connections

Repeated `shardReconnecting` without `shardResume`, or resets at a fixed
interval, indicate a zombie or an upstream network path that cannot keep the
heartbeat. Check the host's NAT/idle timeouts and packet loss before restarting.

### Latency

- The cluster heartbeat (`lumi:cluster:status:<id>`) records the process-wide
  `client.ws.ping`. `/ping` renders a paged per-shard ping block
  (`src/core/commands.ts`), which is the current way to see an individual
  shard's gateway latency.
- There is no per-shard Prometheus gauge today. If you need a per-shard SLA,
  add a gauge in the shard event handlers (owned by the cluster core) rather
  than deriving it from log lines.
- Prometheus today exposes cache counters/histograms, command counts, RPC HTTP
  counts/durations, economy transactions, and Node process metrics. Guild,
  user, shard, and module gauges described in older docs are **not**
  implemented; do not build alerts on them.

### Scheduler and RPC

- `GET /healthz` (authorized) must report `scheduler: healthy` with `jobs > 0`
  after `clientReady`. The scheduler does not start until guild sync and the
  module-enablement projection finish.
- While a job runs, `scheduler:<clusterId>:<job>` exists in Redis with a TTL.
  A key that outlives its job TTL is a stuck handler.
- Per-cluster RPC health: `RPC_HTTP_PORT` from the ports table. The dashboard
  talks to the single-node `bot` today; with the scale profile, point it at one
  cluster or add a load balancer in front of the RPC ports.

### Cache and database

- `lumi_cache_misses_total{cache="lumi:config"}` and
  `lumi_cache_fill_duration_seconds` show whether config reads are falling
  through to Postgres.
- Watch PostgreSQL `pg_stat_activity` for idle-in-transaction sessions and
  connection saturation. Each process opens its own 10-connection pool, so four
  clusters use up to 40 connections plus the dashboard.
