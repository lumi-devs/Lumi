# root-tooling — Root config, CI, Docker, verification coverage

Scope: `package.json` (root + `apps/dashboard` + 14 `packages/*`), `bunfig.toml`, `tsconfig.json`, `biome.json`, `.prettierrc.json`, `.prettierignore`, `vitest.config.ts`, `Dockerfile`, `.dockerignore`, `docker-compose.yml`, `flake.nix`, `shell.nix`, `.env.example`, `Taskfile.yml`, `scripts/**`, `.github/workflows/ci.yml`, `monitoring/**`, `apps/dashboard/{package,tsconfig,Dockerfile}` | Files: 58 | LOC: 4694

## Summary (max 6 bullets)

- The documented verification triple (`typecheck` / `biome check src/ packages/` / `test`) covers **none** of `modules/`, `scripts/`, `tests/`, `apps/dashboard`, 23 `.svelte` files, or root config files. `biome.json` would cover most of them, but the documented command narrows the CLI scope back down; `.svelte` and `data/addons/**` are covered by nothing, ever.
- The addon security rule (`noRestrictedImports` on `@prisma/client`, `@lumi/db`, `@lumi/redis`, `ioredis`) only applies to `modules/**`; the directory where untrusted addons actually land — `data/addons/**` — is not in `biome.json`'s `includes` at all. That invariant is machine-unenforced today.
- `tsc` has no `include`, so it typechecks the gitignored runtime dirs: 103 untracked addon files locally, 0 in CI. Local `typecheck` ≠ CI `typecheck`.
- 110 `.test.ts` on disk, 102 collected. 6 NodeLink tests and 2 addon tests never run; no coverage threshold exists, so the uploaded coverage number cannot fail the build.
- 4 runtime deps have zero import sites (`opusscript`, `libsodium-wrappers`, `@distube/ytdl-core`, `@discordjs/voice`); 14 workspace packages advertise a `dist/` that is never built and never exists.
- Two formatters, neither enforced; three overlapping entry points (flake / `shell.nix` / `Taskfile` / bun scripts) with three different definitions of "verified"; `monitoring/` is wired to nothing.

## Findings

### F1 — Make the documented verification commands cover the whole repo
- Severity: critical
- Category: test
- Where: `tsconfig.json:45`, `biome.json:9-16`, `package.json:11-12`, `AGENTS.md:99-103`
- Problem: `AGENTS.md` §4 tells every agent to run `tsc --noEmit`, `biome check src/ packages/`, `vitest run`. `tsconfig.json` excludes `apps/dashboard`, so `bun run typecheck` never sees `apps/dashboard/src/**` or `apps/dashboard/tests/**` (the latter is not in the dashboard tsconfig either — `include: ["src","vite.config.ts"]`). `biome check src/ packages/` passes explicit CLI paths, which *narrow* `files.includes` and silently drop `modules/**`, `scripts/**`, `tests/**`, `apps/dashboard/src/**`. And nothing anywhere lints the 23 `.svelte` files (biome `includes` is `*.ts` only) or root-level `prisma.config.ts` / `vitest.config.ts`. Net: module authors following the doc get zero lint on their own module.
- Fix: (a) `biome.json` `includes` += `"*.ts"`, `"apps/dashboard/**/*.svelte"`, `"data/addons/**/*.ts"`, `"data/addons/**/*.svelte"`; (b) change `package.json` `lint` to `biome check .` (single source of truth, config not CLI paths); (c) replace `tsconfig.json`'s `exclude` with `"include": ["src", "packages", "modules", "tests", "scripts", "*.ts"]` and `"exclude": ["node_modules","dist","build","data","apps/dashboard",".lumi-audio"]`; (d) add `dashboard:typecheck` to the AGENTS.md triple and make it include `tests`; (e) add `"lint": "biome check ."` to CI (already `bun run lint`) plus a `shellcheck scripts/*.sh` step.
- Effort: S
- Confidence: high
- Dedupe-key: verification-triple-scope-gap

