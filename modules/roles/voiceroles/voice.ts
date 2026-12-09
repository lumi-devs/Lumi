import type { ModuleServices } from "@lumi/module-kit";
import type { Guild, VoiceState } from "discord.js";
import {
  addMemberRoles,
  fetchMember,
  removeMemberRoles,
} from "../../shared/roles.js";
import { getVoiceRolesConfig, VoiceRolesModuleName } from "./config.js";
import {
  resolveGraceUntil,
  selectVoiceRoleMapping,
  type VoiceRoleMapping,
} from "./logic.js";
import {
  deleteMappingRecord,
  deleteVoiceSession,
  findChannelVoiceSessions,
  findVoiceSessions,
  getVoiceRoleMapping,
  listExpiredVoiceSessions,
  listGuildVoiceSessions,
  listVoiceRoleMappings,
  markVoiceSessionGrace,
  upsertVoiceSession,
  type VoiceSession,
} from "./store.js";

const graceExpiryTimers = new Map<string, ReturnType<typeof setTimeout>>();
const MaxTimerDelayMs = 2_147_483_647;
const ReconcileSessionLimit = 1_000;

/** Cancels any pending in-memory grace expiry timer for the given session. */
export function cancelGraceExpiry(sessionId: string): void {
  const timer = graceExpiryTimers.get(sessionId);
  if (!timer) return;
  clearTimeout(timer);
  graceExpiryTimers.delete(sessionId);
}

/** Clears all pending in-memory voice role grace expiry timers. */
export function clearGraceExpiryTimers(): void {
  for (const timer of graceExpiryTimers.values()) {
    clearTimeout(timer);
  }
  graceExpiryTimers.clear();
}

function scheduleGraceExpiry(
  services: ModuleServices,
  session: VoiceSession,
  graceUntilMs: number,
): void {
  cancelGraceExpiry(session.id);
  const delay = Math.min(
    Math.max(0, graceUntilMs - Date.now()),
    MaxTimerDelayMs,
  );
  const timer = setTimeout(() => {
    graceExpiryTimers.delete(session.id);
    void expireGraceSession(services, session).catch(() => undefined);
  }, delay);
  timer.unref?.();
  graceExpiryTimers.set(session.id, timer);
}

async function expireGraceSession(
  services: ModuleServices,
  session: VoiceSession,
): Promise<"removed" | "failed" | "skipped"> {
  if (!services.modules.isEnabled(session.guildId, VoiceRolesModuleName)) {
    return "skipped";
  }
  const guild = services.client.guilds.cache.get(session.guildId);
  if (!guild) {
    await deleteVoiceSession(services, session.id);
    return "failed";
  }
  const member = await fetchMember(guild, session.userId);
  if (!member) {
    await deleteVoiceSession(services, session.id);
    return "skipped";
  }
  const userSessions = await services.db.roles.voiceRole.listSessionsForUser(
    session.guildId,
    session.userId,
  );
  const nowMs = Date.now();
  const hasOtherActiveSession = userSessions.some(
    (other) =>
      other.id !== session.id &&
      other.roleId === session.roleId &&
      (other.graceUntil === null || other.graceUntil.getTime() > nowMs),
  );
  if (hasOtherActiveSession) {
    await deleteVoiceSession(services, session.id);
    return "skipped";
  }
  const result = await removeMemberRoles(
    services,
    guild,
    member,
    [session.roleId],
    "Voice role grace expired",
  );
  if (result.failed.length === 0) {
    await deleteVoiceSession(services, session.id);
    return "removed";
  }
  return "failed";
}

export async function handleVoiceStateUpdate(
  oldState: VoiceState,
  newState: VoiceState,
  services: ModuleServices,
): Promise<void> {
  if (oldState.channelId === newState.channelId) return;
  const guild = newState.guild ?? oldState.guild;
  if (!guild) return;
  if (!services.modules.isEnabled(guild.id, VoiceRolesModuleName)) return;
  const config = await getVoiceRolesConfig(services, guild.id);

  const userId = newState.id;
  const nowMs = Date.now();

  const channel = newState.channel;
  const member = newState.member;
  let newMapping: VoiceRoleMapping | null = null;
  if (
    newState.channelId &&
    channel?.isVoiceBased() &&
    member &&
    !member.user.bot
  ) {
    const mappings = await listVoiceRoleMappings(services, guild.id);
    newMapping = selectVoiceRoleMapping(
      mappings,
      channel.id,
      channel.parentId,
    );
  }

  let movedSameRole = false;
  if (oldState.channelId) {
    const sessions = await findVoiceSessions(
      services,
      guild.id,
      userId,
      oldState.channelId,
    );
    for (const session of sessions) {
      if (newMapping && session.roleId === newMapping.roleId) {
        cancelGraceExpiry(session.id);
        await deleteVoiceSession(services, session.id);
        movedSameRole = true;
        continue;
      }
      const mapping = await getVoiceRoleMapping(
        services,
        guild.id,
        session.channelId,
      );
      const graceSeconds = mapping?.graceSeconds ?? config.defaultGraceSeconds;
      if (graceSeconds > 0) {
        const graceUntil = resolveGraceUntil(nowMs, graceSeconds);
        if (graceUntil) {
          await markVoiceSessionGrace(services, session.id, graceUntil);
          scheduleGraceExpiry(services, session, graceUntil.getTime());
        }
        continue;
      }
      cancelGraceExpiry(session.id);
      const oldMember = await fetchMember(guild, session.userId);
      if (oldMember) {
        await removeMemberRoles(
          services,
          guild,
          oldMember,
          [session.roleId],
          "Voice role removed",
        );
      }
      await deleteVoiceSession(services, session.id);
    }
  }

  if (!newState.channelId || !channel || !member || !newMapping) {
    return;
  }

  const existingSessions = await findVoiceSessions(
    services,
    guild.id,
    member.id,
    channel.id,
  );
  const hasRole = member.roles.cache.has(newMapping.roleId);
  const tracked =
    movedSameRole ||
    existingSessions.some((session) => session.roleId === newMapping.roleId) ||
    !hasRole;
  if (!tracked) return;

  for (const existing of existingSessions) {
    if (existing.roleId === newMapping.roleId) {
      cancelGraceExpiry(existing.id);
    }
  }

  if (!hasRole && !movedSameRole) {
    const addResult = await addMemberRoles(
      services,
      guild,
      member,
      [newMapping.roleId],
      "Voice role assigned",
    );
    if (addResult.failed.length > 0) return;
  }

  const upserted = await upsertVoiceSession(services, {
    guildId: guild.id,
    userId: member.id,
    channelId: channel.id,
    roleId: newMapping.roleId,
    nowMs,
  });
  cancelGraceExpiry(upserted.id);
}

