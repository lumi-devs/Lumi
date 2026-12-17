import {
  type ModuleServices,
  mapWithConcurrency,
  withCoalescedKeyLock,
  withKeyLock,
  withTryKeyLock,
} from "@lumi/module-kit";
import { type CardReply, makeWarningCard } from "@lumi/ui";
import {
  ChannelType,
  type Guild,
  type GuildMember,
  PermissionFlagsBits,
  type VoiceChannel,
} from "discord.js";
import { z } from "zod";
import { type ControlPanelState, controlPanelCard } from "./ui.js";

export const TempVcGeneratorSchema = z.object({
  channelId: z.string(),
  templateName: z.string().optional(),
  userLimit: z.number().int().min(0).max(99).optional(),
});

export const TempVcConfigSchema = z.object({
  categoryId: z.string().nullable().optional(),
  templateName: z.string().default("➕ {user}'s Channel"),
  defaultBitrate: z.number().int().min(8000).max(384000).default(64000),
  defaultUserLimit: z.number().int().min(0).max(99).default(0),
  maxChannels: z.number().int().min(1).max(200).default(50),
  maxPerUser: z.number().int().min(1).max(10).default(1),
  emptyTimeoutMs: z.number().int().min(0).default(0),
  createCooldownMs: z.number().int().min(0).max(300000).default(10000),
  generators: z.array(TempVcGeneratorSchema).default([]),
});

export type TempVcConfig = z.infer<typeof TempVcConfigSchema>;
export type TempVcGenerator = z.infer<typeof TempVcGeneratorSchema>;

export interface TempVcRecord {
  guildId: string;
  channelId: string;
  ownerId: string;
  panelMessageId?: string | null;
  expiresAt?: Date | string | null;
}

export interface ManagedChannel {
  record: TempVcRecord;
  channel: VoiceChannel;
}

export interface ReconcileSummary {
  checked: number;
  removed: number;
  healed: number;
}

export type OwnershipTransferOutcome =
  | "ok"
  | "conflict"
  | "precondition"
  | "busy"
  | "failed";

export interface TransferOwnershipOptions {
  readonly requireOwnerAbsent?: boolean;
  readonly requireTargetPresent?: boolean;
}

export const TrustPermissions = {
  ViewChannel: true,
  Connect: true,
  Speak: true,
  Stream: true,
  UseVAD: true,
} as const;

const localCreateCooldowns = new Map<string, number>();
const channelExpirationTimers = new Map<
  string,
  { guildId: string; timer: ReturnType<typeof setTimeout> }
>();
const MaxTimerDelayMs = 2_147_483_647;
const ReconcilePageSize = 200;
const ChannelLockTtlMs = 15_000;
const ChannelLockDeadlineMs = 1_500;
const SweepLockTtlMs = 60_000;

export function clearLocalCreateCooldowns(): void {
  localCreateCooldowns.clear();
}

export function scheduleChannelExpiration(
  services: ModuleServices,
  guildId: string,
  channelId: string,
  expiresAtMs: number,
): void {
  cancelChannelExpiration(channelId);
  const delay = Math.min(
    Math.max(0, expiresAtMs - Date.now()),
    MaxTimerDelayMs,
  );
  const timer = setTimeout(() => {
    channelExpirationTimers.delete(channelId);
    void deleteExpiredTempVoiceChannel(
      services,
      guildId,
      channelId,
      Date.now(),
    ).catch(() => undefined);
  }, delay);
  timer.unref?.();
  channelExpirationTimers.set(channelId, { guildId, timer });
}

export function cancelChannelExpiration(channelId: string): void {
  const entry = channelExpirationTimers.get(channelId);
  if (!entry) return;
  clearTimeout(entry.timer);
  channelExpirationTimers.delete(channelId);
}

export function clearChannelExpirationTimers(): void {
  for (const entry of channelExpirationTimers.values()) {
    clearTimeout(entry.timer);
  }
  channelExpirationTimers.clear();
}

