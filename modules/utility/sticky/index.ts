import {
  type CommandDefinition,
  defineModule,
  isDiscordErrorCode,
  type ListenerDefinition,
  type ModuleDefinition,
  type ModuleServices,
  withKeyLock,
} from "@lumi/module-kit";
import {
  cardCreateOptions,
  ephemeralCard,
  makeErrorCard,
  makeInfoCard,
  makeSuccessCard,
} from "@lumi/ui";
import {
  ChannelType,
  type GuildBasedChannel,
  type Message,
  type PartialMessage,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from "discord.js";
import {
  clearStickies,
  deleteSticky,
  getSticky,
  listStickies,
  renderStickyContent,
  StickyConfigSchema,
  type StickyRecord,
  setSticky,
} from "./store.js";

const ModuleName = "sticky";
const UnknownMessageCode = 10008;

interface SendableChannel {
  id: string;
  name?: string;
  send(options: ReturnType<typeof cardCreateOptions>): Promise<Message>;
  messages: {
    delete(messageId: string): Promise<unknown>;
  };
}

function isSendableTextChannel(
  channel: unknown,
): channel is SendableChannel {
  if (typeof channel !== "object" || channel === null) return false;
  const candidate = channel as Partial<SendableChannel>;
  return (
    typeof candidate.id === "string" &&
    typeof candidate.send === "function" &&
    typeof candidate.messages?.delete === "function"
  );
}

async function readStickyConfig(services: ModuleServices, guildId: string) {
  const stored = await services.moduleConfig.read(guildId, ModuleName);
  const parsed = StickyConfigSchema.safeParse(stored ?? {});
  return parsed.success ? parsed.data : StickyConfigSchema.parse({});
}

async function repostSticky(
  services: ModuleServices,
  channel: SendableChannel,
  record: StickyRecord,
  context: {
    guildName: string;
    guildId: string;
    memberCount: number;
    userId?: string;
    username?: string;
  },
): Promise<StickyRecord> {
  if (record.lastMessageId) {
    await channel.messages.delete(record.lastMessageId).catch((error) => {
      if (!isDiscordErrorCode(error, UnknownMessageCode)) {
        services.observability.logger.warn(
          "[sticky] failed to delete previous sticky message",
          {
            guildId: context.guildId,
            channelId: channel.id,
            messageId: record.lastMessageId,
            error,
          },
        );
      }
    });
  }

  const rendered = renderStickyContent(record.content, {
    guildName: context.guildName,
    guildId: context.guildId,
    memberCount: context.memberCount,
    channelId: channel.id,
    channelName: channel.name ?? "channel",
    userId: context.userId,
    username: context.username,
  });

  const sent = await channel.send(
    cardCreateOptions(
      makeInfoCard("Sticky Message", [{ label: "Notice", value: rendered }]),
    ),
  );

  const updated: StickyRecord = {
    ...record,
    lastMessageId: sent.id,
    messageCount: 0,
    updatedAt: Date.now(),
  };
  await setSticky(services, context.guildId, updated);
  return updated;
}

function resolveTargetChannel(
  interaction: Parameters<CommandDefinition["execute"]>[0],
): SendableChannel | null {
  const targetChannel =
    interaction.options.getChannel("channel") ?? interaction.channel;
  return isSendableTextChannel(targetChannel) ? targetChannel : null;
}

const StickySubcommandHandlers: Record<
  string,
  (
    interaction: Parameters<CommandDefinition["execute"]>[0],
    services: ModuleServices,
    guild: NonNullable<Parameters<CommandDefinition["execute"]>[0]["guild"]>,
    config: ReturnType<typeof StickyConfigSchema.parse>,
  ) => Promise<void>
> = {
  show: async (interaction, services, guild, config) => {
    const stickies = await listStickies(services, guild.id);
    if (stickies.length === 0) {
      await interaction.reply(
        ephemeralCard(
          makeInfoCard("Sticky Messages", [
            {
              label: "Active",
              value: "No sticky messages are configured in this server.",
            },
          ]),
        ),
      );
      return;
    }

    await interaction.reply(
      ephemeralCard(
        makeInfoCard(
          `Sticky Messages (${stickies.length}/${config.maxPerGuild})`,
          stickies.map((entry) => ({
            label: `<#${entry.channelId}> · every ${entry.threshold} msg(s)`,
            value:
              entry.content.length > 140
                ? `${entry.content.slice(0, 137)}...`
                : entry.content,
          })),
        ),
      ),
    );
  },
  reset: async (interaction, services, guild) => {
    const existing = await listStickies(services, guild.id);
    for (const entry of existing) {
      if (entry.lastMessageId) {
        const ch = guild.channels.cache.get(entry.channelId);
        if (isSendableTextChannel(ch)) {
          await ch.messages.delete(entry.lastMessageId).catch(() => undefined);
        }
      }
    }
    const removed = await clearStickies(services, guild.id);
    await interaction.reply(
      ephemeralCard(
        makeSuccessCard("Sticky Messages Reset", [
          { label: "Removed", value: `${removed} sticky message(s) cleared.` },
        ]),
      ),
    );
  },
  remove: async (interaction, services, guild) => {
    const targetChannel = resolveTargetChannel(interaction);
    if (!targetChannel) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Invalid channel", [
            {
              label: "Why",
              value:
                "Target channel must be a text channel I can send messages in.",
            },
          ]),
        ),
      );
      return;
    }
    const existing = await getSticky(services, guild.id, targetChannel.id);
    if (!existing) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("No sticky found", [
            {
              label: "Channel",
              value: `There is no sticky message in <#${targetChannel.id}>.`,
            },
          ]),
        ),
      );
      return;
    }
    if (existing.lastMessageId) {
      await targetChannel.messages
        .delete(existing.lastMessageId)
        .catch(() => undefined);
    }
    await deleteSticky(services, guild.id, targetChannel.id);
    await interaction.reply(
      ephemeralCard(
        makeSuccessCard("Sticky Removed", [
          { label: "Channel", value: `<#${targetChannel.id}>` },
        ]),
      ),
    );
  },
  bump: async (interaction, services, guild) => {
    const targetChannel = resolveTargetChannel(interaction);
    if (!targetChannel) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Invalid channel", [
            {
              label: "Why",
              value:
                "Target channel must be a text channel I can send messages in.",
            },
          ]),
        ),
      );
      return;
    }
    const existing = await getSticky(services, guild.id, targetChannel.id);
    if (!existing) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("No sticky found", [
            {
              label: "Channel",
              value: `There is no sticky message in <#${targetChannel.id}>.`,
            },
          ]),
        ),
      );
      return;
    }
    await withKeyLock(
      services,
      `sticky:${guild.id}:${targetChannel.id}`,
      async () => {
        await repostSticky(services, targetChannel, existing, {
          guildName: guild.name,
          guildId: guild.id,
          memberCount: guild.memberCount,
          userId: interaction.user.id,
          username: interaction.user.username,
        });
      },
      { lockTtlMs: 10_000 },
    );
    await interaction.reply(
      ephemeralCard(
        makeSuccessCard("Sticky Bumped", [
          { label: "Channel", value: `<#${targetChannel.id}>` },
        ]),
      ),
    );
  },
  add: async (interaction, services, guild, config) => {
    const targetChannel = resolveTargetChannel(interaction);
    if (!targetChannel) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Invalid channel", [
            {
              label: "Why",
              value:
                "Target channel must be a text channel I can send messages in.",
            },
          ]),
        ),
      );
      return;
    }
    const content = interaction.options.getString("content", true).trim();
    if (!content) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Empty content", [
            { label: "Why", value: "Sticky message content cannot be empty." },
          ]),
        ),
      );
      return;
    }

    const existing = await getSticky(services, guild.id, targetChannel.id);
    if (!existing) {
      const all = await listStickies(services, guild.id);
      if (all.length >= config.maxPerGuild) {
        await interaction.reply(
          ephemeralCard(
            makeErrorCard("Limit reached", [
              {
                label: "Why",
                value: `This server already has ${all.length}/${config.maxPerGuild} sticky messages.`,
              },
            ]),
          ),
        );
        return;
      }
    }

    const threshold =
      interaction.options.getInteger("threshold") ?? config.defaultThreshold;

    const draft: StickyRecord = {
      channelId: targetChannel.id,
      content,
      lastMessageId: existing?.lastMessageId ?? null,
      threshold,
      messageCount: 0,
      createdBy: interaction.user.id,
      updatedAt: Date.now(),
    };

    await withKeyLock(
      services,
      `sticky:${guild.id}:${targetChannel.id}`,
      async () => {
        await repostSticky(services, targetChannel, draft, {
          guildName: guild.name,
          guildId: guild.id,
          memberCount: guild.memberCount,
          userId: interaction.user.id,
          username: interaction.user.username,
        });
      },
      { lockTtlMs: 10_000 },
    );

    await interaction.reply(
      ephemeralCard(
        makeSuccessCard("Sticky Set", [
          { label: "Channel", value: `<#${targetChannel.id}>` },
          { label: "Re-post", value: `Every ${threshold} message(s)` },
        ]),
      ),
    );
  },
};

