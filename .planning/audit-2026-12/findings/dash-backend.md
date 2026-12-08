# dash-backend — Dashboard server side (auth, loads, actions, RPC)

Scope: `apps/dashboard/src/hooks.server.ts`, `src/routes/**/*.ts`, `src/lib/server/**`, `src/lib/format.ts`, `src/app.d.ts`, `package.json`, `svelte.config.js`, `vite.config.ts` | Files: 62 | LOC: ~10.1k

## Summary (max 6 bullets)

- Session/OAuth core is genuinely good (PKCE + state in cookie **and** Redis `getdel`, HMAC-signed opaque id, httpOnly/SameSite=Lax, `safeReturnTo`, `_csrf` on every action, origin check). Most of the interesting problems are elsewhere.
- **Authorization is server-side and complete**: every guild route funnels through `requireGuildAccess` → Manage Server/Administrator from Discord's `users/@me/guilds`; no route trusts a client-supplied guild id. But the UI still renders all links to all users (F9).
- The dashboard has become a **second write path into the bot's data**: 2 DB models, 3 JSON setting trees, 4 Redis key namespaces, permit numbering and the verification flow are re-implemented here instead of going through RPC (F1, F2, F3).
- `src/lib/server/rpc.ts` systematically swallows bot failures into empty values, so an offline bot looks like "nothing configured" (F5) — direct violation of the no-silent-fallback invariant.
- Deploy config is missing the one env var that makes the CSRF check work behind TLS (F4).
- Query batching is mostly fine (`Promise.all` everywhere); the real hot spot is per-row Discord user lookups on the overview page (F6).

## Findings

### F1 — Stop writing bot-owned tables and settings JSON from the dashboard; route through RPC
- Severity: high
- Category: coherence
- Where: `src/lib/server/features.ts:228,234,304,354,413,419,505,539`; `src/routes/guilds/[guildId]/permits/+page.server.ts:87-127`; `src/routes/guilds/[guildId]/permits/[permitId]/+page.server.ts:141,200,249,304`; `src/lib/server/settings.ts:32-104`; `src/lib/server/modules.ts:85-103`; `src/lib/server/security.ts:423,507,536`
- Problem: The dashboard writes `roleMenuGroup/Option`, `ticketCategory`, `ticketPanel`, `permit`, `permitAssignment`, `verificationToken`, `securityBackup`, `GuildModule` and `Guild.settings` directly, while the bot owns richer helpers for exactly these (`packages/db/src/helpers/{tickets,roleMenus,verification,moderation}.ts`, `PermitRepository`, `ConfigService`). It re-implements business rules that only one side knows: permit number allocation with a 5-attempt `max(number)+1` retry loop (`permits/+page.server.ts:87`), ticket-category question validation + role target checks (`features.ts:371`), role-menu option dedupe, and the "settings write then `invalidateGuildConfig`" sequence repeated by hand in 10 places.
- Fix: Move these mutations behind `rpcRoutes` the bot already exposes (add `POST /guilds/:id/features/...`, `/permits`, `/settings`). Dashboard keeps reads (or read RPCs) and drops `settings.ts`, `features.ts`, `modules.setGuildModuleEnabled`'s DB write, and the permit write actions. Keep exactly one writer per table: the bot.
- Effort: L
- Confidence: high
- Dedupe-key: dash-direct-db-writes

### F2 — Dashboard pokes module-internal Redis keys by literal string (and deletes keys nothing writes)
- Severity: high
- Category: bug
- Where: `src/lib/server/security.ts:128-134,454,456,476-477`; `src/routes/verify/[token]/+page.server.ts:270-275`
- Problem: `panicKey()`/`moduleLockKey()` hardcode `lumi:security:panic:<guild>` and `lumi:lock:module:<guild>:mod`, duplicating `modules/security/panic/state.ts:26` and the `LockedModules` constant — rename either side and dashboard panic mode silently stops working (it also writes state with `lockModCommands` but no `expire-lock`, so bot expiry semantics are bypassed). Worse, `verify` deletes `lumi:security:verification:pending:<guild>:<user>` and `...pending-set:<guild>` — grep shows *nothing* in the repo writes those keys, so these are four dead Redis calls that fake an integration.
- Fix: Replace with RPC (`POST /guilds/:id/security/panic`, `/panic/end`, and let the verification handler own pending-role cleanup). Delete the two `del`/`srem` blocks at `verify/+page.server.ts:270-275` outright — they are dead.
- Effort: M
- Confidence: high
- Dedupe-key: dash-hardcoded-bot-redis-keys

