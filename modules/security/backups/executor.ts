import type { ModuleServices } from "@lumi/module-kit";
import {
  errorMessage,
  findMissingPermissions,
  isDiscordErrorCode,
} from "@lumi/module-kit";
import {
  ChannelType,
  type Guild,
  type GuildChannelEditOptions,
  type GuildChannelTypes,
  type GuildForumTagData,
  type NonThreadGuildBasedChannel,
  OverwriteType,
  PermissionFlagsBits,
  type Role,
} from "discord.js";
import { mapForumTags } from "../../shared/backup-store/diff.js";
import type {
  BackupChannel,
  BackupForumTag,
  BackupRecord,
  BackupRole,
} from "../../shared/backup-store/index.js";
import { createBackup } from "../../shared/backup-store/index.js";
import { botMember } from "../../shared/roles.js";
import type {
  RestoreOperation,
  RestoreOperationKind,
  RestorePlan,
  RestoreStage,
} from "./plan.js";

const RestoreReason = "Security restore";
const DefaultBatchSize = 4;
const DefaultBatchDelayMs = 250;
const RateLimitRetryDelayMs = 2_000;

/** Codes that mean the restore cannot safely continue. */
const FatalCodes = [50001, 50013] as const;
/** Codes that mean one resource disappeared or is malformed; keep going. */
const SkippableCodes = [10003, 10011, 10013, 50035] as const;

export interface RestoreLoggingServices {
  readonly observability?: {
    readonly logger?: {
      readonly warn?: (message: string, meta?: unknown) => void;
      readonly info?: (message: string, meta?: unknown) => void;
    };
  };
}

export type RestoreStatus = "applied" | "skipped" | "failed";

export interface RestoreOperationResult {
  readonly kind: RestoreOperationKind;
  readonly name: string;
  readonly status: RestoreStatus;
  readonly detail: string;
}

export interface RestoreProgress {
  readonly stage: RestoreStage;
  readonly completed: number;
  readonly total: number;
  readonly applied: number;
  readonly issues: number;
}

export interface RestoreOutcome {
  readonly results: readonly RestoreOperationResult[];
  readonly aborted: boolean;
  readonly abortReason: string | null;
  readonly warnings: readonly string[];
}

export interface RestoreOptions {
  readonly batchSize?: number | undefined;
  readonly batchDelayMs?: number | undefined;
  readonly sleep?: ((ms: number) => Promise<void>) | undefined;
  readonly onProgress?:
    | ((progress: RestoreProgress) => void | Promise<void>)
    | undefined;
  /** Backup channel/category refs, so children know whether their parent exists. */
  readonly categoryRefs?: ReadonlySet<string> | undefined;
}

type ApplyOutcome =
  | { readonly status: "applied"; readonly detail: string }
  | { readonly status: "skipped"; readonly detail: string }
  | { readonly status: "failed"; readonly detail: string; readonly fatal: boolean };

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

function operationName(operation: RestoreOperation): string {
  switch (operation.kind) {
    case "roles.positions":
      return "Role positions";
    case "channels.positions":
      return "Channel positions";
    default:
      return operation.name;
  }
}

export function isRateLimitedError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as { status?: unknown; httpStatus?: unknown };
  return record.status === 429 || record.httpStatus === 429;
}

export function isFatalRestoreError(error: unknown): boolean {
  return isDiscordErrorCode(error, ...FatalCodes);
}

function isSkippableRestoreError(error: unknown): boolean {
  return isDiscordErrorCode(error, ...SkippableCodes);
}

function warn(
  services: RestoreLoggingServices,
  message: string,
  meta: unknown,
): void {
  services.observability?.logger?.warn?.(message, meta);
}

function roleEditData(role: BackupRole): Parameters<Role["edit"]>[0] {
  return {
    name: role.name,
    color: role.color,
    ...(role.colors ? { colors: role.colors } : {}),
    hoist: role.hoist,
    permissions: BigInt(role.permissions),
    mentionable: role.mentionable,
    ...(role.unicodeEmoji !== undefined
      ? { unicodeEmoji: role.unicodeEmoji }
      : {}),
    reason: RestoreReason,
  };
}

