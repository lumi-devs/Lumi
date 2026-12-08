# docs-drift — Documentation vs. code drift (lumi-v2 + lumi-addons)

Scope: `AGENTS.md`, `README.md`, `SETUP.md`, `.env.example`, `docs/**`, `agents/**`,
`apps/dashboard/.env.example`, `lumi-addons/{AGENTS,README,CONTRIBUTING}.md`, with
verification reads in `src/`, `packages/`, `modules/`, `apps/dashboard/src/`, `docker-compose.yml`,
`biome.json`, `package.json`, `tsconfig.json`
| Files: 58 markdown + ~22 code | LOC: 15,463 docs + ~900 code

## Summary (max 6 bullets)

- The "machine-oriented" `AGENTS.md` describes two things that do not exist (`src/container.ts`,
  `@lumi/logger`) and gets the package inventory wrong in both directions; agents will act on it.
- The addon-facing compatibility contract (`docs/developers/version-guarantees.md:12`) says
  `ModuleServices` contains `prisma`/`redis`/`logger` — the exact opposite of the untrusted-addon invariant.
- Operator docs have three copy-paste failures: wrong image name, wrong dashboard env names,
  and a migration story (`--profile migrate`) that contradicts `docker-compose.yml`.
- Two canonical cache APIs (`services.cache` vs `services.helpers.cache`) are documented as one;
  first-party modules use one, addons use the other, and Biome's own error message picks the third reading.
- `agents/` is a 12.9k-LOC superseded archive: 6 dead "canonical" links in `00-index.md`,
  6.8k LOC of reference-bot research, 2.4k LOC of stale point-in-time audits.
- `SETUP.md` is followable, but Option A fails at `docker compose pull` if `.env` still has the
  empty `POSTGRES_PASSWORD=` from `.env.example` (compose interpolates `${POSTGRES_PASSWORD:?}` eagerly).

## Drift table (15 worst)

