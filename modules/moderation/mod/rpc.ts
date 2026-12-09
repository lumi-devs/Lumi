import type {
  ModuleRpcContext,
  ModuleRpcRoute,
  ModuleServices,
} from "@lumi/module-kit";
import {
  hasAdminAccess,
  hasPermitAccess,
  isBotOwner,
  type PermitActor,
  roleIdsFrom,
} from "@lumi/permits";
import type { Guild, GuildMember } from "discord.js";
import {
  AppealKeyPrefix,
  type AppealRecord,
  decideAppeal,
  parseAppealDecision,
  readAppeal,
} from "./appeals.js";
import {
  caseTypeLabel,
  isCaseArchived,
  type JsonValue,
  jsonObject,
  parseDateBoundary,
  withCaseArchiveFlag,
} from "./cases.js";
import {
  getModerationConfig,
  type ModerationConfig,
} from "./config.js";
import {
  ModerationModuleName,
  RestrictionStateKey,
} from "./constants.js";
import {
  readReconcileReport,
} from "./reconciliation.js";
import {
  activeRestrictions,
  normalizeRestrictionState,
  RestrictionDefinitions,
  type RestrictionRecord,
  type RestrictionState,
  readRestrictionState,
} from "./restrictions.js";

const PathPrefix = "/api/v1/guilds/:guildId/moderation";
const CaseListPageSize = 20;
const CaseListPageSizeMax = 50;
const AppealsPageSize = 20;
const AppealsPageSizeMax = 50;
const AppealsScanPageSize = 100;
const AppealsScanLimit = 500;
const RestrictionsPageSize = 50;
const RestrictionsPageSizeMax = 100;
const MaxTypeLength = 50;
const MaxReasonLength = 512;
const MetadataDepthLimit = 4;
const MetadataKeyLimit = 50;
const MetadataArrayLimit = 50;
const MetadataStringLimit = 500;

const SnowflakePattern = /^\d{16,22}$/;

interface Body {
  readonly [key: string]: unknown;
}

interface ModerationActor {
  readonly guild: Guild;
  readonly member: GuildMember;
  readonly userId: string;
  readonly admin: boolean;
}

type ActorResult =
  | { readonly ok: true; readonly actor: ModerationActor }
  | { readonly ok: false; readonly status: number; readonly error: string };

type CaseRow = NonNullable<
  Awaited<ReturnType<ModuleServices["db"]["moderation"]["findByNumber"]>>
>;