export function cancelGuildChannelExpirations(guildId: string): void {
  for (const [channelId, entry] of channelExpirationTimers) {
    if (entry.guildId !== guildId) continue;
    clearTimeout(entry.timer);
    channelExpirationTimers.delete(channelId);
  }
}

type CreateCooldown = { acquired: true } | { acquired: false; waitMs: number };

async function acquireCreateCooldown(
  services: ModuleServices,
  guildId: string,
  userId: string,
  cooldownMs: number,
): Promise<CreateCooldown> {
  if (cooldownMs <= 0) return { acquired: true };
  const key = `lumi:tempvc:create:${guildId}:${userId}`;
  const now = Date.now();
  const localUntil = localCreateCooldowns.get(key) ?? 0;
  if (localUntil > now) {
    return { acquired: false, waitMs: localUntil - now };
  }
  if (localCreateCooldowns.size > 1000) {
    for (const [entry, until] of localCreateCooldowns) {
      if (until <= now) localCreateCooldowns.delete(entry);
    }
  }
  localCreateCooldowns.set(key, now + cooldownMs);
  const acquired = await services.db.utility.tempvc.claimCreateCooldown(
    key,
    cooldownMs,
  );
  if (!acquired) {
    localCreateCooldowns.delete(key);
    return { acquired: false, waitMs: cooldownMs };
  }
  return { acquired: true };
}

async function notifyCreateCooldown(
  member: GuildMember,
  waitMs: number,
): Promise<void> {
  const seconds = Math.max(1, Math.ceil(waitMs / 1000));
  await member.voice
    .disconnect("Temporary channel creation cooldown")
    .catch(() => undefined);
  await member
    .send(makeWarningCard("Slow down", `Try again in ${seconds}s.`))
    .catch(() => undefined);
}

async function notifyCapacityReached(
  services: ModuleServices,
  member: GuildMember,
  maxChannels: number,
): Promise<void> {
  services.observability?.logger?.warn?.("tempvc channel cap reached", {
    guildId: member.guild.id,
    userId: member.id,
    maxChannels,
  });
  await member
    .send(
      makeWarningCard("Channel limit reached", [
        `This server allows at most **${maxChannels}** temporary channels at once.`,
        "A channel frees up once an empty one expires.",
      ]),
    )
    .catch(() => undefined);
}

async function notifyCreationFailed(
  services: ModuleServices,
  member: GuildMember,
): Promise<void> {
  services.observability?.logger?.warn?.("tempvc channel creation failed", {
    guildId: member.guild.id,
    userId: member.id,
  });
  await member
    .send(
      makeWarningCard(
        "Channel not created",
        "Your temporary channel could not be created. Try again in a moment.",
      ),
    )
    .catch(() => undefined);
}

export async function findTempChannel(
  services: ModuleServices,
  channelId: string,
): Promise<TempVcRecord | null> {
  return services.db.utility.tempvc.findChannel(channelId);
}

export async function updateTempRecord(
  services: ModuleServices,
  channelId: string,
  data: Record<string, unknown>,
): Promise<boolean> {
  if (data.expiresAt === null) {
    cancelChannelExpiration(channelId);
  }
  let acquired = false;
  try {
    return await withKeyLock(
      services,
      `tempvc:channel:${channelId}`,
      () => {
        acquired = true;
        return services.db.utility.tempvc.update(channelId, data);
      },
      { lockTtlMs: ChannelLockTtlMs, deadlineMs: ChannelLockDeadlineMs },
    );
  } catch (error) {
    if (acquired) throw error;
    return false;
  }
}

export async function resolveGuildVoiceChannel(
  services: ModuleServices,
  guildId: string,
  channelId: string,
  options: { force?: boolean } = {},
): Promise<VoiceChannel | null> {
  const guild: Guild | undefined =
    services?.client?.guilds?.cache?.get(guildId);
  if (!guild) return null;
  const cached = options.force ? null : guild.channels.cache.get(channelId);
  const channel =
    cached ??
    (await guild.channels
      .fetch(channelId, options.force ? { force: true } : undefined)
      .catch(() => null));
  if (!channel || channel.type !== ChannelType.GuildVoice) return null;
  return channel;
}

