# addon-confessions — Anonymity addon: the crypto key is optional, and erasure is a full-table scan

Scope: `lumi-addons/confessions/**` (all 16 `.ts` files + `manifest.json` + `README.md`) | Files: 18 | LOC: 3899 (3680 TS)

## Summary (max 6 bullets)

- The last commit did the visible half well: no raw user IDs in `module_data`, AES-256-GCM reply tokens with a fresh random IV, per-guild salt, no `EmbedBuilder`. Crypto primitives themselves are fine.
- It missed the key: `CONFESSIONS_PEPPER || BOT_TOKEN || randomBytes(32)` is a two-stage silent fallback. Token rotation silently destroys bans, cooldowns, OP badges, DM tokens **and GDPR erasure**, which reports success-by-zero.
- Erasure (`clearAuthorLinks`) is an O(all confessions) scan, batched 20-wide, capped at 5000 replies per confession, and matches on the *current* `authorHash` — three independent ways it silently under-deletes.
- The reply path has no cooldown at all, and each reply DMs the parent author → an anonymous, unlimited DM-bomb primitive aimed at any member.
- `authorHash` is published to the Moderation Log channel and used by `/confessions unban hash:` — a stable per-guild pseudonym readable by anyone who can see that channel, and it does not need to be there at all.
- ~700 LOC of tests assert string templates and constants; zero tests assert an anonymity invariant.

## Findings

### F1 — Require `CONFESSIONS_PEPPER`; delete both fallback stages
- Severity: critical
- Category: security
- Where: `confessions/data.ts:109-121` (`getRuntimeSecret`), consumed by `data.ts:123-133`, `README.md:18-40`
- Problem: `process.env.CONFESSIONS_PEPPER || process.env.BOT_TOKEN` means rotating the bot token silently changes `getHmacPepper()` and `getReplyTokenKey()`. Consequences, all silent: every stored `authorHash` stops matching (all bans and cooldowns evaporate, OP detection breaks), every `replyToken` returns `null` from `decryptAuthorId` and DMs stop, and `deleteUserData` computes a hash that matches nothing, returning `deleted: 0` while telling the user their data was handled. If neither var is set, `randomBytes(32)` gives each replica/restart a different key — bans bypassable by hitting another replica. Any credential used for encryption is a second, undeclared secret.
- Fix: `onLoad` must throw a hard configuration error when `CONFESSIONS_PEPPER` is absent or <32 bytes; remove the `BOT_TOKEN` branch and the `fallbackRuntimeSecret` path entirely. Embed a key fingerprint (first 8 hex of `sha256(key)`) in the token's `v1` version field so a mismatch is detectable rather than swallowed by `decryptAuthorId`'s `catch { return null }` (`data.ts:179-181`) — log once per process when a stored token fails to authenticate. Also invalidate the 24h salt cache on key-fingerprint change (`data.ts:21`, `184-205`), which currently pins a stale salt for a day on other replicas.
- Effort: S
- Confidence: high
- Dedupe-key: confessions-key-silent-fallback

### F2 — Expire and index reply tokens instead of scanning all history to erase them
- Severity: critical
- Category: security
- Where: `confessions/data.ts:748-818` (`clearAuthorLinks`), `data.ts:754`, `data.ts:785-791`, `data.ts:141-155`, `confessions/listeners/handlers/reply.ts:313`
- Problem: Reply tokens are decryptable user IDs with no TTL, minted on **every** reply, and the only erasure path is a loop over `1..counter` doing `getConfession` (2 reads each) plus a `list({limit: 5000})` per confession. That is ≥50k + 50k DB round-trips for one GDPR request in a 50k-confession guild. It matches `record.meta.authorHash === targetHash`, so tokens written under a previous pepper are unreachable forever (F1), and a confession with >5000 replies keeps its tokens past the cap. Path/key are not bound into the token: a token is valid for any guild and any confession, forever.
- Fix: drop `clearAuthorLinks` entirely. Write tokens under an erasable index — `tok:<authorHash>:<number>` / `tok:<authorHash>:<path>` holding the AES token — so erasure is one `list({prefix: 'tok:<hash>:'})`; keep the forward `ConfessionMeta.replyToken` for the read path, or resolve through the index only. Set `{ ttlMs }` on that record (e.g. 30d, refreshed on the latest activity) so stale identifiers die naturally. Bind `guildId:path` as AES-GCM AAD in `encryptAuthorId`/`decryptAuthorId` so a token cannot be replayed across guilds or confessions.
- Effort: M
- Confidence: high
- Dedupe-key: reply-token-erasure-scan

