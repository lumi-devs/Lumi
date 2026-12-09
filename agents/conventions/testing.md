# Testing

Runner: Vitest via `bun run test` (`vitest run`). Run one file with
`bunx vitest run <path>`.

## Layout

- Package tests next to the package: `packages/<name>/tests/`.
- Cross-cutting tests: `tests/`.
- Use temporary directories for filesystem/downloader tests; remove them in
  `afterAll`.
- Never hit Discord. Never require a real token.

## Cache tests

Use a test-local in-memory fake that implements `CacheRedis` (see
`packages/cache/tests/cache.test.ts`) and a fake `InvalidationPort`. Cover:

- L1 hit and Redis hit
- negative caching overwrites on positive write
- single-flight
- invalidation during a load (no stale write)
- TTL jitter stays within bounds
- LRU eviction
- Date/BigInt round-trip

## DB tests

Repository logic should be testable without a live server. Integration tests are
gated on `TEST_DATABASE_URL`; skip when absent. When present:

1. `bunx prisma migrate deploy` against the test database.
2. Seed only the rows the test owns.
3. Clean up by unique guild IDs.

CI runs the full suite with PostgreSQL 18 and Redis 8 service containers and
sets `DATABASE_URL`, `TEST_DATABASE_URL`, and `TEST_REDIS_URL`, so these suites
execute on every pull request. To reproduce locally:

```sh
export DATABASE_URL=postgresql://lumi:lumi@127.0.0.1:5432/lumi_test
export TEST_DATABASE_URL=$DATABASE_URL
export TEST_REDIS_URL=redis://127.0.0.1:6379/0
bun run db:migrate:deploy
bunx vitest run packages/db/tests tests/unit/scoped-data-db.test.ts
```

Never assert on the global process state; services are constructed per test.

## Coverage

`bun run test:coverage` runs Vitest with the v8 provider and enforces the
thresholds in `vitest.config.ts`. CI runs this in the database job and uploads
`coverage/cobertura-coverage.xml`. Raise the thresholds as coverage grows; do
not lower them to make a change pass.

## Migration verification

The `migration-verify` CI job applies every migration to an empty PostgreSQL
database and then runs `bun run db:migrate:verify`. That command diffs the
migrated database against `packages/db/prisma/schema.prisma` and exits non-zero
when the schema drifts from the migrations. Locally, `task migration:verify`
does the same against the Compose database.

## Load tests

Load tests are manual, not part of `bun run test`. `tests/load/load.ts` drives
HTTP traffic against a running deployment and writes
`load-test-results.json`:

```sh
LOAD_TEST_BASE_URL=http://127.0.0.1:8091 bun run load:test
```

`LOAD_TEST_PATHS`, `LOAD_TEST_DURATION_MS`, `LOAD_TEST_CONCURRENCY`,
`LOAD_TEST_TIMEOUT_MS`, `LOAD_TEST_P95_LIMIT_MS`, and `LOAD_TEST_MAX_ERROR_RATE`
override the defaults. The script exits non-zero when p95 latency or the error
rate exceeds its budget. In CI, run the **Load Test** workflow manually with the
target base URL.

## Module tests

Build fixture roots with `mkdtemp`, write `manifest.json` + entry files, and drive
`ModuleLoader` with a fake `ModuleServices` (a cast stub or
`createMockModuleServices`). Cover:

- dependency ordering
- missing dependency throws
- unsatisfied version range throws
- command and listener ownership, duplicate command collisions, builder mismatches
- disabled module not loaded
- reload unloads listeners/commands first

## Downloader tests

- Installer: use a local directory source in a temp root with a fake module
  loader; never reach the network in unit tests.
- Manifest handling: missing file, invalid JSON, and conflict detection.
- Requirement filtering: non-registry specs are skipped; a live `bun add` check
  is manual or gated.
