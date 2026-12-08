# addon-dragme — Drag Me (voice drag requests)

Scope: `/home/rebiz/opt/workdir/lumi-addons/dragme/**` (commands/dragme.ts, listeners/interactions.ts, tasks/sweep.ts, data.ts, config.ts, ui.ts, index.ts, manifest.json, README.md, tests/dragme.test.ts) + read-only `lumi-v2` contracts (`packages/module-kit/src/data.ts`, `packages/module-kit/src/testing.ts`, `packages/db/src/helpers/moduleData.ts`, `src/core/commandGuards.ts`) | Files: 10 | LOC: 1191 (src) / 1277 incl. tests+manifest

## Summary (max 6 bullets)

- What it does: `/dragme <user> <channel>` validates ~12 preconditions, posts a Components V2 card with Accept/Decline/Cancel into an admin-configured request channel, stores one `pending` record per requester per guild, and any member *currently in the destination voice channel* may Accept (which moves the **requester**, never the target) or Decline; requester may Cancel. Cards expire via `timeoutMinutes` (1–60, default 10) and a 2-minute global sweep edits them to "expired".
- Earns its slot? Marginal. Its only real value over Discord's own `Connect` permission is a moderated join queue, but it is not built like one: no cooldown, no per-guild cap, cards never removed. As-is it is a novelty that mostly re-implements the permission system. Keep **only** if repositioned as an explicit join-queue (rate limits + card lifecycle); otherwise merge into a broader `voice-queue` addon.
- Abuse surface is smaller than the feature list suggests: the move target is always the requester, so an admin/mod can never be dragged, and cross-guild/DM dragging is structurally impossible (guild-scoped `pending` key, `guildOnly`, `inCachedGuild`). NSFW channels are not a bypass either — `Connect` is enforced at request time *and* re-checked at accept time.
- The one trivial abuse is **card spam**: the only rate limit is "one pending request", and Cancel is self-service and instant, so `create → cancel` loops post unbounded messages into the configured channel.
- Two real correctness bugs around the 3-second interaction window: the command never defers before ~12 awaits and a channel `send`, and the button handler consumes the request in the DB *before* acknowledging.
- Contract compliance is good: Components V2 only, `noPingCard`, ephemeral errors, `apiVersion: 2`, no forbidden imports, `dataLifecycle` present, 310 lines of tests. Weak spots are validation duplication between command and listener, and no listener-path tests.

## Findings

### F1 — Add a cooldown and a per-guild live-request cap; today the card can be spammed for free
- Severity: high
- Category: security
- Where: `dragme/commands/dragme.ts:34-51` (no `cooldownSeconds`), `dragme/listeners/interactions.ts:60-86` (instant self-cancel), `dragme/commands/dragme.ts:219-233`
- Problem: The only limiter is "one `pending` record per requester" (`getPendingRequest` at :219), and Cancel deletes that record immediately with no cooldown (`claimPendingRequest` at :69). `create → cancel → create` is an unbounded message-spam loop in the shared request channel, and nothing caps how many cards a guild can hold at once (N members = N cards live for up to 60 min). `CommandDefinition.cooldownSeconds` is a supported guard (`lumi-v2/src/core/commandGuards.ts:283`) and this addon does not set it — no addon in `lumi-addons` sets it.
- Fix: add `cooldownSeconds: 30` (or a `cooldownSeconds` config field, default 30) to `dragmeCommand`, and in the creation lock reject when `moduleData.count({guildId, moduleName, key: PendingKey})` exceeds a config `maxPendingPerGuild` (default ~25).
- Effort: S
- Confidence: high
- Dedupe-key: `dragme-no-cooldown-spam`

### F2 — Cards are never deleted, so the request channel becomes a permanent archive of dead requests
- Severity: medium
- Category: ui
- Where: `dragme/ui.ts:121-137` (`editRequestCard` only edits), `dragme/listeners/interactions.ts:174-214`, `dragme/tasks/sweep.ts:48`
- Problem: Every terminal state (`accepted`, `declined`, `cancelled`, `expired`, `failed`) edits the card in place and leaves it forever, with three permanently dead buttons. A 500-member guild using this accumulates hundreds of dead cards in the configured request channel; there is no cleanup command and no deletion path.
- Fix: delete the card message on every terminal state (`interaction.message.delete()` in the listener; `message.delete()` in the sweep), and keep only an ephemeral confirmation for the actor. If a public trail is wanted, make it a config toggle `keepOutcomeCards` default `false`.
- Effort: S
- Confidence: high
- Dedupe-key: `dragme-cards-never-deleted`

