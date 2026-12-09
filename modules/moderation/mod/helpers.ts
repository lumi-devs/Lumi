import type {
  ModlogCaseRecord,
  ModlogCreateCaseInput,
  ModuleServices,
} from "@lumi/module-kit";
import { errorMessage, isSnowflake } from "@lumi/module-kit";
import {
  type CardReply,
  makeErrorCard,
  makeSuccessCard,
  makeWarningCard,
} from "@lumi/ui";
import type {
  APIInteractionDataResolvedChannel,
  Channel,
  ChatInputCommandInteraction,
  Guild,
  GuildBasedChannel,
  GuildChannel,
  GuildMember,
  GuildTextBasedChannel,
  Role,
  User,
} from "discord.js";
import { replyError } from "../../shared/replies.js";
import { botMember } from "../../shared/roles.js";
import { getModerationConfig, type ModerationConfig } from "./config.js";
import { rememberReason } from "./reasons.js";
import {
  reconcileActionForCaseType,
  rememberReconcilableCase,
} from "./reconciliation.js";

export type ModerationTextChannel = GuildTextBasedChannel & {
  permissionOverwrites: GuildChannel["permissionOverwrites"];
};

export function isTextGuildChannel(
  channel:
    | Channel
    | GuildBasedChannel
    | APIInteractionDataResolvedChannel
    | null
    | undefined,
): channel is ModerationTextChannel {
  return Boolean(
    channel &&
    "isTextBased" in channel &&
    channel.isTextBased() &&
    "permissionOverwrites" in channel &&
    !channel.isThread(),
  );
}

const UserMentionPattern = /<@!?(\d{17,20})>/g;

export function parseUserIds(raw: string): string[] {
  const ids = new Set<string>();
  for (const match of raw.matchAll(UserMentionPattern)) {
    const id = match[1];
    if (id) ids.add(id);
  }
  for (const token of raw.split(/[\s,]+/)) {
    if (isSnowflake(token)) ids.add(token);
  }
  return [...ids];
}

export async function getTargets(
  interaction: ChatInputCommandInteraction,
  maxTargets: number,
): Promise<User[]> {
  const single = interaction.options.getUser("user");
  const extra = interaction.options.getString("users");
  const ids = new Set(extra ? parseUserIds(extra) : []);
  if (single) ids.add(single.id);

  const targetIds = [...ids].slice(0, maxTargets);
  const fetched = await Promise.all(
    targetIds.map((id) => interaction.client.users.fetch(id).catch(() => null)),
  );
  return fetched.filter((user): user is User => user !== null);
}

export function isImmune(
  member: GuildMember | null,
  config: ModerationConfig,
): boolean {
  return Boolean(
    member &&
    config.immuneRoleIds.some((roleId) => member.roles.cache.has(roleId)),
  );
}

export interface RankedActor {
  readonly id: string;
  readonly highestRolePosition: number;
}

export interface RankedTarget {
  readonly id: string;
  readonly highestRolePosition: number;
}

export function canActOnRanks(
  actor: RankedActor,
  target: RankedTarget,
  guildOwnerId: string,
): boolean {
  if (target.id === guildOwnerId) return false;
  if (actor.id === guildOwnerId) return true;
  return actor.highestRolePosition > target.highestRolePosition;
}

export function canActOn(actor: GuildMember, target: GuildMember): boolean {
  return canActOnRanks(
    {
      id: actor.id,
      highestRolePosition: actor.roles.highest.position,
    },
    {
      id: target.id,
      highestRolePosition: target.roles.highest.position,
    },
    actor.guild.ownerId,
  );
}

export async function resolveActor(
  interaction: ChatInputCommandInteraction,
): Promise<GuildMember | null> {
  const guild = interaction.guild;
  if (!guild) return null;
  return guild.members.fetch(interaction.user.id).catch(() => null);
}

export function getReason(interaction: ChatInputCommandInteraction): string {
  return (
    interaction.options.getString("reason") ?? "No reason provided"
  ).slice(0, 512);
}

export function getCaseLink(interaction: ChatInputCommandInteraction): {
  channelId?: string;
  messageId?: string;
} {
  const messageOption = interaction.options.data.find(
    (option) => option.name === "message_id",
  );
  const messageValue =
    typeof messageOption?.value === "string" ? messageOption.value : null;
  return {
    channelId: interaction.channelId || undefined,
    messageId:
      messageValue && isSnowflake(messageValue) ? messageValue : undefined,
  };
}

export function getDeleteDays(
  interaction: ChatInputCommandInteraction,
): number {
  const raw = interaction.options.getInteger("delete_days") ?? 0;
  return Math.min(7, Math.max(0, Math.floor(raw)));
}

