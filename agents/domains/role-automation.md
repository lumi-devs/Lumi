# Role Automation

The `Roles` category contains three independently toggleable modules:

| Module       | Directory                  | Permit node        |
| ------------ | -------------------------- | ------------------ |
| `autorole`   | `modules/roles/autorole`   | `roles.autorole`   |
| `voiceroles` | `modules/roles/voiceroles` | `roles.voiceroles` |
| `bulkrole`   | `modules/roles/bulkrole`   | `roles.bulkrole`   |

All three require **Manage Server** or their permit node. Replies are Components
V2 cards only. Shared access, config, and hierarchy helpers live in
`modules/shared/roles.ts`.

`/config autorole` and `/config voiceroles` open the generic module-settings
panel (also reachable from `/lumi` → Modules) and edit only the manifest
`configFields`. Queue and mapping actions live in the prefix-only `/autorole`
and `/voice-roles` commands. Both command definitions are **prefix-only** and
are not registered as slash commands; `/bulkrole` remains a slash command.

## Autorole

`autorole` assigns multiple configured roles when a member joins.

### Storage

Module enablement is tracked strictly via the `GuildModule` database table. Settings are stored in `Guild.settings` under `autorole`:

```ts
{
  paused: boolean;
  roleIds: string[];
  delaySeconds: number;
  minAccountAgeHours: number;
  requiredRoleIds: string[];
  ignoredRoleIds: string[];
  ignoreBots: boolean;
  onlyOnJoin: boolean;
}
```

Configuration for both modules is written through the prefix commands
(`/autorole`, `/voice-roles`) and rendered in the generic `/lumi` module-settings
panel from `manifest.json` `configFields`. There is no module-specific admin
panel.

Delayed assignments are durable in `autorole_pending` (`AutorolePending`): one
row per guild and member with the pending role IDs, `assign_at`, `attempts`, and
`next_attempt_at`.

Authors never get a bypass path: every assignment, including a zero-second
delay, is enqueued and performed by the worker.

### Flow

1. `guildMemberAdd` reads config and runs `evaluateAutoroleCandidate`.
2. Filters: enabled/paused, configured roles, bot accounts, minimum account age,
   required roles (any-of), ignored roles (any-of), and only-on-join.
3. Roles already held are removed from the assignment list.
4. The role list is upserted into `AutorolePending` by `(guild, member)`. Repeated
   joins merge role IDs and keep the earliest assignment time. A zero-second
   delay is processed immediately after the upsert, through the same worker.
5. A `*/1 * * * *` task processes rows whose `next_attempt_at` is due, ordered by
   `next_attempt_at`. Missing guilds/members, unconfigured rows, and rows for a
   disabled module are deleted. Paused queues are parked for an hour and released
   when `/autorole resume` runs.
6. A failed assignment increments `attempts` and backs off 1m → 5m → 1h → 24h.
   At five attempts the row is hard-deleted and the failure is logged, so a
   permanently failing member cannot block newer joins at the head of the queue.

### Hierarchy

The bot must own a role higher than every target role. Managed roles and
`@everyone` cannot be assigned. Guild owner status bypasses the position check.

### Management

- `/config autorole` (or `/lumi` → Modules → Autorole) opens the generic
  module-settings panel for the manifest `configFields` (role IDs, delay,
  filters, jobs). Queue actions — run, resume, cancel, status — are the
  `/autorole` prefix subcommands.

The prefix-only command remains available:

- `,autorole set roles:<mentions/ids> [delay]`
- `,autorole filters [min_age_hours] [required_roles] [ignored_roles] [ignore_bots] [only_on_join]`
- `,autorole delay seconds:<n>`
- `,autorole run [user]` — process due rows now; with `user`, queue that member
  and evaluate the filters as if the member had just joined, so `only_on_join`
  never blocks an explicit one-member run.
- `,autorole resume` — clear `paused` and release the parked queue.
- `,autorole cancel [user]` — delete all or one member's pending rows.
- `,autorole status` — show config and pending count.

## Voice Roles

`voiceroles` assigns a role while a member is in a mapped voice or stage
channel.

### Storage

Settings are stored in `Guild.settings` under `voiceroles`:

```ts
{
  defaultGraceSeconds: number;
}
```

Channel mappings live in `voice_roles` (`VoiceRole`): `channelId`, optional
`categoryId`, `roleId`, `graceSeconds`, and `enabled`. The unique key is
`guildId + channelId`.

Active memberships are durable in `voice_role_sessions` (`VoiceRoleSession`):
`guildId`, `userId`, `channelId`, `roleId`, `joinedAt`, and `graceUntil`.

### Flow

1. `voiceStateUpdate` ignores updates for guilds where `GuildModule` disables the module.
2. Leaving a mapped channel either sets `graceUntil = now + graceSeconds` or
   removes the role and deletes the session when grace is zero.
3. Joining a mapped channel upserts a session with `graceUntil = null` and adds
   the role if it was not already held.
4. Direct channel mappings win; when no channel matches, an enabled mapping
   whose `categoryId` equals the channel's parent category is used.
5. The `*/1 * * * *` task removes roles and sessions whose grace has expired.
   Missing members discard the session.
6. The `*/10 * * * *` reconcile task compares stored sessions against live voice
   state and strips the role from any holder who is no longer connected to the
   session's channel (bot downtime, missed `voiceStateUpdate`, deleted mapping).
   Sessions still inside their grace window, or whose member moved to a channel
   that grants the same role, are kept.

