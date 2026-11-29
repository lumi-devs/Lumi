import { findMissingPermissions } from "@lumi/module-kit";
import type { ModuleLoader } from "@lumi/module-runtime";
import { isBotOwner } from "@lumi/permits";
import type { Client, PermissionsBitField } from "discord.js";
import {
  hasAdminAccess,
  hasPermitAccess,
  permitEnforcementEnabled,
} from "./access.js";
import type { BotServices } from "./contracts.js";
import { isModuleLocked } from "./locks.js";
import type { RegisteredCommand, RegisteredComponent } from "./modules.js";

export type PermissionSet =
  | PermissionsBitField
  | Readonly<PermissionsBitField>
  | null
  | undefined;

export interface AdminAccessGuardInput {
  client: Client;
  services: BotServices;
  guildId: string | null;
  guildOwnerId?: string;
  userId: string;
  roleIds: string[];
  memberPermissions?: PermissionSet;
  hasMember: boolean;
  enforcePermits?: boolean;
  message: string;
  replyError: (title: string, body: string) => Promise<void>;
}

export interface CommandGuardInput {
  command: RegisteredCommand;
  client: Client;
  services: BotServices;
  moduleLoader: Pick<ModuleLoader, "isActive">;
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
  /** Prefix commands must enforce Discord's default_member_permissions manually. */
  checkDefaultMemberPermissions?: boolean;
  replyError: (title: string, body: string) => Promise<void>;
}

export interface CommandGuardResult {
  allowed: boolean;
  release?: (() => Promise<void>) | null;
}

export interface ComponentGuardInput {
  component: RegisteredComponent;
  scopeKey: string;
  client: Client;
  services: BotServices;
  moduleLoader: Pick<ModuleLoader, "isActive">;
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
  const allowed = await hasAdminAccess({
    guildId: input.guildId,
    userId: input.userId,
    roleIds: input.roleIds,
    guildOwnerId: input.guildOwnerId,
    memberPermissions: input.memberPermissions ?? undefined,
    enforcePermits:
      input.enforcePermits ??
      (await permitEnforcementEnabled(
        input.services.configService,
        input.guildId,
      )),
    client: input.client,
    permits: input.services.permits,
  });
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

  if (command.module && guildId) {
    if (!input.moduleLoader.isActive(guildId, command.module)) {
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

  let enforcePermits: boolean | undefined;
  if ((command.requiresAdmin || command.requiredPermit) && guildId) {
    enforcePermits = await permitEnforcementEnabled(
      services.configService,
      guildId,
    );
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
      enforcePermits,
      message: "You need **Manage Server** or an admin permit to use that command.",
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
        guildId,
        userId: input.userId,
        roleIds: input.roleIds,
        channelId: input.channelId,
        guildOwnerId: input.guildOwnerId,
        memberPermissions: input.memberPermissions ?? undefined,
        enforcePermits,
        client: input.client,
        permits: services.permits,
      },
      command.requiredPermit,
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

  const cache = services.helpers?.cache;
  const scope = `${guildId ?? "dm"}:${input.userId}:${command.data.name}`;

  if (command.cooldownSeconds && command.cooldownSeconds > 0 && cache) {
    const hits = await cache.incr(
      `command-cooldown:${scope}`,
      command.cooldownSeconds * 1000,
    );
    if (hits > 1) {
      await replyError(
        "Slow Down",
        `That command is on cooldown for ${command.cooldownSeconds}s.`,
      );
      return { allowed: false };
    }
  }

  const release =
    command.concurrency !== undefined && cache
      ? await cache.takeLock(`command-running:${scope}`, 60_000)
      : null;
  if (command.concurrency !== undefined && cache && !release) {
    await replyError(
      "Already Running",
      "That command is already running for you.",
    );
    return { allowed: false };
  }

  return { allowed: true, release };
}
