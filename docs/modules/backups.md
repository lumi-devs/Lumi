# Backups

The backups module stores periodic snapshots of a server's structure and can
restore them. Runs on a schedule, on demand, and from auto recovery.

## What a backup captures

A snapshot is versioned (`version: 1`) and stores:

- **Roles** the bot can see, except Discord-managed roles: name, colour, hoist,
  mentionable state, permissions, unicode emoji, and position.
- **Channels**, except threads: type, name, category, position, topic, slowmode,
  NSFW flag, bitrate, user limit, RTC region, video quality, archive and thread
  settings, forum tags and layout, flags, and the channel's role permission
  overwrites.

A backup does **not** capture members, messages, threads, emoji or stickers,
webhooks, invites, integrations, guild-level settings, or module configuration.
Restoring therefore cannot bring back server settings — only structure and
permissions. Restore never touches member role assignments.

## Commands

`/backup create` stores a snapshot immediately.

`/backup list` shows the schedule, retention, and the five newest backups.

`/backup verify id:<id>` runs the restore drill: it validates the format
version, internal references (categories, overwrite roles), the bot's
permissions and role hierarchy, and reports how many roles and channels are
missing from the server. Nothing is changed. Use it before every restore.

`/backup restore id:<id>` previews the per-resource diff with apply/cancel
buttons.

- `dry_run:true` prints the diff and stops.
- `confirm:true` applies the restore immediately (no buttons).
- `prune:true` also deletes roles and channels that are not in the backup. It is
  additive by default; without `prune` nothing is ever deleted. Pruning needs
  the `prune` option *and* the destructive confirm button, or `confirm:true` and
  `prune:true` together.

All subcommands need the `admin.config` permit. The bot needs **Manage Roles**
and **Manage Channels**, and it cannot restore a role at or above its own
highest role.

## Restore behaviour

Restores are planned before anything is written. The plan orders operations
roles → categories → channels → permission overwrites → positions → cleanup, and
the executor applies them in batches of four with a pause between batches. Rate
limit responses are retried once after a backoff.

Restores are additive and idempotent: a resource is matched by its stored ID
first, then by a unique name (roles) or name and type (channels). Running the
same restore twice creates nothing the second time. When a name matches more
than one live resource, the planner leaves it untouched and reports a warning
instead of guessing.

Every restore first stores a **pre-restore snapshot** with the reason
`pre-restore:<id>`. If that snapshot cannot be stored, the restore does not
start. Partial failures are reported per resource: unknown or malformed
resources are skipped and the rest continues, while permission and hierarchy
errors stop the run and everything that was not attempted is listed as skipped.
Permission overwrites are written as one atomic set per channel, so a channel is
never left with half-applied overwrites.

## Configuration

| Key | Default | Meaning |
| :--- | :--- | :--- |
| `intervalHours` | 3 | Hours between scheduled snapshots (1–168) |
| `keepCount` | 10 | Newest backups kept; older ones are pruned (1–50) |

Scheduled snapshots honour `keepCount`, including pre-restore snapshots. Raise
`keepCount` if you want a longer rollback window.