function roleCreateData(role: BackupRole) {
  return {
    name: role.name,
    color: role.color,
    ...(role.colors
      ? {
          colors: {
            primaryColor: role.colors.primaryColor,
            ...(role.colors.secondaryColor !== null
              ? { secondaryColor: role.colors.secondaryColor }
              : {}),
            ...(role.colors.tertiaryColor !== null
              ? { tertiaryColor: role.colors.tertiaryColor }
              : {}),
          },
        }
      : {}),
    hoist: role.hoist,
    permissions: BigInt(role.permissions),
    mentionable: role.mentionable,
    ...(role.unicodeEmoji !== undefined
      ? { unicodeEmoji: role.unicodeEmoji }
      : {}),
    reason: RestoreReason,
  };
}

function isTextChannelType(type: GuildChannelTypes): boolean {
  return (
    type === ChannelType.GuildText ||
    type === ChannelType.GuildAnnouncement ||
    type === ChannelType.GuildForum ||
    type === ChannelType.GuildMedia
  );
}

function isForumChannelType(type: GuildChannelTypes): boolean {
  return type === ChannelType.GuildForum || type === ChannelType.GuildMedia;
}

function isVoiceChannelType(type: GuildChannelTypes): boolean {
  return (
    type === ChannelType.GuildVoice || type === ChannelType.GuildStageVoice
  );
}

function forumTagPayload(
  channel: BackupChannel,
  existingTags: readonly BackupForumTag[] | undefined,
): GuildForumTagData[] | undefined {
  if (!channel.availableTags) return undefined;
  const existingByName = new Map(
    (existingTags ?? []).map((tag) => [tag.name, tag] as const),
  );
  return channel.availableTags.map((tag) => {
    const existingId = existingByName.get(tag.name)?.id ?? null;
    return {
      ...(existingId ? { id: existingId } : {}),
      name: tag.name,
      moderated: tag.moderated,
      emoji: tag.emoji ? { id: tag.emoji.id, name: tag.emoji.name } : undefined,
    };
  });
}

function channelEditData(
  channel: BackupChannel,
  parentId: string | null,
  existingTags?: readonly BackupForumTag[],
): GuildChannelEditOptions {
  const data: GuildChannelEditOptions = {
    name: channel.name,
    reason: RestoreReason,
  };
  if (channel.type !== ChannelType.GuildCategory) {
    data.parent = parentId;
  }
  if (isTextChannelType(channel.type)) {
    data.topic = channel.topic ?? undefined;
    data.nsfw = channel.nsfw;
    data.rateLimitPerUser = channel.rateLimitPerUser;
  }
  if (isVoiceChannelType(channel.type)) {
    data.bitrate = channel.bitrate ?? undefined;
    data.userLimit = channel.userLimit ?? undefined;
    data.nsfw = channel.nsfw;
    data.rateLimitPerUser = channel.rateLimitPerUser;
  }
  if (channel.type === ChannelType.GuildStageVoice) {
    data.topic = channel.topic ?? undefined;
  }
  if ("defaultAutoArchiveDuration" in channel) {
    data.defaultAutoArchiveDuration =
      channel.defaultAutoArchiveDuration ?? undefined;
  }
  if ("defaultThreadRateLimitPerUser" in channel) {
    data.defaultThreadRateLimitPerUser =
      channel.defaultThreadRateLimitPerUser ?? undefined;
  }
  if (isForumChannelType(channel.type)) {
    data.availableTags = forumTagPayload(channel, existingTags);
    data.defaultReactionEmoji = channel.defaultReactionEmoji ?? undefined;
    data.defaultSortOrder = channel.defaultSortOrder ?? undefined;
    if (channel.type === ChannelType.GuildForum) {
      data.defaultForumLayout = channel.defaultForumLayout ?? undefined;
    }
  }
  if (isVoiceChannelType(channel.type)) {
    data.rtcRegion = channel.rtcRegion ?? undefined;
    data.videoQualityMode = channel.videoQualityMode ?? undefined;
  }
  if (channel.flags !== undefined && channel.flags !== null) {
    data.flags = channel.flags;
  }
  return data;
}

