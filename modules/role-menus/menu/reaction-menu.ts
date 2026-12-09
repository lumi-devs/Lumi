import {
  type ModuleServices,
  mapWithConcurrency,
  resolveBotMember,
  resolveManageableRole,
} from "@lumi/module-kit";
import {
  cardCreateOptions,
  cardMessage,
  ephemeralCard,
  makeCard,
  makeErrorCard,
  makeSuccessCard,
} from "@lumi/ui";
import {
  type ChatInputCommandInteraction,
  type Guild,
  type Message,
  type MessageCreateOptions,
  PermissionFlagsBits,
} from "discord.js";
import { emojiKeyFromReaction, parseEmojiString } from "./emoji.js";
import {
  deleteReactionMenu,
  deleteReactionMenusForGroup,
  listReactionMenusForGroup,
  loadReactionMenu,
  type ReactionBinding,
  type ReactionMenuRecord,
  saveReactionMenu,
} from "./reaction-store.js";
import type { GroupRecord } from "./service.js";
import type { MenuOption } from "./ui.js";

const MessageLinkPattern =
  /^https?:\/\/(?:www\.)?discord(?:app)?\.com\/channels\/(\d+)\/(\d+)\/(\d+)$/;
const ReactionConcurrency = 4;

interface MessageReference {
  readonly guildId: string;
  readonly channelId: string;
  readonly messageId: string;
}

interface ReadableChannel {
  readonly id: string;
  readonly messages: {
    fetch(messageId: string): Promise<Message>;
  };
}

interface SendableChannel {
  send(options: MessageCreateOptions): Promise<Message>;
}

function isSendableChannel(value: unknown): value is SendableChannel {
  if (!value || typeof value !== "object") return false;
  return (
    "send" in value &&
    typeof (value as { send?: unknown }).send === "function"
  );
}

function parseMessageReference(
  raw: string | null,
  guildId: string,
  channelId: string | null,
): MessageReference | { readonly error: string } | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;

  const link = MessageLinkPattern.exec(trimmed);
  if (link) {
    if (link[1] !== guildId) {
      return { error: "That message link belongs to another server." };
    }
    return {
      guildId: link[1],
      channelId: link[2]!,
      messageId: link[3]!,
    };
  }

  if (!/^\d{17,20}$/.test(trimmed)) {
    return { error: "Provide a message ID or a full Discord message link." };
  }
  if (!channelId) {
    return { error: "Choose the channel that contains that message." };
  }
  return { guildId, channelId, messageId: trimmed };
}

function isReadableChannel(value: unknown): value is ReadableChannel {
  if (!value || typeof value !== "object") return false;
  const messages = (value as { messages?: unknown }).messages;
  return Boolean(
    messages &&
    typeof messages === "object" &&
    "fetch" in messages &&
    typeof (messages as { fetch?: unknown }).fetch === "function",
  );
}

function reactionLegendCard(group: GroupRecord) {
  return makeCard(
    "info",
    `🎭 ${group.name}`,
    [
      {
        rows: [
          group.description ??
            "React with an emoji below to claim its role.",
        ],
      },
      {
        label: `Roles · ${group.options.length}`,
        rows: group.options.map(
          (option) => `${option.emoji ?? "•"} <@&${option.roleId}>`,
        ),
      },
    ],
    {
      subtitle: "Reaction roles",
      footer: "Add a reaction to claim the role; remove it to drop the role.",
    },
  );
}

function bindingLines(
  bindings: readonly ReactionBinding[],
  options: readonly MenuOption[],
): string[] {
  const byId = new Map(options.map((option) => [option.id, option]));
  return bindings.map((binding) => {
    const option = byId.get(binding.optionId);
    return `${option?.emoji ?? binding.emoji} <@&${binding.roleId}>`;
  });
}

