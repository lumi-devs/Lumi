# addon-utility — Emoji steal + Google-translate addon

Scope: `lumi-addons/utility/**` (all 8 files, read fully) + `lumi-v2/src/core/commandGuards.ts`, `src/core/dispatch.ts`, `packages/ui/src/cards.ts`, `packages/cache/src/cache.ts` | Files: 8 | LOC: 996

## Summary (max 6 bullets)

- **Verdict on existence:** both commands are load-bearing — `grep` finds no `emojis.create`/translate equivalent anywhere in `modules/` or `src/`. Nothing here duplicates `modules/utility/{info,nick,reminders,afk,tempvc}` or a built-in. Keep the addon; do not port to core (first-party optional tooling, zero capabilities/data, installable at runtime). No removal candidates among the 2 commands.
- Real problems are not the feature set but the *shell*: ~40 LOC of re-implemented dispatch guards, hand-rolled caching, hand-rolled permission checks.
- One genuine privacy-contract violation: `/translate` writes user text to Redis L2 for 10 min while `manifest.json:15` and `README.md:36,47` both promise nothing is retained.
- One genuine security gap: `/steal` will read any channel in the guild from a pasted message link, with no `ViewChannel` check on the invoker.
- Both commands make external HTTP calls with no `cooldownSeconds` / `concurrency`, so the dispatch layer's abuse controls are inert.
- Tests are good on pure helpers, absent on every I/O path (`runSteal`, `stealUrl`, both card builders, both truncation branches).

## Findings

### F1 — `/translate` persists user text in Redis, contradicting the stated data contract

- Severity: high
- Category: docs
- Where: `lumi-addons/utility/commands/translate.ts:143-145`, `:162-173`, `lumi-addons/utility/manifest.json:15`, `lumi-addons/utility/README.md:36`, `:47`
- Problem: `translateText` writes the *source text* into `services.cache` (L1 + Redis L2) under `translate:sha256(target:text)` with a 10-minute TTL. `manifest.json` declares `endUserDataStatement: "...translation text is sent to Google Translate in the moment; neither is retained"` and the README says "Lumi does not cache or store it". Both are false. The addon also implements no `dataLifecycle`, and `moduleData.deleteForUser` cannot reach cache keys, so an erasure request cannot be honoured before TTL expiry.
- Fix: pick one, explicitly. (a) Drop the write (`translateText` takes no cache) and keep the current wording — cheapest, matches "in the moment". (b) Keep the cache and rewrite `endUserDataStatement` + README §Privacy to state "translation input and output are cached per-guild for up to 10 minutes to avoid repeat upstream calls", and add `dataLifecycle.deleteUserData` that calls `services.cache.clear()` for that guild. Do not leave the contradiction.
- Effort: S
- Confidence: high
- Dedupe-key: `translate-cache-vs-privacy-statement`

### F2 — `/steal` reads channels the invoker cannot see (private-channel emoji exfiltration)

- Severity: high
- Category: security
- Where: `lumi-addons/utility/commands/steal.ts:256-272` (channel fetch `:260`, message fetch `:264`, reference fetch `:267-270`), gate at `:331`
- Problem: the only gate is guild-scoped `ManageEmojisAndStickers`. `fetchMessageContents` resolves the channel straight from `guild.client.channels.fetch(ref.channelId)` and never checks that the channel belongs to `guild`, nor that the invoker has `ViewChannel` + `ReadMessageHistory` there. A member with Manage Emojis can paste a link to `#staff-private` and pull its emojis into the server (and thereby into any channel), and can read the emoji set of a message they cannot open.
- Fix: resolve via `guild.channels.cache.get(ref.channelId)` (rejects out-of-guild/unknown IDs), then `findMissingPermissions(["ViewChannel", "ReadMessageHistory"], channel.permissionsFor(interaction.member))` and refuse with an ephemeral error when non-empty. `interaction.member` must be threaded into `runSteal` (currently only `guild`/`input`/`customName`/`channelId` are passed at `:380`).
- Effort: M
- Confidence: high
- Dedupe-key: `steal-msg-link-missing-viewchannel-check`

