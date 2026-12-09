# Modules

Packages: `@lumi/module-contracts` (type surface), `@lumi/module-kit`
(runtime: `defineModule`, guards, locks, helpers, testing), `@lumi/module-runtime`
(discovery + loader).

## Architecture: Built-in Services vs Toggleable Modules

**Built-in Services** (always running, non-disableable):

- `src/core/` — Gateway, lifecycle, interaction/prefix dispatch, built-in
  commands, RPC control server, service wiring
- `src/admin/` — Module management, config, `/lumi` panel, owner commands

**Toggleable Modules** (enable/disable per guild via `/lumi` → Modules).
Every nested directory under `modules/` with a `manifest.json` is one module
with its own entry file. Bundled modules and add-ons share one contract; the
only difference is their discovery root (`modules/` vs `data/addons/`) and
`origin`.

### Utility

- `afk` — AFK status with mention replies and nickname prefix. Its `messageCreate` listener skips prefix and mention-prefix `afk` commands (`<prefix>afk` / `@bot afk`) so updating an AFK reason never races with removal of the welcome-back card, and only queries mentioned users when `mentionReply` is enabled.
- `nick` — Nickname changes with role hierarchy checks, `botMember(guild)` (`fetchMe()` fallback), and optional self-service
- `tempvc` — Join-to-create temporary voice channels with ownership controls. Creation, expiry refresh, and sweep deletion serialize on a per-channel lock so two joins cannot create duplicate channels and a rejoin cannot race an expired-channel delete.
- `info` — Avatar, banner, whois, serverinfo, and consolidated `/info` commands (user, channel, role, emoji)
- `reminders` — Durable DM-first reminders with snooze, recurring schedules, and retention cleanup
- `snipe` — Bounded per-channel deleted/edited message cache with Manage Messages gating, TTL expiry, and media-preserving cards

### Community

- `leveling` — XP, levels, role rewards, leaderboards, voice XP. Level writes advance monotonically through a conditional update, so a delayed XP calculation cannot lower a level or repeat a level-up reward.
- `economy` — Currency, banking, rewards, shop, balance cards
- `quote` — `/quote` plus `,quote`/`,q` prefix quotes, with optional quote channel, dark/color theme, watermark, name/avatar source, markdown stripping, and mention resolution
- `stats` — Message, voice, member, status, and boost tracking with canvas cards, 10-minute snapshots, and a 90-day raw-data retention cap
- `tickets` — Private-thread ticket panels, categories, claims, priorities, notes, tags, feedback, and HTML transcripts

### Role Menus

- `role-menus` — Button, select, and reaction role menus with single/multiple modes and temporary roles

### Roles

- `autorole` — Join autoroles with delays and filters
- `voiceroles` — Per voice/stage channel roles with grace periods
- `bulkrole` — Resumable bulk add/remove role jobs with filters and dry runs
- `stickyroles` — Per-member role snapshots restored on rejoin with TTL, hierarchy checks, and mute precedence

### Moderation

- `mod` — Case-backed moderation (ban, kick, timeout, warn/remove, purge, notes, lock/unlock, lockdown/unlockdown, quarantine, voice mute, restrictions); every case goes through the modlog service, published as a card; appeals, audit-log reconciliation, case search/archive/history, and `/mywarnings`; destructive actions require the actor's highest role to outrank the target (guild owner bypasses, Administrators do not)

### Logging

- `logs` — Member, role, channel, voice, server, moderation, and message logging with per-category routing. Message
  content is placed in dynamic-length code fences and user/author mentions are
  inline-coded so stored text cannot inject formatting, links, or spoilers.

### Security

- `antinuke` — Anti-nuke detection with per-action and aggregate sliding windows, quarantine/ban/trust-revocation responses
- `join-gate` — On-join security filters: no avatar, min age, unverified bots, advertising, raid detection
- `verification` — Member verification with a typed challenge, web verification, pending/verified roles; falls back to a channel prompt and never kicks a member whose prompt could not be delivered
- `panic` — Guild lockdown: freezes mutating commands for non-owners and locks the configured modules until the timer expires; exposes the `security.lockdown` capability
- `backups` — Periodic server structure snapshots with per-backup stats; restore plan with dry-run diff, pre-restore safety snapshot, ordered/idempotent apply, optional prune, and a verify-only drill. Restore preflights the bot member and Manage Roles/Manage Channels before mutating; partial failures are reported per stage.
- `autorecovery` — Automatic server restore from latest backup when panic triggers
- `automod` — Heat-based automod with nine rule families (term, regex, invite, link, mentions, caps, zalgo, duplicate, similar), escalating punishments, permit-based immunity, per-rule term/regex management, alert/log/delete toggles, exemptions, reset scope, and dry-run preview

