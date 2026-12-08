# addon-status — Presence rotator (`status` addon)

Scope: `/home/rebiz/opt/workdir/lumi-addons/status/**` (index, manifest, README, data, logic, ui, commands/status, listeners/interactions, tasks/rotate, tests/{logic,rotation}) + read-only core contracts (`packages/module-kit/src/{types,lock,testing}.ts`, `packages/db/src/helpers/moduleData.ts`, `packages/ui/src/{cards,panels}.ts`, `packages/cron/src/index.ts`, `src/core/modules.ts`) | Files: 11 | LOC: 1584

## Summary (max 6 bullets)

- **It is not a status page, statusbot relay, uptime checker, or webhook forwarder.** It rotates the *bot's own global Discord presence* from an owner-authored list. There is **no HTTP, no user token, no webhook, no cross-guild messaging** (verified: zero `fetch`/`undici`/`webhook`/`process.env`/`embeds` matches in the slice). Discord ToS/self-bot risk: **none of the usual statusbot kind**; the only "risk" is cosmetic presence abuse by the bot owner, which Discord does not action.
- The real problem is **category error**: one global output (presence) is modelled as N per-guild configs plus a `activatedAt`-election (`pickController`) to choose a winner. That election is the source of most bugs below and should be deleted in favour of a single control record.
- **The advertised 1-minute minimum interval is not honoured**: `nextAt = now + interval` is measured from tick *lag*, so a 1m interval lands a few ms after the next cron boundary and is skipped → rotation runs every 2 minutes (`tasks/rotate.ts:81`).
- **A controller with zero entries stalls rotation for every guild, forever** (`tasks/rotate.ts:112` returns without advancing `nextAt`; `/status toggle` never requires entries).
- Presence is applied **only** by the cron task: after any restart/reconnect the rotating status disappears until `nextAt`, i.e. up to 24h. `lastEntryId` is persisted but only used for display.
- Contract/UI/tests are mostly clean: Components V2 only, allowed imports only, all errors ephemeral, panel customId embeds userId and is ownership-checked, 2 test files. Gaps are behavioural (listener, caps, drift, restart), not structural.

## Findings

### F1 — The 1-minute interval silently degrades to 2 minutes
- Severity: medium
- Category: bug
- Where: `status/tasks/rotate.ts:81`, `status/tasks/rotate.ts:88`, `status/tasks/rotate.ts:101-102`, `status/README.md:24-26`
- Problem: `nextAt` is computed as `tick_now + interval`, where `tick_now` is a few ms after the cron boundary (`nextCronOccurrence` zeroes seconds, so the job fires at `:00.000` and the handler observes `:00.00X`). With `intervalSeconds = 60` the next `nextAt` is `:01.00X` but the next tick observes `:01.00Y < :01.00X`, so it is skipped; the status only applies on the following minute. The minimum interval, and the README's "60 seconds, matching the 1-minute cron resolution", are unreachable in practice.
- Fix: schedule on the tick grid instead of on wall-clock lag — e.g. `nextAt = Math.ceil(now / 60_000) * 60_000 + (intervalSeconds - 60) * 1_000`, or accept due with slack: `if (now + 1_500 < state.nextAt) return;` and advance `nextAt += interval * 1000` from the previous `nextAt` rather than from `now`.
- Effort: S
- Confidence: high
- Dedupe-key: status-interval-drift

### F2 — An enabled controller with zero entries freezes rotation for all guilds
- Severity: high
- Category: bug
- Where: `status/tasks/rotate.ts:109-113`, `status/commands/status.ts:236-256`, `status/commands/status.ts:134-150`
- Problem: `getActiveController` returns the most recently activated *enabled* guild regardless of whether it has entries. `rotateTask` then hits `if (entries.length === 0) return;` and never advances `nextAt`, so every minute re-reads state+entries and **no other enabled guild ever gets a turn**. `/status toggle` happily enables rotation with 0 entries, and removing the last entry leaves the guild enabled — both are reachable in three clicks.
- Fix: refuse to enable in `handleToggle` when `entries.length === 0` (ephemeral error), and in `rotateTask` treat an empty-entry controller as ineligible: advance `nextAt` (so the empty guild backs off) and let the election pick the next candidate — which requires `getActiveController` to take entries into account and F4's pointer to move on.
- Effort: S
- Confidence: high
- Dedupe-key: status-empty-controller-stall

