import {
  type ModuleServices,
  mapWithConcurrency,
  type TaskDefinition,
} from "@lumi/module-kit";
import { makeWarningCard } from "@lumi/ui";
import {
  AuditLogEvent,
  type Guild,
  type GuildAuditLogsEntry,
} from "discord.js";
import {
  type ModerationCaseRow,
  normalizedCaseType,
  sendModlogCard,
} from "./cases.js";
import { getModerationConfig } from "./config.js";
import { ModerationModuleName } from "./constants.js";

/** A moderation action we can pair with a Discord audit-log entry. */
export type ReconcileAction = "ban" | "kick" | "timeout" | "quarantine";

export interface AuditSnapshot {
  readonly entryId: string;
  readonly action: ReconcileAction;
  readonly targetId: string;
  readonly targetIsBot: boolean;
  readonly executorId: string | null;
  readonly createdAt: Date;
}

export interface ReconcileCase {
  readonly caseId: string;
  readonly caseNumber: number;
  readonly action: ReconcileAction;
  readonly targetId: string;
  readonly moderatorId: string;
  readonly createdAt: Date;
}

export type DriftKind =
  | "action_without_case"
  | "case_without_action"
  | "executor_mismatch";

export interface AuditDrift {
  readonly guildId: string;
  readonly kind: DriftKind;
  readonly action: ReconcileAction;
  readonly targetId: string;
  readonly caseNumber?: number;
  readonly moderatorId?: string;
  readonly executorId?: string | null;
  readonly at: Date;
  readonly detail: string;
}

const CaseActionByType: Record<string, ReconcileAction | undefined> = {
  BAN: "ban",
  KICK: "kick",
  TIMEOUT: "timeout",
  QUARANTINE: "quarantine",
};

export const AuditReconcileTaskName = "audit-reconcile";
export const AuditReconcileCron = "*/15 * * * *";
export const AuditMatchToleranceMs = 3 * 60_000;
export const ReconcilePerTargetCaseLimit = 25;
export const ReconcileJournalKey = "reconcile-cases";
export const ReconcileJournalLimit = 100;
const ReconcileAuditEntryLimit = 50;
const ReconcileAuditTypes = [
  AuditLogEvent.MemberBanAdd,
  AuditLogEvent.MemberKick,
  AuditLogEvent.MemberUpdate,
  AuditLogEvent.MemberRoleUpdate,
] as const;
const ReconcileMaxAuditTargets = 50;
const ReconcileReportLineLimit = 20;
const ReconcileConcurrency = 5;

export function reconcileActionForCaseType(
  type: string | null | undefined,
): ReconcileAction | null {
  return CaseActionByType[normalizedCaseType(type)] ?? null;
}

export function classifyAuditChange(
  action: AuditLogEvent,
  changedKeys: readonly string[],
  addedRoleIds: readonly string[],
  quarantineRoleId: string | null,
): ReconcileAction | null {
  switch (action) {
    case AuditLogEvent.MemberBanAdd:
      return "ban";
    case AuditLogEvent.MemberKick:
      return "kick";
    case AuditLogEvent.MemberUpdate:
      return changedKeys.includes("communication_disabled_until") ||
        changedKeys.includes("communicationDisabledUntil")
        ? "timeout"
        : null;
    case AuditLogEvent.MemberRoleUpdate:
      return quarantineRoleId && addedRoleIds.includes(quarantineRoleId)
        ? "quarantine"
        : null;
    default:
      return null;
  }
}

function addedRoleIds(entry: GuildAuditLogsEntry): string[] {
  const ids = new Set<string>();
  for (const change of entry.changes) {
    if (change.key !== "$add" || !Array.isArray(change.new)) continue;
    for (const role of change.new) {
      if (role && typeof role === "object" && "id" in role) {
        const id = (role as { id?: unknown }).id;
        if (typeof id === "string") ids.add(id);
      }
    }
  }
  return [...ids];
}

