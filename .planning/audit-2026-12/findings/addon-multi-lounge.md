# addon-multi-lounge — Auto-scaling lounges that duplicate tempvc

Scope: `lumi-addons/multi-lounge/**` (read fully: `manifest.json`, `index.ts`, `data.ts`, `lounge.ts`, `ui.ts`, `commands/lounge.ts`, `tests/lounge.test.ts`, `README.md`) + cross-read `lumi-v2/modules/utility/tempvc/{manifest,index,config,voice,access,ids,reply,types}.ts`, `packages/{module-kit/src/{lock,helpers,testing,types},permits/src/evaluator,ui/src/cards,db/src/helpers/moduleData}.ts`, `src/core/{commandGuards,modules}.ts` | Files: 8 (+18 cross-read) | LOC: 1531

## Summary (max 6 bullets)

- "Lounge" here = a **static shared voice channel** that is cloned when its whole group (base + clones) reaches `busyThreshold`; no owner, no per-member controls. This is the *same* channel-clone/empty-sweep lifecycle tempvc already owns (`tempvc/panel.ts:340-510`), re-implemented in 800 LOC.
- Feature delta vs tempvc is small: multi-lounge adds all-busy trigger, gap-reusing numbering, per-base clone cap, aggregate stats. It *lacks* ownership, control panel, lock/hide/limit, empty grace period, guild-wide cap, GDPR hooks, `channelDelete` cleanup and the `tempvc` capability.
- All state is IDs in `moduleData` — correct, and no `EmbedBuilder`/`embeds:` anywhere (manifest + cards compliant).
- Real defects: every voice event takes a guild-wide distributed lock and does 2 DB reads before checking relevance; empties are deleted the instant a channel hits 0 members (voice reconnect ⇒ channel destroyed); config shrink is never enforced; `mod.*` is not a grantable node so permit-enforced servers lock out `admin.*` staff.
- Recommend deleting the addon and, if overflow scaling is actually wanted, expressing it as a tempvc generator mode over the existing record/expiry/panel stack.

## Findings

### F1 — Delete `multi-lounge`: it is a second voice-clone lifecycle engine beside tempvc
- Severity: high
- Category: bloat | coherence
- Where: `lumi-addons/multi-lounge/lounge.ts:113-245` (create/delete/prune), `lounge.ts:272-306` (slot counts/peak); counterpart `modules/utility/tempvc/panel.ts:412-510`, `tempvc/voice.ts:17-107`
- Problem: Two independent implementations of "clone a voice channel from a template (category, bitrate, userLimit, overwrites, rtcRegion), track the clone ID in `moduleData`, delete it when empty, reconcile later". multi-lounge's only unique logic is `allBusy`, `nextFreeNumber`, `maxExtras`, per-base cooldown and counters (~60 useful lines); it re-derives everything else, and it *drops* tempvc's ownership model, empty-timeout grace, `channelDelete` cleanup, GDPR hooks and guild-wide cap.
- Fix: **Delete `lumi-addons/multi-lounge/` entirely.** Exact delta to port into tempvc: (a) generator `mode: "overflow"` where the generator itself is joinable, (b) trigger when every channel in the group is at `userLimit`/`busyThreshold`, (c) `maxClones` per generator, (d) `{n}` numbering with gap reuse, (e) occupancy counters via `incr`. Keep tempvc's record + expiry + sweep + panel as the single lifecycle. Do not keep the addon as a "read-only dashboard" shell.
- Effort: M
- Confidence: high
- Dedupe-key: `voice-clone-lifecycle-duplicate-tempvc`

