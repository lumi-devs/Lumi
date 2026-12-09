import { ChannelType, OverwriteType } from "discord.js";
import type {
  BackupChannel,
  BackupDiff,
  BackupRole,
  GuildBackupData,
} from "../../shared/backup-store/index.js";

/**
 * The backup format this module can restore. Anything else is rejected before
 * a single Discord call is made.
 */
export const SupportedBackupVersion = 1;

export type RestoreStage =
  | "roles"
  | "categories"
  | "channels"
  | "overwrites"
  | "positions"
  | "prune";

export interface RestorePositionEntry {
  readonly ref: string;
  readonly name: string;
  readonly position: number;
  /** Live ID when the resource already exists; `null` for resources this plan creates. */
  readonly targetId: string | null;
}

export type RestoreOperation =
  | {
      readonly kind: "role.create";
      readonly stage: "roles";
      readonly ref: string;
      readonly name: string;
      readonly role: BackupRole;
    }
  | {
      readonly kind: "role.update";
      readonly stage: "roles";
      readonly ref: string;
      readonly name: string;
      readonly targetId: string;
      readonly fields: readonly string[];
      readonly role: BackupRole;
    }
  | {
      readonly kind: "roles.positions";
      readonly stage: "positions";
      readonly entries: readonly RestorePositionEntry[];
    }
  | {
      readonly kind: "channel.create";
      readonly stage: "categories" | "channels";
      readonly ref: string;
      readonly name: string;
      readonly channel: BackupChannel;
    }
  | {
      readonly kind: "channel.update";
      readonly stage: "categories" | "channels";
      readonly ref: string;
      readonly name: string;
      readonly targetId: string;
      readonly fields: readonly string[];
      readonly channel: BackupChannel;
    }
  | {
      readonly kind: "channel.overwrites";
      readonly stage: "overwrites";
      readonly ref: string;
      readonly name: string;
      readonly mode: "sync" | "lock";
      readonly channel: BackupChannel;
    }
  | {
      readonly kind: "channels.positions";
      readonly stage: "positions";
      readonly entries: readonly RestorePositionEntry[];
    }
  | {
      readonly kind: "channel.delete";
      readonly stage: "prune";
      readonly ref: string;
      readonly name: string;
      readonly targetId: string;
    }
  | {
      readonly kind: "role.delete";
      readonly stage: "prune";
      readonly ref: string;
      readonly name: string;
      readonly targetId: string;
    };

export type RestoreOperationKind = RestoreOperation["kind"];

export interface RestoreCounts {
  readonly rolesCreated: number;
  readonly rolesUpdated: number;
  readonly rolesDeleted: number;
  readonly categoriesCreated: number;
  readonly categoriesUpdated: number;
  readonly channelsCreated: number;
  readonly channelsUpdated: number;
  readonly channelsDeleted: number;
  readonly overwritesWritten: number;
  readonly positionsChanged: number;
  readonly unchangedRoles: number;
  readonly unchangedChannels: number;
  /** Live roles that are not part of the backup. Deleted only with `prune`. */
  readonly extraRoles: number;
  /** Live channels that are not part of the backup. Deleted only with `prune`. */
  readonly extraChannels: number;
}

export interface RestorePlan {
  readonly guildId: string;
  readonly backupVersion: number | null;
  readonly supported: boolean;
  readonly operations: readonly RestoreOperation[];
  readonly counts: RestoreCounts;
  readonly warnings: readonly string[];
}

/** The subset of a stored backup the planner needs. */
export interface BackupPayload {
  readonly version: number;
  readonly roles: readonly BackupRole[];
  readonly channels: readonly BackupChannel[];
}

export interface RestorePlanInput {
  readonly guildId: string;
  readonly backup: BackupPayload;
  /** Structural snapshot of the live guild, from `snapshotGuild`. */
  readonly current: GuildBackupData;
  /** Delete live roles and channels that the backup does not contain. */
  readonly prune?: boolean | undefined;
  /** Live channel IDs that must never be deleted. */
  readonly protectedChannelIds?: readonly string[] | undefined;
}

export function backupVersionOf(data: unknown): number | null {
  if (typeof data !== "object" || data === null) return null;
  const version = (data as { version?: unknown }).version;
  return typeof version === "number" && Number.isInteger(version)
    ? version
    : null;
}