### F3 — Both commands hit third-party HTTP with no cooldown or concurrency cap

- Severity: medium
- Category: perf
- Where: `lumi-addons/utility/commands/steal.ts:297-313`, `:378-381`, `lumi-addons/utility/commands/translate.ts:176-191`, `:230-231`
- Problem: neither `CommandDefinition` sets `cooldownSeconds` or `concurrency`, although `src/core/commandGuards.ts:283-315` implements both generically. A single user can therefore drive, per invocation: 2 Discord REST reads + up to 5×256 KB downloads + 5 emoji creations (`/steal`), or one outbound `gtx` request per 2 000 chars (`/translate`), back to back. `/translate` also mints an unbounded number of distinct Redis keys with no cap on total size.
- Fix: add `cooldownSeconds: 10, concurrency: 1` to `stealCommand`, and `cooldownSeconds: 3, concurrency: 1` to `translateCommand`. Delete nothing.
- Effort: S
- Confidence: high
- Dedupe-key: `addon-utility-no-cooldown-concurrency`

### F4 — Delete ~40 LOC of dispatch guards re-implemented inside `execute`

- Severity: medium
- Category: bloat
- Where: `lumi-addons/utility/commands/steal.ts:315-353` (`requireGuild`, `requireGuildId`, `isEnabled`, two permission branches), `lumi-addons/utility/commands/translate.ts:193-201`
- Problem: `runCommandGuards` already runs all of this before `execute`: module-enabled + panic-lock (`commandGuards.ts:134-147`), `guildOnly` (`:158-165`), `userPermissions` (`:243-253`), `botPermissions` (`:255-266`). Because the addon checks by hand it (a) duplicates four ephemeral error paths, (b) uses a *different* "Module Disabled" string than the canonical one (`The **utility** module is disabled on this server. Open \`/lumi\` …`), and (c) checks `me.permissions` guild-wide instead of channel-scoped `appPermissions`, so it passes in channels where the bot actually lacks the permission — the command then fails late with a Discord error instead of a clear denial.
- Fix: **delete** `steal.ts:315-330` and `translate.ts:193-201` entirely, and replace `steal.ts:331-353` with declarative fields on the definition: `guildOnly: true, userPermissions: ["ManageEmojisAndStickers"], botPermissions: ["ManageEmojisAndStickers"]`. Keep only `const guild = requireGuild(interaction)` (return-value use). Net −40 LOC, one canonical error surface.
- Effort: S
- Confidence: high
- Dedupe-key: `addon-reimplements-command-guards`

### F5 — Hand-rolled cache read/write instead of `getOrLoad`; no single-flight

- Severity: medium
- Category: perf
- Where: `lumi-addons/utility/commands/translate.ts:156-174`, `:147-154`
- Problem: `translateText` does `cache.get` → fetch → `cache.set`, plus a bespoke `isCachedTranslation` type guard, instead of `services.cache.getOrLoad(key, CACHE_TTL_MS, loader)` (`packages/cache/src/cache.ts:69`), which is documented in `lumi-addons/AGENTS.md §6` and coalesces concurrent identical loads. Two users translating the same text simultaneously produce two upstream requests; the `catch(() => null)` on read also silently treats every cache failure as a miss with no signal.
- Fix: `const value = await services.cache?.getOrLoad(key, CACHE_TTL_MS, async () => { const r = await fetcher(text, target); return r.ok ? r.value : null; })` and keep the miss path as a typed error. Deletes `isCachedTranslation`.
- Effort: S
- Confidence: high
- Dedupe-key: `translate-handrolls-cache-getorload`

### F6 — Target-language validation is decorative: unsupported codes pass, and case-normalisation is inconsistent

