import { isDiscordErrorCode, type ModuleServices } from "@lumi/module-kit";
import {
  type CardReply,
  cardCreateOptions,
  cardMessage,
  createActionButton,
  makeErrorCard,
  makeSuccessCard,
  row,
} from "@lumi/ui";
import {
  ButtonStyle,
  type Guild,
  type Message,
  RESTJSONErrorCodes,
} from "discord.js";
import { RoleMenuIds } from "./ids.js";
import {
  buildRoleMenuCard,
  type MenuGroup,
  type MenuOption,
  type RoleMenuStyle,
} from "./ui.js";

export interface PostedMenu {
  readonly channelId: string;
  readonly messageId: string;
}

interface SendableChannel {
  readonly id: string;
  send(options: ReturnType<typeof cardCreateOptions>): Promise<Message>;
}

interface ReadableChannel extends SendableChannel {
  readonly messages: {
    fetch(messageId: string): Promise<Message>;
  };
}

function isSendable(channel: unknown): channel is SendableChannel {
  return Boolean(
    channel &&
    typeof channel === "object" &&
    "id" in channel &&
    "send" in channel &&
    typeof (channel as { send?: unknown }).send === "function",
  );
}

function isReadable(channel: unknown): channel is ReadableChannel {
  if (!isSendable(channel)) return false;
  const messages = (channel as { messages?: unknown }).messages;
  return Boolean(
    messages &&
    typeof messages === "object" &&
    "fetch" in messages &&
    typeof (messages as { fetch?: unknown }).fetch === "function",
  );
}

function validateOptions(options: readonly MenuOption[]): string | null {
  if (options.length === 0) return "This role menu has no options.";
  if (options.length > 25) {
    return "Role menus support at most 25 options.";
  }
  return null;
}

function parseStyle(value: string): RoleMenuStyle {
  return value === "select" ? "select" : "buttons";
}

export async function postRoleMenu(
  services: ModuleServices,
  guild: Guild,
  group: MenuGroup,
  options: readonly MenuOption[],
  style: RoleMenuStyle,
  channel: SendableChannel,
): Promise<PostedMenu | { readonly error: string }> {
  const invalid = validateOptions(options);
  if (invalid) return { error: invalid };

  const card = buildRoleMenuCard(group, options, style, []);
  let message: Message;
  try {
    message = await channel.send(cardCreateOptions(card));
  } catch (error) {
    services.observability?.logger?.warn?.("role menu post failed", {
      guildId: guild.id,
      groupId: group.id,
      channelId: channel.id,
      error,
    });
    return { error: "I could not send the role menu in that channel." };
  }

  try {
    await services.db.roleMenus.createMenuMessage({
      guildId: guild.id,
      groupId: group.id,
      channelId: channel.id,
      messageId: message.id,
      style,
    });
  } catch (error) {
    services.observability?.logger?.warn?.("role menu message record failed", {
      guildId: guild.id,
      groupId: group.id,
      messageId: message.id,
      error,
    });
    await message.delete().catch(() => undefined);
    return { error: "I could not save the role menu message." };
  }

  return { channelId: channel.id, messageId: message.id };
}

export async function refreshRoleMenuMessage(
  services: ModuleServices,
  group: MenuGroup,
  options: readonly MenuOption[],
  record: {
    readonly id: string;
    readonly channelId: string;
    readonly messageId: string;
    readonly style: string;
  },
): Promise<"refreshed" | "deleted" | "skipped"> {
  const channel = await services.client.channels
    .fetch(record.channelId)
    .catch(() => null);
  if (!isReadable(channel)) {
    await services.db.roleMenus.deleteMenuMessage(record.id);
    return "deleted";
  }

  const message = await channel.messages
    .fetch(record.messageId)
    .catch(() => null);
  if (!message) {
    await services.db.roleMenus.deleteMenuMessage(record.id);
    return "deleted";
  }

  if (validateOptions(options)) return "skipped";

  const style = parseStyle(record.style);
  const card = buildRoleMenuCard(group, options, style, []);
  try {
    await message.edit(cardMessage(card));
    return "refreshed";
  } catch (error) {
    if (
      isDiscordErrorCode(
        error,
        RESTJSONErrorCodes.UnknownMessage,
        RESTJSONErrorCodes.UnknownChannel,
      )
    ) {
      await services.db.roleMenus.deleteMenuMessage(record.id);
      return "deleted";
    }
    services.observability?.logger?.warn?.(
      "[role-menus] failed to refresh role menu message",
      { messageId: record.messageId, channelId: record.channelId, error },
    );
    return "skipped";
  }
}

export async function deleteRoleMenuMessage(
  services: ModuleServices,
  record: { readonly channelId: string; readonly messageId: string },
): Promise<void> {
  const channel = await services.client.channels
    .fetch(record.channelId)
    .catch(() => null);
  if (!isReadable(channel)) return;
  const message = await channel.messages
    .fetch(record.messageId)
    .catch(() => null);
  await message?.delete().catch(() => undefined);
}

export function postSuccessCard(
  group: MenuGroup,
  style: RoleMenuStyle,
  channelId: string,
  messageId: string,
  guildId: string,
  optionCount: number,
  userId: string,
): CardReply {
  return makeSuccessCard(
    `🎭 ${group.name}`,
    [
      {
        label: "Posted",
        value: `<#${channelId}> · ${style === "select" ? "Select menu" : "Buttons"}`,
      },
      {
        label: "Message",
        value: `[Open it](https://discord.com/channels/${guildId}/${channelId}/${messageId})`,
      },
      {
        label: "Options",
        value: `${optionCount} role${optionCount === 1 ? "" : "s"}`,
      },
    ],
    {
      subtitle: "Role menu published",
      footer: "Run refresh after changing roles to update every posted copy.",
      separatorAboveActionRows: true,
      actionRows: [
        row(
          createActionButton({
            customId: RoleMenuIds.preview(group.id, userId),
            label: "Preview",
            style: ButtonStyle.Secondary,
          }),
        ),
      ],
    },
  );
}

export function missingChannelCard(): CardReply {
  return makeErrorCard("Channel unavailable", [
    {
      label: "Why",
      value: "I cannot send messages in that channel.",
    },
    {
      label: "Next",
      value: "Pick another channel or give me **Send Messages** there.",
    },
  ]);
}

export type { SendableChannel };
