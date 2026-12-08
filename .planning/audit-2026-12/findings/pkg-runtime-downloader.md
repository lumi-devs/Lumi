# pkg-runtime-downloader — Module loader + add-on downloader

Scope: `packages/module-runtime/src/*`, `packages/downloader/src/*`,
`docs/developers/addon-security.md`, `agents/architecture/downloader.md`,
`src/core/modules.ts` (mount/unmount/detach only, for teardown proof) | Files: 12 (+3) | LOC: 2521 src read

## Summary (max 6 bullets)

- The "untrusted add-on" sandbox is **not** a sandbox: `fs`, `net`, `http`, `dns`, `tls`, `os` are absent from
  `DangerousBuiltins` and `fetch`/`process` need no import at all. `docs/developers/addon-security.md:26` claims all of
  these are blocked — the doc is false.
- Validation also runs **once, at install time only**. `loader.loadDefinition` imports whatever is on disk, so editing
  an add-on in place after install (or dropping a directory into `data/addons/`) executes unvalidated code.
- SSRF check covers hop 0 only; `isomorphic-git`'s bundled node client follows redirects internally
  (`node_modules/isomorphic-git/http/node/index.cjs:213-236`), so a 302 to `http://169.254.169.254/` is followed.
- Two real install/uninstall bugs: a failed `mount()` leaves the module **loaded** while its row and files are deleted;
  `uninstall()` deletes files even when `unmount()` failed → zombie module serving deleted code.
