import {
  canManageMember,
  canManageRole,
  defineModule,
  type ListenerDefinition,
  type ModuleServices,
  mapWithConcurrency,
  resolveBotMember,
} from "@lumi/module-kit";
import { cardCreateOptions, makeSuccessCard } from "@lumi/ui";
import type { Guild, GuildMember, Role } from "discord.js";
import { roleMentions } from "../../shared/roles.js";
import {
  getStickyRolesConfig,
  MaxStickyRoles,
  type StickyRolesConfig,
  StickyRolesConfigSchema,
  snapshotTtlMs,
} from "./config.js";
import {
  buildSnapshotRoleIds,
  planStickyRestore,
  type StickyRoleMeta,
} from "./logic.js";
import {
  deleteStickySnapshot,
  loadStickySnapshot,
  pruneSnapshotRoles,
  type StickySnapshot,
  saveStickySnapshot,
} from "./store.js";

const ModuleName = "stickyroles";
const RestoreConcurrency = 5;

function roleMetas(roles: readonly Role[]): StickyRoleMeta[] {
  return roles.map((role) => ({
    id: role.id,
    position: role.position,
    managed: role.managed,
  }));
}

async function resolveRoleMetas(
  guild: Guild,
  roleIds: readonly string[],
): Promise<Map<string, StickyRoleMeta>> {
  const resolved = await mapWithConcurrency(roleIds, RestoreConcurrency, async (roleId) => {
    const role =
      guild.roles.cache.get(roleId) ??
      (await guild.roles.fetch(roleId).catch(() => null));
    return role
      ? { id: role.id, position: role.position, managed: role.managed }
      : null;
  });
  const roles = new Map<string, StickyRoleMeta>();
  for (const role of resolved) {
    if (role) roles.set(role.id, role);
  }
  return roles;
}

async function snapshotMemberRoles(
  services: ModuleServices,
  member: GuildMember,
  config: StickyRolesConfig,
): Promise<void> {
  const guild = member.guild;
  const roleIds = buildSnapshotRoleIds({
    roles: roleMetas([...member.roles.cache.values()]),
    everyoneRoleId: guild.id,
    boosterRoleId: guild.roles.premiumSubscriberRole?.id ?? null,
    muteRoleId: config.muteRoleId,
    excludedRoleIds: config.excludedRoleIds,
    restoreMutedRole: config.restoreMutedRole,
    maxRoles: MaxStickyRoles,
  });

  if (roleIds.length === 0) {
    await deleteStickySnapshot(services, guild.id, member.id);
    return;
  }

  await saveStickySnapshot(services, {
    guildId: guild.id,
    userId: member.id,
    roleIds,
    capturedAt: Date.now(),
    ttlMs: snapshotTtlMs(config),
  });
}

function summaryCard(
  guild: Guild,
  member: GuildMember,
  plan: {
    readonly applyRoleIds: readonly string[];
    readonly skippedRoleIds: readonly string[];
    readonly missingRoleIds: readonly string[];
  },
) {
  return makeSuccessCard("Sticky roles restored", [
    { label: "Member", value: `<@${member.id}>` },
    { label: "Restored", value: roleMentions(plan.applyRoleIds) },
    ...(plan.skippedRoleIds.length > 0
      ? [{ label: "Skipped", value: roleMentions(plan.skippedRoleIds) }]
      : []),
    ...(plan.missingRoleIds.length > 0
      ? [{ label: "Deleted roles", value: roleMentions(plan.missingRoleIds) }]
      : []),
  ], {
    subtitle: guild.name,
    footer: "Sticky roles",
  });
}

async function logRestore(
  services: ModuleServices,
  guild: Guild,
  member: GuildMember,
  config: StickyRolesConfig,
  plan: {
    readonly applyRoleIds: readonly string[];
    readonly skippedRoleIds: readonly string[];
    readonly missingRoleIds: readonly string[];
  },
): Promise<void> {
  if (!config.logRestores || !config.logChannelId) return;
  const channel = await services.client.channels
    .fetch(config.logChannelId)
    .catch(() => null);
  if (!channel?.isSendable()) return;
  await channel
    .send(cardCreateOptions(summaryCard(guild, member, plan)))
    .catch((error: unknown) => {
      services.observability?.logger?.warn?.(
        "[stickyroles] restore summary could not be sent",
        { guildId: guild.id, channelId: config.logChannelId, error },
      );
    });
}