### F2 — Every guild voice event takes the guild lock and does two DB reads before checking relevance
- Severity: high
- Category: perf
- Where: `lounge.ts:441-450`, `lounge.ts:353-364`, `data.ts:140-153`
- Problem: `handleVoiceState` enters `withKeyLock("multi-lounge:<guild>")`, reads config, then `listGroups()` (DB list + full extras deserialization) and `readStats()` (DB get) for *any* channel change in the guild, including ordinary public voice joins; only afterwards do `handleDeparture`/`handleArrival` early-return on "not a managed channel". Because the lock is also held across `channels.create` + `voice.setChannel` + `delete` (multi-second Discord calls), burst joins queue up and `withKeyLock`'s 5 s deadline (`module-kit/src/lock.ts:35,58-62`) throws — those events are dropped, so capacity never expands.
- Fix: resolve `old/newChannelId` against a cached per-guild channel index first (base set + extra→base map, `services.cache.getOrLoad`, invalidated in `writeGroup`/`removeGroup`, `negativeTtlMs` for the common miss) and return immediately when neither channel is managed. Inside the lock, compute a plan and release before the Discord calls, or at minimum raise `deadlineMs` and re-check `member.voice.channelId` after acquiring (already done at `lounge.ts:386`).
- Effort: M
- Confidence: high
- Dedupe-key: `voicestate-lock-before-relevance`

### F3 — Empty lounges are deleted instantly, so a voice reconnect destroys the channel
- Severity: high
- Category: bug | ui
- Where: `lounge.ts:136-167` (`deleteEmptyExtra`), `lounge.ts:187-197` (`pruneExtras`), `lounge.ts:321-329`
- Problem: On the departure event the extra is deleted the moment `members.size === 0`. A Discord voice reconnect (network blip, client update, region move) fires leave→join; the leave branch deletes the channel, then the join lands in a channel ID that no longer exists, and a *new* clone is created with a different ID. Users lose their channel (and its text-chat/position) for a transient drop; the git history shows this addon has had repeated churn fixes without fixing the root cause.
- Fix: adopt tempvc's semantics — persist `emptySince` and delete only when the channel is *still* empty on the next pass (`emptyTimeoutMs` config, default 300 s, enforced by the existing 5-minute reconcile plus the departure path as a fast path). Deleting on leave is the one behaviour to remove.
- Effort: S
- Confidence: high
- Dedupe-key: `empty-lounge-no-grace-period`

### F4 — Lowering `maxExtras` never trims existing clones, and nothing caps total channels
- Severity: medium
- Category: bug
- Where: `lounge.ts:361`, `lounge.ts:517-527`, `data.ts:16`
- Problem: `maxExtras` is only consulted when creating (`if (extras.length >= config.maxExtras) return`). `reconcileGuild` prunes empties but never trims a group that now holds more extras than the cap, so an admin lowering 25→5 keeps 25 clones forever. There is also no guild-wide channel cap (tempvc has `maxChannels`, `tempvc/manifest.json:48-57`), so N bases × 25 extras is unbounded growth against Discord's 500-channel limit.
- Fix: in `reconcileGuild`, delete empty extras beyond `maxExtras` (highest `number` first) and clamp `baseChannelIds.length * maxExtras` at config-read time; add a `maxChannels` field (default 50) and refuse creation above it.
- Effort: S
- Confidence: high
- Dedupe-key: `maxextras-not-enforced-on-reconcile`