- Deps-graph and manifest schema are permissive where they must not be: `available` is seeded from *discovered* modules
  (dependents load after a dependency's `onLoad` threw), dependency ranges are unvalidated free strings, Zod objects are
  non-strict (typos silently dropped).
- `loader.ts` (848) and `manager.ts` (760) are god-files with ~95 lines of dead hand-rolled semver; split as
  `manifest` / `loader` and `addon-verify` / `addon-install` / `addon-sync`.

## Findings

### F1 — Static sandbox blocks the wrong builtins: add-ons keep full `fs`/net access
- Severity: critical
- Category: security
- Where: `packages/downloader/src/validate.ts:34-52` (`DangerousBuiltins`), `validate.ts:146`, `docs/developers/addon-security.md:26`
- Problem: the deny-list contains only `bun`, `bun:ffi`, `bun:jsc`, `child_process`, `worker_threads`, `cluster`,
  `inspector`, `module`, `v8`, `vm` (+`node:` forms). `fs`, `fs/promises`, `net`, `http`, `http2`, `https`, `dns`, `tls`,
  `dgram`, `os` all pass — the doc claims they are forbidden. Worse, `fetch` and `process` are globals, so no import needs
  scanning: an add-on can read `data/`, `.env`, `process.env.GIT_TOKEN`, and exfiltrate, with zero findings.
- Fix: invert to an **allowlist** of node builtins actually offered to add-ons (`node:crypto`, `node:path`, `node:util`,
  `node:buffer`, `node:events`, `node:stream`, `node:url`, `node:assert`); everything else rejected unless in
  `RuntimePackages`. Then fix `addon-security.md:26` to match. Decide the real threat model explicitly in the same change:
  either add-ons are owner-trusted (say so in `docs/` and delete the "untrusted" framing) or require process isolation
  (worker/subprocess with a message-passing `ModuleServices`). Do not keep the current half-check.
- Effort: M
- Confidence: high
- Dedupe-key: addon-sandbox-builtin-denylist

### F2 — No runtime enforcement and no re-validation on reload: on-disk tampering executes
- Severity: high
- Category: security
- Where: `packages/module-runtime/src/loader.ts:395-438`, `loader.ts:327-368`, `src/core/modules.ts:912-940`
- Problem: `validateAddon` runs only in `AddonManager.install/updateRepo`. `loader.loadDefinition` imports any entry under
  `data/addons/<name>/`, and `ModuleHost.reload` → `loader.reload` → `loadDefinition` never re-validates. So after a valid
  install, overwriting `index.ts` and calling reload (or dropping a fresh directory into `data/addons/`, which `discover()`
  happily loads at boot) loads arbitrary code with none of the import checks — the entire `validate.ts` investment is
  bypassed. There is also no runtime gate at all (no `Bun.plugin({ onResolve })` for addon paths), so even a passing
  add-on can resolve `@lumi/db` dynamically via a string built at runtime plus `Function`/`globalThis` indirection the
  regexes don't catch.
- Fix: gate in the loader, not the downloader — in `loadDefinition`, when `origin === "addon"`, call
  `validateAddon(dir, { expectedName: manifest.name })` and refuse on errors. Add a `Bun.plugin` `onResolve` that rejects
  any specifier from a file under `data/addons/` that is not on the allowlist (this is the only enforcement that survives
  computed specifiers). Record an install marker (`.lumi-install.json` with version+commit) so operators can see provenance.
- Effort: M
- Confidence: high
- Dedupe-key: addon-no-revalidation-on-load

### F3 — SSRF check covers the first URL only; redirects are followed inside isomorphic-git
- Severity: high
- Category: security
- Where: `packages/downloader/src/git.ts:9-19`, `manager.ts:141`, `network.ts:103-122`
- Problem: `assertSafeRepoUrl` runs once in `addRepo`. The `gitHttp.request` wrapper just forwards to
  `isomorphic-git/http/node`, which follows up to 10 redirects **inside the plugin**
  (`node_modules/isomorphic-git/http/node/index.cjs:213-236`), so the wrapper never sees intermediate URLs and `hostname`/
  protocol are never re-checked. A public HTTPS host that 302s to `http://169.254.169.254/latest/meta-data/` (or to any
  internal service) is fetched with the bot's network position. Cross-origin credentials *are* dropped
  (`redirectRequest`, same file:250-280), so `GIT_TOKEN` does not leak — the SSRF does.
- Fix: pass `fetchOptions: { ...request.fetchOptions, followRedirects: false }` in the wrapper at `git.ts:14` and treat any
  3xx response as an error (`Repository URL redirected; refusing to follow`). If a redirect must be supported, follow it
  yourself in the wrapper, re-running `assertSafeRepoUrl` (and a per-hop IP resolution check) before each hop.
- Effort: S
- Confidence: high
- Dedupe-key: git-redirect-ssrf

### F4 — Failed mount / unmount leaves a live module with deleted files
- Severity: high
- Category: bug
- Where: `packages/downloader/src/manager.ts:301-325`, `manager.ts:448-471`
- Problem: `install()` rolls back by `rm(target)` + row delete when `runtime.mount()` throws, but `mount` calls
  `loader.loadOne` *before* `attach`/`syncCommands` (`src/core/modules.ts:703-730`); a throw after `loadOne` leaves the
  module registered in `loader.modules` with no row and no directory — it disappears from the dashboard and is never
  unmountable. Symmetrically, `uninstall()` wraps `runtime.unmount` in `.catch(... warn ...)` and then deletes the add-on
  dir and row anyway, so a failing unmount produces exactly the zombie state the unmount exists to prevent.
- Fix: in `install()`'s catch, `await this.runtime.unmount(manifest.name).catch(() => undefined)` before removing files. In
  `uninstall()`, let `unmount` failure abort the operation (delete the row only after unmount succeeds); at minimum remove
  the row last *and* skip the `rm` when unmount failed.
- Effort: S
- Confidence: high
- Dedupe-key: mount-failure-zombie-module

### F5 — Dependents load even when their dependency failed; missing deps only warn
- Severity: medium
- Category: bug
- Where: `packages/module-runtime/src/loader.ts:547-553`, `loader.ts:484-504`
- Problem: `loadAll` seeds `available` from *all discovered* modules before any `onLoad` runs, so a module whose
  dependency threw in `onLoad` (or was skipped for version/conflict) still passes `checkDependencies` and loads, calling
  `services.capabilities.get()` against a capability that was never provided. Separately, `reason: "missing"` only logs a
  warning and loads anyway — a silent fallback the invariants forbid, and it means a dependency on an uninstalled add-on
  is indistinguishable from success.
- Fix: add to `available` only after a module's `onLoad` succeeded (drop the pre-seed at 551-553 and the `loadOne` seed at
  533 for deps other than the module itself); treat `missing` as a load failure, or make it explicit per-manifest
  (`"optional": true`) instead of defaulting to "warn and continue".
- Effort: S
- Confidence: high
- Dedupe-key: loader-available-seeded-before-load

