# pkg-ui — `@lumi/ui` rendering layer + card usage census

Scope: `packages/ui/src/*` (8 files), `agents/domains/ui.md`, `modules/shared/replies.ts`, plus repo-wide census of `make*Card|ephemeralCard|noPingCard|EmbedBuilder|embeds:|ContainerBuilder` in `src/` + `modules/` | Files read: 11 | LOC: 918 (+census) | Census: **500** card-builder invocations in **99** files, **342** `ephemeralCard(` calls, **0** `EmbedBuilder`, **0** `embeds:` in production code.

## Summary (max 6 bullets)

- **No Components V2 hard-rule violations exist.** `EmbedBuilder` = 0 matches repo-wide; `embeds:` appears only twice, both in `modules/community/quote/tests/quote.test.ts` as *inbound* fixtures. Nothing to fix here.
- **One full bypass**: `modules/community/audio/ui.ts` hand-rolls 7 cards from 16 raw component constructions and reimplements `wrap()`, because `makeCard` cannot express "section + thumbnail + two action rows + accent".
- **Limits are trusted from callers.** `appendBody` passes strings straight through: no 4000-char TextDisplay clip, no 40-component budget. `fitLines` — the only mitigation — is called at 9 of 500 sites.
- **The API is too loose, so 99 files each invented their own preset** (`panelOptions`, `eventCard`, positional `card()` wrappers, `makeCard(undefined, …)` 24× where `makeInfoCard` exists).
- **Dead surface**: `noPingCard` is a provable no-op, plus `navRow`, `createCategorySubmenuRow`, `createMentionableSelectMenu`, `mediaGallery`, `separatorBetweenSections`, exported `TextDisplayLimit` all have zero callers.
- `canvas.ts` is a 28-LOC leaky interface sitting in the UI package; the native `canvas` dep is a root-level runtime dependency used by 4 modules.

## Findings

### F1 — Port `modules/community/audio/ui.ts` onto `@lumi/ui`; delete its private container layer

- Severity: high
- Category: coherence | ui | bloat
- Where: `modules/community/audio/ui.ts:24-32` (`wrapContainer`), `:144`, `:208`, `:253`, `:284`, `:341`, `:362`, `:424` (7 custom builders), 16 raw `new ContainerBuilder/new TextDisplayBuilder/new SectionBuilder` constructions; `modules/community/audio/interactions.ts:70-75` (`flags: IsComponentsV2 | Ephemeral` by hand), `:319` (`allowedMentions` by hand)
- Problem: This is the only file in the repo that builds message payloads outside `@lumi/ui` (`agents/domains/ui.md:6-8` forbids it). Every other module gets `flags`/`allowedMentions` for free via `wrap()` (`packages/ui/src/cards.ts:201-205`); audio duplicates that contract in four places, including a second `ephemeralCard` implementation.
- Fix: Add `makeMediaCard` (see F6) so all 7 audio cards become `makeMediaCard({ title, thumbnailUrl, accent, body, footer, actionRows })`. Delete `wrapContainer` (`:24-32`), the 16 raw builder calls, and the `allowedMentions`/`flags` overrides at `interactions.ts:73` and `:319`. Net −~120 LOC and the last bypass disappears.
- Effort: M
- Confidence: high
- Dedupe-key: audio-ui-bypass

### F2 — `noPingCard` is a no-op; `cardMessage`/`cardCreateOptions` are identity casts

- Severity: high
- Category: bloat | bug
- Where: `packages/ui/src/cards.ts:62-65`, `:30-36`, `:201-205`; sole caller `modules/security/automod/index.ts:23,290`
- Problem: `wrap()` already returns `allowedMentions: { parse: [] }` (`:204`), so `noPingCard` overwrites that key with the identical value — it cannot change any behaviour. It is advertised in `agents/domains/ui.md:20` as a real feature, so callers believe they are buying something. `cardMessage`/`cardCreateOptions` are `(card) => card` with a type alias, adding 2 names to every import line for zero runtime effect.
- Fix: Delete `noPingCard` and its import/call in `automod/index.ts`. Delete `cardMessage` and `cardCreateOptions` and their 25/29 call sites (both are `CardReply` already, which satisfies `MessageReplyOptions`). Remove the `noPingCard` line from `agents/domains/ui.md:20`.
- Effort: S
- Confidence: high
- Dedupe-key: nopingcard-noop

