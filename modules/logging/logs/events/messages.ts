import type { CardRow } from "@lumi/ui";
import {
  AuditLogEvent,
  type GuildTextBasedChannel,
  type Message,
  type PartialMessage,
  type ReadonlyCollection,
  type Snowflake,
} from "discord.js";
import { isGuildOnThisProcess } from "../../../shared/guards.js";
import {
  fencedCode,
  inlineCode,
  singleLine,
} from "../../../shared/markdown.js";

import { findAuditEntry } from "../audit.js";
import {
  isIgnoredChannel,
  type LogRoute,
  resolveEventRoute,
} from "../config.js";
import {
  boundedList,
  channelRef,
  type GuildInfo,
  type LogCardModel,
  logCard,
  renderLogCard,
  row,
  userRef,
} from "../format.js";
import { logListener } from "../listeners.js";
import { logRuntime } from "../runtime.js";

const MaxMessageContent = 1024;
const MaxEditContent = 512;
const MaxBulkEntries = 3;

function guildInfo(guild: { id: string; name: string }): GuildInfo {
  return { id: guild.id, name: guild.name };
}

function attachmentValue(
  names: readonly string[],
  count: number,
): string | null {
  if (count === 0) return null;
  const listed = boundedList(names, 5, (name) =>
    inlineCode(singleLine(name, 60)),
  );
  return listed ? `${count} · ${listed}` : String(count);
}

export interface MessageCreateInput {
  readonly guild: GuildInfo;
  readonly channelId: string;
  readonly messageId: string;
  readonly authorId: string;
  readonly content: string;
  readonly attachmentNames?: readonly string[] | undefined;
  readonly attachmentCount?: number | undefined;
  readonly avatarUrl?: string | null | undefined;
  readonly at?: Date | undefined;
}

export function messageCreateCard(input: MessageCreateInput): LogCardModel {
  return logCard({
    accent: "success",
    title: "Message sent",
    guild: input.guild,
    target: row("Author", userRef(input.authorId)),
    details: [
      row("Channel", channelRef(input.channelId)),
      row("Message", inlineCode(input.messageId)),
      row("Content", fencedCode(input.content, MaxMessageContent)),
      row(
        "Attachments",
        attachmentValue(
          input.attachmentNames ?? [],
          input.attachmentCount ?? 0,
        ),
      ),
    ],
    thumbnailUrl: input.avatarUrl ?? undefined,
    at: input.at,
  });
}

export interface MessageEditInput {
  readonly guild: GuildInfo;
  readonly channelId: string;
  readonly messageId: string;
  readonly authorId: string;
  readonly before: string | null;
  readonly after: string;
  readonly avatarUrl?: string | null | undefined;
  readonly at?: Date | undefined;
}

export function messageEditCard(input: MessageEditInput): LogCardModel {
  return logCard({
    accent: "warning",
    title: "Message edited",
    guild: input.guild,
    target: row("Author", userRef(input.authorId)),
    details: [
      row("Channel", channelRef(input.channelId)),
      row("Message", inlineCode(input.messageId)),
      row(
        "Before",
        input.before === null
          ? "*Not cached*"
          : fencedCode(input.before, MaxEditContent),
      ),
      row("After", fencedCode(input.after, MaxEditContent)),
    ],
    thumbnailUrl: input.avatarUrl ?? undefined,
    at: input.at,
  });
}

export interface MessageDeleteInput {
  readonly guild: GuildInfo;
  readonly channelId: string;
  readonly messageId: string;
  readonly authorId: string | null;
  readonly content: string | null;
  readonly attachmentNames?: readonly string[] | undefined;
  readonly attachmentCount?: number | undefined;
  readonly avatarUrl?: string | null | undefined;
  readonly at?: Date | undefined;
}

export function messageDeleteCard(input: MessageDeleteInput): LogCardModel {
  return logCard({
    accent: "danger",
    title: "Message deleted",
    guild: input.guild,
    target: input.authorId
      ? row("Author", userRef(input.authorId))
      : row("Author", "*Unknown (uncached)*"),
    details: [
      row("Channel", channelRef(input.channelId)),
      row("Message", inlineCode(input.messageId)),
      row(
        "Content",
        input.content === null
          ? "*Not cached*"
          : fencedCode(input.content, MaxMessageContent),
      ),
      row(
        "Attachments",
        attachmentValue(
          input.attachmentNames ?? [],
          input.attachmentCount ?? 0,
        ),
      ),
    ],
    thumbnailUrl: input.avatarUrl ?? undefined,
    at: input.at,
  });
}

export interface BulkDeleteEntry {
  readonly authorId: string | null;
  readonly content: string | null;
}

export interface MessageBulkDeleteInput {
  readonly guild: GuildInfo;
  readonly channelId: string;
  readonly count: number;
  readonly entries: readonly BulkDeleteEntry[];
  readonly actorId?: string | null | undefined;
  readonly reason?: string | null | undefined;
  readonly at?: Date | undefined;
}

export function messageBulkDeleteCard(
  input: MessageBulkDeleteInput,
): LogCardModel {
  const shown = input.entries.slice(0, MaxBulkEntries);
  const remaining = input.entries.length - shown.length;
  const details: CardRow[] = shown.map((entry, index) => ({
    value: `**${index + 1}.** ${
      entry.authorId ? userRef(entry.authorId) : "*Unknown author*"
    } — ${
      entry.content === null
        ? "*Not cached*"
        : inlineCode(singleLine(entry.content, 80))
    }`,
  }));
  if (remaining > 0) {
    details.push({ value: `-# ${remaining} more not shown.` });
  }
  return logCard({
    accent: "danger",
    title: "Messages bulk deleted",
    guild: input.guild,
    target: row("Channel", channelRef(input.channelId)),
    actorId: input.actorId,
    reason: input.reason,
    details: [row("Deleted", String(input.count)), ...details],
    at: input.at,
  });
}

