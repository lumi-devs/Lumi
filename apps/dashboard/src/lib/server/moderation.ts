import { SnowflakePattern } from "#lib/snowflake.js";
import { AppealDecisions } from "../moderation.js";
import { recordAudit } from "./audit.js";
import {
  archiveModerationCase,
  decideModerationAppeal,
  fetchModerationAppeals,
  fetchModerationCase,
  fetchModerationCases,
  fetchModerationReconciliation,
  fetchModerationRestrictions,
  type ModerationAppealState,
  type ModerationCaseDetail,
  type ModerationCaseQuery,
  type ModerationCaseSummary,
  type ModerationRestrictionRow,
  type ModerationRestrictionType,
  type ReconcileReport,
} from "./rpc.js";
import type { DomainResult } from "./validation.js";

const CaseNumberPattern = /^\d+$/;
const MaxTypeLength = 50;

export function parseCaseNumber(
  value: string | null | undefined,
): number | null {
  if (!value || !CaseNumberPattern.test(value)) return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null;
}

export const CaseActiveFilters = ["active", "closed", "all"] as const;
export type CaseActiveFilter = (typeof CaseActiveFilters)[number];

export const CaseArchivedFilters = ["exclude", "include", "only"] as const;
export type CaseArchivedFilter = (typeof CaseArchivedFilters)[number];

export type AppealDecision = (typeof AppealDecisions)[number];

export interface ModerationCaseFilters {
  targetId: string;
  moderatorId: string;
  type: string;
  active: CaseActiveFilter;
  archived: CaseArchivedFilter;
  from: string;
  to: string;
  cursor: number | null;
  direction: "older" | "newer";
}

function validDateInput(value: string): boolean {
  if (value === "") return true;
  return /^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isNaN(Date.parse(value));
}

export function parseModerationCaseFilters(url: URL): ModerationCaseFilters {
  const params = url.searchParams;
  const targetId = (params.get("targetId") ?? "").trim();
  const moderatorId = (params.get("moderatorId") ?? "").trim();
  const type = (params.get("type") ?? "").trim().slice(0, MaxTypeLength);
  const active = params.get("active");
  const archived = params.get("archived");
  const from = (params.get("from") ?? "").trim();
  const to = (params.get("to") ?? "").trim();
  const cursorParam = Number.parseInt(params.get("cursor") ?? "", 10);

  return {
    targetId: SnowflakePattern.test(targetId) ? targetId : "",
    moderatorId: SnowflakePattern.test(moderatorId) ? moderatorId : "",
    type,
    active: (CaseActiveFilters as readonly string[]).includes(active ?? "")
      ? (active as CaseActiveFilter)
      : "all",
    archived: (CaseArchivedFilters as readonly string[]).includes(
      archived ?? "",
    )
      ? (archived as CaseArchivedFilter)
      : "exclude",
    from: validDateInput(from) ? from : "",
    to: validDateInput(to) ? to : "",
    cursor:
      Number.isInteger(cursorParam) && cursorParam >= 1 ? cursorParam : null,
    direction: params.get("dir") === "newer" ? "newer" : "older",
  };
}

export function moderationCaseQuery(
  filters: ModerationCaseFilters,
  cursor: number | null,
  direction: "older" | "newer",
): ModerationCaseQuery {
  return {
    ...(filters.targetId ? { targetId: filters.targetId } : {}),
    ...(filters.moderatorId ? { moderatorId: filters.moderatorId } : {}),
    ...(filters.type ? { type: filters.type } : {}),
    ...(filters.active !== "all" ? { active: filters.active } : {}),
    ...(filters.archived !== "exclude" ? { archived: filters.archived } : {}),
    ...(filters.from ? { from: filters.from } : {}),
    ...(filters.to ? { to: filters.to } : {}),
    ...(cursor !== null ? { cursor, dir: direction } : {}),
  };
}

