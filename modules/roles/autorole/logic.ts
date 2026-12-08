export interface AutoroleFilterSettings {
  readonly paused: boolean;
  readonly roleIds: readonly string[];
  readonly minAccountAgeHours: number;
  readonly requiredRoleIds: readonly string[];
  readonly ignoredRoleIds: readonly string[];
  readonly ignoreBots: boolean;
  readonly onlyOnJoin: boolean;
}

export interface AutoroleCandidate {
  readonly isBot: boolean;
  readonly accountAgeMs: number;
  readonly roleIds: readonly string[];
  readonly isJoin: boolean;
}

export type AutoroleDecision =
  | { readonly eligible: true }
  | { readonly eligible: false; readonly reason: string };

export function selectRolesToAssign(
  configuredRoleIds: readonly string[],
  memberRoleIds: readonly string[],
): string[] {
  const existing = new Set(memberRoleIds);
  return [...new Set(configuredRoleIds)].filter(
    (roleId) => !existing.has(roleId),
  );
}

export function evaluateAutoroleCandidate(
  candidate: AutoroleCandidate,
  settings: AutoroleFilterSettings,
): AutoroleDecision {
  if (settings.paused) {
    return { eligible: false, reason: "autorole is paused" };
  }
  if (settings.roleIds.length === 0) {
    return { eligible: false, reason: "no autoroles configured" };
  }
  if (settings.ignoreBots && candidate.isBot) {
    return { eligible: false, reason: "bots are ignored" };
  }
  if (settings.onlyOnJoin && !candidate.isJoin) {
    return { eligible: false, reason: "only applies on join" };
  }
  if (
    settings.minAccountAgeHours > 0 &&
    candidate.accountAgeMs < settings.minAccountAgeHours * 3_600_000
  ) {
    return { eligible: false, reason: "account is too new" };
  }
  if (
    settings.ignoredRoleIds.some((roleId) => candidate.roleIds.includes(roleId))
  ) {
    return { eligible: false, reason: "member has an ignored role" };
  }
  if (
    settings.requiredRoleIds.length > 0 &&
    !settings.requiredRoleIds.some((roleId) =>
      candidate.roleIds.includes(roleId),
    )
  ) {
    return { eligible: false, reason: "member lacks a required role" };
  }
  return { eligible: true };
}

export function resolveAssignAt(nowMs: number, delaySeconds: number): Date {
  return new Date(nowMs + Math.max(0, delaySeconds) * 1000);
}

export const MaxAutoroleAttempts = 5;

const RetryBackoffMs = [60_000, 300_000, 3_600_000, 86_400_000] as const;

export function retryDelayMs(attempts: number): number {
  const index = Math.min(Math.max(0, attempts - 1), RetryBackoffMs.length - 1);
  return RetryBackoffMs[index] ?? 86_400_000;
}

export function nextRetryAt(nowMs: number, attempts: number): Date {
  return new Date(nowMs + retryDelayMs(attempts));
}

export function shouldDropPending(attempts: number): boolean {
  return attempts >= MaxAutoroleAttempts;
}

export function mergePendingRoleIds(
  existingRoleIds: readonly string[],
  nextRoleIds: readonly string[],
): string[] {
  return [...new Set([...existingRoleIds, ...nextRoleIds])];
}

export function choosePendingAssignAt(
  existingAssignAt: Date,
  nextAssignAt: Date,
): Date {
  return existingAssignAt.getTime() <= nextAssignAt.getTime()
    ? existingAssignAt
    : nextAssignAt;
}