function emptyCounts(): RestoreCounts {
  return {
    rolesCreated: 0,
    rolesUpdated: 0,
    rolesDeleted: 0,
    categoriesCreated: 0,
    categoriesUpdated: 0,
    channelsCreated: 0,
    channelsUpdated: 0,
    channelsDeleted: 0,
    overwritesWritten: 0,
    positionsChanged: 0,
    unchangedRoles: 0,
    unchangedChannels: 0,
    extraRoles: 0,
    extraChannels: 0,
  };
}

function byPosition<T extends { position: number; name: string }>(
  items: readonly T[],
): T[] {
  return [...items].sort(
    (a, b) => a.position - b.position || a.name.localeCompare(b.name),
  );
}

/** Categories before their children, so parents exist when a child is created. */
function orderedChannels(channels: readonly BackupChannel[]): BackupChannel[] {
  const categories = byPosition(
    channels.filter((channel) => channel.type === ChannelType.GuildCategory),
  );
  const rest = byPosition(
    channels.filter((channel) => channel.type !== ChannelType.GuildCategory),
  );
  return [...categories, ...rest];
}

function everyoneRefOf(
  guildId: string,
  roles: readonly BackupRole[],
): string | null {
  const everyone = roles.find(
    (role) => role.id === guildId || (role.position === 0 && role.name === "@everyone"),
  );
  return everyone?.id ?? null;
}

type EntityMatch<T> =
  | { readonly kind: "existing"; readonly entity: T }
  | { readonly kind: "ambiguous"; readonly entities: readonly T[] }
  | { readonly kind: "missing" };

function matchRole(
  guildId: string,
  role: BackupRole,
  current: readonly BackupRole[],
  claimed: ReadonlySet<string>,
): EntityMatch<BackupRole> {
  if (role.id === guildId) {
    const everyone = current.find((candidate) => candidate.id === guildId);
    return everyone
      ? { kind: "existing", entity: everyone }
      : { kind: "missing" };
  }
  const byId = current.find(
    (candidate) => candidate.id === role.id && !claimed.has(candidate.id),
  );
  if (byId) return { kind: "existing", entity: byId };
  const byName = current.filter(
    (candidate) =>
      !claimed.has(candidate.id) &&
      !candidate.managed &&
      candidate.name === role.name,
  );
  if (byName.length === 1) {
    return { kind: "existing", entity: byName[0] as BackupRole };
  }
  if (byName.length > 1) return { kind: "ambiguous", entities: byName };
  return { kind: "missing" };
}

function matchChannel(
  channel: BackupChannel,
  current: readonly BackupChannel[],
  claimed: ReadonlySet<string>,
): EntityMatch<BackupChannel> {
  const byId = current.find(
    (candidate) => candidate.id === channel.id && !claimed.has(candidate.id),
  );
  if (byId) return { kind: "existing", entity: byId };
  const sameName = current.filter(
    (candidate) =>
      !claimed.has(candidate.id) &&
      candidate.name === channel.name &&
      candidate.type === channel.type,
  );
  if (sameName.length === 1) {
    return { kind: "existing", entity: sameName[0] as BackupChannel };
  }
  if (sameName.length > 1) {
    return { kind: "ambiguous", entities: sameName };
  }
  return { kind: "missing" };
}

function changedRoleFields(
  backup: BackupRole,
  current: BackupRole,
  everyone: boolean,
): string[] {
  if (everyone) {
    return backup.permissions === current.permissions ? [] : ["permissions"];
  }
  const fields: string[] = [];
  if (backup.name !== current.name) fields.push("name");
  if (backup.color !== current.color) fields.push("color");
  if (
    backup.colors &&
    (backup.colors.primaryColor !== current.colors?.primaryColor ||
      (backup.colors.secondaryColor ?? null) !==
        (current.colors?.secondaryColor ?? null) ||
      (backup.colors.tertiaryColor ?? null) !==
        (current.colors?.tertiaryColor ?? null))
  ) {
    fields.push("colors");
  }
  if (backup.hoist !== current.hoist) fields.push("hoist");
  if (backup.mentionable !== current.mentionable) fields.push("mentionable");
  if (backup.permissions !== current.permissions) fields.push("permissions");
  if (
    backup.unicodeEmoji !== undefined &&
    (backup.unicodeEmoji ?? null) !== (current.unicodeEmoji ?? null)
  ) {
    fields.push("emoji");
  }
  if (backup.position !== current.position) fields.push("position");
  return fields;
}

function forumTagSignature(tag: {
  name: string;
  moderated: boolean;
  emoji: { id: string | null; name: string | null } | null;
}): string {
  return `${tag.name}:${tag.moderated ? 1 : 0}:${tag.emoji?.id ?? ""}:${tag.emoji?.name ?? ""}`;
}