| doc:line | claim | reality | action |
| :--- | :--- | :--- | :--- |
| `AGENTS.md:7` | DI container is `src/container.ts` | no such file; composition root is `main()` in `src/index.ts:49` + `createCoreServices()` in `src/core/services.ts:39` | replace path; also `docs/architecture/overview.md:27` ("`ServiceContainer`") and `agents/00-index.md:31` |
| `AGENTS.md:9` | package `@lumi/logger` exists | `packages/` has 14 dirs, none named logger; `Logger`/`createLogger` live in `packages/foundation/src/index.ts:33` | delete name; also `agents/00-index.md:65` |
| `AGENTS.md:8-12` | 13-package inventory | omits `@lumi/audio` and `@lumi/clustering` (`tsconfig.json:41-42`), includes the phantom logger | drop the hand-written list; generate it or link `packages/*/package.json` |
| `docs/developers/version-guarantees.md:12` | `ModuleServices` = `prisma`, `redis`, `cache`, `permits`, `data`, `logger`, `modules`, `client` | `packages/module-kit/src/types.ts:121-140`: no `prisma`, no `redis`, no `logger` (it is `observability.logger`); adds `config`, `moduleConfig`, `ui`, `scheduler`, `helpers`, `discord`, `paths`, `capabilities`, `modlog`, `rpc`, `invalidation` | rewrite §1 to mirror `types.ts`; state explicitly that `prisma`/`redis` are never exposed |
| `docs/operations/deployment.md:59` | dashboard env: `DISCORD_REDIRECT_URI`, `BOT_RPC_URL` | actual names `DISCORD_OAUTH_REDIRECT_URI` and `RPC_URL` (`apps/dashboard/src/lib/server/env.ts:51,81`) | rename both; setting the documented names leaves the dashboard unconfigured |
| `docs/operations/deployment.md:27,37` | migrations are manual via `docker compose --profile migrate run --rm migrate`; "bot never runs prisma migrate automatically" | compose has no `profiles:`; `bot` has `depends_on: migrate: service_completed_successfully` (`docker-compose.yml:91,139-140`), i.e. migrations *do* run automatically, as `SETUP.md:31,56` says | keep one story; delete the profile command and the "never automatically" note |
| `docs/developers/permits-and-rpc.md:37` | `PUT /api/v1/guilds/:guildId/modules/:module` toggles a module | server matches `POST /api/v1/guilds/:id/modules/:name/state` (`src/core/rpc/guilds.ts:93-104`); dashboard calls the `/state` path (`apps/dashboard/src/lib/server/rpc.ts:314`) | correct method + path in the table |
| `docs/developers/permits-and-rpc.md:20` | RPC lives in `src/core/rpc.ts`, `rpcRouter.ts`, `rpcRoutes.ts` | `src/core/rpcRoutes.ts` does not exist; handlers are `src/core/rpc/{addons,guilds,shared}.ts` | fix path list |
| `SETUP.md:19` | images are `ghcr.io/lumi-devs/lumi` | compose pulls `ghcr.io/lumi-devs/lumi-bot` (`docker-compose.yml:2`); same error in `agents/workflows/operations.md:56` | rename to `lumi-bot` |
| `SETUP.md:174` | "See `.env.example` for all optional keys" | `.env.example` omits real knobs read by code: `RPC_HTTP_HOST`, `RPC_HTTP_PORT`, `METRICS_ENABLED`, `METRICS_HOST`, `LEAN_MEMORY`, `MAX_CONCURRENCY`, `TOTAL_SHARDS`/`SHARD_COUNT`/`SHARDS_PER_CLUSTER`, `REDIS_HOST`/`PORT`/`DB` | add a "Runtime" block or point at `agents/workflows/operations.md` |
| `AGENTS.md:53-61` | module cache API is `services.cache` | 0 uses of `services.cache` in `modules/`; 32 uses of `services.helpers.cache` (e.g. `modules/community/tickets/sessions.ts:46`); only addons use `services.cache` (`lumi-addons/booster-roles/data.ts:50`); `biome.json:55` tells modules to use `helpers.cache` | declare `helpers.cache` canonical for first-party modules, addons keep `services.cache`, and say so in both docs |
| `docs/architecture/overview.md:29,39` | SDK exposes `tryWithLock`; there are 25 first-party modules | no `tryWithLock` in `packages/` (actual: `withKeyLock`/`tryKeyLock`/`withTryKeyLock`); 26 `manifest.json` files exist | fix symbol; replace the hard-coded count with "26" or drop the number |
| `agents/00-index.md:26-28,91,99,101` | links to `MASTER-CARTOGRAPHY-v2.md`, `pristine-architecture.md`, `ARCHITECTURE-SPEC-v2.md`, `backwards-compat-and-shims-purge.md`, `comparative-bot-architecture.md`, `reference-bots-clone-blueprint.md` | none of these files exist | delete the rows (and the "canonical" wording); also `agents/workflows/{addon,module}-dev-guide.md:91/435` link `./services.md` from the wrong directory, and `agents/research/reference-bots-deep-dive.md` links a missing file |
| `agents/architecture/services.md:18-24` | `ModuleServices` = `client, permits, config, moduleConfig, ui, scheduler, observability, modules, helpers, discord, moduleName`; "helpers ... and `cache`" | `types.ts:121-140` also has optional `data`, `cache`, `invalidation`, `paths`, `capabilities`, `modlog`, `rpc`; `cache` is top-level, not under `helpers` | mirror `types.ts` or link to it instead of enumerating |
| `apps/dashboard/.env.example:44-45` | `LUMI_MODULES_DIR`, `LUMI_DATA_DIR` configure dashboard paths | neither string is read anywhere in the repo (only occurrence is this file) | delete both lines |
| `agents/architecture/architecture.md:124` | multi-process cluster is "Planned" | `src/cluster.ts` + `@lumi/clustering` are implemented and wired to `bun run cluster` / `dev:cluster`; `README.md:5`/`SETUP.md:3` still say "single Bun process" unconditionally | document clustering as implemented-but-optional (and list `@lumi/clustering` in the package table) |