export function controlState(
  channel: VoiceChannel,
  record: TempVcRecord,
): ControlPanelState {
  const everyone = channel.guild.roles.everyone;
  const overwrite = channel.permissionOverwrites.cache.get(everyone.id);
  return {
    channelId: channel.id,
    channelName: channel.name,
    ownerId: record.ownerId,
    userLimit: channel.userLimit ?? 0,
    bitrate: channel.bitrate ?? 64000,
    memberCount: channel.members.size,
    locked: overwrite?.deny.has(PermissionFlagsBits.Connect) ?? false,
    hidden: overwrite?.deny.has(PermissionFlagsBits.ViewChannel) ?? false,
    ownerPresent: channel.members.has(record.ownerId),
    ownerAvatarUrl:
      channel.guild.members?.cache
        .get(record.ownerId)
        ?.displayAvatarURL({ size: 128 }) ?? null,
  };
}

export function buildControlPanel(
  channel: VoiceChannel,
  record: TempVcRecord,
  notice?: string,
): CardReply {
  return controlPanelCard(controlState(channel, record), notice);
}

export async function buildControlPanelForChannel(
  services: ModuleServices,
  guildId: string,
  channelId: string,
): Promise<CardReply | null> {
  const record = await findTempChannel(services, channelId);
  if (!record || record.guildId !== guildId) return null;
  const channel = await resolveGuildVoiceChannel(services, guildId, channelId);
  if (!channel) return null;
  return buildControlPanel(channel, record);
}

async function editOrPostPanel(
  services: ModuleServices,
  channel: VoiceChannel,
  record: TempVcRecord,
): Promise<void> {
  const card = buildControlPanel(channel, record);
  if (record.panelMessageId) {
    const message = await channel.messages
      .fetch(record.panelMessageId)
      .catch(() => null);
    if (message) {
      const edited = await message
        .edit(card)
        .then(() => true)
        .catch(() => false);
      if (edited) return;
    }
  }
  const message = await channel.send(card).catch(() => null);
  const messageId = message?.id;
  if (!messageId) return;
  await updateTempRecord(services, channel.id, { panelMessageId: messageId });
}

export async function refreshChannelPanel(
  services: ModuleServices,
  guildId: string,
  channelId: string,
): Promise<void> {
  await withCoalescedKeyLock(
    `tempvc:panel:${channelId}`,
    undefined,
    async () => {
      const record = await findTempChannel(services, channelId);
      if (!record || record.guildId !== guildId) return;
      const channel = await resolveGuildVoiceChannel(
        services,
        guildId,
        channelId,
      );
      if (!channel) return;
      await editOrPostPanel(services, channel, record);
    },
  ).catch(() => undefined);
}

function templateToRegex(template: string): RegExp {
  const escaped = template.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = escaped
    .replace(/\\\{number\\\}/g, "\\d+")
    .replace(/\\\{user\\\}/g, ".+");
  return new RegExp(`^${pattern}$`);
}