### F3 — `execute` never defers, so a slow first section loses the reply after the card is already posted
- Severity: high
- Category: bug
- Where: `dragme/commands/dragme.ts:52-292` (first reply at :284), `:74-78`
- Problem: `execute` performs ~12 sequential awaits before replying — 2 `resolveMember`, 3 `guild.channels.fetch`, `readTypedConfig`, a lock acquisition with a `channel.send`, and a DB write. Any of these (or a cold cache) blows the 3-second initial-response window, so `interaction.reply` at :284 throws "Unknown interaction" *after* the card was posted and the `pending` record saved. The user sees an error, retries, and gets "Already Pending" — a self-inflicted dead end. Every other addon command defers first (`multi-lounge/commands/lounge.ts:36`, `promoter/index.ts:112`).
- Fix: `await interaction.deferReply({ flags: MessageFlags.Ephemeral })` as the first statement after `requireGuild`, then `editReply(...)` at :284 and in `fail()`.
- Effort: S
- Confidence: high
- Dedupe-key: `dragme-no-defer-reply`

### F4 — The button handler consumes the request before acknowledging, so a slow DB loses the request and leaves a live-looking card
- Severity: medium
- Category: bug
- Where: `dragme/listeners/interactions.ts:157-172`
- Problem: `claimPendingRequest` (an atomic DB delete) runs before `interaction.deferUpdate()`. If the claim is slower than the 3-second window, `deferUpdate` throws, the handler rejects (the listener awaits `handleButton` with no try/catch at :34), and the card keeps its active buttons while the record is already gone — every later click answers "Request Gone".
- Fix: move `await interaction.deferUpdate()` to immediately after the `expiresAt` check (before the `guild.channels.fetch` at :104), and wrap `handleButton` in a `.catch` that logs.
- Effort: S
- Confidence: high
- Dedupe-key: `dragme-claim-before-ack`

### F5 — The required `user` option is decorative, and the card copy implies an authority it never checks
- Severity: medium
- Category: coherence
- Where: `dragme/commands/dragme.ts:38-50`, `:104-134`, `dragme/ui.ts:46-50`, `dragme/listeners/interactions.ts:131-138`
- Problem: `user` is required and validated to be inside the channel, the record stores `targetUserId`, and the card says "Requested because @X is in that channel" — but authorization at accept time is only `channel.members.has(interaction.user.id)`. The target is never re-checked, so it can leave the channel and the request stays valid; the field plus checks plus card line is ~30 LOC of fake precision and a `targetUserId` column in `dataLifecycle`.
- Fix: pick one and delete the other. Either (a) delete the `user` option, `targetUserId`, the "Requested because" line and the `targetMember?.voice.channelId` check, and drive the UI from the channel only; or (b) enforce `interaction.user.id === claimed.targetUserId` in the listener and re-validate the target is still connected.
- Effort: S
- Confidence: high
- Dedupe-key: `dragme-decorative-target-user`

### F6 — The sweep scans every guild's rows every 2 minutes and does 4 API calls per expired row
- Severity: medium
- Category: perf
- Where: `dragme/tasks/sweep.ts:21-55`
- Problem: `list({ moduleName, key: PendingKey, limit: 5_000 })` is a cross-guild query with no ordering and no pagination, so rows beyond 5000 are never swept and never expire from the card's point of view; each hit then does `take` + `editRequestCard` (`channels.fetch` + `messages.fetch` + `edit`), i.e. ~4 REST calls per row inside one lock, once every 2 minutes, for every enabled guild. It also processes rows for guilds where the module is now disabled.
- Fix: page through with `limit` <= 500 and a `key`-cursored loop, group rows by `cardChannelId` and reuse one fetched channel per group, and log-and-continue per page. Better: since the record TTL already encodes expiry (`commands/dragme.ts:261`), have the sweep only handle card cleanup and delete the card instead of editing it.
- Effort: M
- Confidence: high
- Dedupe-key: `dragme-sweep-global-scan`

### F7 — No role-hierarchy check before `voice.setChannel`, so the move fails with a misleading message
- Severity: low
- Category: bug
- Where: `dragme/listeners/interactions.ts:183-208`
- Problem: `requester.voice.setChannel(channel)` is called without `canManageMember(botMember, requester)` (the mandated helper per `lumi-addons/AGENTS.md:86`). When the requester's top role is above the bot's, the call 403s and the card says "the bot lacks Move Members" — wrong cause, unactionable for admins. `botMember` is already resolved at :140 and only used for `permissionsFor`.
- Fix: `if (!canManageMember(botMember, requester))` → edit the card with a "role hierarchy" error before attempting the move.
- Effort: S
- Confidence: high
- Dedupe-key: `dragme-no-hierarchy-check`