### F5 — `requiredPermit: "mod.*"` denies `admin.*` holders on permit-enforced servers
- Severity: medium
- Category: bug
- Where: `commands/lounge.ts:17`; matcher `packages/permits/src/evaluator.ts:32-47`; built-ins `packages/permits/src/constants.ts:15-34`; enforcement `src/core/commandGuards.ts:201-227`
- Problem: the string is the *required* node, not a wildcard request. `evaluateNodeMatch` only expands `.*` on the **granted** side, and the built-in permits grant `*` or `admin.*`, so a Trusted Admin is rejected while only Extra Owner (or a custom permit granting literally `mod.*`) can run `/lounge stats`. With `enforcePermits=false` it works through `managerBypass`, which is why tests pass (`tests/lounge.test.ts:526-551` asserts no ManageGuild needed).
- Fix: this is read-only observability — use `requiresAdmin: true` (or drop the gate and let the module's dashboard config own visibility). If a dedicated node is wanted, use `multi-lounge.stats` and register it; never require a `*`-suffixed node.
- Effort: S
- Confidence: high
- Dedupe-key: `requiredpermit-wildcard-misuse`

### F6 — Dead "module disabled" branch, dead `groupKey` hashing, redundant reconcile lock
- Severity: low
- Category: bloat
- Where: `commands/lounge.ts:24-34`; `data.ts:75-80` + `data.ts:105-111`; `index.ts:36-52`
- Problem: (a) core already replies "Module Disabled" before dispatch (`src/core/commandGuards.ts:130-140`, `src/core/dispatch.ts:103`), so the branch (and its test at `tests/lounge.test.ts:509-524`) is unreachable. (b) `groupKey` hashes keys longer than 128 chars, but a key is `group:` + a snowflake (≤85 chars) — unreachable; and if it ever ran, `baseIdFromEntry` would return the 16-char digest as the base ID and orphan the group. (c) the reconcile task takes `multi-lounge:reconcile:<guild>` while `reconcileGuild` already takes `multi-lounge:<guild>` — the outer lock serializes nothing the inner one doesn't, and a leaked outer lock silently skips 5-minute passes.
- Fix: delete all three; `baseId` is always inside the stored value (`writeGroup` always writes it), so drop the `key.startsWith(GroupPrefix)` fallback too.
- Effort: S
- Confidence: high
- Dedupe-key: `lounge-dead-branches`

### F7 — Stats card has no size or component budget
- Severity: medium
- Category: ui
- Where: `ui.ts:24-40`, `ui.ts:5-17`
- Problem: one body element per configured base (each with up to `maxExtras` lines) is passed to `makeInfoCard`, which turns each into its own TextDisplay plus a divider. With many bases/extras this blows through Discord's 40-component message cap (and its per-display text limits) and `editReply` fails, leaving the moderator with a spinner error after the defer.
- Fix: build the lines and pass them through `fitLines`/`makeListCard` (`packages/ui/src/cards.ts:241-268`) or paginate by base with prev/next buttons embedding `userId` in the customId (addon AGENTS §7 requires pagination for long lists). Also render `*base channel missing*` without a `<#id>` mention, which currently degrades to `#deleted-channel`.
- Effort: S
- Confidence: medium
- Dedupe-key: `card-size-budget`

### F8 — 552-LOC bespoke mock harness duplicates `@lumi/module-kit/testing`, and the gaps are the risky paths
- Severity: medium
- Category: test | bloat
- Where: `tests/lounge.test.ts:17-194`; canonical mock `packages/module-kit/src/testing.ts:528-560`
- Problem: 36% of the addon is a hand-rolled fake of `moduleData`, `helpers.cache` and `moduleConfig` that `createMockModuleServices` already provides (including `setNx`, `del`, `takeLock`, `list({prefix})`), and it asserts on mock internals (`getListCalls`). No test covers: creation cooldown claim/release (the 10 s window suppresses scaling), `maxExtras` cap, base `userLimit`-full path (`lounge.ts:386-398`), failed create/delete/move, missing-base cleanup on join (`lounge.ts:346-350`), or two simultaneous arrivals.
- Fix: switch to `createMockModuleServices`; add the six cases above plus "event for an unrelated voice channel does no DB reads" (guards F2) and "enforcePermits on ⇒ admin.* can run stats" (guards F5).
- Effort: M
- Confidence: high
- Dedupe-key: `bespoke-mock-services`

### F9 — Clones are only known by stored ID, so a crash or DB restore leaves permanent orphans
- Severity: medium
- Category: bug
- Where: `lounge.ts:375-427` (create → move → `saveGroupExtras`), `index.ts:32-54`
- Problem: the channel is created and the member moved before the group is persisted; a throw/kill in that window (or a `module_data` wipe/uninstall) produces a voice channel nothing will ever adopt or delete — reconcile only iterates stored IDs, and nothing scans by name/parent. Same for the `saveGroupExtras` write itself, which has no error handling beyond the listener logger.
- Fix: write a `pending:<base>` intent with a generated name/number before `channels.create`, then claim it on success and reconcile-delete unclaimed intents. Cheapest robust variant: on reconcile, in each base's parent category, delete *empty* voice channels whose name equals `loungeName(template, n)` for `n` in the unclaimed 1..`maxExtras` range.
- Effort: M
- Confidence: medium
- Dedupe-key: `clone-orphan-unrecoverable`

### F10 — Removing a base, or a transient 10003, silently kicks everyone out of occupied clones
- Severity: medium
- Category: bug | ui
- Where: `lounge.ts:213-258` (`deleteAllExtras`), `lounge.ts:346-350`, `lounge.ts:497-515`
- Problem: `cleanupMissingBase` deletes every clone of a de-configured or unresolvable base **without checking `members.size` and without moving members**, so an admin unticking a base (or a permissions hiccup that makes the base unresolvable) disconnects everyone mid-call. The README documents the behaviour but the dashboard config field gives no warning, and the deletion reason misattributes it to "base channel removed".
- Fix: before deleting, `member.voice.setChannel(baseId | fallback)` (bounded by `mapWithConcurrency`), then delete only channels that end up empty; skip (with a warning) when the base itself is gone and no fallback exists. Surface the destructive consequence in the field description.
- Effort: S
- Confidence: high
- Dedupe-key: `delete-occupied-clones`

## Deletion candidates (table)

| path | reason | risk |
|---|---|---|
| `lumi-addons/multi-lounge/` (whole dir) | duplicate voice-clone lifecycle already owned by `modules/utility/tempvc` (F1) | medium — auto-scale feature disappears unless ported as tempvc generator mode |
| `multi-lounge/tests/lounge.test.ts:17-194` | hand-rolled duplicate of `@lumi/module-kit/testing` | low |
| `multi-lounge/commands/lounge.ts:24-34` | unreachable: core replies "Module Disabled" pre-dispatch | low |
| `multi-lounge/tests/lounge.test.ts:509-524` | test for the unreachable branch above | low |
| `multi-lounge/data.ts:75-80` + `105-111` | unreachable SHA-1 key shortening and its (wrong) reverse mapping | low |
| `multi-lounge/index.ts:36-52` | outer `takeLock` duplicated by `reconcileGuild`'s own lock | low |
| `multi-lounge/data.ts:198-222` (`claim/releaseCreationCooldown`) | cooldown throttles scaling rather than churn; drop with the addon | low |

## Long tail

- `README.md:57` claims `/lounge stats` needs **Manage Server**; `commands/lounge.ts:17` only sets a permit (docs drift).
- `lounge.ts:64-71`: overwrite snapshot copy can exceed Discord's 500-overwrite cap; `create` then fails silently (`catch(() => null)`) and is reported as generic "unseeded lounge".
- `lounge.ts:367-373`: a 10 s per-base cooldown is claimed *before* creation, so burst joins keep users in a full base for up to 10 s — that is a capacity bug, not just anti-churn.
- `lounge.ts:272-283`: `groupSlotCounts` resolves every extra per event (cache-miss fetch per clone).
- `lounge.ts:285-306`: `peakUsers` sums all lounges guild-wide but is surfaced as "Peak concurrent" (`ui.ts:37`); it never decays and is not per base.
- `lounge.ts:120-130`: `videoQualityMode`/`nsfw` are not cloned (tempvc parity gap).
- `data.ts:144-149`: `list({prefix})` passes no `limit` (defaults to 1000, `packages/db/src/helpers/moduleData.ts:37`) — silently truncating groups at scale.
- `manifest.json:62-63`: `conflicts: []` — if kept, co-enabling tempvc and using the same base channel makes both modules fight over the channel; declare intent.
- CROSS: `lumi-addons/utility/` (top-level non-addon dir) violates the flat-layout rule in `lumi-addons/AGENTS.md:7` — not this slice.

## Do-not-touch

- No `EmbedBuilder`/`embeds:` — intentional and compliant; do not "convert" anything here.
- No `dataLifecycle`: the addon stores only channel IDs/numbers/counters (`data.ts:23-37`), no user identities, so `endUserDataStatement` is accurate. Do not add GDPR hooks.
- Base channels are never cloned-then-deleted and are excluded from cleanup (`lounge.ts:316`) — intentional per README.
- Skipping the seed-move when `newState.member` is absent (`lounge.ts:386`) is a correct guard against API-driven voice states.