function channelCreateData(channel: BackupChannel, parentId: string | null) {
  const data = channelEditData(channel, parentId);
  return {
    name: channel.name,
    type: channel.type,
    parent: data.parent ?? undefined,
    topic: data.topic ?? undefined,
    nsfw: data.nsfw,
    rateLimitPerUser: data.rateLimitPerUser,
    bitrate: data.bitrate,
    userLimit: data.userLimit,
    rtcRegion: data.rtcRegion ?? undefined,
    videoQualityMode: data.videoQualityMode ?? undefined,
    defaultAutoArchiveDuration: data.defaultAutoArchiveDuration,
    defaultThreadRateLimitPerUser: data.defaultThreadRateLimitPerUser,
    availableTags: data.availableTags,
    defaultReactionEmoji: data.defaultReactionEmoji ?? undefined,
    defaultSortOrder: data.defaultSortOrder ?? undefined,
    defaultForumLayout: data.defaultForumLayout,
    flags: data.flags,
    reason: RestoreReason,
  };
}

function resolvableChannel(
  guild: Guild,
  channelId: string,
): NonThreadGuildBasedChannel | null {
  const channel = guild.channels.cache.get(channelId);
  if (!channel || channel.isThread()) return null;
  return channel;
}

/**
 * Writes the live guild snapshot taken immediately before a restore, so the
 * operator can roll back to the exact pre-restore state.
 */
export async function createSafetySnapshot(
  services: ModuleServices,
  guild: Guild,
  backupId: string,
): Promise<BackupRecord | null> {
  return createBackup(services, guild, `pre-restore:${backupId}`);
}

function classifyError(error: unknown): ApplyOutcome["status"] | "fatal" {
  if (isSkippableRestoreError(error)) return "skipped";
  if (isFatalRestoreError(error)) return "fatal";
  return "failed";
}

/**
 * Applies a restore plan. Operations run in plan order, in small batches with a
 * pause between them so a large restore stays inside Discord's rate limits.
 *
 * Permission and hierarchy failures stop the run. Unknown or malformed
 * resources are recorded and skipped so the rest of the backup still lands.
 */
