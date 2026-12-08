# mod-tickets — Tickets module (5408 LOC) audit

Scope: `modules/community/tickets/**` (27 files), `agents/domains/tickets.md`, plus `src/core/commandGuards.ts`, `src/core/permitNodes.ts`, `packages/db/src/helpers/tickets.ts`, `modules/shared/{lock,replies}.ts` | Files: 31 | LOC: 5508

## Summary (max 6 bullets)

- **Critical: the panel is dead.** `TicketIds.panelSelect/panelOpen` produce `tickets:panel:<id>:select|open`, but the router tests `parts[2] === "select"|"open"` where `parts[2]` is the panel id. No ticket can be opened from any panel; the interaction is never acknowledged ("This interaction failed").
- `/ticket` declares `requiredPermit: "tickets.manage"` on the whole command, so the **opener cannot close, view info, or leave feedback** on their own ticket (contradicts `agents/domains/tickets.md` §Permissions).
- The close path is the only state transition with **no CAS and no lock**: duplicate closes produce duplicate transcripts/uploads/feedback prompts and overwrite `closedBy`.
- Created private threads are never shared with the configured staff roles, and carry no permission overwrites — visibility depends entirely on `ManageThreads` in the panel channel. The panel footer promises the opposite.
- Delete/replace ~500 LOC of platform re-implementation (private L1 singleflight cache, second session Map, `modules/shared/lock.ts`) and ~350 LOC of duplicated slash-option builders; extract transcripts into a reusable package.
- `mentionStaffOnOpen` is declared in schema + manifest and never read (staff are pinged unconditionally).

## Findings

### F1 — Route panel select and Open-Ticket button on the segment that actually holds the panel id