## Findings

### F1 — Delete the phantom DI container from every entry point
- Severity: high
- Category: docs
- Where: `AGENTS.md:7`, `docs/architecture/overview.md:27`, `agents/00-index.md:31`
- Problem: The three documents an agent reads first tell it the composition root is `src/container.ts`
  (`ServiceContainer`). No such file or class exists; the root is `main()` in `src/index.ts:49`
  calling `createCoreServices()` (`src/core/services.ts:39`) and `servicesForModule()`
  (`src/core/modules.ts:397`). `agents/audits/scout-existing-agents.md:146,264` repeats the fiction.
- Fix: Delete the `src/container.ts` phrase and the `ServiceContainer` table cell. Say
  "composition root: `main()` in `src/index.ts`; service construction: `src/core/services.ts`;
  module projection: `servicesForModule()`".
- Effort: S
- Confidence: high
- Dedupe-key: `phantom-container-doc`

### F2 — Remove `@lumi/logger` from the package map and index
- Severity: high
- Category: docs
- Where: `AGENTS.md:9`, `agents/00-index.md:65`
- Problem: `packages/logger` does not exist and has no tsconfig path; structured logging is
  `createLogger`/`logger` in `@lumi/foundation` (`packages/foundation/src/index.ts:33,46`).
  An agent told to import `@lumi/logger` gets an unresolved module on the first attempt.
- Fix: Replace with "`@lumi/foundation` (`Logger`, `createLogger`)". Delete the index row claim
  "structured logging (`@lumi/logger`)".
- Effort: S
- Confidence: high
- Dedupe-key: `phantom-logger-pkg`

### F3 — Fix the addon-facing `ModuleServices` contract (security-relevant)
- Severity: high
- Category: docs
- Where: `docs/developers/version-guarantees.md:12`
- Problem: The document that promises what addons may rely on lists `prisma`, `redis`, and `logger`
  as `ModuleServices` members. `packages/module-kit/src/types.ts:121-140` exposes none of them
  (logger is nested at `observability.logger`), and `AGENTS.md:35`/`biome.json:55` forbid addons from
  touching Prisma/Redis. As written, the guarantee authorises exactly what the sandbox bans.
- Fix: Replace the parenthetical with the real field list, or say "the `ModuleServices` interface in
  `packages/module-kit/src/types.ts`" and add one line: "`prisma`, `redis`, and raw loggers are never
  exposed to modules or addons."
- Effort: S
- Confidence: high
- Dedupe-key: `version-guarantee-services-shape`

### F4 — Correct the dashboard env names in the deployment guide
- Severity: high
- Category: docs
- Where: `docs/operations/deployment.md:59`
- Problem: `DISCORD_REDIRECT_URI` and `BOT_RPC_URL` are not read; the code reads
  `DISCORD_OAUTH_REDIRECT_URI` and `RPC_URL` (`apps/dashboard/src/lib/server/env.ts:51,81`,
  `apps/dashboard/.env.example:9,44`). Following the guide yields an OAuth redirect mismatch and an
  unset RPC URL.
- Fix: Rename both identifiers; add "copy `apps/dashboard/.env.example`" as the source of truth.
- Effort: S
- Confidence: high
- Dedupe-key: `dashboard-env-names-doc`

### F5 — Reconcile the migration story (auto vs. manual)
- Severity: medium
- Category: docs
- Where: `docs/operations/deployment.md:27,37`; contradicted by `SETUP.md:31,56`; code at
  `docker-compose.yml:91,101-141`
- Problem: Compose has no `profiles:` whatsoever, so `docker compose --profile migrate run --rm migrate`
  invents a flag; and `bot` declares `depends_on: migrate: condition: service_completed_successfully`,
  so migrations *are* automatic. The same page says both "run migrations before starting" and
  "bot never runs migrations automatically".
