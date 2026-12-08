import {
  type CommandDefinition,
  defineModule,
  type ListenerDefinition,
  type ModuleDefinition,
  type ModuleServices,
} from "@lumi/module-kit";
import {
  type CardAccent,
  type CardReply,
  type CardRow,
  ephemeralCard,
  makeCard,
  makeErrorCard,
  makeSuccessCard,
  settingsCard,
} from "@lumi/ui";
import {
  type Message,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type VoiceState,
} from "discord.js";

import {
  clearLoggingConfigCache,
  getLoggingConfig,
  isLoggingEnabled,
  type LoggingConfig,
  LoggingConfigKey,
  LoggingConfigSchema,
} from "./config.js";
import { fencedCode, inlineCode } from "./format.js";
import { isIgnored, sendLog } from "./services.js";

async function saveLoggingConfig(
  services: ModuleServices,
  guildId: string,
  config: LoggingConfig,
): Promise<void> {
  await services.config.set(guildId, LoggingConfigKey, config);
  clearLoggingConfigCache(guildId);
}

const EventAccents = {
  message: "success",
  edit: "warning",
  delete: "danger",
  voice: "info",
} as const satisfies Record<string, CardAccent>;

function eventCard(
  category: keyof typeof EventAccents,
  title: string,
  rows: CardRow[],
  footer?: string,
  thumbnailUrl?: string,
): CardReply {
  return makeCard(EventAccents[category], title, [{ rows }], {
    footer,
    thumbnailUrl,
  });
}

type LogChannelKey =
  | "messageLogChannel"
  | "editLogChannel"
  | "deleteLogChannel"
  | "voiceLogChannel";

const LogChannelKeys: Record<string, LogChannelKey> = {
  message: "messageLogChannel",
  edit: "editLogChannel",
  delete: "deleteLogChannel",
  voice: "voiceLogChannel",
};

function logChannelKey(type: string): LogChannelKey | null {
  return LogChannelKeys[type] ?? null;
}

const loggingConfigDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("logging")
    .setDescription("Configure logging channels")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) =>
      s
        .setName("set")
        .setDescription("Set a log channel")
        .addStringOption((o) =>
          o
            .setName("type")
            .setDescription("Log type")
            .setRequired(true)
            .addChoices(
              { name: "Message", value: "message" },
              { name: "Edit", value: "edit" },
              { name: "Delete", value: "delete" },
              { name: "Voice", value: "voice" },
            ),
        )
        .addChannelOption((o) =>
          o
            .setName("channel")
            .setDescription("Channel to log to")
            .setRequired(true),
        ),
    )
    .addSubcommand((s) =>
      s
        .setName("remove")
        .setDescription("Remove a log channel")
        .addStringOption((o) =>
          o
            .setName("type")
            .setDescription("Log type")
            .setRequired(true)
            .addChoices(
              { name: "Message", value: "message" },
              { name: "Edit", value: "edit" },
              { name: "Delete", value: "delete" },
              { name: "Voice", value: "voice" },
            ),
        ),
    )
    .addSubcommand((s) =>
      s
        .setName("ignore")
        .setDescription("Ignore a channel")
        .addChannelOption((o) =>
          o.setName("channel").setDescription("Channel").setRequired(true),
        ),
    )
    .addSubcommand((s) =>
      s
        .setName("unignore")
        .setDescription("Unignore a channel")
        .addChannelOption((o) =>
          o.setName("channel").setDescription("Channel").setRequired(true),
        ),
    )
    .addSubcommand((s) =>
      s.setName("view").setDescription("View current settings"),
    ),
  requiredPermit: "admin.config",
  async execute(interaction, services) {
    const sub = interaction.options.getSubcommand();
    const guildId = interaction.guildId!;
    const config = await getLoggingConfig(services, guildId);

    switch (sub) {
      case "set": {
        const type = interaction.options.getString("type", true);
        const channel = interaction.options.getChannel("channel", true);
        if (!channel || !("guildId" in channel)) {
          await interaction.reply(
            ephemeralCard(
              makeErrorCard("Invalid channel", "Must be a guild text channel"),
            ),
          );
          return;
        }
        const key = logChannelKey(type);
        if (!key) return;
        await saveLoggingConfig(services, guildId, {
          ...config,
          [key]: channel.id,
        });
        await interaction.reply(
          ephemeralCard(
            makeSuccessCard("Log channel set", [
              {
                rows: [
                  { label: "Type", value: type },
                  { label: "Channel", value: `<#${channel.id}>` },
                ],
              },
            ]),
          ),
        );
        break;
      }
      case "remove": {
        const type = interaction.options.getString("type", true);
        const key = logChannelKey(type);
        if (!key) return;
        const nextConfig: LoggingConfig = { ...config };
        delete nextConfig[key];
        await saveLoggingConfig(services, guildId, nextConfig);
        await interaction.reply(
          ephemeralCard(
            makeSuccessCard("Log channel removed", [
              { rows: [{ label: "Type", value: type }] },
            ]),
          ),
        );
        break;
      }
      case "ignore": {
        const channel = interaction.options.getChannel("channel", true);
        if (!channel || !("guildId" in channel)) {
          await interaction.reply(
            ephemeralCard(
              makeErrorCard("Invalid channel", "Must be a guild channel"),
            ),
          );
          return;
        }
        const ignoredChannels = config.ignoredChannels.includes(channel.id)
          ? config.ignoredChannels
          : [...config.ignoredChannels, channel.id];
        await saveLoggingConfig(services, guildId, {
          ...config,
          ignoredChannels,
        });
        await interaction.reply(
          ephemeralCard(
            makeSuccessCard("Channel ignored", [
              { rows: [{ label: "Channel", value: `<#${channel.id}>` }] },
            ]),
          ),
        );
        break;
      }
      case "unignore": {
        const channel = interaction.options.getChannel("channel", true);
        if (!channel || !("guildId" in channel)) {
          await interaction.reply(
            ephemeralCard(
              makeErrorCard("Invalid channel", "Must be a guild channel"),
            ),
          );
          return;
        }
        await saveLoggingConfig(services, guildId, {
          ...config,
          ignoredChannels: config.ignoredChannels.filter(
            (id) => id !== channel.id,
          ),
        });
        await interaction.reply(
          ephemeralCard(
            makeSuccessCard("Channel unignored", [
              { rows: [{ label: "Channel", value: `<#${channel.id}>` }] },
            ]),
          ),
        );
        break;
      }
      case "view": {
        const ignored =
          config.ignoredChannels.map((id) => `<#${id}>`).join(", ") || "None";
        await interaction.reply(
          ephemeralCard(
            settingsCard(
              "📝 Logging",
              "Where each event type is posted",
              [
                {
                  label: "Channels",
                  rows: [
                    {
                      label: "Messages",
                      value: config.messageLogChannel
                        ? `<#${config.messageLogChannel}>`
                        : "Not set",
                    },
                    {
                      label: "Edits",
                      value: config.editLogChannel
                        ? `<#${config.editLogChannel}>`
                        : "Not set",
                    },
                    {
                      label: "Deletes",
                      value: config.deleteLogChannel
                        ? `<#${config.deleteLogChannel}>`
                        : "Not set",
                    },
                    {
                      label: "Voice",
                      value: config.voiceLogChannel
                        ? `<#${config.voiceLogChannel}>`
                        : "Not set",
                    },
                  ],
                },
                { label: "Ignored channels", rows: [ignored] },
              ],
              [],
              { footer: "Set a channel with /logging set" },
            ),
          ),
        );
        break;
      }
    }
  },
};

const onMessageCreateListener: ListenerDefinition = {
  event: "messageCreate",
  async handler(message: Message, services: ModuleServices) {
    if (!message.inGuild() || message.author.bot) return;

    const guildId = message.guildId;
    if (!isLoggingEnabled(services, guildId)) return;
    const config = await getLoggingConfig(services, guildId);

    if (!config.messageLogChannel || isIgnored(message, config)) return;

    const card = eventCard(
      "message",
      "📨 Message sent",
      [
        { label: "Author", value: inlineCode(message.author.tag) },
        { label: "Channel", value: `<#${message.channelId}>` },
        { label: "Content", value: fencedCode(message.content, 1024) },
      ],
      `Message ${message.id} · Guild ${message.guildId}`,
      message.author.displayAvatarURL({ size: 128 }),
    );

    await sendLog(services, config.messageLogChannel, card);
  },
};

const onMessageUpdateListener: ListenerDefinition = {
  event: "messageUpdate",
  async handler(
    oldMessage: Message,
    newMessage: Message,
    services: ModuleServices,
  ) {
    if (!newMessage.inGuild() || newMessage.author?.bot) return;
    if (oldMessage.content === newMessage.content) return;

    const guildId = newMessage.guildId;
    if (!isLoggingEnabled(services, guildId)) return;
    const config = await getLoggingConfig(services, guildId);

    if (!config.editLogChannel || isIgnored(newMessage, config)) return;

    const authorField = newMessage.author
      ? inlineCode(newMessage.author.tag)
      : "Unknown (uncached)";

    const card = eventCard(
      "edit",
      "✏️ Message edited",
      [
        { label: "Author", value: authorField },
        { label: "Channel", value: `<#${newMessage.channelId}>` },
        { label: "Before", value: fencedCode(oldMessage.content ?? "", 512) },
        { label: "After", value: fencedCode(newMessage.content ?? "", 512) },
      ],
      `Message ${newMessage.id} · Guild ${newMessage.guildId}`,
      newMessage.author?.displayAvatarURL({ size: 128 }),
    );

    await sendLog(services, config.editLogChannel, card);
  },
};