function messageAttachments(message: Message | PartialMessage): {
  names: string[];
  count: number;
} {
  const names = [...message.attachments.values()].map(
    (attachment) => attachment.name,
  );
  return { names, count: message.attachments.size };
}

function isLoggableMessage(
  route: LogRoute | null,
  channelId: string,
): route is LogRoute {
  return Boolean(route && !isIgnoredChannel(route.config, channelId));
}

export const onMessageCreate = logListener<[Message]>(
  "messageCreate",
  async (message, services) => {
    if (!message.inGuild() || message.author.bot) return;
    if (!isGuildOnThisProcess(services.client, message.guild)) return;

    const route = await resolveEventRoute(
      services,
      message.guildId,
      "messageCreate",
    );
    if (!isLoggableMessage(route, message.channelId)) return;
    if (!logRuntime.claim(`messageCreate:${message.guildId}:${message.id}`)) {
      return;
    }

    const attachments = messageAttachments(message);
    await logRuntime.send(
      services,
      message.guildId,
      route.channelId,
      renderLogCard(
        messageCreateCard({
          guild: guildInfo(message.guild),
          channelId: message.channelId,
          messageId: message.id,
          authorId: message.author.id,
          content: message.content,
          attachmentNames: attachments.names,
          attachmentCount: attachments.count,
          avatarUrl: message.author.displayAvatarURL({ size: 128 }),
        }),
      ),
    );
  },
);

export const onMessageUpdate = logListener<[Message | PartialMessage, Message]>(
  "messageUpdate",
  async (oldMessage, newMessage, services) => {
    if (!newMessage.inGuild() || !newMessage.author || newMessage.author.bot) {
      return;
    }
    if (oldMessage.content === newMessage.content) return;
    if (!isGuildOnThisProcess(services.client, newMessage.guild)) return;

    const route = await resolveEventRoute(
      services,
      newMessage.guildId,
      "messageEdit",
    );
    if (!isLoggableMessage(route, newMessage.channelId)) return;
    if (
      !logRuntime.claim(
        `messageEdit:${newMessage.guildId}:${newMessage.id}:${newMessage.editedTimestamp ?? 0}`,
      )
    ) {
      return;
    }

    const before =
      typeof oldMessage.content === "string" ? oldMessage.content : null;
    await logRuntime.send(
      services,
      newMessage.guildId,
      route.channelId,
      renderLogCard(
        messageEditCard({
          guild: guildInfo(newMessage.guild),
          channelId: newMessage.channelId,
          messageId: newMessage.id,
          authorId: newMessage.author.id,
          before,
          after: newMessage.content,
          avatarUrl: newMessage.author.displayAvatarURL({ size: 128 }),
        }),
      ),
    );
  },
);

export const onMessageDelete = logListener<[Message | PartialMessage]>(
  "messageDelete",
  async (message, services) => {
    if (!message.inGuild() || message.author?.bot) return;
    if (!isGuildOnThisProcess(services.client, message.guild)) return;

    const route = await resolveEventRoute(
      services,
      message.guildId,
      "messageDelete",
    );
    if (!isLoggableMessage(route, message.channelId)) return;
    if (!logRuntime.claim(`messageDelete:${message.guildId}:${message.id}`)) {
      return;
    }

    const attachments = messageAttachments(message);
    await logRuntime.send(
      services,
      message.guildId,
      route.channelId,
      renderLogCard(
        messageDeleteCard({
          guild: guildInfo(message.guild),
          channelId: message.channelId,
          messageId: message.id,
          authorId: message.author?.id ?? null,
          content: typeof message.content === "string" ? message.content : null,
          attachmentNames: attachments.names,
          attachmentCount: attachments.count,
          avatarUrl: message.author?.displayAvatarURL({ size: 128 }),
        }),
      ),
    );
  },
);

export const onMessageDeleteBulk = logListener<
  [
    ReadonlyCollection<Snowflake, Message<true> | PartialMessage<true>>,
    GuildTextBasedChannel,
  ]
>("messageDeleteBulk", async (messages, channel, services) => {
  if (!isGuildOnThisProcess(services.client, channel.guild)) return;
  if (messages.size === 0) return;

  const route = await resolveEventRoute(
    services,
    channel.guild.id,
    "messageBulkDelete",
  );
  if (!isLoggableMessage(route, channel.id)) return;

  const firstId = messages.first()?.id ?? "unknown";
  if (
    !logRuntime.claim(
      `messageBulkDelete:${channel.guild.id}:${channel.id}:${firstId}:${messages.size}`,
    )
  ) {
    return;
  }
  logRuntime.claimMany(
    [...messages.keys()].map((id) => `messageDelete:${channel.guild.id}:${id}`),
  );

  const entry = await findAuditEntry(
    services,
    channel.guild,
    AuditLogEvent.MessageBulkDelete,
    channel.id,
  );
  const entries = [...messages.values()].map((message) => ({
    authorId: message.author?.id ?? null,
    content: typeof message.content === "string" ? message.content : null,
  }));

  await logRuntime.send(
    services,
    channel.guild.id,
    route.channelId,
    renderLogCard(
      messageBulkDeleteCard({
        guild: guildInfo(channel.guild),
        channelId: channel.id,
        count: messages.size,
        entries,
        actorId: entry?.executorId ?? null,
        reason: entry?.reason ?? null,
      }),
    ),
  );
});
