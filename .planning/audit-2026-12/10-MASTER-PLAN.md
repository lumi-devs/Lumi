# Master Plan — Lumi v2 debloat & coherence (Dec 2026)

Arbitrated across `s1-core` (71 items), `s2-modules` (52), `s3-dash-addons-a` (41), `s4-addons-b` (34) and
`findings/zz-orchestrator-cross-cutting`. Measured 8 Dec 2026, `v2/develop` @ `e91acf18`.

Baseline **90,421 LOC** in the bot repo (`src` 12,858 · `packages` 21,627 · `modules` 41,455 · `apps/dashboard` 14,481)
plus **23,026 LOC** in the separate `lumi-devs/lumi-addons` repo, which the downloader clones to `data/repos/lumi-addons`
and installs to `data/addons/`. 110 test files exist on disk; **102 are collectable** (8 are foreign checkouts).

Every canonical id from the four ledgers appears in §3 or is named in §8 (rejected, merged, or do-not-touch).
Appendix A is the id→phase index; Appendix B is the merged-id map.

Owner rules applied to every row: **zero backwards compatibility** (the old path is deleted and every caller updated in
the same phase — no shim, alias, dual-read or `apiVersion: 2`); `GuildModule` is the only enablement truth; Components V2
only; packages split along honest boundaries; net LOC negative, deletions fund additions.

## 0. Verdict

1. **Nothing is verified.** `tsconfig.json` has no `include` (local `tsc` reads 103 gitignored `data/addons` files; CI reads
   none), `biome check src/ packages/` narrows `files.includes` so `modules/**` (41,455 LOC), `scripts/`, `tests/` and
   `apps/dashboard` escape linting, 8 of 110 test files are uncollectable, and every `packages/*/package.json` advertises a
   `dist/` no build produces. Phase 0 is the only thing that makes the rest of this plan testable.
2. **Enablement is dual-tracked and fails open.** 12 manifests declare `configFields.key === "enabled"`; the panel writes
   `GuildModule`; `isEnabled` is a negative cache seeded *after* `host.load()`. A disabled security module can run for the
   whole process lifetime, and a panel-enabled one can do nothing.
3. **One security question, four answers.** `hasPermitAccess` exists in four files with three semantics; five of eleven call
   sites let any `ManageGuild` holder through `enforcePermits: true`.
4. **The addon boundary is decorative.** `services.helpers` is all 13 Prisma repos handed to untrusted code (**315 refs /
   71 files**), the import ban is Biome-only, and the `sandbox` doc claims isolation that does not exist.
5. **Four features are dead rather than weak:** the ticket panel (customId/router mismatch), `/history` (never written),
   panic (no reader of its lock key), promoter custom-status (`GuildPresences` never requested).
6. **The cluster layer is wrong three ways:** a global scheduler lock over a shard-partial `client.guilds.cache`, a hand-rolled
   orchestrator duplicating `ShardingManager`, and shutdown handlers registered after boot.
7. **`module_data` writes throw silently** (FK to `guilds(id)` with `guild_id = 'global'`, swallowed by `catch {}`), so every
   user/global-scoped read is a permanent miss and audio session restore never works.
8. **Packages lie about their boundaries:** `@lumi/db` is a 5,165-LOC god-package, `@lumi/foundation` duplicates half of
   `module-kit`, `@lumi/audio` has one consumer, and `module-kit/src/lock.ts` has zero consumers and a correctness bug.
9. **The dashboard is a second writer** of bot-owned tables and JSON (≈2,400 LOC) with a public unauthenticated
   `/verify/[token]` route that grants roles using the bot token.
10. **The addons repo is a fifth of the surface and in none of this repo's checks.** Its two load-bearing behaviours
    (role-grant reconciliation, per-guild GDPR erasure) exist in three divergent copies each.

## 1. Verified severe defects (cross-area, ordered by blast radius)

| id | defect | file:line | proof | blast radius |
|---|---|---|---|---|
| `enablement-fail-open` | `isEnabled = !guildsDisabled.has()`; the set is seeded after load | `module-runtime/src/loader.ts:627-635`; `src/core/clientEvents.ts:176-181` | unknown guild ⇒ `true`; the sweep is `catch`-logged | all guilds; security modules run while disabled |
| `permit-eval-divergent` | four evaluators, three semantics | `module-kit/src/helpers.ts:121-183`; `src/core/access.ts:26-80`; `modules/shared/{security.ts:118-150,roles.ts:140-155}` | kit uses `managerBypass: !enforcePermits`; `@everyone` is stripped only in core | 11 call sites; tickets/stats/nick/role-menus bypassable |
| `helpers-untrusted` | 13 Prisma repos on `ModuleServices` | `module-kit/src/types.ts:131` | 315 refs / 71 files; addon `data.ts` calls them | addons can `economy.debit`, `moderation.anonymiseUser` |
| `verify-unauth-grant` | public route grants a role with the bot token | `apps/dashboard/src/routes/verify/[token]/+page.server.ts:39-53,236-268` | the PUT succeeds for `mode:"everyone"`; no modlog | any unauthenticated visitor |
| `module-data-fk` | `guild_id='global'` violates the FK | `module-kit/src/data.ts:365,371`; `20261111120000_module_data/migration.sql:22` | 23503 swallowed by `catch {}` | all user/global data, incl. audio session restore |
| `ticket-panel-inert` | customId order ≠ router order | `tickets/{constants.ts:15,panel.ts:56,72,interactions.ts:792}` | never acked ⇒ "This interaction failed" | the whole ticket-open product |
| `scheduler-cluster-lock` | global job name and lock over a shard-partial cache | `src/core/modules.ts:911`; `packages/scheduler/src/index.ts:113` | every task runs at 1/N cadence | 9 first-party tasks + all addon tasks |
| `permits-no-guild-scope` | mutators take a bare `permitId` | `permits/src/repository.ts:91-300` | `nodes:["*"]` persists unscoped | the first dashboard write route becomes a cross-tenant write |
| `permits-whitelist-escalation` | only `*` is owner-gated | `admin/commands/permit/create.ts:42-80`; `panel/permit/editDialog.ts:140-170` | `security.*` is grantable by `ManageGuild` | self-granted antinuke invisibility |
| `addon-import-ban-cosmetic` | deny-list only; the addon tsconfig path-maps the banned packages | `downloader/src/validate.ts:34-52`; `lumi-addons/tsconfig.json:29-38` | `fs`/`net`/`fetch`/`process` all allowed | 217 MB of local state exfiltratable |
| `cache-breaker-swallows` | `execute()` eats Redis errors | `cache/src/cache.ts:131-176,775-792` | `delete` no-ops while `set` still writes L1 | 30 s cross-replica divergence for config and blacklist |
| `music-quadruple-gate` | four gates on one module | `src/index.ts:358-360`; `audio/index.ts:34-39`; `audio/listeners.ts:36`; `packages/audio/src/env.ts:36-44` | shows enabled, does nothing | audio UX |
| `customid-unbounded` | `lumi:modfield:…` ≈143 chars | `panel/moduleSettings.ts:207-389`; `panel/addonViews.ts:381` | Discord rejects the whole message | that module's settings page and the addon browser cannot render |
| `command-collision-silent` | `ModuleRegistry.add` returns `false` and logs a warning | `src/core/modules.ts:941-947` | `/work` is dropped by load order | every module/addon name pair |
| `moduleData-list-capped` | `list()` caps at 1,000 with no cursor | `db/src/helpers/moduleData.ts:34,847-893` | silent truncation | four addons, incl. the status election |
| `audio-volume-cosmetic` | `setGlobalVolume()` is called nowhere | `audio/src/queue.ts:128`; `audio/player.ts:371-376` | the dashboard slider is a no-op | all audio volume surfaces |
| `silent-load-failure` | `loadSingleModule → null`, ignored by `loadAll` | `module-runtime/src/loader.ts:504-512,537-560` | `main()` prints "ready" | arbitrary modules missing at runtime |
| `economy-shop-faucet` | `/gameshop use` credits `randomInt(20..120)` regardless of price | `economy-games/commands/shop.ts:361-386` | independent of price | unbounded mint on any item ≤120 |
| `gdpr-global-delete` | a per-guild hook calls `deleteForUser` | `activity-roles/index.ts:36-43`; `booster-roles/index.ts:86`; `dragme/index.ts:52` | wipes the ledger in every guild | roles become unrevokable guild-wide |

## 2. Target architecture

```
BEFORE  113,447 total  (bot 90,421 + addons 23,026)      AFTER  ~90,200 total  (bot ~71,700 + addons ~18,500)

bot repo:
src 12,858   index.ts 402 main() + cluster.ts 330   →  index.ts ~30 + bootstrap/{client,services,registries,start,stop}
             core/modules.ts 1,018                  →  core/modules/{registry,lifecycle,components,capabilities,modlog}
             admin/panel (router+view+policy)       →  admin/panel (router) + admin/routes/* (RPC, module: null)
packages 21,627                                      →  ~16,800
  foundation 518                                  →  DELETED (logger→observability, rest→module-kit)
  audio 1,116                                     →  modules/community/audio/lib/
  clustering 973                                  →  DELETED (ShardingManager, or SHARDS= replicas)
  db 5,165 god                                    →  @lumi/db{client,context} + /tickets /economy /moderation
                                                     /roles /community /analytics   (subpaths, src-only)
  module-kit 3,488                                →  module-contracts (types, 0 deps) + module-kit (runtime)
  cache 1,562                                     →  cache ~750 (types·keyspace·l1·flight·core·view·codec)
  permits 2,538                                   →  permits ~2,000 (+access.ts, −transfer/audit)
  NEW                                             →  @lumi/addon-kit (addons only), packages/transcripts
modules 41,455                                      →  ~32,400
  economy owns the ledger, the shop and capability "economy"
  tempvc absorbs multi-lounge as mode:"overflow";  booster-roles is promoted from the addon repo
  nick + afk → utility/identity;  reminders → scheduling/reminders
  all four dead admin.ts files deleted (tempvc, role-menus, autorole, voiceroles)
apps/dashboard 14,481                               →  ~11,000
addons (separate repo) 23,026                       →  ~18,500  (same release train, apiVersion 3 only)
```

Import allowlist, enforced by `scripts/gates/imports.ts` rather than by convention:

| importer | may import |
|---|---|
| `src/**` | anything internal |
| `modules/**` | `module-contracts`, `module-kit`, `permits`, `ui`, `scheduler`, `cron`, `observability` |
| `lumi-addons/**` | `addon-kit`, `ui`, plus the node-builtin allowlist (`crypto,path,util,buffer,events,stream,url,assert`) |
| `apps/dashboard/**` | `module-contracts`, `ui` (types only) |
| anyone outside `src/` | **never** `@lumi/db`, `@lumi/cache`, `@lumi/redis` |

### 2.1 Wire format — `defineModule` after the refactor

```ts
// @lumi/module-contracts — types only, zero runtime deps
export interface ModuleDefinition {
  readonly manifest: ModuleManifest;                    // v3, single source of truth
  readonly commands?: readonly CommandDefinition[];
  readonly components?: readonly ComponentHandlerDefinition[];
  readonly listeners?: readonly ListenerDefinition[];
  readonly tasks?: readonly TaskDefinition[];
  readonly rpcRoutes?: readonly ModuleRpcRoute[];
  readonly provides?: readonly CapabilityProvision[];   // { name, version, api(services) }
  readonly configSchema?: ZodType;                      // required iff manifest.configFields.length > 0
  readonly onLoad?: (s: ModuleServices) => Promise<void>;
  readonly onUnload?: (s: ModuleServices) => Promise<void>;
  readonly onGuildDisable?: (s: ModuleServices, guildId: string) => Promise<void>;   // NEW
  readonly onGuildDelete?: (s: ModuleServices, guildId: string) => Promise<void>;    // NEW
  readonly dataLifecycle?: ModuleDataLifecycle;
}

// @lumi/module-kit — validates and deep-freezes; never an identity function
export function defineModule<const D extends ModuleDefinition>(def: D): D;
```

`defineModule` throws on: manifest name ≠ directory name; a `configFields.key` absent from `configSchema`; a
`permitNodes` entry absent from the registry; a duplicate command name or alias within the module; an unparsable cron;
any `admin:` field (the type is deleted); a `db` domain not declared in `manifest.db`. `ModuleServices` is
`{ client, logger, data, config, capabilities, modlog, rpc, permits, scheduler, ui, health, moduleName, db? }` where
`db` exists only for first-party modules and is typed to the declared domains. Task contract: iterate only your own
shard set (P2).

### 2.2 Wire format — `manifest.json` for `apiVersion: 3`

```jsonc
{
  "apiVersion": 3,                    // literal(3); no v2 branch anywhere
  "name": "example",                  // = directory name, ^[a-z][a-z0-9-]{0,63}$
  "displayName": "Example",           // 1..50, required
  "emoji": "✨",                       // 1..10, required
  "category": "Utility",              // required; one of the 7 fixed values
  "description": "One sentence.",     // 1..200, required
  "version": "3.0.0",                 // exact semver, must be 3.x
  "entry": "index.ts",                // relative, no "..", must exist
  "configKey": "example-config",      // required (every addon already has one)
  "minBotVersion": "2.0.0",           // required (all 11 currently omit it)
  "endUserDataStatement": "…",      // ≤1000; required iff dataLifecycle exists
  "configFields": [                   // required, may be []
    { "key": "logChannelId", "label": "Log channel", "type": "channel",
      "feature": "logging", "default": null, "channelTypes": [0,5], "required": false }
  ],
  "permitNodes": ["tickets.manage"],  // optional; collected and validated at load
  "dependencies": { "economy": ">=3.0.0" },
  "db": ["economy"]                   // first-party only; the addon validator rejects it
}
// deleted: requirements[], conflicts[], capabilities[], configFields key==="enabled"
```

`apiVersion: 3` reports exactly this addon service surface: `{ moduleName, data (guild/custom only), config,
capabilities{get,has}, modlog, ui, client, logger, scheduler, health }`. There is **no** `db`, `helpers`, `cache`,
`redis` or `rpc`; an addon that needs one is promoted to first-party (precedent: `booster-roles`).

## 3. Phases

Each phase ends green under the fixed triple. "Triple green" below means exactly:

```sh
nix develop --command bun run typecheck      # tsc -p . --noEmit && bun run dashboard:typecheck
nix develop --command bunx biome check .     # whole repo, not `src/ packages/`
nix develop --command bun run test           # vitest run, every collectable file
nix develop --command bun run ci             # all three + scripts/gates/* (added in P0)
```

A phase never leaves a failing test for the next one.

### Phase 0 — Checks & gates: make the tooling see the code

**Goal / why now:** One deterministic gate. Today `modules/**` (41,455 LOC), `scripts/`, `tests/`, `apps/dashboard` and the addon repo are invisible to some or all checks, and two `package.json` surfaces point at a `dist/` no build produces. Nothing later can be trusted until this lands.

**Dependencies:** None — this is the prerequisite.

**LOC delta:** **+136** (gross deletions −64, additions +200).