function sameForumTags(
  left: BackupChannel["availableTags"],
  right: BackupChannel["availableTags"],
): boolean {
  const a = left ?? [];
  const b = right ?? [];
  if (a.length !== b.length) return false;
  const signatures = new Set(a.map(forumTagSignature));
  return b.every((tag) => signatures.has(forumTagSignature(tag)));
}

function reactionSignature(
  emoji: BackupChannel["defaultReactionEmoji"],
): string {
  return emoji ? `${emoji.id ?? ""}:${emoji.name ?? ""}` : "";
}

interface ChannelDiffContext {
  /** Live parent ID, or `null` when the channel has no parent in the backup. */
  readonly parentId: string | null;
  /** `false` when the parent is created by this plan, so it must be (re)linked. */
  readonly parentResolved: boolean;
  readonly overwritesDiffer: boolean;
}

function changedChannelFields(
  backup: BackupChannel,
  current: BackupChannel,
  context: ChannelDiffContext,
): string[] {
  const fields: string[] = [];
  if (backup.name !== current.name) fields.push("name");
  if (backup.type !== current.type) fields.push("type");
  if (backup.type !== ChannelType.GuildCategory) {
    if (!context.parentResolved || current.parentId !== context.parentId) {
      fields.push("parent");
    }
  }
  if (backup.topic !== current.topic) fields.push("topic");
  if (backup.nsfw !== current.nsfw) fields.push("nsfw");
  if (backup.rateLimitPerUser !== current.rateLimitPerUser) {
    fields.push("slowmode");
  }
  if ((backup.bitrate ?? null) !== (current.bitrate ?? null)) {
    fields.push("bitrate");
  }
  if ((backup.userLimit ?? null) !== (current.userLimit ?? null)) {
    fields.push("userLimit");
  }
  if ((backup.rtcRegion ?? null) !== (current.rtcRegion ?? null)) {
    fields.push("rtcRegion");
  }
  if ((backup.videoQualityMode ?? null) !== (current.videoQualityMode ?? null)) {
    fields.push("videoQuality");
  }
  if (
    (backup.defaultAutoArchiveDuration ?? null) !==
    (current.defaultAutoArchiveDuration ?? null)
  ) {
    fields.push("autoArchive");
  }
  if (
    (backup.defaultThreadRateLimitPerUser ?? null) !==
    (current.defaultThreadRateLimitPerUser ?? null)
  ) {
    fields.push("threadSlowmode");
  }
  if (
    backup.availableTags !== undefined &&
    !sameForumTags(backup.availableTags, current.availableTags)
  ) {
    fields.push("forumTags");
  }
  if (
    backup.defaultReactionEmoji !== undefined &&
    reactionSignature(backup.defaultReactionEmoji) !==
      reactionSignature(current.defaultReactionEmoji)
  ) {
    fields.push("defaultReaction");
  }
  if (
    (backup.defaultSortOrder ?? null) !== (current.defaultSortOrder ?? null)
  ) {
    fields.push("sortOrder");
  }
  if (
    (backup.defaultForumLayout ?? null) !== (current.defaultForumLayout ?? null)
  ) {
    fields.push("forumLayout");
  }
  if (context.overwritesDiffer || (backup.permissionsLocked ?? null) !== (current.permissionsLocked ?? null)) {
    fields.push("permissions");
  }
  if (
    backup.flags !== undefined &&
    backup.flags !== null &&
    backup.flags !== (current.flags ?? null)
  ) {
    fields.push("flags");
  }
  if (backup.position !== current.position) fields.push("position");
  return fields;
}

function overwriteSignature(allow: string, deny: string): string {
  return `${allow}:${deny}`;
}

interface OverwriteResolution {
  /** `true` when a referenced role does not exist yet, so equality is unknowable. */
  readonly pending: boolean;
  /** Live-or-placeholder role ID to permission signature. */
  readonly signatures: ReadonlyMap<string, string>;
  readonly missingRoles: number;
}

