import { recordAudit } from "./audit.js";
import {
  type DiscordChannel,
  fetchGuildChannels,
  fetchLoggingConfig,
  type LoggingChannelKey,
  type LoggingConfigView,
  type LoggingToggleKey,
  saveLoggingConfig,
} from "./rpc.js";
import type { DomainResult } from "./validation.js";

/** Text and announcement channels are valid audit-log destinations. */
const LogDestinationTypes = [0, 5] as const;

export interface LoggingChannelField {
  key: LoggingChannelKey;
  label: string;
  hint?: string;
}

export const LoggingChannelFields: readonly LoggingChannelField[] = [
  { key: "membersLogChannel", label: "Members" },
  { key: "messageLogChannel", label: "Messages", hint: "Creates." },
  { key: "editLogChannel", label: "Message edits", hint: "Falls back to messages." },
  {
    key: "deleteLogChannel",
    label: "Message deletes",
    hint: "Falls back to messages.",
  },
  { key: "rolesLogChannel", label: "Roles" },
  { key: "channelsLogChannel", label: "Channels and threads" },
  { key: "voiceLogChannel", label: "Voice" },
  { key: "serverLogChannel", label: "Server" },
  { key: "moderationLogChannel", label: "Moderation" },
];

export interface LoggingToggleField {
  key: LoggingToggleKey;
  label: string;
  group: string;
}

export const LoggingToggleFields: readonly LoggingToggleField[] = [
  { key: "logMemberJoins", label: "Member joins", group: "Members" },
  { key: "logMemberLeaves", label: "Member leaves", group: "Members" },
  { key: "logMemberNicknames", label: "Nickname changes", group: "Members" },
  { key: "logMemberRoles", label: "Member role changes", group: "Members" },
  { key: "logMemberTimeouts", label: "Timeouts", group: "Members" },
  { key: "logMemberProfiles", label: "Username and avatar changes", group: "Members" },
  { key: "logMessageCreates", label: "New messages", group: "Messages" },
  { key: "logMessageEdits", label: "Edited messages", group: "Messages" },
  { key: "logMessageDeletes", label: "Deleted messages", group: "Messages" },
  { key: "logMessageBulkDeletes", label: "Bulk deletes", group: "Messages" },
  { key: "logRoleChanges", label: "Role changes", group: "Roles and channels" },
  { key: "logChannelChanges", label: "Channel changes", group: "Roles and channels" },
  { key: "logThreadChanges", label: "Thread changes", group: "Roles and channels" },
  { key: "logVoiceJoins", label: "Voice joins", group: "Voice" },
  { key: "logVoiceLeaves", label: "Voice leaves", group: "Voice" },
  { key: "logVoiceMoves", label: "Voice moves", group: "Voice" },
  { key: "logVoiceStates", label: "Mute and deafen changes", group: "Voice" },
  { key: "logServerChanges", label: "Server changes", group: "Server" },
  {
    key: "logModerationActions",
    label: "Bans and unbans",
    group: "Moderation",
  },
];

export interface LoggingDestination {
  id: string;
  name: string;
}

