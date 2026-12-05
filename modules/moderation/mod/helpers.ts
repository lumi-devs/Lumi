import { isSnowflake } from "@lumi/foundation";
import type { ModuleServices } from "@lumi/module-kit";
import {
  type CardReply,
  makeErrorCard,
  makeSuccessCard,
  makeWarningCard,
} from "@lumi/ui";
import type {
  APIInteractionDataResolvedChannel,
  APIInteractionGuildMember,
  ButtonInteraction,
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
import type { ModerationConfig } from "./config.js";

export function isTextGuildChannel(
  channel:
    | Channel
    | GuildBasedChannel
    | APIInteractionDataResolvedChannel
    | null
    | undefined,
): channel is GuildTextBasedChannel & {
  permissionOverwrites: GuildChannel["permissionOverwrites"];
} {
  return Boolean(
    channel &&
    "isTextBased" in channel &&
    channel.isTextBased() &&
    "permissionOverwrites" in channel &&
    !channel.isThread(),
  );
}

export async function getTargets(
  interaction: ChatInputCommandInteraction,
  maxTargets: number,
): Promise<User[]> {
  const single = interaction.options.getUser("user");
  const extra = interaction.options.getString("users");
  const ids = new Set(
    extra ? extra.split(/\s+/).filter((s) => isSnowflake(s)) : [],
  );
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
  if (failures === 0) return makeSuccessCard(title, lines);
  if (failures >= total) return makeErrorCard(title, lines);
  return makeWarningCard(title, lines);
}

type AnyMember = GuildMember | APIInteractionGuildMember | null | undefined;

function roleIdsOf(member: AnyMember): string[] {
  if (!member) return [];
  const roles: unknown = member.roles;
  if (Array.isArray(roles)) {
    return roles.filter((role): role is string => typeof role === "string");
  }
  const cache = (roles as { cache?: Map<string, unknown> } | undefined)?.cache;
  return cache ? [...cache.keys()] : [];
}

/** Checks whether the interaction user holds the requested moderation permit. */
export async function canRunModPermit(
  interaction: ChatInputCommandInteraction | ButtonInteraction,
  services: ModuleServices,
  permitNode: string,
): Promise<boolean> {
  const guildId = interaction.guildId;
  if (!guildId) return false;
  try {
    const enforcePermits =
      (await services.config?.get(guildId, "enforcePermits")) === true;
    const result = await services.permits.explainPermit(
      {
        guildId,
        userId: interaction.user.id,
        roleIds: roleIdsOf(interaction.member),
        channelId: interaction.channelId,
        guildOwnerId: interaction.guild?.ownerId,
        permitNode,
        ...(enforcePermits ? { managerBypass: false } : {}),
      },
      services.client,
    );
    return result?.allowed === true;
  } catch (error) {
    services.observability?.logger?.warn?.("[mod] permit check failed", {
      guildId,
      userId: interaction.user.id,
      permitNode,
      error,
    });
    return false;
  }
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
  | { ok: true; oldRoles: string[] }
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

  const existing = await services.helpers.moderation.findActive(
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

  await services.helpers.moderation.create({
    guildId: guild.id,
    kind: "quarantine",
    targetId: member.id,
    moderatorId,
    reason,
    ...caseLink,
    metadata: { ...metadata, oldRoles },
  });

  await services.helpers.cache
    .setString(quarantineCacheKey(guild.id, member.id), "true")
    .catch(() => undefined);

  return { ok: true, oldRoles };
}
