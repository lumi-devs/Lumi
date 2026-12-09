import {
  type ListenerDefinition,
  type ModuleServices,
  resolveManageableRole,
  type TaskDefinition,
} from "@lumi/module-kit";
import type { Guild, Message, MessageReaction, User } from "discord.js";
import { emojiKeyFromReaction } from "./emoji.js";
import { removeBotReactionForEmoji } from "./reaction-menu.js";
import {
  deleteReactionMenu,
  listReactionMenus,
  loadReactionMenu,
  type ReactionBinding,
  type ReactionMenuRecord,
  saveReactionMenu,
} from "./reaction-store.js";
import {
  applyRoleSelection,
  currentOptionRoleIds,
  fetchMember,
  findGroupById,
} from "./service.js";
import { groupMode } from "./ui.js";

const ModuleName = "role-menus";
const WarningTtlMs = 60 * 60 * 1000;

interface ReadableChannel {
  readonly messages: {
    fetch(messageId: string): Promise<Message>;
  };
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

async function warnOnce(
  services: ModuleServices,
  guildId: string,
  key: string,
  message: string,
  meta: Record<string, unknown>,
): Promise<void> {
  const accessor = services.data.guild(guildId);
  const flagKey = `reaction-warn:${key}`;
  if (await accessor.get<boolean>(flagKey)) return;
  await accessor.set(flagKey, true, { ttlMs: WarningTtlMs });
  services.observability?.logger?.warn?.(message, meta);
}

async function pruneBinding(
  services: ModuleServices,
  message: Message,
  record: ReactionMenuRecord,
  binding: ReactionBinding,
): Promise<void> {
  const bindings = record.bindings.filter(
    (entry) => entry.optionId !== binding.optionId,
  );
  const botId = services.client.user?.id ?? "";
  await removeBotReactionForEmoji(message, binding.emoji, botId);

  if (bindings.length === 0) {
    if (record.created) await message.delete().catch(() => undefined);
    await deleteReactionMenu(services, record.guildId, record.messageId);
    return;
  }
  await saveReactionMenu(services, { ...record, bindings });
}

export async function handleReactionChange(
  reaction: MessageReaction,
  user: User,
  services: ModuleServices,
  action: "add" | "remove",
): Promise<void> {
  if (user.bot) return;

  const message = reaction.message.partial
    ? await reaction.message.fetch().catch(() => null)
    : reaction.message;
  if (!message) return;
  const guild = message.guild;
  if (!guild) return;
  if (!services.modules.isEnabled(guild.id, ModuleName)) return;

  const record = await loadReactionMenu(services, guild.id, message.id);
  if (!record) return;
  const emoji = emojiKeyFromReaction(reaction.emoji);
  if (!emoji) return;
  const binding = record.bindings.find((entry) => entry.emoji === emoji);
  if (!binding) return;

  const group = await findGroupById(services, guild.id, record.groupId);
  if (!group) {
    await deleteReactionMenu(services, guild.id, record.messageId);
    return;
  }

  const option = group.options.find((entry) => entry.id === binding.optionId);
  if (!option) {
    await pruneBinding(services, message, record, binding);
    return;
  }

  const role = await resolveManageableRoleForReaction(guild, option.roleId);
  if (!role.ok) {
    if (role.missing) {
      await pruneBinding(services, message, record, binding);
      return;
    }
    await warnOnce(
      services,
      guild.id,
      `${message.id}:${option.roleId}`,
      "reaction role skipped: role is not manageable",
      {
        guildId: guild.id,
        messageId: message.id,
        roleId: option.roleId,
        reason: role.reason,
      },
    );
    return;
  }

  const member = await fetchMember(guild, user.id);
  if (!member) return;

  const current = currentOptionRoleIds(member, group.options);
  const requested =
    action === "add"
      ? groupMode(group) === "single"
        ? [option.roleId]
        : [...new Set([...current, option.roleId])]
      : current.filter((roleId) => roleId !== option.roleId);

  const result = await applyRoleSelection(
    services,
    guild,
    member,
    group,
    group.options,
    requested,
    "replace",
  );
  if (!result.ok) {
    await warnOnce(
      services,
      guild.id,
      `${message.id}:${option.roleId}:${action}`,
      "reaction role change was rejected",
      {
        guildId: guild.id,
        userId: user.id,
        messageId: message.id,
        roleId: option.roleId,
        action,
        reason: result.message,
      },
    );
  }
}

async function resolveManageableRoleForReaction(
  guild: Guild,
  roleId: string,
): Promise<
  | { readonly ok: true }
  | { readonly ok: false; readonly missing: boolean; readonly reason: string }
> {
  const resolved = await resolveManageableRole(guild, roleId);
  if (resolved.ok) return { ok: true };
  return {
    ok: false,
    missing: resolved.role === null,
    reason: resolved.reason,
  };
}

export const reactionAddListener: ListenerDefinition = {
  event: "messageReactionAdd",
  async handler(
    reaction: MessageReaction,
    user: User,
    services: ModuleServices,
  ) {
    await handleReactionChange(reaction, user, services, "add");
  },
};

export const reactionRemoveListener: ListenerDefinition = {
  event: "messageReactionRemove",
  async handler(
    reaction: MessageReaction,
    user: User,
    services: ModuleServices,
  ) {
    await handleReactionChange(reaction, user, services, "remove");
  },
};

export async function sweepReactionBindings(
  services: ModuleServices,
  guild: Guild,
): Promise<void> {
  await guild.roles.fetch().catch(() => null);
  const records = await listReactionMenus(services, guild.id);
  const botId = services.client.user?.id ?? "";

  for (const record of records) {
    const channel = await services.client.channels
      .fetch(record.channelId)
      .catch(() => null);
    if (!isReadableChannel(channel)) {
      await deleteReactionMenu(services, guild.id, record.messageId);
      continue;
    }
    const message = await channel.messages
      .fetch(record.messageId)
      .catch(() => null);
    if (!message) {
      await deleteReactionMenu(services, guild.id, record.messageId);
      continue;
    }

    const group = await findGroupById(services, guild.id, record.groupId);
    if (!group) {
      for (const binding of record.bindings) {
        await removeBotReactionForEmoji(message, binding.emoji, botId);
      }
      if (record.created) await message.delete().catch(() => undefined);
      await deleteReactionMenu(services, guild.id, record.messageId);
      continue;
    }

    const bindings = record.bindings.filter((binding) => {
      const option = group.options.find(
        (entry) => entry.id === binding.optionId,
      );
      return Boolean(option) && guild.roles.cache.has(binding.roleId);
    });
    if (bindings.length === record.bindings.length) continue;

    for (const binding of record.bindings) {
      if (bindings.some((entry) => entry.optionId === binding.optionId)) {
        continue;
      }
      await removeBotReactionForEmoji(message, binding.emoji, botId);
    }

    if (bindings.length === 0) {
      if (record.created) await message.delete().catch(() => undefined);
      await deleteReactionMenu(services, guild.id, record.messageId);
      continue;
    }
    await saveReactionMenu(services, { ...record, bindings });
  }
}

export const reactionSweep: TaskDefinition = {
  name: "reaction-binding-sweep",
  cron: "*/10 * * * *",
  async handler(services) {
    for (const guild of services.client.guilds.cache.values()) {
      await sweepReactionBindings(services, guild).catch((error: unknown) => {
        services.observability?.logger?.warn?.(
          "reaction binding sweep failed",
          { guildId: guild.id, error },
        );
      });
    }
  },
};
