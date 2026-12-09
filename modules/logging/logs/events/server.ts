import { AuditLogEvent, type Guild } from "discord.js";
import { isGuildOnThisProcess } from "../../../shared/guards.js";
import { inlineCode } from "../../../shared/markdown.js";

import { findAuditEntry } from "../audit.js";
import { resolveEventRoute } from "../config.js";
import {
  type LogCardModel,
  logCard,
  renderLogCard,
  row,
  userRef,
} from "../format.js";
import { logListener } from "../listeners.js";
import { logRuntime } from "../runtime.js";

export interface ServerChange {
  readonly label: string;
  readonly value: string;
}

export interface ServerUpdateInput {
  readonly guild: { readonly id: string; readonly name: string };
  readonly actorId?: string | null | undefined;
  readonly reason?: string | null | undefined;
  readonly changes: readonly ServerChange[];
  readonly iconUrl?: string | null | undefined;
  readonly at?: Date | undefined;
}

export function serverUpdateCard(input: ServerUpdateInput): LogCardModel {
  return logCard({
    accent: "info",
    title: "Server updated",
    guild: input.guild,
    target: row(
      "Server",
      `${inlineCode(input.guild.name)} (${inlineCode(input.guild.id)})`,
    ),
    actorId: input.actorId,
    reason: input.reason,
    details: input.changes.map((change) => row(change.label, change.value)),
    thumbnailUrl: input.iconUrl ?? undefined,
    at: input.at,
  });
}

const VerificationLabels: Record<number, string> = {
  0: "None",
  1: "Low",
  2: "Medium",
  3: "High",
  4: "Very high",
};

function verificationLabel(level: number): string {
  return VerificationLabels[level] ?? String(level);
}

export const onGuildUpdate = logListener<[Guild, Guild]>(
  "guildUpdate",
  async (oldGuild, newGuild, services) => {
    if (!isGuildOnThisProcess(services.client, newGuild)) return;

    const changes: ServerChange[] = [];
    if (oldGuild.name !== newGuild.name) {
      changes.push({
        label: "Name",
        value: `${inlineCode(oldGuild.name)} → ${inlineCode(newGuild.name)}`,
      });
    }
    if (oldGuild.icon !== newGuild.icon) {
      changes.push({
        label: "Icon",
        value: newGuild.icon ? "Updated" : "Removed",
      });
    }
    if (oldGuild.ownerId !== newGuild.ownerId) {
      changes.push({
        label: "Owner",
        value: `${userRef(oldGuild.ownerId)} → ${userRef(newGuild.ownerId)}`,
      });
    }
    if (oldGuild.verificationLevel !== newGuild.verificationLevel) {
      changes.push({
        label: "Verification",
        value: `${verificationLabel(oldGuild.verificationLevel)} → ${verificationLabel(newGuild.verificationLevel)}`,
      });
    }
    if (changes.length === 0) return;

    const route = await resolveEventRoute(
      services,
      newGuild.id,
      "serverChange",
    );
    if (!route) return;

    const entry = await findAuditEntry(
      services,
      newGuild,
      AuditLogEvent.GuildUpdate,
      newGuild.id,
    );
    if (entry?.executorId === services.client.user?.id) return;
    if (
      !logRuntime.claim(
        `serverUpdate:${newGuild.id}:${changes.map((change) => `${change.label}=${change.value}`).join("|")}`,
      )
    ) {
      return;
    }

    await logRuntime.send(
      services,
      newGuild.id,
      route.channelId,
      renderLogCard(
        serverUpdateCard({
          guild: { id: newGuild.id, name: newGuild.name },
          actorId: entry?.executorId ?? null,
          reason: entry?.reason ?? null,
          changes,
          iconUrl: newGuild.iconURL({ size: 128 }),
        }),
      ),
    );
  },
);
