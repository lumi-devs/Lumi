import type { CommandDefinition, ModuleServices } from "@lumi/module-kit";
import type { PermitPermissionSet } from "@lumi/permits";
import { type CardReply, ephemeralCard } from "@lumi/ui";
import {
  ChannelType,
  type ChatInputCommandInteraction,
  type Guild,
  type GuildBasedChannel,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from "discord.js";
import { canUseSnipe } from "./access.js";
import { readSnipeConfig } from "./config.js";
import {
  type SnipeEntry,
  type SnipeKind,
  SnipeMaxPerChannel,
  snipeStore,
} from "./store.js";
import {
  renderChannelUnavailableCard,
  renderEmptySnipeCard,
  renderIndexOutOfRangeCard,
  renderInvalidConfigCard,
  renderPermissionDeniedCard,
  renderServerOnlyCard,
  renderSnipeAuditCard,
  renderSnipeCard,
} from "./view.js";

const ChannelPickerTypes = [
  ChannelType.GuildText,
  ChannelType.GuildAnnouncement,
  ChannelType.GuildPublicThread,
  ChannelType.GuildPrivateThread,
  ChannelType.GuildVoice,
  ChannelType.GuildStageVoice,
] as const;

async function resolveGuildChannel(
  guild: Guild,
  channelId: string,
): Promise<GuildBasedChannel | null> {
  const cached = guild.channels.cache.get(channelId);
  const channel = cached ?? (await guild.channels.fetch(channelId).catch(() => null));
  if (!channel) return null;
  if (channel.guildId !== guild.id) return null;
  if (!channel.isTextBased()) return null;
  return channel;
}

async function resolveActorPermissions(
  interaction: ChatInputCommandInteraction,
  channel: GuildBasedChannel,
): Promise<PermitPermissionSet | null> {
  if (channel.id === interaction.channelId) {
    return interaction.memberPermissions ?? null;
  }

  const guild = interaction.guild;
  if (!guild) return null;
  const member = await guild.members.fetch(interaction.user.id).catch(() => null);
  if (!member) return null;
  return channel.permissionsFor(member);
}

async function sendAuditLog(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
  logChannelId: string,
  kind: SnipeKind,
  index: number,
  entry: SnipeEntry,
): Promise<void> {
  const guild = interaction.guild;
  if (!guild) return;

  const channel = await resolveGuildChannel(guild, logChannelId);
  if (!channel || !("send" in channel) || typeof channel.send !== "function") {
    services.observability?.logger?.warn?.(
      "[snipe] log channel is not a readable text channel",
      { guildId: guild.id, channelId: logChannelId },
    );
    return;
  }

  const me = guild.members.me;
  const permissions = me ? channel.permissionsFor(me) : null;
  if (
    !permissions?.has(PermissionFlagsBits.ViewChannel) ||
    !permissions.has(PermissionFlagsBits.SendMessages)
  ) {
    services.observability?.logger?.warn?.(
      "[snipe] missing View Channel or Send Messages in the log channel",
      { guildId: guild.id, channelId: logChannelId },
    );
    return;
  }

  try {
    const card: CardReply = renderSnipeAuditCard({
      actorId: interaction.user.id,
      kind,
      index,
      entry,
    });
    await (
      channel as GuildBasedChannel & {
        send: (options: CardReply) => Promise<unknown>;
      }
    ).send(card);
  } catch (error) {
    services.observability?.logger?.warn?.("[snipe] log send failed", {
      guildId: guild.id,
      channelId: logChannelId,
      error,
    });
  }
}

async function runSnipeCommand(
  kind: SnipeKind,
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
): Promise<void> {
  const guild = interaction.guild;
  const guildId = interaction.guildId;
  if (!guild || !guildId) {
    await interaction.reply(ephemeralCard(renderServerOnlyCard()));
    return;
  }

  const configResult = await readSnipeConfig(services, guildId);
  if (!configResult.ok) {
    await interaction.reply(ephemeralCard(renderInvalidConfigCard()));
    return;
  }
  const config = configResult.config;

  const requestedChannelId =
    interaction.options.getChannel("channel")?.id ?? interaction.channelId;
  if (!requestedChannelId) {
    await interaction.reply(ephemeralCard(renderChannelUnavailableCard()));
    return;
  }

  const channel = await resolveGuildChannel(guild, requestedChannelId);
  if (!channel) {
    await interaction.reply(ephemeralCard(renderChannelUnavailableCard()));
    return;
  }

  const permissions = await resolveActorPermissions(interaction, channel);
  if (
    !(await canUseSnipe({
      interaction,
      services,
      config,
      permissions,
    }))
  ) {
    await interaction.reply(ephemeralCard(renderPermissionDeniedCard()));
    return;
  }

  const index = interaction.options.getInteger("index") ?? 1;
  const lookup = snipeStore.get(guildId, channel.id, kind, {
    index,
    maxAgeMs: config.maxAgeMinutes * 60_000,
    maxEntries: config.maxPerChannel,
  });

  if (lookup.total === 0) {
    await interaction.reply(ephemeralCard(renderEmptySnipeCard(kind)));
    return;
  }
  if (!lookup.entry) {
    await interaction.reply(
      ephemeralCard(renderIndexOutOfRangeCard(kind, index, lookup.total)),
    );
    return;
  }

  await interaction.reply(
    ephemeralCard(renderSnipeCard(lookup.entry, { index, total: lookup.total })),
  );

  if (config.logChannelId) {
    await sendAuditLog(
      interaction,
      services,
      config.logChannelId,
      kind,
      index,
      lookup.entry,
    );
  }
}

const snipeCommand = {
  data: new SlashCommandBuilder()
    .setName("snipe")
    .setDescription("Show a recently deleted message in a channel")
    .addChannelOption((option) =>
      option
        .setName("channel")
        .setDescription("Channel to inspect (defaults to this channel)")
        .setRequired(false)
        .addChannelTypes(...ChannelPickerTypes),
    )
    .addIntegerOption((option) =>
      option
        .setName("index")
        .setDescription("1 = most recent deleted message")
        .setRequired(false)
        .setMinValue(1)
        .setMaxValue(SnipeMaxPerChannel),
    ),
  guildOnly: true,
  cooldownSeconds: 3,
  concurrency: 1,
  async execute(interaction, services) {
    await runSnipeCommand("delete", interaction, services);
  },
} satisfies CommandDefinition;

const editsnipeCommand = {
  data: new SlashCommandBuilder()
    .setName("editsnipe")
    .setDescription("Show the previous content of a recently edited message")
    .addChannelOption((option) =>
      option
        .setName("channel")
        .setDescription("Channel to inspect (defaults to this channel)")
        .setRequired(false)
        .addChannelTypes(...ChannelPickerTypes),
    )
    .addIntegerOption((option) =>
      option
        .setName("index")
        .setDescription("1 = most recent edited message")
        .setRequired(false)
        .setMinValue(1)
        .setMaxValue(SnipeMaxPerChannel),
    ),
  guildOnly: true,
  cooldownSeconds: 3,
  concurrency: 1,
  async execute(interaction, services) {
    await runSnipeCommand("edit", interaction, services);
  },
} satisfies CommandDefinition;

export { editsnipeCommand, snipeCommand };
