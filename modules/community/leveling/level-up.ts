import {
  type ModuleServices,
  mapWithConcurrency,
  resolveManageableRole,
} from "@lumi/module-kit";
import { makeSuccessCard } from "@lumi/ui";
import type { Guild, GuildMember } from "discord.js";
import { createDeltaSink, type DeltaSink } from "../../shared/delta-sink.js";
import {
  type LevelingConfig,
  type LevelReward,
  rolesEarnXp,
} from "./config.js";
import { levelForTotalXp, levelProgress } from "./formulas.js";
import { xpBoostMultiplier } from "./shopPerks.js";

interface GrantXpInput {
  guildId: string;
  userId: string;
  amount: number;
  member?: GuildMember | null;
  guild?: Guild | null;
  messageCount?: number;
  voiceMinutes?: number;
  lastXpAt?: Date;
  fallbackChannelId?: string | null;
}

interface XpDelta {
  guildId: string;
  userId: string;
  amount: number;
  messageCount: number;
  voiceMinutes: number;
  lastXpAt: number;
  fallbackChannelId: string | null;
  config: LevelingConfig;
}

let xpSink: DeltaSink<XpDelta> | null = null;

function earnedRewards(rewards: LevelReward[], level: number): LevelReward[] {
  return rewards
    .filter((reward) => reward.level <= level)
    .sort((a, b) => a.level - b.level);
}

const RoleMutationConcurrency = 5;

async function safeRemoveRole(
  member: GuildMember,
  roleId: string,
  reason: string,
): Promise<void> {
  const check = await resolveManageableRole(member.guild, roleId);
  if (!check.ok) return;
  await member.roles.remove(roleId, reason).catch(() => undefined);
}

async function safeAddRole(
  services: ModuleServices,
  member: GuildMember,
  roleId: string,
): Promise<void> {
  const check = await resolveManageableRole(member.guild, roleId);
  if (!check.ok) {
    services.observability.logger.warn(
      "[leveling] skipped unmanageable reward role",
      { roleId, userId: member.id, reason: check.reason },
    );
    return;
  }
  await member.roles.add(roleId, "Level reward").catch((error: unknown) => {
    services.observability.logger.warn(
      "[leveling] failed to grant reward role",
      { roleId, userId: member.id, error },
    );
  });
}

export async function applyRewardRoles(
  services: ModuleServices,
  config: LevelingConfig,
  member: GuildMember,
  level: number,
): Promise<void> {
  const earned = earnedRewards(config.roleRewards, level);
  if (earned.length === 0) return;

  if (!config.roleStack) {
    const highest = earned[earned.length - 1];
    if (!highest) return;

    const toRemove = earned
      .filter(
        (reward) =>
          reward.roleId !== highest.roleId &&
          member.roles.cache.has(reward.roleId),
      )
      .map((reward) => reward.roleId);
    await mapWithConcurrency(
      toRemove,
      RoleMutationConcurrency,
      (roleId) => safeRemoveRole(member, roleId, "Stacking disabled"),
    );
    if (!member.roles.cache.has(highest.roleId)) {
      await safeAddRole(services, member, highest.roleId);
    }
    return;
  }

  const removeIds = new Set<string>();
  const addIds: string[] = [];
  for (const reward of earned) {
    if (reward.removePrevious) {
      for (const previous of earned) {
        if (
          previous.level < reward.level &&
          member.roles.cache.has(previous.roleId)
        ) {
          removeIds.add(previous.roleId);
        }
      }
    }
    if (!member.roles.cache.has(reward.roleId)) {
      addIds.push(reward.roleId);
    }
  }

  await mapWithConcurrency(
    [...removeIds],
    RoleMutationConcurrency,
    (roleId) => safeRemoveRole(member, roleId, "Level reward replaced"),
  );
  await mapWithConcurrency(
    addIds.filter((roleId) => !removeIds.has(roleId)),
    RoleMutationConcurrency,
    (roleId) => safeAddRole(services, member, roleId),
  );
}

function formatAnnouncement(
  config: LevelingConfig,
  userId: string,
  level: number,
  totalXp: number,
): string {
  const progress = levelProgress(config.levelFormula, totalXp, level);
  return config.announceMessage
    .replace("{user}", `<@${userId}>`)
    .replace("{level}", String(level))
    .replace("{xp}", String(totalXp))
    .replace("{xpNeeded}", String(progress.xpForNext));
}