- Fix: Keep the automatic path (`docker compose up -d` ⇒ migrate service runs first) as the single
  truth, delete `--profile migrate` and the "never automatically" note. If manual control is wanted,
  delete the `depends_on` instead — pick one.
- Effort: S
- Confidence: high
- Dedupe-key: `compose-migrate-story`

### F6 — Fix the RPC contract table (wrong verb, wrong path, phantom file)
- Severity: medium
- Category: docs
- Where: `docs/developers/permits-and-rpc.md:20,37`
- Problem: The toggle endpoint is documented as `PUT .../modules/:module`; the handler only matches
  `POST .../modules/:module/state` (`src/core/rpc/guilds.ts:93-104`) and the dashboard sends that path
  (`apps/dashboard/src/lib/server/rpc.ts:314`). The page also cites `src/core/rpcRoutes.ts`, which
  does not exist (`src/core/rpc/` has `addons.ts`, `guilds.ts`, `shared.ts`). Separately, the table
  omits that `backups/:id/{preview,restore}` are module-registered and vanish when
  `security/backups` is disabled (`modules/security/backups/index.ts:575-583`).
- Fix: Correct the row; add a "module-provided routes" note for backups and audio control.
- Effort: S
- Confidence: high
- Dedupe-key: `rpc-contract-table-wrong`

### F7 — Pick one cache API and document the split honestly
- Severity: medium
- Category: coherence
- Where: `AGENTS.md:53-61`, `docs/developers/module-kit.md:96,130-133`,
  `lumi-addons/AGENTS.md:120-124`; code: `packages/module-kit/src/types.ts:131-138`
- Problem: Three stories coexist. `AGENTS.md`/module-kit docs present `services.cache`
  (`NamespacedCache`) as *the* module cache API; first-party modules never use it (0 hits) and use
  `services.helpers.cache` (`CacheFacade`, 32 hits, e.g. `modules/community/tickets/sessions.ts:46`),
  while `biome.json:55` says `@lumi/cache` importers should use `helpers.cache`; addons
  (`lumi-addons/booster-roles/data.ts:50`) and the 18 `readTypedConfig` calls use `services.cache`.
- Fix: Declare `services.helpers.cache` canonical for `modules/**`; keep `services.cache` as the
  narrow addon-facing namespaced cache and say exactly that in both AGENTS files and module-kit.md.
  Do not leave agents guessing which one is blessed.
- Effort: M
- Confidence: high
- Dedupe-key: `services-cache-vs-helpers-cache`

### F8 — Stop hand-maintaining inventories in prose
- Severity: medium
- Category: bloat
- Where: `AGENTS.md:8-12`, `docs/architecture/overview.md:27-39`
- Problem: The package list is wrong in both directions (missing `@lumi/audio`, `@lumi/clustering`;
  extra `@lumi/logger`), the SDK list names a symbol that does not exist (`tryWithLock`), and the
  module count says 25 while 26 manifests exist. These lists have already drifted within one release.