function resolveOverwrites(
  channel: BackupChannel,
  guildId: string,
  roleTargets: ReadonlyMap<string, string | null>,
): OverwriteResolution {
  const signatures = new Map<string, string>();
  let pending = false;
  let missingRoles = 0;
  for (const overwrite of channel.permissionOverwrites) {
    if (overwrite.type === OverwriteType.Member) continue;
    if (overwrite.id === guildId) {
      signatures.set(guildId, overwriteSignature(overwrite.allow, overwrite.deny));
      continue;
    }
    if (!roleTargets.has(overwrite.id)) {
      missingRoles += 1;
      continue;
    }
    const targetId = roleTargets.get(overwrite.id) ?? null;
    if (targetId === null) {
      pending = true;
      signatures.set(`pending:${overwrite.id}`, overwriteSignature(overwrite.allow, overwrite.deny));
      continue;
    }
    signatures.set(targetId, overwriteSignature(overwrite.allow, overwrite.deny));
  }
  return { pending, signatures, missingRoles };
}

function currentOverwriteSignatures(
  channel: BackupChannel,
): Map<string, string> {
  const signatures = new Map<string, string>();
  for (const overwrite of channel.permissionOverwrites) {
    if (overwrite.type === OverwriteType.Member) continue;
    signatures.set(overwrite.id, overwriteSignature(overwrite.allow, overwrite.deny));
  }
  return signatures;
}

function sameSignatures(
  left: ReadonlyMap<string, string>,
  right: ReadonlyMap<string, string>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [id, signature] of left) {
    if (right.get(id) !== signature) return false;
  }
  return true;
}

function overwritesDiffer(
  resolution: OverwriteResolution,
  current: BackupChannel,
): boolean {
  if (resolution.pending) return true;
  return !sameSignatures(
    resolution.signatures,
    currentOverwriteSignatures(current),
  );
}

/**
 * Builds the ordered operation list for a restore. Pure: it only reads the two
 * snapshots, so it can be unit tested and reused by the drill.
 *
 * Order is fixed: roles → categories → channels → overwrites → positions →
 * prune. The planner never emits a delete unless `prune` is set, and never
 * creates a resource when a same-named live resource is ambiguous.
 */
