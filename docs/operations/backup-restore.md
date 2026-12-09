# Backup restore runbook

Use this when you need to repair roles and channels from a stored snapshot, or
recover after an incident. The safe sequence is:

```text
backup → verify → dry-run → restore → verify
```

## 0. Before you start

- Confirm the **backups** module is enabled in the server.
- Confirm the bot has **Manage Roles** and **Manage Channels**, and that its role
  sits above every role the backup needs to change.
- Note the backup ID from `/backup list`. Restores and drills use the newest
  backup when no ID is given.

## 1. Backup

Take a fresh snapshot if the newest one is older than you are comfortable with:

```text
/backup create
```

## 2. Verify (the drill)

```text
/backup verify id:<id>
```

The drill is read-only. It checks:

- the backup format version is supported,
- every channel parent reference points at a category in the same backup,
- every role permission overwrite refers to a role in the backup,
- the bot's permissions and role hierarchy,
- how many roles and channels the backup is missing from the server.

Fix errors before continuing. Warnings are survivable: they name the roles and
channels that will be skipped. "N roles and N channels exist outside the backup
and are kept" is expected for an additive restore.

## 3. Dry run

```text
/backup restore id:<id> dry_run:true
```

The card shows per-resource create/update counts, permission overwrite writes,
position changes, and a short sample. Compare the counts with what you expect.
Nothing has been written at this point.

If the change set looks wrong, stop. Restores are additive, so a surprising
create count usually means the backup predates a rename.

## 4. Restore

Either press **Apply restore** on the preview card, or run:

```text
/backup restore id:<id> confirm:true
```

The bot:

1. acquires the restore lock (`restore-lock`), refusing to run two restores at
   once,
2. stores a pre-restore snapshot (`pre-restore:<id>`),
3. re-plans against the live server,
4. applies roles, categories, channels, overwrites, and positions in batches,
5. posts the summary to you and to the security log channel.

Watch the progress card. If the run stops, the card says why and lists every
operation that was not attempted; the security log gets the same report.

### Deleting resources

By default nothing is deleted. To also remove roles and channels that are not in
the backup, preview first:

```text
/backup restore id:<id> prune:true
```

Then press **Restore and delete**. This is destructive: deleted channels take
their message history with them. The channel the command was run in is always
kept, and Discord-managed roles are never deleted.

## 5. Verify again

Re-run `/backup verify id:<id>`. A clean additive restore reports zero missing
roles and channels. Re-running the same restore is safe: matching resources are
updated in place and nothing is duplicated.

## Rollback

Every restore records the pre-restore snapshot ID in its summary card and in the
security log (`pre-restore:<id>`). To undo a restore, preview and apply that
snapshot:

```text
/backup verify id:<pre-restore-id>
/backup restore id:<pre-restore-id> dry_run:true
/backup restore id:<pre-restore-id> confirm:true
```

The rollback restores structure and permissions, not messages, members, or
settings, and it is itself additive unless you pass `prune`. If a restore was
started from the dashboard, the snapshot ID is in the same log entry.

Keep `keepCount` high enough that the pre-restore snapshot survives the next
scheduled prune (the default of 10 covers roughly a day at the default interval).

## Partial failures

| Symptom | Meaning | Action |
| :--- | :--- | :--- |
| "Restore stopped" | A permission or hierarchy error | Move the bot's role higher or grant the permission, then re-run; already-applied changes are idempotent |
| "Skipped" | The resource vanished or is malformed | Review the named resource; the rest of the backup is applied |
| "#channel: N permission overwrites were skipped" | The overwrite names a role that is not in the backup | Confirm the role exists; re-run after fixing the backup source |
| "Could not store the pre-restore safety snapshot" | Database write failed | Fix database access; nothing was changed |

Always finish with a drill and a dry run after fixing the cause.
