# dash-ux — Dashboard routes: flows, IA, copy

Scope: `apps/dashboard/src/routes/**`, `apps/dashboard/src/lib/components/{ConfirmForm,ConfigFieldInput,NodePicker}.svelte`, `apps/dashboard/src/lib/server/{auth,validation,security}.ts`, `src/admin/panel/{hubViews,registry}.ts`, `modules/*/*/manifest.json` | Files: 39 routes (+9 read outside) | LOC: 6562 routes

## Summary

- 10 sidebar links + a guild "Overview" hub that re-presents `/stats`, `/cases` and `/security` — a 4th copy of the same data, not a hub.
- There is **no way to invite the bot** from the dashboard, and "bot not in guild" is only shown on Overview with developer copy (`BOT_TOKEN`), while `guild.leftAt` is loaded and never rendered.
- `/security` is a second, differently-validated editor for **four** module config keys that also have module pages (`security`, `panic`, `backups`, `verification`). Same settings, two rules.
- `/music` never reads `form`, so every action failure (including "Track query or URL is required") is invisible; it is also the only place with icon-only controls.
- Jargon and raw IDs are the default: snowflake text boxes, JSON textareas for permit schedule/conditions and ticket questions, plus dev tables (`guild_modules` stale rows, `Guild.settings` key list) on normal admin screens.
- Best path is fewer routes, not more: cut Overview + Stats, fold Features into Tickets/Menus, reduce Security to panic + backups, hide Add-ons from non-owners.

## Findings

### F1 — Delete the duplicate module-config editors on `/security`; keep only panic + backup restore
- Severity: high
- Category: coherence
- Where: `apps/dashboard/src/routes/guilds/[guildId]/security/+page.svelte:122-361` (verification + security module), `:363-436` (panic trigger config), `:438-479` (backup config); `apps/dashboard/src/lib/server/security.ts:266-346`; compare `apps/dashboard/src/routes/guilds/[guildId]/modules/[module]/+page.svelte:175-198`
- Problem: `Guild.settings.security|panic|backups|verification` are writable from `/security` (Zod schemas in `security.ts`) and again from `/modules/security|panic|backups|verification` (`parseConfigForm` over the manifest). The two paths accept different fields: `/security` verification has no `webBaseUrl` (present in `modules/security/verification/manifest.json`), and `/security` writes `GuildModule.enabled` for verification (`security.ts:342-346`) behind a checkbox worded "Verification enabled", while the module page uses the manifest `enabled` field. Audit actions also differ (`dashboard.security.verification_config` vs `dashboard.module.config`).
- Fix: reduce `/security` to Panic mode (live action) + Backups (list/preview/restore) + a one-line link to `/modules/security`, `/modules/verification`; delete `saveSecurityConfig`/`saveVerificationConfig`/`savePanicConfig`/`saveBackupsConfig`, their four forms and four Zod schemas. One writer per config key.
- Effort: M
- Confidence: high
- Dedupe-key: security-page-duplicates-module-config

### F2 — `/music` must render `form`; today every action failure is silent
- Severity: high
- Category: ui
- Where: `apps/dashboard/src/routes/guilds/[guildId]/music/+page.svelte:5` (`let { data } = $props();` — no `form`), `:190-199`, `:101-171`; `apps/dashboard/src/routes/guilds/[guildId]/music/+page.server.ts:22,30,38,52,66,73,89,105,112,120,135,151`
- Problem: all 13 actions `return { success: true }` or `fail(400|500, { error })`; the page never reads `form`, so "Track query or URL is required", RPC failures and "module disabled" all look like nothing happened. Enqueue silently no-ops if the bot is unreachable. Controls use `use:enhance` with no pending callback, so double-taps fire duplicate `skip`/`remove` RPCs, and `title=` is the only label on 🔀/⏭/⏹ (invisible on touch, ignored by screen readers).
- Fix: read `form`, render `form.error` next to the enqueue form and a `notice ok` for success; use `use:enhance(({ cancel }) => { pending = true; return async ({ update }) => { pending = false; await update(); }; })` to disable buttons; add `aria-label` to every icon button. If the audio module is off/absent, show "Audio is disabled for this server" instead of "Ensure the Lumi bot process is running".
- Effort: S
- Confidence: high
- Dedupe-key: music-page-ignores-form

