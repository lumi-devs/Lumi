---
description: "Snapshot and restore a Discord server's roles, channels, and permission overwrites with Lumi Backups, including verification and prune rules."
---

# Backups

The Backups module stores versioned snapshots of a server's roles and channels and can restore them.
Snapshots run on a schedule, on demand, and from the Auto Recovery module after a detected nuke or
panic trigger; the module starts disabled until an administrator enables it.

## What a snapshot captures

A snapshot carries `version: 1` and stores two lists:

- **Roles** the bot can see, except Discord-managed roles: name, colour, hoist state, mentionable
  state, permissions, Unicode emoji, and position.
- **Channels**, except threads: type, name, category, position, topic, slowmode, NSFW flag, bitrate,
  user limit, RTC region, video quality, archive and thread settings, forum tags and layout, flags,
  and the channel's role permission overwrites.

A backup does not capture members, messages, threads, emoji or stickers, webhooks, invites,
integrations, guild-level settings, or module configuration. Restoring therefore cannot bring back
server settings, only structure and permissions. Restore never touches member role assignments.

## Backup commands

`/backup create` stores a snapshot immediately and reports its ID and contents.

`/backup list` shows the schedule, retention, and the five newest backups. Each row includes the
snapshot ID, reason, age, and role and channel counts.

`/backup verify id:<id>` runs the restore drill. It validates the format version, internal references
(categories and channel parents), the bot's permissions and role hierarchy, and reports how many roles
and channels are missing from the server. The drill changes nothing. Run it before every restore.

`/backup restore id:<id>` previews the per-resource diff with apply and cancel buttons. Add
`dry_run:true` to print the diff and stop, or `confirm:true` to apply the restore without buttons. The
`prune:true` option also deletes roles and channels that are not in the backup. Restores are additive
by default; without `prune`, nothing is deleted.

All subcommands need the `admin.config` permit. The bot needs **Manage Roles** and **Manage
Channels**, and it cannot restore a role at or above its own highest role.

## Restore behaviour

Restores are planned before anything is written. The plan orders operations as roles, categories,
channels, permission overwrites, positions, then cleanup. The executor applies them in batches of four
with a pause between batches, and retries a rate-limited request once after a two-second backoff.

Restores are additive and idempotent. A resource is matched by its stored ID first, then by a unique
name for roles or by name and type for channels. Running the same restore twice creates nothing the
second time. When a name matches more than one live resource, the planner leaves it untouched and
reports a warning instead of guessing.

Every restore first stores a pre-restore snapshot with the reason `pre-restore:<id>`. If that snapshot
cannot be stored, the restore does not start. Partial failures are reported per resource: unknown or
malformed resources are skipped and the rest continues, while permission and hierarchy errors stop the
run and list everything that was not attempted. Permission overwrites are written as one atomic set
per channel, so a channel is never left with half-applied overwrites.

## Scheduled snapshots and retention

The `scheduled-backup` task checks every minute and creates a snapshot when the newest one is older
than `intervalHours`. A per-guild lock stops two replicas from writing the same scheduled snapshot.

After each scheduled or manual snapshot, retention keeps the newest `keepCount` backups and deletes
the rest. Pre-restore snapshots count toward that limit, so raise `keepCount` if you want a longer
rollback window. The restore sequence and rollback steps are in the
[backup restore runbook](../operations/backup-restore.md).

## Backup configuration

| Key             | Default | Meaning                                           |
| :-------------- | :------ | :------------------------------------------------ |
| `intervalHours` | 3       | Hours between scheduled snapshots (1–168)         |
| `keepCount`     | 10      | Newest backups kept; older ones are pruned (1–50) |

At the default interval and retention, the store covers roughly a day of snapshots. A busy server
that takes manual backups before each change should raise `keepCount` so an older pre-restore snapshot
is not pruned before it is needed.
