# Cron

Package: `@lumi/cron` (`packages/cron`). Zero-dependency 5-field cron parsing, syntax validation, Vixie cron match evaluation, and timezone-aware schedule matching.

## Architecture

- Standalone package with no dependencies.
- Implements standard 5-field cron syntax: `minute hour day-of-month month day-of-week`.
- Follows Vixie cron semantics: when both `dayOfMonth` and `dayOfWeek` are restricted (non-wildcard), a schedule matches if **either** field matches. If either or both fields are wildcards (`*` or `?`), **both** must match.
- Normalizes English day and month abbreviations (`Sun`-`Sat`, `Jan`-`Dec`).
- Supports step values (`*/5`), ranges (`1-5`), and lists (`1,3,5`).
- In-memory bounded LRU cache for parsed cron expressions (up to 500 patterns).
- In-memory bounded cache for `Intl.DateTimeFormat` timezone formatters (up to 64 timezones).

## Key API

```ts
import {
  parseCron,
  isValidCron,
  matchesCron,
  nextCronOccurrence,
  zonedTimeParts,
  type ParsedCron,
} from "@lumi/cron";

// 1. Parse and validate syntax (throws Error on invalid expressions or out-of-range values)
const parsed: ParsedCron = parseCron("*/15 * * * *");

// 2. Safe boolean check for five-field cron expressions
const valid = isValidCron("0 9 * * 1-5"); // true

// 3. Check if a date matches a cron expression in a specific timezone (or UTC if omitted)
const isDue = matchesCron("0 12 * * Mon-Fri", new Date(), "America/New_York");

// 4. Calculate next occurrence (with optional timezone and lookahead cap)
const nextDate = nextCronOccurrence(
  "0 9 * * *",
  new Date(),
  "America/New_York",
);

// 5. Extract zoned time components for custom schedule calculations
const parts = zonedTimeParts(new Date(), "Europe/London");
```

## Consumers

- `@lumi/scheduler` — Cron scheduler that runs every due job on every replica, with job names and Redis locks scoped to `CLUSTER_ID`, plus the durable one-off job manager (`scheduled_jobs`) leased across replicas.
- `modules/utility/reminders` — Recurring reminder schedules with timezone offsets.

## Durable one-off jobs and leases

`DistributedScheduler` runs two job kinds:

- Cron jobs: `register({ name, cron, handler, timezone?, lockTtlMs? })`. The
  scheduler ticks every minute, takes `scheduler:<clusterId>:<name>` in Redis,
  and the handler must process only the guilds visible to this replica.
- Persistent one-off jobs: `register(name, handler)`, then `scheduleAt(name,
runAt, payload, { guildId? })`, `scheduleIn(name, delayMs, payload, {
guildId? })`, `cancel(id)`, or `reschedule(id, runAt, payload?)`.

The `@lumi/db` store claims due `scheduled_jobs` rows with
`FOR UPDATE SKIP LOCKED` and returns a `lockToken` with each job. Every
completion, retry, reschedule, or failure write must present that token, so a
worker whose lease expired cannot overwrite the new owner's result.

A claimed job runs under a `leaseMs` default of 60 s. The handler receives
`{ id, name, guildId, payload, attempt, runAt }` and returns:

- `{ finished: true }` or nothing — complete and delete the job.
- `{ delay }` — reschedule after the delay; `update` replaces the payload.
- `{ update }` — reschedule immediately with the new payload.
- `{ ignore: true }` — release the lease and retry with exponential backoff
  without recording an error.

Errors retry with exponential backoff from `retryBaseMs` (1 s) up to
`retryMaxMs` (5 min) and fail permanently after `maxAttempts` (5). A handler
that is missing for a claimed name is retried, then failed. Claims are bounded
by `batchSize` (25) and run with `concurrency` (5) per tick.

Cron jobs need no store. Persistent jobs throw when the scheduler was built
without `createSchedulerStore(prisma)`.

## Rules

- Keep `@lumi/cron` completely independent of external dependencies and Discord.js.
- Throw descriptive errors when parsing fails so callers can report user-friendly error messages.
- Always use UTC as the default when timezone is unspecified.
