import type { ModuleServices } from "@lumi/module-kit";
import {
  type AuditLogEvent,
  type Guild,
  type GuildAuditLogsEntry,
  PermissionFlagsBits,
} from "discord.js";

const DefaultWindowMs = 15_000;
const FailureRetryMs = 60_000;
const MaxUnavailableEntries = 1_000;

const unavailableUntil = new Map<string, number>();

export function resetAuditLogCache(): void {
  unavailableUntil.clear();
}

export interface AuditMatchOptions {
  readonly match?: ((entry: GuildAuditLogsEntry) => boolean) | undefined;
  readonly windowMs?: number | undefined;
  readonly now?: number | undefined;
}

function canReadAuditLog(guild: Guild): boolean {
  const me = guild.members.me;
  return Boolean(me?.permissions.has(PermissionFlagsBits.ViewAuditLog));
}

/**
 * Finds the audit-log entry that explains a gateway event. Discord does not
 * expose an executor on the event itself, so this looks up the newest entry
 * for the same target inside a short window. Missing permissions and transient
 * failures degrade to "unknown actor" without throwing.
 */
export async function findAuditEntry(
  services: ModuleServices,
  guild: Guild,
  type: AuditLogEvent,
  targetId: string,
  options: AuditMatchOptions = {},
): Promise<GuildAuditLogsEntry | null> {
  if (!canReadAuditLog(guild)) return null;

  const now = options.now ?? Date.now();
  if ((unavailableUntil.get(guild.id) ?? 0) > now) return null;

  try {
    const logs = await guild.fetchAuditLogs({ type, limit: 8 });
    const windowMs = options.windowMs ?? DefaultWindowMs;
    for (const entry of logs.entries.values()) {
      if (entry.targetId !== targetId) continue;
      if (now - entry.createdTimestamp > windowMs) continue;
      if (options.match && !options.match(entry)) continue;
      return entry;
    }
    return null;
  } catch (error) {
    while (unavailableUntil.size >= MaxUnavailableEntries) {
      const oldest = unavailableUntil.keys().next().value;
      if (oldest === undefined) break;
      unavailableUntil.delete(oldest);
    }
    unavailableUntil.set(guild.id, now + FailureRetryMs);
    services.observability?.logger?.warn?.("[logging] audit log lookup failed", {
      guildId: guild.id,
      error,
    });
    return null;
  }
}
