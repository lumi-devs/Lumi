import type { ModuleServices } from "@lumi/module-kit";
import { z } from "zod";

export const LoggingConfigKey = "logs";

const ChannelSchema = z.string().nullable().default(null);
const ToggleSchema = z.boolean().default(true);

export const LoggingConfigSchema = z.object({
  membersLogChannel: ChannelSchema,
  messageLogChannel: ChannelSchema,
  editLogChannel: ChannelSchema,
  deleteLogChannel: ChannelSchema,
  rolesLogChannel: ChannelSchema,
  channelsLogChannel: ChannelSchema,
  voiceLogChannel: ChannelSchema,
  serverLogChannel: ChannelSchema,
  moderationLogChannel: ChannelSchema,

  logMemberJoins: ToggleSchema,
  logMemberLeaves: ToggleSchema,
  logMemberNicknames: ToggleSchema,
  logMemberRoles: ToggleSchema,
  logMemberTimeouts: ToggleSchema,
  logMemberProfiles: ToggleSchema,

  logMessageCreates: ToggleSchema,
  logMessageEdits: ToggleSchema,
  logMessageDeletes: ToggleSchema,
  logMessageBulkDeletes: ToggleSchema,

  logRoleChanges: ToggleSchema,
  logChannelChanges: ToggleSchema,
  logThreadChanges: ToggleSchema,

  logVoiceJoins: ToggleSchema,
  logVoiceLeaves: ToggleSchema,
  logVoiceMoves: ToggleSchema,
  logVoiceStates: ToggleSchema,

  logServerChanges: ToggleSchema,
  logModerationActions: ToggleSchema,

  ignoredChannels: z.array(z.string()).default([]),
});

export type LoggingConfig = z.infer<typeof LoggingConfigSchema>;

export const defaultLoggingConfig: LoggingConfig = LoggingConfigSchema.parse({});

export type LogCategory =
  | "members"
  | "messages"
  | "roles"
  | "channels"
  | "voice"
  | "server"
  | "moderation";

export type LogEvent =
  | "memberJoin"
  | "memberLeave"
  | "memberNickname"
  | "memberRoles"
  | "memberTimeout"
  | "memberProfile"
  | "messageCreate"
  | "messageEdit"
  | "messageDelete"
  | "messageBulkDelete"
  | "roleChange"
  | "channelChange"
  | "threadChange"
  | "voiceJoin"
  | "voiceLeave"
  | "voiceMove"
  | "voiceState"
  | "serverChange"
  | "moderationBan"
  | "moderationUnban";

type BooleanConfigKey = {
  [Key in keyof LoggingConfig]: LoggingConfig[Key] extends boolean
    ? Key
    : never;
}[keyof LoggingConfig];

const EventCategories: Record<LogEvent, LogCategory> = {
  memberJoin: "members",
  memberLeave: "members",
  memberNickname: "members",
  memberRoles: "members",
  memberTimeout: "members",
  memberProfile: "members",
  messageCreate: "messages",
  messageEdit: "messages",
  messageDelete: "messages",
  messageBulkDelete: "messages",
  roleChange: "roles",
  channelChange: "channels",
  threadChange: "channels",
  voiceJoin: "voice",
  voiceLeave: "voice",
  voiceMove: "voice",
  voiceState: "voice",
  serverChange: "server",
  moderationBan: "moderation",
  moderationUnban: "moderation",
};

const EventToggles: Record<LogEvent, BooleanConfigKey> = {
  memberJoin: "logMemberJoins",
  memberLeave: "logMemberLeaves",
  memberNickname: "logMemberNicknames",
  memberRoles: "logMemberRoles",
  memberTimeout: "logMemberTimeouts",
  memberProfile: "logMemberProfiles",
  messageCreate: "logMessageCreates",
  messageEdit: "logMessageEdits",
  messageDelete: "logMessageDeletes",
  messageBulkDelete: "logMessageBulkDeletes",
  roleChange: "logRoleChanges",
  channelChange: "logChannelChanges",
  threadChange: "logThreadChanges",
  voiceJoin: "logVoiceJoins",
  voiceLeave: "logVoiceLeaves",
  voiceMove: "logVoiceMoves",
  voiceState: "logVoiceStates",
  serverChange: "logServerChanges",
  moderationBan: "logModerationActions",
  moderationUnban: "logModerationActions",
};

function channelForCategory(
  config: LoggingConfig,
  category: LogCategory,
): string | null {
  switch (category) {
    case "members":
      return config.membersLogChannel || null;
    case "messages":
      return config.messageLogChannel || null;
    case "roles":
      return config.rolesLogChannel || null;
    case "channels":
      return config.channelsLogChannel || null;
    case "voice":
      return config.voiceLogChannel || null;
    case "server":
      return config.serverLogChannel || null;
    case "moderation":
      return config.moderationLogChannel || null;
  }
}

function channelForEvent(
  config: LoggingConfig,
  event: LogEvent,
): string | null {
  switch (event) {
    case "messageCreate":
      return config.messageLogChannel || null;
    case "messageEdit":
      return config.editLogChannel || config.messageLogChannel || null;
    case "messageDelete":
    case "messageBulkDelete":
      return config.deleteLogChannel || config.messageLogChannel || null;
    default:
      return channelForCategory(config, EventCategories[event]);
  }
}

/**
 * Resolves the destination channel for an event. A null result means the event
 * is either toggled off or has no configured channel.
 */
export function resolveLogChannel(
  config: LoggingConfig,
  event: LogEvent,
): string | null {
  if (!config[EventToggles[event]]) return null;
  return channelForEvent(config, event);
}

export function isIgnoredChannel(
  config: LoggingConfig,
  channelId: string | null | undefined,
): boolean {
  return Boolean(channelId && config.ignoredChannels.includes(channelId));
}

export interface LogRoute {
  readonly channelId: string;
  readonly config: LoggingConfig;
}

export async function resolveEventRoute(
  services: ModuleServices,
  guildId: string,
  event: LogEvent,
): Promise<LogRoute | null> {
  if (!services.modules.isEnabled(guildId, "logs")) return null;
  const config = await getLoggingConfig(services, guildId);
  const channelId = resolveLogChannel(config, event);
  return channelId ? { channelId, config } : null;
}

export const isLoggingEnabled = (
  services: ModuleServices,
  guildId: string,
): boolean => services.modules.isEnabled(guildId, "logs");

/**
 * Reads and validates the guild's logging configuration.
 */
export async function getLoggingConfig(
  services: ModuleServices,
  guildId: string,
): Promise<LoggingConfig> {
  let stored: unknown;
  try {
    stored = await services.moduleConfig.read(guildId, LoggingConfigKey);
  } catch (error) {
    services.observability?.logger?.warn?.("[logging] config read failed", {
      guildId,
      error,
    });
    return defaultLoggingConfig;
  }

  const parsed = LoggingConfigSchema.safeParse(stored ?? {});
  if (parsed.success) {
    return parsed.data;
  }

  services.observability?.logger?.warn?.(
    "[logging] invalid configuration, using defaults",
    { guildId, issues: parsed.error.issues },
  );
  return defaultLoggingConfig;
}
