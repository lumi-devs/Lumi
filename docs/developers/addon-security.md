# Addon Security & Publishing Guide

Third-party addons are installed into `data/addons/<name>/` by `@lumi/downloader` (`AddonManager`). Because addons run in the bot's Bun process, they are treated as **untrusted** and must pass strict static validation, path containment, and dependency isolation checks before loading.

---

## 1. Repository & Directory Structure

Addon discovery under `data/addons/` is strictly **flat** (depth-1 child directories only). Each addon directory name must match `manifest.json` `"name"` (`^[a-z][a-z0-9-]*$`).

```text
data/addons/my-addon/
├── manifest.json
└── index.ts
```

> **Note:** Vendored `package.json`, `node_modules/`, `.npmrc`, `bunfig.toml`, and symlinks are **rejected** by `validateAddon()`.

---

## 2. Security Sandbox Rules (`packages/downloader/src/validate.ts`)

Every `.js`, `.jsx`, `.ts`, `.tsx`, `.mjs`, `.cjs`, `.mts`, `.cts` file (including hidden directories) is statically scanned before staging commits:

- **Forbidden Host Internals**: Addons may **only** import `@lumi/module-kit`, `@lumi/ui`, `discord.js`, `zod`, and `canvas`. Any other `@lumi/*` package (such as `@lumi/db`, `@lumi/redis`, `@lumi/cache`, `@lumi/module-runtime`, `@lumi/downloader`, `@lumi/permits`) is rejected in both imports and `manifest.json` `requirements`.
- **Blocked Dangerous Builtins**: `fs`, `fs/promises`, `child_process`, `cluster`, `dgram`, `dns`, `http`, `http2`, `https`, `inspector`, `module`, `net`, `os`, `process`, `tls`, `vm`, `worker_threads`, `bun` (and their `node:*` equivalents) are forbidden.
- **No Computed Imports**: Dynamic `import(...)` or `require(...)` with non-literal or template-literal specifiers are rejected.
- **Path Containment**: Relative imports resolving outside the addon's root directory (`..` traversal or symlinks) are rejected.

---

## 3. NPM Dependencies (`manifest.json` `requirements`)

Declare external npm dependencies as registry semver ranges in `manifest.json`:

```json
{
  "name": "my-addon",
  "version": "1.0.0",
  "apiVersion": 2,
  "entry": "index.ts",
  "minBotVersion": ">=2.0.0",
  "endUserDataStatement": "This addon does not store personal user data.",
  "requirements": ["ms@^2.1.3"]
}
```

- Git URLs, `file:` paths, HTTP tarballs, and `@lumi/*` packages are rejected in `requirements`.
- Dependencies are installed with `bun add --production --ignore-scripts --no-save` under a strict 120-second spawn timeout.

---

## 4. Repository Trust, SSRF & Commit Pinning

`AddonManager` (`packages/downloader/src/manager.ts`) uses `isomorphic-git` with:

- **HTTPS-only & SSRF protection**: Rejects embedded URL credentials, `localhost`, loopback (`127.0.0.0/8`, `::1`), link-local (`169.254.0.0/16`, `fe80::/10`), and private RFC1918/ULA ranges, and verifies `.git` `origin` URLs before adopting existing repo directories.
- **Secret redaction**: `GIT_TOKEN` and `Bearer`/`Basic` authorization headers are scrubbed from error messages and logs.
- **Commit pinning & rollback**: Addons can be pinned to exact commits, and `updateRepo()` stages, validates, checks conflicts, and rolls back per-module on failure.

---

## 5. First-Class Addon Capabilities (`@lumi/module-kit`)

Because addons cannot import `@lumi/db`, `@lumi/cache`, or `src/*`, the neutral core exposes first-class capabilities through `@lumi/module-kit` and `ModuleServices`:

- **Persistence & Caching**: `services.data` (`ScopedDataStore` with `guild`, `user`, `member`, `channel`, `role`, `global`, `custom`, and `defineSchema`) and `services.cache` (`NamespacedCache`).
- **Paths & Cross-Module APIs**: `services.paths` (`dataDir`, `bundledDir`, `resolveData`) and `services.capabilities` (`provide`, `get`, `has`, auto-cleaned on unload).
- **Modlog, RPC & UI Routing**: `services.modlog` (`registerCaseType`, `createCase`), `services.rpc.registerRoute` / declarative `rpcRoutes`, declarative `components` routing, and `onReady` / `onCommandError` lifecycle hooks.
- **Safe Helpers**: `readTypedConfig`, `hasPermitAccess`, `canManageRole`, `tryWithLock`, and SSRF-hardened `safeFetchImage`. See **[`@lumi/module-kit` API Reference](./module-kit.md)**.