function bindingFromOptions(
  group: GroupRecord,
): { bindings: ReactionBinding[] } | { error: string } {
  if (group.options.length === 0) {
    return { error: "This role menu has no roles to bind." };
  }

  const missing = group.options.filter((option) => !option.emoji);
  if (missing.length > 0) {
    return {
      error: `Every option needs an emoji before it can be a reaction. Missing: ${missing
        .map((option) => `**${option.label}**`)
        .join(", ")}.`,
    };
  }

  const bindings: ReactionBinding[] = [];
  const seen = new Set<string>();
  for (const option of group.options) {
    const emoji = parseEmojiString(option.emoji ?? "");
    if (!emoji) {
      return {
        error: `**${option.label}** has an emoji I cannot read. Use a unicode emoji or \`<:name:id>\`.`,
      };
    }
    if (seen.has(emoji)) {
      return {
        error: `Two options use the same emoji (${option.emoji}). Each reaction must be unique.`,
      };
    }
    seen.add(emoji);
    bindings.push({
      emoji,
      optionId: option.id,
      roleId: option.roleId,
    });
  }
  return { bindings };
}

async function validateRoles(
  guild: Guild,
  bindings: readonly ReactionBinding[],
  options: readonly MenuOption[],
): Promise<string | null> {
  const byId = new Map(options.map((option) => [option.id, option]));
  const results = await mapWithConcurrency(
    bindings,
    ReactionConcurrency,
    async (binding) => {
      const option = byId.get(binding.optionId);
      const resolved = await resolveManageableRole(guild, binding.roleId);
      if (!resolved.ok) {
        return `${option?.label ?? binding.roleId}: ${resolved.reason}`;
      }
      return null;
    },
  );
  const failures = results.filter((reason): reason is string => reason !== null);
  return failures.length > 0 ? failures.join("\n") : null;
}

export async function removeBotReactionForEmoji(
  message: Message,
  emoji: string,
  botId: string,
): Promise<void> {
  const reaction = message.reactions.cache.find(
    (entry) => emojiKeyFromReaction(entry.emoji) === emoji,
  );
  await reaction?.users.remove(botId).catch(() => undefined);
}

async function removeBotReactions(
  message: Message,
  bindings: readonly ReactionBinding[],
  botId: string,
): Promise<void> {
  for (const binding of bindings) {
    await removeBotReactionForEmoji(message, binding.emoji, botId);
  }
}

