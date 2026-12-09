import type {
  CommandDefinition,
  ModuleServices,
  TaskDefinition,
} from "@lumi/module-kit";
import { errorMessage } from "@lumi/module-kit";
import { ephemeralCard, makeSuccessCard, makeWarningCard } from "@lumi/ui";
import {
  type Guild,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from "discord.js";
import { replyError } from "../../../shared/replies.js";
import { getModerationConfig } from "../config.js";
import { ModerationModuleName } from "../constants.js";
import {
  getCaseLink,
  getReason,
  recordCase,
  resolveModerationTarget,
} from "../helpers.js";
import { reasonAutocomplete } from "../reasons.js";

const MaxTimeoutMs = 2_147_483_647;
const VoiceMuteExpiryKey = "vcmute-expiry";
const unmuteTimers = new Map<string, ReturnType<typeof setTimeout>>();

interface VoiceMuteExpiryRecord {
  caseId: string | null;
  expiresAt: string;
}

export function cancelScheduledUnmute(guildId: string, userId: string): void {
  const key = `${guildId}:${userId}`;
  const existing = unmuteTimers.get(key);
  if (existing) {
    clearTimeout(existing);
    unmuteTimers.delete(key);
  }
}

export function clearUnmuteTimers(): void {
  for (const timer of unmuteTimers.values()) {
    clearTimeout(timer);
  }
  unmuteTimers.clear();
}

async function expireVoiceMute(
  services: ModuleServices,
  guildId: string,
  userId: string,
  caseId: string,
): Promise<void> {
  const guild =
    services.client.guilds.cache.get(guildId) ??
    (await services.client.guilds.fetch(guildId).catch(() => null));
  if (guild) {
    const member = await guild.members.fetch(userId).catch(() => null);
    if (member?.voice.channel) {
      await member.voice.setMute(false, "VC mute expired").catch(() => {});
    }
  }
  if (caseId) {
    await services.modlog
      ?.closeCase({
        guildId,
        caseId,
        reason: "Voice mute expired",
      })
      .catch(() => undefined);
  }
  await services.db.moduleData
    .delete(guildId, ModerationModuleName, userId, VoiceMuteExpiryKey)
    .catch(() => undefined);
}

function scheduleUnmute(
  services: ModuleServices,
  guildId: string,
  userId: string,
  caseId: string,
  remainingMs: number,
): void {
  const key = `${guildId}:${userId}`;
  cancelScheduledUnmute(guildId, userId);
  const delay = Math.min(remainingMs, MaxTimeoutMs);
  const timer = setTimeout(() => {
    unmuteTimers.delete(key);
    const next = remainingMs - delay;
    if (next > 0) {
      scheduleUnmute(services, guildId, userId, caseId, next);
      return;
    }
    void expireVoiceMute(services, guildId, userId, caseId).catch(
      (error: unknown) => {
        services.observability?.logger?.warn?.("voice mute expiry failed", {
          guildId,
          userId,
          error: errorMessage(error),
        });
      },
    );
  }, delay);
  timer.unref?.();
  unmuteTimers.set(key, timer);
}

async function hasBotMutePermission(
  guild: Guild,
  botId: string | undefined,
): Promise<boolean> {
  const botMember =
    guild.members.me ??
    (botId ? await guild.members.fetch(botId).catch(() => null) : null);
  return Boolean(botMember?.permissions.has(PermissionFlagsBits.MuteMembers));
}

export const vcmuteExpiryTask: TaskDefinition = {
  name: "vcmute-expiry",
  cron: "*/1 * * * *",
  async handler(services) {
    try {
      let after: string | undefined;
      for (;;) {
        const page = await services.db.moduleData.list<VoiceMuteExpiryRecord>({
          scope: "guild",
          moduleName: ModerationModuleName,
          key: VoiceMuteExpiryKey,
          limit: 200,
          ...(after !== undefined ? { after: { id: after } } : {}),
        });
        const now = Date.now();
        for (const entry of page.rows) {
          if (entry.guildId === null) continue;
          const expiresMs = Date.parse(entry.value?.expiresAt ?? "");
          if (Number.isFinite(expiresMs) && expiresMs > now) continue;
          cancelScheduledUnmute(entry.guildId, entry.targetId);
          await expireVoiceMute(
            services,
            entry.guildId,
            entry.targetId,
            entry.value?.caseId ?? "",
          );
        }
        if (!page.hasMore) break;
        after = page.rows.at(-1)?.id;
        if (after === undefined) break;
      }
    } catch (error) {
      services.observability?.logger?.warn?.(
        "[mod] vcmute expiry sweep failed",
        { error },
      );
      return;
    }
  },
};

export const vcmuteDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("vcmute")
    .setDescription("Mute a user in voice channels")
    .setDefaultMemberPermissions(PermissionFlagsBits.MuteMembers)
    .addUserOption((o) =>
      o.setName("user").setDescription("User to mute").setRequired(true),
    )
    .addIntegerOption((o) =>
      o
        .setName("duration")
        .setDescription("Duration in minutes (0 = permanent)")
        .setMinValue(0)
        .setMaxValue(40320)
        .setRequired(false),
    )
    .addStringOption((o) =>
      o
        .setName("reason")
        .setDescription("Reason")
        .setMaxLength(512)
        .setRequired(false)
        .setAutocomplete(true),
    ),
  requiredPermit: "mod.vcmute",
  botPermissions: [PermissionFlagsBits.MuteMembers],
  autocomplete: reasonAutocomplete,
  async execute(interaction, services) {
    const target = interaction.options.getUser("user", true);
    const duration = interaction.options.getInteger("duration") ?? 0;
    const reason = getReason(interaction);
    const guild = interaction.guild!;

    try {
      if (!(await hasBotMutePermission(guild, interaction.client.user?.id))) {
        await replyError(
          interaction,
          "Missing permission",
          "I need the Mute Members permission to do that.",
        );
        return;
      }

      const config = await getModerationConfig(services, guild.id);
      const resolved = await resolveModerationTarget(interaction, {
        target,
        config,
        action: "mute",
        requireMember: true,
        checkImmune: true,
      });
      if (!resolved.ok || !resolved.member) return;
      const { member } = resolved;

      if (!member.voice.channel) {
        await replyError(
          interaction,
          "Not in VC",
          "User is not in a voice channel",
        );
        return;
      }

      await member.voice.setMute(true, reason);

      const expiresAt =
        duration > 0 ? new Date(Date.now() + duration * 60 * 1000) : null;

      const recorded = await recordCase(services, {
        guildId: guild.id,
        action: "voice",
        targetId: target.id,
        moderatorId: interaction.user.id,
        reason,
        ...getCaseLink(interaction),
        ...(duration > 0 ? { durationMs: duration * 60_000 } : {}),
        ...(expiresAt ? { expiresAt } : {}),
        metadata: { duration },
      });

      if (expiresAt) {
        await services.db.moduleData.set<VoiceMuteExpiryRecord>(
          guild.id,
          ModerationModuleName,
          target.id,
          VoiceMuteExpiryKey,
          {
            caseId: recorded.ok ? recorded.record.id : null,
            expiresAt: expiresAt.toISOString(),
          },
        );
        scheduleUnmute(
          services,
          guild.id,
          target.id,
          recorded.ok ? recorded.record.id : "",
          duration * 60 * 1000,
        );
      } else {
        cancelScheduledUnmute(guild.id, target.id);
        await services.db.moduleData
          .delete(guild.id, ModerationModuleName, target.id, VoiceMuteExpiryKey)
          .catch(() => undefined);
      }

      await interaction.reply(
        ephemeralCard(
          makeWarningCard("VC muted", [
            {
              rows: [
                { label: "User", value: target.tag },
                {
                  label: "Duration",
                  value:
                    duration > 0
                      ? `${duration} minute${duration === 1 ? "" : "s"}`
                      : "Permanent",
                },
                { label: "Reason", value: reason },
                ...(recorded.ok
                  ? []
                  : [{ label: "Case", value: "Not recorded" }]),
              ],
            },
          ]),
        ),
      );
    } catch (e) {
      await replyError(interaction, "VC mute failed", errorMessage(e));
    }
  },
};

