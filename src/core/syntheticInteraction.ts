import { isSnowflake } from "@lumi/module-kit";
import { type CardReply, cardMessage } from "@lumi/ui";
import {
  ApplicationCommandOptionType,
  type ChatInputCommandInteraction,
  type Message,
  MessageFlags,
} from "discord.js";
import type { RegisteredCommand } from "./modules.js";

const UserMention = /^<@!?(\d+)>$/;
const RoleMention = /^<@&(\d+)>$/;
const ChannelMention = /^<#(\d+)>$/;

interface CommandOption {
  readonly name: string;
  readonly type: number;
  readonly options?: readonly CommandOption[];
}

function idFromValue(value: string | null, pattern: RegExp): string | null {
  if (!value) return null;
  return pattern.exec(value)?.[1] ?? (isSnowflake(value) ? value : null);
}

function acceptsPositional(definition: CommandOption, value: string): boolean {
  switch (definition.type) {
    case ApplicationCommandOptionType.User:
      return UserMention.test(value) || isSnowflake(value);
    case ApplicationCommandOptionType.Channel:
      return ChannelMention.test(value) || isSnowflake(value);
    case ApplicationCommandOptionType.Role:
      return RoleMention.test(value) || isSnowflake(value);
    case ApplicationCommandOptionType.Mentionable:
      return (
        UserMention.test(value) ||
        RoleMention.test(value) ||
        ChannelMention.test(value) ||
        isSnowflake(value)
      );
    default:
      return true;
  }
}

