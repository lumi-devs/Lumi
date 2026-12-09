import type {
  ClaimJobsInput,
  NewPersistentJob,
  PersistentJobRecord,
  RetryJobInput,
  ScheduledJobStore,
} from "@lumi/scheduler";
import { Prisma, type PrismaClient } from "@prisma/client";

interface ClaimedRow {
  id: string;
  name: string;
  guildId: string | null;
  runAt: Date;
  payload: Prisma.JsonValue;
  attempts: number;
  lockToken: string;
}

function toRecord(row: {
  id: string;
  name: string;
  guildId: string | null;
  runAt: Date;
  payload: Prisma.JsonValue;
  attempts: number;
  lockedBy: string | null;
}): PersistentJobRecord {
  return {
    id: row.id,
    name: row.name,
    guildId: row.guildId,
    runAt: row.runAt,
    payload: row.payload,
    attempts: row.attempts,
    lockToken: row.lockedBy ?? "",
  };
}

function toInputJson(payload: unknown): Prisma.InputJsonValue {
  return (payload ?? {}) as Prisma.InputJsonValue;
}

export function createSchedulerStore(
  prisma: PrismaClient,
): ScheduledJobStore {
  return {
    async enqueue(input: NewPersistentJob): Promise<PersistentJobRecord> {
      const row = await prisma.scheduledJob.create({
        data: {
          name: input.name,
          guildId: input.guildId ?? null,
          runAt: input.runAt,
          payload: toInputJson(input.payload),
        },
      });
      return toRecord(row);
    },

    async claimDue(input: ClaimJobsInput): Promise<PersistentJobRecord[]> {
      const now = input.now;
      const lockedUntil = new Date(now.getTime() + input.leaseMs);
      const rows = await prisma.$queryRaw<ClaimedRow[]>(Prisma.sql`
        UPDATE "scheduled_jobs" AS job
        SET "status" = 'running',
            "locked_by" = ${input.workerId} || ':' || gen_random_uuid()::text,
            "locked_until" = ${lockedUntil},
            "attempts" = job."attempts" + 1,
            "updated_at" = NOW()
        WHERE job."id" IN (
          SELECT "id" FROM "scheduled_jobs"
          WHERE "run_at" <= ${now}
            AND (
              "status" = 'pending'
              OR (
                "status" = 'running'
                AND "locked_until" IS NOT NULL
                AND "locked_until" <= ${now}
              )
            )
          ORDER BY "run_at" ASC
          LIMIT ${input.limit}
          FOR UPDATE SKIP LOCKED
        )
        RETURNING "id", "name", "guild_id" AS "guildId", "run_at" AS "runAt",
                  "payload", "attempts", "locked_by" AS "lockToken"
      `);
      return rows;
    },

    async complete(id: string, lockToken: string): Promise<void> {
      await prisma.scheduledJob.deleteMany({
        where: { id, lockedBy: lockToken },
      });
    },

    async retry(
      id: string,
      lockToken: string,
      input: RetryJobInput,
    ): Promise<void> {
      await prisma.scheduledJob.updateMany({
        where: { id, lockedBy: lockToken },
        data: {
          status: "pending",
          runAt: input.runAt,
          lockedBy: null,
          lockedUntil: null,
          lastError: input.lastError,
          ...(input.payload !== undefined
            ? { payload: toInputJson(input.payload) }
            : {}),
        },
      });
    },

    async fail(
      id: string,
      lockToken: string,
      lastError: string,
    ): Promise<void> {
      await prisma.scheduledJob.updateMany({
        where: { id, lockedBy: lockToken },
        data: {
          status: "failed",
          lockedBy: null,
          lockedUntil: null,
          lastError,
        },
      });
    },

    async reschedule(
      id: string,
      input: { runAt: Date; payload?: unknown },
    ): Promise<boolean> {
      const result = await prisma.scheduledJob.updateMany({
        where: { id },
        data: {
          status: "pending",
          runAt: input.runAt,
          attempts: 0,
          lastError: null,
          lockedBy: null,
          lockedUntil: null,
          ...(input.payload !== undefined
            ? { payload: toInputJson(input.payload) }
            : {}),
        },
      });
      return result.count > 0;
    },

    async cancel(id: string): Promise<boolean> {
      const result = await prisma.scheduledJob.deleteMany({ where: { id } });
      return result.count > 0;
    },
  };
}