### F3 — Web verification is a second, weaker copy of the verification module
- Severity: high
- Category: security
- Where: `src/routes/verify/[token]/+page.server.ts:39-53,236-268`; `src/lib/server/security.ts:487-529`
- Problem: A public, unauthenticated route uses the **bot token** to `PUT` a role, gated only by a two-number addition captcha whose answer is stored in plaintext (`{tokenHash, answer}`). It ignores the module's own `mode`/`target` policy (`security.ts:57-58`), so a "everyone"/emoji-mode guild still gets a working web-grant endpoint, and it never tells the bot (no RPC, no modlog case) beyond deleting dead keys (F2). Rate limiting uses `event.getClientAddress()` with no `ADDRESS_HEADER` set in `Dockerfile:42-46`, so behind a reverse proxy every visitor shares one 20-per-10-min bucket — one attacker can lock all verification out.
- Fix: Make verification an RPC handoff: dashboard renders the page and posts the token to the bot, which owns captcha→role grant→modlog→pending cleanup. If it stays local, gate on `settings.mode === "web"`, set `ADDRESS_HEADER=x-forwarded-for` + `XFF_DEPTH` in the Dockerfile/compose, and store only a captcha hash.
- Effort: M
- Confidence: medium
- Dedupe-key: dash-verify-second-implementation

### F4 — CSRF origin check compares against an origin that is wrong behind a TLS proxy
- Severity: medium
- Category: bug
- Where: `src/hooks.server.ts:13,50`; `Dockerfile:42-46`
- Problem: `isCrossOriginMutatingRequest(event.request, event.url.origin)` relies on adapter-node's derived origin. Nothing in the Dockerfile/compose sets `ORIGIN` (or `PROTOCOL_HEADER`/`HOST_HEADER`), so behind a TLS-terminating proxy `event.url.origin` is `http://host` while browsers send `Origin: https://host` → **every** form action (module toggle, settings save, logout) returns the 403 text response. The same broken protocol makes the HSTS header at `hooks.server.ts:50` unreachable.
- Fix: Set `ORIGIN=https://…` (or `PROTOCOL_HEADER`/`HOST_HEADER`) in the container env and fail fast at boot if it is missing in production; compare against `serverConfig().webBaseUrl` as a belt-and-braces second check.
- Effort: S
- Confidence: medium
- Dedupe-key: dash-origin-proxy

### F5 — RPC failures are converted into empty data, so "bot down" renders as "nothing configured"
- Severity: medium
- Category: bug
- Where: `src/lib/server/rpc.ts:106,115,175`; `src/lib/server/discord.ts:299-300`; `src/routes/guilds/[guildId]/permits/+page.server.ts:32-39`
- Problem: `fetchPermitNodes` returns `[]`, `fetchModules` returns `null`, `botRequest` maps 404 to `null` — callers then cannot distinguish outage from empty. `permits` is the worst case: with `[]` nodes the page renders an empty node picker and still lets you submit arbitrary node strings, because nothing validated them.
- Fix: Return `RpcResult<T>` from every RPC helper (as `fetchAddons` already does) and have loads surface `rpcError` + disable the form, exactly like `music/+page.server.ts:13` does. Keep `404 → null` only where "absent" is a real domain state.
- Effort: M
- Confidence: high
- Dedupe-key: dash-silent-rpc-fallback