function resolveSpawnPosition(
  guild: Guild,
  config: TempVcConfig,
  generator: TempVcGenerator | undefined,
  categoryParent: string | undefined,
): number | undefined {
  if (!categoryParent) return undefined;

  const sortedGenerators: Array<{
    channelId: string;
    position: number;
    matcher: RegExp;
  }> = [];

  for (const item of config.generators) {
    const ch = guild.channels.cache.get(item.channelId);
    if (
      ch?.parentId === categoryParent &&
      ch.type === ChannelType.GuildVoice &&
      "position" in ch &&
      typeof ch.position === "number"
    ) {
      sortedGenerators.push({
        channelId: item.channelId,
        position: ch.position,
        matcher: templateToRegex(item.templateName ?? config.templateName),
      });
    }
  }

  sortedGenerators.sort((a, b) => a.position - b.position);
  if (sortedGenerators.length === 0) return undefined;

  const maxGeneratorPosition = sortedGenerators.at(-1)!.position;
  const targetIdx = generator
    ? sortedGenerators.findIndex((g) => g.channelId === generator.channelId)
    : -1;

  if (targetIdx < 0) return maxGeneratorPosition + 1;

  let insertAfter = maxGeneratorPosition;
  for (const ch of guild.channels.cache.values()) {
    if (ch.type !== ChannelType.GuildVoice || ch.parentId !== categoryParent) {
      continue;
    }
    if (!("position" in ch) || typeof ch.position !== "number") continue;
    if (ch.position <= maxGeneratorPosition) continue;

    const ownerIdx = sortedGenerators.findIndex((g) =>
      g.matcher.test(ch.name),
    );
    if (ownerIdx >= 0 && ownerIdx <= targetIdx && ch.position > insertAfter) {
      insertAfter = ch.position;
    }
  }

  return insertAfter + 1;
}

function resolveTemplateChannelName(
  guild: Guild,
  template: string,
  displayName: string,
  categoryParent: string | undefined,
): string {
  const format = (num: number) =>
    template
      .replace(/\{(user|number)\}/g, (_, token: string) =>
        token === "user" ? displayName : String(num),
      )
      .slice(0, 100);

  if (!template.includes("{number}")) {
    return format(1);
  }

  const existingNames = new Set<string>();
  for (const ch of guild.channels.cache.values()) {
    if (ch.type !== ChannelType.GuildVoice) continue;
    if (categoryParent && ch.parentId !== categoryParent) continue;
    existingNames.add(ch.name);
  }

  let candidate = 1;
  while (existingNames.has(format(candidate))) {
    candidate += 1;
  }
  return format(candidate);
}

