import type { ModuleServices } from "@lumi/module-kit";
import { errorMessage, withKeyLock } from "@lumi/module-kit";
import {
  type Guild,
  type GuildMember,
  PermissionFlagsBits,
  type Role,
} from "discord.js";
import { botMember } from "../../shared/roles.js";
import { getModerationConfig } from "./config.js";
import {
  ModerationModuleName,
  RestrictionExpirySweepLimit,
  RestrictionStateKey,
  type RestrictionType,
} from "./constants.js";
import { recordCase } from "./helpers.js";

export interface RestrictionDefinition {
  readonly type: RestrictionType;
  readonly label: string;
  readonly description: string;
  /** Permissions the restriction role should deny. */
  readonly denies: string;
}

export const RestrictionDefinitions: readonly RestrictionDefinition[] = [
  {
    type: "attachments",
    label: "Attachments",
    description: "Images and files",
    denies: "Attach Files",
  },
  {
    type: "embeds",
    label: "Embeds",
    description: "Embeds and link previews",
    denies: "Embed Links",
  },
  {
    type: "emoji",
    label: "Emoji",
    description: "Emoji, stickers, and reactions",
    denies: "Add Reactions and external emoji",
  },
  {
    type: "voice",
    label: "Voice",
    description: "Speaking in voice channels",
    denies: "Speak",
  },
  {
    type: "threads",
    label: "Threads",
    description: "Creating threads",
    denies: "Create Public and Private Threads",
  },
];

export function restrictionDefinition(
  type: RestrictionType,
): RestrictionDefinition {
  const found = RestrictionDefinitions.find((entry) => entry.type === type);
  if (!found) throw new Error(`Unknown restriction type: ${type}`);
  return found;
}

export function restrictionAction(
  type: RestrictionType,
  direction: "restrict" | "unrestrict",
): string {
  return `${direction}_${type}`;
}

export interface RestrictionRecord {
  readonly type: RestrictionType;
  readonly caseId: string | null;
  readonly caseNumber: number | null;
  readonly expiresAt: string;
  readonly appliedAt: string;
  readonly moderatorId: string;
  readonly reason: string;
  readonly roleIds: readonly string[];
}

export type RestrictionState = Partial<Record<RestrictionType, RestrictionRecord>>;

function isRestrictionRecord(
  value: unknown,
  type: RestrictionType,
): value is RestrictionRecord {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    record.type === type &&
    (record.caseId === null || typeof record.caseId === "string") &&
    (record.caseNumber === null || typeof record.caseNumber === "number") &&
    typeof record.expiresAt === "string" &&
    Number.isFinite(Date.parse(record.expiresAt)) &&
    typeof record.appliedAt === "string" &&
    typeof record.moderatorId === "string" &&
    typeof record.reason === "string" &&
    Array.isArray(record.roleIds) &&
    record.roleIds.every((roleId) => typeof roleId === "string")
  );
}

export function normalizeRestrictionState(
  value: unknown,
): RestrictionState {
  const state: RestrictionState = {};
  if (typeof value !== "object" || value === null) return state;
  for (const type of Object.keys(value) as RestrictionType[]) {
    const entry = (value as Record<string, unknown>)[type];
    if (isRestrictionRecord(entry, type)) state[type] = entry;
  }
  return state;
}

export function activeRestrictions(
  state: RestrictionState,
  now = Date.now(),
): RestrictionRecord[] {
  return Object.values(state).filter(
    (record): record is RestrictionRecord =>
      record !== undefined && Date.parse(record.expiresAt) > now,
  );
}

export function expiredRestrictions(
  state: RestrictionState,
  now = Date.now(),
): RestrictionRecord[] {
  return Object.values(state).filter(
    (record): record is RestrictionRecord =>
      record !== undefined && Date.parse(record.expiresAt) <= now,
  );
}