export async function executeRestore(
  guild: Guild,
  services: RestoreLoggingServices,
  plan: RestorePlan,
  options: RestoreOptions = {},
): Promise<RestoreOutcome> {
  const results: RestoreOperationResult[] = [];
  const warnings: string[] = [];
  const bot = await botMember(guild);
  if (!bot) {
    return {
      results,
      aborted: true,
      abortReason: "Could not resolve my member in this server.",
      warnings,
    };
  }

  const needsRoles = plan.operations.some(
    (operation) =>
      operation.kind === "role.create" ||
      operation.kind === "role.update" ||
      operation.kind === "role.delete" ||
      operation.kind === "roles.positions",
  );
  const needsChannels = plan.operations.some(
    (operation) =>
      operation.kind === "channel.create" ||
      operation.kind === "channel.update" ||
      operation.kind === "channel.overwrites" ||
      operation.kind === "channel.delete" ||
      operation.kind === "channels.positions",
  );
  const missing = findMissingPermissions(
    [
      ...(needsRoles ? [PermissionFlagsBits.ManageRoles] : []),
      ...(needsChannels ? [PermissionFlagsBits.ManageChannels] : []),
    ],
    bot.permissions,
  );
  if (missing.length > 0) {
    return {
      results,
      aborted: true,
      abortReason: `I am missing the ${missing.join(", ")} permission.`,
      warnings,
    };
  }

  const roleMap = new Map<string, string>();
  const channelMap = new Map<string, string>();
  for (const operation of plan.operations) {
    if (operation.kind === "role.update") {
      roleMap.set(operation.ref, operation.targetId);
    }
    if (operation.kind === "channel.update") {
      channelMap.set(operation.ref, operation.targetId);
    }
  }

  const categoryRefs = options.categoryRefs ?? new Set<string>();
  const botHighest = bot.roles.highest.position;
  const botIsOwner = bot.id === guild.ownerId;
  const sleep = options.sleep ?? defaultSleep;
  const batchSize = Math.max(1, options.batchSize ?? DefaultBatchSize);
  const batchDelayMs = Math.max(
    0,
    options.batchDelayMs ?? DefaultBatchDelayMs,
  );

  let aborted = false;
  let abortReason: string | null = null;
  let backoffMs = 0;
  const total = plan.operations.length;

  const applyOnce = async (
    operation: RestoreOperation,
  ): Promise<ApplyOutcome> => {
    switch (operation.kind) {
      case "role.create": {
        const created = await guild.roles.create(roleCreateData(operation.role));
        roleMap.set(operation.ref, created.id);
        return { status: "applied", detail: `Created role "${created.name}".` };
      }
      case "role.update": {
        const role =
          operation.targetId === guild.id
            ? guild.roles.everyone
            : guild.roles.cache.get(operation.targetId);
        if (!role) {
          return { status: "skipped", detail: "The live role no longer exists." };
        }
        if (!botIsOwner && role.position >= botHighest) {
          return {
            status: "failed",
            detail: "The role is above my highest role.",
            fatal: true,
          };
        }
        await role.edit(
          operation.targetId === guild.id
            ? { permissions: BigInt(operation.role.permissions), reason: RestoreReason }
            : roleEditData(operation.role),
        );
        return {
          status: "applied",
          detail: `Updated ${operation.fields.join(", ")}.`,
        };
      }
      case "roles.positions": {
        const entries: Array<{ role: string; position: number }> = [];
        for (const entry of operation.entries) {
          const id = entry.targetId ?? roleMap.get(entry.ref) ?? null;
          if (!id) {
            warnings.push(`Skipped the position of role "${entry.name}".`);
            continue;
          }
          if (!botIsOwner && entry.position >= botHighest) {
            warnings.push(`Skipped the position of role "${entry.name}" above me.`);
            continue;
          }
          entries.push({ role: id, position: entry.position });
        }
        if (entries.length === 0) {
          return { status: "skipped", detail: "No role position could be set." };
        }
        await guild.roles.setPositions(entries);
        return {
          status: "applied",
          detail: `Set ${entries.length} role position${entries.length === 1 ? "" : "s"}.`,
        };
      }
      case "channel.create": {
        const parentRef = operation.channel.parentId;
        const parentId = parentRef ? (channelMap.get(parentRef) ?? null) : null;
        if (parentRef && !parentId && categoryRefs.has(parentRef)) {
          return {
            status: "skipped",
            detail: "The parent category was not restored.",
          };
        }
        if (parentRef && !parentId) {
          warnings.push(
            `Created #${operation.name} without its category, which is not in the backup.`,
          );
        }
        const created = await guild.channels.create(
          channelCreateData(operation.channel, parentId),
        );
        channelMap.set(operation.ref, created.id);
        return {
          status: "applied",
          detail: `Created channel "#${created.name}".`,
        };
      }
      case "channel.update": {
        const channel = resolvableChannel(guild, operation.targetId);
        if (!channel) {
          return {
            status: "skipped",
            detail: "The live channel no longer exists.",
          };
        }
        const parentRef = operation.channel.parentId;
        const parentId = parentRef ? (channelMap.get(parentRef) ?? null) : null;
        const existingTags =
          "availableTags" in channel
            ? mapForumTags(channel.availableTags)
            : undefined;
        await channel.edit({
          ...channelEditData(operation.channel, parentId, existingTags),
        });
        return {
          status: "applied",
          detail: `Updated ${operation.fields.join(", ")}.`,
        };
      }
      case "channel.overwrites": {
        const id = channelMap.get(operation.ref) ?? null;
        const channel = id ? resolvableChannel(guild, id) : null;
        if (!channel || !("permissionOverwrites" in channel)) {
          return {
            status: "skipped",
            detail: "The live channel no longer exists.",
          };
        }
        if (operation.mode === "lock") {
          if (typeof channel.lockPermissions !== "function") {
            return {
              status: "skipped",
              detail: "This channel cannot lock its permissions to its category.",
            };
          }
          await channel.lockPermissions();
          return {
            status: "applied",
            detail: "Locked permissions to the category.",
          };
        }
        const overwrites: Array<{
          id: string;
          type: OverwriteType;
          allow: bigint;
          deny: bigint;
        }> = [];
        let dropped = 0;
        for (const overwrite of operation.channel.permissionOverwrites) {
          if (overwrite.type === OverwriteType.Member) continue;
          const targetId =
            overwrite.id === guild.id
              ? guild.id
              : (roleMap.get(overwrite.id) ?? null);
          if (!targetId) {
            dropped += 1;
            continue;
          }
          overwrites.push({
            id: targetId,
            type: OverwriteType.Role,
            allow: BigInt(overwrite.allow),
            deny: BigInt(overwrite.deny),
          });
        }
        for (const overwrite of channel.permissionOverwrites.cache.values()) {
          if (overwrite.type !== OverwriteType.Member) continue;
          overwrites.push({
            id: overwrite.id,
            type: OverwriteType.Member,
            allow: overwrite.allow.bitfield,
            deny: overwrite.deny.bitfield,
          });
        }
        await channel.permissionOverwrites.set(overwrites, RestoreReason);
        if (dropped > 0) {
          warnings.push(
            `#${operation.name}: ${dropped} permission overwrite${dropped === 1 ? " was" : "s were"} skipped because the role is not in the backup.`,
          );
          return {
            status: "applied",
            detail: `Applied overwrites, ${dropped} skipped.`,
          };
        }
        return {
          status: "applied",
          detail: `Applied ${overwrites.length} permission overwrite${overwrites.length === 1 ? "" : "s"}.`,
        };
      }
      case "channels.positions": {
        const entries: Array<{ channel: string; position: number }> = [];
        for (const entry of operation.entries) {
          const id = entry.targetId ?? channelMap.get(entry.ref) ?? null;
          if (!id) {
            warnings.push(`Skipped the position of #${entry.name}.`);
            continue;
          }
          entries.push({ channel: id, position: entry.position });
        }
        if (entries.length === 0) {
          return {
            status: "skipped",
            detail: "No channel position could be set.",
          };
        }
        await guild.channels.setPositions(entries);
        return {
          status: "applied",
          detail: `Set ${entries.length} channel position${entries.length === 1 ? "" : "s"}.`,
        };
      }
      case "channel.delete": {
        const channel = resolvableChannel(guild, operation.targetId);
        if (!channel) {
          return {
            status: "skipped",
            detail: "The live channel no longer exists.",
          };
        }
        await channel.delete(`${RestoreReason}: not in the backup`);
        return { status: "applied", detail: "Deleted channel." };
      }
      case "role.delete": {
        const role = guild.roles.cache.get(operation.targetId);
        if (!role || role.managed) {
          return {
            status: "skipped",
            detail: "The live role no longer exists or is managed.",
          };
        }
        if (!botIsOwner && role.position >= botHighest) {
          return {
            status: "failed",
            detail: "The role is above my highest role.",
            fatal: true,
          };
        }
        await role.delete(`${RestoreReason}: not in the backup`);
        return { status: "applied", detail: "Deleted role." };
      }
    }
  };

  const failureOf = (error: unknown): ApplyOutcome => {
    warn(services, "backup restore operation failed", {
      guildId: guild.id,
      error: errorMessage(error),
    });
    const kind = classifyError(error);
    if (kind === "skipped") {
      return {
        status: "skipped",
        detail: `Discord rejected this resource: ${errorMessage(error)}`,
      };
    }
    return {
      status: "failed",
      detail: errorMessage(error),
      fatal: kind === "fatal",
    };
  };

  const applyWithRetry = async (
    operation: RestoreOperation,
  ): Promise<ApplyOutcome> => {
    try {
      return await applyOnce(operation);
    } catch (error) {
      if (isRateLimitedError(error)) {
        backoffMs = RateLimitRetryDelayMs;
        await sleep(RateLimitRetryDelayMs);
        try {
          return await applyOnce(operation);
        } catch (retryError) {
          return failureOf(retryError);
        }
      }
      return failureOf(error);
    }
  };

  for (let index = 0; index < plan.operations.length; index += batchSize) {
    if (aborted) break;
    const batch = plan.operations.slice(index, index + batchSize);
    let stage: RestoreStage = batch[0]?.stage ?? "roles";
    for (const operation of batch) {
      if (aborted) break;
      stage = operation.stage;
      const outcome = await applyWithRetry(operation);
      results.push({
        kind: operation.kind,
        name: operationName(operation),
        status: outcome.status,
        detail: outcome.detail,
      });
      if (outcome.status === "failed" && outcome.fatal) {
        aborted = true;
        abortReason = outcome.detail;
        break;
      }
    }

    const applied = results.filter(
      (result) => result.status === "applied",
    ).length;
    const issues = results.length - applied;
    await options.onProgress?.({
      stage,
      completed: results.length,
      total,
      applied,
      issues,
    });

    const remaining = plan.operations.slice(results.length);
    if (aborted) {
      for (const operation of remaining) {
        results.push({
          kind: operation.kind,
          name: operationName(operation),
          status: "skipped",
          detail: "Not attempted because the restore stopped.",
        });
      }
      break;
    }
    if (index + batchSize < plan.operations.length) {
      await sleep(batchDelayMs + backoffMs);
      backoffMs = 0;
    }
  }

  return { results, aborted, abortReason, warnings };
}

