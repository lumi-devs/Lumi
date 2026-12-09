import { formatTimestamp } from "@lumi/ui";
import {
  AuditLogEvent,
  type GuildMember,
  type PartialGuildMember,
  type PartialUser,
  type User,
} from "discord.js";

import { findAuditEntry } from "../audit.js";
import { resolveEventRoute } from "../config.js";
import {
  boundedList,
  type GuildInfo,
  inlineCode,
  type LogCardModel,
  logCard,
  renderLogCard,
  roleRef,
  row,
  singleLine,
  userRef,
} from "../format.js";
import { logListener } from "../listeners.js";
import { isGuildOnThisProcess, logRuntime } from "../runtime.js";

function guildInfo(member: { guild: { id: string; name: string } }): GuildInfo {
  return { id: member.guild.id, name: member.guild.name };
}

export interface MemberJoinInput {
  readonly guild: GuildInfo;
  readonly memberId: string;
  readonly avatarUrl?: string | null | undefined;
  readonly accountCreatedAt: Date;
  readonly joinedAt?: Date | null | undefined;
  readonly memberCount?: number | undefined;
  readonly at?: Date | undefined;
}

export function memberJoinCard(input: MemberJoinInput): LogCardModel {
  return logCard({
    accent: "success",
    title: "Member joined",
    guild: input.guild,
    target: row("Member", userRef(input.memberId)),
    details: [
      row("Account created", formatTimestamp(input.accountCreatedAt, "R")),
      input.joinedAt ? row("Joined", formatTimestamp(input.joinedAt, "f")) : null,
      input.memberCount !== undefined
        ? row("Members", String(input.memberCount))
        : null,
    ],
    thumbnailUrl: input.avatarUrl ?? undefined,
    at: input.at,
  });
}

export interface MemberLeaveInput {
  readonly guild: GuildInfo;
  readonly memberId: string;
  readonly avatarUrl?: string | null | undefined;
  readonly joinedAt?: Date | null | undefined;
  readonly kicked?: boolean | undefined;
  readonly actorId?: string | null | undefined;
  readonly reason?: string | null | undefined;
  readonly at?: Date | undefined;
}

export function memberLeaveCard(input: MemberLeaveInput): LogCardModel {
  return logCard({
    accent: input.kicked ? "warning" : "muted",
    title: input.kicked ? "Member kicked" : "Member left",
    guild: input.guild,
    target: row("Member", userRef(input.memberId)),
    actorId: input.actorId,
    reason: input.reason,
    details: [
      input.joinedAt ? row("Joined", formatTimestamp(input.joinedAt, "f")) : null,
    ],
    thumbnailUrl: input.avatarUrl ?? undefined,
    at: input.at,
  });
}

export interface MemberNicknameInput {
  readonly guild: GuildInfo;
  readonly memberId: string;
  readonly before: string | null;
  readonly after: string | null;
  readonly actorId?: string | null | undefined;
  readonly reason?: string | null | undefined;
  readonly avatarUrl?: string | null | undefined;
  readonly at?: Date | undefined;
}

export function memberNicknameCard(input: MemberNicknameInput): LogCardModel {
  const value = (nickname: string | null): string =>
    nickname ? inlineCode(singleLine(nickname, 100)) : "*None*";
  return logCard({
    accent: "info",
    title: "Member nickname updated",
    guild: input.guild,
    target: row("Member", userRef(input.memberId)),
    actorId: input.actorId,
    reason: input.reason,
    details: [
      row("Before", value(input.before)),
      row("After", value(input.after)),
    ],
    thumbnailUrl: input.avatarUrl ?? undefined,
    at: input.at,
  });
}

export interface MemberRolesInput {
  readonly guild: GuildInfo;
  readonly memberId: string;
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly actorId?: string | null | undefined;
  readonly reason?: string | null | undefined;
  readonly avatarUrl?: string | null | undefined;
  readonly at?: Date | undefined;
}

export function memberRolesCard(input: MemberRolesInput): LogCardModel {
  return logCard({
    accent: "info",
    title: "Member roles updated",
    guild: input.guild,
    target: row("Member", userRef(input.memberId)),
    actorId: input.actorId,
    reason: input.reason,
    details: [
      row("Added", boundedList(input.added, 10, roleRef)),
      row("Removed", boundedList(input.removed, 10, roleRef)),
    ],
    thumbnailUrl: input.avatarUrl ?? undefined,
    at: input.at,
  });
}

export interface MemberTimeoutInput {
  readonly guild: GuildInfo;
  readonly memberId: string;
  readonly applied: boolean;
  readonly until: Date | null;
  readonly actorId?: string | null | undefined;
  readonly reason?: string | null | undefined;
  readonly avatarUrl?: string | null | undefined;
  readonly at?: Date | undefined;
}

