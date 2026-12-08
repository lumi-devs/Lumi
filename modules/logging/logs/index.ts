import {
  defineModule,
  type ListenerDefinition,
  type ModuleDefinition,
  type ModuleServices,
} from "@lumi/module-kit";
import { type CardAccent, type CardReply, type CardRow, makeCard } from "@lumi/ui";
import { type Message, type VoiceState } from "discord.js";

import {
  getLoggingConfig,
  isLoggingEnabled,
  LoggingConfigSchema,
} from "./config.js";
import { fencedCode, inlineCode } from "./format.js";
import { isIgnored, sendLog } from "./services.js";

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
  commands: [],
  listeners: [
    onMessageCreateListener,
    onMessageUpdateListener,
    onMessageDeleteListener,
    onVoiceStateListener,
  ],
  tasks: [],
  async onUnload(services) {
    services.observability.logger.info("[logging] Module unloaded");
  },
});

export default loggingModule;
