# dash-design — Dashboard design system, components, and accessibility

Scope: `apps/dashboard/src/app.css`, `src/app.html`, `src/lib/components/*`, `src/routes/**/*.svelte` (all 18 pages/layouts read in full) | Files: 25 | LOC: 5542

## Summary (max 6 bullets)

- There **is** a token layer, but only for colour + one radius + one shadow. Spacing, type scale, motion and elevation are ad-hoc: 22 distinct `rem` spacing values, 6 distinct radii (3/4/6/7/8/14px), `--radius` bypassed ~20×.
- There is **no component layer** — buttons, panels, notices, tables, badges, and empty states are global CSS classes plus per-page re-invention. `music/+page.svelte` ships a second, incompatible button/input system (8 classes).
- Contrast is genuinely good (muted 5.5:1, accent 8.98:1 in dark) with one real failure: `button.danger` in dark mode is **2.43:1** because `color: #fff` is hardcoded against a light `--danger`.
- Accessibility is inconsistent rather than absent: skip link, `aria-current`, `role=alert/status`, `aria-invalid`, labelled inputs on 11 pages — then 0 `<label>` and 4 emoji-only buttons on the music page, 0 `scope=` on 16 tables, 0 `aria-live`, 0 focus management in the two custom widgets.
- Vertical rhythm is accidental (`style="margin-top:Xrem"` ×39) and horizontal measure is unbounded: 1760px content × `minmax(220px,1fr)` yields ~6-column forms on a desktop monitor.
- Verdict: **a well-chosen palette and type default wearing a CSS file, not a designed product.** It reads as a tidy admin template; it does not read as Lumi. Close the gap with tokens + ~7 primitives, not a rewrite.

## Findings

### F1 — Replace the pseudo-token layer with real space/type/radius/motion scales
- Severity: medium
- Category: ui
- Where: `apps/dashboard/src/app.css:1-33` (only 13 tokens), `app.css:13` (`--radius: 10px`), `app.css:203` (`7px`), `app.css:244` (`8px`), `app.css:490` (`14px`), `lib/components/TimezoneSelect.svelte:154,190` (`6px`,`8px`), `lib/components/NodePicker.svelte:240,256` (`4px`,`6px`), `routes/guilds/[guildId]/music/+page.svelte:405,421,486,496,529,547` (`3,4,6,8px`)
- Problem: Colour is tokenised properly; everything else is not. 22 distinct spacing values (`0.1rem` … `3rem`) and 6 radii mean no spacing rhythm exists, and `--radius` is ignored by every component that defines its own radius.
- Fix: Keep the palette but rename to `--color-*`, and add exactly these (no more):
  ```css
  :root{
    --color-bg; --color-surface; --color-surface-alt; --color-line;
    --color-ink; --color-muted; --color-accent; --color-on-accent;
    --color-danger; --color-on-danger; --color-warn; --color-ok;
    --color-danger-soft: color-mix(in srgb, var(--color-danger) 8%, var(--color-surface));

    --space-1:.25rem; --space-2:.5rem; --space-3:.75rem; --space-4:1rem;
    --space-5:1.5rem; --space-6:2rem; --space-7:3rem;

    --radius-sm:4px; --radius-md:8px; --radius-lg:12px; --radius-pill:999px;

    --text-xs:.75rem; --text-sm:.875rem; --text-md:1rem; --text-lg:1.25rem;
    --text-xl:clamp(1.5rem,2.4vw,2rem);
    --leading-tight:1.2; --leading-body:1.55;
    --weight-normal:400; --weight-medium:600;

    --shadow-1:0 1px 0 rgb(20 30 25 / 6%);
    --motion-fast:120ms; --motion-base:200ms; --ease:cubic-bezier(.2,.8,.2,1);

    --sidebar-w:230px; --content-max:1100px; --tap:44px;
  }
  ```
  Then delete `--radius` and `--shadow` and replace every literal in the files above. `--color-on-danger` must be defined **per scheme** (see F3).
- Effort: M
- Confidence: high
- Dedupe-key: dash-token-scale