### Hierarchy

Role add and remove use the same hierarchy checks as autorole.

### Management

- `/config voiceroles` (or `/lumi` → Modules → Voice Roles) opens an
  ephemeral panel listing mappings with pagination. Adding a mapping asks for a
  voice/stage channel, then an optional category and the role. Each mapping can
  be enabled/disabled, given a grace period, re-categorised, or removed.

The prefix-only command remains available:

- `,voiceroles add channel:<voice/stage> role:<role> [grace] [category]`
- `,voiceroles remove channel:<channel>`
- `,voiceroles list`
- `,voiceroles toggle channel:<channel>`

Removing a mapping (or deleting its channel) strips the role from every session
holder first and then deletes the mapping. Sessions whose guild or member cannot
be resolved are kept so the reconcile task finishes the cleanup.

## Bulk Role

`bulkrole` runs durable add/remove role jobs across filtered members.

### Storage

Settings are stored in `Guild.settings` under `bulkrole`:

```ts
{
  batchSize: number;
}
```

Jobs live in `bulk_role_jobs` (`BulkRoleJob`): `roleId`, `action`, JSON `filter`,
JSON `targets` (the frozen member ID set), `target_cursor`, `status`, `total`,
`processed`, `failed`, `attempts`, `lastError`, and `createdBy`.

Statuses are `pending`, `running`, `paused`, `completed`, `cancelled`, and
`failed`.

### Filters

The JSON filter has a `mode`, `roleIds`, `before`, and `after`:

- `all`
- `has_roles` — has any listed role
- `missing_roles` — has none of the listed roles
- `joined_before` / `joined_after` — ISO timestamps
- `only_humans` / `only_bots`

A dry run counts matched members and members that actually need a role change.
Only members needing a change are frozen into the job's target set.

### Flow

1. `/bulkrole start` validates the filter and role hierarchy, snapshots members,
   and either previews or creates a job with the frozen target ID set.
2. The `*/1 * * * *` worker picks `pending`/`running` jobs and atomically claims
   one with a conditional update: `pending` jobs are claimable immediately, while
   a `running` job is claimable only after its five-minute `updatedAt` lease
   expires. It then verifies the guild, role, and hierarchy and processes the
   next `batchSize` targets from `targets[target_cursor]` — one paginated member
   resolution per target, never a full member scan. A worker that loses the claim
   exits without touching the guild.
3. Each target is attempted once: a batch advances `target_cursor` by the number
   of targets attempted and `processed` by succeeded + failed, so
   `processed <= total` always holds. Failures increment `failed` and set
   `lastError`. Progress updates only apply while the job is not terminal, so a
   concurrent cancel is not overwritten.
4. `attempts` counts consecutive batches with no successes; it resets on any
   success and fails the job at five. Remaining targets return the job to
   `pending`; an exhausted job becomes `completed` even when some members failed,
   and only an all-failed job becomes `failed`.
5. `pause`, `resume`, and `cancel` only change status. `resume` turns `paused`
   into `pending`, so work continues from the persisted cursor. Terminal jobs are
   never revived.

### Commands

- `/bulkrole start role:<role> action:<add|remove> filter:<mode> [filter_roles] [before] [after] [dry_run]`
- `/bulkrole status [job]`
- `/bulkrole progress [job]`
- `/bulkrole pause job:<id>`
- `/bulkrole resume job:<id>`
- `/bulkrole cancel job:<id>`

`start` defaults to `dry_run: false`; a preview stays an explicit
`dry_run: true`.

## Tests

Pure logic is isolated from Discord and Prisma so it can be unit tested, and the
stateful paths are exercised against `createMockModuleServices`:

- `modules/roles/autorole/tests/logic.test.ts` — filters, role selection, delay,
  backoff, pending merge.
- `modules/roles/autorole/tests/store.test.ts` — five-attempt drop, head-of-queue
  isolation, disabled-module purge, paused parking.
- `modules/roles/voiceroles/tests/logic.test.ts` — channel/category mapping and
  grace selection.
- `modules/roles/voiceroles/tests/reconcile.test.ts` — reconcile cleanup and
  role stripping before a mapping is deleted.
- `modules/roles/bulkrole/tests/filter.test.ts` — filter matching, dry-run
  counts, change planning.
- `modules/roles/bulkrole/tests/worker-logic.test.ts` — cursor paging, count-once
  accounting, attempt cap, status classification.

Run with:

```sh
nix develop --command bunx vitest run modules/roles/autorole modules/roles/voiceroles modules/roles/bulkrole
nix develop --command bun run typecheck
```

## Limitations

- Autorole filters are evaluated at join time. An explicit `/autorole run user`
  applies the join path and is not blocked by `onlyOnJoin`.
- Autorole rows survive five failed attempts at most; after that the member needs
  a manual `/autorole run user` once the hierarchy or permissions are fixed.
- Voice category mappings use one stored representative channel per mapping.
  Several category mappings for the same category resolve to the first enabled
  row returned by the database.
- The voice reconcile pass inspects at most 1,000 sessions per guild and logs when
  it hits the cap.
- Bulk jobs operate on the member set frozen at start. Members who join later are
  not included; start a new job for them.
- Bulk role progress counts targets attempted, not members inspected.
