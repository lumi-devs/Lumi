import { findMissingPermissions, type PermissionChecker } from "@lumi/module-kit";
import { ChannelType, PermissionFlagsBits } from "discord.js";
import type {
  BackupStats,
  GuildBackupData,
} from "../../shared/backup-store/index.js";
import { backupStats } from "../../shared/backup-store/index.js";
import {
  type BackupPayload,
  backupVersionOf,
  buildRestorePlan,
  type RestorePlan,
  SupportedBackupVersion,
} from "./plan.js";

export type DrillSeverity = "error" | "warning" | "info";

export interface DrillFinding {
  readonly severity: DrillSeverity;
  readonly code: string;
  readonly message: string;
}

export interface RestoreDrill {
  readonly ok: boolean;
  readonly findings: readonly DrillFinding[];
  readonly plan: RestorePlan;
  readonly stats: BackupStats;
}

export interface RestoreDrillInput {
  readonly guildId: string;
  readonly backup: BackupPayload;
  readonly current: GuildBackupData;
  readonly heldPermissions: PermissionChecker | null;
  /** Highest role position the bot holds, or `null` when unknown. */
  readonly botHighestPosition: number | null;
  readonly botIsOwner: boolean;
}

const EmptyData: GuildBackupData = { version: 1, roles: [], channels: [] };

