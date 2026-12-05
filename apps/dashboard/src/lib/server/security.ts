import { createHash, randomBytes } from "node:crypto";
import { logger } from "@lumi/foundation";
import { z } from "zod";
import { recordAudit } from "./audit.js";
import { storedBackupStats } from "./backups.js";
import { type DiscordRole, fetchGuildRoles } from "./discord.js";
import { publicWebBaseUrl } from "./env.js";
import { verifyGuildTargets } from "./guildTargets.js";
import { setGuildModuleEnabled } from "./modules.js";
import { getPrisma } from "./prisma.js";
import { getRedis } from "./redis.js";
import {
  type BackupPreview,
  type BackupRestoreResult,
  fetchBackupPreview,
  restoreBackupViaRpc,
} from "./rpc.js";
import {
  ensureGuild,
  readGuildSettings,
  setGuildSetting,
  updateGuildSetting,
} from "./settings.js";
import { type DomainResult, IdSchema, OptionalIdSchema } from "./validation.js";

const NullableIdLoad = z.string().nullable().default(null);

export const BackupIdSchema = z.string().trim().min(1).max(128);

export const SecurityLoadSchema = z.object({
  logChannelId: NullableIdLoad,
  quarantineRoleId: NullableIdLoad,
  trustedRoleIds: z.array(z.string()).default([]),
});

export const PanicLoadSchema = z.object({
  enabled: z.boolean().default(false),
  burstLimit: z.number().int().min(1).max(20).default(3),
  burstWindowSeconds: z.number().int().min(1).max(10).default(2),
  durationMinutes: z.number().int().min(1).max(1440).default(30),
  notifyOwners: z.boolean().default(true),
  lockModCommands: z.boolean().default(false),
});

export const BackupsLoadSchema = z.object({
  enabled: z.boolean().default(false),
  intervalHours: z.number().int().min(1).max(168).default(3),
  keepCount: z.number().int().min(1).max(50).default(10),
});

export const VerificationLoadSchema = z.object({
  enabled: z.boolean().default(false),
  verifiedRoleId: NullableIdLoad,
  pendingRoleId: NullableIdLoad,
  timeoutMinutes: z.number().int().min(1).max(1440).default(10),
  kickOnTimeout: z.boolean().default(false),
  mode: z.enum(["emoji", "none", "web"]).default("emoji"),
  target: z.enum(["everyone", "suspicious"]).default("everyone"),
});

export type VerificationSettings = z.infer<typeof VerificationLoadSchema>;

export const SecuritySaveSchema = z.object({
  logChannelId: OptionalIdSchema,
  quarantineRoleId: OptionalIdSchema,
  trustedRoleIds: z.array(IdSchema).max(100),
});

export const PanicSaveSchema = z.object({
  enabled: z.boolean(),
  burstLimit: z.coerce.number().int().min(1).max(20),
  burstWindowSeconds: z.coerce.number().int().min(1).max(10),
  durationMinutes: z.coerce.number().int().min(1).max(1440),
  notifyOwners: z.boolean(),
  lockModCommands: z.boolean(),
});

export const BackupsSaveSchema = z.object({
  enabled: z.boolean(),
  intervalHours: z.coerce.number().int().min(1).max(168),
  keepCount: z.coerce.number().int().min(1).max(50),
});

export const VerificationSaveSchema = z.object({
  enabled: z.boolean(),
  verifiedRoleId: OptionalIdSchema,
  pendingRoleId: OptionalIdSchema,
  timeoutMinutes: z.coerce.number().int().min(1).max(1440),
  kickOnTimeout: z.boolean(),
  mode: z.enum(["emoji", "none", "web"]),
  target: z.enum(["everyone", "suspicious"]),
});

export const PanicActionSchema = z.object({
  minutes: z.coerce.number().int().min(1).max(1440),
  reason: z.string().trim().min(1).max(200),
  lockModCommands: z.boolean(),
});

export const VerificationCreateSchema = z.object({
  userId: IdSchema,
  minutes: z.coerce.number().int().min(5).max(1440),
});

const PanicStateSchema = z.object({
  until: z.number(),
  startedAt: z.number(),
  reason: z.string(),
  by: z.string(),
  lockModCommands: z.boolean().optional(),
});

const DefaultVerificationSettings: VerificationSettings = {
  enabled: false,
  verifiedRoleId: null,
  pendingRoleId: null,
  timeoutMinutes: 10,
  kickOnTimeout: false,
  mode: "emoji",
  target: "everyone",
};