async function restoreMemberRoles(
  services: ModuleServices,
  member: GuildMember,
  config: StickyRolesConfig,
  snapshot: StickySnapshot,
): Promise<void> {
  const guild = member.guild;
  const me = await resolveBotMember(guild);
  const memberCheck = canManageMember(guild, member, me);
  if (!memberCheck.ok) {
    services.observability?.logger?.warn?.(
      "[stickyroles] skipped restore: member is not manageable",
      { guildId: guild.id, userId: member.id, reason: memberCheck.reason },
    );
    await deleteStickySnapshot(services, guild.id, member.id);
    return;
  }

  const roles = await resolveRoleMetas(guild, snapshot.roleIds);
  const plan = planStickyRestore({
    snapshotRoleIds: snapshot.roleIds,
    currentRoleIds: new Set(member.roles.cache.keys()),
    roles,
    everyoneRoleId: guild.id,
    botTopPosition: me?.roles.highest.position ?? 0,
    botIsOwner: me?.id === guild.ownerId,
    muteRoleId: config.muteRoleId,
    memberHasMuteRole:
      config.muteRoleId !== null &&
      member.roles.cache.has(config.muteRoleId),
    restoreMutedRole: config.restoreMutedRole,
  });

  if (plan.missingRoleIds.length > 0) {
    await pruneSnapshotRoles(
      services,
      guild.id,
      member.id,
      snapshot,
      plan.missingRoleIds,
    );
  }

  if (plan.blockedByMute) {
    services.observability?.logger?.info?.(
      "[stickyroles] skipped restore: member is muted",
      { guildId: guild.id, userId: member.id },
    );
    return;
  }

  if (plan.applyRoleIds.length === 0) {
    await deleteStickySnapshot(services, guild.id, member.id);
    return;
  }

  const allowedRoleIds = plan.applyRoleIds.filter((roleId) => {
    const role = guild.roles.cache.get(roleId);
    return role ? canManageRole(guild, role, me).ok : false;
  });

  if (allowedRoleIds.length === 0) {
    await deleteStickySnapshot(services, guild.id, member.id);
    return;
  }

  try {
    await member.roles.add([...allowedRoleIds], "Sticky roles restored");
  } catch (error) {
    services.observability?.logger?.warn?.(
      "[stickyroles] role restore failed",
      { guildId: guild.id, userId: member.id, roleIds: allowedRoleIds, error },
    );
    await deleteStickySnapshot(services, guild.id, member.id);
    return;
  }

  await deleteStickySnapshot(services, guild.id, member.id);
  await logRestore(services, guild, member, config, {
    applyRoleIds: allowedRoleIds,
    skippedRoleIds: plan.skippedRoleIds,
    missingRoleIds: plan.missingRoleIds,
  });
}

const memberRemoveListener: ListenerDefinition = {
  event: "guildMemberRemove",
  async handler(member: GuildMember, services: ModuleServices) {
    if (member.user.bot) return;
    if (!services.modules.isEnabled(member.guild.id, ModuleName)) return;
    const config = await getStickyRolesConfig(services, member.guild.id);
    if (!config) return;
    await snapshotMemberRoles(services, member, config);
  },
};

const memberAddListener: ListenerDefinition = {
  event: "guildMemberAdd",
  async handler(member: GuildMember, services: ModuleServices) {
    if (member.user.bot) return;
    if (!services.modules.isEnabled(member.guild.id, ModuleName)) return;
    const config = await getStickyRolesConfig(services, member.guild.id);
    if (!config) return;
    if (!config.restoreOnRejoin) {
      await deleteStickySnapshot(services, member.guild.id, member.id);
      return;
    }

    const snapshot = await loadStickySnapshot(
      services,
      member.guild.id,
      member.id,
    );
    if (!snapshot) return;
    await restoreMemberRoles(services, member, config, snapshot);
  },
};

export default defineModule({
  name: ModuleName,
  displayName: "Sticky Roles",
  emoji: "📌",
  description:
    "Restore a member's roles when they rejoin after leaving the server",
  version: "2.0.0",
  config: StickyRolesConfigSchema,
  commands: [],
  listeners: [memberRemoveListener, memberAddListener],
  tasks: [],
  dataLifecycle: {
    async exportUserData(services, guildId, userId) {
      return loadStickySnapshot(services, guildId, userId);
    },
    async deleteUserData(services, guildId, userId) {
      const deleted = await deleteStickySnapshot(services, guildId, userId);
      return { deleted: deleted ? 1 : 0 };
    },
  },
});