export interface RestoreSummary {
  readonly rolesCreated: number;
  readonly rolesUpdated: number;
  readonly rolesDeleted: number;
  readonly channelsCreated: number;
  readonly channelsUpdated: number;
  readonly channelsDeleted: number;
  readonly applied: number;
  readonly failed: readonly RestoreOperationResult[];
  readonly skipped: readonly RestoreOperationResult[];
}

export function summarizeRestoreResults(
  results: readonly RestoreOperationResult[],
): RestoreSummary {
  let rolesCreated = 0;
  let rolesUpdated = 0;
  let rolesDeleted = 0;
  let channelsCreated = 0;
  let channelsUpdated = 0;
  let channelsDeleted = 0;
  let applied = 0;
  const failed: RestoreOperationResult[] = [];
  const skipped: RestoreOperationResult[] = [];
  for (const result of results) {
    if (result.status === "applied") {
      applied += 1;
      if (result.kind === "role.create") rolesCreated += 1;
      if (result.kind === "role.update") rolesUpdated += 1;
      if (result.kind === "role.delete") rolesDeleted += 1;
      if (result.kind === "channel.create") channelsCreated += 1;
      if (result.kind === "channel.update") channelsUpdated += 1;
      if (result.kind === "channel.delete") channelsDeleted += 1;
    }
    if (result.status === "failed") failed.push(result);
    if (result.status === "skipped") skipped.push(result);
  }
  return {
    rolesCreated,
    rolesUpdated,
    rolesDeleted,
    channelsCreated,
    channelsUpdated,
    channelsDeleted,
    applied,
    failed,
    skipped,
  };
}

/** Maps the outcome onto the dashboard's `BackupRestoreResult` shape. */
export function toRestoreResult(outcome: RestoreOutcome): {
  rolesCreated: number;
  rolesUpdated: number;
  channelsCreated: number;
  channelsUpdated: number;
  warnings: string[];
  aborted?: boolean;
} {
  const summary = summarizeRestoreResults(outcome.results);
  return {
    rolesCreated: summary.rolesCreated,
    rolesUpdated: summary.rolesUpdated,
    channelsCreated: summary.channelsCreated,
    channelsUpdated: summary.channelsUpdated,
    warnings: [
      ...new Set([
        ...outcome.warnings,
        ...summary.failed.map((entry) => `${entry.name}: ${entry.detail}`),
        ...summary.skipped.map((entry) => `${entry.name}: ${entry.detail}`),
      ]),
    ],
    ...(outcome.aborted ? { aborted: true } : {}),
  };
}