### F3 — Add a bot-invite CTA and a guild-layout bot-absence banner
- Severity: high
- Category: ui
- Where: `apps/dashboard/src/routes/guilds/[guildId]/+page.svelte:6-11` (only banner, copy mentions `BOT_TOKEN`), `apps/dashboard/src/routes/guilds/[guildId]/+layout.server.ts:28` (`leftAt` returned), `apps/dashboard/src/routes/guilds/[guildId]/+layout.svelte` (never uses `leftAt`/known-with-bot), `apps/dashboard/src/routes/guilds/+page.svelte:19-28`
- Problem: no invite URL exists anywhere in the dashboard (`grep invite` → only `oauth2/authorize` for login), so a user who lands on a server where the bot is absent/left can configure modules, get "Saved…" toasts, and never learn how to fix it. `leftAt` is fetched but unused; every route except Overview lacks the warning.
- Fix: render the banner in `+layout.svelte` from `guild.leftAt`/`botPresent`, with an "Add Lumi to this server" button (`https://discord.com/oauth2/authorize?client_id=<app>&scope=bot+applications.commands&guild_id=<id>&disable_guild_select=true`), and surface the same button in the `/guilds` empty state and on `/modules` when the bot is offline. Move `botPresent` into the layout load so all pages share it.
- Effort: S
- Confidence: high
- Dedupe-key: no-bot-invite-cta

### F4 — Hide the Add-ons nav item from non-owners (the route 403s them)
- Severity: high
- Category: coherence
- Where: `apps/dashboard/src/routes/guilds/[guildId]/+layout.svelte:15`; `apps/dashboard/src/routes/guilds/[guildId]/addons/+page.server.ts:69-70, 81-82, 197-198`; `apps/dashboard/src/routes/+page.svelte:16-20`
- Problem: every Add-ons load/action calls `requireBotOwner` and throws a bare `403 "Only bot owners can manage add-ons."`, but the sidebar link is unconditional and the root page advertises "configure modules, permits, security, tickets, and add-ons" to all Manage-Server users. Result: a normal admin's most prominent developer surface is a dead end.
- Fix: return `isBotOwner` from `+layout.server.ts` (and `+layout.server` of `/guilds`), filter the `links` array, and change the root copy to drop "add-ons". Keep the route owner-only.
- Effort: S
- Confidence: high
- Dedupe-key: addons-link-not-owner-gated

### F5 — Fix the "Enforce permits" explanation — the dashboard copy describes the opposite behaviour
- Severity: high
- Category: ui
- Where: `apps/dashboard/src/routes/guilds/[guildId]/settings/+page.svelte:89-94`; truth: `src/core/access.ts:38,73-79`; in-Discord: `src/admin/panel/hubViews.ts:104-114`
- Problem: dashboard label "Enforce permits for module commands" + hint "command execution must pass the permit chain in addition to Discord permissions" implies an additive check. The code (`managerBypass: false`) *removes* the Administrator/Manage-Server bypass for every permit-gated command, and the Discord panel says so ("Administrator and Manage Server no longer bypass permits"). An owner who trusts the dashboard hint can lock themselves out of all commands.
- Fix: use one string in both surfaces: "Enforce permits — Administrators and Manage Server no longer bypass permit checks. Enable only after your permits are correct." Drop "module commands" (it is not module-scoped).
- Effort: S
- Confidence: high
- Dedupe-key: enforce-permits-copy-divergence

### F6 — Scope result notices to their form; stop leaking schema field keys
- Severity: medium
- Category: ui
- Where: `apps/dashboard/src/routes/guilds/[guildId]/security/+page.svelte:50-55` (one notice above 6 independent forms, last form at `:438`), `apps/dashboard/src/routes/guilds/[guildId]/features/+page.svelte:304-309` (4 sections, last at `:561`), `apps/dashboard/src/lib/server/validation.ts:60-68`
- Problem: `parseInput` prefixes errors with the raw schema key, so a user saving the Backups panel sees `intervalHours: ...` (and settings users see `messageLogChannel: Expected a Discord snowflake ID…`) in a notice ~600px above the form they submitted, while success toasts for bottom-of-page forms render off-screen. Users read this as "nothing happened" or as an internal error.
- Fix: return `{ field, message }` from `parseInput` (drop the `path` prefix from user copy), render `aria-invalid` + message under the offending `ConfigFieldInput`/field, and give each `<form>` its own `form?.notice` slot (or use `applyAction` scoped per action). Cheapest interim: move the notice into the same panel as the form and strip the `key:` prefix.
- Effort: M
- Confidence: high
- Dedupe-key: page-global-form-notice

