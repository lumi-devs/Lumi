import type { ModuleServices } from "@lumi/module-kit";
import type { Guild, GuildMember } from "discord.js";
import {
  addMemberRoles,
  botMember,
  canBotManageGuildRole,
  fetchMember,
  removeMemberRoles,
} from "../../shared/roles.js";
import { BulkRoleModuleName, getBulkRoleConfig } from "./config.js";
import { type BulkRoleAction, normalizeBulkFilter } from "./filter.js";
import {
  type BulkRoleJob,
  claimBulkRoleJob,
  getBulkRoleJob,
  listRunnableBulkRoleJobs,
  recordBulkRoleProgress,
  updateBulkRoleJob,
} from "./store.js";
import {
  applyBatchCounters,
  classifyJobStatus,
  isRunnableJob,
  nextTargetBatch,
} from "./worker-logic.js";

export async function processBulkRoleJobs(
  services: ModuleServices,
): Promise<number> {
  const jobs = await listRunnableBulkRoleJobs(services);
  let processed = 0;
  for (const job of jobs) {
    if (!isRunnableJob(job.status)) continue;
    await runBulkRoleJob(services, job);
    processed += 1;
  }
  return processed;
}

export async function runBulkRoleJob(
  services: ModuleServices,
  job: BulkRoleJob,
): Promise<void> {
  if (!isRunnableJob(job.status)) return;
  if (!(await claimBulkRoleJob(services, job.id))) return;

  const claimed = await getBulkRoleJob(services, job.guildId, job.id);
  if (!claimed) return;

  const guild = await resolveGuild(services, claimed.guildId);
  if (!guild) {
    await updateBulkRoleJob(services, claimed.id, {
      status: "failed",
      lastError: "Guild is not available",
    });
    return;
  }

  if (!services.modules.isEnabled(guild.id, BulkRoleModuleName)) {
    await updateBulkRoleJob(services, claimed.id, {
      status: "paused",
      lastError: "Bulk role module is disabled",
    });
    return;
  }

  const config = await getBulkRoleConfig(services, guild.id);
  const role = await guild.roles.fetch(claimed.roleId).catch(() => null);
  if (!role) {
    await updateBulkRoleJob(services, claimed.id, {
      status: "failed",
      lastError: "Target role no longer exists",
    });
    return;
  }

  const bot = await botMember(guild);
  const hierarchy = canBotManageGuildRole(guild, bot, role);
  if (!hierarchy.allowed) {
    await updateBulkRoleJob(services, claimed.id, {
      status: "failed",
      lastError: hierarchy.reason,
    });
    return;
  }

  if (claimed.total > 0 && claimed.targets.length === 0) {
    await updateBulkRoleJob(services, claimed.id, {
      status: "failed",
      lastError: "Job has no frozen target set; start it again",
    });
    return;
  }

  const action: BulkRoleAction = claimed.action === "remove" ? "remove" : "add";
  const filter = normalizeBulkFilter(claimed.filter);
  const total = claimed.targets.length;
  const countersStart = {
    total,
    targetCursor: Math.min(claimed.targetCursor, total),
    processed: Math.min(claimed.processed, total),
    failed: Math.min(claimed.failed, total),
    attempts: claimed.attempts,
  };
  const batch = nextTargetBatch(
    claimed.targets,
    countersStart.targetCursor,
    config.batchSize,
  );

  let succeeded = 0;
  let failed = 0;
  for (const userId of batch) {
    const member = await resolveMember(guild, userId);
    if (!member) {
      failed += 1;
      continue;
    }
    const result =
      action === "add"
        ? await addMemberRoles(
            services,
            guild,
            member,
            [claimed.roleId],
            "Bulk role add",
          )
        : await removeMemberRoles(
            services,
            guild,
            member,
            [claimed.roleId],
            "Bulk role remove",
          );
    if (result.failed.length > 0) failed += 1;
    else succeeded += 1;
  }

  const counters = applyBatchCounters(countersStart, {
    attempted: batch.length,
    succeeded,
    failed,
  });
  await recordBulkRoleProgress(
    services,
    claimed.id,
    classifyJobStatus(counters),
    counters,
    failed > 0
      ? `${failed} member(s) failed for filter ${filter.mode}`
      : null,
  );
}

async function resolveMember(
  guild: Guild,
  userId: string,
): Promise<GuildMember | null> {
  return guild.members.cache.get(userId) ?? fetchMember(guild, userId);
}

async function resolveGuild(
  services: ModuleServices,
  guildId: string,
): Promise<Guild | null> {
  const cached = services.client.guilds.cache.get(guildId);
  if (cached) return cached;
  return services.client.guilds.fetch(guildId).catch(() => null);
}