- Severity: critical
- Category: bug
- Where: `modules/community/tickets/constants.ts:15-16`, `modules/community/tickets/panel.ts:56`, `modules/community/tickets/panel.ts:72`, `modules/community/tickets/interactions.ts:792-830`
- Problem: custom ids are `tickets:panel:<panelId>:select` and `tickets:panel:<panelId>:open`, but `handleTicketInteraction` matches `parts[1] === "panel" && parts[2] === "select"` / `=== "open"`. `parts[2]` is the panel id, so neither branch ever fires; both `openPanelCategory` call sites are unreachable and the interaction is never replied to. Every ticket-open flow (menu questions, text modal, moderation gate) is dead code behind this.
- Fix: match on `parts[1] === "panel"` and take the panel id from `parts[2]`, action from `parts[3]` (the reverse of today's assumption), or change `TicketIds` to `tickets:panel:select:<panelId>`. Then add the routing test from F12. Delete whichever branch is left over — do not keep both layouts.
- Effort: S
- Confidence: high
- Dedupe-key: ticket-panel-customid-mismatch

### F2 — Drop the command-wide `tickets.manage` permit so openers can use their own ticket

- Severity: high
- Category: security | bug
- Where: `modules/community/tickets/commands/definition.ts:648-653`, enforced at `src/core/commandGuards.ts:201-229`, `src/core/permitNodes.ts:37-41`; contradicts `agents/domains/tickets.md:157` and `modules/community/tickets/validation.ts:35-40`
- Problem: `requiredPermit` runs before `execute`, so `/ticket close`, `/ticket feedback`, and `/ticket info` require `tickets.manage` even for the opener. `canCloseTicket`'s opener branch is unreachable in the dispatch path. The node is declared here only so `collectPermitNodes` can discover it — that is why `tickets.admin` never appears in the permit catalogue as a concrete node.
- Fix: remove `requiredPermit` from `ticketCommand`, add `permitNodes: ["tickets.manage", "tickets.admin"]` to the module definition, keep the existing per-subcommand `requireAdmin`/`requireStaff`/`canCloseTicket` checks (they already implement the documented matrix).
- Effort: S
- Confidence: high
- Dedupe-key: ticket-command-wide-permit

### F3 — Make close a single conditional transition before any transcript work

- Severity: high
- Category: bug
- Where: `modules/community/tickets/ticket-service.ts:123-186` (esp. 150-183), `packages/db/src/helpers/tickets.ts:255-269`
- Problem: `closeTicket` archives, renders, writes the file, uploads, and only then does an unconditional `update({status:"closed"})`. Two staff closing at once, or the 5-minute `auto-close` sweep racing a manual close, each produce a transcript file, a transcript-channel upload, and a feedback prompt; the second write overwrites `closedBy`/`closeReason`. `archiveThreadMessages` re-runs the full fetch. Claims got conditional `updateMany`; close did not.
- Fix: add `closeTicketIfOpen(id, data)` → `updateMany({ where: { id, status: "open" } })`; call it first and bail out (return the existing row) when `count === 0`. Also wrap in `withKeyLock(services, \`tickets:close:${id}\`)` if the file/upload work must stay outside the CAS.
- Effort: M
- Confidence: high
- Dedupe-key: ticket-close-race

### F4 — Give feedback the same conditional write as claims and retire the prompt after submit

- Severity: medium
- Category: bug
- Where: `modules/community/tickets/interactions.ts:656-699`, `modules/community/tickets/commands/info.ts:50-56`, `modules/community/tickets/ticket-service.ts:75-115`
- Problem: `validateFeedback` reads `ticket.feedback`, then `updateTicket(id, { feedback: rating })` writes unconditionally. Two rapid button clicks both pass validation; the last wins and both reply "Recorded". The 1-5 prompt buttons stay live forever after submission, so the opener can silently overwrite their rating later.
- Fix: `updateMany({ where: { id, feedback: null }, data: { feedback, feedbackComment } })` and treat `count === 0` as "already submitted"; disable/remove the prompt action row (`interaction.message.edit`) after a successful write.
- Effort: S
- Confidence: high
- Dedupe-key: ticket-feedback-cas

### F5 — Ticket threads are invisible to the staff roles that are allowed to manage them

- Severity: high
- Category: security | ui
- Where: `modules/community/tickets/interactions.ts:427-430`, `modules/community/tickets/panel.ts:83-84`, `modules/community/tickets/access.ts:117-128`
- Problem: the thread is created with `invitable: false` and only the opener is added as a member. `category.staffRoleIds`/`config.staffRoleIds` are used **only** for the `/ticket claim|priority|add` gate, never to grant thread visibility. For a private thread that means: nobody holding a staff role can see the ticket unless they happen to have `ManageThreads` in the panel channel — and conversely every member with `ManageThreads` there can read every ticket. The panel footer ("only visible to you and staff") is false either way.
- Fix: after creating the thread, resolve the category staff roles + `config.staffRoleIds` to members and add them (bounded, e.g. 25) as thread members; validate the bot has `ManageThreads` on the parent and hard-fail open with a clear card instead of silently succeeding. Change the footer copy to describe what is actually granted.
- Effort: M
- Confidence: high
- Dedupe-key: ticket-thread-visibility

### F6 — Recover orphaned tickets when the thread/channel disappears

- Severity: medium
- Category: bug
- Where: `modules/community/tickets/index.ts:46-74` (no `channelDelete`/`threadDelete` listener), `modules/community/tickets/policy.ts:98-140`, `packages/db/src/helpers/tickets.ts:157-160`
- Problem: delete a ticket thread by hand (or lose the channel to a permission purge) and the row stays `status:"open"` forever. It keeps counting toward `maxOpenPerUser` and the category `totalLimit`, so the member is permanently barred from opening tickets. The only escape is the auto-close sweep, and only when `autoCloseEnabled` is on. There is also no staff close-by-id, so an orphan cannot be closed from anywhere.
- Fix: add a `channelDelete` listener that flips rows for that channel to closed (`closedBy:"system"`, reason "thread deleted", no transcript); extend `/ticket close` with an optional `ticket:<id>` target for staff so orphan rows are recoverable even with auto-close off.
- Effort: M
- Confidence: high
- Dedupe-key: ticket-orphan-thread

### F7 — Cut the per-message DB round-trips on the archive hot path

- Severity: medium
- Category: perf
- Where: `modules/community/tickets/listeners.ts:18-49`, `modules/community/tickets/autotags.ts:19-42`, `modules/community/tickets/repository.ts:409-445`
- Problem: every message in a ticket thread costs `findTicketByChannel` (cached, ok) + `messageExists` + `createMessage` + `updateTicket(lastActivityAt)` (+`recordFirstResponse`) + `getTicketsConfig` + `listAutoTags` + one `hasTagApplication` per tag + `warnInvalidRegexPatterns`. That is 4-8 queries per message, per replica, for the busiest path in the module.
- Fix: replace `messageExists`+`create` with `createMany({ skipDuplicates: true })` against the existing unique `(ticketId, messageId)` (verify in the schema) — one query; cache `listAutoTags` in `services.cache.namespace("tickets:tags")`; load tag applications for the ticket once per message instead of per tag; skip auto-tags entirely for bot authors and when the guild has no auto tags.
- Effort: M
- Confidence: medium
- Dedupe-key: ticket-listener-n-plus-1

### F8 — Bound and stream the transcript pipeline; stop advertising a filesystem path as a URL

- Severity: high
- Category: perf | bug
- Where: `modules/community/tickets/ticket-service.ts:48-73` and `:147-162`, `modules/community/tickets/transcript.ts:47-56` and `:95-131`, `modules/community/tickets/commands/ticket.ts:36-43`
- Problem: `archiveThreadMessages` walks up to 50 pages of 100 and inserts one message at a time (2 queries each → ~10k queries for a 5000-message thread), then silently stops at 5000 messages with no marker in the transcript. The full HTML is materialised as a JS string, copied into a `Buffer` for `AttachmentBuilder`, and written to disk: three copies with no size cap, so a large ticket can OOM or blow the 3s close deadline. When the upload fails (too large / missing perms) the failure is swallowed and `transcriptUrl` becomes `data/transcripts/<guild>/<id>.html` — a path that is rendered as the "Transcript" link to the user and is unreadable to anyone.
- Fix: batch the inserts (`createMany` per page), render into the file via a stream, enforce an explicit byte cap with a "truncated" banner in the HTML and in the upload card, and make `transcriptUrl` nullable — on upload failure tell the user "transcript could not be saved" instead of printing a local path. If files are dropped entirely (upload-only), delete `writeTranscriptFile`/`deleteTranscriptFile`/`transcriptRelativePath`/`transcriptAbsolutePath` and the disk side of `sweepExpiredClosedTickets`.
- Effort: L
- Confidence: high
- Dedupe-key: ticket-transcript-scale

### F9 — Store message/note content raw and escape only at render time

- Severity: medium
- Category: coherence | security
- Where: `modules/community/tickets/repository.ts:437`, `modules/community/tickets/commands/moderation.ts:320`, `modules/community/tickets/autotags.ts:59` (escape on write) vs `modules/community/tickets/interactions.ts:432-450` (opens summary written raw) and `modules/community/tickets/html.ts:63-68, 166, 178` (`decodeEscapedHtml` before re-escaping)
- Problem: the column contents are inconsistent — archived Discord messages are HTML-escaped at write, the opener's Q&A summary and staff notes are raw — and the renderer only works because it *un*-escapes and re-escapes everything. Any writer that forgets `escapeHtml`, or content containing `&amp;lt;`, changes output silently. This is the classic double-encoding trap and the `decodeEscapedHtml` helper exists solely to paper over it.
- Fix: stop escaping in `repository.archiveMessage`/`moderation.tagCommand`/`autotags`, keep the renderer's decode-then-escape (it makes old escaped rows and new raw rows render identically), then delete `decodeEscapedHtml` in a follow-up migration once rows are normalised. Add a test asserting `&amp;lt;script&amp;gt;` renders as `&amp;lt;script&amp;gt;`.
- Effort: S
- Confidence: high
- Dedupe-key: transcript-double-escape

### F10 — Delete the three module-local re-implementations of platform primitives

- Severity: medium
- Category: bloat | coherence
- Where: `modules/community/tickets/repository.ts:113-238` (L1 `Map` + `channelInflight` singleflight + raw `lumi:tickets:ch:` keys via `helpers.cache.getString/setString`), `modules/community/tickets/sessions.ts:16-92` (second process-local `Map` mirroring the same data the distributed cache already holds; `clearTicketSessions` exists only to clean it, called at `index.ts:70`), `modules/shared/lock.ts` (whole file)
- Problem: `@lumi/cache`'s `NamespacedCache.getOrLoad` already provides single-flight + negative caching + explicit namespaces, and `@lumi/module-kit` already exports `withKeyLock`/`tryKeyLock`/`withTryKeyLock`. Tickets reimplements all of it with stringly-typed redis keys (outside the namespace model) and a homegrown lock, and `modules/shared/lock.ts` is a hand-rolled duplicate used by 8 modules (`mod/warn`, `role-menus`, `automod`, `autorecovery`, `backups`, `verification`, `tempvc`, `tickets`) with different failure semantics (it silently degrades to a local-only lock when Redis errors).
- Fix: `findTicketByChannel` → `services.cache.namespace("tickets:channel").getOrLoad(channelId, ttl, loader, { negativeTtlMs })`; delete `channelL1`/`channelInflight`/`ChannelCachePrefix`/`clearTicketChannelCache` (~120 LOC). Sessions → namespaced cache only, delete `memory`/`pruneMemory`/`clearTicketSessions`. CROSS: delete `modules/shared/lock.ts` and switch the 8 call sites to `withKeyLock`/`tryKeyLock`.
- Effort: M
- Confidence: high
- Dedupe-key: module-local-cache-lock-dup

### F11 — Delete the duplicated slash-option builders, pass-through repository and dead config key

- Severity: medium
- Category: bloat
- Where: `modules/community/tickets/commands/definition.ts:70-314` (add vs edit duplicate 20 identical options), `modules/community/tickets/repository.ts:240-407` (~20 identical `try { return helper } catch { return fallback }` wrappers), `modules/community/tickets/{inactivity,naming,validation}.ts` (26/49/72 LOC), `modules/community/tickets/config.ts:60` + `modules/community/tickets/manifest.json:91-98` (`mentionStaffOnOpen`), `modules/community/tickets/interactions.ts:452-466`
- Problem: ~245 lines of builder duplication between `category add` and `category edit`; ~160 lines of pass-through boilerplate; three separate files for 147 lines of pure rules; and `mentionStaffOnOpen` is validated, exposed as a dashboard toggle and **never read** — pings fire unconditionally, so turning the toggle off does nothing. Also duplicated: `attachmentMetadata` (`repository.ts:92-111`) vs `normalizeAttachments` (`html.ts:77-92`), `roleIdsOf` (`access.ts:26-34`) vs `memberRoleIds` (`interactions.ts:100-105`), `AttachmentMetadata` vs `TranscriptAttachment`.
- Fix: build both subcommands from one `[key, builder]` option spec table; replace the repository wrappers with one `softCall(fn, fallback)`; merge the three rule files into `rules.ts`; either wire `mentionStaffOnOpen` into `createTicketFromAnswers` or delete the key from schema+manifest+dashboard; keep one attachment normaliser and one role-id extractor.
- Effort: M
- Confidence: high
- Dedupe-key: tickets-definition-boilerplate

### F12 — Test the interaction router and the CAS paths; use a card for the feedback acknowledgement

- Severity: medium
- Category: test | ui
- Where: `modules/community/tickets/tests/tickets.test.ts:1-245` (no router/CAS coverage), `modules/community/tickets/interactions.ts:701-709`, `modules/community/tickets/panel.ts:149`
- Problem: existing tests cover only pure helpers, which is why F1 ships: a single table of `customId → handler` would have caught it. Nothing asserts close idempotency, feedback CAS, or the `staffRoleIds` visibility rule. Separately, `threadMessage` sends a bare `{ content: "Thanks for the feedback!" }` into the thread — the only non-card message the module posts, violating the Components V2-only rule — and `ticketInfoCard` renders `transcriptUrl` verbatim (a filesystem path, see F8).
- Fix: add a routing table test (each `TicketIds.*` id through `handleTicketInteraction` against a mock), a close test where the CAS returns 0, and a feedback double-submit test; convert the thanks message to `makeInfoCard` + `cardCreateOptions`; render `transcriptUrl` only when it starts with `https://`.
- Effort: S
- Confidence: high
- Dedupe-key: ticket-routing-tests

## Deletion candidates (table)

| path | reason | risk |
| --- | --- | --- |
| `modules/shared/lock.ts` | duplicate of `@lumi/module-kit` `withKeyLock`/`tryKeyLock`; 8 call sites to migrate (CROSS) | medium — semantics differ (local-only fallback today) |
| `modules/community/tickets/repository.ts:113-238` (`channelL1`, `channelInflight`, `ChannelCachePrefix`, `clearTicketChannelCache`) | replaced by `services.cache.namespace("tickets:channel").getOrLoad` | low |
| `modules/community/tickets/sessions.ts:16-29, 90-92` (`memory`, `pruneMemory`, `clearTicketSessions`) | distributed cache is already the source of truth; second store only adds divergence | low |
| `modules/community/tickets/commands/definition.ts:70-314` duplicated option builders | generate add/edit from one spec table (~-200 LOC) | low |
| `modules/community/tickets/repository.ts:240-407` pass-through wrappers | one `softCall` helper | low |
| `modules/community/tickets/inactivity.ts`, `naming.ts`, `validation.ts` | merge into `rules.ts` (147 LOC total) | low |
| `mentionStaffOnOpen` (`config.ts:60`, `manifest.json:91-98`) | never read anywhere; pings are unconditional | low — remove dashboard toggle too, or wire it |
| `html.ts:53-68` `EntityMap`/`decodeEscapedHtml` | only exists to undo the write-time escaping removed by F9 | low, after F9 migration |
| `repository.ts:92-111` `attachmentMetadata` | duplicate of `html.ts:77-92` `normalizeAttachments` | low |
| `interactions.ts:100-105` `memberRoleIds` | duplicate of `access.ts:26-34` `roleIdsOf` | low |
| `packages/db/src/helpers/tickets.ts:261-269` `updateTicketWithCategory` | single caller; identical to `updateTicket` + `include` (use `updateTicket` with `{ category: true }`) | low |
| `transcript.ts:31-56` `transcriptAbsolutePath`/`writeTranscriptFile`/`deleteTranscriptFile` + sweep file deletion | only needed if local transcript files stay; upload-only removes ~40 LOC and the retention-file branch | medium — changes operator expectations |
| `commands/definition.ts:639-645` `default:` branch | every subcommand is enumerated above it; unreachable | low |

## Do-not-touch

- The claim/release CAS helpers (`claimTicketIfUnclaimed`, `claimTicketAsAdmin`, `releaseTicketIfClaimedBy`) and the zero-row "claim changed" messaging — deliberate and correct; use them as the model for F3/F4.
- `html.ts` attachment href guard (`/^https?:\/\//i.test(...)`, `rel="noreferrer noopener"`) and `normalizeAttachments` filtering empty URLs — this is the XSS boundary; the renderer escapes everything else and the test at `tests/tickets.test.ts:20-85` is load-bearing.
- Private-threads-only design (`interactions.ts:374-379`), the `{user}`/`{number}` naming template, and `sanitizeThreadName`'s Unicode allowlist.
- `inactivity.ts` being a pure function with its own test — keep the purity even if the file is merged.
- `tickets.manage` / `tickets.admin` node *names* (documented operator contract); only their registration and enforcement point should move (F2).
- Keeping `auto-close` and `retention-cleanup` as module tasks (`index.ts:28-44`): the scheduler's distributed per-tick lock is the reason replicas do not double-sweep — do not move sweeps to a listener or interval.
