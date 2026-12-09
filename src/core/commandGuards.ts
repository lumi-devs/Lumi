import type { CacheFacade } from "@lumi/db";
import { findMissingPermissions } from "@lumi/module-kit";
import type { ModuleLoader } from "@lumi/module-runtime";
import {
  hasAdminAccess,
  hasPermitAccess,
  isBotOwner,
} from "@lumi/permits";
import type { Client, PermissionsBitField } from "discord.js";
import {
  isCommandDisabled,
  isDisableable,
  isIgnoredChannel,
  readChannelPolicy,
  readCommandPolicy,
} from "./commandPolicy.js";
import type { BotServices } from "./contracts.js";
import { DefaultCommandTimeoutMs } from "./contracts.js";
import { isModuleLocked, isPanicLocked } from "./locks.js";
import type { RegisteredCommand, RegisteredComponent } from "./modules.js";

export type PermissionSet =
  PermissionsBitField | Readonly<PermissionsBitField> | null | undefined;

export interface AdminAccessGuardInput {
  client: Client;
  services: BotServices;
  guildId: string | null;
  guildOwnerId?: string;
  userId: string;
  roleIds: string[];
  memberPermissions?: PermissionSet;
  hasMember: boolean;
  message: string;
  replyError: (title: string, body: string) => Promise<void>;
}

export interface CommandGuardInput {
  command: RegisteredCommand;
  client: Client;
  services: BotServices;
  moduleLoader: Pick<ModuleLoader, "isEnabled">;
  guildId: string | null;
  guildOwnerId?: string;
  channelId?: string;
  userId: string;
  roleIds: string[];
  memberPermissions?: PermissionSet;
  botPermissions?: PermissionSet;
  hasMember: boolean;
  /** Slash commands reply with "Module Disabled"; prefix commands silently ignore disabled modules. */
  silentIfModuleDisabled?: boolean;
  /** Prefix dispatch: disabled-command and ignored-channel rejections stay silent unless policy opts in. */
  prefix?: boolean;
  /** Discord channel for `channels.ignoredCategories` matching (threads, forum, voice, …). */
  channel?: unknown;
  /** Set false for component dispatch, which is not a command invocation. */
  enforceChannelPolicy?: boolean;
  /** Prefix commands must enforce Discord's default_member_permissions manually. */
  checkDefaultMemberPermissions?: boolean;
  replyError: (title: string, body: string) => Promise<void>;
}

export interface CommandGuardResult {
  allowed: boolean;
  release?: (() => Promise<void>) | null;
  /** Milliseconds until the cooldown ends when a cooldown rejects the command. */
  retryAfterMs?: number;
  /** Clears a cooldown this invocation started when the command throws. */
  rollbackCooldown?: () => Promise<void>;
}

export interface ComponentGuardInput {
  component: RegisteredComponent;
  scopeKey: string;
  client: Client;
  services: BotServices;
  moduleLoader: Pick<ModuleLoader, "isEnabled">;
  guildId: string | null;
  guildOwnerId?: string;
  channelId?: string;
  userId: string;
  roleIds: string[];
  memberPermissions?: PermissionSet;
  botPermissions?: PermissionSet;
  hasMember: boolean;
  replyError: (title: string, body: string) => Promise<void>;
}

export async function runComponentGuards(
  input: ComponentGuardInput,
): Promise<{ allowed: boolean; release?: () => Promise<void> }> {
  const { component, scopeKey, ...rest } = input;
  const result = await runCommandGuards({
    ...rest,
    enforceChannelPolicy: false,
    command: {
      ...component,
      data: {
        name: `component:${scopeKey}`,
        toJSON: () => ({ name: scopeKey }) as never,
      },
      execute: async () => undefined,
    } as unknown as RegisteredCommand,
  });
  return {
    allowed: result.allowed,
    ...(result.release ? { release: result.release } : {}),
  };
}

/**
 * Checks whether a user has admin access in a guild, replying with an error card if denied.
 */
export async function requireAdminAccess(
  input: AdminAccessGuardInput,
): Promise<boolean> {
  if (!input.guildId || !input.hasMember) {
    return false;
  }
  const allowed = await hasAdminAccess(
    {
      permits: input.services.permits,
      config: input.services.configService,
      observability: input.services.observability,
    },
    {
      guildId: input.guildId,
      userId: input.userId,
      roleIds: input.roleIds,
      guildOwnerId: input.guildOwnerId ?? null,
    },
    { memberPermissions: input.memberPermissions ?? null },
  );
  if (!allowed) {
    await input.replyError("Missing Permissions", input.message);
  }
  return allowed;
}