- Severity: medium
- Category: bug
- Where: `lumi-addons/utility/commands/translate.ts:13` (`CODE_PATTERN`), `:15-68` (`LANGUAGE_NAMES`), `:75-81`, `lumi-addons/utility/tests/translate.test.ts:15`
- Problem: `CODE_PATTERN` accepts any 2-3 ASCII letters, so `zz`, `xx`, `aaa` all pass validation and fail later with a raw "The translation service returned no translated text." The 54-entry name table implies a supported set that is never actually enforced. Separately, the same language is displayed as `pt-br` when typed as a code but `pt-BR` when typed as "Brazilian Portuguese" — the test at `:15` locks the odd lowercase form in.
- Fix: build one `SUPPORTED` map (`code → displayCode`) from the existing table plus the bare-code branch, and validate against it, replying "I don't support `<code>`; try …" instead of deferring to the upstream. Normalise region casing (`pt-br` → `pt-BR`) before both the request and `translationCard`'s title, and update the test expectation.
- Effort: M
- Confidence: high
- Dedupe-key: `translate-language-validation-theatre`

### F7 — Two different name-validation policies for the same option

- Severity: low
- Category: coherence
- Where: `lumi-addons/utility/commands/steal.ts:99-109` (`sanitizeName`), `:25` (`NAME_PATTERN`), `:214`, `:356-366`
- Problem: a *derived* name is repaired (strip illegal chars, dedupe underscores, pad to 2, truncate to 32); a *user-supplied* name is rejected outright by a stricter, different rule — and the two disagree on the edges: `"__"` passes `NAME_PATTERN` (Discord rejects it → 50035), while `"a"` is rejected as an option value but silently repaired to `emoji_a` when derived.
- Fix: run every name through `sanitizeName` and reject only when the sanitised result differs from the trimmed input (message: "names may only contain letters, numbers and underscores"). Then `NAME_PATTERN` and the pattern comment go away and both paths share one rule.
- Effort: S
- Confidence: medium
- Dedupe-key: `steal-name-validation-two-policies`

### F8 — `MAX_STEALS` truncation is silent

- Severity: low
- Category: ui
- Where: `lumi-addons/utility/commands/steal.ts:200`, `:287`, `lumi-addons/utility/ui.ts:22-46`
- Problem: `parseEmojis` collects every emoji in the message/reference, then `stealEmojis` slices to 5 with no record of what was dropped, and `StealOutcome` has no field to express it. A message with 12 emojis reports "Stolen (5)" and looks complete.
- Fix: add `skipped: number` to `StealOutcome`, set it from `emojis.length - targets.length`, and render one footer line in `stealResultCard` ("5 more were not stolen; run the command on a message with ≤5 emojis").
- Effort: S
- Confidence: high
- Dedupe-key: `steal-silent-max-truncation`

### F9 — Untrusted translated text is rendered verbatim into a card (markdown only; mentions are safe)

- Severity: low
- Category: security
- Where: `lumi-addons/utility/ui.ts:52-56`, `lumi-addons/utility/commands/translate.ts:240-248`, `lumi-v2/packages/ui/src/cards.ts:62-66`, `:202-206`
- Problem: `translationCard` passes upstream text straight into `makeInfoCard`'s body. Mention injection is **already neutralised** — `wrap()` in `@lumi/ui` sets `allowedMentions: { parse: [] }`, and the reply is ephemeral — so `@everyone`/role pings are not exploitable and no `noPingCard` is needed. Markdown still is: a translation of `> quote` / `# heading` / an odd number of backticks (e.g. truncation at 3 800 chars splitting a fenced block) restructures the card or swallows the footer. Truncation at `translate.ts:236-239` is also byte-naive and can split a surrogate pair.
- Fix: at truncation, cut on a code-point boundary (`Array.from(...)`) and close any unterminated fence; optionally escape leading `#`/`>` on each line of translated output before the card body.
- Effort: S
- Confidence: medium
- Dedupe-key: `translate-markdown-injection-card`

### F10 — Every I/O path and both card builders are untested