export async function expireVoiceGraceSessions(
  services: ModuleServices,
  nowMs = Date.now(),
): Promise<{ removed: number; failed: number }> {
  const sessions = await listExpiredVoiceSessions(services, nowMs);
  let removed = 0;
  let failed = 0;
  for (const session of sessions) {
    cancelGraceExpiry(session.id);
    const outcome = await expireGraceSession(services, session);
    if (outcome === "removed") {
      removed += 1;
    } else if (outcome === "failed") {
      failed += 1;
    }
  }
  return { removed, failed };
}

function activeChannelId(guild: Guild, userId: string): string | null {
  return guild.voiceStates.cache.get(userId)?.channelId ?? null;
}

async function stripSessionRole(
  services: ModuleServices,
  guild: Guild | null,
  session: VoiceSession,
  reason: string,
): Promise<boolean> {
  if (!guild) return false;
  if (!guild.roles.cache.has(session.roleId)) return true;
  const member = await (guild.members.cache.get(session.userId) ??
    fetchMember(guild, session.userId));
  if (!member) return true;
  const result = await removeMemberRoles(
    services,
    guild,
    member,
    [session.roleId],
    reason,
  );
  return result.failed.length === 0;
}

export async function deleteVoiceRoleMapping(
  services: ModuleServices,
  guildId: string,
  channelId: string,
): Promise<boolean> {
  const guild = services.client.guilds.cache.get(guildId) ?? null;
  const sessions = await findChannelVoiceSessions(services, guildId, channelId);
  for (const session of sessions) {
    cancelGraceExpiry(session.id);
    const done = await stripSessionRole(
      services,
      guild,
      session,
      "Voice role mapping removed",
    );
    if (done) await deleteVoiceSession(services, session.id);
  }
  return deleteMappingRecord(services, guildId, channelId);
}

export interface VoiceReconcileResult {
  readonly removed: number;
  readonly kept: number;
}

export async function reconcileVoiceSessions(
  services: ModuleServices,
  nowMs = Date.now(),
): Promise<VoiceReconcileResult> {
  let removed = 0;
  let kept = 0;
  for (const guild of services.client.guilds.cache.values()) {
    if (!services.modules.isEnabled(guild.id, VoiceRolesModuleName)) continue;
    const sessions = await listGuildVoiceSessions(
      services,
      guild.id,
      ReconcileSessionLimit,
    );
    if (sessions.length >= ReconcileSessionLimit) {
      services.observability.logger.warn(
        "[voiceroles] reconcile pass hit the session cap",
        { guildId: guild.id, cap: ReconcileSessionLimit },
      );
    }
    const byUser = new Map<string, VoiceSession[]>();
    for (const session of sessions) {
      const list = byUser.get(session.userId);
      if (list) list.push(session);
      else byUser.set(session.userId, [session]);
    }

    for (const session of sessions) {
      if (session.graceUntil !== null && session.graceUntil.getTime() > nowMs) {
        kept += 1;
        continue;
      }
      const channelId = activeChannelId(guild, session.userId);
      if (channelId === session.channelId) {
        kept += 1;
        continue;
      }
      const stillGrantedElsewhere = (byUser.get(session.userId) ?? []).some(
        (other) =>
          other.id !== session.id &&
          other.channelId === channelId &&
          other.roleId === session.roleId,
      );
      if (stillGrantedElsewhere) {
        cancelGraceExpiry(session.id);
        await deleteVoiceSession(services, session.id);
        removed += 1;
        continue;
      }
      cancelGraceExpiry(session.id);
      const done = await stripSessionRole(
        services,
        guild,
        session,
        "Voice role reconciled",
      );
      if (!done) {
        kept += 1;
        continue;
      }
      await deleteVoiceSession(services, session.id);
      removed += 1;
    }
  }
  return { removed, kept };
}
