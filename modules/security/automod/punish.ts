import type { ModuleServices } from "@lumi/module-kit";
import type { Guild } from "discord.js";
import { applyResponse, recordAutomaticCase } from "../../shared/security.js";
import type { SecurityConfig } from "../../shared/security-config.js";
import type { AutomodPunishment } from "./detect.js";

/** The member capabilities an automod punishment needs. */
export interface AutomodPunishableMember {
  readonly id: string;
  timeout(milliseconds: number, reason?: string): Promise<unknown>;
}

export interface AutomodPunishmentResult {
  readonly outcome: string;
  readonly heatCleared: boolean;
}

export interface ExecutePunishmentOptions {
  readonly services: ModuleServices;
  readonly guild: Guild;
  readonly security: SecurityConfig;
  readonly member: AutomodPunishableMember;
  readonly punishment: AutomodPunishment;
}

/**
 * Applies one automod punishment. Timeouts record a moderation case with the
 * configured duration and an expiry; quarantine delegates to `applyResponse`,
 * which records its own case. Warnings are reported back so the caller can post
 * the member-facing card.
 */
export async function executeAutomodPunishment(
  options: ExecutePunishmentOptions,
): Promise<AutomodPunishmentResult> {
  const { services, guild, security, member, punishment } = options;

  switch (punishment.kind) {
    case "warn":
      return { outcome: "warned", heatCleared: false };
    case "quarantine": {
      const outcome = await applyResponse(
        services,
        guild,
        security,
        member.id,
        "quarantine",
        punishment.reason,
      );
      return { outcome, heatCleared: outcome === "quarantined" };
    }
    case "timeout":
    case "filter-timeout": {
      const durationMs = punishment.minutes * 60_000;
      const timedOut = await member
        .timeout(durationMs, punishment.reason)
        .then(() => true)
        .catch(() => false);
      if (!timedOut) return { outcome: "failed", heatCleared: false };
      await recordAutomaticCase(services, {
        guildId: guild.id,
        action: "timeout",
        targetId: member.id,
        reason: punishment.reason,
        durationMs,
        expiresAt: new Date(Date.now() + durationMs),
        metadata: { source: "automod" },
      });
      return { outcome: "timed out", heatCleared: true };
    }
  }
}