export function buildRestorePlan(input: RestorePlanInput): RestorePlan {
  const version = backupVersionOf(input.backup);
  const guildId = input.guildId;
  if (
    version !== SupportedBackupVersion ||
    !Array.isArray(input.backup.roles) ||
    !Array.isArray(input.backup.channels)
  ) {
    return {
      guildId,
      backupVersion: version,
      supported: false,
      operations: [],
      counts: emptyCounts(),
      warnings: [
        `Backup format version ${version ?? "unknown"} is not supported. Supported: ${SupportedBackupVersion}.`,
      ],
    };
  }

  const warnings: string[] = [];
  const operations: RestoreOperation[] = [];
  const counts = { ...emptyCounts() };
  const prune = input.prune === true;
  const protectedChannels = new Set(input.protectedChannelIds ?? []);

  const backupRoles = byPosition(input.backup.roles);
  const currentRoles = input.current.roles;
  const everyoneRef = everyoneRefOf(guildId, backupRoles);

  // ref -> live role ID, or null when this plan creates the role.
  const roleTargets = new Map<string, string | null>();
  // Live roles this plan maps to a backup role, or deliberately leaves alone.
  // Pruning never deletes anything in this set.
  const keptRoles = new Set<string>();
  if (everyoneRef) roleTargets.set(everyoneRef, guildId);

  for (const role of backupRoles) {
    if (everyoneRef && role.id === everyoneRef) {
      const everyone = currentRoles.find((candidate) => candidate.id === guildId);
      if (!everyone) {
        warnings.push("The backup has no @everyone role to compare against.");
        continue;
      }
      const fields = changedRoleFields(role, everyone, true);
      if (fields.length === 0) {
        counts.unchangedRoles += 1;
        continue;
      }
      counts.rolesUpdated += 1;
      operations.push({
        kind: "role.update",
        stage: "roles",
        ref: role.id,
        name: role.name,
        targetId: guildId,
        fields,
        role,
      });
      continue;
    }

    const match = matchRole(guildId, role, currentRoles, keptRoles);
    if (match.kind === "ambiguous") {
      warnings.push(
        `Role "${role.name}" matches ${match.entities.length} live roles; left untouched.`,
      );
      for (const candidate of match.entities) keptRoles.add(candidate.id);
      continue;
    }
    if (match.kind === "missing") {
      counts.rolesCreated += 1;
      roleTargets.set(role.id, null);
      operations.push({
        kind: "role.create",
        stage: "roles",
        ref: role.id,
        name: role.name,
        role,
      });
      continue;
    }

    keptRoles.add(match.entity.id);
    roleTargets.set(role.id, match.entity.id);
    const fields = changedRoleFields(role, match.entity, false);
    if (fields.length === 0) {
      counts.unchangedRoles += 1;
      continue;
    }
    counts.rolesUpdated += 1;
    operations.push({
      kind: "role.update",
      stage: "roles",
      ref: role.id,
      name: role.name,
      targetId: match.entity.id,
      fields,
      role,
    });
  }

  const rolePositionEntries: RestorePositionEntry[] = [];
  let rolePositionChanged = false;
  for (const role of backupRoles) {
    if (everyoneRef && role.id === everyoneRef) continue;
    const target = roleTargets.get(role.id);
    if (target === undefined) continue;
    if (target === null) {
      rolePositionChanged = true;
      rolePositionEntries.push({
        ref: role.id,
        name: role.name,
        position: role.position,
        targetId: null,
      });
      continue;
    }
    const live = currentRoles.find((candidate) => candidate.id === target);
    if (!live) continue;
    if (live.position !== role.position) rolePositionChanged = true;
    rolePositionEntries.push({
      ref: role.id,
      name: role.name,
      position: role.position,
      targetId: target,
    });
  }
  if (rolePositionChanged && rolePositionEntries.length > 0) {
    counts.positionsChanged += rolePositionEntries.length;
    operations.push({
      kind: "roles.positions",
      stage: "positions",
      entries: rolePositionEntries,
    });
  }

  const backupChannels = orderedChannels(input.backup.channels);
  const currentChannels = input.current.channels;
  const categoryRefs = new Set(
    backupChannels
      .filter((channel) => channel.type === ChannelType.GuildCategory)
      .map((channel) => channel.id),
  );
  // ref -> live channel ID, or null when this plan creates the channel.
  const channelTargets = new Map<string, string | null>();
  const keptChannels = new Set<string>();
  const overwriteOps: RestoreOperation[] = [];
  const channelPositionEntries: RestorePositionEntry[] = [];
  let channelPositionChanged = false;

  for (const channel of backupChannels) {
    const isCategory = channel.type === ChannelType.GuildCategory;
    const stage = isCategory ? "categories" : "channels";
    const parentId = channel.parentId
      ? (channelTargets.get(channel.parentId) ?? null)
      : null;
    const parentResolved = !channel.parentId || categoryRefs.has(channel.parentId);

    const match = matchChannel(channel, currentChannels, keptChannels);
    if (match.kind === "ambiguous") {
      warnings.push(
        `Channel "#${channel.name}" matches ${match.entities.length} live channels; left untouched.`,
      );
      for (const candidate of match.entities) keptChannels.add(candidate.id);
      continue;
    }

    if (match.kind === "missing") {
      channelTargets.set(channel.id, null);
      if (isCategory) counts.categoriesCreated += 1;
      else counts.channelsCreated += 1;
      operations.push({
        kind: "channel.create",
        stage,
        ref: channel.id,
        name: channel.name,
        channel,
      });
      channelPositionChanged = true;
      channelPositionEntries.push({
        ref: channel.id,
        name: channel.name,
        position: channel.position,
        targetId: null,
      });
      const resolution = resolveOverwrites(channel, guildId, roleTargets);
      if (resolution.missingRoles > 0) {
        warnings.push(overwriteWarning(channel, resolution.missingRoles));
      }
      pushOverwriteOps(overwriteOps, channel, {
        created: true,
        lockedNow: false,
        parentChanged: true,
      });
      continue;
    }

    keptChannels.add(match.entity.id);
    channelTargets.set(channel.id, match.entity.id);
    const resolution = resolveOverwrites(channel, guildId, roleTargets);
    if (resolution.missingRoles > 0) {
      warnings.push(overwriteWarning(channel, resolution.missingRoles));
    }
    const differs = overwritesDiffer(resolution, match.entity);
    const locked = channel.permissionsLocked === true;
    const fields = changedChannelFields(channel, match.entity, {
      parentId,
      parentResolved,
      // Locked channels mirror their category, so their explicit overwrite
      // list is re-applied by the parent rather than compared here.
      overwritesDiffer: locked ? false : differs,
    });
    if (fields.includes("type")) {
      warnings.push(
        `Channel "#${channel.name}" changed type and cannot be updated in place.`,
      );
    }
    if (fields.length === 0) {
      counts.unchangedChannels += 1;
      continue;
    }
    if (isCategory) counts.categoriesUpdated += 1;
    else counts.channelsUpdated += 1;
    operations.push({
      kind: "channel.update",
      stage,
      ref: channel.id,
      name: channel.name,
      targetId: match.entity.id,
      fields,
      channel,
    });
    if (match.entity.position !== channel.position) channelPositionChanged = true;
    channelPositionEntries.push({
      ref: channel.id,
      name: channel.name,
      position: channel.position,
      targetId: match.entity.id,
    });
    pushOverwriteOps(overwriteOps, channel, {
      created: false,
      lockedNow: match.entity.permissionsLocked === true,
      parentChanged: fields.includes("parent"),
      differs,
    });
  }

  operations.push(...overwriteOps);

  if (channelPositionChanged && channelPositionEntries.length > 0) {
    counts.positionsChanged += channelPositionEntries.length;
    operations.push({
      kind: "channels.positions",
      stage: "positions",
      entries: channelPositionEntries,
    });
  }

  for (const role of currentRoles) {
    if (role.id === guildId) continue;
    if (keptRoles.has(role.id)) continue;
    counts.extraRoles += 1;
    if (!prune) continue;
    if (role.managed) {
      warnings.push(`Role "${role.name}" is managed and cannot be deleted.`);
      continue;
    }
    operations.push({
      kind: "role.delete",
      stage: "prune",
      ref: role.id,
      name: role.name,
      targetId: role.id,
    });
  }

  for (const channel of currentChannels) {
    if (keptChannels.has(channel.id)) continue;
    counts.extraChannels += 1;
    if (!prune) continue;
    if (protectedChannels.has(channel.id)) {
      warnings.push(`Kept #${channel.name} because it is in use by this restore.`);
      continue;
    }
    operations.push({
      kind: "channel.delete",
      stage: "prune",
      ref: channel.id,
      name: channel.name,
      targetId: channel.id,
    });
  }

  // Deletes were appended after every additive stage, so the array order is
  // already the apply order: roles → categories → channels → overwrites →
  // positions → prune.
  counts.rolesDeleted = operations.filter(
    (operation) => operation.kind === "role.delete",
  ).length;
  counts.channelsDeleted = operations.filter(
    (operation) => operation.kind === "channel.delete",
  ).length;
  counts.overwritesWritten = overwriteOps.length;

  return {
    guildId,
    backupVersion: version,
    supported: true,
    operations,
    counts,
    warnings: [...new Set(warnings)],
  };
}