/**
 * Runs the shared command precondition pipeline (module state, locks, owner/guild/admin/permit
 * checks, Discord permissions, cooldowns, and concurrency locks) for both slash and prefix dispatch.
 */
export async function runCommandGuards(
  input: CommandGuardInput,
): Promise<CommandGuardResult> {
  const { command, services, guildId, replyError } = input;

  if (guildId && input.enforceChannelPolicy !== false) {
    const [rawCommands, rawChannels] = await Promise.all([
      services.configService.get(guildId, "commands"),
      services.configService.get(guildId, "channels"),
    ]);
    const commandPolicy = readCommandPolicy(rawCommands);
    const channelPolicy = readChannelPolicy(rawChannels);
    const ownerBypass =
      isBotOwner(input.userId) ||
      (input.guildOwnerId !== undefined && input.userId === input.guildOwnerId);

    if (!ownerBypass) {
      if (isIgnoredChannel(channelPolicy, input.channelId, input.channel)) {
        if (!input.prefix) {
          await replyError(
            "Ignored Channel",
            "Commands are ignored in this channel. An owner can lift the rule with `/command-policy unignore`.",
          );
        }
        return { allowed: false };
      }
      if (
        isDisableable(command) &&
        isCommandDisabled(commandPolicy, command, input.channelId)
      ) {
        if (!input.prefix || commandPolicy.silent === false) {
          await replyError(
            "Command Disabled",
            `\`/${command.data.name}\` is disabled in this server. An admin can re-enable it with \`/command-policy enable\`.`,
          );
        }
        return { allowed: false };
      }
    }
  }

  if (command.module) {
    if (!guildId) {
      await replyError(
        "Server Only",
        "That command can only be used in a server.",
      );
      return { allowed: false };
    }
    if (!input.moduleLoader.isEnabled(guildId, command.module)) {
      if (!input.silentIfModuleDisabled) {
        await replyError(
          "Module Disabled",
          `The **${command.module}** module is disabled on this server. Open \`/lumi\` to enable it.`,
        );
      }
      return { allowed: false };
    }
    if (
      services.redis &&
      (await isModuleLocked(services.redis, guildId, command.module))
    ) {
      await replyError(
        "Temporarily Locked",
        `The **${command.module}** module is locked while panic mode is active.`,
      );
      return { allowed: false };
    }
    if (
      services.redis &&
      input.moduleLoader.isEnabled(guildId, "panic") &&
      isMutatingCommand(command) &&
      (await isPanicLocked(services.redis, guildId)) &&
      !isLockdownExempt(command, input)
    ) {
      await replyError(
        "Panic Mode Active",
        "Mutating commands are frozen while panic mode is active. A server owner or bot owner can lift it with `/panic end`.",
      );
      return { allowed: false };
    }
  }

  if (command.ownerOnly && !isBotOwner(input.userId)) {
    await replyError("Owner Only", "That command is restricted to bot owners.");
    return { allowed: false };
  }

  if ((command.guildOnly || command.dmPermission === false) && !guildId) {
    await replyError(
      "Server Only",
      "That command can only be used in a server.",
    );
    return { allowed: false };
  }

  if (command.requiresAdmin) {
    if (!guildId) {
      await replyError(
        "Server Only",
        "That command can only be used in a server.",
      );
      return { allowed: false };
    }
    const allowed = await requireAdminAccess({
      client: input.client,
      services,
      guildId,
      guildOwnerId: input.guildOwnerId,
      userId: input.userId,
      roleIds: input.roleIds,
      memberPermissions: input.memberPermissions,
      hasMember: input.hasMember,
      message:
        "You need **Manage Server** or an admin permit to use that command.",
      replyError,
    });
    if (!allowed) return { allowed: false };
  }

  if (command.requiredPermit) {
    if (!guildId || !input.hasMember) {
      await replyError(
        "Server Only",
        "That command can only be used in a server.",
      );
      return { allowed: false };
    }
    const allowed = await hasPermitAccess(
      {
        permits: services.permits,
        config: services.configService,
        observability: services.observability,
      },
      {
        guildId,
        userId: input.userId,
        roleIds: input.roleIds,
        channelId: input.channelId ?? null,
        guildOwnerId: input.guildOwnerId ?? null,
      },
      command.requiredPermit,
      { memberPermissions: input.memberPermissions ?? null },
    );
    if (!allowed) {
      await replyError(
        "Missing Permit",
        `You need the **${command.requiredPermit}** permit on this server.`,
      );
      return { allowed: false };
    }
  }

  if (guildId) {
    if (input.checkDefaultMemberPermissions) {
      const defaultPermissions =
        "default_member_permissions" in command.data
          ? command.data.default_member_permissions
          : null;
      if (
        defaultPermissions !== null &&
        defaultPermissions !== undefined &&
        !input.memberPermissions?.has(BigInt(defaultPermissions))
      ) {
        await replyError(
          "Missing Permissions",
          "You do not have permission to use that command.",
        );
        return { allowed: false };
      }
    }

    if (command.userPermissions?.length) {
      const missingUser = findMissingPermissions(
        command.userPermissions,
        input.memberPermissions,
      );
      if (missingUser.length > 0) {
        await replyError(
          "Missing Permissions",
          `You are missing the following permission(s): ${missingUser.map((p) => `\`${p}\``).join(", ")}.`,
        );
        return { allowed: false };
      }
    }

    if (command.botPermissions?.length) {
      const missingBot = findMissingPermissions(
        command.botPermissions,
        input.botPermissions,
      );
      if (missingBot.length > 0) {
        await replyError(
          "Missing Bot Permissions",
          `I am missing the following permission(s) in this channel: ${missingBot.map((p) => `\`${p}\``).join(", ")}.`,
        );
        return { allowed: false };
      }
    }
  }

  const cache = services.db?.cache;
  const scope = `${guildId ?? "dm"}:${input.userId}:${command.data.name}`;
  const limit =
    command.concurrency === undefined
      ? null
      : Math.max(1, Math.floor(command.concurrency));
  const lockTtlMs = command.timeoutMs ?? DefaultCommandTimeoutMs;

  let release: (() => Promise<void>) | null = null;
  if (limit !== null && cache?.distributed) {
    const key = `command-running:${scope}`;
    const active = await cache.incr(key, lockTtlMs);
    if (active > limit) {
      await releaseConcurrency(cache, key, lockTtlMs);
      await replyError(
        "Already Running",
        limit === 1
          ? "That command is already running for you."
          : `That command allows at most ${limit} concurrent runs for you.`,
      );
      return { allowed: false };
    }
    release = () => releaseConcurrency(cache, key, lockTtlMs);
  }

  let rollbackCooldown: (() => Promise<void>) | undefined;
  if (command.cooldownSeconds && command.cooldownSeconds > 0 && cache) {
    const cooldownTtlMs = command.cooldownSeconds * 1000;
    const cooldownKey = `command-cooldown:${scope}`;
    const startedKey = `command-cooldown-started:${scope}`;
    await cache.setNx(startedKey, String(Date.now()), cooldownTtlMs);
    const hits = await cache.incr(cooldownKey, cooldownTtlMs);
    if (hits > 1) {
      const started = Number(await cache.getString(startedKey));
      const retryAfterMs =
        Number.isFinite(started) && started > 0
          ? Math.max(0, started + cooldownTtlMs - Date.now())
          : cooldownTtlMs;
      await release?.();
      const availableAt = Math.ceil((Date.now() + retryAfterMs) / 1000);
      await replyError(
        "Slow Down",
        `That command is on cooldown. Try again <t:${availableAt}:R>.`,
      );
      return { allowed: false, retryAfterMs };
    }
    if (hits === 1) {
      rollbackCooldown = async () => {
        await cache.del(cooldownKey);
        await cache.del(startedKey);
      };
    }
  }

  return {
    allowed: true,
    release,
    ...(rollbackCooldown ? { rollbackCooldown } : {}),
  };
}

function isMutatingCommand(command: RegisteredCommand): boolean {
  return Boolean(
    command.requiredPermit ||
      command.requiresAdmin ||
      command.botPermissions?.length ||
      command.userPermissions?.length,
  );
}

function isLockdownExempt(
  command: RegisteredCommand,
  input: CommandGuardInput,
): boolean {
  if (command.module === "panic") return true;
  if (isBotOwner(input.userId)) return true;
  return input.guildOwnerId !== undefined && input.userId === input.guildOwnerId;
}

async function releaseConcurrency(
  cache: CacheFacade,
  key: string,
  ttlMs: number,
): Promise<void> {
  const remaining = await cache.incrBy(key, -1, ttlMs);
  if (remaining <= 0) {
    await cache.del(key);
  }
}
