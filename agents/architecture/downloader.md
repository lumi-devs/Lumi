# Add-on downloader

Package: `@lumi/downloader` (`packages/downloader`). Tracks git repositories,
installs flat add-on modules into `data/addons/<module>`, and keeps them up to
date.

## Storage layout

| Path                          | Contents                                       |
| ----------------------------- | ---------------------------------------------- |
| `data/repos/<repo>`           | Shallow clone of a tracked repository          |
| `data/addons/<module>`        | Installed add-on (loaded by the module loader) |
| `data/addon-backups/<module>` | Copy used to roll back a failed update         |

Repositories and installs are recorded in Prisma: `DownloaderRepo` and
`DownloaderModule`. `DownloaderModule.name` is the primary key, so an add-on can
be installed only once.

## Repository management

`AddonManager` (constructed in `src/index.ts`):

- `addRepo(name, url, branch)` — validates an HTTPS URL and a lowercase repo
  name (blank names are derived from the URL), shallow-clones into
  `data/repos/<name>`, records the HEAD commit.
- `removeRepo(name)` — refuses while add-ons from that repo are installed.
- `listRepoModules(name)` — reads each top-level directory with a manifest;
  one directory per add-on, manifest at its root.
- `listFindings()` — runs the same validator the installer uses against every
  installed add-on and returns `{ name, blocked, advisory, reasons }` per add-on.
  The `/lumi` Add-ons list uses it to show blocked and advisory counts; it never
  changes state.
- `updateRepo(name)` — fetches the branch, checks out the new HEAD, validates
  every installed module, applies the update, and rolls back on failure.

Git access uses `isomorphic-git` (`isomorphic-git/http/node`) over HTTPS with
SSRF host/IP validation and `origin` URL verification. Private repositories
authenticate with `GIT_TOKEN` (`GIT_USERNAME` defaults to `x-access-token`),
and tokens are redacted from errors and logs. Commit signatures are not
verified.

## Install flow

`install(repoName, moduleName)`:

1. Refuse when the name belongs to a bundled module or another repository.
2. Copy the add-on into `data/addons/.staging/<module>-<uuid>` (skipping
   `node_modules` and `.git`; symbolic links are rejected).
3. Validate the staged copy once and keep the parsed manifest for the rest of
   the install.
4. Refuse when `manifest.conflicts` overlaps an installed add-on.
5. Install `manifest.requirements` with
   `bun add --production --ignore-scripts --no-save`.
6. Swap the staged copy into `data/addons/<module>` (see below), insert the
   `DownloaderModule` row, then mount the module through `AddonRuntime.mount`.
7. When `mount` throws, unmount first, then remove the files and the row; a
   failed mount never leaves a loaded module behind.

`commitModule` never deletes before it has a replacement: it renames the live
directory to `<module>.old`, renames the staged copy into place, and only then
removes `.old`. A crash in that window leaves a recoverable `.old` directory.

`uninstall(name)` unmounts the module first and aborts when the unmount throws;
only then does it remove the directory, the backup, and — last — the row.

## Updates

`updateRepo` is all-or-nothing:

1. Fetch and compare the remote head with the recorded commit.
2. Check out the new head.
3. Parse the manifest of every installed module from that repo and check for
   conflicts (pinned modules are skipped). The tree itself is validated on the
   staged copy in step 4, not twice.
4. Back up each module, stage and validate its copy, install requirements, swap
   it into place, update the row, and reload it through `AddonRuntime.reload`.
5. On any failure, restore every backed-up module, reload the restored copies,
   return the repo to the previous commit, and report the failure.

Auto-update state lives in Redis as a hash under `lumi:addons:autoupdate:state`
(`enabled`, `intervalMinutes`, `lastCheckedAt`), one field per write, validated
with Zod on read and on write. `autoUpdate()` takes a `SET NX PX` lock under
`lumi:addons:autoupdate:lock` so replicas do not update the same directories in
parallel; a scheduler job checks every minute and runs it once the interval has
elapsed. Successful and failed runs are reported to bot owners through
`AddonManagerOptions.notify`.

## Validation

`validateAddon(dir, { expectedName?, installed? })` returns structured findings
instead of a string list:

```ts
{ blocked: AddonFinding[], advisory: AddonFinding[], manifest: ModuleManifest | null }
```

`blocked` findings stop an install or a load; `advisory` findings are guidelines
that are shown (install card, CLI) and logged, never enforced. Each finding
carries `{ severity, code, reason }`.

Blocked:

- an unparsable `manifest.json`, or a `name` that does not match
  `expectedName` when the caller supplies one;
- `entry` missing, not a script, or resolving outside the add-on directory;
- relative imports that escape the add-on directory;
- symbolic links, unsupported file types;
- a `requirements` entry that is not a registry package spec;
- vendored `node_modules`, `package.json`, `.npmrc`, `bunfig.toml` in a
  pre-install tree (`installed: false`, the default).

Advisory:

- builtins outside the guideline allowlist (`crypto`, `path`, `util`, `buffer`,
  `events`, `stream`, `url`, `assert`, `bun:test`) — the checks never sandbox
  anything;
- internal `@lumi/*` imports and requirements;
- bare imports that are neither a host runtime package nor listed in
  `requirements`;
- computed `import()`/`require()` specifiers and `import.meta.require`;
- hard links, an uninspectable path, a manifest name that differs from the
  directory name.

The loader runs the same check for `origin === "addon"` on every discover and
reload (`ModuleLoader.setAddonValidator`), so editing an add-on in place cannot
skip it.

Directory discovery stays flat for add-ons: `data/addons/` is scanned at depth 1
only, while bundled modules may be grouped in category directories up to depth 4.

When reloading an add-on or module via `reload(moduleName)`, the runtime
re-reads and validates the fresh `manifest.json` from disk, safely disposes
previous event listeners, and remounts clean state.

Storage paths for repos, add-ons, and backups only accept names matching
`^[a-z][a-z0-9-]*$`; repository URLs must be absolute `https:` URLs without
embedded credentials.

## Rules

- Add-ons are not sandboxed. They run in-process with the bot's permissions.
- Only bot owners (`OWNER_IDS`) can manage repositories and installs.
- Git repositories only; no npm or local sources.
- Keep `manifest.json` the only source of add-on metadata.
- Never write outside `data/repos`, `data/addons`, and `data/addon-backups`.
