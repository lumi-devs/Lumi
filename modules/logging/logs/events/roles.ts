import type { PermissionsBitField, Role } from "discord.js";
import { AuditLogEvent } from "discord.js";
import { isGuildOnThisProcess } from "../../../shared/guards.js";
import { inlineCode } from "../../../shared/markdown.js";

import { findAuditEntry } from "../audit.js";
import { resolveEventRoute } from "../config.js";
import {
  type GuildInfo,
  type LogCardModel,
  logCard,
  renderLogCard,
  roleRef,
  row,
} from "../format.js";
import { logListener } from "../listeners.js";
import { logRuntime } from "../runtime.js";

export type RoleChangeKind = "created" | "deleted" | "updated";

export interface RoleChange {
  readonly label: string;
  readonly value: string;
}

export interface RoleChangeInput {
  readonly guild: GuildInfo;
  readonly roleId: string;
  readonly kind: RoleChangeKind;
  readonly actorId?: string | null | undefined;
  readonly reason?: string | null | undefined;
  readonly changes: readonly RoleChange[];
  readonly at?: Date | undefined;
}

export function roleChangeCard(input: RoleChangeInput): LogCardModel {
  const titles: Record<RoleChangeKind, string> = {
    created: "Role created",
    deleted: "Role deleted",
    updated: "Role updated",
  };
  return logCard({
    accent: input.kind === "deleted" ? "danger" : "info",
    title: titles[input.kind],
    guild: input.guild,
    target: row("Role", roleRef(input.roleId)),
    actorId: input.actorId,
    reason: input.reason,
    details: input.changes.map((change) => row(change.label, change.value)),
    at: input.at,
  });
}

function colorValue(color: number): string {
  return color === 0 ? "Default" : `#${color.toString(16).padStart(6, "0")}`;
}

function flagsValue(hoist: boolean, mentionable: boolean): string {
  return `${hoist ? "Hoisted" : "Not hoisted"} · ${mentionable ? "Mentionable" : "Not mentionable"}`;
}

function permissionList(
  bits: PermissionsBitField,
  exclude: PermissionsBitField,
): string[] {
  return bits.toArray().filter((permission) => !exclude.has(permission, false));
}

function permissionChange(
  before: PermissionsBitField,
  after: PermissionsBitField,
): string | null {
  const added = permissionList(after, before);
  const removed = permissionList(before, after);
  if (added.length === 0 && removed.length === 0) return null;
  const parts: string[] = [];
  if (added.length > 0) {
    const shown = added.slice(0, 6).join(", ");
    parts.push(
      added.length > 6
        ? `added ${shown} and ${added.length - 6} more`
        : `added ${shown}`,
    );
  }
  if (removed.length > 0) {
    const shown = removed.slice(0, 6).join(", ");
    parts.push(
      removed.length > 6
        ? `removed ${shown} and ${removed.length - 6} more`
        : `removed ${shown}`,
    );
  }
  return parts.join("; ");
}

export const onRoleCreate = logListener<[Role]>(
  "roleCreate",
  async (role, services) => {
    if (!isGuildOnThisProcess(services.client, role.guild)) return;

    const route = await resolveEventRoute(
      services,
      role.guild.id,
      "roleChange",
    );
    if (!route) return;

    const entry = await findAuditEntry(
      services,
      role.guild,
      AuditLogEvent.RoleCreate,
      role.id,
    );
    if (entry?.executorId === services.client.user?.id) return;
    if (!logRuntime.claim(`roleCreate:${role.guild.id}:${role.id}`)) return;

    await logRuntime.send(
      services,
      role.guild.id,
      route.channelId,
      renderLogCard(
        roleChangeCard({
          guild: { id: role.guild.id, name: role.guild.name },
          roleId: role.id,
          kind: "created",
          actorId: entry?.executorId ?? null,
          reason: entry?.reason ?? null,
          changes: [
            { label: "Name", value: inlineCode(role.name) },
            { label: "Color", value: colorValue(role.color) },
            { label: "Flags", value: flagsValue(role.hoist, role.mentionable) },
          ],
        }),
      ),
    );
  },
);

export const onRoleDelete = logListener<[Role]>(
  "roleDelete",
  async (role, services) => {
    if (!isGuildOnThisProcess(services.client, role.guild)) return;

    const route = await resolveEventRoute(
      services,
      role.guild.id,
      "roleChange",
    );
    if (!route) return;

    const entry = await findAuditEntry(
      services,
      role.guild,
      AuditLogEvent.RoleDelete,
      role.id,
    );
    if (entry?.executorId === services.client.user?.id) return;
    if (!logRuntime.claim(`roleDelete:${role.guild.id}:${role.id}`)) return;

    await logRuntime.send(
      services,
      role.guild.id,
      route.channelId,
      renderLogCard(
        roleChangeCard({
          guild: { id: role.guild.id, name: role.guild.name },
          roleId: role.id,
          kind: "deleted",
          actorId: entry?.executorId ?? null,
          reason: entry?.reason ?? null,
          changes: [
            { label: "Name", value: inlineCode(role.name) },
            { label: "Color", value: colorValue(role.color) },
          ],
        }),
      ),
    );
  },
);

export const onRoleUpdate = logListener<[Role, Role]>(
  "roleUpdate",
  async (oldRole, newRole, services) => {
    if (!isGuildOnThisProcess(services.client, newRole.guild)) return;

    const changes: RoleChange[] = [];
    if (oldRole.name !== newRole.name) {
      changes.push({
        label: "Name",
        value: `${inlineCode(oldRole.name)} → ${inlineCode(newRole.name)}`,
      });
    }
    if (oldRole.color !== newRole.color) {
      changes.push({
        label: "Color",
        value: `${colorValue(oldRole.color)} → ${colorValue(newRole.color)}`,
      });
    }
    if (
      oldRole.hoist !== newRole.hoist ||
      oldRole.mentionable !== newRole.mentionable
    ) {
      changes.push({
        label: "Flags",
        value: `${flagsValue(oldRole.hoist, oldRole.mentionable)} → ${flagsValue(newRole.hoist, newRole.mentionable)}`,
      });
    }
    const permissions = permissionChange(
      oldRole.permissions,
      newRole.permissions,
    );
    if (permissions) {
      changes.push({ label: "Permissions", value: permissions });
    }
    if (changes.length === 0) return;

    const route = await resolveEventRoute(
      services,
      newRole.guild.id,
      "roleChange",
    );
    if (!route) return;

    const entry = await findAuditEntry(
      services,
      newRole.guild,
      AuditLogEvent.RoleUpdate,
      newRole.id,
    );
    if (entry?.executorId === services.client.user?.id) return;
    if (
      !logRuntime.claim(
        `roleUpdate:${newRole.guild.id}:${newRole.id}:${changes.map((change) => `${change.label}=${change.value}`).join("|")}`,
      )
    ) {
      return;
    }

    await logRuntime.send(
      services,
      newRole.guild.id,
      route.channelId,
      renderLogCard(
        roleChangeCard({
          guild: { id: newRole.guild.id, name: newRole.guild.name },
          roleId: newRole.id,
          kind: "updated",
          actorId: entry?.executorId ?? null,
          reason: entry?.reason ?? null,
          changes,
        }),
      ),
    );
  },
);
