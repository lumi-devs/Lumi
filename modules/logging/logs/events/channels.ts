import type { ModuleServices } from "@lumi/module-kit";
import {
  type AnyThreadChannel,
  AuditLogEvent,
  ChannelType,
  type Guild,
  type GuildBasedChannel,
  type NonThreadGuildBasedChannel,
} from "discord.js";
import { findAuditEntry } from "../audit.js";
import { resolveEventRoute } from "../config.js";
import {
  channelRef,
  type GuildInfo,
  inlineCode,
  type LogCardModel,
  logCard,
  renderLogCard,
  row,
  singleLine,
} from "../format.js";
import { logListener } from "../listeners.js";
import { isGuildOnThisProcess, logRuntime } from "../runtime.js";

export interface ChannelChange {
  readonly label: string;
  readonly value: string;
}

export interface ChannelChangeInput {
  readonly guild: GuildInfo;
  readonly channelId: string;
  readonly kind: "created" | "deleted" | "updated";
  readonly actorId?: string | null | undefined;
  readonly reason?: string | null | undefined;
  readonly changes: readonly ChannelChange[];
  readonly at?: Date | undefined;
}

export function channelChangeCard(input: ChannelChangeInput): LogCardModel {
  const titles: Record<ChannelChangeInput["kind"], string> = {
    created: "Channel created",
    deleted: "Channel deleted",
    updated: "Channel updated",
  };
  return logCard({
    accent: input.kind === "deleted" ? "danger" : "info",
    title: titles[input.kind],
    guild: input.guild,
    target: row("Channel", channelRef(input.channelId)),
    actorId: input.actorId,
    reason: input.reason,
    details: input.changes.map((change) => row(change.label, change.value)),
    at: input.at,
  });
}

export interface ThreadChangeInput {
  readonly guild: GuildInfo;
  readonly threadId: string;
  readonly created: boolean;
  readonly parentId?: string | null | undefined;
  readonly threadName: string;
  readonly actorId?: string | null | undefined;
  readonly reason?: string | null | undefined;
  readonly at?: Date | undefined;
}

export function threadChangeCard(input: ThreadChangeInput): LogCardModel {
  return logCard({
    accent: input.created ? "info" : "danger",
    title: input.created ? "Thread created" : "Thread deleted",
    guild: input.guild,
    target: row("Thread", channelRef(input.threadId)),
    actorId: input.actorId,
    reason: input.reason,
    details: [
      row("Name", inlineCode(singleLine(input.threadName, 100))),
      input.parentId ? row("Parent", channelRef(input.parentId)) : null,
    ],
    at: input.at,
  });
}

function channelTypeLabel(type: ChannelType): string {
  const name = ChannelType[type];
  return typeof name === "string"
    ? name.replace(/([a-z])([A-Z])/g, "$1 $2")
    : "Unknown";
}

function channelName(channel: GuildBasedChannel): string {
  return "name" in channel && typeof channel.name === "string"
    ? channel.name
    : "unknown";
}

function channelParentId(channel: GuildBasedChannel): string | null {
  return "parentId" in channel && typeof channel.parentId === "string"
    ? channel.parentId
    : null;
}

function topicValue(topic: string | null | undefined): string {
  if (!topic) return "*None*";
  return inlineCode(singleLine(topic, 200));
}

function parentValue(parentId: string | null): string {
  return parentId ? channelRef(parentId) : "*None*";
}

function slowmodeValue(seconds: number | null): string {
  if (seconds === null) return "Off";
  return seconds > 0 ? `${seconds}s` : "Off";
}

function overwriteSummary(
  oldChannel: NonThreadGuildBasedChannel,
  newChannel: NonThreadGuildBasedChannel,
): string | null {
  const before = oldChannel.permissionOverwrites.cache;
  const after = newChannel.permissionOverwrites.cache;
  const added = [...after.keys()].filter((id) => !before.has(id));
  const removed = [...before.keys()].filter((id) => !after.has(id));
  const changed = [...after.values()].filter((overwrite) => {
    const previous = before.get(overwrite.id);
    return Boolean(
      previous &&
        (previous.allow.bitfield !== overwrite.allow.bitfield ||
          previous.deny.bitfield !== overwrite.deny.bitfield),
    );
  });
  if (added.length === 0 && removed.length === 0 && changed.length === 0) {
    return null;
  }
  return `${added.length} added · ${removed.length} removed · ${changed.length} changed`;
}