### F6 — Add-on swap is `rm` + `rename`, not atomic; crash mid-update loses the add-on
- Severity: medium
- Category: bug
- Where: `packages/downloader/src/storage.ts:76-79`
- Problem: `commitModule` removes the live directory and *then* renames the staging dir into place. Between the two calls
  there is no `data/addons/<name>` at all, and a crash/SIGKILL/OOM in that window leaves an orphan `.staging/*` directory
  while the `DownloaderModule` row still claims the add-on is installed. On the install path there is no backup, so the
  state is unrecoverable except by reinstalling. Same pattern at `manager.ts:374-377` during rollback.
- Fix: rename target aside first (`rename(target, target + ".old")`), then `rename(staging, target)`, then `rm` the old
  copy — the visible window becomes zero and any crash leaves a recoverable `.old`.
- Effort: S
- Confidence: high
- Dedupe-key: commit-module-non-atomic-swap

### F7 — Auto-update state is unvalidated and written read-modify-write without a lock
- Severity: medium
- Category: bug
- Where: `packages/downloader/src/manager.ts:672-704`, `manager.ts:706-713`
- Problem: `getAutoUpdate` spreads `JSON.parse(raw) as Partial<AutoUpdateState>` with no validation, so `enabled: "false"`
  is truthy and `intervalMinutes: NaN`/`0` makes `Date.now() - last < NaN` false — the updater then runs on every scheduler
  tick. `setAutoUpdate` is a non-atomic get→merge→set, so the dashboard toggling `enabled` can silently drop a concurrent
  `lastCheckedAt` write. `autoUpdateRunning` is per-process, so N replicas all run the same update in parallel (competing
  `git fetch` + `rm`/`rename` on the same directories).
- Fix: validate with a Zod schema on read and on write (`enabled` boolean, `intervalMinutes` integer 5…10080); store as a
  Redis hash with `HSET` per field instead of one JSON blob; take a short `SET NX PX` lock around `runAutoUpdate`.
- Effort: M
- Confidence: high
- Dedupe-key: autoupdate-state-unvalidated

### F8 — Manifest schema is non-strict and dependency ranges are unvalidated
- Severity: medium
- Category: bug
- Where: `packages/module-runtime/src/manifest.ts:58-87`, `manifest.ts:74`, `loader.ts:118-138`
- Problem: `z.object` without `.strict()` silently **strips** unknown keys, so a typo'd `"requirement"`/`"dependencie"`
  becomes `[]`/`{}` and the add-on fails much later with an unrelated message — a silent fallback in the one place a hard
  error is cheap. `dependencies` values are `z.string().max(64)`, so `""`, `" "`, `"banana"` and `"*"` are all accepted as
  ranges; in the no-`Bun.semver` fallback, `satisfiesRange` returns `true` for any range whose `split("||")` is empty
  (`loader.ts:128`), i.e. malformed ranges unlock everything instead of failing closed.
- Fix: `.strict()` on `ModuleManifestSchema`, `ConfigFieldSchema` and the capability object; make dependency ranges
  `z.string().refine(v => Bun.semver.satisfies("0.0.0", v) || /^\d/.test(v), "invalid semver range")` (or an explicit
  `validRange` check); make `satisfiesRange` return `false`, not `true`, when the range parses to nothing.
- Effort: S
- Confidence: high
- Dedupe-key: manifest-non-strict-schema

### F9 — Delete the hand-rolled semver implementation (`loader.ts` is 848 lines)
- Severity: low
- Category: bloat
- Where: `packages/module-runtime/src/loader.ts:51-149`
- Problem: `semverApi` reads `Bun.semver` and, when present, `satisfiesRange` never touches
  `parseVersion`/`compareVersions`/`matchesComparator`. The bot only ever runs under Bun (`Bun.spawn`, `Bun.Transpiler`,
  `Bun.semver` elsewhere in this very package stack), so the ~95-line fallback (`51-116` plus the manual branch at
  `118-137`, `normalizeVersionBound` at `140-149`) is dead code that also carries F8's fail-open bug.
- Fix: delete `SemverApi`/`semverApi`/`ParsedVersion`/`parseVersion`/`compareVersions`/`matchesComparator` and the manual
  branch, keeping only `normalizeVersionBound` + a direct `Bun.semver.satisfies` call. loader.ts drops to ~750 lines.
- Effort: S
- Confidence: high
- Dedupe-key: loader-dead-semver-fallback