### F2 — Enforce the addon import ban where addons actually live
- Severity: critical
- Category: security
- Where: `biome.json:44-63` (override `includes: ["modules/**/*.ts"]`), `biome.json:9-16`, `packages/module-runtime/src/manifest.ts`
- Problem: The `noRestrictedImports` guard — the only machine enforcement of "addons are untrusted, no `@prisma/client` / `@lumi/db` / `@lumi/cache` / `@lumi/redis` / `ioredis` / `@lumi/module-runtime` / `@lumi/downloader`" — is scoped to `modules/**`. Third-party addons are installed under `data/addons/` (`scripts/link-addon.ts:49`, `data/addons/confessions/*` exists on disk), which is outside `biome.json` `files.includes`, so `biome check .` never opens them. The ban also omits `@lumi/module-runtime` and `@lumi/downloader`, which `AGENTS.md` §2 explicitly bans for addons.
- Fix: add a second override `{ "includes": ["data/addons/**/*.ts"], "linter": { "rules": { "style": { "noRestrictedImports": { "level": "error", "options": { "paths": { …all 7 banned modules… } } } } } } }`; add `"data/addons/**/*.ts"` to `files.includes`. Better: make `addon:validate` (`scripts/validate-addon.ts`) the gate and call `biome check --config-path` on the addon dir at install time so addons are rejected at install, not at CI.
- Effort: S
- Confidence: high
- Dedupe-key: addon-import-ban-unenforced

### F3 — Give tsconfig an explicit include so typecheck stops reading runtime data
- Severity: high
- Category: bug
- Where: `tsconfig.json:1-45` (no `include`), `.gitignore:5` (`data`)
- Problem: With no `include`, tsc walks everything not excluded. `tsc --noEmit --listFilesOnly` resolves 1167 files, of which **103** are under `data/addons/**` and `data/repos/lumi-addons/**` — gitignored, untracked, machine-specific, and belonging to a different repo (`CROSS: lumi-addons`). A broken addon therefore reddens core `bun run typecheck` locally but not in CI, and adding a dep-carrying addon drags its own `node_modules` into core type resolution.
- Fix: as in F1(c) — explicit `include`, drop `data`/`.lumi-audio` entirely. `.lumi-audio` is already skipped only by accident (tsc skips dot-directories).
- Effort: S
- Confidence: high
- Dedupe-key: tsconfig-no-include-data

### F4 — Collect the 8 orphaned test files and gate coverage
- Severity: high
- Category: test
- Where: `vitest.config.ts:15-21`, `bunfig.toml:1-5`, `package.json:16-18`
- Problem: `include` is `tests|packages/*/tests|modules/**/tests|apps/*/tests` → **102 of 110** `.test.ts`. Never collected: 6 under `.lumi-audio/nodelink/src/**` (plus 1 at `.lumi-audio/nodelink/...`), and `data/repos/lumi-addons/{utility,status}/tests` (excluded on purpose at `vitest.config.ts:21`). `coverage` has no `thresholds`, so `test:coverage` cannot fail. Separately, `bunfig.toml`'s `[test]` block (`coverageReporter = lcov`, `pathIgnorePatterns`) is dead config — every script and CI invocation goes through vitest, which writes `cobertura`; if anyone runs `bun test` they get a different suite and a coverage file CI never reads.
- Fix: delete `bunfig.toml` (nothing else uses it) — or keep it and make `bun run test` use `bun test`. Add `"include": ["**/*.test.ts"]` with `"exclude": ["node_modules","data/**",".lumi-audio/**"]` to the *vitest* config, or drop the nodelink dir in favour of the packaged audio server. Add `coverage.thresholds: { lines: 60, statements: 60 }` (measure first, then set) so CI can fail.
- Effort: M
- Confidence: high
- Dedupe-key: vitest-glob-gaps

### F5 — Delete 4 unused runtime deps and move phantom deps home
- Severity: high
- Category: bloat
- Where: `package.json:40-54`, `packages/downloader/package.json:11-19`
- Problem: Import-site counts across `src/ packages/ modules/ apps/ scripts/ tests/`:
  | dep | `from "dep"` sites | verdict |
  |---|---|---|
  | `canvas` | 4 (`modules/{economy/balanceCard,economy/shopCard,leveling/rankCard,stats/statsCard}.ts`) | keep (`--external canvas`) |
  | `shoukaku` | 4 (`modules/community/audio/{lavalink,player,search,index}.ts`) | keep |
  | `isomorphic-git` | 2 (`packages/downloader/src/git.ts`) | keep, but declare in `packages/downloader` |
  | `makeitaquote` | 0 static (`modules/community/quote/render.ts:5` resolves a string at runtime) | keep, but it is a *module requirement* (`modules/community/quote/manifest.json:11`) not a bot dep |
  | `opusscript` | **0** | delete |
  | `libsodium-wrappers` | **0** | delete |
  | `@distube/ytdl-core` | **0** | delete |
  | `@discordjs/voice` | **0** | delete |
  Also `packages/downloader` uses `isomorphic-git` and `packages/module-kit` uses `zod` (4 files) yet neither is declared there — they resolve by hoisting from the root, so the workspace graph lies about ownership.