async function createTempVoiceChannelUnlocked(
  services: ModuleServices,
  guildId: string,
  member: GuildMember,
  config: TempVcConfig,
  generator?: TempVcGenerator,
): Promise<VoiceChannel | null> {
  const guild: Guild | undefined =
    services?.client?.guilds?.cache?.get(guildId);
  if (!guild || member.user.bot) return null;

  const ownedChannels = await services.db.utility.tempvc.listOwned(
    guildId,
    member.id,
  );
  const validOwned: ManagedChannel[] = [];
  for (const owned of ownedChannels) {
    const existing = await resolveGuildVoiceChannel(
      services,
      guildId,
      owned.channelId,
    );
    if (!existing) {
      cancelChannelExpiration(owned.channelId);
      await services.db.utility.tempvc.delete(owned.channelId);
      continue;
    }
    validOwned.push({ record: owned, channel: existing });
  }

  if (validOwned.length >= config.maxPerUser) {
    const target = validOwned[0]!;
    const moved = await member.voice
      .setChannel(target.channel)
      .then(() => true)
      .catch(() => false);
    if (moved) {
      cancelChannelExpiration(target.record.channelId);
      if (
        target.record.expiresAt !== null &&
        target.record.expiresAt !== undefined
      ) {
        await updateTempRecord(services, target.record.channelId, {
          expiresAt: null,
        });
      }
      await refreshChannelPanel(services, guildId, target.record.channelId);
      return target.channel;
    }
    const expiresAtMs = Date.now() + config.emptyTimeoutMs;
    await updateTempRecord(services, target.record.channelId, {
      expiresAt: new Date(expiresAtMs),
    });
    scheduleChannelExpiration(
      services,
      guildId,
      target.record.channelId,
      expiresAtMs,
    );
    return null;
  }

  if (generator && member.voice.channelId !== generator.channelId) {
    return null;
  }

  const cooldown = await acquireCreateCooldown(
    services,
    guildId,
    member.id,
    config.createCooldownMs,
  );
  if (!cooldown.acquired) {
    await notifyCreateCooldown(member, cooldown.waitMs);
    return null;
  }

  const total = await services.db.utility.tempvc.count({ guildId });
  if (total !== null && total >= config.maxChannels) {
    await notifyCapacityReached(services, member, config.maxChannels);
    return null;
  }

  const generatorChannel = generator
    ? guild.channels.cache.get(generator.channelId)
    : null;
  const configuredCategoryId = config.categoryId ?? undefined;
  const configuredCategory = configuredCategoryId
    ? guild.channels.cache.get(configuredCategoryId)
    : null;
  const categoryParent =
    configuredCategory?.type === ChannelType.GuildCategory
      ? configuredCategory.id
      : (generatorChannel?.parentId ?? undefined);

  const spawnPosition = resolveSpawnPosition(
    guild,
    config,
    generator,
    categoryParent,
  );

  const template = generator?.templateName ?? config.templateName;
  const name = resolveTemplateChannelName(
    guild,
    template,
    member.displayName,
    categoryParent,
  );

  let channel: VoiceChannel;
  try {
    channel = (await guild.channels.create({
      name,
      type: ChannelType.GuildVoice,
      ...(categoryParent ? { parent: categoryParent } : {}),
      ...(spawnPosition !== undefined ? { position: spawnPosition } : {}),
      bitrate: Math.min(config.defaultBitrate, guild.maximumBitrate ?? 96000),
      userLimit: generator?.userLimit ?? config.defaultUserLimit,
      permissionOverwrites: [
        {
          id: member.id,
          allow: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.Connect,
            PermissionFlagsBits.Speak,
            PermissionFlagsBits.Stream,
            PermissionFlagsBits.UseVAD,
            PermissionFlagsBits.ManageChannels,
            PermissionFlagsBits.MoveMembers,
            PermissionFlagsBits.MuteMembers,
            PermissionFlagsBits.DeafenMembers,
            PermissionFlagsBits.SetVoiceChannelStatus,
          ],
        },
      ],
    })) as VoiceChannel;
  } catch (error) {
    services.observability?.logger?.warn?.("tempvc channel create rejected", {
      guildId,
      error,
    });
    await notifyCreationFailed(services, member);
    return null;
  }

  const expiresAtMs = Date.now() + config.emptyTimeoutMs;
  const expiresAt = new Date(expiresAtMs);
  const record: TempVcRecord = {
    guildId,
    channelId: channel.id,
    ownerId: member.id,
    panelMessageId: null,
    expiresAt,
  };

  const persisted = await services.db.utility.tempvc.create({
    guildId,
    channelId: channel.id,
    ownerId: member.id,
    expiresAt,
  });
  if (!persisted) {
    await channel.delete().catch(() => undefined);
    return null;
  }
  scheduleChannelExpiration(services, guildId, channel.id, expiresAtMs);

  const panel = await channel
    .send(buildControlPanel(channel, record))
    .catch(() => null);
  const panelMessageId: string | null = panel?.id ?? null;
  if (panelMessageId) {
    await updateTempRecord(services, channel.id, { panelMessageId });
  }

  const moved = await member.voice
    .setChannel(channel)
    .then(() => true)
    .catch(() => false);
  if (!moved || member.voice.channelId === null) {
    cancelChannelExpiration(channel.id);
    await channel.delete().catch(() => undefined);
    await services.db.utility.tempvc.delete(channel.id);
    return null;
  }

  if (channel.members.size > 0) {
    cancelChannelExpiration(channel.id);
    await updateTempRecord(services, channel.id, { expiresAt: null });
  }
  return channel;
}

export async function createTempVoiceChannel(
  services: ModuleServices,
  guildId: string,
  member: GuildMember,
  config: TempVcConfig,
  generator?: TempVcGenerator,
): Promise<VoiceChannel | null> {
  const locked = await withTryKeyLock(
    services,
    `tempvc:create:${guildId}:${member.id}`,
    20_000,
    () =>
      createTempVoiceChannelUnlocked(
        services,
        guildId,
        member,
        config,
        generator,
      ),
  );
  return locked.acquired ? locked.result : null;
}