export function caseListHref(
  filters: ModerationCaseFilters,
  cursor: number | null,
  direction: "older" | "newer",
): string {
  const params = new URLSearchParams();
  if (filters.targetId) params.set("targetId", filters.targetId);
  if (filters.moderatorId) params.set("moderatorId", filters.moderatorId);
  if (filters.type) params.set("type", filters.type);
  if (filters.active !== "all") params.set("active", filters.active);
  if (filters.archived !== "exclude") params.set("archived", filters.archived);
  if (filters.from) params.set("from", filters.from);
  if (filters.to) params.set("to", filters.to);
  if (cursor !== null) {
    params.set("cursor", String(cursor));
    params.set("dir", direction);
  }
  const query = params.toString();
  return query.length > 0 ? `?${query}` : "?";
}

const ErrorMessages: Record<string, string> = {
  invalid_actor: "Reload the page and sign in again.",
  guild_not_found:
    "Lumi is not in this server, so moderation data is unavailable.",
  not_a_member: "You are not a member of this server.",
  forbidden:
    "You need the moderation staff permit (mod.case or mod.manage) or an admin permit.",
  invalid_body: "The form was incomplete. Reload the page and retry.",
  invalid_date: "Enter dates as YYYY-MM-DD or an ISO timestamp.",
  invalid_range: "The start date must be before the end date.",
  invalid_target: "Enter a member of this server as the case target.",
  invalid_moderator: "Enter a member of this server as the moderator.",
  invalid_type: "Choose a case type from the list.",
  invalid_user: "Enter a member of this server.",
  invalid_case_number: "Case numbers are positive integers.",
  case_not_found: "That case does not exist in this server.",
  invalid_decision: "Choose uphold, reduce, or revoke.",
  invalid_reason: "Keep the decision reason at 512 characters or fewer.",
  internal_error: "The bot could not complete that action. Try again.",
};

export function moderationErrorMessage(error: string): string {
  return ErrorMessages[error] ?? `The bot rejected it: ${error}`;
}

function failureStatus(error: string): 400 | 403 | 404 {
  if (error === "forbidden") return 403;
  if (error === "case_not_found") return 404;
  return 400;
}

function failure(error: string): DomainResult {
  return {
    ok: false,
    status: failureStatus(error),
    error: moderationErrorMessage(error),
  };
}

export interface ModerationCaseListData {
  rows: ModerationCaseSummary[];
  total: number;
  hasOlder: boolean;
  hasNewer: boolean;
  error: string | null;
}

export async function loadModerationCaseList(
  guildId: string,
  actorId: string,
  filters: ModerationCaseFilters,
): Promise<ModerationCaseListData> {
  const result = await fetchModerationCases(
    guildId,
    actorId,
    moderationCaseQuery(filters, filters.cursor, filters.direction),
  );
  if (!result.ok) {
    return {
      rows: [],
      total: 0,
      hasOlder: false,
      hasNewer: false,
      error: moderationErrorMessage(result.error),
    };
  }
  return {
    rows: result.data.rows,
    total: result.data.total,
    hasOlder: result.data.hasOlder,
    hasNewer: result.data.hasNewer,
    error: null,
  };
}

export interface ModerationCaseDetailData {
  detail: ModerationCaseDetail | null;
  error: string | null;
}

export async function loadModerationCaseDetail(
  guildId: string,
  actorId: string,
  caseNumber: number,
): Promise<ModerationCaseDetailData> {
  const result = await fetchModerationCase(guildId, actorId, caseNumber);
  return result.ok
    ? { detail: result.data, error: null }
    : { detail: null, error: moderationErrorMessage(result.error) };
}

export interface ModerationAppealListData {
  rows: ModerationAppealState[];
  hasMore: boolean;
  nextCursor: string | null;
  status: "open" | "decided";
  error: string | null;
}

export interface ModerationAppealListInput {
  status: "open" | "decided";
  after: string | null;
}

