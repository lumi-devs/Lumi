# Packaging and distributing an add-on

An add-on ships as one directory with a validated manifest, an entry file, and optional supporting
files. This page covers what the installer accepts, how an install, update, or pin is applied to disk,
and how to hand the directory to another operator. Read [addon.md](./addon.md) for the authoring
surface.

---

## 1. What a distributable add-on is

An add-on is one directory:

```text
authoring-addon/
├── manifest.json      required, validated by ModuleManifestSchema
├── index.ts           required, named by manifest.entry
├── README.md          recommended for distribution
├── LICENSE            recommended for distribution
└── lib/               optional supporting files
```

Rules that the installer enforces:

- `manifest.json` must exist, parse, and satisfy `ModuleManifestSchema` (`.strict()`, so an unknown
  key fails).
- `manifest.name` must equal `^[a-z][a-z0-9-]*$`, and after install it must equal the directory name.
- `manifest.entry` must be a relative script path inside the directory (`.ts`, `.js`, `.mjs`, `.cjs`,
  `.mts`, `.cts`, `.tsx`, `.jsx`).
- No `package.json`, `node_modules/`, `.npmrc`, or `bunfig.toml`. Dependencies come from
  `manifest.requirements`.
- No symbolic links anywhere in the tree.
- Every relative import stays inside the directory.

Rules that are conventions, not checks: `README.md`, `LICENSE` (the `lumi-addons` repository keeps one
at its root), a `CHANGELOG.md`, and a version bump per release. The validator does not look for them;
reviewers and operators do.

### Manifest fields that matter for distribution

| Field                             | Why it matters when distributing                                                                                                                                                    |
| :-------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`                            | Identity. Renaming installs a second add-on instead of upgrading the first.                                                                                                         |
| `version`                         | Semver; the value `dependencies` ranges in other modules match against.                                                                                                             |
| `apiVersion`                      | Must be `3`. A future API change bumps this and old add-ons stop loading.                                                                                                           |
| `entry`                           | Must point at a real file after the archive is extracted.                                                                                                                           |
| `minBotVersion` / `maxBotVersion` | Declares supported bot versions, enforced against the bot's own version at load time. A manifest outside the range is rejected with the required and running versions in the error. |
| `requirements`                    | The only way to ship npm dependencies.                                                                                                                                              |
| `endUserDataStatement`            | Reviewed with `dataLifecycle` before publishing.                                                                                                                                    |
| `configFields`                    | Rendered by the dashboard; keep keys stable across versions.                                                                                                                        |

### Repository layout

The add-on manager clones a repository and lists its **direct child directories** that contain a
`manifest.json`. One repository can ship several add-ons:

```text
lumi-addons/                 repository root
├── booster-roles/
│   └── manifest.json
├── confessions/
│   └── manifest.json
└── README.md
```

An add-on whose `manifest.json` sits at the repository root is **not installable**: nothing scans the
root itself, only its children.

---

## 2. `manifest.requirements`

A requirements entry is a registry package spec:

```text
name
name@1.2.3
name@^1.2.3
@scope/name@~1.4.0
```

Accepted characters in the range part: `0-9 A-Z a-z . * + ^ ~ < > = | _ -` and spaces. Everything
else is rejected by the validator with a blocked `requirement` finding: `git+https:`, `file:`, `link:`,
`workspace:`, `http://…tgz`, absolute paths, and `..`.

Installation runs, inside the staged add-on directory:

```sh
bun add --production --ignore-scripts --no-save <requirements...>
```

with a 120-second timeout and no lifecycle scripts. When at least one requirement is present, a
generated `package.json` (`lumi-addon-<name>`, private) is written first and `node_modules/` ends up
next to the add-on. That is why a distributed archive must not contain either: the installer creates
them when they are needed.

---

## 3. How install, update, and pin work

State lives in PostgreSQL (`DownloaderRepo`, `DownloaderModule`) and files under `data/`:

```text
data/repos/<repo>/            git clone of the repository
data/addons/<name>/           installed add-on (what the loader discovers)
data/addons/.staging/         temporary staging directories
data/addon-backups/<name>/    previous copy during an update
```

**Install** (`AddonManager.install`):