export async function createReactionMenu(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
  group: GroupRecord,
): Promise<void> {
  const guild = interaction.guild;
  if (!guild) return;
  const me = await resolveBotMember(guild);
  if (!me) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard("Unavailable", "I cannot inspect my server member."),
      ),
    );
    return;
  }
  if (!me.permissions.has(PermissionFlagsBits.ManageRoles)) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Missing permissions",
          "I need **Manage Roles** to grant the roles behind reactions.",
        ),
      ),
    );
    return;
  }
  if (!me.permissions.has(PermissionFlagsBits.AddReactions)) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Missing permissions",
          "I need **Add Reactions** to set up the menu reactions.",
        ),
      ),
    );
    return;
  }

  const bindingResult = bindingFromOptions(group);
  if ("error" in bindingResult) {
    await interaction.reply(
      ephemeralCard(makeErrorCard("Cannot bind reactions", bindingResult.error)),
    );
    return;
  }
  const { bindings } = bindingResult;

  const roleProblem = await validateRoles(guild, bindings, group.options);
  if (roleProblem) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard("Role hierarchy problem", [
          { rows: [roleProblem] },
          {
            rows: [
              "Move my role above those roles, then try again.",
            ],
          },
        ]),
      ),
    );
    return;
  }

  const requestedChannel = interaction.options.getChannel("channel");
  const channelRef = requestedChannel ?? interaction.channel;
  const reference = parseMessageReference(
    interaction.options.getString("message"),
    guild.id,
    channelRef?.id ?? null,
  );
  if (reference && "error" in reference) {
    await interaction.reply(
      ephemeralCard(makeErrorCard("Invalid message", reference.error)),
    );
    return;
  }

  const channelId = reference?.channelId ?? channelRef?.id ?? null;
  if (!channelId) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard("No channel", "Choose a channel for the reaction menu."),
      ),
    );
    return;
  }
  const channel =
    guild.channels.cache.get(channelId) ??
    (await guild.channels.fetch(channelId).catch(() => null));
  if (!isReadableChannel(channel)) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Channel unavailable",
          "I cannot read messages in that channel.",
        ),
      ),
    );
    return;
  }

  let message: Message | null = null;
  let created = false;
  if (reference) {
    message = await channel.messages.fetch(reference.messageId).catch(() => null);
    if (!message) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Message missing",
            "I could not find that message in the selected channel.",
          ),
        ),
      );
      return;
    }
    const existing = await loadReactionMenu(services, guild.id, message.id);
    if (existing) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Already bound",
            "That message already has a reaction role menu.",
          ),
        ),
      );
      return;
    }
  } else {
    if (!isSendableChannel(channel)) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Channel unavailable",
            "I cannot send the reaction menu in that channel.",
          ),
        ),
      );
      return;
    }
    message = await channel
      .send(cardCreateOptions(reactionLegendCard(group)))
      .catch(() => null);
    if (!message) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Could not post the menu",
            "Check my **Send Messages** permission in that channel.",
          ),
        ),
      );
      return;
    }
    created = true;
  }

  const record: ReactionMenuRecord = {
    guildId: guild.id,
    groupId: group.id,
    channelId,
    messageId: message.id,
    created,
    bindings,
  };
  await saveReactionMenu(services, record);

  const added: string[] = [];
  let reactionError: unknown = null;
  for (const binding of bindings) {
    const option = group.options.find(
      (entry) => entry.id === binding.optionId,
    );
    try {
      await message.react(option?.emoji ?? binding.emoji);
      added.push(binding.emoji);
    } catch (error) {
      reactionError = error;
      break;
    }
  }

  if (reactionError) {
    services.observability?.logger?.warn?.(
      "reaction role setup failed",
      { guildId: guild.id, messageId: message.id, error: reactionError },
    );
    await removeBotReactions(message, bindings, me.id);
    await deleteReactionMenu(services, guild.id, message.id);
    if (created) await message.delete().catch(() => undefined);
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Could not add reactions",
          "Check my **Add Reactions** permission and try again.",
        ),
      ),
    );
    return;
  }

  await interaction.reply(
    ephemeralCard(
      makeSuccessCard(`🎭 ${group.name}`, [
        {
          rows: [
            {
              label: "Message",
              value: `[Open it](https://discord.com/channels/${guild.id}/${channelId}/${message.id})`,
            },
            {
              label: "How it works",
              value:
                "Adding a reaction grants its role; removing it takes the role back.",
            },
          ],
        },
        {
          label: "Bindings",
          rows: bindingLines(bindings, group.options),
        },
      ], {
        subtitle: "Reaction menu created",
        footer: "Run `/role-menu refresh` after changing the group's roles.",
      }),
    ),
  );
}

export async function clearReactionMenus(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
  group: GroupRecord,
): Promise<void> {
  const records = await listReactionMenusForGroup(
    services,
    group.guildId,
    group.id,
  );
  const botId = services.client.user?.id ?? "";
  for (const record of records) {
    const channel = await services.client.channels
      .fetch(record.channelId)
      .catch(() => null);
    if (!isReadableChannel(channel)) {
      await deleteReactionMenu(services, group.guildId, record.messageId);
      continue;
    }
    const message = await channel.messages
      .fetch(record.messageId)
      .catch(() => null);
    if (message) {
      await removeBotReactions(message, record.bindings, botId);
      if (record.created) await message.delete().catch(() => undefined);
    }
    await deleteReactionMenu(services, group.guildId, record.messageId);
  }

  await interaction.reply(
    ephemeralCard(
      makeSuccessCard(`🎭 ${group.name}`, [
        {
          label: "Removed reaction menus",
          value: `${records.length}`,
        },
        {
          label: "Member roles",
          value: "Roles already claimed are left untouched.",
        },
      ], { subtitle: "Reaction bindings cleared" }),
    ),
  );
}