const stickyCommand: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("sticky")
    .setDescription("Manage persistent sticky messages in channels")
    .addSubcommand((sub) =>
      sub
        .setName("add")
        .setDescription("Set a sticky message for a channel")
        .addStringOption((opt) =>
          opt
            .setName("content")
            .setDescription("Message content (supports {servername}, {channel}, etc.)")
            .setRequired(true)
            .setMaxLength(2000),
        )
        .addChannelOption((opt) =>
          opt
            .setName("channel")
            .setDescription("Target channel (defaults to current channel)")
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
        )
        .addIntegerOption((opt) =>
          opt
            .setName("threshold")
            .setDescription("Messages before re-posting (1-20)")
            .setMinValue(1)
            .setMaxValue(20),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("remove")
        .setDescription("Remove the sticky message from a channel")
        .addChannelOption((opt) =>
          opt
            .setName("channel")
            .setDescription("Target channel (defaults to current channel)")
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("bump")
        .setDescription("Manually re-post the sticky message at the bottom")
        .addChannelOption((opt) =>
          opt
            .setName("channel")
            .setDescription("Target channel (defaults to current channel)")
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("show")
        .setDescription("List all active sticky messages in this server"),
    )
    .addSubcommand((sub) =>
      sub
        .setName("reset")
        .setDescription("Remove all sticky messages in this server"),
    ),
  aliases: ["sm", "stickymessage"],
  guildOnly: true,
  requiredPermit: "utility.sticky",
  userPermissions: [PermissionFlagsBits.ManageMessages],
  botPermissions: [
    PermissionFlagsBits.SendMessages,
    PermissionFlagsBits.ManageMessages,
  ],
  async execute(interaction, services) {
    const guild = interaction.guild;
    if (!guild) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Server only", [
            { label: "Why", value: "Sticky messages only work inside a server." },
          ]),
        ),
      );
      return;
    }

    const sub = interaction.options.getSubcommand();
    const handler = StickySubcommandHandlers[sub];
    if (!handler) return;
    const config = await readStickyConfig(services, guild.id);
    await handler(interaction, services, guild, config);
  },
};