### F7 — Sticky-form behaviour on the non-enhanced pages (validation wipes input, no unsaved-change guard)
- Severity: medium
- Category: ui
- Where: `apps/dashboard/src/routes/guilds/[guildId]/settings/+page.svelte:19`; `security/+page.svelte:124,240,321,365,440`; `features/+page.svelte:116,24,518`; `permits/[permitId]/+page.svelte:53,209`
- Problem: none of these forms use `use:enhance`, so on `fail()` SvelteKit re-renders from `data` and every field the user typed reverts to the stored value — including the 15-field ticket-category form and the permit editor. Navigating away (sidebar click, `Back`) silently discards the same work, with no dirty-state warning. Only `/modules/[module]` (`:183`) is enhanced.
- Fix: add `use:enhance` to every mutating form (module page already proves the pattern) and, for multi-panel pages, a single `beforeNavigate` dirty guard on the longest form. Do not restore `form` values by hand — enhanced handling preserves DOM state.
- Effort: M
- Confidence: high
- Dedupe-key: non-enhanced-forms-lose-input

### F8 — Cut the Overview hub and two routes: recommended 6-item sidebar
- Severity: medium
- Category: ui
- Where: `apps/dashboard/src/routes/guilds/[guildId]/+layout.svelte:5-16`; `routes/guilds/[guildId]/+page.svelte:18-57` (stat cards/quick actions), `:99-112` (backups); `routes/guilds/[guildId]/stats/+page.svelte:12-46`; `routes/guilds/[guildId]/cases/+page.svelte:53`
- Problem: Overview's four stat cards are `/stats` again; its "Recent audit activity" is `/cases` again; its Backups panel is `/security` again; its quick actions are the sidebar again — 3 of 4 actions open pages that a 10-item sidebar already shows, and it omits Tickets/Verification/Cases, the pages people actually visit. There is no Moderation entry at all, so moderation config is "Modules → scroll → Configure".
- Fix (route tree): keep `/modules`, `/modules/[module]`, `/permits`, `/permits/[permitId]`, `/cases`, `/settings`, owner-only `/addons`; make `/` (guild root) = Modules list with a compact 4-stat strip; delete `routes/guilds/[guildId]/stats/`, delete the Overview panels and the `stats` sidebar link; split `features` → role menus on `/modules/menu-admin` and ticket categories/panels on `/modules/tickets` (today the tickets module page cannot edit categories at all); keep `/security` as Panic + Backups only (F1); keep `/music` only if it becomes a real page (F2), otherwise cut it — Discord already has the controls.
- Effort: L
- Confidence: medium
- Dedupe-key: dashboard-route-tree-bloat

### F9 — Dev-only and raw-JSON surfaces reachable by normal admins
- Severity: medium
- Category: ui
- Where: `permits/[permitId]/+page.svelte:124-135` (Schedule JSON / Conditions JSON textareas), `:116-122` (whitelist scopes as `role:123…` textarea); `features/+page.svelte:282-290` ("or paste a JSON array for menu questions"), `:549-551` (category IDs one per line), `:194-215` (staff/ping/required role-ID textareas); `lib/components/ConfigFieldInput.svelte:59-67` (any `type: "json"` field, e.g. `betrayal.actions`); `modules/+page.svelte:157-199` ("Stale database entries" exposes `guild_modules` rows); `settings/+page.svelte:103-116` ("Stored settings keys"); `addons/+page.svelte:120-143` ("Install by name"), `:148-171` (clone by HTTPS URL)
- Problem: six separate raw-format editors plus three internals dumps are part of the everyday admin flow, so the UI both teaches a schema and hides it (no validation message points at the JSON, and an invalid blob fails with the generic page notice from F6).
- Fix: (a) permit schedule → two `datetime-local` inputs + "repeat" select; conditions → typed rows; whitelistScopes → target picker. (b) ticket questions → repeatable "question" rows; panel categories → multi-select of existing categories; staff/ping/required roles → role multi-select (the bot already lists roles via RPC). (c) Move stale-entry cleanup + settings-key list behind an owner-only "Advanced" section. (d) Keep `json` config type only for addon manifests and render `datalist`-less monospace with a "JSON" warning label. If any of this is out of budget, at minimum label those inputs "Advanced (raw JSON)".
- Effort: L
- Confidence: high
- Dedupe-key: raw-json-admin-surfaces