### F3 — Apply the cooldown to replies and throttle reply DMs per target
- Severity: high
- Category: security
- Where: `confessions/listeners/handlers/reply.ts:163-231` (no `claimCooldown`), `reply.ts:109-161` (`notifyReplyTarget`), `reply.ts:357-367`
- Problem: `handleReplySubmit` checks only `isBanned`. There is no cooldown, no per-confession reply cap, and no DM throttle, so a user can reply N times to one confession and the parent author receives N bot DMs carrying up to 2000 chars of attacker text each — an anonymous harassment channel that reaches outside the server. `cooldownMinutes` is documented (`README.md:69`) as confessions-only, so this is a deliberate omission, not an accident.
- Fix: claim the same cooldown key (or a separate `replyCooldownMinutes`) in `handleReplySubmit` before sending, releasing on the existing failure paths; add a per-author DM budget for `notifyReplyTarget` (e.g. `claimCooldown(services, \`confessions:dm:\${targetId}:\${number}\`, 60_000)`) and cap replies per confession number.
- Effort: S
- Confidence: high
- Dedupe-key: confessions-reply-no-cooldown

### F4 — Stop publishing `authorHash` to Discord and delete `unban hash:`
- Severity: high
- Category: security
- Where: `confessions/listeners/helpers.ts:113-119`, `confessions/listeners/handlers/confess.ts:305`, `confessions/listeners/handlers/reply.ts:350`, `confessions/listeners/handlers/reports.ts:198`, `confessions/commands/confessions.ts:159-178`, `confessions/data.ts:86-89`
- Problem: every confession and reply audit card ships `**Author Hash:** \`<64 hex>\`` to `logChannelId`. That hash is a *stable per-guild pseudonym*, so anyone who can read that channel (the config only validates `channelTypes:[0]`, not privacy) can link all of a member's confessions and replies across the guild's history; one known attribution deanonymises the rest. The hash's only consumer is `/confessions unban hash:`, which is redundant: `BanRecord` already stores `number`.
- Fix: remove the `Author Hash` line from all three card builders and drop the `hash` option from the `unban` subcommand; resolve unban-by-number from the `ban:*` records by matching `record.number` (bounded `list({prefix:'ban:'})`). Optionally validate that `logChannelId`/`reportChannelId` are not `@everyone`-readable before accepting them.
- Effort: S
- Confidence: high
- Dedupe-key: confessions-hash-in-audit-log

### F5 — Stop reading 1000 index keys to find the previous confession
- Severity: high
- Category: perf
- Where: `confessions/listeners/handlers/confess.ts:173-176`, `confessions/data.ts:358-390`, `confessions/listeners/handlers/misc.ts:94`, `confessions/commands/confessions.ts:203`
- Problem: `listRecentConfessions` walks `counter-999..counter` in 20 `getMany` batches. It is called on **every confession post** purely to get `previous` (the item with `number < number`, i.e. always `number - 1`), and again on every list pagination click. Posting a confession is otherwise ~4 I/O ops; this adds 20+.
- Fix: in `confess.ts`, read `getConfession(services, guildId, number - 1)` (2 reads) or maintain a `latest` pointer key on save. For the list command, keep the bounded scan but move pagination to a `list({prefix:'c:'})` call and drop the client-side 1000-item window.
- Effort: S
- Confidence: high
- Dedupe-key: listrecent-on-post

### F6 — Use `safeFetchImage` in `uploads.ts` and reject null content types
- Severity: high
- Category: security
- Where: `confessions/uploads.ts:46-58`, `confessions/listeners/helpers.ts:67-75`
- Problem: `attachmentFromUpload` uses bare `fetch(image.url)` against an attacker-supplied field with no private/loopback/metadata range blocking, no DNS pinning, no redirect limit — a direct violation of `AGENTS.md` §5 ("External images: `safeFetchImage`"). `isImageUpload` also returns `true` when `contentType === null`, and `imageExtension` defaults to `png`, so an arbitrary file is re-uploaded to the confession channel as `image.png`.
- Fix: delete the manual fetch and call `safeFetchImage(image.url, { maxBytes: MaxImageBytes })` from `@lumi/module-kit`; require `upload.contentType?.startsWith("image/")` (null ⇒ reject with the existing "Invalid Image" card) and take the extension from the *returned* `contentType`.
- Effort: S
- Confidence: high
- Dedupe-key: addon-raw-fetch-image

