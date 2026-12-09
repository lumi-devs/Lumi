import type { CardRow } from "@lumi/ui";
import { AuditLogEvent, type VoiceState } from "discord.js";
import { isGuildOnThisProcess } from "../../../shared/guards.js";

import { findAuditEntry } from "../audit.js";
import {
  getLoggingConfig,
  isLoggingEnabled,
  type LogEvent,
  resolveLogChannel,
} from "../config.js";
import {
  channelRef,
  type GuildInfo,
  type LogCardModel,
  logCard,
  renderLogCard,
  row,
  userRef,
} from "../format.js";
import { logListener } from "../listeners.js";
import { logRuntime } from "../runtime.js";

export type VoiceChangeKind = "joined" | "left" | "moved" | "state";

export interface VoiceChangeInput {
  readonly guild: GuildInfo;
  readonly memberId: string;
  readonly kind: VoiceChangeKind;
  readonly fromChannelId?: string | null | undefined;
  readonly toChannelId?: string | null | undefined;
  readonly memberCount?: number | undefined;
  readonly flags?: readonly string[] | undefined;
  readonly actorId?: string | null | undefined;
  readonly avatarUrl?: string | null | undefined;
  readonly at?: Date | undefined;
}

export function voiceChangeCard(input: VoiceChangeInput): LogCardModel {
  const titles: Record<VoiceChangeKind, string> = {
    joined: "Voice joined",
    left: "Voice left",
    moved: "Voice moved",
    state: "Voice state updated",
  };
  const details: (CardRow | null)[] = [];
  if (input.kind === "joined") {
    if (input.toChannelId) {
      details.push(row("Channel", channelRef(input.toChannelId)));
    }
    if (input.memberCount !== undefined) {
      details.push(row("Members now", String(input.memberCount)));
    }
  } else if (input.kind === "left") {
    if (input.fromChannelId) {
      details.push(row("Channel", channelRef(input.fromChannelId)));
    }
    if (input.memberCount !== undefined) {
      details.push(row("Members left", String(input.memberCount)));
    }
  } else if (input.kind === "moved") {
    details.push(
      row(
        "From",
        input.fromChannelId ? channelRef(input.fromChannelId) : "*None*",
      ),
    );
    details.push(
      row("To", input.toChannelId ? channelRef(input.toChannelId) : "*None*"),
    );
  }
  if (input.flags && input.flags.length > 0) {
    details.push(row("State", input.flags.join(" · ")));
  }

  return logCard({
    accent: "info",
    title: titles[input.kind],
    guild: input.guild,
    target: row("Member", userRef(input.memberId)),
    actorId: input.actorId,
    details,
    thumbnailUrl: input.avatarUrl ?? undefined,
    at: input.at,
  });
}

function collectFlags(oldState: VoiceState, newState: VoiceState): string[] {
  const flags: string[] = [];
  if (oldState.serverMute !== newState.serverMute) {
    flags.push(newState.serverMute ? "Server muted" : "Server unmuted");
  }
  if (oldState.serverDeaf !== newState.serverDeaf) {
    flags.push(newState.serverDeaf ? "Server deafened" : "Server undeafened");
  }
  if (oldState.streaming !== newState.streaming) {
    flags.push(newState.streaming ? "Stream started" : "Stream stopped");
  }
  if (oldState.selfVideo !== newState.selfVideo) {
    flags.push(newState.selfVideo ? "Camera on" : "Camera off");
  }
  return flags;
}

export const onVoiceStateUpdate = logListener<[VoiceState, VoiceState]>(
  "voiceStateUpdate",
  async (oldState, newState, services) => {
    const guild = newState.guild ?? oldState.guild;
    if (!guild || !isGuildOnThisProcess(services.client, guild)) return;
    if (!isLoggingEnabled(services, guild.id)) return;

    const member = newState.member ?? oldState.member;
    if (!member || member.user.bot) return;

    const joined = !oldState.channelId && Boolean(newState.channelId);
    const left = Boolean(oldState.channelId) && !newState.channelId;
    const moved =
      Boolean(oldState.channelId) &&
      Boolean(newState.channelId) &&
      oldState.channelId !== newState.channelId;
    const flags = collectFlags(oldState, newState);
    if (!joined && !left && !moved && flags.length === 0) return;

    const config = await getLoggingConfig(services, guild.id);
    const candidates: LogEvent[] = [];
    if (joined) candidates.push("voiceJoin");
    if (left) candidates.push("voiceLeave");
    if (moved) candidates.push("voiceMove");
    if (flags.length > 0) candidates.push("voiceState");
    const channelId = candidates
      .map((event) => resolveLogChannel(config, event))
      .find((value): value is string => Boolean(value));
    if (!channelId) return;

    let actorId: string | null = null;
    if (moved) {
      const entry = await findAuditEntry(
        services,
        guild,
        AuditLogEvent.MemberMove,
        member.id,
        {
          match: (candidate) => {
            const extra = candidate.extra as {
              channel?: { id?: string } | null;
            } | null;
            return (
              !extra?.channel?.id || extra.channel.id === newState.channelId
            );
          },
        },
      );
      actorId = entry?.executorId ?? null;
      if (actorId === services.client.user?.id && flags.length === 0) return;
    } else if (flags.length > 0) {
      const entry = await findAuditEntry(
        services,
        guild,
        AuditLogEvent.MemberUpdate,
        member.id,
        {
          match: (candidate) =>
            candidate.changes.some(
              (change) => change.key === "mute" || change.key === "deaf",
            ),
        },
      );
      actorId = entry?.executorId ?? null;
    }

    const kind: VoiceChangeKind = joined
      ? "joined"
      : left
        ? "left"
        : moved
          ? "moved"
          : "state";
    const dedupeKey = `voice:${guild.id}:${member.id}:${kind}:${oldState.channelId ?? "none"}:${newState.channelId ?? "none"}:${flags.join("|")}`;
    if (!logRuntime.claim(dedupeKey)) return;

    const memberCount = joined
      ? newState.channel?.members.size
      : left
        ? oldState.channel?.members.size
        : undefined;

    await logRuntime.send(
      services,
      guild.id,
      channelId,
      renderLogCard(
        voiceChangeCard({
          guild: { id: guild.id, name: guild.name },
          memberId: member.id,
          kind,
          fromChannelId: oldState.channelId,
          toChannelId: newState.channelId,
          memberCount,
          flags,
          actorId,
          avatarUrl: member.displayAvatarURL({ size: 128 }),
        }),
      ),
    );
  },
);