async function announceLevelUp(
  services: ModuleServices,
  config: LevelingConfig,
  guild: Guild,
  userId: string,
  fallbackChannelId: string | null,
  level: number,
  totalXp: number,
): Promise<void> {
  if (!config.announceEnabled) return;

  const channelId = config.announceChannel ?? fallbackChannelId;
  let channel = channelId ? guild.channels.cache.get(channelId) : undefined;
  if (channelId && !channel) {
    channel =
      (await guild.channels.fetch(channelId).catch(() => null)) ?? undefined;
  }
  if (!channel) channel = guild.systemChannel ?? undefined;
  if (!channel?.isTextBased()) return;

  const content = formatAnnouncement(config, userId, level, totalXp);
  await channel.send(makeSuccessCard("Level up", content)).catch((error) => {
    services.observability.logger.warn(
      "[leveling] failed to send level-up announcement",
      { guildId: guild.id, userId, error },
    );
  });
}

async function applyXpDeltas(
  services: ModuleServices,
  entries: readonly XpDelta[],
): Promise<void> {
  const applied = await services.db.leveling.applyXpBatch(
    entries.map((entry) => ({
      guildId: entry.guildId,
      userId: entry.userId,
      xp: entry.amount,
      messageCount: entry.messageCount,
      voiceMinutes: entry.voiceMinutes,
      lastXpAt: new Date(entry.lastXpAt),
    })),
  );

  const sources = new Map(
    entries.map((entry) => [`${entry.guildId}:${entry.userId}`, entry]),
  );
  for (const row of applied) {
    const entry = sources.get(`${row.guildId}:${row.userId}`);
    if (!entry) continue;

    const totalXp = Number(row.totalXp);
    const { level } = levelForTotalXp(entry.config.levelFormula, totalXp);
    if (level <= row.level) continue;

    const advanced = await services.db.leveling.advanceLevel(
      row.guildId,
      row.userId,
      level,
    );
    if (!advanced) continue;

    const guild = services.client.guilds.cache.get(row.guildId) ?? null;
    const member = guild
      ? await guild.members.fetch(row.userId).catch(() => null)
      : null;
    if (member) await applyRewardRoles(services, entry.config, member, level);
    if (guild) {
      await announceLevelUp(
        services,
        entry.config,
        guild,
        row.userId,
        entry.fallbackChannelId,
        level,
        totalXp,
      );
    }
  }
}

function sink(services: ModuleServices): DeltaSink<XpDelta> {
  xpSink ??= createDeltaSink<XpDelta>({
    label: "leveling",
    keyOf: (entry) => `${entry.guildId}:${entry.userId}`,
    merge: (current, next) => ({
      ...next,
      amount: current.amount + next.amount,
      messageCount: current.messageCount + next.messageCount,
      voiceMinutes: current.voiceMinutes + next.voiceMinutes,
      lastXpAt: Math.max(current.lastXpAt, next.lastXpAt),
    }),
    apply: (entries) => applyXpDeltas(services, entries),
    logger: services.observability.logger,
  });
  return xpSink;
}

export function grantXp(
  services: ModuleServices,
  config: LevelingConfig,
  input: GrantXpInput,
): void {
  if (input.amount <= 0) return;
  sink(services).add({
    guildId: input.guildId,
    userId: input.userId,
    amount: input.amount,
    messageCount: input.messageCount ?? 0,
    voiceMinutes: input.voiceMinutes ?? 0,
    lastXpAt: (input.lastXpAt ?? new Date()).getTime(),
    fallbackChannelId: input.fallbackChannelId ?? null,
    config,
  });
}

export async function stopXpSink(): Promise<void> {
  const current = xpSink;
  xpSink = null;
  await current?.stop();
}

export async function grantVoiceXp(
  services: ModuleServices,
  guild: Guild,
  member: GuildMember,
  minutes: number,
  config: LevelingConfig,
): Promise<void> {
  if (!rolesEarnXp(config, member.roles.cache.keys())) return;

  const boost = await xpBoostMultiplier(services, guild.id, member.id);
  const amount = Math.max(
    1,
    Math.round(
      config.voiceXpPerMinute * minutes * config.globalMultiplier * boost,
    ),
  );

  grantXp(services, config, {
    guildId: guild.id,
    userId: member.id,
    amount,
    member,
    guild,
    voiceMinutes: minutes,
    fallbackChannelId: member.voice.channelId,
  });
}