### F3 — Enforce Discord text/component limits inside `buildContainer`, not at 500 call sites

- Severity: high
- Category: bug | ui
- Where: `packages/ui/src/cards.ts:117-141` (`appendBody`), `:241-267` (`fitLines`), `:182-199` (`buildContainer`), `:269-287` (`makeListCard`); evidence of caller-side patching at `modules/utility/info/index.ts:159` (`roleList.slice(0, 1500)`), `src/admin/panel/moduleSettings.ts:493` (`slice(0, 4000)`), `modules/security/backups/index.ts:198` (`fitLines(lines, 3000)`)
- Problem: A TextDisplay is capped by Discord at 4000 chars and a message at ~40 components. `appendBody` pushes `part` verbatim with no length check, and `buildContainer` never counts components, so a single long body string (e.g. a permalink list, a transcript chunk, an embed-free `info` card) produces a rejected 400 Bad Request at runtime, visible to the user as an interaction failure. `fitLines` exists and is correct, but only 9 of 500 call sites call it — the ones that remembered. `makeListCard` caps items at 25 and 200 chars/item (up to 5000 chars) *then* relies on `fitLines`, i.e. the library knows the limit but only applies it in one builder.
- Fix: In `appendBody`, run every part through `cutText(part, TextDisplayLimit)` (preserving the existing ellipsis behaviour) and, in `buildContainer`, accumulate a component count and `throw` in dev / clip trailing components past 40. Make `buildContainer` the single choke point, then delete the ad-hoc `slice(0, …)` guards in `info/index.ts:159` and `moduleSettings.ts:493`. Add tests at exactly 4000/4001 chars and at 41 components.
- Effort: M
- Confidence: high
- Dedupe-key: card-limits-unenforced

### F4 — Trim `@lumi/ui` to what is actually called; delete six dead exports and two dead options

- Severity: high
- Category: bloat
- Where: `packages/ui/src/panels.ts:278-292` (`navRow`, 0 callers), `:231-253` (`createCategorySubmenuRow`, 0 callers); `packages/ui/src/selects.ts:107-113` (`createMentionableSelectMenu`, 0 callers); `packages/ui/src/cards.ts:53` (`mediaGallery`, 0 callers), `:50` (`separatorBetweenSections`, 0 callers), `:241` (`TextDisplayLimit`, 0 external callers); internal-only re-exports `formatSubtitle`/`formatBreadcrumbs` (`layout.ts:34,39`), `componentEmoji`/`setEmojiIfPresent` (`emoji.ts:8,18`), `resolveCardColor` (`palette.ts:13`), `createBackButton` (`panels.ts:43`), all re-exported by `index.ts:1-7`
- Problem: `index.ts` star-exports every module, so the public API is "whatever happens to be in the folder". Six exported builders have zero call sites, and `mediaGallery`/`separatorBetweenSections` are options no caller can reach the value of. A card API with unexercised options is how the 500 call sites drifted apart.
- Fix: Delete `navRow`, `createCategorySubmenuRow`, `createMentionableSelectMenu`, `mediaGallery`, `separatorBetweenSections`. Replace `export *` in `index.ts` with an explicit named export list (only symbols with ≥1 external caller). Keep `formatSubtitle`/`formatBreadcrumbs` private to `cards.ts` unless a caller appears.
- Effort: S
- Confidence: high
- Dedupe-key: ui-dead-surface

### F5 — Kill the three local card presets and promote one to `panelCard` in `@lumi/ui`