### F6 — Overview page does N+1 Discord API calls per render
- Severity: medium
- Category: perf
- Where: `src/routes/guilds/[guildId]/+page.server.ts:41-54`
- Problem: Up to 6 `fetchBotUser()` REST calls (15 s timeout each) are issued sequentially inside a `Promise.all` for every overview load, plus `fetchBotGuild` and a `moduleCatalog` RPC, none cached. A cold Discord makes the "home" page the slowest page in the app. `verifyGuildTargets` (`guildTargets.ts:34`) likewise refetches the full role+channel list on every save.
- Fix: Add a short-TTL `userNames` namespace to `dashboardCache` keyed by user id, and a `guildMeta` namespace for roles/channels (60 s, invalidated by the same bus). Batch the audit-name lookups through one cached `getMany`.
- Effort: M
- Confidence: high
- Dedupe-key: dash-overview-n-plus-one

### F7 — Delete the hand-rolled cache metrics implementation
- Severity: low
- Category: bloat
- Where: `src/lib/server/dashboardCache.ts:20-93`
- Problem: ~75 lines re-implement `CacheMetrics` with six `Map`s, an ad-hoc `getStats()` that **is never called anywhere** (`grep getStats` → definition only), and a `recordStaleWrite` no-op. It exists only to satisfy a type that `@lumi/cache` already ships metrics for.
- Fix: Delete `DashboardCacheMetrics`, `createDashboardCacheMetrics` and the `repositoryMetrics` wiring; pass `metrics: noopCacheMetrics` (or the bot's prometheus metrics if you want real numbers). Net −80 LOC.
- Effort: S
- Confidence: high
- Dedupe-key: dash-cache-metrics-dead

### F8 — Package/dependency hygiene: type-only workspace deps and a runtime devDependency
- Severity: low
- Category: bloat
- Where: `package.json:9,25`; `src/lib/server/rpc.ts:1`; `src/lib/server/modules.ts:2`; `src/hooks.server.ts:3`
- Problem: `@lumi/audio` is imported in `rpc.ts:1` but is not in `dependencies` (only `tsconfig` paths make it resolve); `@lumi/module-kit` is a runtime dependency used **only** for `import type { ConfigField }`, so it drags a whole package into the dashboard's graph for one type; `dotenv` is a `devDependency` yet imported by server code; `prisma` (CLI) sits in `dependencies`; and `typecheck` runs `svelte-check` *and* `tsc --noEmit` over the same sources.
- Fix: Declare `@lumi/audio`; move `ConfigField` into a tiny shared types module (or copy the 12-line interface) and drop `@lumi/module-kit`; move `dotenv` to `dependencies` (or delete the import — the container supplies env); move `prisma` to `devDependencies`; keep `svelte-check` only.
- Effort: S
- Confidence: high
- Dedupe-key: dash-dep-hygiene

### F9 — The UI never reflects authorization or module availability
- Severity: low
- Category: ui
- Where: `src/routes/guilds/[guildId]/+layout.svelte:5-16`; `src/routes/guilds/[guildId]/settings/+page.svelte:103-116`
- Problem: The sidebar renders all 10 links for every Manage-Server user, including "Add-ons" which is `requireBotOwner`-gated — normal admins click through to a generic 403. Nothing shows whether Music is even enabled. Separately, "Stored settings keys" dumps raw internal setting names into a production panel.
- Fix: Pass `isBotOwner` and the enabled-module set from `+layout.server.ts` and filter `links`; delete the "Stored settings keys" panel.
- Effort: S
- Confidence: high
- Dedupe-key: dash-nav-no-authz-ui

### F10 — Three different result conventions for the same thing
- Severity: low
- Category: coherence
- Where: `src/routes/guilds/[guildId]/features/+page.server.ts:48` vs `src/routes/guilds/[guildId]/modules/+page.server.ts:63` vs `src/routes/guilds/[guildId]/permits/+page.server.ts:118`
- Problem: Actions return `actionResult(DomainResult)`, or bare `fail(...)` with `{error}`, or a plain `{success, warning}` object. Every page's `+page.svelte` then has to know which shape it gets, and warnings are surfaced in some flows but dropped in others (permit/module action failures never carry `warning`).
- Fix: One `DomainResult` + `actionResult()` for every action, and a single `ActionData = { ok | error } & { warning? }`.
- Effort: M
- Confidence: high
- Dedupe-key: dash-action-result-conventions

### F11 — Manage-Server is granted for guilds the bot is not in, creating phantom rows
- Severity: low
- Category: bug
- Where: `src/lib/server/auth.ts:119-127`; `src/lib/server/settings.ts:24-30`
- Problem: `manageableGuilds` only checks the user's Discord permissions, never bot presence, so any user with Manage Server on a guild where Lumi was removed can reach the dashboard and `ensureGuild()` inserts a `Guild` row (and audits, module rows) for a guild the bot has never seen. The overview then advertises `botPresent: false` for a guild that now exists in the DB.
- Effort: S
- Fix: Intersect `manageableGuilds` with guilds the bot is in (RPC `GET /guilds` or `fetchBotGuild` on access) and refuse `ensureGuild` for guilds the bot does not know.
- Confidence: medium
- Dedupe-key: dash-guild-access-no-bot

### F12 — Dashboard tests cover only the pure helpers; nothing in the risky paths
- Severity: low
- Category: test
- Where: `apps/dashboard/tests/*.test.ts` (3 files); `apps/dashboard/tsconfig.json:25`
- Problem: Only `safeReturnTo`, `isCrossOriginMutatingRequest` and `moduleConfig` parsing are tested. Missing: session issue/read/expire/destroy round-trip, refresh coalescing and refresh-failure redirect, `requireGuildAccess` 403/404 paths, permit-number collision loop, and the verify-token state machine (used/expired/already-marked race). `tests/` is also outside `tsconfig.include`, so `svelte-check` never sees them.
- Fix: Add those five cases; add `"tests"` to tsconfig `include`.
- Effort: M
- Confidence: high
- Dedupe-key: dash-tests-missing

## Deletion candidates (table)
| path | reason | risk |
| --- | --- | --- |
| `src/lib/server/dashboardCache.ts:20-93` | custom `CacheMetrics` + unused `getStats()` + no-op `recordStaleWrite` | none — no reader |
| `src/routes/verify/[token]/+page.server.ts:270-275` | deletes Redis keys no code writes (`lumi:security:verification:pending*`) | none |
| `src/routes/guilds/[guildId]/settings/+page.svelte:103-116` + `settingsKeys` in the load | debug key dump in a production panel | none |
| `src/lib/server/security.ts:128-134,454-457,476-477` | hardcoded module cache keys; replaced by RPC in F2 | low — behaviour preserved via RPC |
| `src/lib/server/backups.ts:3-11` channel-type enum + stats loop | duplicates types the bot's backup RPC already returns | low — only feeds the security page summary |
| `@lumi/module-kit` in `package.json` | type-only usage (`ConfigField`) | none |
| `tsc --noEmit` in the `typecheck` script | `svelte-check` already covers the same sources | none |

## Do-not-touch
- `csrf.ts` + the `_csrf` per-session token design: correct double-submit-lite, and JSON/chunked responses are exempted properly. Only the origin derivation (F4) is broken.
- `returnTo.ts` / `safeReturnTo`: already rejects `//`, `\`, control chars and non-base origins; don't "simplify" to a prefix check.
- `session.ts` HMAC-of-id + Redis indirection: keep. The cookie deliberately carries no user data, so no fixation/untrusted-JSON surface.
- `guilds/[guildId]/+layout.server.ts` re-verifying access on every load (even though pages also call `requireGuildId`): intentional — layout loads are skippable on client-side nav.
- `permits/[permitId]` `loadPermit` always scoping by `guildId`: correct IDOR defence, keep the `guildId` predicate in every `where`.