export async function pruneReactionBindingForRole(
  services: ModuleServices,
  guildId: string,
  groupId: string,
  roleId: string,
): Promise<void> {
  const records = await listReactionMenusForGroup(services, guildId, groupId);
  const botId = services.client.user?.id ?? "";
  for (const record of records) {
    const removed = record.bindings.filter(
      (binding) => binding.roleId === roleId,
    );
    if (removed.length === 0) continue;
    const bindings = record.bindings.filter(
      (binding) => binding.roleId !== roleId,
    );

    const channel = await services.client.channels
      .fetch(record.channelId)
      .catch(() => null);
    const message = isReadableChannel(channel)
      ? await channel.messages.fetch(record.messageId).catch(() => null)
      : null;
    if (message) {
      await removeBotReactions(message, removed, botId);
      if (bindings.length === 0 && record.created) {
        await message.delete().catch(() => undefined);
      }
    }

    if (bindings.length === 0) {
      await deleteReactionMenu(services, guildId, record.messageId);
      continue;
    }
    await saveReactionMenu(services, { ...record, bindings });
  }
}

export async function deleteReactionMenusForDeletedGroup(
  services: ModuleServices,
  guildId: string,
  groupId: string,
): Promise<number> {
  const records = await deleteReactionMenusForGroup(
    services,
    guildId,
    groupId,
  );
  const botId = services.client.user?.id ?? "";
  for (const record of records) {
    const channel = await services.client.channels
      .fetch(record.channelId)
      .catch(() => null);
    if (!isReadableChannel(channel)) continue;
    const message = await channel.messages
      .fetch(record.messageId)
      .catch(() => null);
    if (!message) continue;
    await removeBotReactions(message, record.bindings, botId);
    if (record.created) await message.delete().catch(() => undefined);
  }
  return records.length;
}

export async function refreshReactionMenusForGroup(
  services: ModuleServices,
  group: GroupRecord,
): Promise<{ refreshed: number; deleted: number; skipped: number }> {
  const records = await listReactionMenusForGroup(
    services,
    group.guildId,
    group.id,
  );
  const botId = services.client.user?.id ?? "";
  let refreshed = 0;
  let deleted = 0;
  let skipped = 0;

  for (const record of records) {
    const channel = await services.client.channels
      .fetch(record.channelId)
      .catch(() => null);
    if (!isReadableChannel(channel)) {
      await deleteReactionMenu(services, group.guildId, record.messageId);
      deleted += 1;
      continue;
    }
    const message = await channel.messages
      .fetch(record.messageId)
      .catch(() => null);
    if (!message) {
      await deleteReactionMenu(services, group.guildId, record.messageId);
      deleted += 1;
      continue;
    }

    const bindings = group.options
      .map((option) => {
        const emoji = option.emoji ? parseEmojiString(option.emoji) : null;
        return emoji
          ? { emoji, optionId: option.id, roleId: option.roleId }
          : null;
      })
      .filter((binding): binding is ReactionBinding => binding !== null);

    if (bindings.length === 0) {
      if (record.created) await message.delete().catch(() => undefined);
      await deleteReactionMenu(services, group.guildId, record.messageId);
      deleted += 1;
      continue;
    }

    if (record.created) {
      await message
        .edit(cardMessage(reactionLegendCard(group)))
        .catch(() => undefined);
    }

    const desired = new Set(bindings.map((binding) => binding.emoji));
    for (const existing of record.bindings) {
      if (!desired.has(existing.emoji)) {
        await removeBotReactionForEmoji(message, existing.emoji, botId);
      }
    }
    for (const binding of bindings) {
      const present = message.reactions.cache.some(
        (entry) => emojiKeyFromReaction(entry.emoji) === binding.emoji,
      );
      if (present) continue;
      const option = group.options.find(
        (entry) => entry.id === binding.optionId,
      );
      await message
        .react(option?.emoji ?? binding.emoji)
        .catch(() => undefined);
    }

    await saveReactionMenu(services, {
      ...record,
      bindings,
    });
    refreshed += 1;
  }

  const withoutEmoji = group.options.filter((option) => !option.emoji).length;
  if (withoutEmoji > 0) skipped = withoutEmoji;
  return { refreshed, deleted, skipped };
}