- Severity: medium
- Category: test
- Where: `lumi-addons/utility/tests/translate.test.ts:1-112`, `lumi-addons/utility/tests/steal.test.ts:1-159`, `lumi-addons/utility/commands/steal.ts:239-295`, `lumi-addons/utility/ui.ts`
- Problem: the suite covers pure helpers well but never exercises: `runSteal` routing (`:274-295` — the branch that decides message vs URL vs raw emoji, and the cross-guild rejection at `:282-284`), `stealUrl` (`:239-254` — the only path that does *not* accept an injected `fetchImage`, so it is structurally untestable in the shape the other tests use), `describeEmojiError` (`:164-177` — the 30008/50013/50035 branches users actually see), `fetchMessageContents` permission behaviour, and both `ui.ts` builders (including the "Failed" and truncation-footer branches). The `/translate` 2 000/3 800 truncation path and the DM path are also unexercised.
- Fix: add `stealUrl`/`runSteal` tests by giving `stealUrl` the same `fetchImage` injection parameter it already passes to `downloadImage` internally; add a `describeEmojiError` table test over codes 30008/50013/50035; snapshot-test `stealResultCard`'s empty/failed/mixed shapes and `translationCard`'s footer text.
- Effort: M
- Confidence: high
- Dedupe-key: `addon-utility-io-untested`

## Deletion candidates (table)

| path | reason | risk |
| :--- | :--- | :--- |
| `commands/steal.ts:315-330` | `requireGuild`/`requireGuildId`/`isEnabled` duplicated by `commandGuards.ts:134-165`; adds a second, divergent "Module Disabled" copy | none — guards are the canonical path |
| `commands/steal.ts:331-353` | manual permission checks replaced by `userPermissions`/`botPermissions` on the definition (also fixes channel-vs-guild scoping) | none |
| `commands/translate.ts:193-201` | same redundant module-enabled guard | none — note DM path unaffected, guards only check when `guildId` |
| `commands/translate.ts:147-154` | `isCachedTranslation` redemption by `getOrLoad<T>` | none |
| `commands/steal.ts:40-46,145,161` | `DownloadResult.contentType` is assigned and never read | none |
| `commands/translate.ts:15-68` | 54-entry `LANGUAGE_NAMES` — **only if** you decide name→code is not worth 54 lines and codes are the documented input | medium: user-facing convenience loss; pair with F6 or drop both |

## Do-not-touch

- `index.ts:8` empty `z.object({})` + `manifest.json:11` `configKey` with `configFields: []` — `defineModule` requires `config`; no toggle here is intentional (the addon has nothing to configure).
- `index.ts:20-22` `onLoad` returning `[]` and empty `listeners`/`tasks` — required manifest fields per `lumi-addons/AGENTS.md §5`.
- `ui.ts` `allowedMentions` — **not** missing; `@lumi/ui`'s `wrap()` applies `parse: []` to every card, so do not wrap these in `noPingCard`.
- `steal.ts:121-139` magic-byte sniffing on top of `safeFetchImage` — deliberate defence in depth, not a duplicate of the library's `image/*` assertion.
- `steal.ts:141-162` `downloadImage`'s injectable `fetchImage` parameter — this is the seam the tests use; do not "simplify" it away.
- `README.md` — accurate on permissions/intents apart from the caching claim in F1.

## Long tail

- `steal.ts:23` module-scope `/g` regex is safe here (`matchAll` clones), but hoisting is a trap for the next reuse — leave, don't "fix" into a bug.
- `steal.ts:185` emoji creation is sequential inside the result loop; ≤5 items, and parallel creation would fight Discord's per-guild emoji cap — leave.
- `translate.ts:124-129` maps any non-2xx to a raw `HTTP nnn` string, including 429 with no retry hint; user-facing copy could say "try again shortly".
- `translate.ts:108-110` builds the `gtx` query inline; host is constant so there is no SSRF, but the undocumented scraping endpoint can change without notice — worth a one-line note in the README (it is actually already disclosed at `README.md:36`).
- `translate` has no `try/catch` around `editReply` (`steal.ts:382-390` does) — a 400 from an over-length card surfaces as a generic dispatcher error.
