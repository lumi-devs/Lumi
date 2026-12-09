import { errorMessage } from "@lumi/module-kit";
import {
  ChannelType,
  type Guild,
  type GuildChannelEditOptions,
  type GuildChannelTypes,
  type NonThreadGuildBasedChannel,
  OverwriteType,
  PermissionFlagsBits,
  type Role,
} from "discord.js";
import { botMember } from "../roles.js";
import {
  channelFieldChanges,
  findChannel,
  findRole,
  isEveryoneRole,
  mapForumTags,
  orderedChannels,
  permissionOverwriteData,
  resolvedRoleOverwrites,
  roleFieldChanges,
} from "./diff.js";
import type {
  BackupChannel,
  BackupForumTag,
  BackupRole,
  GuildBackupData,
  RestoreResult,
} from "./types.js";

interface RestoreServices {
  observability?: {
    logger?: {
      warn?: (message: string, meta?: unknown) => void;
      info?: (message: string, meta?: unknown) => void;
    };
  };
}

function loggerOf(services: RestoreServices) {
  return services.observability?.logger;
}

function warn(services: RestoreServices, message: string, meta: unknown): void {
  loggerOf(services)?.warn?.(message, meta);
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
    reason: "Security restore",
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
    reason: "Security restore",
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

function forumTagData(
  tags: readonly BackupForumTag[] | undefined,
  existingTags: readonly BackupForumTag[] | undefined,
) {
  if (tags === undefined) return undefined;
  const existingByName = new Map(
    (existingTags ?? []).map((tag) => [tag.name, tag] as const),
  );
  return tags.map((tag) => {
    const existing = existingByName.get(tag.name);
    return {
      ...(existing?.id ? { id: existing.id } : {}),
      name: tag.name,
      moderated: tag.moderated,
      emoji: tag.emoji ? { id: tag.emoji.id, name: tag.emoji.name } : undefined,
    };
  });
}

function channelEditData(
  guild: Guild,
  channel: BackupChannel,
  channelMap: ReadonlyMap<string, string>,
  existing?: NonThreadGuildBasedChannel,
): GuildChannelEditOptions {
  const data: GuildChannelEditOptions = {
    name: channel.name,
    reason: "Security restore",
  };
  if (channel.type !== ChannelType.GuildCategory) {
    const parent = channel.parentId
      ? (channelMap.get(channel.parentId) ?? null)
      : null;
    data.parent = parent;
  }
  if (isTextChannelType(channel.type)) {
    data.topic = channel.topic ?? undefined;
    data.nsfw = channel.nsfw;
    data.rateLimitPerUser = channel.rateLimitPerUser;
  }
  if (isVoiceChannelType(channel.type)) {
    data.bitrate =
      channel.bitrate !== null && channel.bitrate !== undefined
        ? Math.min(channel.bitrate, guild.maximumBitrate ?? 96000)
        : undefined;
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
    data.availableTags = forumTagData(
      channel.availableTags,
      existing && "availableTags" in existing
        ? mapForumTags(existing.availableTags)
        : undefined,
    );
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

function channelCreateData(
  guild: Guild,
  channel: BackupChannel,
  roleMap: ReadonlyMap<string, string>,
  channelMap: ReadonlyMap<string, string>,
) {
  const data = channelEditData(guild, channel, channelMap);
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
    permissionOverwrites: permissionOverwriteData(
      resolvedRoleOverwrites(
        channel.permissionOverwrites,
        guild,
        roleMap,
        undefined,
        channel.name,
      ),
    ),
    reason: "Security restore",
  };
}

export async function restoreBackup(
  services: RestoreServices,
  guild: Guild,
  data: GuildBackupData,
): Promise<RestoreResult> {
  const warnings: string[] = [];
  const bot = await botMember(guild);
  if (!bot) {
    return {
      rolesCreated: 0,
      rolesUpdated: 0,
      channelsCreated: 0,
      channelsUpdated: 0,
      warnings: ["Could not resolve the bot member for this server."],
      aborted: true,
    };
  }

  if (
    data.roles.length > 0 &&
    !bot.permissions.has(PermissionFlagsBits.ManageRoles)
  ) {
    warnings.push("The bot is missing the Manage Roles permission.");
  }
  if (
    data.channels.length > 0 &&
    !bot.permissions.has(PermissionFlagsBits.ManageChannels)
  ) {
    warnings.push("The bot is missing the Manage Channels permission.");
  }
  if (warnings.length > 0) {
    warn(services, "security restore preflight failed", {
      guildId: guild.id,
      warnings,
    });
    return {
      rolesCreated: 0,
      rolesUpdated: 0,
      channelsCreated: 0,
      channelsUpdated: 0,
      warnings,
      aborted: true,
    };
  }

  const roleMap = new Map<string, string>();
  let rolesCreated = 0;
  let rolesUpdated = 0;

  for (const role of [...data.roles].sort((a, b) => a.position - b.position)) {
    if (isEveryoneRole(guild, role)) {
      roleMap.set(role.id, guild.id);
      const fields = roleFieldChanges(guild, role, guild.roles.everyone);
      if (fields.length > 0) {
        try {
          await guild.roles.everyone.edit({
            permissions: BigInt(role.permissions),
            reason: "Security restore",
          });
          rolesUpdated += 1;
        } catch (error) {
          warnings.push(`Could not update @everyone permissions.`);
          warn(services, "security restore @everyone failed", {
            guildId: guild.id,
            error: errorMessage(error),
          });
        }
      }
      continue;
    }

    const existing = findRole(guild, role);
    if (existing?.managed) {
      warnings.push(`Role "${role.name}" is managed and cannot be restored.`);
      continue;
    }

    if (existing) {
      roleMap.set(role.id, existing.id);
      const fields = roleFieldChanges(guild, role, existing);
      if (fields.length === 0) continue;
      if (
        bot.id !== guild.ownerId &&
        existing.position >= bot.roles.highest.position
      ) {
        warnings.push(`Skipped role "${role.name}" above the bot.`);
        continue;
      }
      try {
        await existing.edit(roleEditData(role));
        rolesUpdated += 1;
      } catch (error) {
        warnings.push(`Could not update role "${role.name}".`);
        warn(services, "security restore role failed", {
          guildId: guild.id,
          role: role.name,
          error: errorMessage(error),
        });
      }
      continue;
    }

    try {
      const created = await guild.roles.create(roleCreateData(role));
      roleMap.set(role.id, created.id);
      rolesCreated += 1;
    } catch (error) {
      warnings.push(`Could not create role "${role.name}".`);
      warn(services, "security restore role failed", {
        guildId: guild.id,
        role: role.name,
        error: errorMessage(error),
      });
    }
  }

  const botHighest = bot.roles.highest.position;
  const rolePositions: Array<{ role: string; position: number }> = [];
  for (const role of data.roles) {
    if (isEveryoneRole(guild, role)) continue;
    const actual = roleMap.get(role.id);
    if (!actual) continue;
    const existingRole = guild.roles.cache.get(actual);
    if (
      role.position >= botHighest ||
      (bot.id !== guild.ownerId &&
        existingRole &&
        existingRole.position >= botHighest)
    ) {
      warnings.push(`Skipped position for role "${role.name}" above the bot.`);
      continue;
    }
    if (existingRole && existingRole.position === role.position) continue;
    rolePositions.push({ role: actual, position: role.position });
  }
  if (rolePositions.length > 0) {
    try {
      await guild.roles.setPositions(rolePositions);
    } catch (error) {
      warnings.push("Could not restore role positions.");
      warn(services, "security restore role positions failed", {
        guildId: guild.id,
        error: errorMessage(error),
      });
    }
  }

  const channelMap = new Map<string, string>();
  let channelsCreated = 0;
  let channelsUpdated = 0;

  for (const channel of orderedChannels(data.channels)) {
    const existing = findChannel(guild, channel);
    if (existing) {
      channelMap.set(channel.id, existing.id);
      const fields = channelFieldChanges(
        guild,
        channel,
        existing,
        roleMap,
        channelMap,
        warnings,
      );
      if (fields.length === 0) continue;

      if (fields.includes("type")) {
        warnings.push(
          `Channel "${channel.name}" changed type and cannot be updated in place.`,
        );
        continue;
      }

      try {
        const shouldLockPermissions =
          fields.includes("permissions") && channel.permissionsLocked === true;
        await existing.edit({
          ...channelEditData(guild, channel, channelMap, existing),
          ...(fields.includes("permissions") && !shouldLockPermissions
            ? {
                permissionOverwrites: [
                  ...permissionOverwriteData(
                    resolvedRoleOverwrites(
                      channel.permissionOverwrites,
                      guild,
                      roleMap,
                      warnings,
                      channel.name,
                    ),
                  ),
                  ...[...existing.permissionOverwrites.cache.values()]
                    .filter(
                      (overwrite) => overwrite.type === OverwriteType.Member,
                    )
                    .map((overwrite) => ({
                      id: overwrite.id,
                      type: OverwriteType.Member,
                      allow: overwrite.allow.bitfield,
                      deny: overwrite.deny.bitfield,
                    })),
                ],
              }
            : {}),
        });
        if (shouldLockPermissions && "lockPermissions" in existing) {
          await existing.lockPermissions();
        }
        channelsUpdated += 1;
      } catch (error) {
        warnings.push(`Could not update channel "${channel.name}".`);
        warn(services, "security restore channel failed", {
          guildId: guild.id,
          channel: channel.name,
          error: errorMessage(error),
        });
      }
      continue;
    }

    try {
      const created = await guild.channels.create(
        channelCreateData(guild, channel, roleMap, channelMap),
      );
      channelMap.set(channel.id, created.id);
      channelsCreated += 1;
    } catch (error) {
      warnings.push(`Could not create channel "${channel.name}".`);
      warn(services, "security restore channel failed", {
        guildId: guild.id,
        channel: channel.name,
        error: errorMessage(error),
      });
    }
  }

  const channelPositions: Array<{ channel: string; position: number }> = [];
  for (const channel of orderedChannels(data.channels)) {
    const actual = channelMap.get(channel.id);
    if (!actual) continue;
    const existingChannel = guild.channels.cache.get(actual);
    if (
      existingChannel &&
      "position" in existingChannel &&
      existingChannel.position === channel.position
    ) {
      continue;
    }
    channelPositions.push({ channel: actual, position: channel.position });
  }
  if (channelPositions.length > 0) {
    try {
      await guild.channels.setPositions(channelPositions);
    } catch (error) {
      warnings.push("Could not restore channel positions.");
      warn(services, "security restore channel positions failed", {
        guildId: guild.id,
        error: errorMessage(error),
      });
    }
  }

  return {
    rolesCreated,
    rolesUpdated,
    channelsCreated,
    channelsUpdated,
    warnings: [...new Set(warnings)],
  };
}