const onMessageDeleteListener: ListenerDefinition = {
  event: "messageDelete",
  async handler(message: Message, services: ModuleServices) {
    if (!message.inGuild() || message.author?.bot) return;

    const guildId = message.guildId;
    if (!isLoggingEnabled(services, guildId)) return;
    const config = await getLoggingConfig(services, guildId);

    if (!config.deleteLogChannel || isIgnored(message, config)) return;

    const authorField = message.author
      ? inlineCode(message.author.tag)
      : "Unknown (uncached)";

    const card = eventCard(
      "delete",
      "🗑️ Message deleted",
      [
        { label: "Author", value: authorField },
        { label: "Channel", value: `<#${message.channelId}>` },
        { label: "Content", value: fencedCode(message.content ?? "", 1024) },
      ],
      `Message ${message.id} · Guild ${message.guildId}`,
      message.author?.displayAvatarURL({ size: 128 }),
    );

    await sendLog(services, config.deleteLogChannel, card);
  },
};

const onVoiceStateListener: ListenerDefinition = {
  event: "voiceStateUpdate",
  async handler(
    oldState: VoiceState,
    newState: VoiceState,
    services: ModuleServices,
  ) {
    const guildId = newState.guild?.id ?? oldState.guild?.id;
    if (!guildId) return;

    if (!isLoggingEnabled(services, guildId)) return;
    const config = await getLoggingConfig(services, guildId);
    if (!config.voiceLogChannel) return;

    const member = newState.member ?? oldState.member;
    if (!member) return;

    if (!oldState.channelId && newState.channelId) {
      const rows: CardRow[] = [
        { label: "Member", value: member.user.tag },
        { label: "Channel", value: `<#${newState.channelId}>` },
      ];
      const connected = newState.channel?.members.size;
      if (connected !== undefined) {
        rows.push({ label: "Members now", value: String(connected) });
      }
      await sendLog(
        services,
        config.voiceLogChannel,
        eventCard(
          "voice",
          "🔊 Voice joined",
          rows,
          `Member ${member.id} · Guild ${guildId}`,
          member.user.displayAvatarURL({ size: 128 }),
        ),
      );
    } else if (oldState.channelId && !newState.channelId) {
      const rows: CardRow[] = [
        { label: "Member", value: member.user.tag },
        { label: "Channel", value: `<#${oldState.channelId}>` },
      ];
      const connected = oldState.channel?.members.size;
      if (connected !== undefined) {
        rows.push({ label: "Members left", value: String(connected) });
      }
      await sendLog(
        services,
        config.voiceLogChannel,
        eventCard(
          "voice",
          "🔇 Voice left",
          rows,
          `Member ${member.id} · Guild ${guildId}`,
          member.user.displayAvatarURL({ size: 128 }),
        ),
      );
    } else if (oldState.channelId !== newState.channelId) {
      await sendLog(
        services,
        config.voiceLogChannel,
        eventCard(
          "voice",
          "🔄 Voice moved",
          [
            { label: "Member", value: member.user.tag },
            { label: "From", value: `<#${oldState.channelId}>` },
            { label: "To", value: `<#${newState.channelId}>` },
          ],
          `Member ${member.id} · Guild ${guildId}`,
          member.user.displayAvatarURL({ size: 128 }),
        ),
      );
    }
  },
};

const loggingModule: ModuleDefinition = defineModule({
  name: "logs",
  displayName: "Logging",
  emoji: "📝",
  description: "Message, edit, delete, voice, and moderation logging",
  version: "2.0.0",
  config: LoggingConfigSchema,
  commands: [loggingConfigDef],
  listeners: [
    onMessageCreateListener,
    onMessageUpdateListener,
    onMessageDeleteListener,
    onVoiceStateListener,
  ],
  tasks: [],
  async onLoad(services) {
    services.observability.logger.info("[logging] Module loaded");
    return [];
  },
  async onUnload(services) {
    clearLoggingConfigCache();
    services.observability.logger.info("[logging] Module unloaded");
  },
});

export default loggingModule;
