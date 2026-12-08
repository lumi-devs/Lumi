# UI

Package: `@lumi/ui` (`packages/ui`). The single rendering layer for every
user-facing message.

Discord embeds are banned across the entire repository. Do not import
`EmbedBuilder`, do not pass `embeds:` to any Discord call, and do not build
message payloads outside this package. All output is a Components V2 card.

## Card grammar

Every card is built by the library into this shape:

```
[accent]
  Title                     ← 2–5 words, no trailing punctuation
  one-line context          ← muted (subtitle)
  ───────                   ← separator only between 2+ sections
  Section label             ← bold, sentence case
  **Label** — value         ← max 5 rows per section
  ───────
  [primary] [secondary]     ← destructive second, danger-styled
```

The library enforces the limits, so call sites never do:

- each text block is clipped to 4000 characters with `…` plus a
  `-# Message truncated.` line;
- a card may hold 40 components (`RangeError` outside production, clipped with a
  truncation line in production);
- explicit sections are capped at 3 per card and 5 rows per section
  (`RangeError`);
- action rows are capped at 5 rows of 5 components (`RangeError`).

## Accents

`CardAccent` is semantic, never decorative — one per card:

| accent | hex | use |
|---|---|---|
| `info` | `#5865F2` | settings, lists, module home, help |
| `success` | `#3BA55D` | completed, saved, created |
| `warning` | `#FAA61A` | partial success, needs attention, locked |
| `danger` | `#ED4245` | failed, destructive confirmation, errors |
| `muted` | `#4E5058` | archived, disabled, nothing here |

`CardAccents` maps the names to the raw colours; `makeCard(accent, …)` is the
only place a raw colour would ever be needed, and no caller passes one.

## Builders

- `makeInfoCard(title, body, opts)` — `info` accent
- `makeSuccessCard(title, body, opts)` — `success` accent
- `makeWarningCard(title, body, opts)` — `warning` accent
- `makeErrorCard(title, body, opts)` — `danger` accent
- `makeEmptyCard(title, reason, suggestion?, opts)` — `muted` accent
- `makeListCard(title, items, opts)` — `info` accent, 25 visible rows
- `makeCard(accent, title, body, opts)` — low-level entry for one-offs
- `settingsCard(title, description, sections, actions?, opts?)`
- `paginatedCard(title, body, { page, totalPages, pageCustomId, … })`
- `detailCard(title, fields, { page?, pageCustomId?, … })`
- `confirmCard(title, body, { confirmId, cancelId, danger, … })`
- `mediaCard(title, body, imageUrl, actions?, opts?)`
- `ephemeralCard(card)` marks a reply private

```ts
settingsCard(
  "🎫 Tickets",
  "Support requests for this server",
  [
    { label: "Behaviour", rows: [
      { label: "Category", value: "Support" },
      { label: "Transcripts", value: "On", action: { customId: "t:transcripts", label: "Change" } },
    ]},
  ],
  [row(createActionButton({ customId: "t:save", label: "Save" }))],
  { breadcrumbs: ["Hub", "Tickets"], thumbnailUrl: guildIcon, footer: "3/7" },
);
```

`body` accepts a string, an array of strings (one text block each), or
`CardSection[]`. A `CardSection` is `{ label?, rows }`; a row is either a plain
string or `{ label?, value, action? }` — `action` renders `**Label** — value`
with a button accessory on the right.

`CardOptions`: `subtitle`, `breadcrumbs`, `statusBadge`, `footer`,
`thumbnailUrl`, `divider`, `hideTitle`, `noAccent`, `blocks`, `actionRows`,
`separatorAboveActionRows`, `headerImages`. `blocks` takes raw Discord
`SectionBuilder`s for layouts the named builders cannot express.

Footers are for throwaway context only: guild name, `3/7`, warning codes. Action
hints belong in the body.

## Status glyphs

`StatusGlyphs` is the only status vocabulary: `●` online · `○` paused · `◐`
degraded · `✓` done · `!` warning · `✕` failed. `statusGlyph(status)` and
`formatStatusBadge(status, label?)` map a status string onto it. Never mix these
with unrelated emoji in the same row; a module's own emoji belongs in the title.

## Sending

`CardReply` already carries `flags: MessageFlags.IsComponentsV2` and
`allowedMentions: { parse: [] }`.

```ts
await interaction.reply(card);
await interaction.editReply(card);
await interaction.update(card);
await message.reply(card);
await channel.send(card);
await interaction.reply(ephemeralCard(makeErrorCard("Nope", "Reason")));
```

Never construct `{ embeds: [...] }`, never use `content` for user-facing output,
and never pass `ephemeral: true` directly. Use `ephemeralCard`.

## Components

- `createActionButton`, `createBackButton`, `createPaginationRow`
- `createStringSelectMenu`, `createUserSelectMenu`, `createRoleSelectMenu`,
  `createChannelSelectMenu`
- `tabRow`, `settingRow`, `confirmRow`, `row`
- `buildSafeActionRows` throws past five rows or five components per row
- `formatPageFooter`, `formatStatusBadge`, `statusGlyph`, `formatTimestamp`,
  `componentEmoji`
- `CardAccents`

`formatTimestamp(value, style)` renders Discord timestamps and returns `—` for
invalid dates. `createStringSelectMenu` caps options at 25, clips labels,
values, descriptions, and placeholders to 100 characters, removes empty or
duplicate values, and clamps `minValues`/`maxValues` to the available options.
`createActionButton` requires either `customId` or `url`, plus a visible
`label` or `emoji`.

## Rules

- Every panel is navigable in place: buttons and selects edit the same message.
- Only the invoking user may operate a panel.
- Ephemeral is for errors and private data, not a default.
- One accent per card, chosen by meaning. A card that changes meaning between
  renders changes accent.
- Max one thumbnail, max three sections, max five rows per section.
- Section accessories hold one button each; use a row for multiple actions.
- Errors say what failed, why, and the next action. Never leak a stack trace, a
  Prisma message, or a Redis error string.
- New code has no comments.
