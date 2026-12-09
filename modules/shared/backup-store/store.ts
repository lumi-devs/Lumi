import type { ModuleServices } from "@lumi/module-kit";
import type { Guild, GuildChannelTypes } from "discord.js";
import { z } from "zod";
import { snapshotGuild } from "./snapshot.js";
import type { BackupRecord, GuildBackupData } from "./types.js";

const BackupOverwriteSchema = z.object({
  id: z.string().min(1),
  type: z.number().int(),
  allow: z.string().regex(/^\d+$/),
  deny: z.string().regex(/^\d+$/),
});

const BackupRoleColorsSchema = z.object({
  primaryColor: z.number().int(),
  secondaryColor: z.number().int().nullable(),
  tertiaryColor: z.number().int().nullable(),
});

const BackupRoleSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  color: z.number().int(),
  colors: BackupRoleColorsSchema.optional(),
  hoist: z.boolean(),
  position: z.number().int(),
  permissions: z.string().regex(/^\d+$/),
  mentionable: z.boolean(),
  managed: z.boolean(),
  unicodeEmoji: z.string().nullable().optional(),
});

const BackupEmojiRefSchema = z.object({
  id: z.string().nullable(),
  name: z.string().nullable(),
});

const BackupForumTagSchema = z.object({
  id: z.string().nullable(),
  name: z.string(),
  moderated: z.boolean(),
  emoji: BackupEmojiRefSchema.nullable(),
});

const BackupChannelSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  type: z.custom<GuildChannelTypes>(
    (val) => typeof val === "number" && Number.isInteger(val),
  ),
  parentId: z.string().nullable(),
  position: z.number().int(),
  topic: z.string().nullable(),
  nsfw: z.boolean(),
  rateLimitPerUser: z.number().int(),
  bitrate: z.number().int().nullable(),
  userLimit: z.number().int().nullable(),
  rtcRegion: z.string().nullable().optional(),
  videoQualityMode: z.number().int().nullable().optional(),
  defaultAutoArchiveDuration: z.number().int().nullable().optional(),
  defaultThreadRateLimitPerUser: z.number().int().nullable().optional(),
  availableTags: z.array(BackupForumTagSchema).optional(),
  defaultReactionEmoji: BackupEmojiRefSchema.nullable().optional(),
  defaultSortOrder: z.number().int().nullable().optional(),
  defaultForumLayout: z.number().int().nullable().optional(),
  permissionsLocked: z.boolean().nullable().optional(),
  flags: z.number().int().nullable().optional(),
  permissionOverwrites: z.array(BackupOverwriteSchema),
});

const GuildBackupDataSchema: z.ZodType<GuildBackupData> = z.object({
  version: z.literal(1),
  roles: z.array(BackupRoleSchema),
  channels: z.array(BackupChannelSchema),
});

export function toBackupRecord(
  record: {
    id: string;
    guildId: string;
    reason: string;
    data: unknown;
    createdAt: Date;
  },
  services?: Pick<ModuleServices, "observability">,
): BackupRecord | null {
  const parsed = GuildBackupDataSchema.safeParse(record.data);
  if (!parsed.success) {
    services?.observability?.logger?.warn?.("invalid backup record data", {
      backupId: record.id,
      guildId: record.guildId,
      issues: parsed.error.issues,
    });
    return null;
  }
  return { ...record, data: parsed.data };
}

export async function createBackup(
  services: ModuleServices,
  guild: Guild,
  reason: string,
): Promise<BackupRecord | null> {
  const data = snapshotGuild(guild);
  const record = await services.db.security.createBackup({
    guildId: guild.id,
    reason,
    data,
  });
  return record ? toBackupRecord(record, services) : null;
}

export async function latestBackup(
  services: ModuleServices,
  guildId: string,
): Promise<BackupRecord | null> {
  const record = await services.db.security.latestBackup(guildId);
  return record ? toBackupRecord(record, services) : null;
}

export async function backupById(
  services: ModuleServices,
  guildId: string,
  backupId: string,
): Promise<BackupRecord | null> {
  const record = await services.db.security.backupById(guildId, backupId);
  return record ? toBackupRecord(record, services) : null;
}

export async function listBackups(
  services: ModuleServices,
  guildId: string,
  take = 10,
): Promise<BackupRecord[]> {
  const records = await services.db.security.listBackups(guildId, take);
  return records
    .map((record) => toBackupRecord(record, services))
    .filter((record): record is BackupRecord => record !== null);
}

export async function pruneBackups(
  services: ModuleServices,
  guildId: string,
  keepCount: number,
): Promise<number> {
  return services.db.security.pruneBackups(guildId, keepCount);
}