- Fix: Replace with a one-line rule ("packages are `packages/*/package.json`; `tsconfig.json:25-43`
  is the alias source of truth") and drop the counts. Keep the architecture table to rows that
  explain ownership, not exhaustive membership.
- Effort: S
- Confidence: high
- Dedupe-key: `doc-inventory-drift`

### F9 — Fix the GHCR image name
- Severity: medium
- Category: docs
- Where: `SETUP.md:19`, `agents/workflows/operations.md:56`
- Problem: `ghcr.io/lumi-devs/lumi` is not the published name; compose uses
  `ghcr.io/lumi-devs/lumi-bot` (`docker-compose.yml:2`). Anyone pinning the documented name by hand
  gets a pull failure.
- Fix: Rename to `lumi-bot` (and keep `lumi-dashboard`).
- Effort: S
- Confidence: high
- Dedupe-key: `ghcr-image-name-drift`

### F10 — Make `.env.example` actually complete (or stop claiming it is)
- Severity: medium
- Category: docs
- Where: `SETUP.md:174`; `.env.example:1-54`
- Problem: The file omits variables the bot reads today: `RPC_HTTP_HOST`/`RPC_HTTP_PORT`
  (`src/index.ts:259`), `METRICS_ENABLED`/`METRICS_HOST` (`src/index.ts:298`,
  `packages/observability/src/server.ts:24`), `LEAN_MEMORY` (`src/index.ts:92`),
  `MAX_CONCURRENCY` (`src/cluster.ts:334`), `TOTAL_SHARDS`/`SHARD_COUNT`/`SHARDS_PER_CLUSTER`
  (`src/index.ts:55-63`), `REDIS_HOST`/`PORT`/`DB` (used by dashboard and compose).
  Meanwhile it is the only place operators are pointed to.
- Fix: Add a commented "Runtime / clustering / metrics" block with defaults, or change SETUP.md to
  point at `agents/workflows/operations.md` and add these vars there.
- Effort: S
- Confidence: high
- Dedupe-key: `env-example-incomplete`

### F11 — Repair or delete `agents/00-index.md`'s dead canon
- Severity: medium
- Category: bloat
- Where: `agents/00-index.md:26,27,28,91,99,101`;
  `agents/workflows/addon-dev-guide.md:91`, `agents/workflows/module-dev-guide.md:435`;
  `agents/research/reference-bots-deep-dive.md` (link to `./comparative-bot-architecture.md`)
- Problem: Six rows advertise "canonical" architecture documents that do not exist, two workflow
  guides link `./services.md` from `agents/workflows/` (real file is `agents/architecture/services.md`),
  and one research doc links a missing sibling. An agent following the index 404s immediately.
- Fix: Delete the six rows; change the two workflow links to `../architecture/services.md`; fix the
  research link or delete the doc. Verified with a link checker over every relative link in `docs/` +
  `agents/` — these are the only broken ones.
- Effort: S
- Confidence: high
- Dedupe-key: `agents-index-deadlinks`

### F12 — Delete two dead dashboard env keys
- Severity: low
- Category: docs
- Where: `apps/dashboard/.env.example:44-45`
- Problem: `LUMI_MODULES_DIR` and `LUMI_DATA_DIR` appear nowhere else in the repository; the
  dashboard resolves paths from the working directory (`apps/dashboard/src/lib/server/env.ts` has no
  such fields).
- Fix: Delete the two lines and the "Optional path overrides" comment.
- Effort: S
- Confidence: high
- Dedupe-key: `dashboard-dead-env-vars`

## Deletion candidates (table)

| path | reason | risk |
| :--- | :--- | :--- |
| `agents/research/**` (8 files, 6,782 LOC) | Reference-bot deep dives already summarised in `docs/architecture/reference-bots-map.md`; contain the stale "canonical" names `00-index.md` links to | none — not referenced by code or CI |
| `agents/audits/**` (6 files, 2,380 LOC) | Point-in-time scout reports, superseded by `.planning/audit-2026-12/`; several assert the nonexistent `src/container.ts` | none; historical value only |
| `.planning/codebase/**` (7 files) | Regenerable snapshot that duplicates `agents/architecture/*`; `last_mapped_commit` is already 2 commits behind | none if `.planning/` is kept local |
| `packages/module-kit` `readTypedConfig`/`invalidateTypedConfig` (`packages/module-kit/src/helpers.ts:74-119`) | Zero consumers in `src/` and `modules/`; only addons (18) and tests. If `helpers.cache` becomes canonical, this helper has no host-side user | medium — 18 addon call sites; delete only if addons move to `moduleConfig` |
| `apps/dashboard/.env.example:44-45` | Dead knobs | none |

## Do-not-touch

- `package.json` scripts are **not** broken: `cluster`→`src/cluster.ts`, `db:generate`→`prisma generate
  && scripts/sync-prisma.ts`, `addon:*`→`scripts/{create,link,validate}-addon.ts` all exist, and
  `link-addon.ts` really implements `unlink` (`scripts/link-addon.ts:131-144`). `setup` flags
  (`--start-deps`, `--no-docker`, `--skip-*`, `--yes`, `--token`, `--owners`, `--database-url`,
  `--redis-url`) are all parsed (`scripts/setup/shared.ts:70-111`).
- `lumi-addons/{AGENTS,README,CONTRIBUTING}.md` match reality: 11 addons = 11 manifests, no
  `@lumi-devs/*`, `@lumi/db`, Prisma or ioredis imports, `.lumi -> ../lumi-v2` matches
  `scripts/setup.sh`. (An older checkout at `/home/rebiz/opt/lumi-addons` still has those violations —
  it is not the audited repo, do not copy fixes from it.)
- `tests/`, `docs/developers/*` (except the three cited rows) and `agents/conventions/testing.md`
  agree with `vitest.config.ts` and the real test layout.
- `agents/domains/ui.md` bans embeds correctly; only its one-line description in `00-index.md`
  ("embed layout, field limits") is stale.
- `.env.example` comments for audio (`LUMI_MUSIC_ENABLED`, `AUDIO_ENGINE`, `LAVALINK_*`,
  `AUDIO_NODES`, `NODELINK_CLUSTER`, `CONFESSIONS_PEPPER → BOT_TOKEN`) are all backed by
  `packages/audio/src/env.ts` and `lumi-addons/confessions/data.ts:110`.

## Long tail

- `AGENTS.md:39` — gates are actually implemented in `src/core/commandGuards.ts` (310 LOC), merely
  *called* from `dispatch.ts`/`prefix.ts`; agents adding a gate to dispatch/prefix will miss the
  helper. Add the file to the sentence.
- `AGENTS.md:82` — `readTypedConfig` is documented as first-party module API with zero first-party
  consumers; mark it addon-only or delete.
- `AGENTS.md:103` — `bun run test` shells into `apps/dashboard` for `svelte-kit sync` before vitest
  (`package.json:16`); the docs never mention this coupling, so `bunx vitest run` on a fresh clone can
  fail on generated types.
- `agents/architecture/services.md:18-24` — omits `data`, `cache`, `invalidation`, `paths`,
  `capabilities`, `modlog`, `rpc` and wrongly nests `cache` under `helpers` (see table row 14).
- `agents/architecture/architecture.md:124` & `README.md:5`/`SETUP.md:3` — clustering is shipped,
  not "Planned"; see table row 15.
- `agents/domains/role-automation.md` — describes "sticky roles"; zero `sticky` hits under `modules/`.
  Either implement or delete the section.
- `docs/README.md:29` — the index is 29 lines and omits `agents/domains/*`, `agents/workflows/*`
  and the audit trail; if `agents/` is trimmed the index needs the same trim.

## Recommended doc tree (no overlap)

Surviving chain, one home per fact:

1. `AGENTS.md` — rules and verification commands only, ≤120 lines, **no inventories** (point at
   `packages/*`, `tsconfig.json`, `src/core/contracts.ts`).
2. `agents/architecture/` — internal contracts (services projection, module runtime, cache, RPC, DB).
   This is the only place `ModuleServices` is enumerated; `docs/developers/module-kit.md` links here
   instead of re-listing fields.
3. `docs/` — the only public tree: `operations/` for operators, `developers/` for module/addon authors.
   Keep `SETUP.md`/`README.md` as the entry points that point into it.
4. `.planning/` — ephemeral plans/audits, **gitignored** (it is currently committed) so stale
   snapshots cannot masquerade as documentation.

Delete to remove overlap: `agents/research/**`, `agents/audits/**`, `.planning/codebase/**`.
Fold `agents/domains/*` into `docs/` (or delete stale ones); delete the six phantom rows in
`agents/00-index.md` and keep the index as a pure navigation table over the four trees above.