export async function loadModerationAppeals(
  guildId: string,
  actorId: string,
  input: ModerationAppealListInput,
): Promise<ModerationAppealListData> {
  const result = await fetchModerationAppeals(guildId, actorId, {
    status: input.status,
    ...(input.after ? { after: input.after } : {}),
  });
  if (!result.ok) {
    return {
      rows: [],
      hasMore: false,
      nextCursor: null,
      status: input.status,
      error: moderationErrorMessage(result.error),
    };
  }
  return {
    rows: result.data.rows,
    hasMore: result.data.hasMore,
    nextCursor: result.data.nextCursor,
    status: result.data.status,
    error: null,
  };
}

export async function setModerationCaseArchived(
  guildId: string,
  userId: string,
  caseNumber: number,
  archived: boolean,
): Promise<DomainResult> {
  const result = await archiveModerationCase(
    guildId,
    userId,
    caseNumber,
    archived,
  );
  if (!result.ok) return failure(result.error);

  await recordAudit({
    guildId,
    userId,
    action: archived
      ? "dashboard.moderation.case.archive"
      : "dashboard.moderation.case.unarchive",
    targetId: String(caseNumber),
    targetType: "moderation_case",
    changes: { archived },
  });
  return {
    ok: true,
    success: result.data.changed
      ? archived
        ? `Case #${caseNumber} archived.`
        : `Case #${caseNumber} unarchived.`
      : archived
        ? `Case #${caseNumber} is already archived.`
        : `Case #${caseNumber} is not archived.`,
  };
}

export async function decideModerationAppealForGuild(
  guildId: string,
  userId: string,
  caseNumber: number,
  decision: AppealDecision,
  reason: string,
): Promise<DomainResult> {
  if (!(AppealDecisions as readonly string[]).includes(decision)) {
    return {
      ok: false,
      status: 400,
      error: "Choose uphold, reduce, or revoke.",
    };
  }
  const result = await decideModerationAppeal(
    guildId,
    userId,
    caseNumber,
    decision,
    reason.slice(0, 512),
  );
  if (!result.ok) return failure(result.error);

  await recordAudit({
    guildId,
    userId,
    action: "dashboard.moderation.appeal.decide",
    targetId: String(caseNumber),
    targetType: "moderation_appeal",
    changes: { decision, reason: reason.slice(0, 512) },
  });
  if (result.data.alreadyDecided) {
    return {
      ok: true,
      success: `The appeal for case #${caseNumber} was already decided.`,
    };
  }
  return {
    ok: true,
    success: `Appeal for case #${caseNumber} marked ${decision}${decision === "uphold" ? "." : `: ${result.data.detail}`}`,
  };
}

export interface ReconciliationData {
  report: ReconcileReport | null;
  error: string | null;
}

export async function loadModerationReconciliation(
  guildId: string,
  actorId: string,
): Promise<ReconciliationData> {
  const result = await fetchModerationReconciliation(guildId, actorId);
  return result.ok
    ? { report: result.data.report, error: null }
    : { report: null, error: moderationErrorMessage(result.error) };
}

export interface RestrictionsData {
  rows: ModerationRestrictionRow[];
  configured: ModerationRestrictionType[];
  hasMore: boolean;
  nextCursor: string | null;
  error: string | null;
}

export async function loadModerationRestrictions(
  guildId: string,
  actorId: string,
  userId: string,
  after: string | null,
): Promise<RestrictionsData> {
  const result = await fetchModerationRestrictions(guildId, actorId, {
    ...(userId ? { userId } : {}),
    ...(after ? { after } : {}),
  });
  if (!result.ok) {
    return {
      rows: [],
      configured: [],
      hasMore: false,
      nextCursor: null,
      error: moderationErrorMessage(result.error),
    };
  }
  return {
    rows: result.data.rows,
    configured: result.data.configured,
    hasMore: result.data.hasMore,
    nextCursor: result.data.nextCursor,
    error: null,
  };
}
