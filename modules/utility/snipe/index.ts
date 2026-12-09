import {
  defineModule,
  type ListenerDefinition,
  type ModuleDefinition,
  type ModuleServices,
} from "@lumi/module-kit";
import {
  type Client,
  type Guild,
  type GuildBasedChannel,
  type GuildTextBasedChannel,
  type Message,
  type PartialMessage,
  PermissionFlagsBits,
  type ReadonlyCollection,
  type Snowflake,
} from "discord.js";
import { SnipePermitNode } from "./access.js";
import { editsnipeCommand, snipeCommand } from "./commands.js";
import { clearSnipeConfigCache, readSnipeConfig, SnipeConfigSchema } from "./config.js";
import {
  type SnipeAttachment,
  type SnipeAuthor,
  snipeStore,
} from "./store.js";

function isGuildOnThisProcess(
  client: Client,
  guild: { readonly shardId: number },
): boolean {
  const ids = client.shard?.ids;
  if (!ids || ids.length === 0) return true;
  return ids.includes(guild.shardId);
}

function botCanReadChannel(
  guild: Guild,
  channel: GuildBasedChannel,
): boolean {
  if (!channel.isTextBased()) return false;
  const me = guild.members.me;
  if (!me) return false;
  const permissions = channel.permissionsFor(me);
  return Boolean(
    permissions?.has(PermissionFlagsBits.ViewChannel) &&
      permissions.has(PermissionFlagsBits.ReadMessageHistory),
  );
}

function authorOf(
  message: Message | PartialMessage,
): SnipeAuthor | null {
  const author = message.author;
  return author ? { id: author.id, bot: author.bot } : null;
}

function attachmentsOf(
  message: Message | PartialMessage,
): SnipeAttachment[] {
  return [...message.attachments.values()].map((attachment) => ({
    name: attachment.name,
    url: attachment.url,
    contentType: attachment.contentType ?? null,
  }));
}

const onMessageDelete: ListenerDefinition = {
  event: "messageDelete",
  async handler(message: Message | PartialMessage, services: ModuleServices) {
    if (!message.inGuild()) return;
    if (!isGuildOnThisProcess(services.client, message.guild)) return;

    const guild = message.guild;
    const channel = message.channel as GuildBasedChannel;
    if (!botCanReadChannel(guild, channel)) return;

    const author = authorOf(message);
    if (!author) return;

    const configResult = await readSnipeConfig(services, guild.id);
    if (!configResult.ok) return;

    snipeStore.recordDelete(
      {
        messageId: message.id,
        guildId: guild.id,
        channelId: message.channelId,
        author,
        content: typeof message.content === "string" ? message.content : "",
        attachments: attachmentsOf(message),
        createdAt: message.createdTimestamp,
      },
      configResult.config.maxPerChannel,
    );
  },
};

const onMessageDeleteBulk: ListenerDefinition = {
  event: "messageDeleteBulk",
  async handler(
    messages: ReadonlyCollection<Snowflake, Message | PartialMessage>,
    channel: GuildTextBasedChannel,
    services: ModuleServices,
  ) {
    const guild = channel.guild;
    if (!isGuildOnThisProcess(services.client, guild)) return;
    if (!botCanReadChannel(guild, channel)) return;

    const configResult = await readSnipeConfig(services, guild.id);
    if (!configResult.ok) return;

    const ordered = [...messages.values()].sort(
      (left, right) => left.createdTimestamp - right.createdTimestamp,
    );
    for (const message of ordered) {
      const author = authorOf(message);
      if (!author) continue;
      snipeStore.recordDelete(
        {
          messageId: message.id,
          guildId: guild.id,
          channelId: channel.id,
          author,
          content: typeof message.content === "string" ? message.content : "",
          attachments: attachmentsOf(message),
          createdAt: message.createdTimestamp,
        },
        configResult.config.maxPerChannel,
      );
    }
  },
};

const onMessageUpdate: ListenerDefinition = {
  event: "messageUpdate",
  async handler(
    oldMessage: Message | PartialMessage,
    newMessage: Message | PartialMessage,
    services: ModuleServices,
  ) {
    if (!newMessage.inGuild()) return;
    if (!isGuildOnThisProcess(services.client, newMessage.guild)) return;

    const before = oldMessage.content;
    const after = newMessage.content;
    if (typeof before !== "string" || typeof after !== "string") return;
    if (before === after) return;

    const guild = newMessage.guild;
    const channel = newMessage.channel as GuildBasedChannel;
    if (!botCanReadChannel(guild, channel)) return;

    const author = authorOf(newMessage) ?? authorOf(oldMessage);
    if (!author) return;

    const configResult = await readSnipeConfig(services, guild.id);
    if (!configResult.ok) return;

    snipeStore.recordEdit(
      {
        messageId: newMessage.id,
        guildId: guild.id,
        channelId: newMessage.channelId,
        author,
        content: before,
        afterContent: after,
        attachments: attachmentsOf(newMessage),
        createdAt: newMessage.createdTimestamp,
      },
      configResult.config.maxPerChannel,
    );
  },
};

const snipeModule: ModuleDefinition = defineModule({
  name: "snipe",
  displayName: "Snipe",
  emoji: "🔍",
  description:
    "Inspect recently deleted and edited messages in a channel",
  version: "1.0.0",
  config: SnipeConfigSchema,
  commands: [snipeCommand, editsnipeCommand],
  listeners: [onMessageDelete, onMessageDeleteBulk, onMessageUpdate],
  permitNodes: [SnipePermitNode],
  tasks: [],
  async onUnload(services) {
    snipeStore.clear();
    clearSnipeConfigCache();
    services.observability.logger.info("[snipe] Module unloaded");
  },
});

export default snipeModule;