export function createSyntheticInteraction(
  message: Message,
  command: RegisteredCommand,
  args: string[],
  prefix: string,
): ChatInputCommandInteraction {
  const guild = message.guild!;
  const member = message.member;
  const channel = message.channel;
  const commandName = command.data.name;
  let replied = false;
  let deferred = false;
  let replyMessage: Message | undefined;

  const commandJson = command.data.toJSON();
  const topOptions = (("options" in commandJson ? commandJson.options : []) ??
    []) as readonly CommandOption[];
  const group = topOptions.find(
    (option) =>
      option.type === ApplicationCommandOptionType.SubcommandGroup &&
      option.name === args[0],
  );
  const groupOptions = group?.options ?? [];
  const subcommand = group
    ? groupOptions.find(
        (option) =>
          option.type === ApplicationCommandOptionType.Subcommand &&
          option.name === args[1],
      )
    : topOptions.find(
        (option) =>
          option.type === ApplicationCommandOptionType.Subcommand &&
          option.name === args[0],
      );
  const definitions = group
    ? (subcommand?.options ?? [])
    : subcommand
      ? (subcommand.options ?? [])
      : topOptions.filter(
          (option) =>
            option.type !== ApplicationCommandOptionType.Subcommand &&
            option.type !== ApplicationCommandOptionType.SubcommandGroup,
        );
  const rest = group ? args.slice(2) : subcommand ? args.slice(1) : args;
  const values = new Map<string, string>();

  let position = 0;
  for (let defIdx = 0; defIdx < definitions.length; defIdx += 1) {
    const definition = definitions[defIdx]!;
    if (position >= rest.length) break;
    if (!acceptsPositional(definition, rest[position]!)) continue;
    if (
      defIdx === definitions.length - 1 &&
      definition.type === ApplicationCommandOptionType.String
    ) {
      values.set(definition.name, rest.slice(position).join(" "));
      position = rest.length;
      break;
    }
    values.set(definition.name, rest[position]!);
    position += 1;
  }

  const raw = (name: string): string | null => values.get(name) ?? null;
  const resolveUser = (value: string | null) => {
    const id = idFromValue(value, UserMention);
    return id
      ? (message.client.users.cache.get(id) ??
          message.mentions.users.get(id) ??
          null)
      : null;
  };
  const resolveMember = (value: string | null) => {
    const id = idFromValue(value, UserMention);
    return id
      ? (guild.members.cache.get(id) ??
          message.mentions.members?.get(id) ??
          null)
      : null;
  };
  const resolveRole = (value: string | null) => {
    const id = idFromValue(value, RoleMention);
    return id
      ? (guild.roles.cache.get(id) ?? message.mentions.roles.get(id) ?? null)
      : null;
  };
  const resolveChannel = (value: string | null) => {
    const id = idFromValue(value, ChannelMention);
    return id
      ? (guild.channels.cache.get(id) ??
          message.mentions.channels.get(id) ??
          null)
      : null;
  };

  const toMessagePayload = (payload: unknown) => {
    if (
      typeof payload === "object" &&
      payload !== null &&
      "components" in payload
    ) {
      const card = payload as unknown as CardReply;
      return cardMessage({
        ...card,
        flags:
          (card.flags ?? MessageFlags.IsComponentsV2) & ~MessageFlags.Ephemeral,
      });
    }
    return payload as never;
  };

  const synthetic = {
    commandName,
    commandId: `prefix:${commandName}`,
    id: message.id,
    applicationId: message.client.user?.id ?? "",
    user: message.author,
    member,
    guild,
    guildId: guild.id,
    channel,
    channelId: channel.id,
    client: message.client,
    createdAt: message.createdAt,
    createdTimestamp: message.createdTimestamp,
    locale: (guild.preferredLocale ?? "en-US") as never,
    guildLocale: (guild.preferredLocale ?? "en-US") as never,
    sourceMessage: message,
    prefix,
    get replied(): boolean {
      return replied;
    },
    get deferred(): boolean {
      return deferred;
    },
    get ephemeral(): boolean {
      return false;
    },
    get memberPermissions() {
      return member?.permissions ?? null;
    },
    get appPermissions() {
      return guild.members.me?.permissions ?? null;
    },
    isChatInputCommand: () => true,
    isCommand: () => true,
    isRepliable: () => true,
    isButton: () => false,
    isModalSubmit: () => false,
    inGuild: () => true,
    inCachedGuild: () => true,
    inRawGuild: () => false,
    options: {
      data: [],
      resolved: null,
      getSubcommand: () => subcommand?.name ?? null,
      getSubcommandGroup: () => group?.name ?? null,
      getString: raw,
      getInteger: (name: string) => {
        const value = raw(name);
        if (value === null) return null;
        const parsed = Number.parseInt(value, 10);
        return Number.isNaN(parsed) ? null : parsed;
      },
      getNumber: (name: string) => {
        const value = raw(name);
        if (value === null) return null;
        const parsed = Number.parseFloat(value);
        return Number.isNaN(parsed) ? null : parsed;
      },
      getBoolean: (name: string) => {
        const rawValue = raw(name);
        if (rawValue === null) return null;
        const value = rawValue.toLowerCase();
        if (
          value === "true" ||
          value === "yes" ||
          value === "on" ||
          value === "1"
        ) {
          return true;
        }
        if (
          value === "false" ||
          value === "no" ||
          value === "off" ||
          value === "0"
        ) {
          return false;
        }
        return null;
      },
      getUser: (name: string) => resolveUser(raw(name)),
      getMember: (name: string) => resolveMember(raw(name)),
      getChannel: (name: string) => resolveChannel(raw(name)),
      getRole: (name: string) => resolveRole(raw(name)),
      getMentionable: (name: string) => {
        const value = raw(name);
        return (
          resolveUser(value) ??
          resolveMember(value) ??
          resolveRole(value) ??
          resolveChannel(value)
        );
      },
      getAttachment: () => null,
      getMessage: () => null,
      getFocused: () => {
        throw new Error("Not supported in prefix context");
      },
    },
    reply: async (payload: unknown) => {
      replyMessage = await message
        .reply(toMessagePayload(payload))
        .catch(() => undefined);
      replied = true;
      return replyMessage as never;
    },
    deferReply: async () => {
      deferred = true;
    },
    editReply: async (payload: unknown) => {
      if (replyMessage) {
        await replyMessage
          .edit(toMessagePayload(payload))
          .catch(() => undefined);
        return replyMessage as never;
      }
      replyMessage = await message
        .reply(toMessagePayload(payload))
        .catch(() => undefined);
      replied = true;
      return replyMessage as never;
    },
    followUp: async (payload: unknown) => {
      return (await message
        .reply(toMessagePayload(payload))
        .catch(() => undefined)) as never;
    },
    deleteReply: async () => {
      if (replyMessage) {
        await replyMessage.delete().catch(() => undefined);
        replyMessage = undefined;
      }
    },
    fetchReply: async () => {
      if (replyMessage) return replyMessage as never;
      throw new Error("No reply has been sent yet");
    },
  };

  return new Proxy(synthetic, {
    get(target, prop, receiver) {
      if (Reflect.has(target, prop)) {
        return Reflect.get(target, prop, receiver);
      }
      if (Reflect.has(message, prop)) {
        const val = Reflect.get(message, prop);
        return typeof val === "function" ? val.bind(message) : val;
      }
      return undefined;
    },
  }) as unknown as ChatInputCommandInteraction;
}
