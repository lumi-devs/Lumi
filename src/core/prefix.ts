import { DefaultPrefix } from "@lumi/module-kit";
import type { ModuleLoader } from "@lumi/module-runtime";
import { commandDurationSeconds, commandsExecuted } from "@lumi/observability";
import { roleIdsFrom } from "@lumi/permits";
import { cardMessage, ephemeralCard, makeErrorCard } from "@lumi/ui";
import type { Client, Message } from "discord.js";
import { runCommandGuards } from "./commandGuards.js";
import { schedulePrefixAutoDelete } from "./commandPolicy.js";
import type { BotServices } from "./contracts.js";
import type { ErrorStore } from "./errorStore.js";
import { commandErrorCard } from "./errors.js";
import { type CommandRegistry, servicesForModule } from "./modules.js";
import { getOwnerPolicy } from "./ownerPolicy.js";
import { createSyntheticInteraction } from "./syntheticInteraction.js";

export interface PrefixLogger {
  error(message: string, meta?: unknown): void;
}

export interface PrefixContext {
  client: Client;
  registry: CommandRegistry;
  moduleLoader: Pick<ModuleLoader, "isEnabled"> &
    Partial<Pick<ModuleLoader, "getModule">>;
  services: BotServices;
  logger: PrefixLogger;
  errorStore: ErrorStore;
  resolvedPrefix?: string;
}

let cachedMentionUserId: string | undefined;
let cachedMentionRegex: RegExp | undefined;

function getMentionRegex(userId: string): RegExp {
  if (cachedMentionUserId !== userId || !cachedMentionRegex) {
    cachedMentionUserId = userId;
    cachedMentionRegex = new RegExp(`^<@!?${userId}>\\s*`);
  }
  return cachedMentionRegex;
}

export async function resolvePrefix(
  client: Client,
  services: BotServices,
  message: Message,
): Promise<string | null> {
  if (client.user?.id) {
    const mention = getMentionRegex(client.user.id).exec(message.content);
    if (mention) return mention[0];
  }
  if (!message.guild) return null;
  const policy = services.db?.moduleData
    ? await getOwnerPolicy(services.db).catch(() => null)
    : null;
  if (policy && !policy.allowCustomPrefix) {
    return message.content.startsWith(DefaultPrefix) ? DefaultPrefix : null;
  }
  const stored = await services.configService.get(message.guild.id, "prefix");
  const prefix =
    typeof stored === "string" && stored.length > 0 ? stored : DefaultPrefix;
  return message.content.startsWith(prefix) ? prefix : null;
}

export async function handlePrefixMessage(
  message: Message,
  context: PrefixContext,
): Promise<void> {
  try {
    if (message.partial) {
      const full = await message.fetch().catch(() => null);
      if (!full) return;
      message = full;
    }
    if (message.author.bot || !message.guild) return;

    const prefix =
      context.resolvedPrefix ??
      (await resolvePrefix(context.client, context.services, message));
    if (!prefix) return;

    const withoutPrefix = message.content.slice(prefix.length).trim();
    if (!withoutPrefix) return;

    const [name, ...args] = withoutPrefix.split(/ +/g);
    if (!name) return;

    const command = context.registry.get(name);
    if (!command) return;

    const botPermissions =
      message.guild.members?.me?.permissionsIn(message.channelId) ??
      message.guild.members?.me?.permissions ??
      null;

    const guard = await runCommandGuards({
      command,
      client: context.client,
      services: context.services,
      moduleLoader: context.moduleLoader,
      guildId: message.guild.id,
      guildOwnerId: message.guild.ownerId,
      channelId: message.channelId,
      channel: message.channel,
      userId: message.author.id,
      roleIds: roleIdsFrom(message.member, message.guild.id),
      memberPermissions: message.member?.permissions,
      botPermissions,
      hasMember: true,
      prefix: true,
      checkDefaultMemberPermissions: true,
      replyError: async (title, body) => {
        await message
          .reply(cardMessage(ephemeralCard(makeErrorCard(title, body))))
          .catch(() => undefined);
      },
    });
    if (!guard.allowed) return;
    const release = guard.release;

    const syntheticInteraction = createSyntheticInteraction(
      message,
      command,
      args,
      prefix,
    );
    const startedAt = performance.now();
    try {
      if (command.module === null) {
        await command.execute(syntheticInteraction, context.services);
      } else {
        const origin =
          context.moduleLoader.getModule?.(command.module)?.origin ?? "bundled";
        await command.execute(
          syntheticInteraction,
          servicesForModule(context.services, command.module, origin),
        );
      }
      const labels = {
        command: command.data.name,
        module: command.module ?? "builtin",
        status: "ok",
      };
      commandsExecuted.inc(labels);
      commandDurationSeconds.observe(
        labels,
        (performance.now() - startedAt) / 1000,
      );
    } catch (error) {
      await guard.rollbackCooldown?.().catch(() => undefined);
      const record = await context.errorStore
        .record({
          error,
          source: "command",
          guildId: message.guild.id,
          userId: message.author.id,
          command: command.data.name,
        })
        .catch((recordError) => {
          context.logger.error("Failed to record prefix error", {
            error: recordError,
          });
          return null;
        });
      context.logger.error("Prefix command failed", {
        command: name,
        guildId: message.guild.id,
        traceId: record?.id,
        error,
      });
      const labels = {
        command: command.data.name,
        module: command.module ?? "builtin",
        status: "error",
      };
      commandsExecuted.inc(labels);
      commandDurationSeconds.observe(
        labels,
        (performance.now() - startedAt) / 1000,
      );
      await message
        .reply(cardMessage(commandErrorCard(error, record?.id)))
        .catch(() => undefined);
    } finally {
      await release?.();
      await schedulePrefixAutoDelete(message, {
        configService: context.services.configService,
        moduleLoader: context.moduleLoader,
      });
    }
  } catch (error) {
    context.logger.error("Prefix dispatch failed", {
      guildId: message.guildId,
      error,
    });
  }
}
