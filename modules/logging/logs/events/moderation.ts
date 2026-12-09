import { AuditLogEvent, type GuildBan } from "discord.js";
import { isGuildOnThisProcess } from "../../../shared/guards.js";

import { findAuditEntry } from "../audit.js";
import { resolveEventRoute } from "../config.js";
import {
  type GuildInfo,
  type LogCardModel,
  logCard,
  renderLogCard,
  row,
  userRef,
} from "../format.js";
import { logListener } from "../listeners.js";
import { logRuntime } from "../runtime.js";

export interface ModerationBanInput {
  readonly guild: GuildInfo;
  readonly userId: string;
  readonly banned: boolean;
  readonly actorId?: string | null | undefined;
  readonly reason?: string | null | undefined;
  readonly avatarUrl?: string | null | undefined;
  readonly at?: Date | undefined;
}

export function moderationBanCard(input: ModerationBanInput): LogCardModel {
  return logCard({
    accent: input.banned ? "danger" : "warning",
    title: input.banned ? "Member banned" : "Member unbanned",
    guild: input.guild,
    target: row("Member", userRef(input.userId)),
    actorId: input.actorId,
    reason: input.reason,
    thumbnailUrl: input.avatarUrl ?? undefined,
    at: input.at,
  });
}

export const onGuildBanAdd = logListener<[GuildBan]>(
  "guildBanAdd",
  async (ban, services) => {
    if (!isGuildOnThisProcess(services.client, ban.guild)) return;

    const route = await resolveEventRoute(
      services,
      ban.guild.id,
      "moderationBan",
    );
    if (!route) return;
    if (!logRuntime.claim(`moderationBan:${ban.guild.id}:${ban.user.id}`)) {
      return;
    }

    const entry = await findAuditEntry(
      services,
      ban.guild,
      AuditLogEvent.MemberBanAdd,
      ban.user.id,
    );
    await logRuntime.send(
      services,
      ban.guild.id,
      route.channelId,
      renderLogCard(
        moderationBanCard({
          guild: { id: ban.guild.id, name: ban.guild.name },
          userId: ban.user.id,
          banned: true,
          actorId: entry?.executorId ?? null,
          reason: entry?.reason ?? ban.reason ?? null,
          avatarUrl: ban.user.displayAvatarURL({ size: 128 }),
        }),
      ),
    );
  },
);

export const onGuildBanRemove = logListener<[GuildBan]>(
  "guildBanRemove",
  async (ban, services) => {
    if (!isGuildOnThisProcess(services.client, ban.guild)) return;

    const route = await resolveEventRoute(
      services,
      ban.guild.id,
      "moderationUnban",
    );
    if (!route) return;
    if (!logRuntime.claim(`moderationUnban:${ban.guild.id}:${ban.user.id}`)) {
      return;
    }

    const entry = await findAuditEntry(
      services,
      ban.guild,
      AuditLogEvent.MemberBanRemove,
      ban.user.id,
    );
    await logRuntime.send(
      services,
      ban.guild.id,
      route.channelId,
      renderLogCard(
        moderationBanCard({
          guild: { id: ban.guild.id, name: ban.guild.name },
          userId: ban.user.id,
          banned: false,
          actorId: entry?.executorId ?? null,
          reason: entry?.reason ?? null,
          avatarUrl: ban.user.displayAvatarURL({ size: 128 }),
        }),
      ),
    );
  },
);