const onMessageCreate: ListenerDefinition = {
  event: "messageCreate",
  async handler(message: Message, services: ModuleServices) {
    if (!message.guild || message.author.bot || message.webhookId) return;
    if (!services.modules.isEnabled(message.guild.id, ModuleName)) return;

    const existing = await getSticky(
      services,
      message.guild.id,
      message.channelId,
    );
    if (!existing) return;

    const guild = message.guild;
    await withKeyLock(
      services,
      `sticky:${guild.id}:${message.channelId}`,
      async () => {
        const latest = await getSticky(services, guild.id, message.channelId);
        if (!latest) return;

        const nextCount = latest.messageCount + 1;
        if (nextCount < latest.threshold && latest.lastMessageId !== null) {
          await setSticky(services, guild.id, {
            ...latest,
            messageCount: nextCount,
          });
          return;
        }

        if (!isSendableTextChannel(message.channel)) return;
        await repostSticky(services, message.channel, latest, {
          guildName: guild.name,
          guildId: guild.id,
          memberCount: guild.memberCount,
          userId: message.author.id,
          username: message.author.username,
        });
      },
      { lockTtlMs: 10_000 },
    );
  },
};

const onMessageDelete: ListenerDefinition = {
  event: "messageDelete",
  async handler(message: Message | PartialMessage, services: ModuleServices) {
    if (!message.guild) return;
    if (!services.modules.isEnabled(message.guild.id, ModuleName)) return;

    const existing = await getSticky(
      services,
      message.guild.id,
      message.channelId,
    );
    if (!existing || existing.lastMessageId !== message.id) return;

    await setSticky(services, message.guild.id, {
      ...existing,
      lastMessageId: null,
      messageCount: Math.max(0, existing.threshold - 1),
    });
  },
};

const onChannelDelete: ListenerDefinition = {
  event: "channelDelete",
  async handler(channel: GuildBasedChannel, services: ModuleServices) {
    if (!("guild" in channel) || !channel.guild) return;
    await deleteSticky(services, channel.guild.id, channel.id);
  },
};

const stickyModule: ModuleDefinition = defineModule({
  name: ModuleName,
  displayName: "Sticky Messages",
  emoji: "📌",
  description:
    "Pin persistent messages that automatically re-post at the bottom of a channel",
  version: "1.0.0",
  config: StickyConfigSchema,
  commands: [stickyCommand],
  listeners: [onMessageCreate, onMessageDelete, onChannelDelete],
  permitNodes: ["utility.sticky"],
  tasks: [],
  async onLoad(services) {
    services.observability.logger.info(`[${ModuleName}] Module loaded`);
    return [];
  },
  async onUnload(services) {
    services.observability.logger.info(`[${ModuleName}] Module unloaded`);
  },
});

export default stickyModule;