export function actionCard(
  title: string,
  lines: string[],
  failures: number,
  total: number,
): CardReply {
  const body =
    total > 0
      ? [`**${total - failures} of ${total} succeeded**`, ...lines]
      : lines;
  if (failures === 0) return makeSuccessCard(title, body);
  if (failures >= total) return makeErrorCard(title, body);
  return makeWarningCard(title, body);
}

export type ModerationCaseRecordInput = ModlogCreateCaseInput;

export type CaseRecordResult =
  | { readonly ok: true; readonly record: ModlogCaseRecord }
  | { readonly ok: false; readonly error: string };

export async function recordCase(
  services: ModuleServices,
  input: ModerationCaseRecordInput,
): Promise<CaseRecordResult> {
  const modlog = services.modlog;
  if (!modlog) {
    const error = "modlog service unavailable";
    services.observability.logger.error("[mod] case insert failed", {
      guildId: input.guildId,
      action: input.action,
      targetId: input.targetId,
      error,
    });
    return { ok: false, error };
  }

  let lastError: unknown = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const record = await modlog.createCase(input);
      if (record) {
        if (input.action.toLowerCase() !== "note" && input.reason) {
          await rememberReason(services, input.guildId, input.reason);
        }
        const reconcileAction = reconcileActionForCaseType(record.action);
        if (reconcileAction) {
          const config = await getModerationConfig(
            services,
            input.guildId,
          ).catch(() => null);
          if (config?.reconcileEnabled) {
            await rememberReconcilableCase(services, input.guildId, {
              caseId: record.id,
              caseNumber: record.caseNumber,
              action: reconcileAction,
              targetId: record.targetId,
              moderatorId: record.moderatorId,
              createdAt: new Date(record.createdAt),
            });
          }
        }
        return { ok: true, record };
      }
      lastError = new Error("modlog returned no case");
    } catch (error) {
      lastError = error;
    }
  }
  const message = errorMessage(lastError);
  services.observability.logger.error("[mod] case insert failed", {
    guildId: input.guildId,
    action: input.action,
    targetId: input.targetId,
    error: message,
  });
  return { ok: false, error: message };
}

export function caseNotRecordedNote(result: CaseRecordResult): string {
  return result.ok ? "" : " — action succeeded, case not recorded";
}


export type BotHierarchyCheck =
  "manageable" | "kickable" | "bannable" | "moderatable";

export interface ValidateMemberOptions {
  guild: Guild;
  actor: GuildMember;
  targetId: string;
  botId?: string | null;
  config?: ModerationConfig;
  requireMember: boolean;
  checkImmune?: boolean;
  botCheck?: BotHierarchyCheck;
}

export type ValidateMemberResult =
  | {
      ok: true;
      member: GuildMember | null;
    }
  | {
      ok: false;
      title: string;
      message: string;
      shortReason: string;
    };

/** Validates target self-check, guild membership, actor hierarchy, immunity, and bot hierarchy. */
export async function validateModerationMember(
  options: ValidateMemberOptions,
): Promise<ValidateMemberResult> {
  const {
    guild,
    actor,
    targetId,
    botId,
    config,
    requireMember,
    checkImmune = true,
    botCheck,
  } = options;

  if (botId && targetId === botId) {
    return {
      ok: false,
      title: "Invalid target",
      message: "I cannot moderate myself.",
      shortReason: "cannot target bot",
    };
  }

  const member = await guild.members.fetch(targetId).catch(() => null);
  if (requireMember && !member) {
    return {
      ok: false,
      title: "Not found",
      message: "User not in server",
      shortReason: "not in this server",
    };
  }

  if (member) {
    if (!canActOn(actor, member)) {
      return {
        ok: false,
        title: "Cannot act",
        message: "You cannot moderate a member with an equal or higher role.",
        shortReason: "equal or higher role",
      };
    }
    if (checkImmune && config && isImmune(member, config)) {
      return {
        ok: false,
        title: "Immune",
        message: "This member has an immune role",
        shortReason: "immune role",
      };
    }
    if (botCheck && !member[botCheck]) {
      return {
        ok: false,
        title: "Cannot act",
        message: "That member's highest role is above mine.",
        shortReason: "higher role or bot",
      };
    }
  }

  return { ok: true, member };
}

export interface ResolveTargetOptions {
  target: User;
  config?: ModerationConfig;
  action: string;
  requireMember: boolean;
  checkImmune?: boolean;
  botCheck?: BotHierarchyCheck;
}

export type ResolveTargetResult =
  { ok: true; actor: GuildMember; member: GuildMember | null } | { ok: false };