| id | change | files / globs | ΔLOC | risk |
|---|---|---|---|---|
| `tsconfig-include` | explicit `include` (src, modules, packages, scripts, tests, apps/dashboard/src) and `exclude` (node_modules, dist, build, data); a package's public surface is typechecked for the first time | tsconfig.json | +20 | M |
| `addons-tsconfig` | delete all 8 banned-package path-maps so a banned addon import fails typecheck, not just Biome | lumi-addons/tsconfig.json:29-38 | −10 | S |
| `biome-includes` | `files.includes` covers the whole bot repo (`src`, `modules`, `packages`, `scripts`, `tests`, `apps/dashboard/src`, `*.svelte`); `data/addons` is excluded and asserted by a gate; the addon repo keeps its own `biome.json` and the CI job runs `cd ../lumi-addons && bunx biome lint .` | biome.json, lumi-addons/biome.json, .github/workflows | 0 | M |
| `vitest-scope` | exclude `.lumi-audio/**` and `data/repos/**`; delete the 6 nodelink + 2 `data/repos` test files; add coverage thresholds (permits 85, db 60, global 55) and a collected-count assertion | vitest.config.ts | +15 | S |
| `ci-script` | `typecheck` = `tsc -p . --noEmit && bun run dashboard:typecheck`; `ci` = typecheck + `biome check .` + `vitest run` + gates | package.json | +10 | S |
| `gates` | `scripts/gates/`: imports.ts, permit-nodes.ts, no-enabled-key.ts, no-embed-builder.ts, migrations.ts, loc.ts | scripts/gates/* | +90 | M |
| `componentsv2-unenforced` | `EmbedBuilder`/`embeds:`/`content:` fail both gates, not just discipline; the scaffolder stops teaching the pattern | biome.json, scripts/validate.ts, scripts/create.ts | 0 | S |
| `health-monitor` | `healthMonitor` for modules/gateway/cache/scheduler + `/health` output | src/core/services.ts, src/core/health.ts | +45 | S |
| `drift-fix` | fix everything the widened gate surfaces (expected: `modules/**` drift, noExplicitAny, missing `IsComponentsV2`) | modules/**, apps/dashboard/src/** | +10 | H |
| `lumiaudio-delete` | delete the 217 MB `.lumi-audio/` checkout (6 foreign test files live there) and `scripts/sync-prisma.ts` | repo root | −26 | none |
| `agents4-rewrite` | `AGENTS.md` §4 becomes the fixed triple; correct the `src/container.ts` fiction in docs and index | AGENTS.md, docs/architecture/overview.md, agents/00-index.md | −4 | none |
| `str-dash-dep-hygiene` | declare `@lumi/module-contracts`, drop `@lumi/module-kit`, `dotenv`→dep, `prisma`→dev, drop `tsc` | apps/dashboard/package.json | −10 | S |
| `scripts-setup-paths` | delete the machine-specific `/home/rebiz/...` fallbacks that mask a missing `LUMI_PATH` | lumi-addons/scripts/{setup,link}.sh | −8 | none |
| `dependabot` | delete the npm ecosystem entry (the addon repo has zero dependencies) | lumi-addons/.github/dependabot.yml | −6 | none |
| `create-scaffolder-noncompliant` | regenerate the addon scaffold from `thread-cleaner`; output must round-trip through `ModuleManifestSchema` | lumi-addons/scripts/create.ts | +10 | S |

**Rollback:** Every config change is a revert-only change; `drift-fix` is the only commit that touches runtime code and it is mechanical.

**Verify:** `nix develop --command bun run ci` green; `bun run typecheck` compiles ≥1,167 files in CI as well as locally (today CI reads 0 of the 1167); `biome check .` reports findings under `modules/`; `vitest run` collects exactly 102 files; `grep -l '"key": "enabled"' modules/*/*/manifest.json | wc -l` = 12 (the audit's inventory is real).

### Phase 1 — Enablement is `GuildModule`, or it is off

**Goal / why now:** The dual gate and the fail-open negative cache are the largest correctness hole in the repo: a module the owner disabled can still run, and a module the panel enabled may do nothing. Music carries four independent gates.

**Dependencies:** P0 (the widened gate must see `modules/**`).

**LOC delta:** **−110** (gross deletions −235, additions +125).

| id | change | files / globs | ΔLOC | risk |
|---|---|---|---|---|
| `enablement-single-truth` | delete `configFields.key==="enabled"` from all 12 manifests + 4 zod schemas, the panel special-case, and every `if (!config.enabled)` read; one versioned data migration: `false` ⇒ explicit disabled row, `true` ⇒ no row (an existing `GuildModule` row always wins), then strip the key | 12 manifests, moduleSettings.ts:195-265, moduleActions.ts:128-159, automod:326, join-gate:113, autorole/store:109 (+9) | −120 | H |
| `is-enabled-fail-closed` | `isEnabled` = GuildModule lookup through `NamespacedCache("modules")`, seeded before `load()`; unknown ⇒ false; delete `guildsDisabled`, `isActive`, the post-ready sweep | loader.ts:612-635, modules.ts:717-732,854-869, clientEvents.ts:176-181 | −40 | H |
| `music-env-gate-quadruple` | delete `isMusicEnabled`/`enabled` and all four gates, including the boot filter; absence becomes health `unavailable: no Lavalink` | packages/audio/src/env.ts:36-44,109, src/index.ts:358-360, audio/index.ts:34-39, audio/listeners.ts:36 | −45 | M |
| `silent-module-load-failure` | `loadAll → {loaded, failed[]}`; any load failure throws; cycles are a hard error; no `ALLOW_DEGRADED` env escape | loader.ts:504-560, modules.ts:685-701, index.ts:357-361 | +50 | M |
| `loader-available-seeded-before-load` | seed `available` only after `onLoad` succeeds; a missing dependency is a load failure, not a warning | loader.ts:484-504,547-553 | +15 | M |
| `config-read-swallows-errors` | `readModuleConfig` returns a discriminated result and keeps last-good config; never cache the `{}` fallback | modules/shared/security.ts:25, antinuke/index.ts:188 | +30 | H |

**Rollback:** The migration only *adds* `GuildModule` rows and strips one key per module; reverting the code without reverting the migration leaves rows that are already the truth. Rollback = code revert.

**Verify:** Triple green; `grep -rn 'config\.enabled' modules/` = 0; `grep -rn 'isActive' packages/ src/` = 0; `tests/unit/module-enablement.test.ts` (absent row ⇒ disabled, settings key ignored, migration outcome fixture for all three cases).

### Phase 2 — Runtime: scheduler, cluster, boot, loader

**Goal / why now:** Every task in the repo currently runs at 1/N cadence in a clustered deploy, and the orchestrator duplicates `ShardingManager` while ignoring `session_start_limit`. The scheduler key must land before any task rewrite, or nine tasks get rewritten twice.

**Dependencies:** P0.

**LOC delta:** **−1,511** (gross deletions −1,693, additions +182).

| id | change | files / globs | ΔLOC | risk |
|---|---|---|---|---|
| `scheduler-cluster-key` | job name and lock key both carry `CLUSTER_ID`; task handlers iterate only their own shard set (documented contract) | src/core/modules.ts:911, packages/scheduler/src/index.ts:113 | +12 | M |
| `orchestrator-unverified` | delete `src/cluster.ts` and `@lumi/clustering`: no `broadcastEval`, ignores `session_start_limit`, `SHARDS=` replicas already work | src/cluster.ts (330), packages/clustering/** (973) | −1,303 | M |
| `shutdown-after-boot` | register signals immediately after `clusterIpc.start()`, phase-aware teardown, same path in `main().catch` | src/index.ts:385-411, src/core/shutdown.ts | +25 | M |
| `duplicate-boot-command-sync` | sync commands only when `client.isReady()`; delete the pre-login sync | modules.ts:699, index.ts:256,382, commandSync.ts:99-109 | −8 | S |
| `command-collision-silent` | `ModuleRegistry.add` throws on a duplicate top-level command name instead of warning | src/core/modules.ts:941-947 | +12 | M |
| `live-eg-work-collision` | delete the addon `/work` (+`Grinds.work`, `workCooldownMinutes`, manifest field); core owns `/work` | lumi-addons/economy-games/{commands/grind.ts,index.ts} | −60 | S |
| `mount-failure-zombie-module` | install catch unmounts before `rm`; uninstall aborts when unmount throws; the row is deleted last | packages/downloader/src/manager.ts:301-325,448-471 | +20 | M |
| `commit-module-non-atomic-swap` | `rename → .old`, `rename(staging)`, then `rm` | packages/downloader/src/storage.ts:76-79, manager.ts:374-377 | +6 | S |
| `autoupdate-state-unvalidated` | Zod on read+write, Redis hash per field, `SET NX PX` lock instead of a per-process flag | packages/downloader/src/manager.ts:672-713 | +35 | M |
| `manifest-non-strict-schema` | `.strict()` on all three schemas, range refine, `satisfiesRange` returns false on unparsable | module-runtime/src/manifest.ts:58-87, loader.ts:118-138 | +15 | M |
| `downloader-double-validation` | validate the staged copy once and return `{errors, manifest}` | packages/downloader/src/manager.ts:274-350,552-570 | −25 | M |
| `semver-dedupe` | hand-rolled semver → `Bun.semver` | packages/module-runtime | −95 | none |
| `loader-dead-exports` | delete `discoverModule`, `isActive`, `DependencyIssue.module` and the `.module` fallback branch | module-runtime/src/loader.ts | −30 | S |
| `concurrency-lock-ignored` | `exclusive: boolean` (honest) or a real counter; lock before cooldown; TTL from the declared `timeoutMs` | src/core/commandGuards.ts:283-307, types.ts:178 | −5 | M |
| `find-missing-perms-admin` | return `[]` when `held.has(Administrator)`; add a test | module-kit/src/permissions.ts:22-38, commandGuards.ts:252,266 | +4 | S |
| `module-gate-skipped-in-dm` | a module command without a guild id is rejected as Server Only | commandGuards.ts:133-153 | +5 | S |
| `ping-pagination-user-map` | page in the customId `ping:p:<page>`; delete the process-local `Map` and the `SELECT 1` per click | src/core/commands.ts:20-33,152-233 | −30 | S |
| `permit-flow-in-memory` | encode the wizard draft in the card (nodes are already rendered); delete `flows.ts` | src/admin/permits/flows.ts:27-66, panel/PermitPanel.ts:147-199 | −67 | M |
| `modlog-channel-key-fallback` | one typed key, warn with the guild id, no `null` on throw | src/core/modules.ts:246-265 | −20 | S |
| `scoped-data-optional-services` | one constructor signature, `services` required, no duck-typed cast; `withLock` is the only module lock | module-kit/src/data.ts:212-214,352 | −35 | M |
| `addon-no-revalidation-on-load` | validation moves into the loader for `origin==="addon"`, not only into install | module-runtime/src/loader.ts:395-438, modules.ts:912-940 | +25 | M |
| `git-redirect-ssrf` | `followRedirects:false`; any 3xx is an error | packages/downloader/src/git.ts:9-19, manager.ts:141 | +8 | M |

**Rollback:** `scheduler-cluster-key` is two lines and must ship whole. `orchestrator-unverified` deletes `src/cluster.ts` and the package together. Everything else is local to `packages/module-runtime` and `packages/downloader`.

**Verify:** Triple green; `tests/unit/scheduler-cluster.test.ts` (two cluster ids ⇒ distinct names *and* locks); `tests/unit/command-registry.test.ts` (duplicate throws); two-cluster smoke run shows 1× cadence; `src/cluster.ts` absent and `bun run cluster` removed from `package.json`.

### Phase 3 — Module live breakage (first-party)

**Goal / why now:** The largest bucket of features that demonstrably cannot work: the ticket panel never acks, the customId encoder overflows Discord's limit, tempvc deletes occupied channels, role-menu selects invert selection, stats loses voice sessions on restart.

**Dependencies:** P1 (enablement), P2 (scheduler key before any task changes).

**LOC delta:** **+388** (gross deletions −1,459, additions +1,847).

| id | change | files / globs | ΔLOC | risk |
|---|---|---|---|---|
| `ticket-panel-customid-mismatch` | one layout only — `tickets:panel:<action>:<id>`; delete the other branch; add a customId→handler table test | tickets/{constants.ts:15,panel.ts:56,72,interactions.ts:792} | −20 | M |
| `ticket-command-wide-permit` | drop the command-wide permit; declare `permitNodes` and keep per-subcommand checks | tickets/commands/definition.ts:648 | −8 | S |
| `ticket-thread-visibility` | add staff roles (bounded 25) as thread members, hard-fail on missing ManageThreads, fix the footer copy | tickets/{interactions.ts:427,panel.ts:83,access.ts:117} | +35 | M |
| `ticket-state-cas` | `updateMany({where:{id,status:"open"}})` before side effects; bail on `count===0` | tickets/ticket-service.ts:123, interactions.ts:656 | +30 | M |
| `ticket-orphan-thread` | `channelDelete` closes rows; staff close by ticket id | tickets/index.ts:46, policy.ts:98 | +30 | M |
| `perf-tickets-transcript` | `createMany` per page, stream to file, explicit byte cap + truncation banner, nullable `transcriptUrl` | tickets/{ticket-service.ts:48,transcript.ts:47} | +70 | M |
| `hot-tickets-thread-message` | `createMany({skipDuplicates})`, cached tags, one load per message | tickets/{listeners.ts:18,autotags.ts:19,repository.ts:409} | +45 | M |
| `module-local-cache-lock-dup` | delete the L1 Map + inflight + raw key names in tickets, the second Map in sessions, `menu/service.ts` sentinel cache, and `modules/shared/lock.ts`; use `services.cache.namespace().getOrLoad` + `withKeyLock` | tickets/repository.ts:113, sessions.ts:16, menu/service.ts:55, 8 lock call sites | −210 | M |
| `customid-length-unbounded` | one `encodeCustomId(parts)` using module/field indices, ≤100 chars, throws in dev; replaces every hand-built template | panel/moduleSettings.ts:207-389, escalation.ts:205-317, addonViews.ts:381 | −50 | H |
| `multi-string-config-encode` | `multi-string` joins `isMulti`/`isPickerField`, splits on newline/comma, per-line modal; the panel test asserts `string[]` | panel/moduleSettings.ts:50-97,418-445, automod manifest:248-296, join-gate manifest:146 | +30 | M |
| `module-data-global-scope-fk` | nullable `guild_id` + `scope` discriminator (`guild\|user\|global`) + partial uniques; delete the two duck-typed casts | module-kit/src/data.ts:365,371, migration, audio/player.ts:311-323,528-530 | −30 | H |
| `audio-volume-never-applied` | `GuildVoicePlayer.setVolume` calls `queue.setVolume` + `setGlobalVolume`; call it after connect/play/restore; add `/volume` | packages/audio/src/queue.ts:128, audio/player.ts:371-376, rpc.ts:157-160, ui.ts:185-200 | +45 | M |
| `audio-commands-no-guards` | `guildOnly` on all 19, Connect/Speak on play, cooldowns 3/10 | audio/commands.ts:103-198,1015-1035 | +40 | M |
| `dragme-nodefer` | `deferReply({flags:Ephemeral})` first, `editReply` in body and `fail()` | dragme/commands/dragme.ts:52-292 | −3 | S |
| `dragme-claim-before-ack` | `deferUpdate()` right after the expiry check; `.catch` around the button handler | dragme/listeners/interactions.ts:34,157-172 | +6 | S |
| `dragme-voice-first` | drop the join-voice-first guard; use `requester.edit({channel})` | dragme/commands/dragme.ts:169-175, interactions.ts:199 | −8 | S |
| `dragme-dead-cards` | delete the card on terminal state; `keepOutcomeCards` defaults false | dragme/ui.ts:121-137, interactions.ts:174-214, tasks/sweep.ts:48 | +10 | S |
| `dragme-no-spam-limit` | `cooldownSeconds: 30` + `maxPendingPerGuild` (default 25) | dragme/commands/dragme.ts:34-51,219-233 | +12 | S |
| `thread-lock-strand` | separate `.catch` per mutation, always attempt `setArchived`, drop state on 50001/50013, attempt cap 3 | thread-cleaner/tasks/cleanup.ts:48-71 | +18 | M |
| `thread-create-unlocked-write` | wrap the tracking write in `withKeyLock`; branch on `newlyCreated` | thread-cleaner/listeners/thread-create.ts:28-35 | +12 | M |
| `thread-delete-ungated` | `isEnabled(guildId, ModuleName)` before `deleteMany` + `dropCache` | thread-cleaner/listeners/thread-delete.ts:5-12 | +2 | S |
| `thread-no-preview` | `/thread-cleaner status\|preview\|run` with permit + confirm, one modlog case per batch, `setLocked(false)` on unarchive | thread-cleaner/index.ts:17, cleanup.ts:48-52 | +90 | M |
| `thread-scan-no-predicate` | encode `dueAt` in the key (`prefix:"due:"`) and cap pages at 4 (db-side `dueBefore` lands in P5) | thread-cleaner/tasks/cleanup.ts:85-159 | −10 | M |
| `live-status-1min-unreachable` | grid-schedule from the previous `nextAt`; 1500 ms slack | status/tasks/rotate.ts:81-102 | +6 | S |
| `live-status-empty-stall` | refuse `/status toggle` with zero entries; advance and release on empty | status/tasks/rotate.ts:109-113, commands/status.ts:134-256 | +8 | S |
| `corr-status-single-control` | one control record via `moduleData`; delete `pickController`/`ControllerCandidate`/`getActiveController`/`activatedAt` | status/data.ts:9-13,54-192, logic.ts:85-101, rotate.ts:91-116 | −110 | M |
| `corr-status-presence-not-restored` | `onReady`/`shardResume` reapply the last presence | status/index.ts:24-27, tasks/rotate.ts:86-121 | +20 | S |
| `corr-readthrough-write-delete-race` | drop read-through for state/controller; cache only `entries` | status/data.ts:14,100-150 | −25 | M |
| `corr-module-data-list-truncation` | `list()` returns `{rows, hasMore}` and logs saturation (db-side cursor lands in P5) | status/data.ts:152-165, db/helpers/moduleData.ts:34,869-884 | +30 | M |
| `corr-status-cursor-dup` | one `nextIndex(state,count)` in `logic.ts`; the card takes a view model | status/{tasks/rotate.ts:71-72,ui.ts:26-38,data.ts:74-76} | −20 | S |
| `perf-status-cache-namespace` | `entries:<guildId>`, `state`, `controller` (no repeated module prefix) | status/data.ts:15,21-27 | −6 | none |
| `live-booster-config-fail-destructive` | `getConfig` rethrows; sweep and member-update abort the guild pass on config failure (fail closed) | booster-roles/config.ts:24-37, tasks/sweep.ts:46-89 | +12 | H |
| `live-booster-listrole-truncation` | `key: RoleKey` + `after`-cursor pagination instead of a prefix filter over 5,000 rows | booster-roles/data.ts:8,221-239 | −10 | M |
| `corr-booster-partial-member` | `await resolveMember(...)` at handler top and use the resolved member throughout | booster-roles/listeners/member-update.ts:20-101 | +10 | M |
| `corr-booster-stuck-record` | `failedAttempts`/`unmanageableAt`, stop after N, one log card | booster-roles/roles.ts:613-641, tasks/sweep.ts:68-92 | +25 | M |
| `corr-booster-full-member-fetch` | remove only via `member.roles.remove` for the owner and shares; never enumerate the guild | booster-roles/roles.ts:556-577 | −30 | M |
| `tempvc-stale-panel` | store `messageId` and edit on owner/member change | tempvc/panel.ts:407, ui.ts:102, voice.ts:45 | −40 | M |
| `tempvc-cache-miss-expiry` | always set `expiresAt` on leave; re-fetch and re-check `members.size` inside the channel lock before delete | tempvc/voice.ts:64, panel.ts:434,507 | +55 | H |
| `tempvc-owner-race` | one `transferOwnership()` asserting `ownerId === expected` under `tryWithLock` | tempvc/interactions.ts:317,453 | +40 | H |
| `tempvc-no-reconcile` | per-guild `reconcile(guildId)` on load and hourly, `guildDelete` cleanup, warn card on cap | tempvc/panel.ts:246-497, clientEvents.ts:124 | +90 | M |
| `role-menu-select-toggle-semantics` | `planReplace(rules,current,requested)` for selects plus `default:` per option; toggle planner for buttons only | role-menus/menu/{ui.ts:99,listeners.ts:82,selection.ts:74} | +40 | M |
| `role-menu-non-atomic-plan` | array-form `roles.add/remove` (one REST each), rollback on failure, temp rows written after success | role-menus/menu/service.ts:304,359 | +45 | M |
| `temp-role-sweep-race` | `groupId`/`optionId` via migration, `role-menu:{g}:{u}:{group}` lock, skip when busy | role-menus/menu/temp-roles.ts:23, service.ts:359 | +25 | M |
| `role-menu-stale-slash-copy` | emit the resolved prefix; fix the docs in the same change | role-menus/menu/ui.ts:189, commands/* | +2 | S |
| `hot-menu-reaction` | delete reaction menus entirely (`RoleMenuStyle = "buttons"\|"select"`); one migration deletes `style='reactions'` rows | role-menus/menu/{reactions.ts,listeners.ts:135-233} | −172 | M |
| `mod-mass-op-defer` | `deferReply({flags:Ephemeral})` first line, `editReply` at the end | mod/commands/{ban.ts:77,kick.ts:66,channel.ts:122} | +6 | S |
| `mod-case-after-action` | separate the Discord action from the case insert; retry the insert once; report "case not recorded" | mod/commands/{ban,kick,timeout,softban}.ts | +35 | M |
| `mod-unlock-overwrite-reset` | record pre-lock allow/deny and restore exactly; add `/unlockdown` | mod/commands/channel.ts:33,124 | +50 | H |
| `warn-never-closable` | `/warn remove`, `/case edit`, timeout-expiry task; delete unwired helpers | mod/commands/warn.ts:70, case.ts:25, db/helpers/moderation.ts:94 | +60 | M |
| `warn-escalation-else-ban` | exhaustive `switch` over `WarnAction`; the `else` performs no action | mod/commands/warn.ts:75,110 | +10 | H |
| `mod-ban-users-mention-parse` | extract `/<@!?(\d{17,20})>/g` before the snowflake filter | mod/helpers.ts:50 | +8 | S |
| `autorole-run-user-noop` | an explicit user run evaluates with `isJoin: true` | autorole/index.ts:322,342 | +6 | S |
| `autorole-queue-unbounded-retry` | `attempts`/`nextAttemptAt` with exponential backoff, hard-delete at 5, index `[nextAttemptAt]` | autorole/store.ts:83,109, db/helpers/roles.ts:106 | +40 | M |
| `autorole-immediate-failure-swallowed` | always enqueue (delay 0 included); the worker assigns | autorole/index.ts:462 | +10 | S |
| `autorole-pending-unique-race` | `upsert` instead of find-then-create | autorole/store.ts:34 | +5 | S |
| `voiceroles-no-reconcile` | 10-minute reconcile task; strip roles from session holders before deleting a mapping | voiceroles/{voice.ts:192,index.ts:347} | +70 | M |
| `bulkrole-dry-run-default` | default `false`; dry run stays an explicit flag | bulkrole/index.ts:253 | −2 | S |
| `bulkrole-progress-accounting` | freeze the target ID set + cursor, count each target once, `attempts` cap | bulkrole/{worker-logic.ts:36,runner.ts:124} | +50 | M |
| `reminders-impossible-cron-silent-drop` | reject a cron with no occurrence in 12 months at creation; `null` next ⇒ `failed`, never `delivered` | reminders/index.ts:245, delivery.ts:91 | +15 | M |
| `reminder-claim-uses-remindat-as-lock-time` | add `claimedAt`, filter on it, clear on every terminal transition | db/helpers/utility.ts:245, reminders/policy.ts:65 | +20 | H |
| `reminder-cleanup-cached-guilds-only` | one global `deleteRetention(buildRetentionWhere(now))` | reminders/cleanup.ts:11, policy.ts:104 | −40 | S |
| `afk-nick-restore-lossy` | store `previousNickname`, restore exactly, delete `stripPrefix` | utility/afk/index.ts:213,289 | +25 | M |
| `stats-voice-session-no-flush` | `stats:voice-flush` every 5 min (elapsed slice, `startedAt = now`), `mapWithConcurrency(…,8)` | stats/tracking.ts:32,85, index.ts:19 | +30 | H |
| `stats-voice-session-disable-leak` | flush on the disable transition or clamp `startedAt` to `lastEnabledAt` | stats/tracking.ts:61, index.ts:77 | +15 | M |
| `stats-top-next-unclamped` | carry `totalPages`; `disabled: page >= totalPages` | stats/render.ts:195, queries.ts:477 | +4 | S |
| `stats-boost-events-unrendered` | render one boost box (the events are recorded and totalled) | stats/{queries.ts:26,tracking.ts:177} | +15 | S |
| `perf-stats-render` | drive the load set from `state.sub`, pass loaded data into `loadTopStats`, SQL `avg` per window | stats/{render.ts:225,queries.ts:145} | +50 | M |
| `perf-roles-sweeps` | cursor on the job row, group by `(guild,user)` + batched `deleteMany`, `@@index([expiresAt])` + `take:200` + one sweep lock | bulkrole/runner.ts:98, menu/temp-roles.ts:12, tempvc/panel.ts:497 | +60 | M |
| `info-whois-cache-miss` | `members.fetch` + a "Not cached" line; make the card ephemeral | utility/info/index.ts:38,103,140 | +12 | M |
| `leaderboard-unknown-member` | one batched `members.fetch({user: ids})` per render + a shared paginated card | economy/commands/leaderboard.ts:58, leveling/index.ts:194 | +20 | M |
| `coh-addon-raw-interaction-listener` | declare `components` (`customIdPrefix`) and delete the raw `interactionCreate` listener | economy-games/index.ts:28-43 | −30 | M |
| `coh-addon-command-dupes` | one command per capability; delete `/gameshop`, `showTop`, `runInfo`, the 8 booster slash admin subcommands (admin becomes `admin.ts` in P7) | economy-games, rolementions, status/tasks | 0 | M |
| `coh-rolementions-top-dup` | one `buildTopEntries()`; `stats` takes a limit | rolementions/commands:89-256, statsPagination.ts:75-100 | −60 | S |
| `coh-multirole-field` | resolved by deleting the per-role override (no new field type) | rolementions/manifest.json:20-26, dashboard moduleConfig.ts:61 | 0 | none |
| `corr-rolementions-config-shape` | delete the per-role override: one guild-wide `autoBlockMinutes`; remove `z.preprocess` and the `minutes` option | rolementions/{manifest.json:20-26,config.ts:19-25,commands:312-323} | −40 | M |
| `corr-rolementions-disable-orphans` | sweep restores expired blocks regardless of enablement; add the `onGuildDisable` hook and call `restoreAllForGuild` | rolementions/tasks/sweep.ts:15, index.ts:26, data.ts:181-184 | +40 | M |
| `corr-rolementions-write-before-intent` | write `pending:true` → PATCH → flip applied; the sweep restores stale `pending` rows | rolementions/protection.ts:165-204 | +20 | M |
| `corr-rolementions-permessage-fanout` | one batched `applyBlock`, one digest card, `guild.channels.cache` first | rolementions/{listeners/messageCreate.ts:58-72,protection.ts:92-216} | −20 | M |
| `perf-rolementions-perguild-scan` | one `list({key:"block",limit:5000})` grouped by guild | rolementions/tasks/sweep.ts:13-42 | −10 | S |
| `perf-rolementions-dead-field` | delete `previousMentionable` (invariantly true); restore unconditionally | rolementions/{protection.ts:93,152-163,commands:483-490} | −15 | S |
| `perf-confess-listrecent` | `getConfession(n-1)` (2 reads) or a `latest` pointer instead of a 1,000-key walk | confessions/{handlers/confess.ts:173-176,data.ts:358-390} | −30 | M |
| `coh-confess-preflight-dup` | one `preflightConfession(services,guildId,userId)` used by modal-open and submit | confessions/openConfess.ts:18-74 vs handlers/confess.ts:51-126 | −40 | M |
| `corr-confess-report-swallow` | propagate the rejection as "try again"; warn on `markReported` failure | confessions/data.ts:509-512, handlers/reports.ts:47-96 | +8 | M |
| `activity-check-lies` | warn once per `(guild,role)`; separate the "Not manageable" section | activity-roles/runtime.ts:92-135, commands:248-257 | +10 | S |
| `activity-revoke-flap` | write `revokeAt = now+graceSeconds` (default 300) into the grant record; the sweep removes | activity-roles/runtime.ts:107-118, logic.ts:56-94 | +20 | M |
| `activity-disable-orphans` | removal-only pass over `listGrantedTargets` when disabled + `/activityroles purge` | activity-roles/tasks/sweep.ts:28-30, index.ts:54-57 | +25 | M |
| `activity-rule-prune` | `roleDelete` deletes matching rules and ledger rows | activity-roles/data.ts:59-81, runtime.ts:94-98 | +22 | M |
| `utility-silent-truncation` | `skipped` count in the footer; code-point truncation with closed fences | utility/commands/{steal.ts:200,287,translate.ts:236-248} | +12 | S |
| `utility-language-theatre` | one `SUPPORTED` code→displayCode map; normalise casing | utility/commands/translate.ts:13-81 | +15 | S |
| `hot-thread-cleaner-message` | `claimCooldown` instead of a `setNx` that is `false` without Redis | thread-cleaner/listeners/message-create.ts:24 | +5 | M |
| `live-promoter-presence-dead` | delete the custom-status match path and the README claim (the presence intent is never requested, so the signal can never fire); promoter becomes tag-only | promoter/index.ts:38-84, engine.ts:46-54,255-259 | −260 | M |
| `corr-promoter-minute-cron` | per-guild `nextDueAt` due-queue with a bounded batch, re-armed on completion and on config invalidation | promoter/engine.ts:183-187,308-346 | +50 | M |
| `corr-promoter-sweep-cost` | candidates = `role.members` ∪ granted ids, batched `fetch({user:ids})`, cap `changed` per run, drop `withPresences` | promoter/engine.ts:234-306, data.ts:130-157 | −60 | M |
| `corr-promoter-silent-sweep-fail` | warn + `observability.healthMonitor`; a permission/intent/429 failure is a failure, not a successful no-op | promoter/engine.ts:238-259, index.ts:48-51 | +15 | M |
| `corr-promoter-revoke-noop` | track `removed`; drop a stale record silently instead of counting a revoke and posting a card | promoter/engine.ts:198-231 | +6 | S |

**Rollback:** Every item is a localised behavioural fix inside one module. The only cross-module risk is `module-local-cache-lock-dup` (8 call sites of `shared/lock.ts`) and `customid-length-unbounded` (a shared encoder) — each ships as one commit with its callers.

**Verify:** Triple green; `modules/community/tickets/tests/routing.test.ts` (customId→handler table completeness); `tests/unit/customid.test.ts` (≤100 chars, round-trip); `tests/unit/module-data-scope.test.ts` (guild/user/global writes, FK).

### Phase 4 — Security and trust boundaries

**Goal / why now:** Four permit evaluators with three semantics, a decorative addon boundary, an unauthenticated dashboard route that grants roles, and a public per-guild author hash. This is the phase where one canonical gate and one honest boundary exist.

**Dependencies:** P3 (permit call sites must be stable before rewrite), P0 (gates).

**LOC delta:** **−1,024** (gross deletions −1,689, additions +665).

| id | change | files / globs | ΔLOC | risk |
|---|---|---|---|---|
| `permit-eval-divergent-bypass` | one `hasPermitAccess(services, actor, node, {memberPermissions})` in `packages/permits/src/access.ts`; `managerBypass = !enforcePermits`, `memberPermissions` required, `@everyone` kept, errors ⇒ deny + warn; delete core's copy, module-kit's copy, both `modules/shared/*` copies and the 7 module wrappers, no re-export | permits/src/access.ts (new), core/access.ts:26-80, module-kit/helpers.ts:121-183, shared/{security,roles}.ts, tempvc/access.ts, 7 wrappers | −420 | H |
| `permits-no-guild-scope` | `guildId` on every mutating repository method, `where:{id,guildId}`, `updateMany/deleteMany` + `count`, `privileged` flag for `*`/scopes | permits/src/repository.ts:91-300 | +60 | H |
| `permits-whitelist-escalation` | one `requiresBotOwner(permit)` predicate (nodes contain `*` or non-empty `whitelistScopes`), enforced in the repository; builtin `Trusted Admin` loses `security.*` | admin/commands/permit/create.ts:42-80, panel/permit/editDialog.ts:140-170, host.ts:59 | +40 | H |
| `permit-schedule-fail-open` | `schedule: string \| null`, validated on write; unknown `conditions` keys rejected | permits/src/evaluator.ts:172-184, repository.ts:380-398 | +40 | H |
| `permit-node-catalog-incomplete` | nodes move into manifests (`permitNodes`), collected and validated at load; `mod.nick`/`tempvc.admin`/`tickets.admin` registered; gate fails stray literals | permitNodes.ts:19-51, nick/tempvc/tickets manifests, tests/unit/permit-nodes | +30 | M |
| `whitelist-scope-2` | one `whitelistScopeForNode` in `permits/src/constants.ts`; delete the module copy and the `security.bypass`/`automod.bypass` aliases (5 spellings → 3) | permits/constants.ts:61-75 vs modules/shared/security.ts:159-170 | −25 | M |
| `permits-no-cache` | bucket map per `(guildId, userId\|roleIds\|channelId)`, 30–60 s + revision counter, invalidated in the 7 mutators; hoist `ownerIds()` | permits/src/repository.ts:302-429, commandGuards.ts:97-227 | +60 | M |
| `permit-dead-code` | delete `transfer.ts`, `audit.ts`, `isGuildOwner`, `PermitResolver`, `hasGrantNode`, `import-hardening.test.ts` | permits/src/{transfer,audit,evaluator}.ts | −706 | S |
| `autocomplete-skip-permit` | one `evaluateAccess(cmd, actor, {silent:true})` used by autocomplete and `/help` | dispatch.ts:62-116 vs commandGuards.ts:155-230 | +15 | M |
| `command-guards-3x` | `evaluateAccess` is the only guard path; adapters keep only their reply policy | commandGuards.ts, dispatch.ts, help.ts | −40 | M |
| `config-import-unvalidated` | delete `config_import`; imports are validated against the settings schema and only via RPC | core/ownerCommands.ts:396-432 | −60 | M |
| `addon-sandbox-theatre` | invert to an allowlist (`crypto,path,util,buffer,events,stream,url,assert`) + `Bun.plugin onResolve`; docs say plainly "in-process, owner-trusted, not sandboxed" | downloader/src/validate.ts:34-52, docs/developers/addon-security.md:26 | −40 | M |
| `audio-server-unpinned-rce` | pin commit SHA + jar digest, scrubbed `env`, pipe logs to the module logger | audio/server-manager.ts:18-19,101-196 | +40 | H |
| `mock-default-allow` | `explainPermit` ⇒ deny, `isEnabled` ⇒ false; opt in explicitly in ~12 tests | module-kit/src/testing.ts:545-549,595-598,618-621 | +30 | M |
| `cache-breaker-swallows-invalidation` | delete `CircuitBreaker`; `delete`/`set` reject and callers log | cache/src/cache.ts:131-176,775-792 | −46 | M |
| `sec-antinuke-fail-open` | require `cache.distributed` at `onLoad`, else "degraded"; in-process fallback latch; a cache failure is never "no threat" | antinuke/index.ts:222,236, panic:84, betrayal:132 | +40 | H |
| `antinuke-permission-grant-overbroad` | add the 3 missing response fields, default `log`, require `@everyone`, pair with a pre-state record | antinuke/index.ts:36,138,310, manifest:135 | +25 | H |
| `antinuke-irreversible-quarantine` | persist `{roles,at}`, add `/antinuke restore`, TTL the quarantine flag, set recovery only on `banned\|quarantined` | shared/security.ts:192,214, antinuke/index.ts:254 | +45 | H |
| `perf-antinuke-audit` | call `guardFor` first and return on null, before config reads and permits | antinuke/index.ts:188 | +4 | S |
| `verification-button-not-captcha` | delete `mode:"emoji"`; web mode only; add an `isTrusted` early return; stop kicking closed-DM members | verification/index.ts:113,330,542 | −60 | H |
| `nick-self-permit-bypass` | gate self-rename on `hasPermitAccess(mod.nick)`; add `cooldownSeconds: 5` | utility/nick/index.ts:114, manifest:12 | +8 | M |
| `sec-confessions-pepper-fallback` | `onLoad` throws if the pepper is absent or <32 bytes; delete both fallbacks and `fallbackRuntimeSecret`; key fingerprint in the token; invalidate the salt cache on change | confessions/data.ts:109-181 | +25 | H |
| `sec-confessions-hash-published` | drop `authorHash` from all three card builders; drop the `hash:` option; unban by `record.number` | confessions/{listeners/helpers.ts:113-119,handlers/confess.ts:305,reply.ts:350,reports.ts:198} | −40 | H |
| `sec-confessions-reply-dm-bomb` | `claimCooldown` on submit, 60 s per target DM throttle, per-confession reply cap | confessions/listeners/handlers/reply.ts:109-231,357-367 | +25 | H |
| `sec-raw-fetch-image` | `safeFetchImage(url,{maxBytes})`; require `contentType?.startsWith("image/")`; extension from the returned type | confessions/uploads.ts:46-58, listeners/helpers.ts:67-75 | −20 | H |
| `sec-rolementions-unauth-dos` | authority bypass (`hasPermitAccess`), 60 s/user claim, `maxRolesPerMessage`, `incrBounded` per guild, default ≤15 min, record the author + modlog case | rolementions/listeners/messageCreate.ts:38-72, protection.ts:126-219 | +70 | H |
| `sec-booster-admin-delete-role` | require an existing record; delete the `else` force-delete branch | booster-roles/commands/boosterrole.ts:180-258 | −15 | H |
| `sec-booster-blacklist-permit` | `hasPermitAccess` before `listBlacklist` in `admin-blacklist-page` | booster-roles/interactions.ts:433-451 | +8 | H |
| `sec-promoter-dangerous-role` | `assertSafeGrantRole`: reject `@everyone`, `role.managed`, and any Admin/Manage*/Kick/Ban/Moderate/MentionEveryone bit; validate at grant time | promoter/engine.ts:56-60,161-166, data.ts:21-27 | +35 | H |
| `addon-actor-hierarchy` | `canManageRoleAs(guild, actor, role, me)`; delete the 3 private wrappers | activity-roles/commands:95-107, runtime.ts:19-40, promoter, voiceroles parity | −26 | H |
| `steal-viewchannel` | resolve through `guild.channels.cache` and `findMissingPermissions([...], channel.permissionsFor(member))`; thread `member` into `runSteal` | utility/commands/steal.ts:256-272,331 | +18 | H |
| `translate-privacy-false` | delete the cache write; the statement stays as written | utility/commands/translate.ts:143-173 | −12 | M |
| `addon-utility-no-limits` | `cooldownSeconds`/`concurrency` on both utility commands | utility/commands/{steal,translate}.ts | +4 | S |
| `sec-dash-origin-proxy` | `ORIGIN`/`PROTOCOL_HEADER`/`HOST_HEADER` in container env, fail fast at boot in prod; second check against `webBaseUrl` | apps/dashboard/src/hooks.server.ts:13,50, Dockerfile:42-46 | +8 | H |
| `sec-dash-verify-address-header` | `ADDRESS_HEADER=x-forwarded-for` + `XFF_DEPTH` | dashboard Dockerfile:42-46 | +3 | H |
| `sec-dash-hardcoded-redis` | delete the literal-key `del`/`srem` block; panic goes through RPC | dashboard lib/server/security.ts:128-134,454-477 | −45 | H |
| `verify-unauth-grant` | the page becomes a renderer; the grant moves to bot RPC (`POST /guilds/:id/verification/:token/complete`) which owns captcha→grant→modlog | dashboard routes/verify/[token]/+page.server.ts:39-268 | −120 | H |
| `coh-enforce-permits-copy` | one string in both surfaces | settings/+page.svelte:89-94, panel/hubViews.ts:104-114 | +2 | S |
| `sec-permit-node-in-copy` | human denial copy; move `list` under `requireMod` | rolementions/commands/rolementions.ts:60-68,632-636 | +6 | S |
| `sec-addon-shared-engine-enforce` | extend the Biome restricted-import ban to `lumi-addons/**` so the advisory boundary is at least a real check | biome.json, lumi-addons/AGENTS.md | +10 | S |