export const vcmuteRemoveDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("unvcmute")
    .setDescription("Remove voice mute from a user")
    .setDefaultMemberPermissions(PermissionFlagsBits.MuteMembers)
    .addUserOption((o) =>
      o.setName("user").setDescription("User to unmute").setRequired(true),
    )
    .addStringOption((o) =>
      o
        .setName("reason")
        .setDescription("Reason")
        .setMaxLength(512)
        .setRequired(false),
    ),
  requiredPermit: "mod.vcmute",
  botPermissions: [PermissionFlagsBits.MuteMembers],
  async execute(interaction, services) {
    const target = interaction.options.getUser("user", true);
    const reason = getReason(interaction);
    const guild = interaction.guild!;

    try {
      if (!(await hasBotMutePermission(guild, interaction.client.user?.id))) {
        await replyError(
          interaction,
          "Missing permission",
          "I need the Mute Members permission to do that.",
        );
        return;
      }

      const resolved = await resolveModerationTarget(interaction, {
        target,
        action: "unmute",
        requireMember: true,
        checkImmune: false,
      });
      if (!resolved.ok || !resolved.member) return;
      const { member } = resolved;

      cancelScheduledUnmute(guild.id, target.id);
      await member.voice.setMute(false, reason);

      await services.db.moduleData
        .delete(guild.id, ModerationModuleName, target.id, VoiceMuteExpiryKey)
        .catch(() => undefined);

      const activeVoiceCase = await services.db.moderation
        .findActive(guild.id, "voice", target.id)
        .catch(() => null);
      if (activeVoiceCase) {
        await services.modlog
          ?.closeCase({
            guildId: guild.id,
            caseId: activeVoiceCase.id,
            reason: "Voice mute removed",
          })
          .catch(() => undefined);
      }

      const recorded = await recordCase(services, {
        guildId: guild.id,
        action: "unvoice",
        targetId: target.id,
        moderatorId: interaction.user.id,
        reason,
        ...getCaseLink(interaction),
      });

      await interaction.reply(
        ephemeralCard(
          makeSuccessCard("VC unmuted", [
            {
              rows: [
                { label: "User", value: target.tag },
                { label: "Reason", value: reason },
                ...(recorded.ok
                  ? []
                  : [{ label: "Case", value: "Not recorded" }]),
              ],
            },
          ]),
        ),
      );
    } catch (e) {
      await replyError(interaction, "VC unmute failed", errorMessage(e));
    }
  },
};