function parseOr<T>(schema: z.ZodType<T>, value: unknown, fallback: T): T {
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : fallback;
}

function panicKey(guildId: string): string {
  return `lumi:security:panic:${guildId}`;
}

function moduleLockKey(guildId: string): string {
  return `lumi:lock:module:${guildId}:mod`;
}

/** Hashes a raw verification token with SHA-256 for storage and lookup. */
export function hashVerificationToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Parses raw guild verification settings with safe defaults. */
export function parseVerificationSettings(raw: unknown): VerificationSettings {
  return parseOr(VerificationLoadSchema, raw, DefaultVerificationSettings);
}

/** Loads and validates a guild's verification settings. */
export async function readVerificationSettings(
  guildId: string,
): Promise<VerificationSettings> {
  const settings = await readGuildSettings(guildId);
  return parseVerificationSettings(settings.verification);
}

async function currentPanic(guildId: string) {
  const raw = await getRedis().get(panicKey(guildId));
  if (!raw) return null;
  try {
    const parsed = PanicStateSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return null;
    if (parsed.data.until <= Date.now()) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

/** Loads all security, panic, backup, and verification data for the guild security page. */
export async function loadSecurityPageData(guildId: string) {
  const settings = await readGuildSettings(guildId);
  const prisma = getPrisma();

  const [backups, tokens, panic] = await Promise.all([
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
    currentPanic(guildId),
  ]);

  let roles: DiscordRole[] = [];
  let botRolesAvailable = false;
  try {
    roles = await fetchGuildRoles(guildId);
    botRolesAvailable = true;
  } catch (error) {
    logger.warn("[dashboard] could not load guild roles", error);
  }

  return {
    security: parseOr(SecurityLoadSchema, settings.security, {
      logChannelId: null,
      quarantineRoleId: null,
      trustedRoleIds: [],
    }),
    panicConfig: parseOr(PanicLoadSchema, settings.panic, {
      enabled: false,
      burstLimit: 3,
      burstWindowSeconds: 2,
      durationMinutes: 30,
      notifyOwners: true,
      lockModCommands: false,
    }),
    backupsConfig: parseOr(BackupsLoadSchema, settings.backups, {
      enabled: false,
      intervalHours: 3,
      keepCount: 10,
    }),
    verification: parseVerificationSettings(settings.verification),
    panic: panic
      ? {
          ...panic,
          startedAtIso: new Date(panic.startedAt).toISOString(),
          untilIso: new Date(panic.until).toISOString(),
        }
      : null,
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
    roles,
    botRolesAvailable,
    webBaseUrl: publicWebBaseUrl(),
  };
}

async function saveSettingWithAudit(
  guildId: string,
  userId: string,
  options: {
    key: string;
    value: unknown;
    auditAction: string;
    successMessage: string;
  },
): Promise<DomainResult<{ success: string; warning?: string }>> {
  const { warning } = await setGuildSetting(
    guildId,
    options.key,
    options.value,
  );
  await recordAudit({
    guildId,
    userId,
    action: options.auditAction,
    targetType: "guild_settings",
    changes: { key: options.key },
  });
  return {
    ok: true,
    success: options.successMessage,
    ...(warning ? { warning } : {}),
  };
}

export async function saveSecurityConfig(
  guildId: string,
  userId: string,
  input: z.infer<typeof SecuritySaveSchema>,
): Promise<DomainResult<{ success: string; warning?: string }>> {
  const targets = await verifyGuildTargets(guildId, {
    channels: [input.logChannelId],
    roles: [input.quarantineRoleId, ...input.trustedRoleIds],
  });
  if (!targets.ok) {
    return { ok: false, status: targets.status, error: targets.message };
  }

  return saveSettingWithAudit(guildId, userId, {
    key: "security",
    value: input,
    auditAction: "dashboard.security.config",
    successMessage: "Security settings saved.",
  });
}

export async function savePanicConfig(
  guildId: string,
  userId: string,
  input: z.infer<typeof PanicSaveSchema>,
): Promise<DomainResult<{ success: string; warning?: string }>> {
  return saveSettingWithAudit(guildId, userId, {
    key: "panic",
    value: input,
    auditAction: "dashboard.security.panic_config",
    successMessage: "Panic mode settings saved.",
  });
}

export async function saveBackupsConfig(
  guildId: string,
  userId: string,
  input: z.infer<typeof BackupsSaveSchema>,
): Promise<DomainResult<{ success: string; warning?: string }>> {
  return saveSettingWithAudit(guildId, userId, {
    key: "backups",
    value: input,
    auditAction: "dashboard.security.backups_config",
    successMessage: "Backup settings saved.",
  });
}

export async function saveVerificationConfig(
  guildId: string,
  userId: string,
  input: z.infer<typeof VerificationSaveSchema>,
): Promise<DomainResult<{ success: string; warning?: string }>> {
  const targets = await verifyGuildTargets(guildId, {
    roles: [input.verifiedRoleId, input.pendingRoleId],
  });
  if (!targets.ok) {
    return { ok: false, status: targets.status, error: targets.message };
  }

  const { warning: settingWarning } = await updateGuildSetting(
    guildId,
    "verification",
    (raw) => ({ ...parseVerificationSettings(raw), ...input }),
  );
  const { warning: moduleWarning } = await setGuildModuleEnabled(
    guildId,
    "verification",
    input.enabled,
  );
  await recordAudit({
    guildId,
    userId,
    action: "dashboard.security.verification_config",
    targetType: "guild_settings",
    changes: { key: "verification" },
  });
  const warning =
    [settingWarning, moduleWarning].filter(Boolean).join(" ") || undefined;
  return {
    ok: true,
    success: "Verification settings saved.",
    ...(warning ? { warning } : {}),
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
  const removed = await getPrisma().securityBackup.deleteMany({
    where: { id, guildId },
  });
  if (removed.count === 0) {
    return { ok: false, status: 404, error: "Backup not found." };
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
  const now = Date.now();
  const until = now + input.minutes * 60_000;
  const state = {
    until,
    startedAt: now,
    reason: input.reason,
    by: userId,
    lockModCommands: input.lockModCommands,
  };
  const ttl = Math.max(60, Math.ceil((until - now) / 1000) + 300);
  await getRedis().set(panicKey(guildId), JSON.stringify(state), "EX", ttl);
  if (input.lockModCommands) {
    await getRedis().set(moduleLockKey(guildId), "1", "EX", ttl);
  }

  await recordAudit({
    guildId,
    userId,
    action: "dashboard.security.panic.start",
    targetType: "guild",
    changes: {
      minutes: input.minutes,
      reason: input.reason,
    },
  });
  return { ok: true, success: "Panic mode started." };
}

export async function endPanicMode(
  guildId: string,
  userId: string,
): Promise<DomainResult> {
  await getRedis().del(panicKey(guildId));
  await getRedis().del(moduleLockKey(guildId));
  await recordAudit({
    guildId,
    userId,
    action: "dashboard.security.panic.end",
    targetType: "guild",
  });
  return { ok: true, success: "Panic mode ended." };
}

export async function createVerificationToken(
  guildId: string,
  actorUserId: string,
  input: z.infer<typeof VerificationCreateSchema>,
): Promise<DomainResult<{ success: string; verificationLink: string }>> {
  const verification = await readVerificationSettings(guildId);
  if (!verification.verifiedRoleId) {
    return {
      ok: false,
      status: 400,
      error:
        "Set and save a verified role before creating a verification link.",
    };
  }

  const token = randomBytes(32).toString("base64url");
  const tokenHash = hashVerificationToken(token);
  const expiresAt = new Date(Date.now() + input.minutes * 60_000);

  await ensureGuild(guildId);
  const created = await getPrisma().verificationToken.create({
    data: {
      guildId,
      userId: input.userId,
      tokenHash,
      expiresAt,
    },
  });
  await recordAudit({
    guildId,
    userId: actorUserId,
    action: "dashboard.security.verification.create",
    targetId: created.id,
    targetType: "verification_token",
    changes: { targetUserId: input.userId },
  });

  return {
    ok: true,
    success: "Verification link created. Copy it now; it is shown once.",
    verificationLink: `${publicWebBaseUrl()}/verify/${token}`,
  };
}

export async function revokeVerificationToken(
  guildId: string,
  userId: string,
  id: string,
): Promise<DomainResult> {
  const removed = await getPrisma().verificationToken.deleteMany({
    where: { id, guildId },
  });
  if (removed.count === 0) {
    return { ok: false, status: 404, error: "Verification token not found." };
  }
  await recordAudit({
    guildId,
    userId,
    action: "dashboard.security.verification.revoke",
    targetId: id,
    targetType: "verification_token",
  });
  return { ok: true, success: "Verification token revoked." };
}