### F7 — TTL report markers and delete per-reply markers with the confession
- Severity: medium
- Category: bug
- Where: `confessions/data.ts:486-499`, `confessions/data.ts:392-456` (`deleteConfessionRecords`), `confessions/data.ts:468-470`
- Problem: `markReported` writes `reported:<n>` and `reported:reply:<path>` with no TTL, and `deleteConfessionRecords` deletes only `reported:<n>` — so every reply ever reported leaves a permanent row, and reply paths are recycled within a confession number, making a fresh reply permanently unreportable. Both are unbounded growth in `module_data`.
- Fix: pass `{ ttlMs: 30 * 24 * 60 * 60_000 }` to the `markReported` write, and in `deleteConfessionRecords` also `deleteTarget`-style clear `reported:reply:<number>.` via `list({prefix})`.
- Effort: S
- Confidence: high
- Dedupe-key: reported-marker-unbounded

### F8 — Replace the constant-asserting tests with anonymity-invariant tests
- Severity: medium
- Category: test
- Where: `confessions/tests/hash.test.ts:126-156`, `hash.test.ts:212-227`, `hash.test.ts:330-360`, `confessions/tests/cache.test.ts:15-179`, `cache.test.ts:154-156`
- Problem: the suite asserts things like `expect(GuildTarget).toBe("_")`, `expect(MetaKey).toBe("meta")`, `expect(SaltKey).toBe("salt")` (4 describes, ~90 LOC, zero behavioural value), "simulates" `nextReplyPath` by re-implementing it, and contains a broken template literal test at `hash.test.ts:224` (`` `${BanPrefix}"a".repeat(64)` ``) that asserts only a `.startsWith`. `cache.test.ts` hand-rolls a `ModuleServices` cast through `as unknown as ModuleServices` (violating `AGENTS.md` §5) with `setNx` hardcoded to `true`, so `claimReport`/`claimCooldown` concurrency is untested. Nothing verifies that erasure clears tokens, that tokens never reach a public card, or that the hash survives a salt reload.
- Fix: delete the four constant describes and the `(simulated)` describe; adopt `createMockModuleServices` from `@lumi/module-kit/testing`. Add: (1) `eraseUserHashData` clears every `replyToken` for that hash and leaves other users' tokens; (2) `confessionCard`/`replyCard` output contains neither `replyToken` nor `authorHash`; (3) `decryptAuthorId` rejects a token minted with a different key; (4) `claimCooldown` is refused on the second concurrent call.
- Effort: M
- Confidence: high
- Dedupe-key: confessions-anonymity-tests-missing

### F9 — Delete the duplicated pre-flight in `openConfess.ts`
- Severity: medium
- Category: bloat
- Where: `confessions/openConfess.ts:18-74` vs `confessions/listeners/handlers/confess.ts:51-126`
- Problem: channel-configured, channel-sendable, banned, on-cooldown checks exist twice with diverging copy ("An administrator needs to choose a confession channel first." in both, but the ban/cooldown wording differs) and diverging fallbacks. Every future rule must be added in two places or the modal opens for a user who will be rejected on submit.
- Fix: extract one `preflightConfession(services, guildId, userId)` returning `{ config, channel, authorHash } | null` (rendering its own ephemeral card) and call it from both `openConfessModal` and `handleConfessSubmit`. Net −40 LOC.
- Effort: S
- Confidence: high
- Dedupe-key: confess-preflight-dup