**Rollback:** `permit-eval-divergent-bypass` is one commit on purpose: a partial revert does not compile, which is the desired failure mode. Dashboard verify moves to bot RPC; the old route is deleted, not gated.

**Verify:** Triple green; `tests/unit/permit-access.test.ts` (matrix: `enforcePermits` × `managerBypass` × `@everyone` × unknown node); `tests/unit/permit-repo.test.ts` (cross-guild write ⇒ `count:0`, privileged flag); `grep -rn 'hasPermitAccess' src/ modules/ packages/` resolves to `packages/permits/src/access.ts` only; `curl` the dashboard `/verify` route as an anonymous user and get a renderer, not a grant.

### Phase 5 — Data integrity and the DB surface

**Goal / why now:** Money is creatable and lossy (faucet, split debit/credit, no stock floor), GDPR erasure deletes the wrong rows in the wrong scope, and the schema carries a `module_data` table with no GC and 12 duplicate indexes.

**Dependencies:** P4 (the economy capability owner must be the same code that now owns permits/permission checks).

**LOC delta:** **−1,295** (gross deletions −1,826, additions +531).

| id | change | files / globs | ΔLOC | risk |
|---|---|---|---|---|
| `economy-daily-cap-race` | cap check and debit under `withKeyLock(economy:cap:…)` (or `FOR UPDATE`); add the missing composite indexes | db/helpers/economy.ts:136,197,413 | +25 | H |
| `economy-buy-idempotency` | `tryKeyLock(economy:buy:g:u)` + `concurrency:{per:"user",limit:1}`; re-read ownership inside the lock | economy/commands/shop.ts:200,231 | +30 | H |
| `economy-shop-buy-no-delivery` | `z.discriminatedUnion("type")` with `role` only; exhaustive switch before the debit; delete `customData` | economy/commands/shop.ts:212, config.ts:10 | −30 | M |
| `corr-eg-split-debit-credit` | one `economy.settle({debit,credit,nonce})` transaction; `concurrency:1` + `cooldownSeconds` on the round commands | economy-games/commands/{roulette,grind,crime}.ts | +60 | H |
| `corr-eg-wallet-divergence` | all balances resolve through the canonical economy API (see `coh-econ-canonical-api`); one currency, one `format` | economy-games/commands/{blackjack,roulette,grind,crime}, data.ts:76-78, db/helpers/economy.ts:466-535 | −100 | H |
| `corr-eg-shop-faucet` | per-item `consumableReward` in the line grammar, clamp `min(reward,price)`, delete the two global keys, `claimCooldown(...,"shop-use",5000)` | economy-games/commands/shop.ts:361-386, data.ts:34-35,758-760 | +20 | H |
| `corr-eg-stock-no-floor` | `incrBounded(-1,{min:0})`; derive `stockLeft` from the atomic result | economy-games/data.ts:844-915 | +10 | H |
| `coh-econ-canonical-api` | core economy owns the ledger and provides capability `"economy"` (`getOrCreate,balance,debit,credit,refund,settle,format,config`); addons reach it only via `capabilities.get("economy")` | db/helpers/economy.ts:271-494, economy/commands/{rewards,shop}.ts, economy-games/{shop,data} | −350 | H |
| `coh-shop-single` | one shop: the addon's richer item model moves into core economy under `/shop`; delete the loser in the same change (one-shot config note, no dual-read) | economy-games/commands/shop.ts vs economy/commands/shop.ts | −500 | M |
| `str-eg-merge-games` | merge the games ledger surface into core economy | economy-games/{shop,data} → modules/community/economy | 0 | M |
| `perf-economy-blackjack-sweep` | delete `sweepBlackjacks` + its task; TTL `expiresAt-now+60s`; log from the expiry path | economy-games/data.ts:442-502, index.ts:45-57 | −70 | S |
| `gdpr-global-delete` | per-guild hooks call `deleteForGuildUser(guildId,…)`; the global purge becomes an owner-only command | activity-roles/index.ts:36-43, booster-roles/index.ts:86, dragme/index.ts:52 | 0 | H |
| `addon-gdpr-generic` | one `deleteGuildUserData(services, moduleName, guildId, userId)` | addon-kit (see P7), 4 addons | −20 | M |
| `sec-eg-addon-gdpr-wipes-ledger` | drop the addon's call into core `EconomyUser`; keep read-only `exportUserData`; guild erasure is orchestrated in `src/core/dataLifecycle.ts` only | economy-games/index.ts:83-103 | −20 | H |
| `corr-reply-token-scan-erase` | delete `clearAuthorLinks`; write tokens under `tok:<authorHash>:<n>` with `ttlMs:30d`; `guildId:path` as AES-GCM AAD | confessions/data.ts:141-818, handlers/reply.ts:313 | −80 | H |
| `corr-confess-reported-markers` | `ttlMs:30d` on write; prefix-delete reply markers with the confession | confessions/data.ts:392-499 | +6 | M |
| `migration-idempotent-ddl` | regenerate `20261205010000_add_audio_tables` from `prisma migrate dev`; a gate rejects new `IF NOT EXISTS`/`DO $$` | prisma/migrations/20261205010000_add_audio_tables | −30 | M |
| `module-data-no-gc` | 5-minute batched `DELETE … expires_at < now()-1 day LIMIT 5000`; daily purge of `left_at < now()-30 days` | db/helpers/moduleData.ts, src/core/guildSync.ts:46-54 | +60 | M |
| `leveling-rank-index` | add `@@index([guildId,totalXp])`, drop `(guildId,level)` | schema.prisma:133-136 | +1 | S |
| `redundant-indexes` | one migration deleting the 12 exact/prefix duplicates; keep `permit_assignments(guild_id)` | schema.prisma (13 sites) | −12 | M |
| `db-pool-posture` | `PG_POOL_MAX`, `PG_STATEMENT_TIMEOUT_MS`, document session-mode PgBouncer | db/src/index.ts:24-45 | +15 | M |
| `dead-schema` | drop `tempvc_configs`, `LevelingUser.xp`, `moderation.update/amend`, `ShopItem.customData`, the 3 config tables, `guild_modules.config` | schema.prisma, one migration | −130 | M |
| `audio-history-unwritten` | delete `/history`, `getHistory`, `recordHistory`, the `AudioHistory` model + migration (zero call sites ever wrote it) | db/helpers/audio.ts:108-116, audio/commands.ts:935 | −180 | M |