function countsBy<T>(items: readonly T[], key: (item: T) => string) {
  const counts = new Map<string, number>();
  for (const item of items) {
    const value = key(item);
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return counts;
}

function uncreatableChannelReason(type: number): string | null {
  if (type === ChannelType.GuildDirectory) {
    return "Directory channels cannot be created by bots.";
  }
  if (
    type === ChannelType.PublicThread ||
    type === ChannelType.PrivateThread ||
    type === ChannelType.AnnouncementThread
  ) {
    return "Threads are not restored by backups.";
  }
  return null;
}

/**
 * Validates a backup end to end without touching the guild: format version,
 * internal references, bot permissions, role hierarchy, and how much of the
 * backup is missing from the live server.
 */
export function runRestoreDrill(input: RestoreDrillInput): RestoreDrill {
  const findings: DrillFinding[] = [];
  const push = (
    severity: DrillSeverity,
    code: string,
    message: string,
  ): void => {
    findings.push({ severity, code, message });
  };

  const version = backupVersionOf(input.backup);
  const hasArrays =
    Array.isArray(input.backup.roles) && Array.isArray(input.backup.channels);
  const stats = hasArrays
    ? backupStats({
        version: 1,
        roles: [...input.backup.roles],
        channels: [...input.backup.channels],
      })
    : backupStats(EmptyData);

  const plan = buildRestorePlan({
    guildId: input.guildId,
    backup: input.backup,
    current: input.current,
  });

  if (version !== SupportedBackupVersion || !hasArrays) {
    push(
      "error",
      "unsupported-version",
      `Backup format version ${version ?? "unknown"} cannot be restored by this bot (supported: ${SupportedBackupVersion}).`,
    );
    return { ok: false, findings, plan, stats };
  }

  const roles = input.backup.roles;
  const channels = input.backup.channels;

  if (!roles.some((role) => role.id === input.guildId || role.name === "@everyone")) {
    push("warning", "missing-everyone", "The backup has no @everyone role entry.");
  }

  const duplicateRoleIds = [...countsBy(roles, (role) => role.id)].filter(
    ([, count]) => count > 1,
  );
  if (duplicateRoleIds.length > 0) {
    push(
      "error",
      "duplicate-role-id",
      `${duplicateRoleIds.length} role ID${duplicateRoleIds.length === 1 ? " appears" : "s appear"} more than once in the backup.`,
    );
  }

  const duplicateChannelIds = [...countsBy(channels, (channel) => channel.id)].filter(
    ([, count]) => count > 1,
  );
  if (duplicateChannelIds.length > 0) {
    push(
      "error",
      "duplicate-channel-id",
      `${duplicateChannelIds.length} channel ID${duplicateChannelIds.length === 1 ? " appears" : "s appear"} more than once in the backup.`,
    );
  }

  const channelIds = new Set(channels.map((channel) => channel.id));
  const categoryIds = new Set(
    channels
      .filter((channel) => channel.type === ChannelType.GuildCategory)
      .map((channel) => channel.id),
  );
  let missingParents = 0;
  let nonCategoryParents = 0;
  let selfParents = 0;
  let uncreatable = 0;
  for (const channel of channels) {
    if (channel.parentId === channel.id) {
      selfParents += 1;
      continue;
    }
    if (channel.parentId) {
      if (!channelIds.has(channel.parentId)) {
        missingParents += 1;
      } else if (!categoryIds.has(channel.parentId)) {
        nonCategoryParents += 1;
      }
    }
    if (uncreatableChannelReason(channel.type)) uncreatable += 1;
  }
  if (selfParents > 0) {
    push(
      "error",
      "self-parent",
      `${selfParents} channel${selfParents === 1 ? "" : "s"} reference themselves as their category.`,
    );
  }
  if (missingParents > 0) {
    push(
      "error",
      "missing-category-ref",
      `${missingParents} channel${missingParents === 1 ? "" : "s"} reference a category that is not in the backup.`,
    );
  }
  if (nonCategoryParents > 0) {
    push(
      "error",
      "invalid-category-ref",
      `${nonCategoryParents} channel${nonCategoryParents === 1 ? "" : "s"} reference a parent that is not a category.`,
    );
  }
  if (uncreatable > 0) {
    push(
      "warning",
      "uncreatable-channel",
      `${uncreatable} channel${uncreatable === 1 ? "" : "s"} cannot be recreated by a bot and will be skipped.`,
    );
  }

  if (!input.heldPermissions) {
    push("error", "bot-missing", "I could not resolve my own member in this server.");
  } else {
    const planNeedsRoles = plan.operations.some(
      (operation) =>
        operation.kind.startsWith("role.") ||
        operation.kind === "roles.positions",
    );
    const planNeedsChannels = plan.operations.some(
      (operation) =>
        operation.kind.startsWith("channel.") ||
        operation.kind === "channels.positions",
    );
    const missing = findMissingPermissions(
      [
        ...(planNeedsRoles ? [PermissionFlagsBits.ManageRoles] : []),
        ...(planNeedsChannels ? [PermissionFlagsBits.ManageChannels] : []),
      ],
      input.heldPermissions,
    );
    if (missing.length > 0) {
      push(
        "error",
        "missing-permissions",
        `I am missing ${missing.join(", ")}. The restore would stop before it starts.`,
      );
    }
  }

  if (!input.botIsOwner && input.botHighestPosition !== null) {
    const highest = input.botHighestPosition;
    const unreachable = roles.filter((role) => role.position >= highest);
    if (unreachable.length > 0) {
      push(
        "warning",
        "role-above-bot",
        `${unreachable.length} role${unreachable.length === 1 ? "" : "s"} sit at or above my highest role and will be skipped.`,
      );
    }
  }

  for (const warning of plan.warnings) {
    push("warning", "restore-plan", warning);
  }

  if (plan.counts.rolesCreated > 0) {
    push(
      "info",
      "missing-roles",
      `${plan.counts.rolesCreated} role${plan.counts.rolesCreated === 1 ? " is" : "s are"} missing from the server and will be created.`,
    );
  }
  if (plan.counts.channelsCreated + plan.counts.categoriesCreated > 0) {
    const missing = plan.counts.channelsCreated + plan.counts.categoriesCreated;
    push(
      "info",
      "missing-channels",
      `${missing} channel${missing === 1 ? " is" : "s are"} missing from the server and will be created.`,
    );
  }
  if (plan.counts.extraRoles + plan.counts.extraChannels > 0) {
    push(
      "info",
      "extra-resources",
      `${plan.counts.extraRoles} role${plan.counts.extraRoles === 1 ? "" : "s"} and ${plan.counts.extraChannels} channel${plan.counts.extraChannels === 1 ? "" : "s"} exist outside the backup and are kept.`,
    );
  }

  return {
    ok: !findings.some((finding) => finding.severity === "error"),
    findings,
    plan,
    stats,
  };
}