- Severity: medium
- Category: coherence | bloat
- Where: `src/admin/panel/common.ts:109-124` (`panelOptions`), `:126-140` (`pageRow`), `:96` (`backButton`, 40 callers) vs `packages/ui/src/panels.ts:79-116` (`createPaginationRow`), `:269-276` (`backRow`); `modules/logging/logs/index.ts:43-49` (`eventCard` positional wrapper); `modules/community/leveling/index.ts:213-216`; 24× `makeCard(undefined, …)` in place of `makeInfoCard`; 11 files hand-assemble the breadcrumbs+footer+actionRows settings page
- Problem: The "admin panel page" shape (breadcrumb trail, guild-icon thumbnail, tabs row, extra rows, separator above rows, footer) is written once in `src/admin/panel/common.ts` and then re-derived in tickets (`panel.ts:153`), verification (`index.ts`), tempvc (`ui.ts`, `ui-admin.ts`), and all four `permit/*Views.ts` files. Meanwhile `pageRow` and `createPaginationRow` are two implementations of the same pagination contract, and `backButton`/`backRow` are two of the same back button. `eventCard` and `leveling/index.ts:215` exist purely because `makeCard(color, title, body, opts)` has the accent in a positional slot, which is awkward enough that people wrap it.
- Fix: Add `panelCard({ breadcrumbs, footer, tabs, rows, activeTab, accent, title, body, sections })` and `paginatedCard({ title, items, page, totalPages, prefix, footer, accent })` to `@lumi/ui`; reimplement `panelOptions`/`pageRow` as thin calls to them (or delete both and inline at the 11 sites); delete `createPaginationRow` or `pageRow` — pick one. Replace all 24 `makeCard(undefined, …)` with `makeInfoCard`.
- Effort: M
- Confidence: high
- Dedupe-key: panel-preset-duplication

### F6 — Tighten `CardOptions` into 5 named builders (the API is loose enough that 99 files each invented a dialect)

- Severity: medium
- Category: ui | coherence
- Where: `packages/ui/src/cards.ts:38-55` (`CardOptions`, 16 optional fields); call sites: `modules/utility/tempvc/ui-admin.ts:107,133,180,269`, `modules/community/tickets/panel.ts:153`, `src/admin/panel/permit/detailViews.ts`, `modules/moderation/mod/commands/case.ts:85`
- Problem: Every field is optional and independent (`sections` + `actionRows` + `separatorAboveActionRows` + `footer` + `thumbnailUrl` compose in unvalidated ways), so a "settings page", a "detail page", and a "confirm page" all reach the same builder with different shapes and nothing enforces that the 11 settings pages look alike. `hideTitle` (6 uses) and `noAccent` (6 uses) are escape hatches around that, not features.
- Fix: Promote these five shapes and keep `CardOptions` for the two remaining one-offs:
  1. `settingsCard({ title, breadcrumbs, sections, rows, footer })` — 11 sites (F5).
  2. `paginatedCard({ title, items, page, totalPages, prefix, footer })` — 12 `formatPageFooter` + 7 pagination sites; replaces the manual `makeListCard`+`pageRow`+footer trio.
  3. `detailCard({ title, breadcrumbs, status, thumbnailUrl, fields, rows })` — `case.ts:85`, `tickets/panel.ts:153`, `permit/detailViews.ts`.
  4. `confirmCard({ title, body, confirmId, cancelId, confirmLabel })` — wraps `confirmRow` (`panels.ts:199`), which has only 2 callers today while 3 more sites hand-write "Are you sure" bodies (`tempvc/ui.ts`, `permit/detailViews.ts`).
  5. `mediaCard({ title, thumbnailUrl, body, footer, rows })` — unblocks F1 (audio).
- Effort: L
- Confidence: medium
- Dedupe-key: card-api-too-loose

### F7 — Move `canvas.ts` out of `@lumi/ui` and justify the native `canvas` dependency

- Severity: medium
- Category: bloat | perf
- Where: `packages/ui/src/canvas.ts:1-28` (whole file), exported from `index.ts:1`; consumers `modules/community/leveling/rankCard.ts:1`, `modules/community/economy/balanceCard.ts:1`, `modules/community/economy/shopCard.ts:1`, `modules/community/stats/statsCard.ts:1`; dependency `package.json:44`
- Problem: `@lumi/ui` is documented as "the single rendering layer for every user-facing **message**" (`agents/domains/ui.md:3`), yet it exports a `CanvasContext2D` structural type with no drawing code and no dependency on `canvas` — a 28-LOC copy of one helper, duplicated by implication into every consumer. Meanwhile `canvas@3` is a root native build dependency (node-gyp, binary per platform) carried by the bot process for 4 image paths, and `leveling` loads it dynamically at `modules/community/leveling/index.ts:113` precisely to avoid paying that cost at startup.
- Fix: Delete `canvas.ts` from `@lumi/ui`; put `roundRect` in the module(s) that draw (or a small `@lumi/render` owning `canvas` as its own dependency). Then decide the native dep: leveling's rank card is per-user dynamic and worth keeping; `balanceCard`, `shopCard`, and `statsCard` are static-layout + text and are the honest candidates to replace with a static asset plus a text card — that is a product call, but the *package boundary* change (canvas out of ui) is unconditional.
- Effort: M
- Confidence: high
- Dedupe-key: canvas-in-ui-package