/** Log destinations limited to channels the bot can post in. */
export function logDestinations(
  channels: readonly DiscordChannel[],
): LoggingDestination[] {
  return channels
    .filter((channel) =>
      (LogDestinationTypes as readonly number[]).includes(channel.type),
    )
    .map((channel) => ({ id: channel.id, name: channel.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export interface LoggingPageData {
  config: LoggingConfigView | null;
  configError: string | null;
  destinations: LoggingDestination[];
  channelsAvailable: boolean;
  channelFields: readonly LoggingChannelField[];
  toggleGroups: ReadonlyArray<{
    name: string;
    toggles: readonly LoggingToggleField[];
  }>;
}

/** Groups the toggle metadata in the order the schema lists them. */
function toggleGroups(): Array<{
  name: string;
  toggles: LoggingToggleField[];
}> {
  const groups = new Map<string, LoggingToggleField[]>();
  for (const field of LoggingToggleFields) {
    const list = groups.get(field.group) ?? [];
    list.push(field);
    groups.set(field.group, list);
  }
  return Array.from(groups, ([name, toggles]) => ({ name, toggles }));
}

export async function loadLoggingPage(
  guildId: string,
  actorId: string,
): Promise<LoggingPageData> {
  const [config, channels] = await Promise.all([
    fetchLoggingConfig(guildId, actorId),
    fetchGuildChannels(guildId).then(
      (rows) => rows,
      () => null,
    ),
  ]);

  return {
    config: config.ok ? config.data.config : null,
    configError: config.ok ? null : config.error,
    destinations: channels ? logDestinations(channels) : [],
    channelsAvailable: channels !== null,
    channelFields: LoggingChannelFields,
    toggleGroups: toggleGroups(),
  };
}

/** Reads the logging form into the config shape the bot validates. */
export function parseLoggingForm(form: FormData): Partial<LoggingConfigView> {
  const patch: Record<string, unknown> = {};
  for (const field of LoggingChannelFields) {
    const value = form.get(field.key);
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    patch[field.key] = trimmed === "" ? null : trimmed;
  }
  for (const field of LoggingToggleFields) {
    patch[field.key] = form.get(field.key) === "on";
  }
  patch.ignoredChannels = form
    .getAll("ignoredChannels")
    .filter((value): value is string => typeof value === "string")
    .map((value) => value.trim())
    .filter(Boolean);
  return patch as Partial<LoggingConfigView>;
}

const LoggingErrorMessages: Record<string, string> = {
  forbidden: "You need Manage Server or the admin permit to edit logging.",
  invalid_body: "The form was incomplete. Reload the page and retry.",
  "not found":
    "The Logging module is off in this server, so the config route is unavailable.",
  channel_not_found:
    "Pick channels that belong to this server. Nothing was saved.",
};

/** Maps a bot rejection to a form error the operator can act on. */
function loggingFailure(error: string): DomainResult {
  const known = LoggingErrorMessages[error];
  if (known) return { ok: false, status: 400, error: known };
  if (error.startsWith("channel_not_found:")) {
    return {
      ok: false,
      status: 400,
      error: `\`${error.slice("channel_not_found:".length).trim()}\` is not a channel in this server.`,
    };
  }
  if (error.startsWith("invalid_channel:")) {
    return {
      ok: false,
      status: 400,
      error: `Choose a channel for ${error.slice("invalid_channel:".length).trim()}, or none.`,
    };
  }
  if (error.startsWith("invalid_toggle:")) {
    return {
      ok: false,
      status: 400,
      error: `Reload the page; the toggle ${error.slice("invalid_toggle:".length).trim()} was not submitted correctly.`,
    };
  }
  if (error.startsWith("unknown_field:")) {
    return {
      ok: false,
      status: 400,
      error: "The form contained a field this build does not know. Reload and retry.",
    };
  }
  if (error === "invalid_ignored_channels") {
    return {
      ok: false,
      status: 400,
      error: "Ignored channels must be at most 100 channel IDs from this server.",
    };
  }
  if (error.includes(":")) {
    return { ok: false, status: 400, error: `The bot rejected it: ${error}` };
  }
  return { ok: false, status: 502, error: `The bot rejected it: ${error}` };
}

export async function saveLoggingForm(
  guildId: string,
  userId: string,
  patch: Partial<LoggingConfigView>,
): Promise<DomainResult> {
  const result = await saveLoggingConfig(guildId, userId, patch);
  if (!result.ok) return loggingFailure(result.error);

  await recordAudit({
    guildId,
    userId,
    action: "dashboard.logging.config.update",
    targetType: "logging_config",
    changes: patch,
  });
  return { ok: true, success: "Logging configuration saved." };
}