function isRecord(value: unknown): value is Body {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readBody(ctx: ModuleRpcContext): Promise<Body | null> {
  try {
    const body = await ctx.readJsonBody();
    return isRecord(body) ? body : null;
  } catch {
    return null;
  }
}

function boundedInt(
  value: unknown,
  min: number,
  max: number,
): number | undefined {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= min && parsed <= max
    ? parsed
    : undefined;
}

function optionalText(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length <= max ? trimmed : undefined;
}

function isSnowflake(value: unknown): value is string {
  return typeof value === "string" && SnowflakePattern.test(value);
}

function sanitizeJson(value: unknown, depth = 0): JsonValue {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "string") return value.slice(0, MetadataStringLimit);
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (depth >= MetadataDepthLimit) return null;
  if (Array.isArray(value)) {
    return value
      .slice(0, MetadataArrayLimit)
      .map((entry) => sanitizeJson(entry, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, JsonValue> = {};
    for (const [key, entry] of Object.entries(value).slice(0, MetadataKeyLimit)) {
      out[key.slice(0, MetadataKeyLimit)] = sanitizeJson(entry, depth + 1);
    }
    return out;
  }
  return null;
}

function actorPermitActor(actor: ModerationActor): PermitActor {
  return {
    guildId: actor.guild.id,
    userId: actor.userId,
    roleIds: roleIdsFrom(actor.member, actor.guild.id),
    guildOwnerId: actor.guild.ownerId,
  };
}

async function permitAllows(
  services: ModuleServices,
  actor: ModerationActor,
  node: string,
): Promise<boolean> {
  return hasPermitAccess(services, actorPermitActor(actor), node, {
    memberPermissions: actor.member.permissions,
  });
}

/**
 * Resolves a dashboard actor for moderation. Membership is always required;
 * bot owners and admin permits bypass the moderator gate. Reads need
 * `mod.case`, while decisions require `mod.manage`.
 */
async function resolveActor(
  services: ModuleServices,
  guildId: string,
  rawUserId: unknown,
): Promise<ActorResult> {
  if (!isSnowflake(rawUserId)) {
    return { ok: false, status: 400, error: "invalid_actor" };
  }
  const guild =
    services.client.guilds.cache.get(guildId) ??
    (await services.client.guilds.fetch(guildId).catch(() => null));
  if (!guild) {
    return { ok: false, status: 404, error: "guild_not_found" };
  }
  const member = await guild.members.fetch(rawUserId).catch(() => null);
  if (!member) {
    return { ok: false, status: 403, error: "not_a_member" };
  }
  if (isBotOwner(member.id)) {
    return { ok: true, actor: { guild, member, userId: member.id, admin: true } };
  }
  const admin = await hasAdminAccess(services, actorPermitActor({
    guild,
    member,
    userId: member.id,
    admin: false,
  }), { memberPermissions: member.permissions });
  return {
    ok: true,
    actor: { guild, member, userId: member.id, admin },
  };
}

async function authorizeQuery(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<ModerationActor | null> {
  const result = await resolveActor(
    services,
    ctx.params.guildId ?? "",
    ctx.url.searchParams.get("actorId"),
  );
  if (!result.ok) {
    ctx.finish(result.status, { error: result.error });
    return null;
  }
  return result.actor;
}

async function authorizeBody(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<{ body: Body; actor: ModerationActor } | null> {
  const body = await readBody(ctx);
  if (!body) {
    ctx.finish(400, { error: "invalid_body" });
    return null;
  }
  const result = await resolveActor(
    services,
    ctx.params.guildId ?? "",
    body.actorId,
  );
  if (!result.ok) {
    ctx.finish(result.status, { error: result.error });
    return null;
  }
  return { body, actor: result.actor };
}

async function requireStaff(
  ctx: ModuleRpcContext,
  services: ModuleServices,
  actor: ModerationActor,
  node: "mod.case" | "mod.manage",
): Promise<boolean> {
  if (actor.admin) return true;
  if (await permitAllows(services, actor, node)) return true;
  ctx.finish(403, { error: "forbidden" });
  return false;
}

function caseSummary(row: CaseRow) {
  return {
    id: row.id,
    caseNumber: row.caseNumber,
    type: row.type,
    typeLabel: caseTypeLabel(row.type),
    targetId: row.targetId,
    moderatorId: row.moderatorId,
    reason: row.reason,
    active: row.active,
    archived: isCaseArchived(row),
    channelId: row.channelId,
    messageId: row.messageId,
    duration: row.duration,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function caseLink(guildId: string, row: CaseRow) {
  if (!row.channelId) return null;
  return {
    channelId: row.channelId,
    messageId: row.messageId,
    url: row.messageId
      ? `https://discord.com/channels/${guildId}/${row.channelId}/${row.messageId}`
      : null,
  };
}

function appealPayload(record: AppealRecord | null) {
  if (!record) return null;
  return {
    caseId: record.caseId,
    caseNumber: record.caseNumber,
    status: record.status,
    userId: record.userId,
    threadId: record.threadId,
    reason: record.reason,
    createdAt: record.createdAt,
    decidedAt: record.decidedAt ?? null,
    decidedBy: record.decidedBy ?? null,
    decisionReason: record.decisionReason ?? null,
  };
}

interface CaseFilters {
  targetId?: string;
  moderatorId?: string;
  type?: string;
  active?: boolean;
  archived: "exclude" | "include" | "only";
  createdAfter?: Date;
  createdBefore?: Date;
}

function parseCaseFilters(url: URL): CaseFilters | string {
  const params = url.searchParams;
  const targetId = params.get("targetId");
  const moderatorId = params.get("moderatorId");
  const type = params.get("type");
  const activeParam = params.get("active");
  const archivedParam = params.get("archived");
  const fromRaw = params.get("from");
  const toRaw = params.get("to");

  const from = fromRaw ? parseDateBoundary(fromRaw, false) : null;
  const to = toRaw ? parseDateBoundary(toRaw, true) : null;
  if ((fromRaw && !from) || (toRaw && !to)) return "invalid_date";
  if (from && to && from.getTime() > to.getTime()) return "invalid_range";
  if (targetId && !isSnowflake(targetId)) return "invalid_target";
  if (moderatorId && !isSnowflake(moderatorId)) return "invalid_moderator";
  if (type && type.length > MaxTypeLength) return "invalid_type";

  return {
    ...(targetId ? { targetId } : {}),
    ...(moderatorId ? { moderatorId } : {}),
    ...(type ? { type } : {}),
    ...(activeParam === "active"
      ? { active: true }
      : activeParam === "closed"
        ? { active: false }
        : {}),
    archived:
      archivedParam === "only" || archivedParam === "include"
        ? archivedParam
        : "exclude",
    ...(from ? { createdAfter: from } : {}),
    ...(to ? { createdBefore: to } : {}),
  };
}

async function handleCases(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<void> {
  const actor = await authorizeQuery(ctx, services);
  if (!actor) return;
  if (!(await requireStaff(ctx, services, actor, "mod.case"))) return;

  const filters = parseCaseFilters(ctx.url);
  if (typeof filters === "string") {
    ctx.finish(400, { error: filters });
    return;
  }

  const cursorParam = ctx.url.searchParams.get("cursor");
  const cursor = cursorParam ? boundedInt(cursorParam, 1, 2_147_483_647) : undefined;
  const direction = ctx.url.searchParams.get("dir") === "newer" ? "newer" : "older";
  const limit =
    boundedInt(ctx.url.searchParams.get("limit"), 1, CaseListPageSizeMax) ??
    CaseListPageSize;

  const [page, total] = await Promise.all([
    services.db.moderation.listForGuild(actor.guild.id, filters, {
      ...(cursor !== undefined ? { cursor } : {}),
      direction,
      limit,
    }),
    services.db.moderation.countForGuild(actor.guild.id, filters),
  ]);

  ctx.finish(200, {
    rows: page.rows.map(caseSummary),
    total,
    limit,
    direction,
    hasOlder: direction === "older" ? page.hasMore : true,
    hasNewer: direction === "newer" ? page.hasMore : cursor !== undefined,
  });
}

async function handleCaseDetail(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<void> {
  const actor = await authorizeQuery(ctx, services);
  if (!actor) return;
  if (!(await requireStaff(ctx, services, actor, "mod.case"))) return;

  const caseNumber = Number.parseInt(ctx.params.caseNumber ?? "", 10);
  if (!Number.isInteger(caseNumber) || caseNumber < 1) {
    ctx.finish(400, { error: "invalid_case_number" });
    return;
  }
  const row = await services.db.moderation.findByNumber(
    actor.guild.id,
    caseNumber,
  );
  if (!row) {
    ctx.finish(404, { error: "case_not_found" });
    return;
  }
  const [appeal, config] = await Promise.all([
    readAppeal(services, actor.guild.id, row.id),
    getModerationConfig(services, actor.guild.id).catch(() => null),
  ]);

  ctx.finish(200, {
    case: {
      ...caseSummary(row),
      metadata: sanitizeJson(jsonObject(row.metadata)),
    },
    link: caseLink(actor.guild.id, row),
    appeal: appealPayload(appeal),
    appealsConfigured: Boolean(config?.appealChannelId),
  });
}

async function handleArchive(
  ctx: ModuleRpcContext,
  services: ModuleServices,
  archived: boolean,
): Promise<void> {
  const input = await authorizeBody(ctx, services);
  if (!input) return;
  const { actor } = input;
  if (!(await requireStaff(ctx, services, actor, "mod.case"))) return;

  const caseNumber = Number.parseInt(ctx.params.caseNumber ?? "", 10);
  if (!Number.isInteger(caseNumber) || caseNumber < 1) {
    ctx.finish(400, { error: "invalid_case_number" });
    return;
  }
  const row = await services.db.moderation.findByNumber(
    actor.guild.id,
    caseNumber,
  );
  if (!row) {
    ctx.finish(404, { error: "case_not_found" });
    return;
  }
  if (isCaseArchived(row) === archived) {
    ctx.finish(200, { archived, changed: false });
    return;
  }

  const updated = await services.db.moderation.amend(actor.guild.id, caseNumber, {
    metadata: withCaseArchiveFlag(row.metadata, archived, actor.userId),
  });
  if (!updated) {
    ctx.finish(404, { error: "case_not_found" });
    return;
  }
  ctx.finish(200, { archived, changed: true });
}

function appealMatchesStatus(
  status: "open" | "decided" | "all",
  record: AppealRecord,
): boolean {
  if (status === "all") return true;
  return status === "open"
    ? record.status === "open"
    : record.status !== "open";
}

async function scanAppeals(
  services: ModuleServices,
  guildId: string,
  status: "open" | "decided" | "all",
  after: string | null,
  limit: number,
): Promise<{ rows: AppealRecord[]; hasMore: boolean; nextCursor: string | null }> {
  const store = services.data.guild(guildId);
  const rows: AppealRecord[] = [];
  let cursor = after;
  let scanned = 0;
  let hasMore = false;

  while (rows.length < limit && scanned < AppealsScanLimit) {
    const page = await store.list<AppealRecord>({
      prefix: AppealKeyPrefix,
      limit: AppealsScanPageSize,
      ...(cursor !== null ? { after: cursor } : {}),
    });
    if (page.rows.length === 0) break;
    for (const entry of page.rows) {
      cursor = entry.id;
      scanned += 1;
      if (appealMatchesStatus(status, entry.value)) rows.push(entry.value);
      if (rows.length >= limit) break;
    }
    hasMore = page.hasMore;
    if (!page.hasMore) break;
  }

  return {
    rows,
    hasMore,
    nextCursor: hasMore ? cursor : null,
  };
}

async function handleAppeals(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<void> {
  const actor = await authorizeQuery(ctx, services);
  if (!actor) return;
  if (!(await requireStaff(ctx, services, actor, "mod.case"))) return;

  const statusParam = ctx.url.searchParams.get("status");
  const status =
    statusParam === "open" || statusParam === "decided"
      ? statusParam
      : "open";
  const after = ctx.url.searchParams.get("after");
  const limit =
    boundedInt(ctx.url.searchParams.get("limit"), 1, AppealsPageSizeMax) ??
    AppealsPageSize;

  const page = await scanAppeals(
    services,
    actor.guild.id,
    status,
    after,
    limit,
  );
  ctx.finish(200, {
    rows: page.rows.map(appealPayload),
    hasMore: page.hasMore,
    nextCursor: page.nextCursor,
    status,
    limit,
  });
}

async function handleAppealDecision(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<void> {
  const input = await authorizeBody(ctx, services);
  if (!input) return;
  const { body, actor } = input;
  if (!(await requireStaff(ctx, services, actor, "mod.manage"))) return;

  const caseNumber = Number.parseInt(ctx.params.caseNumber ?? "", 10);
  if (!Number.isInteger(caseNumber) || caseNumber < 1) {
    ctx.finish(400, { error: "invalid_case_number" });
    return;
  }
  const decision = parseAppealDecision(
    typeof body.decision === "string" ? body.decision : undefined,
  );
  if (!decision) {
    ctx.finish(400, { error: "invalid_decision" });
    return;
  }
  const rawReason = optionalText(body.reason, MaxReasonLength);
  if (rawReason === undefined) {
    ctx.finish(400, { error: "invalid_reason" });
    return;
  }

  try {
    const result = await decideAppeal({
      services,
      guild: actor.guild,
      caseNumber,
      decision,
      moderator: actor.member,
      reason: rawReason,
    });
    if (!result.ok) {
      ctx.finish(
        result.title === "Case not found" ? 404 : 400,
        { error: result.message },
      );
      return;
    }
    ctx.finish(200, {
      record: appealPayload(result.record),
      detail: result.detail,
      alreadyDecided: result.alreadyDecided,
    });
  } catch {
    ctx.finish(500, { error: "internal_error" });
  }
}

async function handleReconciliationLatest(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<void> {
  const actor = await authorizeQuery(ctx, services);
  if (!actor) return;
  if (!(await requireStaff(ctx, services, actor, "mod.case"))) return;

  const report = await readReconcileReport(services, actor.guild.id);
  ctx.finish(200, { report });
}

function restrictionPayload(userId: string, record: RestrictionRecord) {
  return {
    userId,
    type: record.type,
    caseNumber: record.caseNumber,
    expiresAt: record.expiresAt,
    appliedAt: record.appliedAt,
    moderatorId: record.moderatorId,
    reason: record.reason,
    roleIds: record.roleIds,
  };
}

function configuredRestrictions(config: ModerationConfig | null) {
  return RestrictionDefinitions.map((definition) => ({
    type: definition.type,
    label: definition.label,
    description: definition.description,
    roleIds: config?.restrictionRoles[definition.type] ?? [],
  }));
}

async function handleRestrictions(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<void> {
  const actor = await authorizeQuery(ctx, services);
  if (!actor) return;
  if (!(await requireStaff(ctx, services, actor, "mod.case"))) return;

  const userId = ctx.url.searchParams.get("userId");
  const config = await getModerationConfig(services, actor.guild.id).catch(
    () => null,
  );
  const configured = configuredRestrictions(config);

  if (userId !== null && userId !== "") {
    if (!isSnowflake(userId)) {
      ctx.finish(400, { error: "invalid_user" });
      return;
    }
    const state = await readRestrictionState(
      services,
      actor.guild.id,
      userId,
    );
    ctx.finish(200, {
      rows: activeRestrictions(state).map((record) =>
        restrictionPayload(userId, record),
      ),
      hasMore: false,
      nextCursor: null,
      configured,
    });
    return;
  }

  const after = ctx.url.searchParams.get("after");
  const limit =
    boundedInt(
      ctx.url.searchParams.get("limit"),
      1,
      RestrictionsPageSizeMax,
    ) ?? RestrictionsPageSize;

  const rows: ReturnType<typeof restrictionPayload>[] = [];
  let cursor = after;
  let hasMore = false;
  while (rows.length < limit) {
    const page = await services.db.moduleData.list<RestrictionState>({
      scope: "guild",
      guildId: actor.guild.id,
      moduleName: ModerationModuleName,
      key: RestrictionStateKey,
      limit: RestrictionsPageSizeMax,
      ...(cursor !== null ? { after: { id: cursor } } : {}),
    });
    if (page.rows.length === 0) break;
    for (const entry of page.rows) {
      cursor = entry.id;
      const state = normalizeRestrictionState(entry.value);
      for (const record of activeRestrictions(state)) {
        rows.push(restrictionPayload(entry.targetId, record));
        if (rows.length >= limit) break;
      }
      if (rows.length >= limit) break;
    }
    hasMore = page.hasMore;
    if (!page.hasMore) break;
  }

  ctx.finish(200, {
    rows,
    hasMore,
    nextCursor: hasMore ? cursor : null,
    configured,
  });
}

export const moderationRpcRoutes: readonly ModuleRpcRoute[] = [
  { path: `${PathPrefix}/cases`, method: "GET", handler: handleCases },
  {
    path: `${PathPrefix}/cases/:caseNumber`,
    method: "GET",
    handler: handleCaseDetail,
  },
  {
    path: `${PathPrefix}/cases/:caseNumber/archive`,
    method: "POST",
    handler: (ctx, services) => handleArchive(ctx, services, true),
  },
  {
    path: `${PathPrefix}/cases/:caseNumber/unarchive`,
    method: "POST",
    handler: (ctx, services) => handleArchive(ctx, services, false),
  },
  { path: `${PathPrefix}/appeals`, method: "GET", handler: handleAppeals },
  {
    path: `${PathPrefix}/appeals/:caseNumber/decision`,
    method: "POST",
    handler: handleAppealDecision,
  },
  {
    path: `${PathPrefix}/reconciliation/latest`,
    method: "GET",
    handler: handleReconciliationLatest,
  },
  {
    path: `${PathPrefix}/restrictions`,
    method: "GET",
    handler: handleRestrictions,
  },
];
