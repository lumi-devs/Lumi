import type { ModuleServices } from "@lumi/module-kit";
import type { BulkRoleFilter } from "./filter.js";
import {
  type BulkJobCounters,
  type BulkRoleJobStatus,
  readTargets,
} from "./worker-logic.js";

export interface BulkRoleJob extends BulkJobCounters {
  readonly id: string;
  readonly guildId: string;
  readonly roleId: string;
  readonly action: string;
  readonly filter: unknown;
  readonly targets: readonly string[];
  readonly status: BulkRoleJobStatus;
  readonly lastError: string | null;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface CreateBulkRoleJobInput {
  readonly guildId: string;
  readonly roleId: string;
  readonly action: string;
  readonly filter: BulkRoleFilter;
  readonly targetIds: readonly string[];
  readonly createdBy: string;
}

type BulkRoleJobRow = Omit<BulkRoleJob, "status" | "targets"> & {
  readonly status: string;
  readonly targets: unknown;
};

function toBulkRoleJob(row: BulkRoleJobRow): BulkRoleJob {
  return {
    ...row,
    status: row.status as BulkRoleJobStatus,
    targets: readTargets(row.targets),
  };
}

export async function createBulkRoleJob(
  services: ModuleServices,
  input: CreateBulkRoleJobInput,
): Promise<BulkRoleJob> {
  const row = await services.db.roles.bulkRole.create({
    guildId: input.guildId,
    roleId: input.roleId,
    action: input.action,
    filter: input.filter,
    targets: [...input.targetIds],
    total: input.targetIds.length,
    createdBy: input.createdBy,
  });
  return toBulkRoleJob(row);
}

export async function listRunnableBulkRoleJobs(
  services: ModuleServices,
  limit = 10,
): Promise<BulkRoleJob[]> {
  const rows = await services.db.roles.bulkRole.listRunnable(limit);
  return rows.map(toBulkRoleJob);
}

export async function claimBulkRoleJob(
  services: ModuleServices,
  jobId: string,
  leaseMs = 5 * 60_000,
): Promise<boolean> {
  const result = await services.db.roles.bulkRole.claim(jobId, leaseMs);
  return result.count > 0;
}

export async function getBulkRoleJob(
  services: ModuleServices,
  guildId: string,
  jobId: string,
): Promise<BulkRoleJob | null> {
  const row = await services.db.roles.bulkRole.find(guildId, jobId);
  return row ? toBulkRoleJob(row) : null;
}

export async function listGuildBulkRoleJobs(
  services: ModuleServices,
  guildId: string,
  limit = 5,
): Promise<BulkRoleJob[]> {
  const rows = await services.db.roles.bulkRole.listGuild(guildId, limit);
  return rows.map(toBulkRoleJob);
}

export async function updateBulkRoleJob(
  services: ModuleServices,
  jobId: string,
  data: {
    status?: BulkRoleJobStatus;
    lastError?: string | null;
  },
): Promise<void> {
  await services.db.roles.bulkRole.update(jobId, data);
}

export async function recordBulkRoleProgress(
  services: ModuleServices,
  jobId: string,
  status: BulkRoleJobStatus,
  counters: BulkJobCounters,
  lastError: string | null,
): Promise<void> {
  await services.db.roles.bulkRole.recordProgress(jobId, {
    status,
    targetCursor: counters.targetCursor,
    processed: counters.processed,
    failed: counters.failed,
    attempts: counters.attempts,
    lastError,
  });
}

export async function setBulkRoleJobStatus(
  services: ModuleServices,
  guildId: string,
  jobId: string,
  status: BulkRoleJobStatus,
): Promise<BulkRoleJob | null> {
  const job = await getBulkRoleJob(services, guildId, jobId);
  if (!job) return null;
  await services.db.roles.bulkRole.updateStatus(job.id, status);
  return { ...job, status };
}