/** Re-applying extends from the later of now and the current expiry. */
export function nextRestrictionExpiry(
  existing: RestrictionRecord | undefined,
  now: number,
  durationMs: number,
): number {
  const current = existing ? Date.parse(existing.expiresAt) : now;
  return Math.max(Number.isFinite(current) ? current : now, now) + durationMs;
}

function stateAccessor(
  services: ModuleServices,
  guildId: string,
  userId: string,
) {
  return services.data.member(guildId, userId);
}

function lockKey(guildId: string, userId: string): string {
  return `mod:restriction:${guildId}:${userId}`;
}

export async function readRestrictionState(
  services: ModuleServices,
  guildId: string,
  userId: string,
): Promise<RestrictionState> {
  const stored = await stateAccessor(services, guildId, userId)
    .get<RestrictionState>(RestrictionStateKey)
    .catch(() => null);
  return normalizeRestrictionState(stored);
}

export async function listActiveRestrictions(
  services: ModuleServices,
  guildId: string,
  userId: string,
  now = Date.now(),
): Promise<RestrictionRecord[]> {
  const state = await readRestrictionState(services, guildId, userId);
  return activeRestrictions(state, now).sort((left, right) =>
    left.type.localeCompare(right.type),
  );
}

export type RestrictionRoleProblem =
  | { readonly kind: "everyone"; readonly roleId: string }
  | { readonly kind: "missing"; readonly roleId: string }
  | {
      readonly kind: "managed" | "administrator" | "bot-hierarchy" | "actor-hierarchy";
      readonly roleId: string;
      readonly roleName: string;
    };

export interface CheckRestrictionRolesInput {
  readonly guildId: string;
  readonly roleIds: readonly string[];
  readonly roles: readonly Role[];
  readonly missingRoleIds: readonly string[];
  readonly botTopPosition: number;
  readonly actorTopPosition: number;
}

export type CheckRestrictionRolesResult =
  | { readonly ok: true; readonly roles: readonly Role[] }
  | { readonly ok: false; readonly problems: readonly RestrictionRoleProblem[] };

/**
 * A restriction role must exist, be assignable by the bot and the acting
 * moderator, and must not bypass channel denies with Administrator.
 */
export function checkRestrictionRoles(
  input: CheckRestrictionRolesInput,
): CheckRestrictionRolesResult {
  const problems: RestrictionRoleProblem[] = [];
  const usable: Role[] = [];

  for (const roleId of input.roleIds) {
    if (roleId === input.guildId) {
      problems.push({ kind: "everyone", roleId });
      continue;
    }
    if (input.missingRoleIds.includes(roleId)) {
      problems.push({ kind: "missing", roleId });
      continue;
    }
    const role = input.roles.find((entry) => entry.id === roleId);
    if (!role) {
      problems.push({ kind: "missing", roleId });
      continue;
    }

    const before = problems.length;
    if (role.managed) {
      problems.push({
        kind: "managed",
        roleId,
        roleName: role.name,
      });
    }
    if (role.permissions.has(PermissionFlagsBits.Administrator)) {
      problems.push({
        kind: "administrator",
        roleId,
        roleName: role.name,
      });
    }
    if (role.position >= input.botTopPosition) {
      problems.push({
        kind: "bot-hierarchy",
        roleId,
        roleName: role.name,
      });
    }
    if (role.position >= input.actorTopPosition) {
      problems.push({
        kind: "actor-hierarchy",
        roleId,
        roleName: role.name,
      });
    }
    if (problems.length === before) usable.push(role);
  }

  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, roles: usable };
}

export function describeRestrictionProblem(
  problem: RestrictionRoleProblem,
): string {
  switch (problem.kind) {
    case "everyone":
      return "The @everyone role cannot be a restriction role.";
    case "missing":
      return `Role \`${problem.roleId}\` no longer exists. Recreate it or pick another with \`/restriction-roles\`.`;
    case "managed":
      return `**${problem.roleName}** is managed by an integration, so I cannot hand it out.`;
    case "administrator":
      return `**${problem.roleName}** has Administrator, which bypasses every channel deny.`;
    case "bot-hierarchy":
      return `**${problem.roleName}** is at or above my highest role.`;
    case "actor-hierarchy":
      return `**${problem.roleName}** is at or above your highest role.`;
  }
}