async function findChannelUpdateEntry(
  services: ModuleServices,
  guild: Guild,
  channelId: string,
  overwritesChanged: boolean,
) {
  const direct = await findAuditEntry(
    services,
    guild,
    AuditLogEvent.ChannelUpdate,
    channelId,
  );
  if (direct || !overwritesChanged) return direct;

  for (const type of [
    AuditLogEvent.ChannelOverwriteUpdate,
    AuditLogEvent.ChannelOverwriteCreate,
    AuditLogEvent.ChannelOverwriteDelete,
  ]) {
    const entry = await findAuditEntry(services, guild, type, channelId);
    if (entry) return entry;
  }
  return null;
}

export const onChannelCreate = logListener<[NonThreadGuildBasedChannel]>(
  "channelCreate",
  async (channel, services) => {
    if (channel.isThread()) return;
    if (!isGuildOnThisProcess(services.client, channel.guild)) return;

    const route = await resolveEventRoute(
      services,
      channel.guild.id,
      "channelChange",
    );
    if (!route) return;

    const entry = await findAuditEntry(
      services,
      channel.guild,
      AuditLogEvent.ChannelCreate,
      channel.id,
    );
    if (entry?.executorId === services.client.user?.id) return;
    if (
      !logRuntime.claim(
        `channelCreate:${channel.guild.id}:${channel.id}`,
      )
    ) {
      return;
    }

    await logRuntime.send(
      services,
      channel.guild.id,
      route.channelId,
      renderLogCard(
        channelChangeCard({
          guild: { id: channel.guild.id, name: channel.guild.name },
          channelId: channel.id,
          kind: "created",
          actorId: entry?.executorId ?? null,
          reason: entry?.reason ?? null,
          changes: [
            { label: "Name", value: inlineCode(channelName(channel)) },
            { label: "Type", value: channelTypeLabel(channel.type) },
            {
              label: "Parent",
              value: parentValue(channelParentId(channel)),
            },
          ],
        }),
      ),
    );
  },
);

export const onChannelDelete = logListener<[GuildBasedChannel]>(
  "channelDelete",
  async (channel, services) => {
    if (channel.isDMBased() || channel.isThread()) return;
    if (!isGuildOnThisProcess(services.client, channel.guild)) return;

    const route = await resolveEventRoute(
      services,
      channel.guild.id,
      "channelChange",
    );
    if (!route) return;

    const entry = await findAuditEntry(
      services,
      channel.guild,
      AuditLogEvent.ChannelDelete,
      channel.id,
    );
    if (entry?.executorId === services.client.user?.id) return;
    if (
      !logRuntime.claim(
        `channelDelete:${channel.guild.id}:${channel.id}`,
      )
    ) {
      return;
    }

    await logRuntime.send(
      services,
      channel.guild.id,
      route.channelId,
      renderLogCard(
        channelChangeCard({
          guild: { id: channel.guild.id, name: channel.guild.name },
          channelId: channel.id,
          kind: "deleted",
          actorId: entry?.executorId ?? null,
          reason: entry?.reason ?? null,
          changes: [
            { label: "Name", value: inlineCode(channelName(channel)) },
            { label: "Type", value: channelTypeLabel(channel.type) },
            {
              label: "Parent",
              value: parentValue(channelParentId(channel)),
            },
          ],
        }),
      ),
    );
  },
);

export const onChannelUpdate = logListener<
  [GuildBasedChannel, GuildBasedChannel]
