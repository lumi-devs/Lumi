---
description: "Run the Lumi backup restore sequence: create, verify, dry-run, restore, and roll back a server structure snapshot without deleting resources by accident."
---

# Backup restore runbook

Use this runbook to repair roles and channels from a stored snapshot, or to recover after an incident.
The safe sequence is:

```text
backup → verify → dry-run → restore → verify
```

## Before you start

- The **backups** module is enabled in the server.
- You have the `admin.config` permit, or an administrator role that grants it.
- The bot is online with **Manage Roles** and **Manage Channels**, and its highest role sits above
  every role the backup needs to change.
- The database is reachable. A restore refuses to start when the pre-restore snapshot cannot be
  stored.
- You have the backup ID from `/backup list`. `/backup verify` and `/backup restore` use the newest
  backup when you omit the ID, so confirm which one is newest before relying on the default.
- You know which channel the command will run in. That channel is always protected from pruning.

Take a fresh snapshot if the newest one is older than you are comfortable with:

```text
/backup create
```

## 1. Verify the backup

```text
/backup verify id:<id>
```

The drill is read-only. It checks that the format version is supported, every channel parent reference
points at a category in the same backup, the bot's permissions and role hierarchy, and how many roles
and channels the backup is missing from the server.

Fix errors before continuing. Warnings are survivable: they name the roles and channels that will be
skipped. "N roles and N channels exist outside the backup and are kept" is expected for an additive
restore.

## 2. Dry run

```text
/backup restore id:<id> dry_run:true
```

The card shows per-resource create and update counts, permission overwrite writes, position changes,
and a short sample. Compare the counts with what you expect. Nothing has been written at this point.

If the change set looks wrong, stop. Restores are additive, so a surprising create count usually means
the backup predates a rename, and the old name will be treated as a new resource.

## 3. Restore

Press **Apply restore** on the preview card, or run:

```text
/backup restore id:<id> confirm:true
```

The bot then:

1. acquires the restore lock (`restore-lock`) and refuses a second concurrent restore,
2. stores a pre-restore snapshot (`pre-restore:<id>`),
3. re-plans against the live server,
4. applies roles, categories, channels, overwrites, and positions in batches,
5. posts the summary to you and to the security log channel.

Watch the progress card. If the run stops, the card says why and lists every operation that was not
attempted; the security log gets the same report.

## 4. Delete resources with prune

By default nothing is deleted. To also remove roles and channels that are not in the backup, preview
first:

```text
/backup restore id:<id> prune:true
```

Then press **Restore and delete**. This is destructive: deleted channels take their message history
with them. The channel the command was run in is always kept, and Discord-managed roles are never
deleted.

## 5. Verify again

Re-run `/backup verify id:<id>`. A clean additive restore reports zero missing roles and channels.
Re-running the same restore is safe: matching resources are updated in place and nothing is duplicated.
If the drill still reports missing resources, run the dry run again and compare its counts before
another apply.

## Rollback a restore

Every restore records the pre-restore snapshot ID in its summary card and in the security log
(`pre-restore:<id>`). To undo a restore, preview and apply that snapshot:

```text
/backup verify id:<pre-restore-id>
/backup restore id:<pre-restore-id> dry_run:true
/backup restore id:<pre-restore-id> confirm:true
```

The rollback restores structure and permissions, not messages, members, or settings. It is itself
additive unless you pass `prune`.

Keep `keepCount` high enough that the pre-restore snapshot survives the next scheduled prune. The
default of 10 covers roughly a day at the default three-hour interval.

## Partial failures

| Symptom                                                                                | Meaning                                              | Action                                                                                                  |
| :------------------------------------------------------------------------------------- | :--------------------------------------------------- | :------------------------------------------------------------------------------------------------------ |
| "Restore stopped"                                                                      | A permission or hierarchy error                      | Move the bot's role higher or grant the permission, then re-run; already-applied changes are idempotent |
| "Skipped"                                                                              | The resource vanished or is malformed                | Review the named resource; the rest of the backup is applied                                            |
| "#channel: N permission overwrites were skipped because the role is not in the backup" | The overwrite names a role that is not in the backup | Confirm the role exists; re-run after fixing the backup source                                          |
| "Could not store the pre-restore safety snapshot"                                      | Database write failed                                | Fix database access; nothing was changed                                                                |

Always finish with a drill and a dry run after fixing the cause.