### F2 — Build 7 primitives so pages stop re-inventing buttons, panels, badges and notices
- Severity: high
- Category: coherence
- Where: `app.css:347-385` (global button), `app.css:398-443` (notice+badge), `music/+page.svelte:401-594` (`.btn-icon`, `.btn-primary-action`, `.btn-secondary`, `.btn-sm`, `.btn-micro`, `.btn-danger`, `.btn-submit`, `.input`, `.slider`), `lib/components/NodePicker.svelte:237-250` (`.clear-button`), `lib/components/TimezoneSelect.svelte:147-160` (`.timezone-trigger`)
- Problem: Three parallel button implementations. The music page's buttons use `border-radius:8px` where the system uses `7px`, its own `padding` scale, its own hover rules (`border-color: var(--accent)`), and it redefines `input` as `.input` with `background: var(--surface)` while `app.css:319` uses `var(--bg)`. Nothing about music matches any other page.
- Fix: Delete the `music` local button/input block and use `button`, `button.secondary`, `button.danger`, `button.small`. Add the missing primitives so there is exactly one of each: `Button.svelte` (variant: primary|secondary|danger|ghost, size: md|sm), `Panel.svelte` (variant: section|card|link, `flush` prop replacing `style="box-shadow:none"`), `Badge.svelte` (tone: neutral|ok|warn|danger, `text` required so status is never colour-only), `Notice.svelte` (tone: info|ok|warn|error, `live: assert|status`), `Field.svelte` (label + hint + error slot, `full` and `check` variants), `EmptyState.svelte`, `Table.svelte` (wraps `.table-wrap`, adds caption + `scope="col"`).
- Effort: L
- Confidence: high
- Dedupe-key: dash-ui-primitives

### F3 — Fix dark-mode destructive button contrast (2.43:1)
- Severity: medium
- Category: ui
- Where: `apps/dashboard/src/app.css:372-375` (`button.danger { background: var(--danger); color: #fff; }`), `app.css:28` (`--danger:#ef8a82` in dark)
- Problem: `#fff` is hardcoded. In dark mode `--danger` is a pale salmon, giving 2.43:1 where AA needs 4.5:1. Every "Disable", "Start panic mode", "End panic mode" and "Confirm delete" button is unreadable in dark mode. (Light mode is fine at 6.81:1.)
- Fix: `--color-on-danger:#fff` in `:root`, `--color-on-danger:#3a0b08` in the dark block; `button.danger{color:var(--color-on-danger)}`. Audit all other fixed `#fff`/`#000` literals the same way.
- Effort: S
- Confidence: high
- Dedupe-key: dash-danger-dark-contrast

### F4 — `.badge.ok` is used but never defined; `.badge` carries six unrelated meanings
- Severity: medium
- Category: ui
- Where: `routes/guilds/[guildId]/music/+page.svelte:63-71` (`class="badge status-badge {isPlaying ? 'ok' : …}"`), `app.css:418-443` (defines `.on`, `.off`, `.warn` — no `.ok`)
- Problem: The playing state renders an unstyled badge, so "PLAYING" and the default state look identical apart from text. Separately, one class is used as status (on/off), enum label (`multiple`, `Grant`, `built-in`), counter (`3 modules`), page kicker (`Lumi v2`), table cell (`mod.ban`) and overlay chip — so tone and emphasis cannot be tuned.
- Fix: Define the variant you actually use (`ok|warn|danger|neutral`) once and delete `.on`/`.off`; then split usage: `Badge tone` for state, `Tag` (or plain `<code>`) for enum/id/counter labels, and a real `h1`/eyebrow for the page kicker.
- Effort: S
- Confidence: high
- Dedupe-key: dash-badge-ok-missing