async function deleteTempVoiceChannelUnlocked(
  services: ModuleServices,
  guildId: string,
  channelId: string,
): Promise<boolean> {
  cancelChannelExpiration(channelId);
  const guild: Guild | undefined =
    services?.client?.guilds?.cache?.get(guildId);
  if (!guild) return false;
  const channel = await resolveGuildVoiceChannel(
    services,
    guildId,
    channelId,
    { force: true },
  );
  if (channel) {
    const deleted = await channel
      .delete()
      .then(() => true)
      .catch(() => false);
    if (!deleted) return false;
  }
  await services.db.utility.tempvc.delete(channelId);
  return true;
}

export async function deleteTempVoiceChannel(
  services: ModuleServices,
  guildId: string,
  channelId: string,
): Promise<boolean> {
  let acquired = false;
  try {
    return await withKeyLock(
      services,
      `tempvc:channel:${channelId}`,
      () => {
        acquired = true;
        return deleteTempVoiceChannelUnlocked(services, guildId, channelId);
      },
      { lockTtlMs: ChannelLockTtlMs, deadlineMs: ChannelLockDeadlineMs },
    );
  } catch (error) {
    if (acquired) throw error;
    return false;
  }
}

export async function deleteExpiredTempVoiceChannel(
  services: ModuleServices,
  guildId: string,
  channelId: string,
  now: number,
): Promise<boolean> {
  let acquired = false;
  try {
    return await withKeyLock(
      services,
      `tempvc:channel:${channelId}`,
      async () => {
        acquired = true;
        const record = await findTempChannel(services, channelId);
        if (!record?.expiresAt) return false;
        const expiresAt = new Date(record.expiresAt).getTime();
        if (!Number.isFinite(expiresAt) || expiresAt > now) return false;
        const guild: Guild | undefined =
          services?.client?.guilds?.cache?.get(guildId);
        if (!guild) return false;
        const channel = await resolveGuildVoiceChannel(
          services,
          guildId,
          channelId,
          { force: true },
        );
        if (!channel) {
          await services.db.utility.tempvc.delete(channelId);
          return true;
        }
        if (channel.members.size > 0) return false;
        return deleteTempVoiceChannelUnlocked(services, guildId, channelId);
      },
      { lockTtlMs: ChannelLockTtlMs, deadlineMs: ChannelLockDeadlineMs },
    );
  } catch (error) {
    if (acquired) throw error;
    return false;
  }
}

export async function sweepExpiredTempChannels(
  services: ModuleServices,
): Promise<number> {
  const lockName = services.scheduler.scopedName("tempvc:sweep");
  const locked = await withTryKeyLock(
    services,
    lockName,
    SweepLockTtlMs,
    async () => {
      const rows = await services.db.utility.tempvc.listExpired();
      const now = Date.now();
      const due = rows.filter((row) => {
        if (!services.client.guilds.cache.has(row.guildId)) return false;
        if (!row.expiresAt) return false;
        const expiresAt = new Date(row.expiresAt).getTime();
        return Number.isFinite(expiresAt) && expiresAt <= now;
      });
      const results = await mapWithConcurrency(due, 5, (row) =>
        deleteExpiredTempVoiceChannel(
          services,
          row.guildId,
          row.channelId,
          now,
        ),
      );
      return results.filter(Boolean).length;
    },
  );
  return locked.acquired ? locked.result : 0;
}