### F8 — `CustomPrefix` in `ui.ts` is a second source of truth for the module name
- Severity: low
- Category: coherence
- Where: `dragme/ui.ts:17`, `dragme/data.ts:3`, `dragme/listeners/interactions.ts:31`
- Problem: Buttons are built with `"dragme"` and routed by comparing against `ModuleName`. Any rename makes the listener silently ignore every button (`return` at :31) while the cards still render — a failure mode with no log line.
- Fix: `import { ModuleName } from "./data.js"` and use it in `actionRow`; delete `CustomPrefix`.
- Effort: S
- Confidence: high
- Dedupe-key: `dragme-customprefix-dup`

### F9 — Requiring the requester to already be in voice is a `discord.js` limitation, not a Discord one
- Severity: medium
- Category: bug
- Where: `dragme/commands/dragme.ts:169-175`, `dragme/listeners/interactions.ts:199`
- Problem: `/dragme` exists to pull someone *into* a channel, yet it refuses to run unless the requester is already connected elsewhere (`voice.setChannel` throws "Target user is not connected to voice" otherwise) — so the feature only serves channel-hopping, the least useful case. `GuildMember#edit({ channel })` (PATCH member) can place a disconnected member into a voice channel, which makes the premise work.
- Fix: drop the "Join Voice First" guard and the `requester?.voice.channelId` check at :186, and use `requester.edit({ channel })` in place of `voice.setChannel`. Keep `!requesterPermissions.has(Connect)`.
- Effort: M
- Confidence: medium
- Dedupe-key: `dragme-requires-voice-first`

### F10 — Validation is duplicated between the command and the accept path, and the "full" check counts bots
- Severity: low
- Category: coherence
- Where: `dragme/commands/dragme.ts:142-159`, `dragme/listeners/interactions.ts:121-129`
- Problem: Bot destination permissions (View/Connect/MoveMembers) and the `userLimit` check are written twice with slightly different wording; the full check uses `channel.members.size`, which includes bots, so a channel at limit with a bot in it reports "Channel Full" for an empty human slot.
- Fix: extract one `assertCanDrag(services, guild, channel, requester, botMember)` in `data.ts`-adjacent helper used by both paths, and compare `channel.members.filter((m) => !m.user.bot).size`.
- Effort: M
- Confidence: high
- Dedupe-key: `dragme-dup-permission-checks`

### F11 — Dead weight: no-op `onLoad`, identity wrapper, redundant GDPR scan
- Severity: nit
- Category: bloat
- Where: `dragme/index.ts:62-64`, `dragme/commands/dragme.ts:249`, `dragme/index.ts:32-57`
- Problem: `async onLoad() { return [] }` is a placeholder that does nothing; `cardCreateOptions(...)` is an identity function in `@lumi/ui` (`packages/ui/src/cards.ts:34-36`) used as a pure type-level rename; and `deleteUserData` walks every pending row in the guild, deletes the matching ones, then calls `deleteForUser(ModuleName, userId)` which repeats the `targetId === userId` case, risking a double-counted `deleted`.
- Fix: delete `onLoad`; pass the `CardReply` straight into `requestChannel.send(requestCard(request))` (and delete `cardCreateOptions` from `@lumi/ui` repo-wide — CROSS: one-implementation wrapper); in `deleteUserData` only `list`+`deleteTarget` the `targetUserId` matches and let `deleteForUser` handle the rest without summing.
- Effort: S
- Confidence: high
- Dedupe-key: `dragme-dead-weight`

### F12 — The accept/decline/cancel path has no tests, and the test shim hides a mock/impl divergence
- Severity: low
- Category: test
- Where: `dragme/tests/dragme.test.ts:62-81`, `dragme/tests/dragme.test.ts:98-143`
- Problem: 310 test lines cover only `claimPendingRequest`, config caching, double-invocation and the sweep lock — `interactions.ts` is never imported, so the accept path (permission denial, requester gone, `setChannel` 403, expired-request race) and the sweep expiry/re-save branch (`tasks/sweep.ts:39-47`) are untested. `createMockServices` also monkey-patches `moduleData.takeIf` to accept an object matcher because `packages/module-kit/src/testing.ts:143` implements predicate-only while `@lumi/db`'s real `takeIf` accepts both — so every addon using the object form must copy this shim, and the addon contract doc (`lumi-addons/AGENTS.md:111`) documents only the predicate form.
- Fix: add listener tests with a fake `ButtonInteraction` (accept-by-non-occupant rejected, expired request, requester disconnected → `failedCard`, hierarchy failure); widen the `@lumi/db` mock in `module-kit/testing` to the shared `Record<string,unknown> | predicate` signature and delete the test shim; update `lumi-addons/AGENTS.md:111` to document the object form.
- Effort: M
- Confidence: high
- Dedupe-key: `dragme-listener-untested`