### F5 — Async feedback is copy-pasted 8× and silently dropped on 2 pages
- Severity: medium
- Category: coherence
- Where: `features/+page.svelte:304-309`, `security/+page.svelte:50-55`, `settings/+page.svelte:11-16`, `addons/+page.svelte:13-18`, `permits/+page.svelte:16-18`, `permits/[permitId]/+page.svelte:37-42`, `modules/+page.svelte:73-81`, `modules/[module]/+page.svelte:49-57`
- Problem: The same `form?.success` / `form?.error` / `form?.warning` triple is hand-written on 8 pages. `features` and `addons` render success/error but not `form?.warning`; `permits` renders only error. There is no toast, no skeleton, and no pending state beyond one `disabled` attribute (`modules/+page.svelte:46-52`), so users get no feedback on the other 7 POST forms. `aria-live` appears 0 times in the codebase.
- Fix: One `<FormFeedback {form} />` rendered from `+layout.svelte` (or each page's top) that renders all three tones as `Notice` with `role="status"` / `role="alert"`; add `use:enhance` + `aria-busy` to every POST form. This deletes ~40 lines of duplication and fixes the two missing branches.
- Effort: M
- Confidence: high
- Dedupe-key: dash-form-feedback-dup

### F6 — Music page: zero labels and emoji-only buttons
- Severity: high
- Category: ui
- Where: `music/+page.svelte:102-133` (🔀/⏭/⏹/🔁, `title` only), `music/+page.svelte:160-168` (volume range, no label), `music/+page.svelte:191-197` (query input, `placeholder` only), `music/+page.svelte:255-261` (`✕` with `title="Remove"`)
- Problem: The page has **0 `<label>` elements** in 600 lines. The queue input relies on placeholder text (fails WCAG 1.3.1/3.3.2), the volume slider has no accessible name at all, and five controls are named only by an emoji glyph whose accessible name is "twisted rightwards arrows" — or by `title`, which is not exposed consistently.
- Fix: `<label for="queue-query" class="sr-only">Track or URL</label>`, same for the slider; replace emoji buttons with `<Button aria-label="Skip track">` plus a `.sr-only` label, or add `aria-label` on each and mark the glyph `aria-hidden="true"`. Also add a confirm step for "Clear Queue" (`music:214-218`), which is destructive and inconsistent with `ConfirmForm` everywhere else.
- Effort: S
- Confidence: high
- Dedupe-key: dash-music-a11y

### F7 — 16 tables with no `scope`, 7 unnamed action columns
- Severity: medium
- Category: ui
- Where: `app.css:260-288`; `features/+page.svelte:342,491`, `addons/+page.svelte:73,188`, `security/+page.svelte:282,493`, `permits/[permitId]/+page.svelte:171` (`<th></th>`); `grep 'scope='` → 0 hits
- Problem: No table declares column scope, so screen readers cannot associate cells with headers on the dense audit/backups tables; 7 tables end in an empty header for the actions column (the `modules` page does it right at `modules/+page.svelte:124` with `sr-only`, so the correct pattern already exists and is ignored elsewhere). No `<caption>` on any table.
- Fix: Roll `Table.svelte` (F2) emitting `<caption class="sr-only">`, `<th scope="col">` on every header, and `<th scope="col"><span class="sr-only">Actions</span></th>` for the trailing column; delete the 7 empty `<th>`.
- Effort: S
- Confidence: high
- Dedupe-key: dash-table-scope

### F8 — Nothing meets a 44px touch target; the mobile sidebar is a 10-item horizontal scroller
- Severity: medium
- Category: ui
- Where: `app.css:347-380` (default button ≈36px tall, `.small` ≈27px), `app.css:201-208` (sidebar link ≈35px), `app.css:539-553` (mobile sidebar `grid-auto-flow: column; overflow-x: auto`), `music/+page.svelte:572-580` (`.btn-micro` ≈22px)
- Problem: With `font-size:0.9rem` and `padding:0.48rem 0.75rem`, primary controls land at ~36px and `small` buttons at ~27px — below the 44px guide for the many one-handed destructive actions (Remove, Revoke, Uninstall). At ≤820px the sidebar becomes an unindicated horizontal scroller of 10 links with no scroll affordance and no collapse.
- Fix: Add `min-height: var(--tap)` (and `min-width` for icon buttons) to `button`/`.button`; give `.small` `min-height:36px` only on pointer:fine via `@media (pointer:coarse){ .small{min-height:var(--tap)} }`. Replace the mobile scroller with a `<details>` disclosure nav or a select-based nav.
- Effort: M
- Confidence: medium
- Dedupe-key: dash-touch-targets

### F9 — Unbounded measure makes forms render 6 columns wide
- Severity: medium
- Category: ui
- Where: `app.css:100-104` (`main{width:min(1760px,100% - 3rem)}`), `app.css:179-184` (`.shell` 230px + 1fr), `app.css:294-298` (`.form-grid{minmax(220px,1fr)}`)
- Problem: On a 1920px display the content column is ~1500px, so `.form-grid` produces six 220px columns. `features/+page.svelte:114-298` (a 15-field category form) and `security/+page.svelte:124-231` therefore read as a wall of narrow inputs with no grouping, which is the single biggest reason the product looks like a template rather than designed. `h1` on guild pages is the guild name, so every page's heading hierarchy starts at `h2`.
- Fix: `--content-max:1100px` on `.content`, `--content-max:760px` prose measure for `<p class="muted">`, and `.form-grid{grid-template-columns:repeat(auto-fit,minmax(260px,1fr));max-width:760px}`. Group long forms into `<fieldset>`s with a legend (verification / tokens / backups already are separate concerns inside one panel).
- Effort: M
- Confidence: high
- Dedupe-key: dash-content-measure

### F10 — Two custom widgets reimplement native controls with broken keyboard/focus behaviour
- Severity: medium
- Category: ui
- Where: `lib/components/TimezoneSelect.svelte:89-137` (`role="listbox"`, `role="option"` on `<button>`, no `aria-activedescendant`/arrow keys, no outside-click close), `lib/components/ConfirmForm.svelte:30-58` (button that renders itself away)
- Problem: TimezoneSelect announces a listbox but only supports mouse + Escape; Tab walks 400+ timezones, and the popup stays open after clicking any other field. ConfirmForm swaps the trigger for a form, so focus falls to `<body>` on activation and lands nowhere after Cancel — a keyboard user loses their place on every delete.
- Fix: For timezone, use native `<select>` (listbox semantics, type-ahead, keyboard for free) and drop the component — it is the only reason `TimezoneSelect.svelte` (230 lines) exists. If search is non-negotiable, keep it but add `aria-activedescendant` + Arrow/Home/End handling + `onpointerdown` outside-close. In ConfirmForm, `bind:this` the confirm button and `focus()` it in an `$effect`, restoring focus to the trigger on Cancel.
- Effort: M
- Confidence: high
- Dedupe-key: dash-custom-widget-a11y

### F11 — Five implementations of "serialise an unknown config value to text"
- Severity: low
- Category: bloat
- Where: `lib/components/ConfigFieldInput.svelte:19-32` (`textValue`), `features/+page.svelte:9-19` (`lines`, `questionsText`), `cases/+page.svelte:10-17` (`changesText`), `permits/[permitId]/+page.svelte:8-15` (`jsonValue`)
- Problem: Identical try/catch-JSON-stringify-or-`String()` logic, four copies, subtly divergent (`jsonValue` returns `""` on failure, `changesText` returns `String(value)`, `questionsText` has a string-array fast path). Any change to field rendering has to be applied four times.
- Fix: One `formatConfigValue(value, { mode: "json" | "lines" | "json-or-lines" }): string` in `lib/format.ts` (which already exists for `formatDate`). Delete the four local copies.
- Effort: S
- Confidence: high
- Dedupe-key: dash-config-serializer-dup

### F12 — Empty states, errors and motion have no owner
- Severity: low
- Category: ui
- Where: 16× `<p class="muted">No … yet.</p>` (e.g. `stats/+page.svelte:54,62,98`, `features/+page.svelte:314,445,486,564`, `addons/+page.svelte:30,177`), `music/+page.svelte:464-472,596-599` (the only designed one), `NodePicker.svelte:352-358` (a third style), `music/+page.svelte:37-45` + `modules/+page.svelte:83-88` + `addons/+page.svelte:20-24` (bot-offline re-implemented 3 ways), `music/+page.svelte:382`, `NodePicker.svelte:292`, `TimezoneSelect.svelte:172`, `grep prefers-reduced-motion` → 0 hits
- Problem: Three empty-state designs (bare muted paragraph, dashed box, centred emoji + h3) and no skeleton for any list; the same "bot RPC is down" condition is rendered as a bespoke bordered panel with inline styles, a `notice warn`, and a `notice warn` + muted error — pick one. Three transitions exist with no reduced-motion guard (including a 300ms width animation).
- Fix: `EmptyState.svelte` (icon, title, one-sentence next action) for all 16; `notice warn` everywhere for bot-offline; `@media (prefers-reduced-motion: reduce){ *{transition-duration:1ms !important;animation-duration:1ms !important} }` in `app.css`.
- Effort: M
- Confidence: high
- Dedupe-key: dash-empty-motion

## Deletion candidates (table)

| path | reason | risk |
| --- | --- | --- |
| `src/lib/components/TimezoneSelect.svelte` (230 LOC) | `role=listbox` without keyboard is a regression vs native `<select>`; used twice, both inside `.field` | low — replace with `<select>` in `permits/+page.svelte:105` and `permits/[permitId]/+page.svelte:103` |
| `music/+page.svelte:272-600` local `<style>` block | 8 bespoke button classes + `.input`/`.slider` duplicating `app.css:314-385` | medium — needs F2 primitives first, else the page loses all styling |
| `app.css:431-443` `.badge.on/.off` | replaced by tone tokens (F4); 13 call sites to update | low |
| `app.css:13` `--radius` | 3 of ~23 consumers use it; delete after F1 rename | low |
| Local serialisers `features:9-19`, `cases:10-17`, `permits/[permitId]:8-15` | 4th/5th copy of one helper (F11) | low |
| `<style>` blocks in `modules/+page.svelte:201-268`, `cases/+page.svelte:247-281` | pure spacing/width tweaks that `Panel`/`Table` props should own | low |
| `ConfigFieldInput.svelte` | single call site (`modules/[module]/+page.svelte:190`) — but 132 LOC, so keep as a component, do not inline | — |
| `EscalationInput.svelte` | single call site (`modules/[module]/+page.svelte:188`) — keep; it is genuinely complex (237 LOC, validation + serialisation) | — |

Inline-candidate answer, explicitly: **none.** The two single-use components (`ConfigFieldInput`, `EscalationInput`) are single-use only because the config form has one consumer, and both are large enough (132 / 237 LOC) that inlining them into `modules/[module]/+page.svelte` would push that page past 350 lines. The real duplication runs the other direction: `ConfirmForm` (6 call sites, 82 LOC) and `NodePicker` (3 call sites) are correctly extracted, while `Button`, `Panel`, `Badge`, `Notice`, `Field`, `Table`, `EmptyState` are missing entirely and are hand-rolled on every page.

## Do-not-touch

- `app.css:1-33` palette values — they were contrast-checked: muted 5.50:1 on light and 7.25:1 on dark, accent 8.98:1 in dark, warn 5.06:1. Only `button.danger`'s text colour is wrong (F3). Do not "improve" the hues.
- `app.css:106-119` `.skip-link` + `+layout.svelte:6` + `<main id="main">` — correct and complete.
- `app.css:338-345` focus-visible ring — present on input/select/textarea/button/a. Add `summary` and `[role=option]` to the selector list; do not replace the ring with `outline:none` + box-shadow.
- `ConfirmForm.svelte:45` inline confirm instead of a modal — deliberate and better than a focus-trapped dialog; only the focus hand-off (F10) needs fixing.
- `+layout.svelte:8-36` topbar/sidebar structure and `aria-current` logic (`+layout.svelte:21-25`) — correct, keep.
- `ConfirmForm`'s `role="alert"` on the message and `Notice` instances that already use `role="status"` — already correct; the fix is consistency, not replacement.