/** Resolves actor and validates a single moderation target, replying with an error card on failure. */
export async function resolveModerationTarget(
  interaction: ChatInputCommandInteraction,
  options: ResolveTargetOptions,
): Promise<ResolveTargetResult> {
  const guild = interaction.guild!;
  const actor = await resolveActor(interaction);
  if (!actor) {
    await replyError(
      interaction,
      "Cannot verify roles",
      "I could not verify your server roles. Try again.",
    );
    return { ok: false };
  }

  const validation = await validateModerationMember({
    guild,
    actor,
    targetId: options.target.id,
    botId: interaction.client.user?.id,
    config: options.config,
    requireMember: options.requireMember,
    checkImmune: options.checkImmune,
    botCheck: options.botCheck,
  });

  if (!validation.ok) {
    const title =
      validation.title === "Cannot act"
        ? `Cannot ${options.action}`
        : validation.title;
    await replyError(interaction, title, validation.message);
    return { ok: false };
  }

  return { ok: true, actor, member: validation.member };
}

export function quarantineCacheKey(guildId: string, userId: string): string {
  return `lumi:mod:${guildId}:quarantine:${userId}`;
}

export interface RestoreQuarantineRolesOptions {
  guild: Guild;
  member: GuildMember;
  oldRoleIds: readonly string[];
  /** Highest role position the acting moderator may grant. */
  actorPosition: number;
  reason: string;
}

/**
 * Restores the roles captured on a quarantine case, skipping roles above the
 * bot or the acting moderator. Managed and booster roles the member still has
 * are preserved. Returns the ids that were actually restored.
 */
export async function restoreRolesAfterQuarantine(
  options: RestoreQuarantineRolesOptions,
): Promise<string[]> {
  const { guild, member, oldRoleIds, actorPosition, reason } = options;
  const botTop = (await botMember(guild))?.roles.highest.position ?? 0;
  const validRoles = oldRoleIds
    .map((id) => guild.roles.cache.get(id))
    .filter((role): role is Role =>
      Boolean(
        role &&
          !role.managed &&
          role.position < botTop &&
          role.position < actorPosition,
      ),
    )
    .map((role) => role.id);

  const preservedRoles = member.roles.cache
    .filter(
      (role) =>
        role.id !== guild.id &&
        (role.managed ||
          Boolean(role.tags?.premiumSubscriberRole) ||
          role.position >= botTop),
    )
    .map((role) => role.id);

  await member.roles.set([...new Set([...validRoles, ...preservedRoles])], reason);
  return validRoles;
}

export interface ApplyQuarantineOptions {
  services: ModuleServices;
  guild: Guild;
  member: GuildMember;
  quarantineRole: Role;
  reason: string;
  moderatorId: string;
  caseLink?: { channelId?: string; messageId?: string };
  metadata?: Record<string, unknown>;
}

export type ApplyQuarantineResult =
  | { ok: true; oldRoles: string[]; caseRecorded: boolean; caseError?: string }
  | { ok: false; reason: "already_quarantined" };

/** Quarantines a member while preserving managed, booster, and bot-unmanageable roles. */
export async function applyQuarantine(
  options: ApplyQuarantineOptions,
): Promise<ApplyQuarantineResult> {
  const {
    services,
    guild,
    member,
    quarantineRole,
    reason,
    moderatorId,
    caseLink,
    metadata,
  } = options;

  const existing = await services.db.moderation.findActive(
    guild.id,
    "quarantine",
    member.id,
  );
  if (existing) {
    return { ok: false, reason: "already_quarantined" };
  }

  const botHighestPosition =
    (await botMember(guild))?.roles.highest.position ?? 0;
  const oldRoles: string[] = [];
  const preservedRoles: string[] = [];

  for (const role of member.roles.cache.values()) {
    if (role.id === guild.id) continue;
    const mustPreserve =
      role.managed ||
      Boolean(role.tags?.premiumSubscriberRole) ||
      role.position >= botHighestPosition;
    if (mustPreserve) {
      preservedRoles.push(role.id);
    } else if (role.id !== quarantineRole.id) {
      oldRoles.push(role.id);
    }
  }

  const targetRoles = [...new Set([quarantineRole.id, ...preservedRoles])];
  await member.roles.set(targetRoles, reason);

  const recorded = await recordCase(services, {
    guildId: guild.id,
    action: "quarantine",
    targetId: member.id,
    moderatorId,
    reason,
    ...caseLink,
    metadata: { ...metadata, oldRoles },
  });

  await services.db.cache
    .setString(quarantineCacheKey(guild.id, member.id), "true")
    .catch(() => undefined);

  return {
    ok: true,
    oldRoles,
    caseRecorded: recorded.ok,
    ...(recorded.ok ? {} : { caseError: recorded.error }),
  };
}
