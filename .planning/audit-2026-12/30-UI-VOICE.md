# UI voice & visual standard

Applies to every user-facing string: Discord cards, command replies, error messages,
dashboard copy, README/onboarding. Written to be enforced during review, not admired.

## Voice rules (hard)

1. **Sentence case, plain words.** "Ticket closed", not "TICKET CLOSED" or "Ticket Closed!".
2. **Say what happened, then what to do.** Every error has: what failed → why (if known) → the
   next action. No error may end on a dead end.
3. **No assistant-speak.** Banned: "Oops", "Whoops", "Uh oh", "seamless", "effortless",
   "unleash", "supercharge", "empower", "elevate", "delve", "robust", "powerful",
   "Simply", "Just", "easily", "dive in", "Let's".
4. **No motivational filler.** No "You've got this", no "Happy moderating".
5. **No emoji as punctuation.** An emoji may carry meaning (status, category) and appears at
   most once per row. No emoji in error bodies.
6. **Second person, active voice.** "You need Manage Roles" not "Manage Roles is required".
7. **Name real things.** "Channel", "role", "permit", "module" — not "item", "entity",
   "resource", "thing".
8. **Numbers are specific.** "3 of 12 roles", "$1,250", "closes in 4 minutes". Never
   "some", "several", "a few".
9. **No raw identifiers in copy.** No snowflakes, no `guildId`, no `settings.foo.bar`, no
   JSON in a user-facing card. IDs go in footer only when an operator needs them to search.
10. **One idea per line.** Card body lines are short enough to read on a phone.

## Card shape standard

Every card is: **title → one-line context → content → one clear action row**.

- Title: 1–5 words, no trailing punctuation.
- Context line: who/what this is about, in one line.
- Content: labelled rows (`**Label** — value`) or a short list. Max 5 rows before
  pagination.
- Actions: at most 2 primary buttons; destructive actions are the second, visually distinct.
- Empty state: say why it's empty and what to do ("No tickets yet. Open one with /ticket.").
- Never render a disabled button as the only affordance.

## Banned card patterns

- `**Status** — Enabled` when the module also has an enable toggle (say it once).
- Duplicated title in the body.
- "Module is disabled" with no way to enable it.
- Error cards that leak a stack trace, a Prisma message, or a Redis error string.
- Stacked walls of `**Field:** value` with no grouping past 8 rows.

## Dashboard visual standard

Introduce a real token layer in `apps/dashboard/src/app.css` and delete ad-hoc values:

```
--color-{bg,surface,surface-alt,line,ink,muted,accent,on-accent,danger,on-danger,warn,ok,danger-soft}
--space-1..7        (4,8,12,16,24,32,48)
--radius-{sm,md,lg,pill}
--text-{xs,sm,md,lg,xl}
--motion-{fast,base} + --ease
--shadow-1
--sidebar-w, --content-max, --tap: 44px
```

Then a small primitive layer (`Button`, `Panel`, `Badge`, `Notice`, `Field`, `Table`,
`EmptyState`, `Skeleton`) and only then page work. Non-negotiables:

- WCAG AA contrast in both themes; dark-mode `button.danger` is currently 2.43:1.
- Every input has a `<label>`; icon-only controls have `aria-label`.
- `aria-live="polite"` for async results; focus visible everywhere; modal focus trap.
- Tables: `scope="row"/"col"`, no empty `<th>` over action columns.
- `prefers-reduced-motion` respected.
- Empty, loading, error, no-permission and bot-not-in-guild states for every route.

## Human-readability test

Read the card aloud as if explaining to a server admin on Discord. If it sounds like a
release note, a marketing page, or an AI assistant, rewrite it.

---

# Discord visual system (in-bot)

Goal: every card looks like it belongs to one product — sleek, modern, quiet. Discord gives us
Container accent colours, separators, section text, thumbnails and buttons. Use them
deliberately.

## Accent colours (semantic, never decorative)

| meaning | accent | use |
|---|---|---|
| neutral / info | `#5865F2` | settings, lists, module home, help |
| success | `#3BA55D` | completed action, saved, created |
| warning | `#FAA61A` | partial success, needs attention, locked |
| danger | `#ED4245` | failed action, destructive confirmation, errors |
| muted | `#4E5058` | archived, disabled, "nothing here" |

One accent per card. Never two. A card that changes meaning between renders must change accent.

## Layout

```
[accent]
  Title                     ← 2–5 words, no punctuation
  one-line context          ← muted, who/what
  ───────                   ← separator only when there are 2+ sections
  Section label             ← bold, sentence case
  value rows                ← **Label** — value, max 5 per section
  ───────
  [primary] [secondary]     ← max 2 buttons; destructive second and danger-styled
```

- Max 3 sections per card. More → paginate with `paginatedCard`.
- Max 1 thumbnail (user avatar / guild icon / module emoji), right side.
- Footers only for throwaway context: guild name, page `3/7`, warning codes. Never put
  action hints in the footer — put them in the body.
- No walls: if a value needs more than ~90 characters, it becomes its own section or a
  sub-page.

## Status glyphs (one vocabulary, everywhere)

`●` online/active · `○` paused · `◐` degraded · `✓` done · `!` warning · `✕` failed

Never mix these with unrelated emoji in the same row. A module's own emoji goes in the title
only.

## Surfaces that must be redesigned (not just restyled)

1. `/help` + module catalogue — currently a text dump; becomes a browsable category card with
   module emoji, one-line purpose, and an "Open" button per module.
2. `/about` — pitch card, no version laundry list; versions in a second section.
3. Module settings pages (`/lumi`) — `settingsCard` with grouped sections, current values as
   the row value (not "Not set"), and the action row always visible.
4. Admin panel hub — summary header + add-on list + submenus (already partly done), unified
   with the same accent vocabulary.
5. Every module's "status" card — one accent, three sections max, real numbers.
6. Every error card — what failed, why (if known), what to do. Never a stack trace, never a
   Prisma/Redis string.
7. Confirmation cards for destructive actions — danger accent, explicit consequence line,
   typed confirmation id, default action is Cancel.

## Quality bar

A new server owner should be able to read any card on a phone, at 360px width, without
scrolling sideways and without asking what a word means. If a card needs a legend, the card
is wrong.