- Fix: `bun remove opusscript libsodium-wrappers @distube/ytdl-core @discordjs/voice`. Add `isomorphic-git` → `packages/downloader/package.json`, `zod` → `packages/module-kit/package.json`. Move `makeitaquote` to a root dep only if the quote module ships enabled by default, else rely on its `manifest.json` `requirements` install path.
- Effort: S
- Confidence: high
- Dedupe-key: unused-deps-zero-importers

### F6 — Drop the fictional `dist` contract from the 14 workspace packages
- Severity: high
- Category: coherence
- Where: `packages/*/package.json:4-13` (14 files, e.g. `packages/ui/package.json:4-13`, `packages/downloader/package.json:4-13`)
- Problem: Every package declares `"main": "dist/index.js"`, `"types": "dist/index.d.ts"`, `"exports": {".": "./dist/index.js"}` and `"scripts": {"build": "tsc"}`. No package has a `tsconfig.json` and **no `packages/*/dist` exists or is ever produced** — `bun run build` only builds `src/index.ts`, and there is no `workspaces` build step. `tsc` in a package dir therefore runs the *root* `tsconfig.json` (`noEmit: true`) and silently emits nothing. Everything resolves only because both `tsconfig.json` `paths` and `vitest.config.ts` aliases point at `src`, so the `main`/`exports` fields are load-bearing fiction that would break any real consumer.
- Fix: delete `main`, `types`, `exports`, and the `build`/`typecheck`/`test` scripts from all 14 `packages/*/package.json`; keep only `name`, `version`, `private`, `dependencies`. Source-only workspace packages are correct here. If you ever want real builds, add per-package `tsconfig.json` with `composite`/`outDir` — but nothing needs it.
- Effort: S
- Confidence: high
- Dedupe-key: packages-fake-dist

### F7 — Pick one formatter and run it in CI
- Severity: medium
- Category: coherence
- Where: `biome.json:18-20` (`formatter.enabled: false`), `package.json:14-15,59,62`, `.prettierrc.json:1-3`, `Taskfile.yml:78-86,109-116`, `.github/workflows/ci.yml:44-45`
- Problem: Biome formats nothing (`formatter.enabled: false`) and Prettier is the only formatter — but CI runs only `bun run lint` (biome lint) and never `format:check`, so format is unenforced everywhere. Meanwhile `Taskfile` `ci` runs `lint:fix` **then** `format:check`, which is guaranteed to fail whenever biome's `--write` touches a file (`task ci` is not the pipeline CI runs). `.prettierignore` also doesn't scope Prettier: `bun run format` rewrites all `.ts`/`.json`/`.md` even though the repo treats Biome as the TS authority, producing churn on files no CI job checks.
- Fix: keep both but scope them hard — `biome.json` `formatter.enabled: true` for `*.ts` (its own formatting is authoritative), `.prettierignore` = `**` + `!apps/dashboard/src/**/*.svelte` (Prettier exists only because Biome cannot format Svelte), add `bun run format:check` as a CI step in `lint-and-typecheck`, and delete `format:check` from `Taskfile.yml:113`. Delete `.prettierrc.json`'s `plugins` entry only if the Svelte plugin is dropped too.
- Effort: S
- Confidence: high
- Dedupe-key: prettier-biome-unenforced