**Rollback:** Additive-then-drop: indexes and GC are additive; `dead-schema` and `audio-history-unwritten` are the only irreversible drops and ship one release after the writers stop. Every migration is generated, never hand-written.

**Verify:** Triple green; `bun run db:migrate:deploy` on a production snapshot; `modules/community/economy/tests/settle.test.ts` (atomicity, cap race, stock floor); `tests/unit/gdpr-scope.test.ts` (guild B ledger untouched).

### Phase 6 — Package restructure: contracts → db split → codemod → delete old

**Goal / why now:** `@lumi/db` is a 5,165-LOC god-package and `services.helpers` hands all 13 Prisma repos to untrusted addons. The split must come before the codemod (a domain subpath is what the codemod targets) and the codemod before the deletions (nothing else supplies `services.db`).

**Dependencies:** P4 (permit home decided), P5 (schema stable), P3 (permit call sites stable).

**LOC delta:** **−6,238** (gross deletions −6,328, additions +90).

| id | change | files / globs | ΔLOC | risk |
|---|---|---|---|---|
| `module-contracts-split` | `@lumi/module-contracts` (types, zero runtime deps, no `@lumi/db` re-export; `ConfigField`/`ModuleManifest` move out of `module-runtime`) + slim `@lumi/module-kit` (runtime, discord.js only); dashboard imports contracts only | packages/module-kit/**, packages/module-contracts/** (new), packages/module-runtime/src/manifest.ts | 0 | M |
| `module-kit-lock-delete` | delete `lock.ts` + test; `services.data.withLock` is the only distributed lock modules may use | module-kit/src/lock.ts (200), lock.test.ts (335) | −535 | S |
| `typed-config-delete` | delete `readTypedConfig`/`invalidateTypedConfig`/`defineListener`/`TypedListenerDefinition`/`CommandData(Stub)` | module-kit/src/{helpers,types}.ts | −120 | S |
| `db-domain-split` | `@lumi/db` → `{client,context}` + `/tickets /economy /moderation /roles /community /analytics` subpaths; modules never import it | packages/db/src/** | 0 | M |
| `module-data-stack-delete` | delete `helpers/moduleData.ts` (1,105) and the `module-kit/src/data.ts` scopes that do not work; keep `guild()`/`custom()`; port `takeLock`/`incrBy` first | db/helpers/moduleData.ts, module-kit/src/data.ts | −1,484 | M |
| `module-data-tests-delete` | delete the tests for the dead moduleData API | packages/db/tests/module-data.test.ts | −642 | S |
| `cache-facade-delete` | delete `CacheFacade` + `TieredRecordCache` (un-namespaced duplicate) | db/src/cache.ts (499) | −499 | H |
| `helpers-codemod-inventory` | `scripts/codemod/helpers-to-db.ts --report`; the report is the worklist and the recorded baseline (315 refs / 71 files) | scripts/codemod/** | +40 | S |
| `addon-import-ban-cosmetic` | delete `ModuleServices.helpers` and the `DbHelpers` type; first-party modules get `services.db.<domain>` typed from `manifest.db`, addons get `services.data` + `capabilities` only | module-kit/src/types.ts:131, 71 files, 5 addon `data.ts` | −80 | H |
| `foundation-delete` | delete `@lumi/foundation`: `createLogger` → `@lumi/observability`, the rest → `module-kit` | packages/foundation/** (518) | −518 | M |
| `audio-package-delete` | delete `@lumi/audio`; `queue/filters/format/types/dsp/manager` → `modules/community/audio/lib/`, `env.ts` absorbed | packages/audio/** (1,116) | −1,116 | M |
| `cache-split` | file-per-concern (`types·keyspace·l1·flight·core·view·codec`), export `TtlLru`/`SingleFlight` | packages/cache/src/cache.ts (1,068) | 0 | M |
| `cache-multi-key-delete` | delete `getMany`/`getManyOrLoad`/`setMany`/`has`/`clear`/`onInvalidate`/`get` (7 real call sites; `getOrLoad` covers them) + their tests | packages/cache/src/cache.ts | −420 | M |
| `cache-multi-key-tests` | delete the tests for the removed multi-key surface | packages/cache/tests/** | −300 | S |
| `cache-fallback-delete` | delete the optional-Redis `pttl?/scan?/pipeline?/eval?` branches (only ioredis and the dashboard shim exist; two are bugs) | packages/cache/src/cache.ts | −90 | S |
| `cache-invalidation-namespace-mismatch` | delete the `"config"` subscriber, the option and the compensating publish; keys are fully qualified, so drop `namespace` from the message | src/core/ConfigService.ts:30-44, cache/src/cache.ts:781-788, redis/src/invalidation.ts:96-129 | −45 | M |
| `cache-global-epoch` | per-namespace epoch map; keep per-key `loadGenerations` | cache/src/cache.ts:191-499 | +5 | M |
| `cache-l1-ttl-budget` | default 5 s and pass it explicitly; store disposers; add `close()`; delete the generation entry in `finally` | cache/src/cache.ts:205-234, src/core/services.ts:42-48 | +25 | M |
| `cache-metrics-double-count` | `recordL1Hit`/`recordL2Hit`/`recordMiss`, exactly one per lookup | cache/src/cache.ts:402-532,857-859 | +10 | S |
| `cache-ttl-budget-none` | one exported `TTL` table; a test asserts membership | ConfigService.ts:7, blacklist.ts:4, services.ts:46, moduleData.ts:36, 4 module config.ts | +10 | S |
| `blacklist-per-press` | one key `blocked:<guild\|->:<user>` instead of two `getOrLoad` per button | src/core/blacklist.ts, dispatch.ts:421-452 | −10 | S |
| `core-barrel-delete` | delete the `src/core/index.ts` barrel (~60 re-exports); import from concrete modules | src/core/index.ts | −62 | M |
| `bootstrap-extraction` | `src/bootstrap/{client,services,registries,transports,start,stop}.ts`; `src/index.ts` ≈ 30 lines | src/index.ts (402) | −250 | M |
| `loader-downloader-split` | `loader.ts` (848) → `manifest`+`loader`; `manager.ts` (760) → `repos`/`install`/`sync` on a shared `SerialQueue` | packages/module-runtime/src/loader.ts, packages/downloader/src/manager.ts | 0 | M |
| `transcript-package` | ticket transcript renderer/uploader → `packages/transcripts` (the dashboard becomes its second consumer) | tickets/transcript.ts → packages/transcripts | −40 | S |
| `network-ipv6-parser` | replace the hand-rolled IPv6 parser with `node:net` `BlockList.addSubnet` (add a `::ffff:127.0.0.1` test first) | downloader/src/network.ts | −43 | M |
| `root-deps-prune` | delete `opusscript`, `libsodium-wrappers`, `@distube/ytdl-core`, `@discordjs/voice` (0 import sites) and the dead `main`/`types`/`exports`/`build` fields in 14 package.json files | package.json, packages/*/package.json | −74 | S |

**Rollback:** Five commits in order: `module-contracts-split` (behaviour-free), `db-domain-split` (behaviour-free), `helpers-codemod-inventory`, `addon-import-ban-cosmetic` in five slots, then the deletions. The first two are individually revertible; the codemod is revertible per slot; the deletions are pure.

**Verify:** Triple green after **each** of the five commits; `grep -rn 'services\.helpers'` = 0; `grep -rn 'from "@lumi/foundation"'` = 0; `bun scripts/gates/imports.ts` green; `bunx tsc -p . --noEmit --listFiles | grep -c '@lumi/db'` shows no `modules/` file.

### Phase 7 — Addon platform v3 (paired PR in `lumi-devs/lumi-addons`)

**Goal / why now:** Six concerns cover 10 of 11 addons, and three copies of the same role-grant reconciler. `apiVersion: 3` is the only way to make the addon surface honestly enumerable; it must land after contracts exist and after the command-collision throw.

**Dependencies:** P6 (`module-contracts-split`), P2 (`command-collision-silent` must throw before `/work` is deleted).

**LOC delta:** **−3,774** (gross deletions −5,729, additions +1,955).