export function memberTimeoutCard(input: MemberTimeoutInput): LogCardModel {
  const until = input.until
    ? `${formatTimestamp(input.until, "f")} (${formatTimestamp(input.until, "R")})`
    : "Removed";
  return logCard({
    accent: input.applied ? "warning" : "info",
    title: input.applied
      ? "Member timeout applied"
      : "Member timeout removed",
    guild: input.guild,
    target: row("Member", userRef(input.memberId)),
    actorId: input.actorId,
    reason: input.reason,
    details: [row("Until", until)],
    thumbnailUrl: input.avatarUrl ?? undefined,
    at: input.at,
  });
}

export interface MemberProfileInput {
  readonly guild: GuildInfo;
  readonly memberId: string;
  readonly usernameBefore?: string | null | undefined;
  readonly usernameAfter?: string | null | undefined;
  readonly avatarChanged?: boolean | undefined;
  readonly actorId?: string | null | undefined;
  readonly avatarUrl?: string | null | undefined;
  readonly at?: Date | undefined;
}

export function memberProfileCard(input: MemberProfileInput): LogCardModel {
  const usernameChanged =
    input.usernameBefore !== undefined &&
    input.usernameAfter !== undefined &&
    input.usernameBefore !== input.usernameAfter;
  return logCard({
    accent: "info",
    title: "Member profile updated",
    guild: input.guild,
    target: row("Member", userRef(input.memberId)),
    actorId: input.actorId,
    details: [
      usernameChanged
        ? row(
            "Username",
            `${inlineCode(singleLine(input.usernameBefore ?? "", 80))} → ${inlineCode(singleLine(input.usernameAfter ?? "", 80))}`,
          )
        : null,
      input.avatarChanged ? row("Avatar", "Updated") : null,
    ],
    thumbnailUrl: input.avatarUrl ?? undefined,
    at: input.at,
  });
}

export const onGuildMemberAdd = logListener<[GuildMember]>(
  "guildMemberAdd",
  async (member, services) => {
    if (!isGuildOnThisProcess(services.client, member.guild)) return;
    if (member.id === services.client.user?.id) return;

    const route = await resolveEventRoute(
      services,
      member.guild.id,
      "memberJoin",
    );
    if (!route) return;
    if (!logRuntime.claim(`memberAdd:${member.guild.id}:${member.id}`)) return;

    await logRuntime.send(
      services,
      member.guild.id,
      route.channelId,
      renderLogCard(
        memberJoinCard({
          guild: guildInfo(member),
          memberId: member.id,
          avatarUrl: member.displayAvatarURL({ size: 128 }),
          accountCreatedAt: member.user.createdAt,
          joinedAt: member.joinedAt,
          memberCount: member.guild.memberCount,
        }),
      ),
    );
  },
);

export const onGuildMemberRemove = logListener<
  [GuildMember | PartialGuildMember]
>("guildMemberRemove",
  async (member, services) => {
    if (!isGuildOnThisProcess(services.client, member.guild)) return;
    if (member.id === services.client.user?.id) return;

    const route = await resolveEventRoute(
      services,
      member.guild.id,
      "memberLeave",
    );
    if (!route) return;
    if (!logRuntime.claim(`memberRemove:${member.guild.id}:${member.id}`)) {
      return;
    }

    const entry = await findAuditEntry(
      services,
      member.guild,
      AuditLogEvent.MemberKick,
      member.id,
    );
    if (!entry) {
      const ban = await findAuditEntry(
        services,
        member.guild,
        AuditLogEvent.MemberBanAdd,
        member.id,
      );
      // A ban also removes the member; the moderation card owns that event.
      if (ban) return;
    }
    const kicked = Boolean(entry);

    await logRuntime.send(
      services,
      member.guild.id,
      route.channelId,
      renderLogCard(
        memberLeaveCard({
          guild: guildInfo(member),
          memberId: member.id,
          avatarUrl: member.displayAvatarURL({ size: 128 }),
          joinedAt: member.joinedAt,
          kicked,
          actorId: entry?.executorId ?? null,
          reason: entry?.reason ?? null,
        }),
      ),
    );
  },
);

export const onGuildMemberUpdate = logListener<
  [GuildMember | PartialGuildMember, GuildMember]