### F8 — Fix the bot image contents and the compose/CI image-name mismatch
- Severity: high
- Category: bug
- Where: `Dockerfile:13-15,18-19,29-36`, `.dockerignore:1-45`, `docker-compose.yml:2`, `.github/workflows/ci.yml:23-25`, `package.json:24`
- Problem: Four separate defects in the same path. (1) `COPY . .` brings `apps/dashboard` (8.4 MB, incl. `src/`) into the bot build even though `.dockerignore` only excludes its subdirs — a bot image should never contain dashboard source. (2) The runtime stage copies `/app/src` (528 KB) although `dist/index.js` is a verified self-contained bundle: the only dynamic imports in it are `crypto` and `zlib-sync`, and `src/admin/panel/*.ts` appear only as `//` comments — so `src/` is dead weight (keep `packages/` + `tsconfig.json`, which module entries need for `@lumi/*` resolution). (3) CI pushes `ghcr.io/${github.repository}-bot` (i.e. `…/lumi-v2-bot`) while `docker-compose.yml:2` pulls `ghcr.io/lumi-devs/lumi-bot` — the compose default can never resolve to what CI publishes. (4) `package.json:24` runs `docker build --format docker`, which is not a `docker build` flag (it belongs to `buildx build`); the script cannot work as written.
- Fix: add `apps/dashboard` to `.dockerignore` (Dockerfile never builds it) and `COPY` only the dirs the runtime needs; drop `COPY --from=base /app/src`; set `IMAGE_NAME: lumi-devs/lumi` in CI or change compose to `${IMAGE_NAME}` resolved from the same env — pick one repo slug; replace `--format docker` with `docker buildx build --output type=docker` (or just drop the flag).
- Effort: M
- Confidence: high
- Dedupe-key: docker-image-name-and-contents

### F9 — Delete or wire `monitoring/`
- Severity: medium
- Category: bloat
- Where: `monitoring/prometheus.yml:5-8`, `monitoring/prometheus-config.yml:1-10`, `monitoring/alerting/rules.yml`, `monitoring/grafana/**`, `docker-compose.yml:29-199`
- Problem: `docker-compose.yml` has no prometheus, grafana, alertmanager or node-exporter service and never mounts `monitoring/` — `grep -n monitoring docker-compose.yml` is empty. So `bot:9090` (which does exist: `src/index.ts:298-300` serves metrics) is scraped by nobody. The directory is also internally inconsistent: `prometheus.yml` references `/etc/prometheus/alerts.yml` while the file on disk is `monitoring/alerting/rules.yml`; `prometheus-config.yml` is a *Kubernetes ConfigMap* with `kubernetes_sd_configs` and a different scrape interval (30s vs 15s) — two mutually exclusive deployment models, neither executed, and no k8s manifests exist anywhere in the repo to consume the ConfigMap.
- Fix: pick one. If compose is the deployment target, add `prometheus`/`grafana` services to `docker-compose.yml` mounting `monitoring/prometheus.yml` (fix the alerts path) + `monitoring/grafana/provisioning`, then delete `prometheus-config.yml` and `monitoring/grafana/dashboards/*.json` if the dashboards aren't provisioned by `lumi.yml`. Otherwise delete `monitoring/` wholesale — an unwired dashboard JSON is not documentation.
- Effort: M
- Confidence: high
- Dedupe-key: monitoring-unwired

### F10 — Collapse the four entry points into one
- Severity: medium
- Category: coherence
- Where: `flake.nix:14-43`, `shell.nix:1-28`, `Taskfile.yml:1-137`, `package.json:10-39`, `scripts/dev.sh:1-50`
- Problem: Four ways in, none authoritative. `flake.nix` (no `cairo`/`pango`) and `shell.nix` (channel `<nixpkgs>`, `nodejs_24`, full canvas toolchain) produce *different* dev environments — canvas builds under one and not the other. `Taskfile.yml` contains zero logic: every task is `{{.BUN}} run <same-script>` (packages ↔ Taskfile are 1:1 for 20 tasks), plus `up/down/reset/logs` that duplicate `docker compose` and `scripts/dev.sh` (which is itself a wrapper around the same four compose commands). `task ci` disagrees with the real pipeline (see F7), and nothing in `README.md`/`SETUP.md` mentions `task` — the documented flow is `nix develop` + `bun run`.
- Fix: delete `shell.nix` and `Taskfile.yml`; add `scripts/dev.sh`'s `--build/--logs/--migrate` flags to a single `scripts/compose.ts` (or `package.json` `"stack"` script). Pin the canvas toolchain in `flake.nix` so the mandated `nix develop` can actually build `canvas`, and make that the only environment.
- Effort: S
- Confidence: high
- Dedupe-key: entrypoint-overlap