| id | change | files / globs | ΔLOC | risk |
|---|---|---|---|---|
| `addon-kit-package` | new `@lumi/addon-kit` (`defineAddon`, `defineConfig`, `claimCooldown`, `tryKeyLock`, `createGrantedLedger`, `reconcileRoleGrants`, `guardedSweep`, `createDueQueue`, `createSweepTask`, `assertSafeGrantRole`, `canManageRoleAs`, `deleteGuildUserData`, `relativeTime`, `/testing`) | packages/addon-kit/** (new) | +900 | M |
| `manifest-v3` | `apiVersion: z.literal(3)`, `.strict()`, no v2 branch anywhere; all 11 manifests + both validators in one change; the loader hard-fails on a v2 manifest | module-runtime/src/manifest.ts:59, lumi-addons/*/manifest.json, lumi-addons/scripts/validate.ts | 0 | M |
| `struct-sdk-split` | `ModuleServices` becomes contracts-only; `capabilities`, `config`, `data` required (delete the optional `cache`/`moduleName`) | module-kit/src/types.ts:131-139 | 0 | M |
| `cooldown-claim-quintuplication` | `claimCooldown`/`tryKeyLock` everywhere; delete the 5 hand-rolled claims | confessions/data.ts:602-621, economy-games/data.ts:6,103, multi-lounge, promoter/engine.ts:317, thread-cleaner:24 | −70 | M |
| `addon-config-wrapper` | `defineConfig({key,schema})` → `{get,save,invalidate}`; delete 8 wrappers and the booster try/catch-to-defaults | 8 addons' config.ts / data.ts | −120 | M |
| `addon-module-name` | `defineAddon` injects `ctx.moduleName`; delete 10 name literals and 4 fallbacks | 10 addon files | −30 | S |
| `addon-guards-in-execute` | declarative `guildOnly/userPermissions/botPermissions/cooldownSeconds/concurrency`; delete the 11 in-command guard blocks (zero-BC: the friendlier copy goes too) | utility/commands, activity-roles listeners, dragme, multi-lounge | −90 | M |
| `coh-addon-wraps-kit` | call kit primitives directly and delete the addon wrappers (`withTryKeyLock`, `resolveManageableRole`, `resolveMember`, `resolveRole`) | economy-games/data.ts:88-101,998-1067, rolementions/{protection.ts:9,53-57,index.ts:23-25}, promoter/index.ts:247-249 | −170 | M |
| `addon-role-engine` | `createGrantedLedger` + `reconcileRoleGrants` + `guardedSweep` replace the activity-roles/promoter/booster reconcilers; addons keep only their matcher | activity-roles/{data,runtime,tasks/sweep}, promoter/{data,engine}, booster-roles/{roles,sweep} | −900 | H |
| `sweep-full-member-fetch` | candidates from `members.cache`, `fetch(id)` only for missing granted ids (`mapWithConcurrency 5`), guilds `mapWithConcurrency 3` | activity-roles/tasks/sweep.ts:45-106, promoter/engine.ts:245-250 | 0 | M |
| `activity-member-update-storm` | delete the listener and its registration; the sweep is the repair path | activity-roles/listeners/member-update.ts, index.ts:48 | −41 | M |
| `addon-mock-harness` | widen `createMockModuleServices` (`{configValue,data,cache,distributed,calls}` + `createMockRole/Member/Guild/Channel`, `takeIf` accepts `Record\|predicate`); delete 7 local harnesses | module-kit/src/testing.ts:143, 7 addon tests | −700 | M |
| `addon-error-swallow` | `safeDiscord(op,{onError})` + `showError`; replace bare catches on every write path (133 sites) | all 11 addons | 0 | S |
| `validate-duplicates-manifest-schema` | delete the hand-rolled manifest schema and import `ModuleManifestSchema` | lumi-addons/scripts/validate.ts:29-125 | −72 | S |
| `multi-lounge-delete` | delete the addon; express overflow as tempvc `mode:"overflow"` (joinable generator, all-busy trigger, `maxClones`, `{n}` gap reuse, `incr` occupancy) | lumi-addons/multi-lounge/** → tempvc/{config,voice,types}.ts | −1,231 | M |
| `struct-eg-booster-promote` | promote to `modules/roles/boosterroles` with an `admin.ts` built from its 8 slash subcommands (permit node moves to `roles.boosterroles`, no alias) | lumi-addons/booster-roles → modules/roles/boosterroles | −220 | M |
| `booster-share` | delete the sharing feature now and re-ship it as ledger-backed `share` in the same phase (not a preserved path) | booster-roles/{roles.ts:377-554,listeners/member-remove.ts,interactions.ts:233-392,ui.ts:169-253} | −1,300 | M |
| `manifest-capabilities-inert` | delete `capabilities`/`requirements`/`conflicts` from the schema and every manifest; add the missing `dependencies` to economy-games | manifest.ts:74, ~26 manifests | −60 | S |
| `addon-test-rewrites` | replace constant-assertion blocks with behaviour tests (grant-once, erasure, concurrent settlement, grace transitions, `botRoleGuard`) | 11 addon tests | +330 | M |

**Rollback:** The bot refuses to load a v2 manifest, so the two PRs merge in one window or not at all. `multi-lounge` deletion and the tempvc `mode:"overflow"` port ship together; booster `share` is deleted and rebuilt in the same phase.

**Verify:** Bot triple green; `cd ../lumi-addons && bun run typecheck && bunx biome lint . && bun test`; `bun scripts/validate.ts` parses all 11 manifests through `ModuleManifestSchema`; install → uninstall → reinstall on a scratch bot; `grep -rn 'apiVersion: 2'` = 0.

### Phase 8 — Module debloat and coherence

**Goal / why now:** 3,682 LOC of unreachable admin panels, a no-op panic switch, a duplicate anti-nuke, four config caches, four canvas renderers and six copies of five helpers. Every deletion here is enabled by P6 (contracts and domain imports).

**Dependencies:** P6 (contracts, `services.db`, sbom of deleted packages), P3/P4 (the permit and role helpers this phase consolidates).

**LOC delta:** **−7,935** (gross deletions −8,330, additions +395).

| id | change | files / globs | ΔLOC | risk |
|---|---|---|---|---|
| `dead-module-admin-panels` | delete the 4 unreachable `admin.ts` files, `panel/roles/*`, `ModuleAdminDefinition.admin`, `AdminRegistry.moduleAdmins/registerModuleAdmin`, `onAdminContribution`; no replacement surface is built (settings come from `manifest configFields`) | tempvc/admin.ts (1,194), role-menus/menu/admin.ts (1,143), autorole/admin.ts (538), voiceroles/admin.ts (636), panel/roles/* (171), modules.ts | −3,682 | none |
| `admin-registry-delete` | delete the now-unreachable registry plumbing | src/core/modules.ts, module-kit/src/types.ts | −180 | S |
| `panic-delete` | delete the module and the dashboard `start/endPanicMode` writers; the aggregate guard lands in anti-nuke | modules/security/panic/** (451), dashboard security.ts:423-536 | −451 | M |
| `betrayal-fold` | fold the second detection into antinuke `response:"revoke-trust"`; delete the module | modules/security/betrayal/** (334) | −334 | M |
| `shared-helpers-delete` | delete `modules/shared/{roles,security,lock,duration}.ts`; migrate 21 importers in the same change | modules/shared/** (585) | −585 | M |
| `canvas-card-renderers` | delete all 4 PNG renderers, `attachment://` plumbing, the dynamic `shopCard` import and `rank-card.test.ts`; drop `canvas` | stats/statsCard.ts (652), economy/{shopCard,balanceCard}.ts, leveling/rankCard.ts | −1,185 | M |
| `config-cache-4-copies` | collapse the 4 `setCachedConfig` copies, leveling's 301-line zod ladder, the afk LRU and nick's bare `Schema.parse` onto `ConfigService` | leveling/config.ts, logging/logs/config.ts, voiceroles/config.ts, tempvc/config.ts, afk/index.ts:54, nick/index.ts:29 | −420 | M |
| `typed-config-cache-stale` | delete the 4 module Maps; config reads go through `ConfigService` (already invalidated) | moduleSettings.ts:99-128, module-kit/helpers.ts:61-119 | 0 | M |
| `economy-card-delete` | delete the pass-through store and the decoration cards (text cards carry the data) | economy/store.ts | −100 | M |
| `module-misc-dead` | delete `nick/hierarchy.ts`, the empty info schema, log-only `onLoad` hooks, dead mod helpers, pass-through role stores, test-only exports and the duplicate boarding helpers | modules/** | −630 | S |
| `one-config-blob-N-surfaces` | one module-owned RPC route + `manifest configFields`; delete `saveTempVcConfig`, the tempvc key in the dashboard route, the dashboard role-menu writer and `/logging` | tempvc, dashboard routes | −50 | M |
| `logging-command-delete` | delete the `/logging` slash surface (the generic panel edits the same five fields) | modules/logging/logs/index.ts:69-251 | −183 | M |
| `modlog-case-creation` | one `helpers.moderation.create` with a widened `kind`; delete the 3-branch raw-prisma path, the addon-string cast and `BuiltinModerationKinds` | src/core/modules.ts:282-351, db/helpers/moderation.ts:55-95 | −60 | M |
| `modlog-case-type-global` | host instance field keyed `{owner,type}`; duplicate registration throws | src/core/modules.ts:64-67,276-281,1012-1016 | +10 | S |
| `slash-prefix-exec-core` | one `executeCommand()` in `src/core/execute.ts`; adapters keep only their reply policy | dispatch.ts:153-237, prefix.ts:75-143 | −100 | M |
| `canManageRole-2` | kit's `canManageRole` with a required reason; `canManageMember` built on it; delete the `modules/shared` copy and 3 aliases | module-kit/helpers.ts:258-285, modules/shared/roles.ts:157-190 | 0 | M |
| `shared-helpers-6` | one `resolveGuild`/`requireGuildId`/`isSnowflake`/`fetchMember`/`mapWithConcurrency`/`withTimeout` in module-kit; delete 11 copies | foundation, core/modules.ts, core/dataLifecycle.ts, rpc/shared.ts, 4 modules | −200 | M |
| `dataLifecycle-dup` | delete the duplicate `withTimeout`/`mapWithConcurrency` | src/core/dataLifecycle.ts | −60 | S |
| `module-local-cache-remainder` | delete `menu/service.ts`'s `"__null__"` sentinel cache and the remaining per-module maps | role-menus/menu/service.ts:55 | 0 | S |
| `struct-reminders-domain` | move `modules/utility/reminders` → `modules/scheduling/reminders` (own model, 2 tasks, retry/retention) | modules/utility/reminders → modules/scheduling/reminders | 0 | S |
| `struct-identity-merge` | merge `nick` + `afk` into `modules/utility/identity` (one concern: display-name mutation) | modules/utility/{nick,afk} | −60 | S |
| `perf-primitive-batcher` | `createBatcher` in module-kit: keyed coalescing map, 5s unref'd flush, `flush()` on unload/SIGTERM, two sinks (SQL upsert batch, Discord digest) | module-kit/src/batcher.ts (new) | +120 | M |
| `hot-stats-message` | buffer in process, flush 15–60 s, one `INSERT … ON CONFLICT DO UPDATE SET count=count+excluded.count` per ≤500 rows | stats/tracking.ts:131, db/helpers/stats.ts:132 | +60 | H |
| `hot-logs-message` | digest card per channel every 5 s (cap 20 entries), skip bot voice events | logging/logs/index.ts:253,345 | +70 | M |
| `hot-automod-message` | cache the bypass decision 60 s, skip the permit query at 0 whitelist rows, replace 8 detectors with 1 heat delta + native Automod | automod/index.ts:335, permits/repository.ts:302 | +80 | H |
| `hot-afk-message` | per-guild AFK id set (`SISMEMBER`), skip the author when there are no mentions | afk/index.ts:240, db/helpers/utility.ts:38 | +35 | M |
| `hot-leveling-message` | `claimCooldown(leveling:xp:g:u)`; drop `findUser` from the message path | leveling/index.ts:321, db/helpers/leveling.ts:16 | +20 | M |
| `perf-automod-native` | keep ~8 config fields (heat, escalation, quarantine, log); delete the rest and the unread `logChannelId` | automod/manifest.json | −50 | M |
| `module-moves-doc` | update loader/docs for the two moved paths; `manifest.category` follows the new directories | agents/domains/*, docs/** | 0 | S |

**Rollback:** Per-group commits; the only cross-cutting risk is `shared-helpers-delete` (21 importers) which ships as one commit with its callers. Hot-path batches land last and can be reverted independently.

**Verify:** Triple green; `grep -rn 'from "\.\./shared' modules/` = 0; `grep -rn 'setCachedConfig' modules/` = 0; `grep -rn 'setGlobalVolume\|canvas' modules/` returns only the deleted-path tombstones; `bun scripts/gates/loc.ts` shows a negative phase delta.

### Phase 9 — Dashboard: RPC-only writes

**Goal / why now:** The dashboard is a second writer of bot-owned tables and JSON. That is both a correctness risk (two validators per blob) and the reason the addon/permit work cannot be finished. `/ensure` lands first so moving the writer does not create phantom guilds.

**Dependencies:** P4 (permits + verify routes), P6 (contracts), P7 (capabilities).

**LOC delta:** **−1,442** (gross deletions −2,572, additions +1,130).

| id | change | files / globs | ΔLOC | risk |
|---|---|---|---|---|
| `coh-dash-direct-db-writes` | the bot is the only writer: delete `settings.ts`, `features.ts`, the module-toggle DB write, the permit write actions and the `security.ts` writers; the dashboard keeps Prisma reads + RPC writes | dashboard lib/server/{settings,features,modules,security}.ts, permits/*/+page.server.ts | −1,100 | H |
| `coh-dash-rpc-endpoints` | add the routes the dashboard needs, each registered by its owner: settings, features/role-menus(+options), ticket-categories, ticket-panels, permits(+id,assignments), modules/:name/state, guild-meta/roles+channels | src/core/rpcRouter.ts:297-320, src/core/rpc/guilds.ts, module `rpcRoutes` | +550 | H |
| `coh-dash-rpc-silent-fallback` | every helper returns `RpcResult<T>`; loads surface `rpcError` and disable forms; keep `404→null` only for genuine absence | dashboard lib/server/rpc.ts:106-175, discord.ts:299-300 | +80 | H |
| `coh-dash-actionresult` | `DomainResult` + `actionResult()`; warnings are never dropped | 3 action modules | +40 | S |
| `coh-dash-cache-metrics-dup` | delete the hand-rolled `CacheMetrics` (`getStats()` is never called) | dashboard lib/server/dashboardCache.ts:20-93 | −80 | S |
| `str-dash-rpc-client` | one typed `lib/server/botRpc.ts` replaces 6 hand-rolled fetch helpers | dashboard lib/server/{rpc,discord,features,settings,modules,security}.ts | 0 | H |
| `str-dash-split-features` | `features` splits into `/modules/menu-admin` + `/modules/tickets` | dashboard routes/guilds/[guildId]/features | −150 | S |
| `coh-dash-security-dupe-config` | `/security` = panic + backups + links; delete the 4 duplicate editors, forms and Zod schemas | security/+page.svelte:122-479, lib/server/security.ts:266-346 | −400 | M |
| `coh-dash-config-serializer` | one `formatConfigValue()` in `lib/format.ts`; delete the 4 locals | 4 svelte files | −60 | S |
| `ownerCommands-delete` | delete everything but `reload` and `errors_trace` (they duplicate RPC and inline Prisma); operator workflow moves to the dashboard | src/core/ownerCommands.ts | −450 | M |
| `escalation-delete` | `src/admin/panel/escalation.ts` is moderation policy in a generic router; the moderation UI moves to its module surface | src/admin/panel/escalation.ts (332), dashboard copy | −332 | M |
| `ensure-guild-route` | `POST /api/v1/guilds/:id/ensure` so Manage-Server on a guild without the bot no longer creates a phantom `Guild` row | auth.ts:119-127, settings.ts:24-30, src/core/rpc/guilds.ts | +20 | H |
| `ui-dash-guild-access` | intersect access with bot presence via `/ensure`; refuse unknown guilds | dashboard lib/server/auth.ts | +10 | H |
| `perf-dash-overview-n1` | `userNames` (short TTL) + `guildMeta` (60 s, bus-invalidated) namespaces; one `getMany` for audit names | guilds/[guildId]/+page.server.ts:41-54, guildTargets.ts:34 | +30 | M |
| `str-dash-tests` | cover the paths that break: session round-trip, refresh failure, `requireGuildAccess` 403/404, permit-number collision, verify state machine | apps/dashboard/tests/** | +400 | S |

**Rollback:** Route-first: every write route goes live before the Prisma write is deleted, and the deletion release is separate. `RpcResult` makes a bot outage visible instead of `[]`.

**Verify:** Triple green; `apps/dashboard/tests/rpc.test.ts` (typed client, `RpcResult`, `/ensure`, permit-number collision); `grep -rn 'prisma\.' apps/dashboard/src/lib/server/{settings,features,modules,security}.ts` = 0; the dashboard renders a `rpcError` banner with the bot stopped.

### Phase 10 — UI programme (in-Discord + dashboard)

**Goal / why now:** Components V2 is used but its limits are unenforced (no 4,000-char clip, no component budget, `packages/ui` has zero tests), and the dashboard has three button systems, no token layer, and 36 px tap targets.

**Dependencies:** P8 (module UI rewrites), P9 (route tree, typed pickers).

**LOC delta:** **−1,041** (gross deletions −1,976, additions +935).

| id | change | files / globs | ΔLOC | risk |
|---|---|---|---|---|
| `card-limits-unenforced` | clip at 4,000 chars inside `appendBody`, count and throw past 40 components inside `buildContainer`; delete the 3 ad-hoc `slice` guards | packages/ui/src/cards.ts:117-199, info/index.ts:159, moduleSettings.ts:493, backups/index.ts:198 | +120 | M |
| `audio-ui-bypass` | `makeMediaCard({title,thumbnailUrl,accent,body,footer,actionRows})` replaces 7 hand-built cards and the second `ephemeralCard`/`wrap` | audio/ui.ts:24-424, interactions.ts:70-75,319 | +80 | M |
| `audio-raw-content` | `ephemeralCard(makeSuccessCard(…))` + `flags: Ephemeral`; the `content:` grep guard already fails the build | audio/commands.ts:812-816,970 | +10 | S |
| `card-empty-separator` | filter falsy parts first; emit separators as a prefix per block | packages/ui/src/cards.ts:110-140 | +5 | S |
| `buildSafeActionRows-silent` | `ActionRowBuilder[]` + `RangeError` past 5×5 instead of silent truncation | packages/ui/src/panels.ts:118-138 | +10 | S |
| `select-empty-placeholder` | return empty or throw; delete the fake disabled "No options available" menu | packages/ui/src/selects.ts:166-174 | −10 | S |
| `help-truncation` | paginate `/help` like `/ping`; list aliases inline | src/core/help.ts:48-94 | +60 | M |
| `prefix-error-public` | `silentIfModuleDisabled:true`; reply only for actionable denials | src/core/prefix.ts:88-94, commandGuards.ts:44-48 | +5 | S |
| `addon-list-unpaginated` | `paginatedCard` or a filter autocomplete; `ReposPerPage` is currently unused | panel/addonViews.ts:39,125-137,240,429-453 | +30 | S |
| `hub-raw-settings` | show a count, not `slice(0,20)` internal keys | panel/hubViews.ts:87-138 | −40 | S |
| `panel-swallowed-errors` | log once and return a boolean instead of `.catch(()=>undefined)` | panel/common.ts:79-94 | +5 | S |
| `permit-panel-errors` | one `showPanel` helper instead of 8 bare `interaction.update()` calls | panel/permit/listActions.ts | +10 | S |
| `permit-list-2` | hub delegates to `listViews.mainCard`; delete the hand-rolled `slice(0,10)` blob | panel/hubViews.ts:153-200 vs permit/listViews.ts:47-163 | −50 | M |
| `pagination-2` | `createPaginationRow` + `formatPageFooter` are the only pager; delete `pageRow` | panel/common.ts:126-143 vs ui/panels.ts:79-116 | −40 | S |
| `status-card-2` | `/ping` pager page 2 replaces `/about` | src/core/about.ts:127-162, commands.ts:84-180 | −160 | S |
| `permit-copy-playbook` | one `permitPanel` view registry folding the 4 `*Card`/`*Actions` pairs | panel/permit/{list,detail,create,assign}*.ts | −200 | M |
| `addon-card-helpers` | `relativeTime(date)` + `emptyStateCard(title,hint)` in `@lumi/ui`; delete 29 format sites and 10 empty-state copies | 10 addons' ui.ts | −90 | M |
| `addon-error-cards` | `showError`/`emptyStateCard` from `@lumi/ui` | 11 addons | +10 | S |
| `ui-dead-exports` | delete `navRow`, `createCategorySubmenuRow`, `createMentionableSelectMenu`, `mediaGallery`, `separatorBetweenSections`, `TextDisplayLimit`, `cardCreateOptions`, `noPingCard`, `cardMessage`, `canvas.ts` | packages/ui/src/** | −176 | S |
| `str-dash-drop-music-stats` | delete `/music` and `/stats`; the guild root becomes the Modules landing with a 4-stat strip; audio RPC stays for Discord-side use | dashboard routes/guilds/[guildId]/{music,stats} | −900 | M |
| `ui-dash-tokens` | `--color-*`, `--space-1..7`, `--radius-sm..pill`, `--text-*`, `--motion-*`, `--content-max`; delete `--radius`/`--shadow` and replace literals | app.css:1-33,203,244,490, 3 components, music route (deleted) | 0 | M |
| `ui-dash-primitives` | `Button,Panel,Badge,Notice,Field,EmptyState,Table`; delete the 3 button systems and the music local block | app.css:347-443, components/** (new) | +300 | M |
| `ui-dash-danger-contrast` | `--color-on-danger` per scheme (2.43:1 today) | app.css:372-375,28 | 0 | S |
| `ui-dash-badge-ok` | `Badge tone` + `Tag`; delete `.on/.off` and the undefined `.badge.ok` | app.css:418-443, music route (deleted) | +10 | S |
| `ui-dash-form-feedback` | one `<FormFeedback>` in the layout, `role=status/alert`, `use:enhance` + `aria-busy` everywhere | 8 pages | +40 | M |
| `ui-dash-table-scope` | `Table.svelte` emits caption + `scope` + sr-only Actions | app.css:260-288, 4 pages | +30 | M |
| `ui-dash-tap-targets` | `min-height:var(--tap)`; `<details>`/select mobile nav | app.css:201-208,347-380,539-553 | +10 | S |
| `ui-dash-measure` | `--content-max:1100px`, form max 760px, `<fieldset>` grouping | app.css:100-104,179-184,294-298 | 0 | S |
| `ui-dash-widgets` | delete `TimezoneSelect` (native `<select>`); `bind:this` + `$effect` focus restore in `ConfirmForm` | TimezoneSelect.svelte, ConfirmForm.svelte:30-58 | −100 | M |
| `ui-dash-empty-motion` | `EmptyState.svelte`; one bot-offline notice; `prefers-reduced-motion` | 16 sites | +40 | S |
| `ui-dash-nav-authz` | pass `isBotOwner` + the enabled set from the layout load; filter links | +layout.svelte:5-16, +layout.server.ts:28 | +15 | M |
| `ui-dash-bot-invite` | layout-level absence banner + `oauth2/authorize?...&guild_id=` CTA; remove `BOT_TOKEN` from user copy | guilds/+page.svelte, guilds/[guildId]/+page.svelte | +20 | S |
| `ui-dash-notice-scope` | per-form notice; field-level `{field,message}`; strip the raw schema key | security/+page.svelte:50-55, validation.ts:60-68 | +15 | M |
| `ui-dash-forms-lose-input` | `use:enhance` on every mutating form + one dirty-state guard | 5 pages | +20 | M |
| `ui-dash-raw-json` | typed rows/pickers; owner-only "Advanced (raw JSON)" for the leftovers | 6 editors, 3 dumps | −120 | M |
| `ui-dash-snowflakes` | `ChannelSelect`/`RoleSelect` over the `guild-meta` RPC | 4 pages | +40 | M |
| `ui-dash-module-list` | `applyAction`-driven checked state, search + "enabled only", one enhanced toggle helper | modules/+page.svelte:8-155, modules/[module] | −40 | M |
| `ui-dash-settings-warning` | covered by `FormFeedback` (the warning was dropped) | settings/+page.server.ts:95-114 | 0 | S |

**Rollback:** Visual regressions are cheap; a11y regressions are not. The limits layer and its tests ship first, then cards, then dashboard tokens/primitives.

**Verify:** Triple green; `packages/ui/tests/cards.test.ts` (4,000-char clip, 40-component `RangeError`); `apps/dashboard/tests/a11y.test.ts` (labels, captions, `aria-live`, focus restore, reduced motion); `grep -rn 'EmbedBuilder\|embeds:'` = 0.

### Phase 11 — Docs, gates closeout, ledger

**Goal / why now:** The repo's own documentation describes a `src/container.ts` that never existed, a sandbox that is not a sandbox, and six research snapshots that contradict the code. The ledger must be published so the next audit starts from truth.

**Dependencies:** All.

**LOC delta:** **−9,222** (gross deletions −9,392, additions +170).

| id | change | files / globs | ΔLOC | risk |
|---|---|---|---|---|
| `docs-delete` | delete `agents/research/**` (6,782), `agents/audits/**` (2,380) and `.planning/codebase/**`; `.planning/` becomes gitignored | agents/**, .planning/codebase/** | −9,162 | none |
| `scripts-delete` | delete `shell.nix`, `Taskfile.yml`, `scripts/dev.sh`, `bunfig.toml`, `.prettierignore`, `monitoring/prometheus-config.yml` (4 competing entry points) | repo root | −230 | S |
| `docs-rewrite` | `addon-security.md` states in-process/owner-trusted/no-isolation; `overview.md` drops the `container.ts` fiction; `module-authoring.md` documents one SDK and one config helper; `00-index.md` matches the tree | docs/**, agents/00-index.md | +150 | S |
| `ledger-publish` | publish this plan's final LOC ledger as `agents/audits/2026-12-ledger.md` and wire `scripts/gates/loc.ts` to it | agents/audits/2026-12-ledger.md | +20 | S |

**Rollback:** Docs-only plus dead tooling; revert is free.

**Verify:** Triple green; `scripts/gates/loc.ts` reports the recorded total; `grep -rn 'container\.ts' docs/ agents/` = 0; `grep -rn 'sandbox' docs/developers/addon-security.md` returns the corrected sentence only.

### Running total (all LOC, both repos, docs included)

| phase | Δ | running |
|---|---|---|
| P0 | +136 | **+136** |
| P1 | −110 | **+26** |
| P2 | −1,511 | **−1,485** |
| P3 | +388 | **−1,097** |
| P4 | −1,024 | **−2,121** |
| P5 | −1,295 | **−3,416** |
| P6 | −6,238 | **−9,654** |
| P7 | −3,774 | **−13,428** |
| P8 | −7,935 | **−21,363** |
| P9 | −1,442 | **−22,805** |
| P10 | −1,041 | **−23,846** |
| P11 | −9,222 | **−33,068** |

**Final: −33,068 LOC** across both repos and both code and docs — gross deletions **−41,293**, additions **+8,225**.
Code only: **−23,676** net (-20.9 % of the 113,447 combined baseline; -26.2 % of the 90,421 bot-repo baseline), gross deletions −31,901, additions +8,225.
Non-code: **−9,392** (documentation snapshots and the four competing entry points).
Code deletion:addition ratio 3.9 : 1.

### Per-addon verdict (P7 detail; s4's table made explicit)

| addon | LOC | verdict | why | LOC impact |
|---|---|---|---|---|
| activity-roles | 1,921 | rewrite on the shared engine | presence→rules→ledger is exactly the shape `promoter` duplicates | −460 |
| booster-roles | 3,969 | rewrite on the shared engine, then promote | 2.4× activity-roles for the same reconciler plus CRUD; it is the only owner of `roles.*` | −350 (addon) / −220 (bot, promotion) |
| confessions | 3,680 | keep + fix | kit `claimCooldown` is already imported in `confess.ts` while `data.ts` keeps a private copy | −60 |
| dragme | 1,191 | keep, rewrite as a join queue | the only moderated join queue in the repo; today a novelty that re-implements Connect and spams cards | −120 / +60 |
| economy-games | 3,875 | keep + fix, ledger moves to core | correct GDPR pattern, but a fifth `claimCooldown` copy and an eighth config wrapper | −50 / shop merges into core |
| multi-lounge | 1,531 | **delete** | second voice-clone lifecycle beside tempvc, missing ownership, grace, cap, channelDelete and GDPR | −1,531 |
| promoter | 1,645 | rewrite on the engine; tag-only | duplicates activity-roles' ledger, lock, sweep and listeners almost line-for-line; the presence signal is unreachable | −250 |
| rolementions | 2,027 | keep + fix | guard/name/mock drift only; the feature is unique | −40 |
| status | 1,505 | keep + fix | mock and card-helper drift only | −20 |
| thread-cleaner | 686 | keep as an addon | four small files, no duplication against `modules/`; promotion buys nothing the core task fix does not | −30 / +90 |
| utility | 996 | keep | `emojis.create` and translate exist nowhere in `modules/` or `src/` — genuinely load-bearing | −40 / +50 |

## 4. Deletion ledger (merged from all four ledgers, de-duplicated)

One row per surviving item id; a ledger row that two slices both claimed is listed once, in §4.1. Rows are
attributed to the phase that deletes them.

| path / group | LOC | reason | phase |
|---|---|---|---|
| `docs-delete` — agents/**, .planning/codebase/** | −9,162 | delete `agents/research/**` (6,782), `agents/audits/**` (2,380) and… | P11 |
| `dead-module-admin-panels` — tempvc/admin.ts (1,194), role-menus/menu/admin.ts (1,143),… | −3,682 | delete the 4 unreachable `admin.ts` files, `panel/roles/*`, `ModuleAdminDefinition.admin`,… | P8 |
| `booster-share` — booster-roles/{roles.ts:377-554,listeners/member-… | −1,700 | delete the sharing feature now and re-ship it as ledger-backed `share` in the same phase… | P7 |
| `multi-lounge-delete` — lumi-addons/multi-lounge/** → tempvc/{config,voice,types}.ts | −1,531 | delete the addon; express overflow as tempvc `mode:"overflow"` (joinable generator, all-… | P7 |
| `module-data-stack-delete` — db/helpers/moduleData.ts, module-kit/src/data.ts | −1,484 | delete `helpers/moduleData.ts` (1,105) and the `module-kit/src/data.ts` scopes that do not… | P6 |
| `orchestrator-unverified` — src/cluster.ts (330), packages/clustering/** (973) | −1,303 | delete `src/cluster.ts` and `@lumi/clustering`: no `broadcastEval`, ignores… | P2 |
| `canvas-card-renderers` — stats/statsCard.ts (652), economy/{shopCard,balanceCard}.ts,… | −1,185 | delete all 4 PNG renderers, `attachment://` plumbing, the dynamic `shopCard` import and… | P8 |
| `audio-package-delete` — packages/audio/** (1,116) | −1,116 | delete `@lumi/audio`; `queue/filters/format/types/dsp/manager` →… | P6 |
| `coh-dash-direct-db-writes` — dashboard lib/server/{settings,features,modules,security}.ts,… | −1,100 | the bot is the only writer: delete `settings.ts`, `features.ts`, the module-toggle DB… | P9 |
| `str-dash-drop-music-stats` — dashboard routes/guilds/[guildId]/{music,stats} | −900 | delete `/music` and `/stats`; the guild root becomes the Modules landing with a 4-stat… | P10 |
| `addon-role-engine` — activity-roles/{data,runtime,tasks/sweep},… | −900 | `createGrantedLedger` + `reconcileRoleGrants` + `guardedSweep` replace the activity-… | P7 |
| `permit-dead-code` — permits/src/{transfer,audit,evaluator}.ts | −706 | delete `transfer.ts`, `audit.ts`, `isGuildOwner`, `PermitResolver`, `hasGrantNode`,… | P4 |
| `addon-mock-harness` — module-kit/src/testing.ts:143, 7 addon tests | −700 | widen `createMockModuleServices` (`{configValue,data,cache,distributed,calls}` +… | P7 |
| `module-data-tests-delete` — packages/db/tests/module-data.test.ts | −642 | delete the tests for the dead moduleData API | P6 |
| `module-misc-dead` — modules/** | −630 | delete `nick/hierarchy.ts`, the empty info schema, log-only `onLoad` hooks, dead mod… | P8 |
| `coh-econ-canonical-api` — db/helpers/economy.ts:271-494,… | −600 | core economy owns the ledger and provides capability `"economy"`… | P5 |
| `shared-helpers-delete` — modules/shared/** (585) | −585 | delete `modules/shared/{roles,security,lock,duration}.ts`; migrate 21 importers in the same… | P8 |
| `module-kit-lock-delete` — module-kit/src/lock.ts (200), lock.test.ts (335) | −535 | delete `lock.ts` + test; `services.data.withLock` is the only distributed lock modules may… | P6 |
| `foundation-delete` — packages/foundation/** (518) | −518 | delete `@lumi/foundation`: `createLogger` → `@lumi/observability`, the rest → `module-kit` | P6 |
| `coh-shop-single` — economy-games/commands/shop.ts vs economy/commands/shop.ts | −502 | one shop: the addon's richer item model moves into core economy under `/shop`; delete the… | P5 |
| `cache-facade-delete` — db/src/cache.ts (499) | −499 | delete `CacheFacade` + `TieredRecordCache` (un-namespaced duplicate) | P6 |
| `panic-delete` — modules/security/panic/** (451), dashboard security.ts:423-536 | −451 | delete the module and the dashboard `start/endPanicMode` writers; the aggregate guard lands… | P8 |
| `ownerCommands-delete` — src/core/ownerCommands.ts | −450 | delete everything but `reload` and `errors_trace` (they duplicate RPC and inline Prisma);… | P9 |
| `permit-eval-divergent-bypass` — permits/src/access.ts (new), core/access.ts:26-80, module-… | −420 | one `hasPermitAccess(services, actor, node, {memberPermissions})` in… | P4 |
| `config-cache-4-copies` — leveling/config.ts, logging/logs/config.ts,… | −420 | collapse the 4 `setCachedConfig` copies, leveling's 301-line zod ladder, the afk LRU and… | P8 |
| `cache-multi-key-delete` — packages/cache/src/cache.ts | −420 | delete `getMany`/`getManyOrLoad`/`setMany`/`has`/`clear`/`onInvalidate`/`get` (7 real call… | P6 |
| `coh-dash-security-dupe-config` — security/+page.svelte:122-479, lib/server/security.ts:266-346 | −400 | `/security` = panic + backups + links; delete the 4 duplicate editors, forms and Zod schemas | P9 |
| `betrayal-fold` — modules/security/betrayal/** (334) | −334 | fold the second detection into antinuke `response:"revoke-trust"`; delete the module | P8 |
| `escalation-delete` — src/admin/panel/escalation.ts (332), dashboard copy | −332 | `src/admin/panel/escalation.ts` is moderation policy in a generic router; the moderation UI… | P9 |
| `cache-multi-key-tests` — packages/cache/tests/** | −300 | delete the tests for the removed multi-key surface | P6 |
| `live-promoter-presence-dead` — promoter/index.ts:38-84, engine.ts:46-54,255-259 | −260 | delete the custom-status match path and the README claim (the presence intent is never… | P3 |
| `bootstrap-extraction` — src/index.ts (402) | −250 | `src/bootstrap/{client,services,registries,transports,start,stop}.ts`; `src/index.ts` ≈ 30… | P6 |
| `scripts-delete` — repo root | −230 | delete `shell.nix`, `Taskfile.yml`, `scripts/dev.sh`, `bunfig.toml`, `.prettierignore`,… | P11 |
| `struct-eg-booster-promote` — lumi-addons/booster-roles → modules/roles/boosterroles | −220 | promote to `modules/roles/boosterroles` with an `admin.ts` built from its 8 slash… | P7 |
| `module-local-cache-lock-dup` — tickets/repository.ts:113, sessions.ts:16,… | −210 | delete the L1 Map + inflight + raw key names in tickets, the second Map in sessions,… | P3 |
| `shared-helpers-6` — foundation, core/modules.ts, core/dataLifecycle.ts,… | −200 | one… | P8 |
| `permit-copy-playbook` — panel/permit/{list,detail,create,assign}*.ts | −200 | one `permitPanel` view registry folding the 4 `*Card`/`*Actions` pairs | P10 |
| `logging-command-delete` — modules/logging/logs/index.ts:69-251 | −183 | delete the `/logging` slash surface (the generic panel edits the same five fields) | P8 |
| `audio-history-unwritten` — db/helpers/audio.ts:108-116, audio/commands.ts:935 | −180 | delete `/history`, `getHistory`, `recordHistory`, the `AudioHistory` model + migration… | P5 |
| `admin-registry-delete` — src/core/modules.ts, module-kit/src/types.ts | −180 | delete the now-unreachable registry plumbing | P8 |
| `ui-dead-exports` — packages/ui/src/** | −176 | delete `navRow`, `createCategorySubmenuRow`, `createMentionableSelectMenu`, `mediaGallery`,… | P10 |
| `hot-menu-reaction` — role-menus/menu/{reactions.ts,listeners.ts:135-233} | −172 | delete reaction menus entirely (`RoleMenuStyle = "buttons"\|"select"`); one migration… | P3 |
| `coh-addon-wraps-kit` — economy-games/data.ts:88-101,998-1067,… | −170 | call kit primitives directly and delete the addon wrappers (`withTryKeyLock`,… | P7 |
| `status-card-2` — src/core/about.ts:127-162, commands.ts:84-180 | −160 | `/ping` pager page 2 replaces `/about` | P10 |
| `str-dash-split-features` — dashboard routes/guilds/[guildId]/features | −150 | `features` splits into `/modules/menu-admin` + `/modules/tickets` | P9 |
| `enablement-single-truth` — 12 manifests, moduleSettings.ts:195-265,… | −150 | delete `configFields.key==="enabled"` from all 12 manifests + 4 zod schemas, the panel… | P1 |
| `ui-dash-raw-json` — 6 editors, 3 dumps | −140 | typed rows/pickers; owner-only "Advanced (raw JSON)" for the leftovers | P10 |
| `corr-eg-wallet-divergence` — economy-games/commands/{blackjack,roulette,grind,crime},… | −140 | all balances resolve through the canonical economy API (see `coh-econ-canonical-api`); one… | P5 |
| `dead-schema` — schema.prisma, one migration | −130 | drop `tempvc_configs`, `LevelingUser.xp`, `moderation.update/amend`, `ShopItem.customData`,… | P5 |
| `verify-unauth-grant` — dashboard routes/verify/[token]/+page.server.ts:39-268 | −120 | the page becomes a renderer; the grant moves to bot RPC (`POST… | P4 |
| `typed-config-delete` — module-kit/src/{helpers,types}.ts | −120 | delete… | P6 |
| `addon-config-wrapper` — 8 addons' config.ts / data.ts | −120 | `defineConfig({key,schema})` → `{get,save,invalidate}`; delete 8 wrappers and the booster… | P7 |
| `addon-card-helpers` — 10 addons' ui.ts | −120 | `relativeTime(date)` + `emptyStateCard(title,hint)` in `@lumi/ui`; delete 29 format sites… | P10 |
| `corr-status-single-control` — status/data.ts:9-13,54-192, logic.ts:85-101, rotate.ts:91-116 | −110 | one control record via `moduleData`; delete… | P3 |
| `ui-dash-widgets` — TimezoneSelect.svelte, ConfirmForm.svelte:30-58 | −100 | delete `TimezoneSelect` (native `<select>`); `bind:this` + `$effect` focus restore in… | P10 |
| `slash-prefix-exec-core` — dispatch.ts:153-237, prefix.ts:75-143 | −100 | one `executeCommand()` in `src/core/execute.ts`; adapters keep only their reply policy | P8 |
| `economy-card-delete` — economy/store.ts | −100 | delete the pass-through store and the decoration cards (text cards carry the data) | P8 |
| `validate-duplicates-manifest-schema` — lumi-addons/scripts/validate.ts:29-125 | −97 | delete the hand-rolled manifest schema and import `ModuleManifestSchema` | P7 |
| `semver-dedupe` — packages/module-runtime | −95 | hand-rolled semver → `Bun.semver` | P2 |
| `customid-length-unbounded` — panel/moduleSettings.ts:207-389, escalation.ts:205-317,… | −90 | one `encodeCustomId(parts)` using module/field indices, ≤100 chars, throws in dev; replaces… | P3 |
| `cache-fallback-delete` — packages/cache/src/cache.ts | −90 | delete the optional-Redis `pttl?/scan?/pipeline?/eval?` branches (only ioredis and the… | P6 |
| `addon-guards-in-execute` — utility/commands, activity-roles listeners, dragme, multi-… | −90 | declarative `guildOnly/userPermissions/botPermissions/cooldownSeconds/concurrency`; delete… | P7 |
| `corr-reply-token-scan-erase` — confessions/data.ts:141-818, handlers/reply.ts:313 | −80 | delete `clearAuthorLinks`; write tokens under `tok:<authorHash>:<n>` with `ttlMs:30d`;… | P5 |
| `coh-dash-cache-metrics-dup` — dashboard lib/server/dashboardCache.ts:20-93 | −80 | delete the hand-rolled `CacheMetrics` (`getStats()` is never called) | P9 |
| `addon-import-ban-cosmetic` — module-kit/src/types.ts:131, 71 files, 5 addon `data.ts` | −80 | delete `ModuleServices.helpers` and the `DbHelpers` type; first-party modules get… | P6 |
| `root-deps-prune` — package.json, packages/*/package.json | −74 | delete `opusscript`, `libsodium-wrappers`, `@distube/ytdl-core`, `@discordjs/voice` (0… | P6 |
| `perf-economy-blackjack-sweep` — economy-games/data.ts:442-502, index.ts:45-57 | −70 | delete `sweepBlackjacks` + its task; TTL `expiresAt-now+60s`; log from the expiry path | P5 |
| `cooldown-claim-quintuplication` — confessions/data.ts:602-621, economy-games/data.ts:6,103,… | −70 | `claimCooldown`/`tryKeyLock` everywhere; delete the 5 hand-rolled claims | P7 |
| `permit-flow-in-memory` — src/admin/permits/flows.ts:27-66, panel/PermitPanel.ts:147-199 | −67 | encode the wizard draft in the card (nodes are already rendered); delete `flows.ts` | P2 |
| `core-barrel-delete` — src/core/index.ts | −62 | delete the `src/core/index.ts` barrel (~60 re-exports); import from concrete modules | P6 |
| `verification-button-not-captcha` — verification/index.ts:113,330,542 | −60 | delete `mode:"emoji"`; web mode only; add an `isTrusted` early return; stop kicking closed-… | P4 |
| `struct-identity-merge` — modules/utility/{nick,afk} | −60 | merge `nick` + `afk` into `modules/utility/identity` (one concern: display-name mutation) | P8 |
| `module-data-global-scope-fk` — module-kit/src/data.ts:365,371, migration,… | −60 | nullable `guild_id` + `scope` discriminator (`guild\|user\|global`) + partial uniques; delete… | P3 |
| `modlog-case-creation` — src/core/modules.ts:282-351, db/helpers/moderation.ts:55-95 | −60 | one `helpers.moderation.create` with a widened `kind`; delete the 3-branch raw-prisma path,… | P8 |
| `manifest-capabilities-inert` — manifest.ts:74, ~26 manifests | −60 | delete `capabilities`/`requirements`/`conflicts` from the schema and every manifest; add… | P7 |
| `live-eg-work-collision` — lumi-addons/economy-games/{commands/grind.ts,index.ts} | −60 | delete the addon `/work` (+`Grinds.work`, `workCooldownMinutes`, manifest field); core owns… | P2 |
| `dataLifecycle-dup` — src/core/dataLifecycle.ts | −60 | delete the duplicate `withTimeout`/`mapWithConcurrency` | P8 |
| `corr-promoter-sweep-cost` — promoter/engine.ts:234-306, data.ts:130-157 | −60 | candidates = `role.members` ∪ granted ids, batched `fetch({user:ids})`, cap `changed` per… | P3 |
| `config-import-unvalidated` — core/ownerCommands.ts:396-432 | −60 | delete `config_import`; imports are validated against the settings schema and only via RPC | P4 |
| `coh-rolementions-top-dup` — rolementions/commands:89-256, statsPagination.ts:75-100 | −60 | one `buildTopEntries()`; `stats` takes a limit | P3 |
| `coh-dash-config-serializer` — 4 svelte files | −60 | one `formatConfigValue()` in `lib/format.ts`; delete the 4 locals | P9 |
| `permit-list-2` — panel/hubViews.ts:153-200 vs permit/listViews.ts:47-163 | −50 | hub delegates to `listViews.mainCard`; delete the hand-rolled `slice(0,10)` blob | P10 |
| `perf-automod-native` — automod/manifest.json | −50 | keep ~8 config fields (heat, escalation, quarantine, log); delete the rest and the unread… | P8 |
| `one-config-blob-N-surfaces` — tempvc, dashboard routes | −50 | one module-owned RPC route + `manifest configFields`; delete `saveTempVcConfig`, the tempvc… | P8 |
| `cache-breaker-swallows-invalidation` — cache/src/cache.ts:131-176,775-792 | −46 | delete `CircuitBreaker`; `delete`/`set` reject and callers log | P4 |
| `sec-dash-hardcoded-redis` — dashboard lib/server/security.ts:128-134,454-477 | −45 | delete the literal-key `del`/`srem` block; panic goes through RPC | P4 |
| `music-env-gate-quadruple` — packages/audio/src/env.ts:36-44,109, src/index.ts:358-360,… | −45 | delete `isMusicEnabled`/`enabled` and all four gates, including the boot filter; absence… | P1 |
| `cache-invalidation-namespace-mismatch` — src/core/ConfigService.ts:30-44, cache/src/cache.ts:781-788,… | −45 | delete the `"config"` subscriber, the option and the compensating publish; keys are fully… | P6 |
| `network-ipv6-parser` — downloader/src/network.ts | −43 | replace the hand-rolled IPv6 parser with `node:net` `BlockList.addSubnet` (add a… | P6 |
| `activity-member-update-storm` — activity-roles/listeners/member-update.ts, index.ts:48 | −41 | delete the listener and its registration; the sweep is the repair path | P7 |
| `ui-dash-module-list` — modules/+page.svelte:8-155, modules/[module] | −40 | `applyAction`-driven checked state, search + "enabled only", one enhanced toggle helper | P10 |
| `transcript-package` — tickets/transcript.ts → packages/transcripts | −40 | ticket transcript renderer/uploader → `packages/transcripts` (the dashboard becomes its… | P6 |
| `thread-scan-no-predicate` — thread-cleaner/tasks/cleanup.ts:85-159 | −40 | encode `dueAt` in the key (`prefix:"due:"`) and cap pages at 4 (db-side `dueBefore` lands… | P3 |
| `tempvc-stale-panel` — tempvc/panel.ts:407, ui.ts:102, voice.ts:45 | −40 | store `messageId` and edit on owner/member change | P3 |
| `sec-confessions-hash-published` — confessions/{listeners/helpers.ts:113-… | −40 | drop `authorHash` from all three card builders; drop the `hash:` option; unban by… | P4 |
| `reminder-cleanup-cached-guilds-only` — reminders/cleanup.ts:11, policy.ts:104 | −40 | one global `deleteRetention(buildRetentionWhere(now))` | P3 |
| `pagination-2` — panel/common.ts:126-143 vs ui/panels.ts:79-116 | −40 | `createPaginationRow` + `formatPageFooter` are the only pager; delete `pageRow` | P10 |
| `is-enabled-fail-closed` — loader.ts:612-635, modules.ts:717-732,854-869,… | −40 | `isEnabled` = GuildModule lookup through `NamespacedCache("modules")`, seeded before… | P1 |
| `hub-raw-settings` — panel/hubViews.ts:87-138 | −40 | show a count, not `slice(0,20)` internal keys | P10 |
| `downloader-double-validation` — packages/downloader/src/manager.ts:274-350,552-570 | −40 | validate the staged copy once and return `{errors, manifest}` | P2 |
| `corr-rolementions-config-shape` — rolementions/{manifest.json:20-26,config.ts:19-… | −40 | delete the per-role override: one guild-wide `autoBlockMinutes`; remove `z.preprocess` and… | P3 |
| `command-guards-3x` — commandGuards.ts, dispatch.ts, help.ts | −40 | `evaluateAccess` is the only guard path; adapters keep only their reply policy | P4 |
| `coh-confess-preflight-dup` — confessions/openConfess.ts:18-74 vs handlers/confess.ts:51-126 | −40 | one `preflightConfession(services,guildId,userId)` used by modal-open and submit | P3 |
| `addon-sandbox-theatre` — downloader/src/validate.ts:34-52, docs/developers/addon-… | −40 | invert to an allowlist (`crypto,path,util,buffer,events,stream,url,assert`) + `Bun.plugin… | P4 |
| `addon-actor-hierarchy` — activity-roles/commands:95-107, runtime.ts:19-40, promoter,… | −40 | `canManageRoleAs(guild, actor, role, me)`; delete the 3 private wrappers | P4 |
| `scoped-data-optional-services` — module-kit/src/data.ts:212-214,352 | −35 | one constructor signature, `services` required, no duck-typed cast; `withLock` is the only… | P2 |
| `ping-pagination-user-map` — src/core/commands.ts:20-33,152-233 | −30 | page in the customId `ping:p:<page>`; delete the process-local `Map` and the `SELECT 1` per… | P2 |
| `perf-confess-listrecent` — confessions/{handlers/confess.ts:173-176,data.ts:358-390} | −30 | `getConfession(n-1)` (2 reads) or a `latest` pointer instead of a 1,000-key walk | P3 |
| `migration-idempotent-ddl` — prisma/migrations/20261205010000_add_audio_tables | −30 | regenerate `20261205010000_add_audio_tables` from `prisma migrate dev`; a gate rejects new… | P5 |
| `loader-dead-exports` — module-runtime/src/loader.ts | −30 | delete `discoverModule`, `isActive`, `DependencyIssue.module` and the `.module` fallback… | P2 |
| `economy-shop-buy-no-delivery` — economy/commands/shop.ts:212, config.ts:10 | −30 | `z.discriminatedUnion("type")` with `role` only; exhaustive switch before the debit; delete… | P5 |
| `corr-booster-full-member-fetch` — booster-roles/roles.ts:556-577 | −30 | remove only via `member.roles.remove` for the owner and shares; never enumerate the guild | P3 |
| `coh-addon-raw-interaction-listener` — economy-games/index.ts:28-43 | −30 | declare `components` (`customIdPrefix`) and delete the raw `interactionCreate` listener | P3 |
| `addon-module-name` — 10 addon files | −30 | `defineAddon` injects `ctx.moduleName`; delete 10 name literals and 4 fallbacks | P7 |
| `lumiaudio-delete` — repo root | −26 | delete the 217 MB `.lumi-audio/` checkout (6 foreign test files live there) and… | P0 |
| `whitelist-scope-2` — permits/constants.ts:61-75 vs… | −25 | one `whitelistScopeForNode` in `permits/src/constants.ts`; delete the module copy and the… | P4 |
| `corr-readthrough-write-delete-race` — status/data.ts:14,100-150 | −25 | drop read-through for state/controller; cache only `entries` | P3 |
| `ticket-panel-customid-mismatch` — tickets/{constants.ts:15,panel.ts:56,72,interactions.ts:792} | −20 | one layout only — `tickets:panel:<action>:<id>`; delete the other branch; add a… | P3 |
| `sec-raw-fetch-image` — confessions/uploads.ts:46-58, listeners/helpers.ts:67-75 | −20 | `safeFetchImage(url,{maxBytes})`; require `contentType?.startsWith("image/")`; extension… | P4 |
| `sec-eg-addon-gdpr-wipes-ledger` — economy-games/index.ts:83-103 | −20 | drop the addon's call into core `EconomyUser`; keep read-only `exportUserData`; guild… | P5 |
| `modlog-channel-key-fallback` — src/core/modules.ts:246-265 | −20 | one typed key, warn with the guild id, no `null` on throw | P2 |
| `corr-status-cursor-dup` — status/{tasks/rotate.ts:71-72,ui.ts:26-38,data.ts:74-76} | −20 | one `nextIndex(state,count)` in `logic.ts`; the card takes a view model | P3 |
| `corr-rolementions-permessage-fanout` — rolementions/{listeners/messageCreate.ts:58-… | −20 | one batched `applyBlock`, one digest card, `guild.channels.cache` first | P3 |
| `addon-gdpr-generic` — addon-kit (see P7), 4 addons | −20 | one `deleteGuildUserData(services, moduleName, guildId, userId)` | P5 |
| `sec-booster-admin-delete-role` — booster-roles/commands/boosterrole.ts:180-258 | −15 | require an existing record; delete the `else` force-delete branch | P4 |
| `perf-rolementions-dead-field` — rolementions/{protection.ts:93,152-163,commands:483-490} | −15 | delete `previousMentionable` (invariantly true); restore unconditionally | P3 |
| smaller deletions (<15 LOC each, 19 items) | −154 | all P0–P11 | — |
| **total gross deletions** | **−41,293** | | |

### 4.1 Double-claimed deletions (counted once)

| path | claims | resolution |
|---|---|---|
| `lumi-addons/multi-lounge/**` | s2 `struct-multi-lounge-fold` −1,531 · s4 per-addon verdict −1,531 | one item, `multi-lounge-delete` (P7) |
| 4 module `admin.ts` + `panel/roles/*` | s1 −3,051 · s2 −3,511+171 | s2 measured the files; −3,682 wins |
| `modules/shared/roles.ts` | s1 `canManageRole-2` −70 · s2 `role-helper-fragmentation` −327 | one item, `shared-helpers-delete` (P8) |
| module config caches | s1 −600/−270 · s2 −420 | one item, `config-cache-4-copies` (P8) −600 |
| `@lumi/foundation` | s1 ledger row −518 · s4 allowlist line −3 | `foundation-delete` (P6) |
| `CircuitBreaker` | s1 B and s1 F | one item, `cache-breaker-swallows-invalidation` (P4) −46 |
| `moduleData.ts` 1,105 | s1 D `module-data-l1-scan` · s1 F row | `module-data-stack-delete` (P6) −1,484 |
| booster `share` | s3 F −1,700 · s3 I "delete vs rewrite" | one item, `booster-share` (P7) |
| cache optional-Redis branches | s1 `cache` multi-key row · s1 F row | `cache-split` + `cache-fallback-delete` (P6) |
| `verification-dm-kick` | s2 G · s3/s2 `verification-button-not-captcha` | one item (P4) |

## 5. UI programme

**In-Discord.** One `@lumi/ui` limits layer (4,000-char clip in `appendBody`, 40-component budget in `buildContainer`,
typed action rows with `RangeError`, real empty select states); `makeMediaCard` replaces the seven hand-built audio
cards and the second `wrap()`; `/help` paginates like `/ping`; prefix denials are ephemeral unless actionable; the addon
list paginates; `relativeTime` and `emptyStateCard` replace 29 and 10 divergences; `IsComponentsV2` is set inside
`@lumi/ui` (three literal sites repo-wide); the permit panel collapses four `*Card`/`*Actions` pairs into one registry
and the hub stops hand-rolling a `slice(0,10)` list.

**Dashboard.** Token layer (`--color-* --space-1..7 --radius-* --text-* --motion-* --content-max`) → seven primitives
(`Button Panel Badge Notice Field EmptyState Table`) → `FormFeedback` with `aria-live` and `use:enhance` everywhere →
tables with `<caption>`/`scope` → 44 px tap targets → 1100 px measure → nav filtered by ownership and enabled set →
guild-absence banner with an invite CTA → typed role/channel pickers over the `guild-meta` RPC. `/music` and `/stats`
are deleted; `TimezoneSelect` becomes a native `<select>`.

## 6. Test strategy

New tests exist only where the audit proved the code is unverified, and each one is named in the phase that creates it:
`tests/unit/permit-access.test.ts` (4-arg matrix × `@everyone` × unknown node) · `permit-repo.test.ts` (cross-guild
write ⇒ `count:0`, privileged flag) · `module-enablement.test.ts` (absent row ⇒ disabled, settings key ignored,
migration outcome for all three cases) · `customid.test.ts` (≤100 chars, round-trip, index stability) ·
`command-registry.test.ts` (duplicate name throws) · `scheduler-cluster.test.ts` (distinct names and locks per cluster) ·
`manifest-v3.test.ts` (every manifest strict-parses; v2 rejected) · `module-data-scope.test.ts` (scopes, nullable FK, GC
predicate) · `modules/community/tickets/tests/routing.test.ts` (customId→handler table completeness — the regression that
killed the panel) · `modules/community/economy/tests/settle.test.ts` (atomicity, cap race, stock floor) ·
`gdpr-scope.test.ts` (guild B untouched) · `packages/ui/tests/cards.test.ts` (clip and budget throw) ·
`apps/dashboard/tests/rpc.test.ts` (`RpcResult`, `/ensure`, permit-number collision) · `a11y.test.ts` (labels, captions,
`aria-live`, focus restore, reduced motion). Addons replace constant assertions with behaviour: `botRoleGuard` (the
highest-risk untested line), confessions erasure index, rolementions block→restore, concurrent settlement. Coverage
thresholds from P0.3 make `packages/ui` (0 test files today) fail closed if it regresses to zero.

## 7. Enforcement gates

`scripts/gates/`, run by `bun run ci` in this order:

| gate | rule |
|---|---|
| `imports.ts` | the importer→package matrix in §2; `@lumi/db`/`@lumi/cache`/`@lumi/redis` only inside `src/` |
| `permit-nodes.ts` | every literal passed to `hasPermitAccess` resolves to a registry node |
| `no-enabled-key.ts` | `"key": "enabled"` anywhere in a manifest fails |
| `no-embed-builder.ts` | `EmbedBuilder`, `embeds:`, `content:` under `modules/`, `packages/`, `lumi-addons/` fail |
| `migrations.ts` | no `IF NOT EXISTS` / `DO $$` in a new migration; every schema change has one |
| `loc.ts` | a phase whose LOC delta is positive fails unless it is declared in `scripts/gates/loc-budget.json` as an investment phase (only P0 and P3 are, and each must be repaid by a later phase) |

`tsconfig.json` has an explicit `include`; `biome check .` is the only lint invocation; `vitest` excludes
`.lumi-audio/**` and `data/repos/**` and asserts a monotonic collected-file count (102 at P0). `AGENTS.md` §4 lists the
fixed triple plus `dashboard:typecheck`; anything not in that list is not a gate.

## 8. Rejected and Arbitration

### 8.1 The seven cross-area resolutions

**① Data API ownership (s1 vs s2/s3).** `services.helpers` dies in `addon-import-ban-cosmetic` (P6). **`services.db.<domain>`** is
first-party-only, typed from `manifest.db`, and only exists once `db-domain-split` provides the subpaths. **`services.data`**
(`guild()`/`custom()` only, one `module_data` table) survives for first-party *and* is the only storage API for addons.
The exact call-site order for the 315 refs / 71 files: **`db-domain-split` → `helpers-codemod-inventory` → five slots in
`addon-import-ban-cosmetic`: ① read-only repos ② mutating repos ③ `helpers.cache` deleted (32 refs) ④ `moderation.create`
→ `services.modlog` ⑤ addon `data.ts` → `services.data` + capabilities → delete the type.** The compiler error list is the
worklist; each slot is one commit inside P6.

**② Permits (s1 evaluator + s2 wrappers + s3 dashboard writes).** One item, `permit-eval-divergent-bypass` (P4),
surviving verbatim as `hasPermitAccess` in `packages/permits/src/access.ts` (4 args, `memberPermissions` required), plus
`permits-no-guild-scope`, `permits-whitelist-escalation`, `permit-schedule-fail-open`, `permit-node-catalog-incomplete`,
`permit-dead-code` and `permits-no-cache`. Order: evaluator → repository scoping → node registry → dashboard RPC writers
→ dashboard Prisma permit writes deleted in P9.

**③ Enablement (s1 12 manifests + music; s2 one migration).** One item, `enablement-single-truth` (P1). What happens
to existing guilds: `settings.<mod>.enabled === false` ⇒ an explicit `GuildModule.enabled=false` row is written, then the
key is stripped; `true` or absent ⇒ **no row** is written (an absent row already means enabled). Effective behaviour is
identical for every guild, and after the phase no code reads `settings.*.enabled`. Music's four gates are deleted in the
same phase, including the boot filter, because leaving it makes the module invisible rather than inert.

**④ Scheduler (s2 + s4, same defect).** One core item, `scheduler-cluster-key`, **Phase 2**, before any task rewrite:
the job name and the lock key both carry `CLUSTER_ID`, and the handler contract becomes "iterate your own shards".
No module or addon edits for this defect.

**⑤ `@lumi/addon-kit` vs contracts.** Final package set:

| package | responsibility | who may import it |
|---|---|---|
| `@lumi/module-contracts` | types only, zero runtime deps | everything, including the dashboard |
| `@lumi/module-kit` | first-party runtime SDK + `/testing` | `modules/**`, `src/**` |
| `@lumi/addon-kit` | addon SDK + `/testing` | `lumi-addons/**` only |
| `@lumi/permits` | permit evaluation, repository, node constants | `src/**`, `modules/**`, `module-kit` |
| `@lumi/db` (subpaths) | host persistence | `src/**` only |
| `@lumi/ui` | cards, panels, media, tables | everything |
| `@lumi/cache`, `@lumi/redis` | host cache and bus | `src/**`, `packages/*` |
| `@lumi/scheduler`, `@lumi/cron` | host scheduling | `src/**` (modules reach them through `services`) |

`apiVersion: 3` reports the addon surface in §2.2: no `db`, `helpers`, `cache`, `redis`, `rpc`.

**⑥ Deletion ledger.** §4: one table, one row per surviving item id, **−41,293** gross deletions, with
the ten double-claims resolved in §4.1.

**⑦ Dashboard RPC (s3 endpoints + s1 router).** One item set (P9): router prefix/origin enforcement → module-owned
`rpcRoutes` (admin routes register with `module: null`) → typed `botRpc.ts` returning `RpcResult<T>` → delete the Prisma
writes → reduce `/security`. `POST /guilds/:id/ensure` lands first so moving the writer cannot create phantom guild rows.

### 8.2 Rejected

| claim | why it loses |
|---|---|
| docs-F7 — "declare `helpers.cache` canonical" | Keeps a second cache entry point beside `ConfigService`; the owner rule is one implementation per concern. `helpers.cache` is deleted with the rest of `helpers`. |
| permits-F3 — "keep `hasPermitAccess` in `@lumi/module-kit`" | It argues from a `.d.ts` that pulls `@lumi/db`; that dependency disappears with `module-contracts-split`, and modules already import `@lumi/permits`. |
| module-kit long-tail — "`defineModule` is an identity function, delete it" | Kept and made to validate. 58 call sites stay unchanged and the zero-compat rule is satisfied by strengthening, not by aliasing. |
| core-F12 / audio-F8 split — "fix the orchestrator" | Five defects in a file that duplicates `ShardingManager`, with no `broadcastEval` and no `session_start_limit` handling. Deleting is cheaper than four correct fixes. |
| db-F2 — "delete the whole scoped-data stack" | `services.data` is the addon storage contract in `apiVersion: 3`. The scopes that do not work (`user`, `global`, 12 dead methods) are deleted; `guild`/`custom` stay. |
| dash-ux F2 — "fix `/music` rendering" | The route is cut: audio control already exists in Discord and the RPC surface stays. Fixing six a11y defects in a page about to be deleted is negative value. |
| dash-design — "keep `TimezoneSelect` if search is non-negotiable" | Search was never a requirement, and a 230-line listbox without keyboard support loses to a native `<select>`. |
| stats F5 — "cache the PNG" | All four canvas renderers are deleted; there is nothing to cache. |
| downloader-F1/F2 — "build a real sandbox" | Owner decision: addons are owner-trusted and in-process. The cheap real parts (install-time allowlist, load-time revalidation, `Bun.plugin onResolve`) are kept; the docs stop claiming isolation. |
| thread-cleaner — "promote to first-party" | The only real defect is the core scheduler key; promotion would invite a command/admin surface that buys nothing and would not fix it. |
| dash-backend F3 — "keep local verify and gate it on `mode`" | The owner's all-writes-via-RPC decision wins: the page becomes a renderer and the grant moves to the bot. Gating keeps a second privileged writer alive. |
| addon-dragme — "keep the redundant `isEnabled` guards for cross-addon coherence" | Coherence with a wrong pattern is still wrong; the guards are deleted in all 11 addons at once. |
| role-menus — "extract a shared group-CRUD service" | The panel that would host it is deleted (P8); the repository becomes moot. The command path is kept. |
| stats — "add stat channels" / "cache voice sessions in Redis" | Not defects; the Map is the correct design and only flush/disable handling changes. |
| taste items: rename `agents/domains/*`, restyle the dashboard landing copy, rename `ModuleRegistry` | No delete, no merge, no bug, no gate. Out of scope by the plan's own rule. |

### 8.3 Do not touch (audited as correct)

| area | status |
|---|---|
| Cache single-flight coalescing | `SingleFlight` semantics are correct; only the global epoch, the metric labels and the L1 TTL budget change (P6). |
| Dashboard guild authorization | The `requireGuildAccess` 403/404 matrix is correct; only the phantom-guild intersection is added (P9). |
| Confessions crypto primitives | AES-GCM, pepper derivation and constant-time compare are correct; only the fallback chain and the AAD binding change (P4/P5). |
| `quote` inbound embed reads | Reading embeds from an inbound message is the documented behaviour; the audit cleared it. |
| Economy ledger atomicity | Postgres-authoritative and atomic; it must never be cached. Only the command-layer windows change (P5). |
| Antinuke `guardFor` predicate and audit ordering | The detection math and the audit-log ordering are correct; the fix is the pre-state, the response fields and the fail-open posture. |
| `permit_*` static customIds | Static and restart-safe by design; this is the model the rest of the panel should copy, not a defect to fix. |
| Stats voice sessions held in a `Map` | Correct design; only the flush cadence and disable transition change. |
| Ticket transcript HTML content | The renderer's output is correct; only the write path (batching, byte cap, upload-only) changes. |

## 9. Migration and rollout

**Database.** Everything is generated by `prisma migrate dev`; the `migrations.ts` gate rejects idempotent DDL. Order:
`2026121x_enablement_single_truth` (rows, then key-strip) → `…_module_data_scope` (nullable `guild_id`, `scope`, partial
uniques) → `…_indexes` (add the rank index, drop 12 duplicates) → `…_economy_settle` (nonce column) → `…_dead_schema`
(two releases after the writers stopped). The `module_data` GC cron and the left-guild purge ship with the scope
migration so growth stops at the same moment rows become correct.

**Enablement.** Additive-first: the rows are written by a migration in the same release that deletes the panel and
manifest switches. There is no second deploy and no dual read.

**Addons.** `apiVersion: 3` is breaking with no v2 branch: the bot hard-fails at discovery on a v2 manifest. Both repos
merge in one window; installed copies in `data/addons` are reinstalled by the downloader at the pinned `version`.
`lumi-addons/tsconfig.json` loses its eight banned path-maps in P0 so a banned import fails typecheck, not just Biome.

**Dashboard.** `ORIGIN`, `PROTOCOL_HEADER`, `HOST_HEADER`, `ADDRESS_HEADER` and `XFF_DEPTH` are required in production
with fail-fast boot; today every CSRF check 403s behind TLS and every rate limit is one shared bucket.

**Rollback shape by phase.** P0, `module-contracts-split`, `db-domain-split` and P10 are code-only reverts. P1 and P5
are additive-then-drop. P7 is atomic across two repos. P9 deletes writes only after the serving route has been live for
one release. P4's permit rewrite is one commit on purpose: a partial revert must not compile.

## 10. Kill list (features not reimplemented)

| feature | one-line reason | evidence it has no owner value |
|---|---|---|
| `security/panic/` | No-op kill switch: `lumi:lock:module:*` has zero readers repo-wide and the dashboard deletes four keys nothing writes. | grep for `lumi:lock:module` across `src/`, `modules/`, `packages/` returns only writers. |
| `security/betrayal/` | Second anti-nuke detection with a second irreversible response; folded into `response:"revoke-trust"`. | Same `guardFor` path as antinuke; no distinct detection logic. |
| role-menu **reaction** style | 20–40 REST calls per post and a per-reaction lookup on every message in the guild. | 830 lookups/s at 1k guilds for a style buttons/select already cover. |
| economy-games `/work` | Collides with core `/work`; `ModuleRegistry.add` drops one by load order. | `modules.ts:941-947` returns `false` + a warn log; the observed payout depends on load order. |
| economy-games `/gameshop` | Second store, second grammar, second inventory. | Core `/shop` survives with the addon's richer item model; two shops to maintain one product. |
| 4 canvas PNG renderers | Text cards already carry the data; `canvas@3` is pinned for decoration. | Only visual tests in the repo assert the deleted artifact; `rank-card.test.ts` is the single consumer. |
| dashboard `/music`, `/stats` | RPC-only value Discord already offers; stats duplicated by the module panel. | 0 `<label>` in 600 lines, emoji-only transport, debug panels behind both routes. |
| `status` presence-controller election | One bot has one presence; N per-guild rows plus an `activatedAt` election is a singleton modelled as a quorum. | `pickController`/`ControllerCandidate`/`getActiveController` exist only to elect the only writer. |
| `multi-lounge` addon | Duplicate VC lifecycle with no ownership, grace, cap, channelDelete or GDPR path; tempvc owns all five. | Per-addon verdict: 1,531 LOC for ~60 useful lines; instant empty-delete and an unnotified kick. |
| promoter custom-status matching | The headline signal can never fire, so the product promise is unreachable. | `GuildPresences` never requested, `PresenceManager:0`, `canConcludeAbsent` always false ⇒ every member `"unreadable"`. |
| booster `share` | 43% of the addon and the source of every rollback path. | Re-shipped later on the ledger; deleting now is cheaper than five rollback paths. |
| `/logging` slash command | Edits the same five fields as the generic panel. | `/logging` is 183 LOC of UI duplication with a divergent validator. |
| 4 module `admin.ts` panels | Never reachable. | No module declares `admin:` and `AdminRegistry.moduleAdmins` is always empty. |
| confessions `authorHash` on cards + `unban hash:` | Links a member's whole history from a public log channel. | Stable per-guild hash printed on every audit card. |
| addon `translate` cache | False privacy claim: the manifest promises nothing is retained while the source text sits in L1+Redis for 10 minutes. | `translate.ts:143-173` writes the text; `deleteForUser` cannot reach cache keys. |

## 11. Unresolved (needs an owner call at execution time)

1. **"All 110 test files" cannot be achieved literally** — 8 are foreign checkouts (6 under `.lumi-audio/nodelink`, 2
   under `data/repos/lumi-addons`), leaving 102 legitimate files. P0 deletes the 8 and the gate becomes a monotonic
   count. If 110 *real* files are required, the §6 list supplies the 8 new ones to add in P0 itself.
2. **Booster `share`** is delete-and-rebuild (−1,700 then +400). s3 and s4 disagree on whether it returns in the same
   phase; the plan assumes same-phase so the feature is not silently lost.
3. **Economy shop ownership** — the addon's item model wins, the core location wins, and there is no dual-read. Guilds
   that configured both shops need an owner-approved mapping script in P5 or they lose the addon's items.
4. **Promoter presence** is deleted as a signal. Restoring presence matching means adding a privileged intent and a new
   matcher: a new feature, not a restoration.

## Appendix A — id → phase index

Every id the four ledgers used is either an item below, an alias in Appendix B, a rejected claim in §8.2, a cleared
area in §8.3, or a killed feature in §10. The eleven addon names from s4's per-addon verdict are not ids: they are
covered one-for-one by the per-addon table in §3.

**P0** (15 items): `tsconfig-include`, `addons-tsconfig`, `biome-includes`, `vitest-scope`, `ci-script`, `gates`, `componentsv2-unenforced`, `health-monitor`, `drift-fix`, `lumiaudio-delete`, `agents4-rewrite`, `str-dash-dep-hygiene`, `scripts-setup-paths`, `dependabot`, `create-scaffolder-noncompliant`.

**P1** (6 items): `enablement-single-truth`, `is-enabled-fail-closed`, `music-env-gate-quadruple`, `silent-module-load-failure`, `loader-available-seeded-before-load`, `config-read-swallows-errors`.

**P2** (22 items): `scheduler-cluster-key`, `orchestrator-unverified`, `shutdown-after-boot`, `duplicate-boot-command-sync`, `command-collision-silent`, `live-eg-work-collision`, `mount-failure-zombie-module`, `commit-module-non-atomic-swap`, `autoupdate-state-unvalidated`, `manifest-non-strict-schema`, `downloader-double-validation`, `semver-dedupe`, `loader-dead-exports`, `concurrency-lock-ignored`, `find-missing-perms-admin`, `module-gate-skipped-in-dm`, `ping-pagination-user-map`, `permit-flow-in-memory`, `modlog-channel-key-fallback`, `scoped-data-optional-services`, `addon-no-revalidation-on-load`, `git-redirect-ssrf`.

**P3** (95 items): `ticket-panel-customid-mismatch`, `ticket-command-wide-permit`, `ticket-thread-visibility`, `ticket-state-cas`, `ticket-orphan-thread`, `perf-tickets-transcript`, `hot-tickets-thread-message`, `module-local-cache-lock-dup`, `customid-length-unbounded`, `multi-string-config-encode`, `module-data-global-scope-fk`, `audio-volume-never-applied`, `audio-commands-no-guards`, `dragme-nodefer`, `dragme-claim-before-ack`, `dragme-voice-first`, `dragme-dead-cards`, `dragme-no-spam-limit`, `thread-lock-strand`, `thread-create-unlocked-write`, `thread-delete-ungated`, `thread-no-preview`, `thread-scan-no-predicate`, `live-status-1min-unreachable`, `live-status-empty-stall`, `corr-status-single-control`, `corr-status-presence-not-restored`, `corr-readthrough-write-delete-race`, `corr-module-data-list-truncation`, `corr-status-cursor-dup`, `perf-status-cache-namespace`, `live-booster-config-fail-destructive`, `live-booster-listrole-truncation`, `corr-booster-partial-member`, `corr-booster-stuck-record`, `corr-booster-full-member-fetch`, `tempvc-stale-panel`, `tempvc-cache-miss-expiry`, `tempvc-owner-race`, `tempvc-no-reconcile`, `role-menu-select-toggle-semantics`, `role-menu-non-atomic-plan`, `temp-role-sweep-race`, `role-menu-stale-slash-copy`, `hot-menu-reaction`, `mod-mass-op-defer`, `mod-case-after-action`, `mod-unlock-overwrite-reset`, `warn-never-closable`, `warn-escalation-else-ban`, `mod-ban-users-mention-parse`, `autorole-run-user-noop`, `autorole-queue-unbounded-retry`, `autorole-immediate-failure-swallowed`, `autorole-pending-unique-race`, `voiceroles-no-reconcile`, `bulkrole-dry-run-default`, `bulkrole-progress-accounting`, `reminders-impossible-cron-silent-drop`, `reminder-claim-uses-remindat-as-lock-time`, `reminder-cleanup-cached-guilds-only`, `afk-nick-restore-lossy`, `stats-voice-session-no-flush`, `stats-voice-session-disable-leak`, `stats-top-next-unclamped`, `stats-boost-events-unrendered`, `perf-stats-render`, `perf-roles-sweeps`, `info-whois-cache-miss`, `leaderboard-unknown-member`, `coh-addon-raw-interaction-listener`, `coh-addon-command-dupes`, `coh-rolementions-top-dup`, `coh-multirole-field`, `corr-rolementions-config-shape`, `corr-rolementions-disable-orphans`, `corr-rolementions-write-before-intent`, `corr-rolementions-permessage-fanout`, `perf-rolementions-perguild-scan`, `perf-rolementions-dead-field`, `perf-confess-listrecent`, `coh-confess-preflight-dup`, `corr-confess-report-swallow`, `activity-check-lies`, `activity-revoke-flap`, `activity-disable-orphans`, `activity-rule-prune`, `utility-silent-truncation`, `utility-language-theatre`, `hot-thread-cleaner-message`, `live-promoter-presence-dead`, `corr-promoter-minute-cron`, `corr-promoter-sweep-cost`, `corr-promoter-silent-sweep-fail`, `corr-promoter-revoke-noop`.

**P4** (40 items): `permit-eval-divergent-bypass`, `permits-no-guild-scope`, `permits-whitelist-escalation`, `permit-schedule-fail-open`, `permit-node-catalog-incomplete`, `whitelist-scope-2`, `permits-no-cache`, `permit-dead-code`, `autocomplete-skip-permit`, `command-guards-3x`, `config-import-unvalidated`, `addon-sandbox-theatre`, `audio-server-unpinned-rce`, `mock-default-allow`, `cache-breaker-swallows-invalidation`, `sec-antinuke-fail-open`, `antinuke-permission-grant-overbroad`, `antinuke-irreversible-quarantine`, `perf-antinuke-audit`, `verification-button-not-captcha`, `nick-self-permit-bypass`, `sec-confessions-pepper-fallback`, `sec-confessions-hash-published`, `sec-confessions-reply-dm-bomb`, `sec-raw-fetch-image`, `sec-rolementions-unauth-dos`, `sec-booster-admin-delete-role`, `sec-booster-blacklist-permit`, `sec-promoter-dangerous-role`, `addon-actor-hierarchy`, `steal-viewchannel`, `translate-privacy-false`, `addon-utility-no-limits`, `sec-dash-origin-proxy`, `sec-dash-verify-address-header`, `sec-dash-hardcoded-redis`, `verify-unauth-grant`, `coh-enforce-permits-copy`, `sec-permit-node-in-copy`, `sec-addon-shared-engine-enforce`.

**P5** (23 items): `economy-daily-cap-race`, `economy-buy-idempotency`, `economy-shop-buy-no-delivery`, `corr-eg-split-debit-credit`, `corr-eg-wallet-divergence`, `corr-eg-shop-faucet`, `corr-eg-stock-no-floor`, `coh-econ-canonical-api`, `coh-shop-single`, `str-eg-merge-games`, `perf-economy-blackjack-sweep`, `gdpr-global-delete`, `addon-gdpr-generic`, `sec-eg-addon-gdpr-wipes-ledger`, `corr-reply-token-scan-erase`, `corr-confess-reported-markers`, `migration-idempotent-ddl`, `module-data-no-gc`, `leveling-rank-index`, `redundant-indexes`, `db-pool-posture`, `dead-schema`, `audio-history-unwritten`.

**P6** (27 items): `module-contracts-split`, `module-kit-lock-delete`, `typed-config-delete`, `db-domain-split`, `module-data-stack-delete`, `module-data-tests-delete`, `cache-facade-delete`, `helpers-codemod-inventory`, `addon-import-ban-cosmetic`, `foundation-delete`, `audio-package-delete`, `cache-split`, `cache-multi-key-delete`, `cache-multi-key-tests`, `cache-fallback-delete`, `cache-invalidation-namespace-mismatch`, `cache-global-epoch`, `cache-l1-ttl-budget`, `cache-metrics-double-count`, `cache-ttl-budget-none`, `blacklist-per-press`, `core-barrel-delete`, `bootstrap-extraction`, `loader-downloader-split`, `transcript-package`, `network-ipv6-parser`, `root-deps-prune`.

**P7** (19 items): `addon-kit-package`, `manifest-v3`, `struct-sdk-split`, `cooldown-claim-quintuplication`, `addon-config-wrapper`, `addon-module-name`, `addon-guards-in-execute`, `coh-addon-wraps-kit`, `addon-role-engine`, `sweep-full-member-fetch`, `activity-member-update-storm`, `addon-mock-harness`, `addon-error-swallow`, `validate-duplicates-manifest-schema`, `multi-lounge-delete`, `struct-eg-booster-promote`, `booster-share`, `manifest-capabilities-inert`, `addon-test-rewrites`.

**P8** (29 items): `dead-module-admin-panels`, `admin-registry-delete`, `panic-delete`, `betrayal-fold`, `shared-helpers-delete`, `canvas-card-renderers`, `config-cache-4-copies`, `typed-config-cache-stale`, `economy-card-delete`, `module-misc-dead`, `one-config-blob-N-surfaces`, `logging-command-delete`, `modlog-case-creation`, `modlog-case-type-global`, `slash-prefix-exec-core`, `canManageRole-2`, `shared-helpers-6`, `dataLifecycle-dup`, `module-local-cache-remainder`, `struct-reminders-domain`, `struct-identity-merge`, `perf-primitive-batcher`, `hot-stats-message`, `hot-logs-message`, `hot-automod-message`, `hot-afk-message`, `hot-leveling-message`, `perf-automod-native`, `module-moves-doc`.

**P9** (15 items): `coh-dash-direct-db-writes`, `coh-dash-rpc-endpoints`, `coh-dash-rpc-silent-fallback`, `coh-dash-actionresult`, `coh-dash-cache-metrics-dup`, `str-dash-rpc-client`, `str-dash-split-features`, `coh-dash-security-dupe-config`, `coh-dash-config-serializer`, `ownerCommands-delete`, `escalation-delete`, `ensure-guild-route`, `ui-dash-guild-access`, `perf-dash-overview-n1`, `str-dash-tests`.

**P10** (38 items): `card-limits-unenforced`, `audio-ui-bypass`, `audio-raw-content`, `card-empty-separator`, `buildSafeActionRows-silent`, `select-empty-placeholder`, `help-truncation`, `prefix-error-public`, `addon-list-unpaginated`, `hub-raw-settings`, `panel-swallowed-errors`, `permit-panel-errors`, `permit-list-2`, `pagination-2`, `status-card-2`, `permit-copy-playbook`, `addon-card-helpers`, `addon-error-cards`, `ui-dead-exports`, `str-dash-drop-music-stats`, `ui-dash-tokens`, `ui-dash-primitives`, `ui-dash-danger-contrast`, `ui-dash-badge-ok`, `ui-dash-form-feedback`, `ui-dash-table-scope`, `ui-dash-tap-targets`, `ui-dash-measure`, `ui-dash-widgets`, `ui-dash-empty-motion`, `ui-dash-nav-authz`, `ui-dash-bot-invite`, `ui-dash-notice-scope`, `ui-dash-forms-lose-input`, `ui-dash-raw-json`, `ui-dash-snowflakes`, `ui-dash-module-list`, `ui-dash-settings-warning`.

**P11** (4 items): `docs-delete`, `scripts-delete`, `docs-rewrite`, `ledger-publish`.

## Appendix B — merged ids (claimed twice, owned once)

| merged id | owning id | why |
|---|---|---|
| `enabled-dual-gate` | `enablement-single-truth` | s1 A and s2 E describe the same 12 keys from opposite ends (panel vs module). |
| `module-own-enabled-flag` | `enablement-single-truth` | s2's name for s1 `enabled-dual-gate`; the migration row is the same. |
| `thread-cluster-sweep` | `scheduler-cluster-key` | s4 A is the addon-side sighting of the core scheduler bug. |
| `permit-gate-dup` | `permit-eval-divergent-bypass` | s1 E is the coherence view of s1 B's security defect. |
| `permit-check-hand-rolled` | `permit-eval-divergent-bypass` | s2 E lists the module wrappers that the canonical item deletes. |
| `permit-eval-nodes-literal` | `permit-node-catalog-incomplete` | the registry item owns node collection and the lint gate. |
| `module-data-l1-scan` | `module-data-stack-delete` | the 1,105-LOC file is deleted once; s1 lists it under perf and under bloat. |
| `struct-betrayal-fold` | `betrayal-fold` | s2 H names the fold that s2 F already schedules as a deletion. |
| `ui-dash-music-a11y` | `str-dash-drop-music-stats` | the route is deleted, so its a11y defects are not fixed. |
| `enablement-default-enabled` | `is-enabled-fail-closed` | s1 A's id for the fail-open negative cache; same item, renamed for what it fixes. |
| `scheduler-cluster-lock` | `scheduler-cluster-key` | s2 C and s4 A both name the defect; the item is the fix. |
| `struct-multi-lounge-fold` | `multi-lounge-delete` | s2 H names the fold; s4 deletes the addon and ports five deltas. |
| `multi-lounge-to-tempvc` | `multi-lounge-delete` | s4 H's path for the same change. |
| `panic-is-a-noop` | `panic-delete` | s2 B's evidence row for the deletion. |
| `config-cache-duplication` | `config-cache-4-copies` | s2 E's name for the same four copies. |
| `struct-transcript-package` | `transcript-package` | s2 H's name; one package. |
| `role-menu-group-crud-dup` | `dead-module-admin-panels` | the divergent CRUD lives in `menu/admin.ts`, which is deleted. |
| `verification-dm-kick` | `verification-button-not-captcha` | one item: the emoji mode is what kicks closed-DM members. |
| `role-helper-fragmentation` | `shared-helpers-delete` | s2 E's id for the `modules/shared/roles.ts` deletion. |
| `mod-mass-op-no-defer` | `mod-mass-op-defer` | same row, abbreviated. |
| `coh-rpc-silent-fallback` | `coh-dash-rpc-silent-fallback` | same item, disambiguated to the dashboard. |
| `live-verify-unauth-grant` | `verify-unauth-grant` | s3 A's id; same route. |
| `coh-role-signal-engine` | `addon-role-engine` | s3 E's coherence view of the engine collapse. |
| `str-eg-booster-promote` | `struct-eg-booster-promote` | s3 H's id; one promotion. |
| `coh-addon-claimcooldown-dup` | `cooldown-claim-quintuplication` | s3 E's three-of-six view of the same five copies. |
| `coh-status-cursor-dup` | `corr-status-cursor-dup` | one item. |
| `coh-addon-kit-functions` | `addon-kit-package` | the function list is the package's export surface. |
| `str-addon-kit` | `addon-kit-package` | s3 H's id for the package. |
| `str-econ-capability` | `coh-econ-canonical-api` | the capability *is* the canonical API. |
| `gdpr-global-delete-in-guild-hook` | `gdpr-global-delete` | s4 B's id; same three call sites. |
| `addon-banned-imports-typecheck` | `addons-tsconfig` | same eight path-maps. |
| `thread-cleaner-stays-addon` | `thread-no-preview` | the verdict is `no promotion`; the work is the command surface plus the core scheduler fix. |
| `CircuitBreaker` | `cache-breaker-swallows-invalidation` | s1 F lists it as a path; the security item owns it. |
| `role-menu-reactions` | `hot-menu-reaction` | same deletion. |
| `canvas` | `canvas-card-renderers` | the dependency leaves with the renderers. |
| `economy-games/shop` | `coh-shop-single` | one shop survives. |
| `booster-roles/share` | `booster-share` | same feature. |
| `requirements/conflicts/capabilities` | `manifest-capabilities-inert` | same manifest fields. |
| `packages/db/tests/module-data.test.ts` | `module-data-tests-delete` | the path is the item. |
| `packages/ui/src/canvas.ts` | `ui-dead-exports` | the file is one of the dead exports. |
| `scripts/sync-prisma.ts` | `lumiaudio-delete` | workaround deleted with the stale checkout. |
| `src/admin/panel/escalation.ts` | `escalation-delete` | the path is the item. |
| `src/core/access.ts` | `permit-eval-divergent-bypass` | the file is one of four evaluators. |
| `lumi-addons/multi-lounge/` | `multi-lounge-delete` | the directory is the item. |
| `modules/security/betrayal/` | `betrayal-fold` | the directory is the item. |
| `lumi-addons/tsconfig.json:29-38` | `addons-tsconfig` | the eight mappings are the item. |

Appendix C — counts: 333 items across 12 phases; 46 merged/aliased ids; 15 rejected claims; 9 cleared areas; 15 killed features.
