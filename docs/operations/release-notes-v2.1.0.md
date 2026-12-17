---
description: "Lumi v2.1.0 release notes: security modules become opt-in, three migrations land, moderation and logging are rebuilt, and the dashboard gains new pages."
---

# Lumi v2.1.0 release notes

Lumi v2.1.0 covers the changes on the `v2.1.0` release line. Operators upgrading from v2.0 must
read the breaking changes: three `202612091*` migrations run automatically, and one earlier migration
disables seven security modules on existing servers.

## Breaking changes and migrations

**Security modules are now opt-in for existing servers.** Migration `20261208160000_security_modules_opt_in`
sets `enabled = false` for `antinuke`, `automod`, `autorecovery`, `backups`, `join-gate`, `panic`, and
`verification` on every guild row that predates the change. New guilds start with them off because each
manifest sets `defaultEnabled: false`. Re-enable the ones you use from `/lumi` → Modules, then review
each module's configuration. See the Automod and Backups guides in [lumi-devs/Lumi-docs](https://github.com/lumi-devs/Lumi-docs).

**Custom command tables are dropped.** Migration `20261209100000_reconcile_schema` drops
`custom_commands`, `custom_command_groups`, `custom_command_kv`, and `custom_command_schedules`. No
module in this release reads them. If you need the old rows, export those four tables before applying
the migration; the upgrade deletes them and there is no replacement feature in this release.