1. Resolve `<repo>/<moduleName>` in the clone and require a `manifest.json`.
2. Copy to `data/addons/.staging/<name>-<uuid>` (no `node_modules`, no `.git`, symlinks rejected).
3. Validate the staged copy with `validateAddon(..., { expectedName })`. Blocked findings abort.
4. Reject the install if the name is already installed from another repository, if a bundled module
   provides the same name, or if either side declares a conflict.
5. Install `requirements` into the staged copy.
6. `commitModule`: rename the current `data/addons/<name>` to `<name>.old` if it exists, rename the
   staging directory into place, then delete `<name>.old`. This is the atomic swap.
7. Insert the `DownloaderModule` row, then `runtime.mount(name)`. If mounting fails, the directory and
   the row are removed again.

**Update** (`AddonManager.updateRepo`): fetch, check out the new commit, validate every tracked
module, back up each installed directory, stage and validate each new copy, swap, update the row, and
reload. Any failure restores every already-swapped module from its backup, restores the repository to
the old commit, and reports the failure. Pinned add-ons are skipped and reported separately.

**Pin** (`AddonManager.setPinned`): a boolean on `DownloaderModule`. Pinned add-ons are excluded from
repository updates and auto-update until unpinned. Pin when you have reviewed a commit and want to
stay on it.

**Auto-update**: a Redis hash at `lumi:addons:autoupdate:state` with `enabled`, `intervalMinutes`
(5 to 10080, default 360), and `lastCheckedAt`. The scheduler runs a check every minute; the updater
takes a 15-minute Redis lock so only one replica updates. Results are reported to the bot owners.

---

## 4. Archive layout

A distributable archive contains the add-on directory, with the directory name as the top-level entry:

```text
authoring-addon-1.0.0.tar.gz
└── authoring-addon/
    ├── manifest.json
    ├── index.ts
    ├── README.md
    ├── LICENSE
    └── lib/…
```

With this layout, `tar -xzf authoring-addon-1.0.0.tar.gz -C data/addons` produces
`data/addons/authoring-addon/manifest.json`, which is exactly what discovery expects.

Produce it today with `tar` (there is no packaging script yet). The command reads the version with
`jq`:

```sh
bun run addon:validate authoring-addon &&
tar -czf "authoring-addon-$(jq -r .version authoring-addon/manifest.json).tar.gz" \
  --exclude=node_modules --exclude=.git --exclude=package.json --exclude=.staging \
  authoring-addon
```

What must never be inside: `node_modules/`, `.git/`, `package.json`, `.npmrc`, `bunfig.toml`,
symbolic links, editor state, and anything from `data/addons/.staging`.

Manual extraction into `data/addons/` does load: discovery finds the directory and validates it at
boot. It is **not** tracked by the add-on manager, so it does not appear under installed add-ons in
the dashboard, cannot be pinned, and is never auto-updated. Use the dashboard repository flow when
you want those features.

---

## 5. Version bump rules

`manifest.version` is semver and is the value that other manifests' `dependencies` match:

- **Patch** (`1.0.0 → 1.0.1`): bug fixes, wording, internal refactors. No command, config key, or
  stored-shape changes.
- **Minor** (`1.0.0 → 1.1.0`): new commands, options, config fields with defaults, new listeners or
  tasks. Existing behaviour keeps working.
- **Major** (`1.0.0 → 2.0.0`): removed or renamed commands, removed config keys, changed stored data
  shape without a migration, changed permit node names, or raising `minBotVersion`.

Also:

- Bump the version in the same commit as the change. The updater compares repository commits, not
  versions, so a stale version silently misreports what is installed.
- Never reuse a version for different content.
- Do not change `name` to publish a redesign; that installs a parallel add-on.
- Update `minBotVersion` when you start depending on a newer `ModuleServices` field.

---

## 6. Validating before you publish

`bun run addon:validate` is the gate in front of the `tar` command in section 4:

```sh
bun run addon:validate <path>     # one directory
bun run addon:validate --all      # everything in data/addons
```

It prints one line per add-on, lists blocked and advisory findings, and exits `1` if any add-on has a
blocked finding:

```text
✅  [PASS] authoring-addon
Validation complete: 1/1 passed.
```

There is no packaging script. `bun run addon:package` is not defined in `package.json` and there is no
`scripts/package-addon.ts`; the `tar` command in section 4 is the supported way to produce an
archive.
