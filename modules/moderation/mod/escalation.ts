import type { ModuleServices } from "@lumi/module-kit";
import { errorMessage } from "@lumi/module-kit";
import type { Guild, GuildMember } from "discord.js";
import type { ModerationConfig, WarnThreshold } from "./config.js";
import {
  applyQuarantine,
  caseNotRecordedNote,
  recordCase,
} from "./helpers.js";
import { recordTimeoutCase } from "./timeouts.js";

export interface EscalationInput {
  readonly services: ModuleServices;
  readonly guild: Guild;
  readonly member: GuildMember;
  readonly threshold: WarnThreshold;
  readonly warnCount: number;
  readonly config: ModerationConfig;
  readonly botId: string;
  readonly caseLink: { channelId?: string; messageId?: string };
}

export async function applyWarnEscalation(
  input: EscalationInput,
): Promise<string> {
  const { threshold } = input;

  switch (threshold.action) {
    case "quarantine":
      return applyQuarantineEscalation(input);
    case "timeout":
      return applyTimeoutEscalation(input);
    case "kick":
      return applyKickEscalation(input);
    case "ban":
      return applyBanEscalation(input);
    default: {
      const unmatched: never = threshold.action;
      return `no action matched: ${String(unmatched)}`;
    }
  }
}

function escalationReason(warnCount: number): string {
  return `Automatic action after ${warnCount} warnings`;
}

async function applyQuarantineEscalation(
  input: EscalationInput,
): Promise<string> {
  const { services, guild, member, config, warnCount, botId, caseLink } = input;
  const roleId = config.quarantineRoleId;
  if (!roleId) {
    return "quarantine skipped - set the Quarantine Role in /lumi → Moderation";
  }
  const role =
    guild.roles.cache.get(roleId) ??
    (await guild.roles.fetch(roleId).catch(() => null));
  if (!role) {
    return "quarantine skipped - the configured Quarantine Role no longer exists";
  }
  if (!member.manageable) {
    return "quarantine failed - my role is too low";
  }
  const result = await applyQuarantine({
    services,
    guild,
    member,
    quarantineRole: role,
    reason: escalationReason(warnCount),
    moderatorId: botId,
    caseLink,
    metadata: { automatic: true, warnCount },
  });
  if (!result.ok) {
    return "quarantine skipped - user is already quarantined";
  }
  return result.caseRecorded
    ? "quarantine"
    : `quarantine — action succeeded, case not recorded (${result.caseError})`;
}

async function applyTimeoutEscalation(
  input: EscalationInput,
): Promise<string> {
  const { services, guild, member, threshold, warnCount, botId, caseLink } =
    input;
  if (!member.moderatable) return "timeout failed - my role is too low";
  const durationMinutes = threshold.duration ?? 60;
  await member.timeout(
    durationMinutes * 60 * 1000,
    escalationReason(warnCount),
  );
  const recorded = await recordTimeoutCase(services, {
    guildId: guild.id,
    targetId: member.id,
    moderatorId: botId,
    reason: escalationReason(warnCount),
    durationMinutes,
    ...(caseLink.channelId ? { channelId: caseLink.channelId } : {}),
    ...(caseLink.messageId ? { messageId: caseLink.messageId } : {}),
    metadata: { automatic: true, warnCount },
  });
  return `timeout${caseNotRecordedNote(recorded)}`;
}

async function applyKickEscalation(input: EscalationInput): Promise<string> {
  const { services, guild, member, warnCount, botId, caseLink } = input;
  if (!member.kickable) return "kick failed - my role is too low";
  await member.kick(escalationReason(warnCount));
  const recorded = await recordCase(services, {
    guildId: guild.id,
    action: "kick",
    targetId: member.id,
    moderatorId: botId,
    reason: escalationReason(warnCount),
    ...caseLink,
    metadata: { automatic: true, warnCount },
  });
  return `kick${caseNotRecordedNote(recorded)}`;
}

async function applyBanEscalation(input: EscalationInput): Promise<string> {
  const { services, guild, member, warnCount, botId, caseLink } = input;
  if (!member.bannable) return "ban failed - my role is too low";
  await guild.members.ban(member, { reason: escalationReason(warnCount) });
  const recorded = await recordCase(services, {
    guildId: guild.id,
    action: "ban",
    targetId: member.id,
    moderatorId: botId,
    reason: escalationReason(warnCount),
    ...caseLink,
    metadata: { automatic: true, warnCount },
  });
  return `ban${caseNotRecordedNote(recorded)}`;
}

export function escalationFailure(error: unknown): string {
  return `failed: ${errorMessage(error)}`;
}