**The audio DJ role is removed.** Migration `20261209130000_drop_audio_dj_role` drops
`audio_configs.dj_role_id`. A configured DJ role no longer grants playback control. Administrators and
members with Manage Server always control playback; other members need the `audio.control` permit when
permit enforcement is on. See the Music and audio guide in [lumi-devs/Lumi-docs](https://github.com/lumi-devs/Lumi-docs).

**A new durable job table is created.** Migration `20261209120000_scale_scheduler_and_indexes` creates
`scheduled_jobs` and adds an index on `moderation_cases(guild_id, target_id, type, active)`. The migrate
service applies it before the bot starts; no manual step is needed.

Upgrade order:

1. Take a database backup with the commands in
   [Setup](../../SETUP.md#back-up-and-restore).
2. Export any custom command tables you want to keep.
3. Pull the new image tag and run `docker compose run --rm migrate`.
4. Start the bot and re-enable the security modules you use.
5. Replace any DJ role setup with the `audio.control` permit.
6. Check `/healthz` and the module list in `/lumi`.

## Moderation and security

- Members can appeal an active ban, kick, timeout, quarantine, voice mute, or softban with `/appeal`.
  Appeals open a private thread, and staff uphold, reduce, or revoke from the thread card. See
  the Moderation guide in [lumi-devs/Lumi-docs](https://github.com/lumi-devs/Lumi-docs).
- `/case search` filters by moderator, type, active state, date, and archive state. `/case archive`,
  `/case unarchive`, and `/case history` complete the case workflow.
- Restriction roles deny attachments, embeds, emoji, voice, or threads for a set duration.
  `/restriction-roles` configures up to five roles per type, and `/restrict`, `/unrestrict`, and
  `/restrictions` manage active restrictions.
- Audit reconciliation compares recent cases with the Discord audit log every 15 minutes and reports
  drift without changing cases. Enable it with `reconcileEnabled`.
- Automod can delete, alert, log, and punish per rule. `/automod preview` explains a dry run, and
  `/automod rules` reports each rule's limits. Heat thresholds and filters are documented in
  [lumi-devs/Lumi-docs](https://github.com/lumi-devs/Lumi-docs).
- Backups can verify a snapshot without changing the server, preview a per-resource diff, and apply a
  restore that stores a pre-restore snapshot first. Pruning is opt-in. See the Backups guide in
  [lumi-devs/Lumi-docs](https://github.com/lumi-devs/Lumi-docs) and the [restore runbook](./backup-restore.md).
- The new Snipe module shows recently deleted and edited messages with a Manage Messages or
  `utility.snipe` check. See the Snipe guide in [lumi-devs/Lumi-docs](https://github.com/lumi-devs/Lumi-docs).

## Logging

- Logging is rebuilt around per-category channels for members, messages, roles, channels and threads,
  voice, server changes, and moderation. Each event has a toggle, and bans and unbans share the
  moderation toggle. See the Logging guide in [lumi-devs/Lumi-docs](https://github.com/lumi-devs/Lumi-docs).
- `ignoredChannels` excludes channels from message logging only, so a busy bot channel stays out of the
  audit trail without disabling other events.
- Repeated gateway events and audit-log echoes are deduplicated for 10 seconds. A destination that
  loses View Channel or Send Messages is retried after 60 seconds instead of failing on every event.
- The dashboard Logging page edits the same channel and toggle settings and offers text and
  announcement channels as destinations.

## Audio

- Search and recommendation handling is rewritten, including safer query resolution and autoplay
  selection.
- Audio nodes reconnect after the audio engine restarts, instead of staying disconnected until a bot
  restart.
- The player card exposes play, pause, skip, stop, loop, shuffle, volume, seek, save, filter, and
  autoplay controls. See the Music and audio guide in [lumi-devs/Lumi-docs](https://github.com/lumi-devs/Lumi-docs).
- `/filter` applies 12 DSP presets plus `clear`. `/lyrics`, `/history`, `/save`, and `/saved` add lyrics
  search, server history, and a per-member saved-track library.
- The dashboard Music page can play, pause, resume, skip, stop, change volume, and queue a track.

## Scale and operations

- Durable one-off jobs are stored in `scheduled_jobs` and leased by the scheduler, so exactly one
  replica runs each job. Cron jobs still run on every replica for the guilds its shards own.
- The Compose `scale` profile runs four 25-shard clusters for a 100k-guild layout. See
  [Deployment](./deployment.md).
- RPC requests are rate limited per bearer token, or per IP for unauthenticated probes
  (`RPC_RATE_LIMIT_MAX`, default 300 per `RPC_RATE_LIMIT_WINDOW`).
- The config cache invalidation path and the module-enablement projection are measured under load. The
  synthetic harness and recorded 1k and 10k results are in [Load testing](./load-testing.md).
- The [deploy and rollback drill](./deploy-rollback.md) adds per-slice smoke checks, a timed rollback,
  and a drill log.

## Dashboard changes

- Moderation adds Cases, case detail, Appeals, Restrictions, and Reconciliation pages with permit checks
  on reads and decisions.
- Economy adds account totals, a transaction ledger, the leaderboard, lottery state, and a guarded
  balance adjustment form.
- Logging adds the channel and toggle editor.
- Tickets adds a filtered ticket list and a detail page for archived messages, notes, SLA state, claim
  state, closing, and reopening.
- Music adds player state and queue controls. Add-on modules appear in the Modules tab alongside
  first-party modules.

## Platform

- `/lumi` is the new admin hub for module enablement and settings, and `/config module:<name>` opens one
  module's configuration directly.
- `/command-policy` lets server managers disable commands, ignore channels, and auto-delete replies
  without editing module code.
- The economy shop sells roles, timed rentals, stock-limited items, sales, and module perks. The
  walkthrough is in [lumi-devs/Lumi-docs](https://github.com/lumi-devs/Lumi-docs).
- Tickets gain priorities, SLAs, round-robin or least-open auto-assignment, and reopen-on-reply. See
  the Tickets guide in [lumi-devs/Lumi-docs](https://github.com/lumi-devs/Lumi-docs).
- Role menus can bind a group to emoji reactions, and the new Sticky Roles module restores a member's
  roles when they rejoin.
- Economy adds the lottery and daily role bonuses, and `/economy adjust` becomes retry-safe with
  `operation_id`. See the Economy guide in [lumi-devs/Lumi-docs](https://github.com/lumi-devs/Lumi-docs).
- TempVC's control panel is compacted and includes a stats section.

## CI

- CI is split into lint, unit, database, migration verification, build, Docker, and security jobs. See
  [Continuous integration](./ci.md).
- Database tests run against PostgreSQL 18 and Redis 8 with coverage thresholds enforced.
- Migration verification applies every migration to an empty database and fails on schema drift.
- Trivy, CodeQL, zizmor, and `bun audit --audit-level=high` cover dependency and workflow security.
- The manual load-test workflow runs the HTTP harness against a deployment. The synthetic harness stays
  local and is not run in CI.
- The release workflow verifies the tagged commit, publishes multi-architecture bot and dashboard
  images, and creates a prerelease for tags that contain a hyphen.