### F10 — `isActive` is a second name for `isEnabled`; `discoverModule` is test-only; `setEnabled` is async for nothing
- Severity: low
- Category: coherence
- Where: `packages/module-runtime/src/loader.ts:627-635`, `loader.ts:302-309`, `loader.ts:612-625`
- Problem: three overlapping surfaces on one concept. `isActive` (633) is a one-line alias of `isEnabled` (627) yet is the
  name used by every consumer (`src/core/commandGuards.ts:35,134`, `src/core/prefix.ts:21`, `src/core/help.ts:18`,
  `src/core/modules.ts:174,182,891`) while `isEnabled` is used by `src/core/rpc/guilds.ts:42` — same check, two names, so
  readers must diff them. `discoverModule` is referenced only by `packages/module-runtime/tests/loader-lifecycle.test.ts:188,214`.
  `setEnabled` is `async` with no `await`, forcing pointless promise plumbing through callers.
- Fix: keep `isEnabled` only, update the five call sites (grep-able, mechanical); delete `discoverModule` and have its two
  tests use `discover()`; make `setEnabled` synchronous and drop the `void … .catch` in `src/core/modules.ts:610-616`.
- Effort: S
- Confidence: high
- Dedupe-key: loader-isActive-isEnabled-dup

### F11 — Every install/update validates and parses the same manifest twice
- Severity: low
- Category: perf
- Where: `packages/downloader/src/manager.ts:274-281`, `manager.ts:331-350`, `manager.ts:552-570`
- Problem: `install()` runs `validateAddon(source)` (which parses `manifest.json`, walks the tree and runs
  `Bun.Transpiler.scanImports` over every script), then `stageAndInstall` runs the whole thing again on the staged copy,
  then `readManifest(source)` parses the manifest a third time. `updateRepo` does it a fourth time in the pre-flight loop
  and a fifth in `stageAndInstall`. For a repo with N installed modules that is 2N full-tree transpile scans per update.
- Fix: validate the **staged copy only** (it is what gets installed; `validateAddon` already enforces name equality via
  `expectedName`), and have `validateAddon` return the parsed manifest so `install`/`updateRepo` stop re-reading it.
  Requires changing `validateAddon`'s return type from `string[]` to `{ errors, manifest }` — a 3-call-site change
  (`manager.ts`, `scripts/validate-addon.ts:45`, tests).
- Effort: M
- Confidence: high
- Dedupe-key: downloader-double-validation

### F12 — Split the two god-packages; the downloader is 4 unrelated services in one class
- Severity: medium
- Category: bloat
- Where: `packages/module-runtime/src/loader.ts` (848), `packages/downloader/src/manager.ts` (760), `packages/downloader/src/validate.ts` (287)
- Problem: `ModuleLoader` owns discovery, manifest trust, semver, DAG sorting, lifecycle, per-guild enablement and rollback;
  `AddonManager` owns repo CRUD, git, install, uninstall, update+rollback, auto-update and Redis state — four audiences,
  four reasons to change, and the only test seam is a hand-rolled `AddonRuntime` interface
  (`packages/downloader/src/types.ts:55-62`). `validate.ts` is the security-critical part but lives inside the git
  downloader, which is why the loader cannot reuse it (F2).
- Fix: (a) `@lumi/module-manifest` — `manifest.ts` + semver/`checkDependencies`/`checkBotVersionCompatibility` (currently
  buried in `loader.ts`); (b) `@lumi/module-loader` — discovery + DAG + lifecycle only; (c) `@lumi/addon-verify` —
  `validate.ts` + `RequirementRe`, consumed by both the downloader *and* the loader (fixes F2 without a circular dep);
  (d) inside `@lumi/downloader`, split `manager.ts` into `repos.ts` (add/remove/list/update-repo shell), `install.ts`
  (install/uninstall/stage), `sync.ts` (update/rollback/autoUpdate) on a shared `SerialQueue` extracted from
  `manager.ts:90-97`. No new frameworks, no new deps.
- Effort: L
- Confidence: medium
- Dedupe-key: split-runtime-downloader

## Deletion candidates (table)