## Layout

```
modules/<category>/<module>/
├── manifest.json
├── index.ts
└── <feature files>
```

Category directories are optional and purely organisational: they have no
manifest. The loader walks nested directories (up to four levels), and every
directory containing a `manifest.json` is one module. A module directory name
does not need to match `manifest.name`; the manifest name is the unique module
name and MUST match the definition `name`. Module names stay globally unique
even when their directories are grouped.

`modules/shared/` is a helper directory without a manifest; it is not loaded as
a module.

## Rules

- Any nested directory under `modules/` with a `manifest.json` is a module.
  `origin` is `bundled`; add-ons discovered under `data/addons/` are `addon`.
  Duplicate manifest names are skipped with a warning; the first discovered
  module wins.

- Add-ons are validated on every discover and reload by `ModuleHost`, not only
  at install time; a `blocked` finding stops the load.
- Each module has its own manifest, entry file, code, config schema,
  `configKey`/`configFields` when needed, and per-guild enable/disable state.
- The definition `name` MUST match `manifest.name`. The manifest `entry` is
  required.
- Manifests are parsed with a strict schema (`.strict()`): an unknown key is a
  manifest error instead of being silently dropped.
- Modules declare `dependencies` with semver ranges. Ranges are validated when
  the manifest is parsed; only `=`, `>`, `>=`, `<`, `<=`, `^`, `~`, `*`,
  space-separated comparator sets and `||` alternates are supported, and an
  unparsable range matches nothing. A missing or out-of-range dependency is a
  load failure: `loadAll` throws and the bot does not start.
- `conflicts` lists module names that cannot coexist. A conflict is a load
  failure: `loadAll` throws.
- Shared settings live in a normal module. For example, logging channels and
  toggles live in `logs`, and role-menu defaults live in `role-menus`.

- The `/lumi` Modules tab lists bundled and add-on modules, grouped by the
  optional manifest `category` (falling back to `Other`); add-on rows are marked
  `· Add-on`. Installing, updating, and uninstalling add-ons stays in the
  Add-ons tab, which only bot owners can see.
- Always-on behaviour lives in `src/` as built-in services, not in a module.
- Modules may depend on other modules with semver ranges. A missing or
  out-of-range dependency fails the load. A dependency cycle is a hard error:
  `loadAll` throws instead of starting with a partial module set.
- Modules never import another module. Shared code goes into a package or
  `modules/shared/`.
- Modules reach persistence and cache only through `services.db`; direct
  imports of `@prisma/client`, `@lumi/db`, `@lumi/cache`, `@lumi/redis`, or
  `ioredis` are rejected for `modules/**`.
- Use `services.db.moduleData` for generic module key/value or JSON state
  scoped to a guild, a user, or the bot instead of adding a table per feature. See
  [module-data.md](./module-data.md).
- Module code receives `ModuleServices`, never the wide `BotServices`. See
  [services.md](./services.md) for the two contracts and the projection rule.

## Stored Regex Safety

Stored patterns from automod `regexRules`, join-gate `filterUsernamePatterns`,
and ticket auto-tags are untrusted. They are compiled with `compileSafeRegex`
(`packages/module-kit/src/regex.ts`), which limits length to 200 characters and
rejects backreferences, lookbehind, nested repetition, and repeated alternation.
Runtime matching is fail-closed through `safeRegexTest`.

A pattern that fails compilation is ignored for that evaluation and logged once
per guild, field, pattern, and error by `warnInvalidRegexPatterns`
(`modules/shared/regex-warnings.ts`). Never reject the whole module config or
fall back to `enabled: false` because one stored pattern is unsafe; that would
disable protection for every other rule. The dashboard applies the same checks
before saving multi-string `regexRules` and `filterUsernamePatterns` values, but
other config writers still bypass the UI, so module read paths must warn and
filter as well.

## Manifest