function overwriteWarning(
  channel: BackupChannel,
  missingRoles: number,
): string {
  return `Channel "#${channel.name}" uses ${missingRoles} permission overwrite${missingRoles === 1 ? "" : "s"} for roles that are not in the backup.`;
}

function pushOverwriteOps(
  target: RestoreOperation[],
  channel: BackupChannel,
  state: {
    readonly created: boolean;
    readonly lockedNow: boolean;
    readonly parentChanged: boolean;
    readonly differs?: boolean;
  },
): void {
  const locked = channel.permissionsLocked === true;
  if (locked) {
    if (state.created || !state.lockedNow || state.parentChanged) {
      target.push({
        kind: "channel.overwrites",
        stage: "overwrites",
        ref: channel.id,
        name: channel.name,
        mode: "lock",
        channel,
      });
    }
    return;
  }
  if (state.differs === true || (state.created && channel.permissionOverwrites.length > 0)) {
    target.push({
      kind: "channel.overwrites",
      stage: "overwrites",
      ref: channel.id,
      name: channel.name,
      mode: "sync",
      channel,
    });
  }
}

/** Projects the plan onto the dashboard preview shape. */
export function planDiff(plan: RestorePlan): BackupDiff {
  const roles: BackupDiff["roles"] = [];
  const channels: BackupDiff["channels"] = [];
  for (const operation of plan.operations) {
    switch (operation.kind) {
      case "role.create":
        roles.push({
          id: operation.ref,
          name: operation.name,
          action: "create",
          fields: ["role"],
        });
        break;
      case "role.update":
        roles.push({
          id: operation.ref,
          name: operation.name,
          action: "update",
          fields: [...operation.fields],
        });
        break;
      case "channel.create":
        channels.push({
          id: operation.ref,
          name: operation.name,
          action: "create",
          fields: ["channel"],
        });
        break;
      case "channel.update":
        channels.push({
          id: operation.ref,
          name: operation.name,
          action: "update",
          fields: [...operation.fields],
        });
        break;
      default:
        break;
    }
  }
  return {
    roles,
    channels,
    unchangedRoles: plan.counts.unchangedRoles,
    unchangedChannels: plan.counts.unchangedChannels,
    warnings: [...plan.warnings],
  };
}
