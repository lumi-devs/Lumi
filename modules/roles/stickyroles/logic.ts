export interface StickyRoleMeta {
  readonly id: string;
  readonly position: number;
  readonly managed: boolean;
}

export interface SnapshotBuildInput {
  readonly roles: readonly StickyRoleMeta[];
  readonly everyoneRoleId: string;
  readonly boosterRoleId: string | null;
  readonly muteRoleId: string | null;
  readonly excludedRoleIds: readonly string[];
  readonly restoreMutedRole: boolean;
  readonly maxRoles: number;
}

/**
 * Selects the roles worth restoring after a member leaves. Bounded to
 * `maxRoles` and ordered by role position so the most significant roles win a
 * truncated snapshot.
 */
export function buildSnapshotRoleIds(input: SnapshotBuildInput): string[] {
  const excluded = new Set(input.excludedRoleIds);
  return input.roles
    .filter((role) => role.id !== input.everyoneRoleId)
    .filter((role) => role.id !== input.boosterRoleId)
    .filter((role) => !role.managed)
    .filter((role) => !excluded.has(role.id))
    .filter(
      (role) => role.id !== input.muteRoleId || input.restoreMutedRole,
    )
    .sort((left, right) => right.position - left.position)
    .slice(0, Math.max(0, input.maxRoles))
    .map((role) => role.id);
}

export interface RestorePlanInput {
  readonly snapshotRoleIds: readonly string[];
  readonly currentRoleIds: ReadonlySet<string>;
  readonly roles: ReadonlyMap<string, StickyRoleMeta>;
  readonly everyoneRoleId: string;
  readonly botTopPosition: number;
  readonly botIsOwner: boolean;
  readonly muteRoleId: string | null;
  readonly memberHasMuteRole: boolean;
  readonly restoreMutedRole: boolean;
}

export interface RestorePlan {
  readonly applyRoleIds: readonly string[];
  readonly alreadyHeldRoleIds: readonly string[];
  readonly missingRoleIds: readonly string[];
  readonly skippedRoleIds: readonly string[];
  readonly blockedByMute: boolean;
}

/**
 * Classifies a stored snapshot against the current guild and member. The mute
 * role always wins: with `restoreMutedRole` off, a muted member gets no sticky
 * roles back and the mute role itself is never restored.
 */
export function planStickyRestore(input: RestorePlanInput): RestorePlan {
  const alreadyHeld: string[] = [];
  const missing: string[] = [];
  const skipped: string[] = [];
  const applicable: string[] = [];
  const blockedByMute =
    input.muteRoleId !== null &&
    input.memberHasMuteRole &&
    !input.restoreMutedRole;

  for (const roleId of input.snapshotRoleIds) {
    const role = input.roles.get(roleId);
    if (!role || role.id === input.everyoneRoleId) {
      missing.push(roleId);
      continue;
    }
    if (input.currentRoleIds.has(roleId)) {
      alreadyHeld.push(roleId);
      continue;
    }
    if (
      role.managed ||
      (roleId === input.muteRoleId && !input.restoreMutedRole) ||
      (!input.botIsOwner && role.position >= input.botTopPosition)
    ) {
      skipped.push(roleId);
      continue;
    }
    applicable.push(roleId);
  }

  return {
    applyRoleIds: blockedByMute ? [] : applicable,
    alreadyHeldRoleIds: alreadyHeld,
    missingRoleIds: missing,
    skippedRoleIds: blockedByMute ? [...skipped, ...applicable] : skipped,
    blockedByMute,
  };
}

export function isSnapshotExpired(
  capturedAt: number,
  ttlMs: number,
  nowMs: number,
): boolean {
  return nowMs - capturedAt >= ttlMs;
}
