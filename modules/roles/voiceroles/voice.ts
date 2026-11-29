import type { ModuleServices } from "@lumi/module-kit";
import type { VoiceState } from "discord.js";
import {
  addMemberRoles,
  fetchMember,
  removeMemberRoles,
} from "../../shared/roles.js";
import { getVoiceRolesConfig, VoiceRolesModuleName } from "./config.js";
import { resolveGraceUntil, selectVoiceRoleMapping } from "./logic.js";
import {
  deleteVoiceSession,
  findVoiceSessions,
  getVoiceRoleMapping,
  listExpiredVoiceSessions,
  listVoiceRoleMappings,
  markVoiceSessionGrace,
  upsertVoiceSession,
  type VoiceSession,
} from "./store.js";

const graceExpiryTimers = new Map<string, ReturnType<typeof setTimeout>>();
const MaxTimerDelayMs = 2_147_483_647;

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
  if (!config.enabled) return;

  const userId = newState.id;
  const nowMs = Date.now();

  if (oldState.channelId) {
    const sessions = await findVoiceSessions(
      services,
      guild.id,
      userId,
      oldState.channelId,
    );
    for (const session of sessions) {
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
      const member = await fetchMember(guild, session.userId);
      if (member) {
        await removeMemberRoles(
          services,
          guild,
          member,
          [session.roleId],
          "Voice role removed",
        );
      }
      await deleteVoiceSession(services, session.id);
    }
  }

  if (!newState.channelId) {
    return;
  }
  const channel = newState.channel;
  if (!channel?.isVoiceBased()) return;
  const member = newState.member;
  if (!member || member.user.bot) return;

  const mappings = await listVoiceRoleMappings(services, guild.id);
  const mapping = selectVoiceRoleMapping(
    mappings,
    channel.id,
    channel.parentId,
  );
  if (!mapping) return;

  const existingSessions = await findVoiceSessions(
    services,
    guild.id,
    member.id,
    channel.id,
  );
  const hasRole = member.roles.cache.has(mapping.roleId);
  const tracked =
    existingSessions.some((session) => session.roleId === mapping.roleId) ||
    !hasRole;
  if (!tracked) return;

  for (const existing of existingSessions) {
    if (existing.roleId === mapping.roleId) {
      cancelGraceExpiry(existing.id);
    }
  }

  const upserted = await upsertVoiceSession(services, {
    guildId: guild.id,
    userId: member.id,
    channelId: channel.id,
    roleId: mapping.roleId,
    nowMs,
  });
  cancelGraceExpiry(upserted.id);
  await addMemberRoles(
    services,
    guild,
    member,
    [mapping.roleId],
    "Voice role assigned",
  );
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