async function resolveRoles(
  guild: Guild,
  roleIds: readonly string[],
): Promise<{ roles: Role[]; missingRoleIds: string[] }> {
  const roles: Role[] = [];
  const missingRoleIds: string[] = [];
  for (const roleId of roleIds) {
    const role =
      guild.roles.cache.get(roleId) ??
      (await guild.roles.fetch(roleId).catch(() => null));
    if (role) roles.push(role);
    else missingRoleIds.push(roleId);
  }
  return { roles, missingRoleIds };
}

function actorTopPosition(
  guild: Guild,
  actor: GuildMember | null,
): number {
  if (!actor) return 0;
  if (actor.id === guild.ownerId) return Number.POSITIVE_INFINITY;
  return actor.roles.highest.position;
}

/**
 * Roles still required by other active restrictions. Removing them for one
 * expired or lifted type would break the restriction that remains.
 */
function rolesStillNeeded(
  state: RestrictionState,
  exclude: RestrictionType,
  now: number,
): Set<string> {
  const needed = new Set<string>();
  for (const record of Object.values(state)) {
    if (!record || record.type === exclude) continue;
    if (Date.parse(record.expiresAt) <= now) continue;
    for (const roleId of record.roleIds) needed.add(roleId);
  }
  return needed;
}

export type RestrictionFailure =
  | { readonly ok: false; readonly reason: "unconfigured" }
  | {
      readonly ok: false;
      readonly reason: "roles";
      readonly problems: readonly RestrictionRoleProblem[];
    }
  | { readonly ok: false; readonly reason: "role-change"; readonly error: string }
  | { readonly ok: false; readonly reason: "not-restricted" }
  | { readonly ok: false; readonly reason: "state"; readonly error: string };

export interface ApplyRestrictionInput {
  readonly services: ModuleServices;
  readonly guild: Guild;
  readonly member: GuildMember;
  readonly actor: GuildMember | null;
  readonly type: RestrictionType;
  readonly durationMs: number;
  readonly reason: string;
  readonly caseLink?: { channelId?: string; messageId?: string };
}

export type ApplyRestrictionResult =
  | {
      readonly ok: true;
      readonly record: RestrictionRecord;
      readonly extended: boolean;
      readonly caseRecorded: boolean;
      readonly caseError?: string;
    }
  | RestrictionFailure;

export interface RemoveRestrictionInput {
  readonly services: ModuleServices;
  readonly guild: Guild;
  readonly member: GuildMember;
  readonly type: RestrictionType;
  readonly reason: string;
}

export type RemoveRestrictionResult =
  | {
      readonly ok: true;
      readonly record: RestrictionRecord;
      readonly rolesRemoved: number;
      readonly caseClosed: boolean;
    }
  | RestrictionFailure;

/**
 * Applies every configured role for one restriction type and records a case.
 * Re-applying extends the existing expiry and replaces the case instead of
 * creating a second, parallel one.
 */