### F3 — Controller election reads only the first 1000 state rows and never paginates
- Severity: medium
- Category: bug / perf
- Where: `status/data.ts:152-165` (esp. `156-160`), core `packages/db/src/helpers/moduleData.ts:34,869-884`
- Problem: `moduleData.list({ moduleName, targetId: "_", key: "state" })` has no `guildId` and no `limit`, so core silently applies `DefaultLimit = 1000` ordered by `guildId asc`. Any configured guild beyond the first 1000 snowflakes can never become controller and no error is emitted. The same query is re-run once per applied status (every `saveState` deletes `ControllerCacheKey`, `data.ts:149`), so this is also up to 1000 JSON blobs read per minute per replica.
- Fix: correct by construction — see F4 (single control record removes the scan). If the election is kept, page with `after` cursor until exhausted and log when a page is saturated.
- Effort: M
- Confidence: high
- Dedupe-key: module-data-list-silent-1000-truncation

### F4 — Delete the controller election; persist one control record
- Severity: medium
- Category: bloat / coherence
- Where: `status/data.ts:9-13,54-72,152-192`, `status/logic.ts:85-101`, `status/commands/status.ts:221,251,288`, `status/tasks/rotate.ts:91-116`, `status/ui.ts:26-29`
- Problem: presence is a single global value, but the design stores one `RotationState` per guild (`targetId: "_"`, `guildId = each guild`), elects a winner by `activatedAt` with an arbitrary tie-break, caches the election in a third cache key, and re-scans every row to keep it fresh. This costs ~90 LOC, two extra cache keys, one extra DB scan per tick, and produces F2, F3 and the "who owns the bot now?" ambiguity in `/status list` (each guild only sees its own entries while another guild's list is actually driving).
- Fix: store `{ entries, enabled, intervalSeconds, cursor, nextAt, lastEntryId, controllerGuildId }` as **one** record (`moduleData.get/set` with a fixed target), drop `pickController`, `ControllerCandidate`, `getActiveController`, `activatedAt` and `ControllerCacheKey`; keep per-guild *enablement* (`GuildModule`) as the only per-guild thing, gated by "module enabled in the guild that owns the record". `applyNext`/`rotateTask` then read one row under one lock.
- Effort: M
- Confidence: high
- Dedupe-key: status-controller-election

### F5 — Presence is never re-applied after a restart or gateway reconnect
- Severity: medium
- Category: bug
- Where: `status/index.ts:24-27`, `status/tasks/rotate.ts:86-121`, `status/data.ts:60` (`lastEntryId`), `status/ui.ts:55-60`
- Problem: `setPresence` is only called from the cron task when `nextAt` is due. After every deploy/restart/reconnect the bot shows no activity until the next due tick, i.e. up to 24h at the maximum interval, and `/status list` still claims "Last applied: #N" because `lastEntryId` is persisted but never used to restore state.
- Fix: add `onReady(services)` that reads the control record, and if `enabled && lastEntryId !== null` re-applies that entry via the existing `applyPresence` path (export a small `reapplyLast` from `tasks/rotate.ts` rather than duplicating `setPresence`). Also re-apply after `shardResume`/`invalidated` if the client already listens for it.
- Effort: S
- Confidence: high
- Dedupe-key: status-presence-not-restored

### F6 — Write-then-delete invalidation can resurrect a stale controller for 5 minutes
- Severity: low
- Category: bug
- Where: `status/data.ts:14` (`CacheTtlMs = 5 * 60_000`), `status/data.ts:100-113,137-150`
- Problem: `saveEntries`/`saveState` write to Postgres and then delete the cache key. A reader that started `getOrLoad` before the write can populate the key *after* the delete, leaving the old entries/state/controller for a full 5 minutes. Consequence: a toggle-off or interval change can take up to 5 min to take effect, and rotation can lag 5 min.
- Fix: this is inherited from core `NamespacedCache` (`getOrLoad` has no version guard); inside the module, drop the read-through cache for `StateKey`/`ControllerCacheKey` (they are already read through a lock every tick and are one tiny row) and keep caching only `entries`, which is invalidated by an explicit user action. Removes the whole class of races and simplifies F4.
- Effort: S
- Confidence: medium
- Dedupe-key: read-through-cache-write-delete-race

### F7 — `if (!services.cache)` branches silently drop invalidation
- Severity: low
- Category: bloat
- Where: `status/data.ts:90,127,167`
- Problem: `services.cache` is optional in the type, but `servicesForModule` always supplies it for a named module (`src/core/modules.ts:413-416,437`). The three guards are therefore unreachable in production and, if ever reached, would keep serving stale L1 data because `saveEntries`/`saveState` use `services.cache?.delete` (optional call, no error). This is a silent fallback, which the house rules forbid.
- Fix: delete the three `if (!services.cache)` early returns and the `?.` on deletes; assert the cache exists at module load (`onLoad`) if you want a hard failure instead of a fallback.
- Effort: S
- Confidence: high
- Dedupe-key: module-cache-optional-dead-branch

### F8 — Streaming statuses without a URL and Custom statuses are sent unvalidated
- Severity: low
- Category: bug
- Where: `status/tasks/rotate.ts:28-46`, `status/commands/status.ts:356-362`
- Problem: `Streaming` only gets `activity.url` when the sanitized text matches `/^https?:\/\/\S+$/i`; otherwise a `Streaming` activity is sent with no URL (Discord treats streaming without `url` as invalid and the presence is dropped or ignored), and the entry silently looks broken. `ActivityType.Custom` is offered as a first-class choice with no validation of length/format beyond 128 chars. Nothing tells the user what happened because the presence call is fire-and-forget (`client.user?.setPresence`, no error surface).
- Fix: validate at add time — reject `type: Streaming` unless the text is an `http(s)` URL (ephemeral error), or auto-switch the kind to `Playing`; keep `Custom` but document its rendering. Cheapest honest option: remove `Streaming` and `Custom` from `ActivityKinds` if they cannot be guaranteed.
- Effort: S
- Confidence: medium
- Dedupe-key: status-activity-kind-validation

### F9 — Cursor normalisation implemented twice, and the list card recomputes rotation maths
- Severity: low
- Category: bloat
- Where: `status/tasks/rotate.ts:71-72`, `status/ui.ts:26-29`, `status/ui.ts:32-38`, `status/data.ts:74-76`
- Problem: the modulo-index expression appears verbatim in `applyNext` and `cursorIndex`, and `listCard` additionally re-derives `totalPages`/`page`/`slice`/`next` from raw state — i.e. the UI knows the rotation algorithm, so any change to cursor semantics (F4) must be edited in two files and the "· next" marker can silently disagree with what the task applies.
- Fix: put `nextIndex(state, count)` in `logic.ts`, use it in `applyNext` and in the card, and have the card take a precomputed `{ entries, cursorIndex, page, totalPages }` view model instead of `RotationState`.
- Effort: S
- Confidence: high
- Dedupe-key: status-cursor-normalisation-dup

### F10 — Test gaps that hide F1, F2, F5 and the whole interaction layer
- Severity: medium
- Category: test
- Where: `status/tests/rotation.test.ts:119-384`, `status/tests/logic.test.ts:15-78`
- Problem: no test covers: a 1-minute interval across two consecutive ticks (would fail today, F1); a controller with zero entries while a second guild is enabled (F2); presence re-application after restart (F5); the 25-entry cap under concurrent `/status add`; the add path's sanitisation; `Streaming` without a URL; and `listeners/interactions.ts` at all (ownership rejection, unknown navigation, module-disabled early return, `update` failure swallow). `rotation.test.ts:55-93` also monkey-patches `services.helpers.cache.takeLock` and `moduleData.set/list` and asserts internal cache-key strings (`:130,143-144`), which locks F4/F7 refactors out of reach.
- Fix: add the five behavioural tests above with the existing `createMockModuleServices` harness; extend the harness with a `list` that honours `limit` (to cover F3) instead of a per-guild loop; drop the internal key assertions in favour of observable behaviour (`getState`/`getEntries` values).
- Effort: M
- Confidence: high
- Dedupe-key: status-test-gaps

### F11 — Cache keys repeat the module name inside an already-namespaced cache
- Severity: nit
- Category: bloat
- Where: `status/data.ts:15,21-27`, `status/tests/rotation.test.ts:130,143-144`
- Problem: `services.cache` is `cacheRoot.namespace("mod:status")`, so the real key is `mod:status:status:cache:entries:<guild>`. Redundant prefix, and the test asserts it, so any cleanup must touch tests.
- Fix: keys become `entries:<guildId>`, `state:<guildId>`, `controller`; update the three test assertions.
- Effort: S
- Confidence: high
- Dedupe-key: cache-key-double-namespace

### F12 — Owner-only commands are duplicated per-guild entry points for one global setting
- Severity: low
- Category: coherence / ui
- Where: `status/commands/status.ts:334-435`, `status/README.md:3-17`, `status/manifest.json:7`
- Problem: every subcommand is `ownerOnly: true, guildOnly: true`, yet the stored config is global. The owner must be *inside a guild where the module is enabled* to change bot-wide presence, gets "The status module is disabled here" from `/status`, and the Discord command help advertises the same global setting in every guild. Additionally `handleList` always opens at `page: 0` with no way back to it except re-running the command.
- Fix: with F4, expose this as one owner surface (a single `/status` command that works anywhere, or the dashboard) whose state is global; drop the per-guild "module disabled" branch and the per-guild enablement check for the *control* command, keeping `GuildModule` only for whether the addon is installed at all.
- Effort: M
- Confidence: medium
- Dedupe-key: global-config-per-guild-command

## Deletion candidates (table)

| path | reason | risk |
| --- | --- | --- |
| `status/data.ts:152-192` (`getActiveController`, `CachedController`, `ControllerCacheKey`) | only exists to serve the per-guild election (F4); a single control record removes the need | medium — requires F4 in the same change |
| `status/data.ts:54-72,85-101` + `logic.ts:85-101` (`RotationState.activatedAt`, `ControllerCandidate`, `pickController`) | voting metadata for one global output; unused after F4 | medium |
| `status/data.ts:90,127,167` (`if (!services.cache)` branches) + `?.` on cache deletes | unreachable at runtime, silent-fallback shape (F7) | low |
| `status/logic.ts:20-35` (`parseActivityKind`/`parsePresenceState`) | both options are `addChoices`-constrained, so the `null`/unknown branches are unreachable; zod/choice validation is the real gate | low — keep if you want defence against stale clients |
| `status/ui.ts:26-38` (inline pagination/cursor maths) | duplicates `applyNext` and belongs in a view model (F9) | low |
| `status/commands/status.ts:51-53` (`errorCard` local wrapper) | 9 call sites of `ephemeralCard(makeErrorCard(...))`; should be a `@lumi/ui` export (`ephemeralError`) used by every addon, not a per-addon local | low — coordinate with other slices |
| `status/tests/rotation.test.ts:55-93` (monkey-patch harness) | patches `cache.takeLock` and `moduleData.set/list` on the shared mock; replace with `createMockModuleServices({ helpers })` overrides | low |
| `status/logic.ts:57-74` (`formatDurationSeconds`) if `@lumi/ui` grows a duration formatter | only consumer is this addon today, so **keep** unless another slice adds the shared helper | n/a |

## Do-not-touch

- **No `dataLifecycle`.** Nothing user-identifying is stored (guild-scoped entries + rotation state only); `README.md:60-65` documents this correctly. Don't add GDPR hooks for guild config.
- **No HTTP hardening needed.** The addon makes zero outbound requests, holds no API keys, and never touches webhooks or user tokens — do not "harden SSRF" here; there is nothing to harden.
- **Presence stays as-is after disabling rotation** (`commands/status.ts:262-264`, README:39-52). Intentional: clearing to no-activity on disable would surprise owners mid-rotation.
- **`invisible` as a presence choice** looks like a footgun but is a legitimate owner choice for a bot.
- **`ephemeralCard` on every reply, `noPingCard` absent on the list card.** Entry text is owner-authored only (`ownerOnly: true`), rendered inside a Components V2 card, so the missing `allowedMentions: { parse: [] }` is not an exploitable ping path today; adding it is optional polish, not a defect.
- **`withTryKeyLock` + `withKeyLock` double locking in `rotateTask`** looks redundant but is correct: the outer lock is the cross-replica "one shard rotates per minute" gate, the inner one serialises with `/status preview|toggle|interval` on the same guild state.