>("guildMemberUpdate", async (oldMember, newMember, services) => {
  if (!isGuildOnThisProcess(services.client, newMember.guild)) return;
  if (newMember.id === services.client.user?.id) return;

  const guildId = newMember.guild.id;
  const guild = guildInfo(newMember);
  const avatarUrl = newMember.displayAvatarURL({ size: 128 });
  const oldRoles = oldMember.roles.cache;
  const newRoles = newMember.roles.cache;
  const addedRoles = [...newRoles.keys()].filter((id) => !oldRoles.has(id));
  const removedRoles = [...oldRoles.keys()].filter((id) => !newRoles.has(id));

  if (oldMember.nickname !== newMember.nickname) {
    const route = await resolveEventRoute(
      services,
      guildId,
      "memberNickname",
    );
    if (route) {
      const entry = await findAuditEntry(
        services,
        newMember.guild,
        AuditLogEvent.MemberUpdate,
        newMember.id,
        { match: (candidate) => candidate.changes.some((change) => change.key === "nick") },
      );
      const actorId = entry?.executorId ?? null;
      if (
        actorId !== services.client.user?.id &&
        logRuntime.claim(
          `memberNick:${guildId}:${newMember.id}:${newMember.nickname ?? ""}`,
        )
      ) {
        await logRuntime.send(
          services,
          guildId,
          route.channelId,
          renderLogCard(
            memberNicknameCard({
              guild,
              memberId: newMember.id,
              before: oldMember.nickname,
              after: newMember.nickname,
              actorId,
              reason: entry?.reason ?? null,
              avatarUrl,
            }),
          ),
        );
      }
    }
  }

  if (addedRoles.length > 0 || removedRoles.length > 0) {
    const route = await resolveEventRoute(services, guildId, "memberRoles");
    if (route) {
      const entry = await findAuditEntry(
        services,
        newMember.guild,
        AuditLogEvent.MemberRoleUpdate,
        newMember.id,
      );
      const actorId = entry?.executorId ?? null;
      const dedupeKey = `memberRoles:${guildId}:${newMember.id}:${[...addedRoles].sort().join(",")}:${[...removedRoles].sort().join(",")}`;
      if (
        actorId !== services.client.user?.id &&
        logRuntime.claim(dedupeKey)
      ) {
        await logRuntime.send(
          services,
          guildId,
          route.channelId,
          renderLogCard(
            memberRolesCard({
              guild,
              memberId: newMember.id,
              added: addedRoles,
              removed: removedRoles,
              actorId,
              reason: entry?.reason ?? null,
              avatarUrl,
            }),
          ),
        );
      }
    }
  }

  const oldTimeout = oldMember.communicationDisabledUntilTimestamp;
  const newTimeout = newMember.communicationDisabledUntilTimestamp;
  if (oldTimeout !== newTimeout) {
    const route = await resolveEventRoute(services, guildId, "memberTimeout");
    if (route) {
      const entry = await findAuditEntry(
        services,
        newMember.guild,
        AuditLogEvent.MemberUpdate,
        newMember.id,
        {
          match: (candidate) =>
            candidate.changes.some(
              (change) => change.key === "communication_disabled_until",
            ),
        },
      );
      const until = newMember.communicationDisabledUntil;
      if (
        logRuntime.claim(
          `memberTimeout:${guildId}:${newMember.id}:${newTimeout ?? "none"}`,
        )
      ) {
        await logRuntime.send(
          services,
          guildId,
          route.channelId,
          renderLogCard(
            memberTimeoutCard({
              guild,
              memberId: newMember.id,
              applied: newTimeout !== null,
              until,
              actorId: entry?.executorId ?? null,
              reason: entry?.reason ?? null,
              avatarUrl,
            }),
          ),
        );
      }
    }
  }
});

export const onUserUpdate = logListener<[User | PartialUser, User]>(
  "userUpdate",
  async (oldUser, newUser, services) => {
    if (newUser.id === services.client.user?.id) return;

    const previousUsername =
      "username" in oldUser ? oldUser.username : undefined;
    const usernameChanged =
      previousUsername !== undefined && previousUsername !== newUser.username;
    const avatarChanged = oldUser.avatar !== newUser.avatar;
    if (!usernameChanged && !avatarChanged) return;

    for (const guild of services.client.guilds.cache.values()) {
      if (!isGuildOnThisProcess(services.client, guild)) continue;
      if (!guild.members.cache.has(newUser.id)) continue;

      const route = await resolveEventRoute(
        services,
        guild.id,
        "memberProfile",
      );
      if (!route) continue;

      const dedupeKey = `memberProfile:${guild.id}:${newUser.id}:${newUser.avatar ?? "none"}:${newUser.username}`;
      if (!logRuntime.claim(dedupeKey)) continue;

      await logRuntime.send(
        services,
        guild.id,
        route.channelId,
        renderLogCard(
          memberProfileCard({
            guild: { id: guild.id, name: guild.name },
            memberId: newUser.id,
            usernameBefore: previousUsername,
            usernameAfter: newUser.username,
            avatarChanged,
            actorId: newUser.id,
            avatarUrl: newUser.displayAvatarURL({ size: 128 }),
          }),
        ),
      );
    }
  },
);