### F8 — Stop emitting separators around empty body parts and title-only cards

- Severity: low
- Category: bug | ui
- Where: `packages/ui/src/cards.ts:131-140`, `:110-114`
- Problem: `parts` are separated by `if (i > 0)`, which runs *before* the `if (part && part.length > 0)` guard, so `["", "text"]` renders a divider with nothing above it. Callers do pass empty strings and empty arrays (`hubViews.ts:134-144` passes `[]`, `moduleSettings.ts:261-265` pushes parts conditionally). `appendHeader` unconditionally adds a divider whenever a title exists (`:110-114`), so a card with a title and no body ends in a dangling rule.
- Fix: Filter falsy parts before the loop (`parts.filter(p => p && p.length > 0)`), then join with separators. In `appendHeader`, only add the divider when `appendBody`/`appendMedia`/`appendFooter` will render something — or restructure so the separator is emitted as a prefix of each block rather than a suffix of the header.
- Effort: S
- Confidence: high
- Dedupe-key: card-empty-part-separator

### F9 — `buildSafeActionRows` silently discards rows/components; make it assert instead

- Severity: low
- Category: bug | coherence
- Where: `packages/ui/src/panels.ts:118-138`; caller `packages/ui/src/cards.ts:170`
- Problem: The signature is `readonly (ActionRowBuilder<T> | unknown)[]` — `unknown` means any value is accepted — and it then `filter`s non-ActionRows away and `slice`s overflow off both axes with no log and no throw. `AGENTS.md` §2 bans silent fallbacks; a caller passing six rows because they miscounted gets a card missing the last row and no signal. The `unknown[]` branch (`:124`) is unreachable from the only call site, which builds the array itself.
- Fix: Type it `readonly ActionRowBuilder<T>[]` and `throw new RangeError` when rows > 5 or components > 5 (the card layer is a trust boundary that should fail loudly in tests). Delete the `Array.isArray`/`instanceof` filter, or keep it as a `throw`.
- Effort: S
- Confidence: high
- Dedupe-key: buildSafeActionRows-silent

### F10 — Delete the "No options available" placeholder select; it is a silent fallback that ships a dead control

- Severity: low
- Category: ui | bug
- Where: `packages/ui/src/selects.ts:166-174`
- Problem: When every input option is empty or duplicate, the builder injects a disabled menu with value `"none"`. The user sees a greyed select labelled "No options available" inside an otherwise live panel, and any handler matching on that customId receives a value no branch expects. It also hides the real bug (caller passed no options) from tests.
- Fix: Return the menu with no options and let the caller decide, or throw. If a "nothing here" affordance is wanted, `makeEmptyCard` already exists and is used 22 times for exactly this.
- Effort: S
- Confidence: medium
- Dedupe-key: select-empty-placeholder

### F11 — `@lumi/ui` has no tests of its own; the limit and separator logic above is uncovered

- Severity: medium
- Category: test
- Where: `packages/ui/package.json:13` (`"test": "vitest run"`), no `packages/ui/**/*.test.ts`; existing coverage lives at `tests/unit/ui-cards.test.ts` (59 LOC, 5 cases) and `tests/unit/ui-components.test.ts` (136 LOC)
- Problem: `bun run --cwd packages/ui test` matches zero files. The root tests cover happy paths only — `ui-cards.test.ts` checks accent unset, ephemeral flag, and the 5×5 cap; nothing covers `fitLines` truncation boundaries, empty body parts, `makeEmptyCard` footer override, `makeListCard`'s 25/200 caps, or a 4000-char body. Those are exactly the places F3/F8/F9 are wrong.
- Fix: Move `tests/unit/ui-c*.test.ts` into `packages/ui/src/*.test.ts` so the package's own script runs them, then add: body part >4000 chars is clipped; `["", "x"]` emits one separator; 41 components throws; `fitLines(lines, 50)` keeps the notice line and drops items; `makeListCard` over 25 items shows the "and N more" line.
- Effort: S
- Confidence: high
- Dedupe-key: ui-package-untested

