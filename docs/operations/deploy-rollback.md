---
description: "Run the Lumi deploy and rollback drill: pre-flight evidence, build or pull, migrations, per-slice smoke checks, timed rollback, and the drill log."
---

# Deploy and rollback drill

The deploy and rollback drill produces a known-good build, a known-good previous image, and evidence at
every slice. Run it once per release and once per quarter on a staging host, record the timings, and use
[the sharding runbook](../../agents/workflows/sharding.md) for layouts plus [deployment](./deployment.md)
for Compose details.

## Drill prerequisites

- Shell access to the Docker host and a checkout of this repository. The examples use `/srv/lumi`; use
  your own path.
- A filled `.env` on the host, including `LUMI_TAG`, `BOT_TOKEN`, `RPC_INTERNAL_TOKEN`, and the database
  and Redis passwords.
- Docker with Compose v2, `curl`, and `psql` available through the Postgres container.
- A database backup command you have run before. [Setup](../../SETUP.md#back-up-and-restore) has the
  `pg_dump` and `pg_restore` commands.
- A test guild and a bot token that can run `/ping`, so the smoke check can see shard latency.
- The previous release tag and its image digests recorded somewhere outside this host.

## 0. Pre-flight

Record the current state before changing anything:

```sh
cd /srv/lumi
docker compose ps
docker compose images
grep ^LUMI_TAG .env
docker image inspect "ghcr.io/lumi-devs/lumi-bot:$(grep ^LUMI_TAG .env | cut -d= -f2)" \
  --format '{{index .RepoDigests 0}}'
```

- Current tag: `________________`
- Current bot digest: `________________`
- Current dashboard digest: `________________`
- Database backup: `________________`

Also check disk space, database reachability, and the running bot's liveness:

```sh
df -h /var/lib/docker
docker compose exec -T postgres psql -U lumi -d lumi -c 'SELECT 1'
curl -fsS http://127.0.0.1:9090/healthz
```

For a sharded host, capture the live layout and identify budget:

```sh
docker compose exec -T redis sh -c \
  'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli --scan --pattern "lumi:cluster:status:*"' | sort
curl -fsS -H "Authorization: Bearer $RPC_INTERNAL_TOKEN" \
  http://127.0.0.1:8091/api/v1/status
curl -fsS -H "Authorization: Bot $BOT_TOKEN" \
  https://discord.com/api/v10/gateway/bot
```

## 1. Build and tag

Prefer a CI tag. If you must build on the host:

```sh
TAG="drill-$(date -u +%Y%m%d-%H%M)"
docker build --format docker -t "ghcr.io/lumi-devs/lumi-bot:$TAG" -f Dockerfile .
docker build --format docker \
  -t "ghcr.io/lumi-devs/lumi-dashboard:$TAG" -f apps/dashboard/Dockerfile .
docker image inspect "ghcr.io/lumi-devs/lumi-bot:$TAG" \
  --format '{{index .RepoDigests 0}}'
```

`--format docker` is required so the image `HEALTHCHECK` survives. Pin `LUMI_TAG` in `.env`; never
deploy `latest` and then try to roll back to "the one before".

If the image comes from the registry:

```sh
# .env
LUMI_TAG=v2.1.0
docker compose pull
```

## 2. Migrate

Migrations are versioned and forward-only. Run them from the new image while the old version is still
serving:

```sh
docker compose run --rm migrate
docker compose logs --no-color migrate | tail -20
```

Expected: exit code 0 and `All migrations have been successfully applied`, or
`No pending migrations to apply`. If a migration fails, stop and do not start the new bot. Restore the
pre-flight backup only if the schema was partially changed.

## 3. Deploy

For a single node:

```sh
docker compose up -d
docker compose ps
docker compose logs -f --since 5m bot
```

For a sharded host, roll one cluster at a time, highest `CLUSTER_ID` first:

```sh
docker compose --profile scale stop cluster-4
docker compose --profile scale up -d --no-deps cluster-4
# verify slice 4, then repeat cluster-3, cluster-2, cluster-1
```

`--no-deps` avoids restarting Postgres, Redis, and the migrate service for one replica. Never run
`bot` and `cluster-*` at the same time.

## 4. Per-slice smoke

Run this for every slice, including the single-node `bot`.

| Check           | Command                                                                                                               | Pass condition                                                                                             |
| :-------------- | :-------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------- |
| Liveness        | `curl -fsS http://127.0.0.1:<METRICS_PORT>/healthz`                                                                   | `{"ok":true,"draining":false}`                                                                             |
| Readiness       | `curl -fsS http://127.0.0.1:<METRICS_PORT>/readyz`                                                                    | `{"ok":true}`; `503` only while starting                                                                   |
| RPC health      | `curl -fsS -H "Authorization: Bearer $RPC_INTERNAL_TOKEN" http://127.0.0.1:<RPC_PORT>/healthz`                        | Every reported check (`gateway`, `postgres`, `redis`, `modules`, `cache`, `scheduler`, `audio`) is healthy |
| Status          | `curl -fsS -H "Authorization: Bearer $RPC_INTERNAL_TOKEN" http://127.0.0.1:<RPC_PORT>/api/v1/status`                  | `ready:true`; `clusters` matches the layout                                                                |
| Audio node      | authorized `/healthz` → `checks[].name=="audio"`                                                                      | Healthy with a connected node; `unavailable` until one connects                                            |
| Scheduler       | authorized `/healthz` → `scheduler` details                                                                           | `jobs > 0`; Redis `scheduler:<CLUSTER_ID>:*` keys exist only while jobs run                                |
| Shard readiness | `docker compose exec -T redis sh -c 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli GET lumi:cluster:status:<CLUSTER_ID>'` | `status:"ready"`, `shardIds` equals the assigned slice, `totalShards` is the layout value                  |
| Shard latency   | `/ping` in a guild of each slice                                                                                      | A block per shard, non-zero and stable ping                                                                |
| Gateway budget  | `GET /gateway/bot` with the token                                                                                     | `session_start_limit.remaining` decreased only by the expected identifies                                  |
| Dashboard       | `curl -fsS http://127.0.0.1:4173/healthz`, then log in                                                                | Healthy, guild list loads                                                                                  |
| Logs            | `docker compose logs --since 10m <service>`                                                                           | No `Shard error`, no `4010`/`4011`/`4008`, no unhandled rejections                                         |

Ports per slice:

| Service     | `METRICS_PORT` | `RPC_HTTP_PORT` |
| :---------- | -------------: | --------------: |
| `bot`       |           9090 |            8091 |
| `cluster-1` |           9091 |            8092 |
| `cluster-2` |           9092 |            8093 |
| `cluster-3` |           9093 |            8094 |
| `cluster-4` |           9094 |            8095 |

Record the guild count from `/api/v1/status`. A resumed session returns quickly; a cold start needs the
identify ramp described in [the identify budget](../../agents/workflows/sharding.md#identify-budget).

## 5. Rollback

Trigger rollback when the smoke checklist fails and the cause is the release, not the host. Target:
back on the previous image in under 10 minutes.

1. Freeze writes by stopping the dashboard.
   ```sh
   docker compose stop dashboard
   ```
2. Set `LUMI_TAG` in `.env` to the recorded previous tag. For a locally built image, the tag still
   exists; for a registry tag, run `docker compose pull`.
3. Revert the bot:
   ```sh
   docker compose up -d --no-deps bot
   ```
   On a sharded host, roll the clusters back one at a time:
   ```sh
   docker compose --profile scale stop cluster-4
   docker compose --profile scale up -d --no-deps cluster-4
   ```
4. Revert the dashboard after the bot is healthy:
   ```sh
   docker compose up -d --no-deps dashboard
   ```
5. Re-run the per-slice smoke and record the result.

### Schema rollback

Do not run a down-migration. Migrations are forward-only, and releases are expand/contract: the
previous image must keep working against the new schema. If the upgrade used a destructive migration
that dropped or renamed a column, the only correct rollback is restoring the pre-flight backup and
then starting the previous image. That is why the backup happens in step 0.

### After a failed rollback

- Keep the failed tag's logs: `docker compose logs --no-color > /tmp/failed.log`.
- Do not restart a crash-looping service repeatedly at 100 shards; each restart spends identify
  budget.
- If `session_start_limit.remaining` is low, stop the bot, fix the cause, and wait for Discord's
  window before restarting.

## 6. Drill log

Copy this into the release ticket:

```text
Date:                 __________
Host:                 __________
Previous tag:         __________  digest __________
New tag:              __________  digest __________
Migrate duration:     __________  result __________
Deploy duration:      __________
Smoke per slice:      bot ____  c1 ____  c2 ____  c3 ____  c4 ____
Guild count after:    __________
Identify remaining:   __________
Rollback tested:      yes / no   duration __________
Unexpected events:    __________
```