export async function applyRestriction(
  input: ApplyRestrictionInput,
): Promise<ApplyRestrictionResult> {
  const { services, guild, member, actor, type, durationMs, reason } = input;
  const config = await getModerationConfig(services, guild.id);
  const roleIds = config.restrictionRoles[type] ?? [];
  if (roleIds.length === 0) return { ok: false, reason: "unconfigured" };

  const resolved = await resolveRoles(guild, roleIds);
  const bot = await botMember(guild);
  const check = checkRestrictionRoles({
    guildId: guild.id,
    roleIds,
    roles: resolved.roles,
    missingRoleIds: resolved.missingRoleIds,
    botTopPosition: bot?.roles.highest.position ?? 0,
    actorTopPosition: actorTopPosition(guild, actor),
  });
  if (!check.ok) return { ok: false, reason: "roles", problems: check.problems };

  return withKeyLock(
    services,
    lockKey(guild.id, member.id),
    async (): Promise<ApplyRestrictionResult> => {
      const state = await readRestrictionState(services, guild.id, member.id);
      const existing = state[type];
      const now = Date.now();
      const expiresAt = nextRestrictionExpiry(existing, now, durationMs);

      const missing = roleIds.filter(
        (roleId) => !member.roles.cache.has(roleId),
      );
      if (missing.length > 0) {
        const added = await member.roles
          .add(missing, reason)
          .then(() => true)
          .catch(() => false);
        if (!added) {
          return {
            ok: false,
            reason: "role-change",
            error: "Discord rejected the role change.",
          };
        }
      }

      if (existing?.caseId) {
        await services.modlog
          ?.closeCase({
            guildId: guild.id,
            caseId: existing.caseId,
            reason: "Replaced by a restriction extension",
          })
          .catch(() => undefined);
      }

      const recorded = await recordCase(services, {
        guildId: guild.id,
        action: restrictionAction(type, "restrict"),
        targetId: member.id,
        moderatorId: input.actor?.id ?? services.client.user?.id ?? "0",
        reason,
        durationMs: expiresAt - now,
        expiresAt: new Date(expiresAt),
        ...input.caseLink,
        metadata: {
          restrictionType: type,
          roleIds,
          previousCaseId: existing?.caseId ?? null,
        },
      });

      const record: RestrictionRecord = {
        type,
        caseId: recorded.ok ? recorded.record.id : null,
        caseNumber: recorded.ok ? recorded.record.caseNumber : null,
        expiresAt: new Date(expiresAt).toISOString(),
        appliedAt: new Date(now).toISOString(),
        moderatorId: input.actor?.id ?? services.client.user?.id ?? "0",
        reason,
        roleIds,
      };
      const nextState: RestrictionState = { ...state, [type]: record };
      const saved = await stateAccessor(services, guild.id, member.id)
        .set(RestrictionStateKey, nextState)
        .then(() => true)
        .catch(() => false);
      if (!saved) {
        return {
          ok: false,
          reason: "state",
          error: "I could not store the restriction expiry.",
        };
      }

      return {
        ok: true,
        record,
        extended: Boolean(existing),
        caseRecorded: recorded.ok,
        ...(recorded.ok ? {} : { caseError: recorded.error }),
      };
    },
    { lockTtlMs: 10_000, deadlineMs: 5_000 },
  );
}

/** Removes a restriction's roles, closes its case, and clears its expiry. */
export async function removeRestriction(
  input: RemoveRestrictionInput,
): Promise<RemoveRestrictionResult> {
  const { services, guild, member, type, reason } = input;
  return withKeyLock(
    services,
    lockKey(guild.id, member.id),
    async (): Promise<RemoveRestrictionResult> => {
      const state = await readRestrictionState(services, guild.id, member.id);
      const record = state[type];
      if (!record) return { ok: false, reason: "not-restricted" };

      const needed = rolesStillNeeded(state, type, Date.now());
      const held = record.roleIds.filter(
        (roleId) =>
          member.roles.cache.has(roleId) && !needed.has(roleId),
      );
      if (held.length > 0) {
        const removed = await member.roles
          .remove(held, reason)
          .then(() => true)
          .catch(() => false);
        if (!removed) {
          return {
            ok: false,
            reason: "role-change",
            error: "Discord rejected the role change.",
          };
        }
      }

      let caseClosed = false;
      if (record.caseId) {
        const closed = await services.modlog
          ?.closeCase({
            guildId: guild.id,
            caseId: record.caseId,
            reason,
          })
          .catch(() => null);
        caseClosed = Boolean(closed);
      }

      const nextState = { ...state };
      delete nextState[type];
      const accessor = stateAccessor(services, guild.id, member.id);
      const saved =
        Object.keys(nextState).length === 0
          ? await accessor
              .delete(RestrictionStateKey)
              .then(() => true)
              .catch(() => false)
          : await accessor
              .set(RestrictionStateKey, nextState)
              .then(() => true)
              .catch(() => false);
      if (!saved) {
        return {
          ok: false,
          reason: "state",
          error: "I could not clear the restriction expiry.",
        };
      }

      return { ok: true, record, rolesRemoved: held.length, caseClosed };
    },
    { lockTtlMs: 10_000, deadlineMs: 5_000 },
  );
}

