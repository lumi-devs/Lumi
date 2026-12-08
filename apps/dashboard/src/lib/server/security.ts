import { z } from "zod";
import { recordAudit } from "./audit.js";
import { storedBackupStats } from "./backups.js";
import { getPrisma } from "./prisma.js";
import {
  type BackupPreview,
  type BackupRestoreResult,
  deleteSecurityBackupViaRpc,
  endPanicViaRpc,
  fetchBackupPreview,
  fetchPanicState,
  type PanicState,
  restoreBackupViaRpc,
  startPanicViaRpc,
} from "./rpc.js";
import type { DomainResult } from "./validation.js";

export const BackupIdSchema = z.string().trim().min(1).max(128);

export const PanicActionSchema = z.object({
  minutes: z.coerce.number().int().min(1).max(1440),
  reason: z.string().trim().min(1).max(200),
});

/** Loads panic state, backups, and recent verification tokens for the security page. */
export async function loadSecurityPageData(guildId: string) {
  const prisma = getPrisma();

  const [backups, tokens, panicResult] = await Promise.all([
    prisma.securityBackup.findMany({
      where: { guildId },
      orderBy: { createdAt: "desc" },
      take: 25,
      select: { id: true, reason: true, createdAt: true, data: true },
    }),
    prisma.verificationToken.findMany({
      where: { guildId },
      orderBy: { createdAt: "desc" },
      take: 25,
      select: {
        id: true,
        userId: true,
        expiresAt: true,
        usedAt: true,
        createdAt: true,
      },
    }),
    fetchPanicState(guildId),
  ]);

  const panic: PanicState | null = panicResult.ok ? panicResult.data.panic : null;

  return {
    rpcError: panicResult.ok ? null : panicResult.error,
    panic,
    backups: backups.map((backup) => ({
      id: backup.id,
      reason: backup.reason,
      createdAt: backup.createdAt.toISOString(),
      stats: storedBackupStats(backup.data),
    })),
    tokens: tokens.map((token) => ({
      ...token,
      expiresAt: token.expiresAt.toISOString(),
      usedAt: token.usedAt?.toISOString() ?? null,
      createdAt: token.createdAt.toISOString(),
      expired: token.expiresAt.getTime() <= Date.now(),
    })),
  };
}

export async function previewSecurityBackup(
  guildId: string,
  backupId: string,
): Promise<DomainResult<{ backupPreview: BackupPreview }>> {
  const preview = await fetchBackupPreview(guildId, backupId);
  if (!preview) {
    return {
      ok: false,
      status: 502,
      error:
        "Could not build a restore preview. Make sure the bot is online and RPC is configured.",
    };
  }
  return { ok: true, backupPreview: preview };
}

export async function restoreSecurityBackup(
  guildId: string,
  userId: string,
  backupId: string,
): Promise<
  DomainResult<{ success: string; backupRestore: BackupRestoreResult }>
> {
  const exists = await getPrisma().securityBackup.findFirst({
    where: { id: backupId, guildId },
    select: { id: true },
  });
  if (!exists) return { ok: false, status: 404, error: "Backup not found." };

  const restored = await restoreBackupViaRpc(guildId, backupId);
  if (!restored.ok) return { ok: false, status: 502, error: restored.error };

  const result = restored.result;
  await recordAudit({
    guildId,
    userId,
    action: "dashboard.security.backup.restore",
    targetId: backupId,
    targetType: "security_backup",
    changes: {
      rolesCreated: result.rolesCreated,
      rolesUpdated: result.rolesUpdated,
      channelsCreated: result.channelsCreated,
      channelsUpdated: result.channelsUpdated,
      warningCount: result.warnings.length,
    },
  });

  return {
    ok: true,
    success: `Backup restored: ${result.rolesCreated} roles and ${result.channelsCreated} channels created, ${result.rolesUpdated} roles and ${result.channelsUpdated} channels updated.`,
    backupRestore: result,
  };
}

export async function deleteSecurityBackup(
  guildId: string,
  userId: string,
  id: string,
): Promise<DomainResult> {
  const removed = await deleteSecurityBackupViaRpc(guildId, userId, id);
  if (!removed.ok) {
    return {
      ok: false,
      status: 502,
      error: `The bot rejected the delete: ${removed.error}`,
    };
  }
  await recordAudit({
    guildId,
    userId,
    action: "dashboard.security.backup.delete",
    targetId: id,
    targetType: "security_backup",
  });
  return { ok: true, success: "Backup deleted." };
}

export async function startPanicMode(
  guildId: string,
  userId: string,
  input: z.infer<typeof PanicActionSchema>,
): Promise<DomainResult> {
  const result = await startPanicViaRpc(
    guildId,
    userId,
    input.minutes,
    input.reason,
  );
  if (!result.ok) {
    return {
      ok: false,
      status: result.error.includes("already") ? 409 : 502,
      error: `The bot rejected the request: ${result.error}`,
    };
  }

  await recordAudit({
    guildId,
    userId,
    action: "dashboard.security.panic.start",
    targetType: "guild",
    changes: { minutes: input.minutes, reason: input.reason },
  });
  return { ok: true, success: "Panic mode started." };
}

export async function endPanicMode(
  guildId: string,
  userId: string,
): Promise<DomainResult> {
  const result = await endPanicViaRpc(guildId, userId);
  if (!result.ok) {
    return {
      ok: false,
      status: 502,
      error: `The bot rejected the request: ${result.error}`,
    };
  }
  await recordAudit({
    guildId,
    userId,
    action: "dashboard.security.panic.end",
    targetType: "guild",
  });
  return { ok: true, success: "Panic mode ended." };
}