| path | reason | risk |
| --- | --- | --- |
| `packages/module-runtime/src/loader.ts:51-137` | hand-rolled semver fallback; `Bun.semver` always present | none (delete with F8's fail-open branch) |
| `packages/module-runtime/src/loader.ts:302-309` (`discoverModule`) | only caller is `tests/loader-lifecycle.test.ts` | low — rewrite 2 tests to `discover()` |
| `packages/module-runtime/src/loader.ts:229-235` | `resolveModuleServices` fallback branch never runs: `src/core/modules.ts:590-594` always installs a resolver | low — make resolver required in `ModuleLoaderOptions` |
| `packages/module-runtime/src/loader.ts:633-635` (`isActive`) | pure alias of `isEnabled`; rename 5 call sites | low |
| `packages/module-runtime/src/loader.ts:171-179` `.module` field on `DependencyIssue` | never read by any caller | none |
| `packages/downloader/src/fs.ts:4` re-export | `export { isMissingPath }` shim; both callers import `@lumi/module-runtime` anyway | none |
| `packages/downloader/src/network.ts:20-62` | hand-rolled IPv6 parser; `node:net` `BlockList.addSubnet('fc00::','7'/'fe80::','10')` does this natively | medium — add a test with `::ffff:127.0.0.1` before deleting |
| `packages/downloader/src/storage.ts:47-61` `copyModule` public | only `stageModule` + one test use it | low — make private, keep behaviour test via `stageModule` |
| `packages/downloader/src/storage.ts:85` `timeoutMs` param | never overridden by any caller | none |
| `packages/downloader/src/git.ts:21` `redact` export | only test uses the export; make module-private and test through `clone` errors | low |
| `data/addons/.staging/*`, `data/addon-backups/*` | no GC path at all: a SIGKILL mid-install leaves `.staging` forever, backups survive a crash before cleanup | n/a — add boot-time sweep |

## Do-not-touch

- In-process add-on loading is deliberate (`agents/architecture/downloader.md:111`): "Add-ons are not sandboxed. They run
  in-process." That is a *decision*, not a bug — F1/F2 ask to make the decision honest and enforce it, not to add a
  runtime sandbox package.
- `LoadedModule.guildsDisabled` is an in-memory cache of `GuildModule` truth, not a second source: it is only mutated via
  `setEnabled` from `src/core/modules.ts` pub/sub invalidation and from `mount`/`reload` DB reads. Do not "fix" it into
  another table.
- `AddonManager.run()` (`manager.ts:90-97`) deliberately serialises every mutating op in one promise chain; the chained
  `.then(task, task)` is correct (a failed op must not poison the queue). Only the *reads* bypassing it is a (minor) issue.
- Per-guild `GuildModule` gating of add-on commands/listeners is correct: `ModuleHost.attach` wraps listeners with
  `isActive` and skips guild-less events (`src/core/modules.ts:895-905`).
- `RequirementRe` (`validate.ts:8-9`) does block `file:`/`git+https:`/`workspace:`/`npm:` aliases, because the version
  char-class excludes `:` and `/`. Tighten it to `semver.validRange` for clarity, but it is not currently exploitable.

## Long tail

- `docs/developers/addon-security.md:26` documents 18 blocked builtins; code has 12 — invert (F1). `:23` claims hidden
  directories are scanned; `walk` does recurse into them, so that part is true.
- `validate.ts:258-269` blocks vendored `package.json`/`.npmrc`/`bunfig.toml` at the add-on **root only**; a nested
  `sub/package.json` is copied and changes resolution/`type` for that subtree. Check recursively or ignore nested manifests.
- `manager.ts:217-259, 474-495, 672-694` read paths bypass `run()`, so the dashboard can render a half-installed add-on
  (row present, `mount` not finished). Route reads through the queue or add an `installing` flag.
- `manager.ts:552-570` pre-flight `assertNoConflicts` calls `prisma.downloaderModule.findMany()` **per module** — N+1; hoist
  the query out of the loop.
- `EntryPathSchema` (`manifest.ts:41-56`) accepts `.tsx`/`.jsx` for bundled modules; the loader never transpiles JSX
  differently and no bundled module uses it. Restrict to `[cm]?[jt]s` unless a JSX module exists.
- `loader.ts:44-49` bumps a global `importGeneration`, so every reload permanently retains the previous module instance in
  Bun's module cache. After N relaunches on a long-lived process, N copies of add-on code are resident. Cache-bust by
  content hash or accept and document a reload budget.
- Untested and worth adding: `updateRepo` rollback when `runtime.reload` throws for module 2 of 3;
  `install` → `mount` throws → module is not left in `loader.modules` (would fail today, F4); `validateAddon` rejects
  `import fs from "node:fs"` (would fail today, F1); `loadAll` with a dependency whose `onLoad` throws (F5); manifest with
  an unknown key is rejected (F8); a repo URL that 302s to a private IP is refused (F3).