/**
 * Closes restrictions whose expiry passed, removing their roles and closing
 * their cases. Missing guilds or members still clear the stored state so the
 * sweep cannot loop forever.
 */
export async function closeExpiredRestrictions(
  services: ModuleServices,
  now: Date = new Date(),
): Promise<number> {
  const nowMs = now.getTime();
  let afterId: string | undefined;
  let closed = 0;

  for (;;) {
    const page = await services.db.moduleData.list<RestrictionState>({
      scope: "guild",
      moduleName: ModerationModuleName,
      key: RestrictionStateKey,
      limit: RestrictionExpirySweepLimit,
      ...(afterId !== undefined ? { after: { id: afterId } } : {}),
    });

    for (const row of page.rows) {
      const guildId = row.guildId;
      if (!guildId) continue;
      const state = normalizeRestrictionState(row.value);
      const expired = expiredRestrictions(state, nowMs);
      if (expired.length === 0) continue;

      const guild =
        services.client.guilds.cache.get(guildId) ??
        (await services.client.guilds.fetch(guildId).catch(() => null));
      const member = guild
        ? await guild.members.fetch(row.targetId).catch(() => null)
        : null;

      const nextState: RestrictionState = { ...state };
      const stillNeeded = new Set(
        activeRestrictions(state, nowMs).flatMap((record) => record.roleIds),
      );
      for (const record of expired) {
        if (member) {
          const held = record.roleIds.filter(
            (roleId) =>
              member.roles.cache.has(roleId) && !stillNeeded.has(roleId),
          );
          if (held.length > 0) {
            await member.roles
              .remove(held, "Restriction expired")
              .catch((error: unknown) => {
                services.observability?.logger?.warn?.(
                  "[mod] restriction role removal failed",
                  { guildId, userId: member.id, error: errorMessage(error) },
                );
              });
          }
        }
        if (record.caseId) {
          await services.modlog
            ?.closeCase({
              guildId,
              caseId: record.caseId,
              reason: "Restriction expired",
            })
            .catch(() => null);
        }
        delete nextState[record.type];
        closed += 1;
      }

      const accessor = stateAccessor(services, guildId, row.targetId);
      if (Object.keys(nextState).length === 0) {
        await accessor.delete(RestrictionStateKey).catch(() => undefined);
      } else {
        await accessor
          .set(RestrictionStateKey, nextState)
          .catch(() => undefined);
      }
    }

    if (!page.hasMore) break;
    afterId = page.rows.at(-1)?.id;
    if (afterId === undefined) break;
  }

  return closed;
}

/** Registers a readable title for every restriction case type. */
export function registerRestrictionCaseTypes(services: ModuleServices): void {
  const modlog = services.modlog;
  if (!modlog) return;
  for (const definition of RestrictionDefinitions) {
    modlog.registerCaseType({
      name: restrictionAction(definition.type, "restrict"),
      defaultTitle: `${definition.label} restricted`,
      emoji: "🔒",
    });
    modlog.registerCaseType({
      name: restrictionAction(definition.type, "unrestrict"),
      defaultTitle: `${definition.label} restriction lifted`,
      emoji: "🔓",
    });
  }
}