## Long tail

- `dragme/config.ts:7,9` — `requestChannelId` / `blacklistRoleIds` are plain `z.string()` with no `isSnowflake` validation; a malformed ID only surfaces as "Channel Unavailable" at use time.
- `dragme/ui.ts:126-136` — `editRequestCard` returns silently when the channel/message is gone; the outcome of an accepted drag can vanish with no log line (silent fallback).
- `dragme/commands/dragme.ts:156` — stage channels have `userLimit === 0`; the limit check is a no-op there, which is correct but worth a one-line comment-free simplification.
- `dragme/tasks/sweep.ts:13` — `*/2 * * * *` with `timezone: "UTC"` is meaningless for an interval task and hides the real cadence from readers.
- `dragme/commands/dragme.ts:211,245` — `timeoutMs` and `SweepGraceMs` give the record a TTL 10 minutes past visible expiry; a sweep outage means the card stays "live" in Discord's eyes forever while every click answers "Request Gone".
- `dragme/listeners/interactions.ts:186-189` — a stale request can yank the requester out of whatever channel they joined later; consent captured at creation is reused for up to 60 minutes.

## Deletion candidates (table)

| path | reason | risk |
| --- | --- | --- |
| `dragme/index.ts:62-64` (`onLoad` returning `[]`) | no-op placeholder; `onLoad` is optional | none |
| `dragme/commands/dragme.ts:38-50` + `:127-134` + `data.ts:9` `targetUserId` + `ui.ts:48` | decorative target user, not part of authorization (see F5) | low — changes command signature; manifest/README mention must be updated |
| `dragme/ui.ts:17` `CustomPrefix` | duplicate of `ModuleName` | none |
| `@lumi/ui` `cardCreateOptions` (`packages/ui/src/cards.ts:34-36`) | identity function used only as a type rename | low — 2 call sites (CROSS, delete repo-wide) |
| `dragme/data.ts:47-58` `deletePendingRequest` | used once at `commands/dragme.ts:232`; `takeIf` can replace it | none |
| `dragme/tests/dragme.test.ts:62-81` `takeIf` shim | only compensates for a mock gap (F12) | none once the mock is widened |
| whole addon (if repositioning is rejected) | ~900 LOC net for a feature that duplicates `Connect` gating and needs a cooldown + card lifecycle to be usable | high — needs owner decision, not an agent one |

## Do-not-touch

- **NSFW / admin dragging / cross-guild / DM**: the move target is always `claimed.requesterId`, which comes from the invoking user's own command; `guildOnly: true`, `inCachedGuild()`, and a guild-scoped `pending` key make cross-guild and DM dragging structurally impossible. `Connect` is checked at request (`commands/dragme.ts:177-181`) *and* re-checked at accept (`listeners/interactions.ts:191-195`), so there is no way to force a non-consenting member into an age-restricted or otherwise gated channel. Do not "fix" this by adding a manual NSFW gate — it would be dead code.
- **`timeoutMs + SweepGraceMs` TTL plus a sweep** (`commands/dragme.ts:261`, `data.ts:5`): looks redundant with the record TTL, but the extra 10 minutes is what lets the sweep still edit a card after the visible expiry. Only restructure it together with F2/F6.
- **`withKeyLock` around `channel.send`** (`commands/dragme.ts:212-277`): the lock is held across a network send, which is normally an anti-pattern, but it is what guarantees one card per requester under rapid double-invocation (`tests/dragme.test.ts:185-284`). Leave it until the creation path is restructured.
- **`services.modules.isEnabled` guards** (`commands/dragme.ts:62`, `listeners/interactions.ts:33`): redundant with runtime enablement but consistent with every other addon in this repo (`status`, `activity-roles`, `thread-cleaner`); removing it here alone would be incoherent.
- **`takeIf` object matcher** (`data.ts:66-72`): valid against the real `@lumi/db` signature (`packages/db/src/helpers/moduleData.ts:678-680`) even though the addon doc and the testing mock say predicate-only. Fix the doc/mock, not this call.