```json
{
  "apiVersion": 3,
  "name": "afk",
  "displayName": "AFK",
  "emoji": "💤",
  "description": "Set AFK status with mention replies and nickname prefix",
  "version": "2.0.0",
  "category": "Utility",
  "entry": "index.ts",
  "dependencies": { "info": "^2.0.0" },
  "requirements": [],
  "conflicts": [],
  "capabilities": [],
  "configFields": []
}
```

- `name` must match `^[a-z][a-z0-9-]*$` and the definition `name`. It is the
  globally unique module name, independent of the directory it lives in.
- `entry` is required and relative to the module directory (usually `index.ts`).
- `category` is optional (1–32 characters). It groups modules in the
  `/lumi` Modules tab and dashboard.
- `capabilities` is descriptive metadata only. Each entry is
  `{ "name": "...", "version": "...", "provides": ["..."] }`; the loader
  validates its shape but does not act on it. Expose shared module APIs here so
  consumers can depend on named capabilities later.
- Bundled modules share the root `package.json` runtime dependencies, matching
  Redbot's central cogs. `requirements` is for downloadable add-ons; the
  add-on downloader installs those specs into the add-on directory.
- `quote` intentionally declares `makeitaquote` in its manifest
  `requirements` as a working example of the field. Because it is a bundled
  module, the downloader does not install it automatically; use
  `bun add --no-save --ignore-scripts makeitaquote@^12.1.6` for local
  development. The command replies with a clear error when the requirement is
  missing. Rendering is local, so no external image API is involved.

## Definition

```ts
// index.ts
export default defineModule({
  name: "afk",
  displayName: "AFK",
  emoji: "💤",
  description: "Set AFK status with mention replies and nickname prefix",
  version: "2.0.0",
  config: z.object({ ... }),
  commands: [afkCommand],
  listeners: [afkMessageListener],
  async onLoad(services) {},
  async onUnload(services) {},
});
```

`configFields` lives in `manifest.json`, never in `defineModule`. It is optional
display metadata for the `/lumi` module detail panel. Zod remains the validator;
the metadata only chooses the control (`boolean`, `number`, `string`, `channel`,
`role`, `multi-channel`, `multi-role`, `json`, `select`, `multi-string`,
`escalation`) and supplies labels. Number fields accept `min`, `max`, and
`integer` (default `true`; set `false` for decimals) so the dashboard and panel
reject values the module schema would reject. Channel and role fields accept
`channelTypes` to constrain the picker. A field with `choices` renders a string
select; channel and role fields render pickers; multi-select fields store
`string[]` values and render a menu with `minValues: 0`; `escalation` renders
warning-count rules with an action picker and optional timeout duration in the
`/lumi` panel and dashboard; everything else opens a text modal. Fields may
declare a `category`; the panel groups settings by category and labels each page
with it instead of using numbered settings pages. The detail panel renders up to
four settings per page. Modules without metadata still open in the panel but
show no editable settings.

A manifest may set `configKey` when its stored settings key differs from its
module name. The panel reads and writes that key, so module code and the panel
must use the same key. Examples: `leveling` stores its settings under
`leveling`, `logs` under `logs`, and `role-menus` under `role-menus`. Modules
without `configKey` use their manifest name.

The loader verifies the definition `name` matches the manifest. The host
attaches every command to its owning module; a duplicate command name throws and
fails the load instead of silently replacing the earlier command. Listeners do
not declare a module name.

## Loading Order

1. The loader walks nested directories, reads every `manifest.json`, requires
   the manifest and definition names to match, and imports the entry.
2. Definitions load (topologically sorted by `dependencies`).

## Panel UI

In `/lumi` → Modules tab, bundled and add-on modules are listed in one paginated
list grouped by `manifest.category ?? "Other"`:

```
Utility
💤 AFK — Enabled
Community
🕊️ Confessions — Disabled · Add-on
```

Opening a module shows its settings and an enable/disable toggle. Settings pages
are grouped and labelled by `category`; pagination stays inside a category when
it has too many fields. Disabling a module immediately resyncs that guild's
slash commands and stops its listeners from running in that guild.

Installing, updating, and uninstalling add-ons stays under `/lumi` → Add-ons,
which is bot-owner only. Installed add-ons can also be enabled, disabled, and
configured from the Modules tab.