### F10 — Drop the local `claimCooldown` re-implementation and the dual cache surfaces
- Severity: medium
- Category: coherence
- Where: `confessions/data.ts:591-621` (local `claimCooldown`/`onCooldown`), `data.ts:504-522` (`claimReport`), `data.ts:190` vs `data.ts:596`
- Problem: `@lumi/module-kit` already exports `claimCooldown(services, key, ttlMs)` (`packages/module-kit/src/lock.ts:253`) and this file defines a *different* function with the *same name*, while also mixing `services.cache` (`NamespacedCache`, `data.ts:190`) with the raw `services.helpers.cache` facade + hand-built `confessions:cooldown:<guild>:<hash>` keys (`data.ts:587-589`). Keys built on the raw facade are outside the namespaced cache, so `services.cache.delete` will never invalidate them, and two readers of the same state now use two different APIs.
- Fix: delete `onCooldown`/`claimCooldown`/`clearCooldown`/`claimReport`/`releaseReportClaim` in favour of the kit's `claimCooldown` + `tryKeyLock`; standardise every cache access through `services.cache` so one surface owns invalidation.
- Effort: M
- Confidence: medium
- Dedupe-key: addon-reimplements-kit-claimcooldown

### F11 — Do not turn a cache outage into "Already Reported"
- Severity: low
- Category: bug
- Where: `confessions/data.ts:509-512`, `confessions/listeners/handlers/reports.ts:47-53`, `reports.ts:94-96`
- Problem: `claimReport(...).catch(() => false)` returns "not claimed" on any Redis error, which the handler renders as "Already Reported" — the user's report is silently dropped and they are told moderators already know. Symmetrically, `markReported(...).catch(() => undefined)` lets a successfully delivered report be submitted again.
- Fix: let the claim rejection propagate and surface a "try again" error state; only treat `false` as already-reported. Log the `markReported` failure at warn instead of swallowing it.
- Effort: S
- Confidence: high
- Dedupe-key: report-claim-swallow

### F12 — Hoist the prefix constants and reuse `quoteText`
- Severity: nit
- Category: bloat
- Where: `confessions/data.ts:458` (`ReportedPrefix` declared after its first use at `:413`), `data.ts:12-20` vs `data.ts:458`, `confessions/listeners/handlers/reply.ts:132-135` vs `confessions/ui.ts:122-128`
- Problem: two blocks of key-prefix constants with one declared 445 lines below its first use (works only because of `const` value timing, reads like a bug), plus `notifyReplyTarget` hand-rolls the same 150-char ellipsis truncation that `quoteText` already owns.
- Fix: one `const` block at the top of `data.ts`; in `notifyReplyTarget` call `quoteText(options.replyText)` and strip the leading `> ` markers where plain text is wanted (or add a `truncate` export next to `quoteText`).
- Effort: S
- Confidence: high
- Dedupe-key: confessions-prefix-constants

## Deletion candidates (table)

| path | reason | risk |
|---|---|---|
| `confessions/uploads.ts:46-58` (`attachmentFromUpload` body) | re-implements `safeFetchImage`; replace with the kit call | none — signature unchanged |
| `confessions/data.ts:748-818` (`clearAuthorLinks`) | replaced by indexed `tok:<hash>:` erasure (F2) | medium — needs the write-path change in the same commit |
| `confessions/commands/confessions.ts:170-178,221-245` (`hash` option + validation) | `BanRecord.number` already stores the target | low — `/confessions unban <number>` covers it |
| `confessions/tests/hash.test.ts:126-156,187-360` (~130 LOC) | asserts constants and string templates; no behaviour | none |
| `confessions/openConfess.ts:18-74` (duplicate preflight) | folded into one helper (F9) | none |
| `confessions/data.ts:591-621,504-522` (local cooldown/report claims) | kit `claimCooldown` + `tryKeyLock` cover both | low |
| `confessions/data.ts:117-120` (`fallbackRuntimeSecret`) | unreachable once the pepper is required (F1) | none |

## Do-not-touch

- Per-guild random salt + global pepper (`data.ts:184-241`) is the right shape: it keeps cross-guild correlation impossible and survives a DB leak without the env. Only the *key source* is wrong (F1).
- `authorHash` being enumerable from a known member list *with* the pepper is acceptable: that requires the env, which is the declared threat boundary (`README.md:18-23`).
- The card builders (`ui.ts:130-179`) are correct Components V2 with `noPingCard`, and the OP badge (`ui.ts:167,175-177`) is intentional product behaviour, not a leak — the OP's own replies are the only ones marked.
- `messageTimestamp` from the message snowflake (`ui.ts:248-255`) is not an extra disclosure: Discord already renders that timestamp on the message itself.
- `manifest.json:75` `endUserDataStatement` is accurate today; it must be rewritten in the same commit as F1/F2, since "bound to a runtime secret not stored in the database" stops being true if the pepper is optional.