>("channelUpdate", async (oldChannel, newChannel, services) => {
  if (
    oldChannel.isDMBased() ||
    newChannel.isDMBased() ||
    oldChannel.isThread() ||
    newChannel.isThread()
  ) {
    return;
  }
  if (!isGuildOnThisProcess(services.client, newChannel.guild)) return;

  const changes: ChannelChange[] = [];
  if (channelName(oldChannel) !== channelName(newChannel)) {
    changes.push({
      label: "Name",
      value: `${inlineCode(channelName(oldChannel))} → ${inlineCode(channelName(newChannel))}`,
    });
  }
  if (
    "topic" in oldChannel &&
    "topic" in newChannel &&
    oldChannel.topic !== newChannel.topic
  ) {
    changes.push({
      label: "Topic",
      value: `${topicValue(oldChannel.topic)} → ${topicValue(newChannel.topic)}`,
    });
  }

  const settings: string[] = [];
  if (
    "rateLimitPerUser" in oldChannel &&
    "rateLimitPerUser" in newChannel &&
    oldChannel.rateLimitPerUser !== newChannel.rateLimitPerUser
  ) {
    settings.push(
      `Slowmode ${slowmodeValue(oldChannel.rateLimitPerUser)} → ${slowmodeValue(newChannel.rateLimitPerUser)}`,
    );
  }
  if (
    "nsfw" in oldChannel &&
    "nsfw" in newChannel &&
    oldChannel.nsfw !== newChannel.nsfw
  ) {
    settings.push(
      `NSFW ${oldChannel.nsfw ? "On" : "Off"} → ${newChannel.nsfw ? "On" : "Off"}`,
    );
  }
  if (settings.length > 0) {
    changes.push({ label: "Settings", value: settings.join(" · ") });
  }

  if (channelParentId(oldChannel) !== channelParentId(newChannel)) {
    changes.push({
      label: "Parent",
      value: `${parentValue(channelParentId(oldChannel))} → ${parentValue(channelParentId(newChannel))}`,
    });
  }

  const overwrites = overwriteSummary(oldChannel, newChannel);
  if (overwrites) {
    changes.push({ label: "Permissions", value: overwrites });
  }
  if (changes.length === 0) return;

  const route = await resolveEventRoute(
    services,
    newChannel.guild.id,
    "channelChange",
  );
  if (!route) return;

  const entry = await findChannelUpdateEntry(
    services,
    newChannel.guild,
    newChannel.id,
    Boolean(overwrites),
  );
  if (entry?.executorId === services.client.user?.id) return;
  if (
    !logRuntime.claim(
      `channelUpdate:${newChannel.guild.id}:${newChannel.id}:${changes.map((change) => `${change.label}=${change.value}`).join("|")}`,
    )
  ) {
    return;
  }

  await logRuntime.send(
    services,
    newChannel.guild.id,
    route.channelId,
    renderLogCard(
      channelChangeCard({
        guild: { id: newChannel.guild.id, name: newChannel.guild.name },
        channelId: newChannel.id,
        kind: "updated",
        actorId: entry?.executorId ?? null,
        reason: entry?.reason ?? null,
        changes,
      }),
    ),
  );
});

export const onThreadCreate = logListener<[AnyThreadChannel, boolean]>(
  "threadCreate",
  async (thread, newlyCreated, services) => {
    if (!newlyCreated) return;
    if (!isGuildOnThisProcess(services.client, thread.guild)) return;

    const route = await resolveEventRoute(
      services,
      thread.guild.id,
      "threadChange",
    );
    if (!route) return;

    const entry = await findAuditEntry(
      services,
      thread.guild,
      AuditLogEvent.ThreadCreate,
      thread.id,
    );
    if (entry?.executorId === services.client.user?.id) return;
    if (
      !logRuntime.claim(`threadCreate:${thread.guild.id}:${thread.id}`)
    ) {
      return;
    }

    await logRuntime.send(
      services,
      thread.guild.id,
      route.channelId,
      renderLogCard(
        threadChangeCard({
          guild: { id: thread.guild.id, name: thread.guild.name },
          threadId: thread.id,
          created: true,
          parentId: thread.parentId,
          threadName: thread.name,
          actorId: entry?.executorId ?? null,
          reason: entry?.reason ?? null,
        }),
      ),
    );
  },
);

export const onThreadDelete = logListener<[AnyThreadChannel]>(
  "threadDelete",
  async (thread, services) => {
    if (!isGuildOnThisProcess(services.client, thread.guild)) return;

    const route = await resolveEventRoute(
      services,
      thread.guild.id,
      "threadChange",
    );
    if (!route) return;

    const entry = await findAuditEntry(
      services,
      thread.guild,
      AuditLogEvent.ThreadDelete,
      thread.id,
    );
    if (entry?.executorId === services.client.user?.id) return;
    if (
      !logRuntime.claim(`threadDelete:${thread.guild.id}:${thread.id}`)
    ) {
      return;
    }

    await logRuntime.send(
      services,
      thread.guild.id,
      route.channelId,
      renderLogCard(
        threadChangeCard({
          guild: { id: thread.guild.id, name: thread.guild.name },
          threadId: thread.id,
          created: false,
          parentId: thread.parentId,
          threadName: thread.name,
          actorId: entry?.executorId ?? null,
          reason: entry?.reason ?? null,
        }),
      ),
    );
  },
);