### F11 — Give compose real resource limits and stop disabling read-only for stateful services
- Severity: medium
- Category: security
- Where: `docker-compose.yml:13-27,48-58,80-89,150-153`
- Problem: No service declares `mem_limit`/`cpus`/`pids_limit` — the `x-hardening` anchor covers `cap_drop`, `read_only`, logging and restart, but a runaway bot or a canvas render loop can exhaust the host. `postgres` and `redis` opt out of `read_only` (correct) yet keep `cap_drop: ALL` plus a hand-rolled `cap_add` list, which is weaker than a plain image default; `migrate` runs `read_only: false` with `cap_drop: ALL` but the whole image, meaning the one-shot migration container has write access to the image filesystem. `tmpfs /tmp:exec` on the bot is required (canvas), but `:exec` on `postgres`/`redis` `/tmp` is not, and exec-on-tmpfs partially defeats `no-new-privileges`.
- Fix: add `mem_limit`/`cpus` per service (bot ~1 GB, postgres/redis ~512 MB, dashboard ~512 MB); drop `:exec` from the postgres and redis tmpfs mounts; for `migrate` set `read_only: true` with a writable `tmpfs: /app/node_modules/.prisma` + `/.cache`.
- Effort: S
- Confidence: medium
- Dedupe-key: compose-no-resource-limits

### F12 — Delete `scripts/dev.sh`
- Severity: low
- Category: bloat
- Where: `scripts/dev.sh:1-50`, `Taskfile.yml:9-38`, `package.json:33`
- Problem: `dev.sh` re-implements `docker compose up --build|--migrate|--logs`, none of which `bun run dev:bot` (the documented dev loop) uses; it is referenced by nothing (`Taskfile` doesn't call it, `README`/`SETUP` don't either) yet keeps its own `.env` existence check and URL banner. Its `--logs` branch uses `docker compose up` without `-d` while the banner claims background mode.
- Fix: delete `scripts/dev.sh`. Compose users type `docker compose`.
- Effort: S
- Confidence: high
- Dedupe-key: dev-sh-dead

## Deletion candidates (table)

| path | reason | risk |
|---|---|---|
| `scripts/dev.sh` | unreferenced compose wrapper; duplicates Taskfile + compose (F12) | none |
| `Taskfile.yml` | 1:1 passthrough to bun scripts; `ci` task diverges from real CI (F10) | low — undocumented in README/SETUP |
| `shell.nix` | competing dev shell without `prisma-engines`/`biome` env; flake is the mandated one (F10) | low |
| `bunfig.toml` | dead `[test]` config; vitest owns test+coverage (F4) | none |
| `.prettierrc.json` + `.prettierignore` | only needed for `.svelte`; restrict to that or delete with Prettier (F7) | low |
| root deps `opusscript`, `libsodium-wrappers`, `@distube/ytdl-core`, `@discordjs/voice` | 0 import sites (F5) | low — verify no dynamic `require` in addons |
| `monitoring/prometheus-config.yml` | k8s ConfigMap for a repo with no k8s manifests (F9) | none |
| `main`/`types`/`exports`/`build`/`typecheck`/`test` keys in `packages/*/package.json` (14 files) | point at a `dist/` that never exists; root tsc silently no-ops (F6) | none — all resolution goes through tsconfig paths |
| `package.json` `test:watch`/`test:coverage` `cd` dance | replace with a single `vitest` + a `pretest` hook (F1) | low |

## Do-not-touch

- `canvas` + `--external canvas` (`package.json:23`) — intentional native dep; runtime image installs `cairo`/`pango` and `font-noto` for it (F1 rationale, not a deletion target).
- `makeitaquote` — 0 static imports is correct: `modules/community/quote/render.ts:5` resolves `"makeitaquote"` from a string and `manifest.json:11` declares it as a requirement, per the addon contract. Do not "fix" the missing import.
- `undefined` `apps/dashboard/node_modules/.bin/*` invocations in root scripts — works because the dashboard is a workspace with hoisted `.bin`; ugly but not a defect worth churn.
- `bun@1.4.4` pinning across `engines`, `packageManager`, CI `BUN_VERSION`, and both Dockerfiles — consistent on purpose (supply-chain reproducibility).
- `vitest.config.ts` `exclude: ["data/repos/**"]` — deliberate: the addon repo is a separate checkout with its own suite (see F4 for the local-only typecheck side of the same dir).
- `docker-compose.yml` `read_only: false` on `postgres`/`redis` — required; only the `:exec` tmpfs and missing limits are the issue (F11).
- `tsconfig.json` `paths` incl. `@lumi/module-kit/testing` → `src/testing.ts` — load-bearing for the module test contract.