## Long tail

- `palette.ts:6-8` — `gold`/`purple`/`cyan` are decorative escape hatches around "no accent unless semantic" (`agents/domains/ui.md:71`); 7 uses total. Keep but rename to `statusOnly` set if F6 lands.
- `emoji.ts` — **no hardcoded snowflake emoji IDs anywhere in `src/`/`modules/`** (0 `<:name:id>` string literals). Focus-angle concern resolved; nothing dead.
- `panels.ts:140-165` `tabRow` has 2 callers while `navigationRow` (`src/admin/panel/common.ts:63`) is the real tab implementation in 40+ panels — pick one with F5.
- `cards.ts:238-239` `cutText` and `selects.ts:16-17` `clipText` are the same function; `panels.ts:40-41` `clipLabel` is a third. One `clip(text, limit)`.
- `cards.ts:289-302` `makeEmptyCard` hardcodes the `📭` prefix and a default footer, so it cannot be used where the title already carries an icon (11 hand-written empty states avoid it for this reason).
- `layout.ts:50-57` `formatTimestamp` is the only thing `src/admin/permits/format.ts:2` imports, aliased to the same name — inline it.

## Deletion candidates (table)

| path | reason | risk |
| --- | --- | --- |
| `packages/ui/src/canvas.ts` (entire file) + `index.ts:1` | 28-LOC structural type, no drawing, no `canvas` dep; belongs with the 4 renderers | low — 4 importers, all in `modules/community/*` |
| `packages/ui/src/cards.ts:62-65` `noPingCard` | no-op: `wrap()` already sets `allowedMentions: { parse: [] }` | none — 1 caller, no behaviour change |
| `packages/ui/src/cards.ts:30-36` `cardMessage`, `cardCreateOptions` | identity functions; `CardReply` already satisfies both option types | low — 54 import sites, mechanical |
| `packages/ui/src/panels.ts:278-292` `navRow` | 0 callers | none |
| `packages/ui/src/panels.ts:231-253` `createCategorySubmenuRow` | 0 callers (admin uses `createStringSelectMenu` directly at `moduleSettings.ts:225`) | none |
| `packages/ui/src/selects.ts:107-113` `createMentionableSelectMenu` | 0 callers | none |
| `packages/ui/src/cards.ts:53` `mediaGallery` option | 0 callers | none |
| `packages/ui/src/cards.ts:50` `separatorBetweenSections` option | 0 callers | none |
| `packages/ui/src/cards.ts:241` `TextDisplayLimit` export | 0 external callers; keep as module const | none |
| `modules/community/audio/ui.ts:24-32` `wrapContainer` | duplicate of `wrap()`; delete after F1 | low |
| `src/admin/panel/common.ts:126` `pageRow` **or** `packages/ui/src/panels.ts:79` `createPaginationRow` | two pagination implementations | low — 1 of them has 3 callers, 7 have the other |
| `src/admin/panel/common.ts:109` `panelOptions` | becomes `@lumi/ui` `panelCard` per F5 | low |

## Do-not-touch

- `packages/ui/src/cards.ts:201-205` `wrap()`'s unconditional `allowedMentions: { parse: [] }` — this is why F2's `noPingCard` is dead; do not "restore" `noPingCard` by removing the default.
- `modules/community/quote/tests/quote.test.ts:37,206` — `embeds: []` / `embeds: [{…}]` are *inbound* fixtures proving the quote module can ingest legacy embed messages. Not a Components V2 violation; do not delete.
- `packages/ui/src/selects.ts:19-48` `applySelectMenuOptions` — the double clamping of `minValues`/`maxValues` looks redundant but is what keeps `min > max` from throwing at the API; `tests/unit/ui-components.test.ts:25` pins it.
- `packages/ui/src/cards.ts:238-239` truncation to `limit - 1` + `…` — reserves a code unit for the ellipsis so `slice` output can never exceed `limit`. Correct as written.
- `modules/community/leveling/rankCard.ts` dynamic `import("canvas")` at `index.ts:113` — deliberate deferral of the native dep off the startup path. Do not hoist to a static import.