### F10 — Replace snowflake text boxes with the pickers the codebase already has
- Severity: medium
- Category: ui
- Where: `settings/+page.svelte:36-77` (four channel-ID boxes); `security/+page.svelte:326-334, 351-355, 245-251` (channel ID text, role-ID textarea, user-ID for verification links); `features/+page.svelte:376-382` (role ID); `lib/components/ConfigFieldInput.svelte:91-112` (channel/role → `<input placeholder="Channel ID">`); positive example `security/+page.svelte:174-199` (role `<select>`) and `modules/[module]/+page.svelte:135-139` (voice-channel `<select>`)
- Problem: the same concept has three treatments — a role `<select>`, a channel `<select>` (tempvc), and raw ID boxes everywhere else. On a phone, entering a channel ID means leaving the dashboard to enable Developer Mode and copy an ID; on desktop it invites typos that only fail server-side ("Expected a Discord snowflake ID" — invisible prefix from F6).
- Fix: extend the existing `fetchGuildChannels`/role-list RPC to one `<ChannelSelect>`/`<RoleSelect>` pair (falling back to the text input when RPC is down, as tempvc does with `channelsError`) and use them in `ConfigFieldInput` for `channel`/`role`/`multi-channel`/`multi-role`, plus `/settings`, `/security`, `/features`, `/permits/[id]`.
- Effort: M
- Confidence: high
- Dedupe-key: snowflake-text-inputs