export async function reconcileGuildTempChannels(
  services: ModuleServices,
  guildId: string,
  config: TempVcConfig,
): Promise<ReconcileSummary> {
  const summary: ReconcileSummary = { checked: 0, removed: 0, healed: 0 };
  const guild: Guild | undefined =
    services?.client?.guilds?.cache?.get(guildId);
  if (!guild) return summary;
  const total = await services.db.utility.tempvc.count({ guildId });
  if (total === 0) return summary;
  const channels = await guild.channels.fetch().catch(() => null);
  if (!channels) return summary;

  let cursor: string | null = null;
  for (;;) {
    const page = await services.db.utility.tempvc.listGuildPage(
      guildId,
      cursor,
    );
    if (page.length === 0) break;
    const outcomes = await mapWithConcurrency(page, 5, async (row) => {
      const channel = channels.get(row.channelId);
      if (!channel || channel.type !== ChannelType.GuildVoice) {
        cancelChannelExpiration(row.channelId);
        await services.db.utility.tempvc.delete(row.channelId);
        return { removed: 1, healed: 0 };
      }
      if (channel.members.size > 0 || row.expiresAt) {
        return { removed: 0, healed: 0 };
      }
      const expiresAtMs = Date.now() + config.emptyTimeoutMs;
      const updated = await updateTempRecord(services, row.channelId, {
        expiresAt: new Date(expiresAtMs),
      });
      if (!updated) return { removed: 0, healed: 0 };
      scheduleChannelExpiration(services, guildId, row.channelId, expiresAtMs);
      return { removed: 0, healed: 1 };
    });
    summary.checked += page.length;
    for (const outcome of outcomes) {
      summary.removed += outcome.removed;
      summary.healed += outcome.healed;
    }
    const last = page[page.length - 1]!;
    cursor = last.id;
    if (page.length < ReconcilePageSize) break;
  }
  return summary;
}

export async function deleteGuildTempChannels(
  services: ModuleServices,
  guildId: string,
): Promise<number> {
  const result = await services.db.utility.tempvc.deleteByGuild(guildId);
  cancelGuildChannelExpirations(guildId);
  return result.count;
}

async function grantOwner(
  channel: VoiceChannel,
  userId: string,
): Promise<void> {
  await channel.permissionOverwrites.edit(userId, {
    ...TrustPermissions,
    ManageChannels: true,
    MoveMembers: true,
    MuteMembers: true,
    DeafenMembers: true,
    SetVoiceChannelStatus: true,
  });
}

async function revokeOwner(
  channel: VoiceChannel,
  userId: string,
): Promise<void> {
  await channel.permissionOverwrites.edit(userId, {
    ManageChannels: null,
    MoveMembers: null,
    MuteMembers: null,
    DeafenMembers: null,
    SetVoiceChannelStatus: null,
  });
}

export async function transferOwnership(
  services: ModuleServices,
  guildId: string,
  channelId: string,
  expectedOwnerId: string,
  newOwnerId: string,
  options: TransferOwnershipOptions = {},
): Promise<OwnershipTransferOutcome> {
  const locked = await withTryKeyLock(
    services,
    `tempvc:channel:${channelId}`,
    ChannelLockTtlMs,
    async (): Promise<OwnershipTransferOutcome> => {
      const channel = await resolveGuildVoiceChannel(
        services,
        guildId,
        channelId,
        { force: true },
      );
      if (!channel) return "conflict";
      if (
        options.requireTargetPresent !== false &&
        !channel.members.has(newOwnerId)
      ) {
        return "precondition";
      }
      if (options.requireOwnerAbsent && channel.members.has(expectedOwnerId)) {
        return "precondition";
      }
      const swapped = await services.db.utility.tempvc.compareAndSetOwner(
        channelId,
        expectedOwnerId,
        newOwnerId,
      );
      if (!swapped) return "conflict";
      try {
        await revokeOwner(channel, expectedOwnerId);
        await grantOwner(channel, newOwnerId);
      } catch (error) {
        services.observability?.logger?.warn?.("tempvc ownership perms failed", {
          channelId,
          error,
        });
        await services.db.utility.tempvc
          .compareAndSetOwner(channelId, newOwnerId, expectedOwnerId)
          .catch(() => false);
        await grantOwner(channel, expectedOwnerId).catch(() => undefined);
        return "failed";
      }
      return "ok";
    },
  );
  if (!locked.acquired) return "busy";
  if (locked.result === "ok") {
    await refreshChannelPanel(services, guildId, channelId);
  }
  return locked.result;
}