export function snapshotAuditEntry(
  entry: GuildAuditLogsEntry,
  quarantineRoleId: string | null,
  windowStart: Date,
): AuditSnapshot | null {
  if (
    !entry.targetId ||
    Number.isNaN(entry.createdAt.getTime()) ||
    entry.createdAt < windowStart
  ) {
    return null;
  }
  const target = entry.target as { bot?: boolean } | null;
  if (target?.bot === true) return null;

  const changedKeys = entry.changes.map((change) => change.key);
  const action = classifyAuditChange(
    entry.action,
    changedKeys,
    addedRoleIds(entry),
    quarantineRoleId,
  );
  if (!action) return null;

  return {
    entryId: entry.id,
    action,
    targetId: entry.targetId,
    targetIsBot: false,
    executorId: entry.executorId,
    createdAt: entry.createdAt,
  };
}

function closestCase(
  snapshot: AuditSnapshot,
  cases: readonly ReconcileCase[],
  toleranceMs: number,
): ReconcileCase | null {
  let best: ReconcileCase | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const candidate of cases) {
    if (
      candidate.targetId !== snapshot.targetId ||
      candidate.action !== snapshot.action
    ) {
      continue;
    }
    const distance = Math.abs(
      candidate.createdAt.getTime() - snapshot.createdAt.getTime(),
    );
    if (distance <= toleranceMs && distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

function matchingSnapshot(
  candidate: ReconcileCase,
  snapshots: readonly AuditSnapshot[],
  toleranceMs: number,
): AuditSnapshot | null {
  for (const snapshot of snapshots) {
    if (
      snapshot.targetId !== candidate.targetId ||
      snapshot.action !== candidate.action
    ) {
      continue;
    }
    const distance = Math.abs(
      snapshot.createdAt.getTime() - candidate.createdAt.getTime(),
    );
    if (distance <= toleranceMs) return snapshot;
  }
  return null;
}

function driftKey(drift: AuditDrift): string {
  const bucket = Math.floor(drift.at.getTime() / 60_000);
  return [
    drift.guildId,
    drift.kind,
    drift.action,
    drift.targetId,
    drift.caseNumber ?? "",
    drift.executorId ?? "",
    bucket,
  ].join("|");
}

export function dedupeDrifts(drifts: readonly AuditDrift[]): AuditDrift[] {
  const seen = new Set<string>();
  const unique: AuditDrift[] = [];
  for (const drift of drifts) {
    const key = driftKey(drift);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(drift);
  }
  return unique;
}

/**
 * Compares audit-log snapshots with bot cases in both directions and returns
 * deduplicated drift. This function is pure: it never mutates a case.
 */
export function reconcileAuditDrift(
  guildId: string,
  snapshots: readonly AuditSnapshot[],
  cases: readonly ReconcileCase[],
  toleranceMs: number = AuditMatchToleranceMs,
): AuditDrift[] {
  const drifts: AuditDrift[] = [];

  for (const snapshot of snapshots) {
    if (snapshot.targetIsBot) continue;
    const match = closestCase(snapshot, cases, toleranceMs);
    if (!match) {
      drifts.push({
        guildId,
        kind: "action_without_case",
        action: snapshot.action,
        targetId: snapshot.targetId,
        ...(snapshot.executorId ? { executorId: snapshot.executorId } : {}),
        at: snapshot.createdAt,
        detail: `Audit entry ${snapshot.entryId} has no case`,
      });
      continue;
    }
    if (match.moderatorId !== snapshot.executorId) {
      drifts.push({
        guildId,
        kind: "executor_mismatch",
        action: snapshot.action,
        targetId: snapshot.targetId,
        caseNumber: match.caseNumber,
        moderatorId: match.moderatorId,
        executorId: snapshot.executorId,
        at: snapshot.createdAt,
        detail: `Case #${match.caseNumber} moderator is ${match.moderatorId}, audit executor is ${snapshot.executorId ?? "unknown"}`,
      });
    }
  }

  for (const candidate of cases) {
    if (matchingSnapshot(candidate, snapshots, toleranceMs)) continue;
    drifts.push({
      guildId,
      kind: "case_without_action",
      action: candidate.action,
      targetId: candidate.targetId,
      caseNumber: candidate.caseNumber,
      moderatorId: candidate.moderatorId,
      at: candidate.createdAt,
      detail: `Case #${candidate.caseNumber} has no matching audit entry`,
    });
  }

  return dedupeDrifts(drifts);
}

export function formatDriftLines(
  drifts: readonly AuditDrift[],
  limit: number = ReconcileReportLineLimit,
): string[] {
  const labels: Record<DriftKind, string> = {
    action_without_case: "Action without case",
    case_without_action: "Case without action",
    executor_mismatch: "Executor mismatch",
  };
  return drifts.slice(0, limit).map((drift) => {
    const parts = [
      `**${labels[drift.kind]}**`,
      drift.action,
      `<@${drift.targetId}>`,
    ];
    if (drift.caseNumber !== undefined) parts.push(`case #${drift.caseNumber}`);
    if (drift.kind === "executor_mismatch") {
      if (drift.executorId) parts.push(`audit <@${drift.executorId}>`);
      if (drift.moderatorId) parts.push(`case <@${drift.moderatorId}>`);
    }
    return parts.join(" · ");
  });
}

export const ReconcileReportKey = "reconcile-report";
export const ReconcileReportItemLimit = 20;

export interface ReconcileReportItem {
  readonly kind: DriftKind;
  readonly action: ReconcileAction;
  readonly targetId: string;
  readonly caseNumber?: number;
  readonly moderatorId?: string;
  readonly executorId?: string | null;
  readonly at: string;
  readonly detail: string;
}

export interface ReconcileReport {
  readonly generatedAt: string;
  readonly windowStart: string;
  readonly windowEnd: string;
  readonly windowMinutes: number;
  readonly driftCount: number;
  readonly items: ReconcileReportItem[];
  readonly truncated: boolean;
}

function driftToReportItem(drift: AuditDrift): ReconcileReportItem {
  return {
    kind: drift.kind,
    action: drift.action,
    targetId: drift.targetId,
    ...(drift.caseNumber !== undefined ? { caseNumber: drift.caseNumber } : {}),
    ...(drift.moderatorId ? { moderatorId: drift.moderatorId } : {}),
    ...(drift.executorId !== undefined ? { executorId: drift.executorId } : {}),
    at: drift.at.toISOString(),
    detail: drift.detail,
  };
}

/** Builds the bounded report the dashboard renders for the latest run. */
export function buildReconcileReport(
  drifts: readonly AuditDrift[],
  windowMinutes: number,
  generatedAt: Date,
): ReconcileReport {
  const generatedAtIso = generatedAt.toISOString();
  return {
    generatedAt: generatedAtIso,
    windowStart: new Date(
      generatedAt.getTime() - windowMinutes * 60_000,
    ).toISOString(),
    windowEnd: generatedAtIso,
    windowMinutes,
    driftCount: drifts.length,
    items: drifts.slice(0, ReconcileReportItemLimit).map(driftToReportItem),
    truncated: drifts.length > ReconcileReportItemLimit,
  };
}

function isDriftKind(value: unknown): value is DriftKind {
  return (
    value === "action_without_case" ||
    value === "case_without_action" ||
    value === "executor_mismatch"
  );
}

function isReconcileAction(value: unknown): value is ReconcileAction {
  return (
    value === "ban" ||
    value === "kick" ||
    value === "timeout" ||
    value === "quarantine"
  );
}

function parseReportItem(raw: unknown): ReconcileReportItem | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Record<string, unknown>;
  if (
    !isDriftKind(item.kind) ||
    !isReconcileAction(item.action) ||
    typeof item.targetId !== "string" ||
    typeof item.at !== "string" ||
    Number.isNaN(Date.parse(item.at)) ||
    typeof item.detail !== "string"
  ) {
    return null;
  }
  const caseNumber =
    typeof item.caseNumber === "number" ? item.caseNumber : undefined;
  const moderatorId =
    typeof item.moderatorId === "string" ? item.moderatorId : undefined;
  const executorId =
    item.executorId === null || typeof item.executorId === "string"
      ? (item.executorId as string | null)
      : undefined;
  return {
    kind: item.kind,
    action: item.action,
    targetId: item.targetId,
    ...(caseNumber !== undefined ? { caseNumber } : {}),
    ...(moderatorId ? { moderatorId } : {}),
    ...(executorId !== undefined ? { executorId } : {}),
    at: item.at,
    detail: item.detail,
  };
}

/** Reads the last persisted reconciliation report, or null when none exists. */
export async function readReconcileReport(
  services: ModuleServices,
  guildId: string,
): Promise<ReconcileReport | null> {
  const stored = await services.data
    .guild(guildId)
    .get<unknown>(ReconcileReportKey)
    .catch(() => null);
  if (!stored || typeof stored !== "object") return null;
  const report = stored as Record<string, unknown>;
  if (
    typeof report.generatedAt !== "string" ||
    Number.isNaN(Date.parse(report.generatedAt)) ||
    typeof report.windowStart !== "string" ||
    Number.isNaN(Date.parse(report.windowStart)) ||
    typeof report.windowEnd !== "string" ||
    Number.isNaN(Date.parse(report.windowEnd)) ||
    typeof report.windowMinutes !== "number" ||
    typeof report.driftCount !== "number" ||
    !Array.isArray(report.items)
  ) {
    return null;
  }
  return {
    generatedAt: report.generatedAt,
    windowStart: report.windowStart,
    windowEnd: report.windowEnd,
    windowMinutes: report.windowMinutes,
    driftCount: report.driftCount,
    items: report.items
      .slice(0, ReconcileReportItemLimit)
      .flatMap((item) => {
        const parsed = parseReportItem(item);
        return parsed ? [parsed] : [];
      }),
    truncated: report.truncated === true,
  };
}

async function writeReconcileReport(
  services: ModuleServices,
  guildId: string,
  report: ReconcileReport,
): Promise<void> {
  await services.data.guild(guildId).set(ReconcileReportKey, report);
}

export function toReconcileCase(
  row: ModerationCaseRow,
): ReconcileCase | null {
  const action = reconcileActionForCaseType(row.type);
  if (!action) return null;
  const createdAt = new Date(row.createdAt);
  if (Number.isNaN(createdAt.getTime())) return null;
  return {
    caseId: row.id,
    caseNumber: row.caseNumber ?? 0,
    action,
    targetId: row.targetId,
    moderatorId: row.moderatorId,
    createdAt,
  };
}

/**
 * Bounded journal of recently recorded cases. Reconciliation can otherwise
 * only enumerate cases for targets that appear in the audit log; this keeps
 * "case without action" detection working for cases the bot recorded itself.
 */
interface ReconcileJournalEntry {
  caseId: string;
  caseNumber: number;
  action: ReconcileAction;
  targetId: string;
  moderatorId: string;
  createdAt: string;
}

export async function rememberReconcilableCase(
  services: ModuleServices,
  guildId: string,
  entry: ReconcileCase,
): Promise<void> {
  const stored: ReconcileJournalEntry = {
    caseId: entry.caseId,
    caseNumber: entry.caseNumber,
    action: entry.action,
    targetId: entry.targetId,
    moderatorId: entry.moderatorId,
    createdAt: entry.createdAt.toISOString(),
  };
  try {
    const store = services.data.guild(guildId);
    await store.withLock(ReconcileJournalKey, async () => {
      const existing =
        (await store.get<ReconcileJournalEntry[]>(ReconcileJournalKey)) ?? [];
      await store.set(
        ReconcileJournalKey,
        [stored, ...existing].slice(0, ReconcileJournalLimit),
      );
    });
  } catch (error) {
    services.observability.logger.warn("[mod] reconcile journal write failed", {
      guildId,
      error,
    });
  }
}

export async function readReconcileJournal(
  services: ModuleServices,
  guildId: string,
): Promise<ReconcileCase[]> {
  const stored = await services.data
    .guild(guildId)
    .get<unknown>(ReconcileJournalKey)
    .catch(() => null);
  if (!Array.isArray(stored)) return [];
  return stored.flatMap((raw): ReconcileCase[] => {
    if (!raw || typeof raw !== "object") return [];
    const entry = raw as Partial<ReconcileJournalEntry>;
    if (
      typeof entry.caseId !== "string" ||
      typeof entry.caseNumber !== "number" ||
      typeof entry.targetId !== "string" ||
      typeof entry.moderatorId !== "string" ||
      typeof entry.createdAt !== "string"
    ) {
      return [];
    }
    const action = entry.action;
    if (
      action !== "ban" &&
      action !== "kick" &&
      action !== "timeout" &&
      action !== "quarantine"
    ) {
      return [];
    }
    const createdAt = new Date(entry.createdAt);
    if (Number.isNaN(createdAt.getTime())) return [];
    return [
      {
        caseId: entry.caseId,
        caseNumber: entry.caseNumber,
        action,
        targetId: entry.targetId,
        moderatorId: entry.moderatorId,
        createdAt,
      },
    ];
  });
}

async function casesForAuditTargets(
  services: ModuleServices,
  guild: Guild,
  targetIds: readonly string[],
  windowStart: Date,
): Promise<ReconcileCase[]> {
  const pages = await mapWithConcurrency(
    targetIds.slice(0, ReconcileMaxAuditTargets),
    ReconcileConcurrency,
    async (targetId) => {
      const rows = await services.db.moderation
        .listForTarget(guild.id, targetId, 0, ReconcilePerTargetCaseLimit)
        .catch(() => []);
      return rows.flatMap((row) => {
        const mapped = toReconcileCase(row);
        if (!mapped || mapped.createdAt < windowStart) return [];
        return [mapped];
      });
    },
  );
  return pages.flat();
}

async function reconcileGuild(
  services: ModuleServices,
  guild: Guild,
  now: Date,
): Promise<number> {
  const config = await getModerationConfig(services, guild.id);
  if (!config.reconcileEnabled) return 0;

  const windowStart = new Date(
    now.getTime() - config.reconcileWindowMinutes * 60_000,
  );
  const auditLogs = await Promise.all(
    ReconcileAuditTypes.map((type) =>
      guild
        .fetchAuditLogs({ limit: ReconcileAuditEntryLimit, type })
        .catch((error) => {
          services.observability.logger.warn("[mod] audit log fetch failed", {
            guildId: guild.id,
            type,
            error,
          });
          return null;
        }),
    ),
  );
  // Partial audit access would report every case of the missing type as drift.
  if (auditLogs.some((log) => log === null)) return 0;

  const snapshots: AuditSnapshot[] = [];
  for (const log of auditLogs) {
    if (!log) continue;
    for (const entry of log.entries.values()) {
      const snapshot = snapshotAuditEntry(
        entry,
        config.quarantineRoleId,
        windowStart,
      );
      if (snapshot) snapshots.push(snapshot);
    }
  }

  const targetIds = [...new Set(snapshots.map((entry) => entry.targetId))];
  const [perTarget, journal] = await Promise.all([
    casesForAuditTargets(services, guild, targetIds, windowStart),
    readReconcileJournal(services, guild.id),
  ]);

  const caseMap = new Map<string, ReconcileCase>();
  for (const entry of [...perTarget, ...journal]) {
    if (entry.createdAt < windowStart) continue;
    caseMap.set(entry.caseId, entry);
  }

  const drifts = reconcileAuditDrift(
    guild.id,
    snapshots,
    [...caseMap.values()],
  );
  const report = buildReconcileReport(
    drifts,
    config.reconcileWindowMinutes,
    now,
  );
  await writeReconcileReport(services, guild.id, report).catch((error) => {
    services.observability.logger.warn("[mod] reconcile report write failed", {
      guildId: guild.id,
      error,
    });
  });
  if (drifts.length === 0) return 0;

  const lines = formatDriftLines(drifts);
  const hidden = drifts.length - lines.length;
  if (hidden > 0) lines.push(`-# ...and ${hidden} more drift item(s).`);
  await sendModlogCard(
    services,
    guild.id,
    makeWarningCard("Audit-log drift detected", lines, {
      footer: `Window: last ${config.reconcileWindowMinutes} minute(s) · cases were not modified`,
    }),
  );
  services.observability.logger.warn("[mod] audit-log drift detected", {
    guildId: guild.id,
    count: drifts.length,
  });
  return drifts.length;
}

export async function runAuditReconciliation(
  services: ModuleServices,
  now: Date = new Date(),
): Promise<number> {
  let total = 0;
  for (const guild of services.client.guilds.cache.values()) {
    if (!(services.modules?.isEnabled(guild.id, ModerationModuleName) ?? true)) {
      continue;
    }
    try {
      total += await reconcileGuild(services, guild, now);
    } catch (error) {
      services.observability.logger.warn("[mod] audit reconciliation failed", {
        guildId: guild.id,
        error,
      });
    }
  }
  return total;
}

export const auditReconcileTask: TaskDefinition = {
  name: AuditReconcileTaskName,
  cron: AuditReconcileCron,
  async handler(services) {
    const count = await runAuditReconciliation(services);
    if (count > 0) {
      services.observability.logger.info("[mod] audit reconciliation reported", {
        count,
      });
    }
  },
};