### F11 — Modules list: no search, stale optimistic shadow, inconsistent toggle
- Severity: medium
- Category: ui
- Where: `apps/dashboard/src/routes/guilds/[guildId]/modules/+page.svelte:8-33` (`enabledOverrides` never cleared), `:99-155` (all groups expanded, no filter); `routes/guilds/[guildId]/modules/[module]/+page.svelte:35-45` (non-enhanced toggle → full page reload, unlike the list's enhanced toggle)
- Problem: toggling takes 3 clicks and the ~30-module list is one long page with no name/module search or "enabled only" filter. After a successful toggle `enabledOverrides[module.name]` permanently shadows the reloaded server value (line 28), so a change made in Discord/the panel during the session is invisible. The detail page's Disable button does a full document reload and drops the success notice position, unlike the list toggle which patches in place.
- Fix: bind the toggle result to `data` only (let `update()` re-render, delete `enabledOverrides`; use `applyAction`-driven checked state), add a single search box + "enabled only" toggle over `groups` (filter, don't paginate), and route the detail-page toggle through the same enhanced helper. Enjoy the reduced page count from F8.
- Effort: S
- Confidence: high
- Dedupe-key: module-list-toggle-state

### F12 — Settings drops the server's `warning`
- Severity: low
- Category: bug
- Where: `apps/dashboard/src/routes/guilds/[guildId]/settings/+page.server.ts:95-114`; `routes/guilds/[guildId]/settings/+page.svelte:11-16`
- Problem: `save` returns `{ success, warning }` (cache-invalidation/dual-write warning from `setGuildSettings`) but the page only renders `success`/`error`; the warning is silently discarded, so a partial save looks clean. Every other page renders `form?.warning`.
- Fix: add the `{#if form?.warning}` notice block to `settings/+page.svelte` (copy from `modules/+page.svelte:76-78`).
- Effort: S
- Confidence: high
- Dedupe-key: settings-drops-warning

## Route table

| route | purpose | primary action | verdict |
|---|---|---|---|
| `/` | sign-in landing | Sign in with Discord | keep (drop "add-ons" in copy, F4) |
| `/auth/{login,callback,logout}` | OAuth + PKCE | — | keep |
| `/guilds` | guild picker (only multi-guild entry) | open server | keep; add invite CTA + split empty-state causes |
| `/guilds/[id]` Overview | 4 stat cards + 6 audit rows + backup teaser | click through | **cut** — duplicates `/stats`, `/cases`, `/security` (F8) |
| `/guilds/[id]/modules` | module catalog + toggles | Enable/Disable | keep, becomes guild landing (F8/F11) |
| `/guilds/[id]/modules/[module]` | manifest config + tempvc generators | Save configuration | keep — the canonical config editor (F1) |
| `/guilds/[id]/permits` | permit list + create | Create permit | keep |
| `/guilds/[id]/permits/[permitId]` | permit definition + assignments | Save / Assign | keep; remove JSON textareas (F9) |
| `/guilds/[id]/cases` | audit log / moderation cases | filter | keep; rename "Moderation & audit" |
| `/guilds/[id]/settings` | prefix, enforcePermits, log channels | Save settings | keep (copy fix F5, warning F12, pickers F10) |
| `/guilds/[id]/security` | panic, verification, security cfg, backups | Start panic / restore | **merge**: keep Panic + Backups only; rest → module pages (F1) |
| `/guilds/[id]/features` | role menus, ticket categories, panels, tickets | Create/save | **split** into `/modules/menu-admin` + `/modules/tickets`; cut "Recent tickets" (already in `/cases`) (F8) |
| `/guilds/[id]/stats` | snapshots + 7-day events | — | **merge** into the guild landing strip; delete route (F8) |
| `/guilds/[id]/music` | live playback + queue | enqueue / transport | **cut or fix**: zero error feedback, 600 lines of bespoke UI + RPC surface Discord already has (F2) |
| `/guilds/[id]/addons` | repo/install management | install/uninstall | keep, owner-only + hidden from others (F4) |
| `/verify/[token]` | public captcha verification | Verify me | keep — best state coverage in the app |
| `+error` | 403/404/500 | back | keep; add "you need Manage Server" reason |
| `/healthz` | probe | — | keep |

Sidebar after: Modules · Permits · Cases · Server settings · Security · Add-ons (owner) — 6, from 10.

## Top 6 UX wins

1. **One writer per config key** — delete `/security`'s four duplicated config panels (F1). Removes a whole class of "which page wins?" bugs.
2. **Render `form` on `/music`** (F2) — 13 actions currently fail silently; smallest fix with the largest perceived-reliability gain.
3. **Invite-the-bot CTA + layout-level absence banner** (F3) — today the app can be configured for a guild it cannot act on, with no escape hatch.
4. **Field-level errors + per-form notices** (F6) — stop showing `intervalHours:` above six unrelated forms.
5. **Pickers instead of snowflakes / raw JSON** (F9+F10) — makes moderation and logging config doable on a phone at all.
6. **Cut Overview + Stats and split Features** (F8) — 10 sidebar items → 6, one duplicate dashboard gone.

## Deletion candidates

| path | reason | risk |
|---|---|---|
| `apps/dashboard/src/routes/guilds/[guildId]/stats/` (both files) | fully duplicated by Overview stat cards and by the landing strip recommended in F8; read-only, no links beyond sidebar | low — keep the loader query if the strip needs snapshots |
| `apps/dashboard/src/routes/guilds/[guildId]/+page.svelte:18-57` (stat grid + quick actions) | duplicates `/stats` and the sidebar | low |
| `apps/dashboard/src/routes/guilds/[guildId]/security/+page.svelte:122-361, :363-436, :438-479` + `lib/server/security.ts:266-346` | duplicate config editors (F1) | medium — Panic action buttons must stay |
| `apps/dashboard/src/routes/guilds/[guildId]/features/+page.svelte:561-593` ("Recent tickets") | duplicates `/cases`; no actions, no pagination | low |
| `apps/dashboard/src/routes/guilds/[guildId]/modules/+page.svelte:8-13, :20-33` (`enabledOverrides` machinery) | shadows server truth after `update()` (F11) | low |
| `apps/dashboard/src/routes/guilds/[guildId]/music/` (whole route) | 600 LOC bespoke player, no `form` handling, RPC-only value duplicates Discord | medium — owner may value it; fix F2 first, then decide |

## Long tail

- `guilds/+page.svelte:19-28` empty state conflates "no Manage Server" with "OAuth grant missing" and only offers "Sign in again"; add the invite CTA and a support line.
- `permits/+page.svelte:125` create button `disabled` with no explanation; when the node RPC fails, `NodePicker` shows `No nodes match “”` instead of "permission list unavailable".
- `ConfirmForm.svelte:42` no pending/disabled state on submit — double click double-deletes (second returns "already removed").
- `+layout.svelte:55-57` "not synced to database" is internals-speak for "Lumi has not seen this server yet".
- `guilds/[guildId]/+page.svelte:34-40` member count is a snapshot rendered as current; label it "members (last snapshot, 3 Dec)".
- `modules/[module]/+page.svelte:210-216` reset panel deletes tempvc generators too, but the button says only "Reset settings".
