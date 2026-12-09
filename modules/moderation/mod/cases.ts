import type { ModuleServices } from "@lumi/module-kit";
import { type CardReply, cardCreateOptions } from "@lumi/ui";
import type { Client } from "discord.js";

export type ModerationCaseRow = NonNullable<
  Awaited<ReturnType<ModuleServices["db"]["moderation"]["findByNumber"]>>
>;

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonObject
  | JsonValue[];

export interface JsonObject {
  [key: string]: JsonValue;
}

export type ArchivedFilter = "exclude" | "include" | "only";

export interface CaseSearchFilters {
  readonly targetId: string;
  readonly moderatorId?: string | undefined;
  readonly type?: string | undefined;
  readonly active?: boolean | undefined;
  readonly from?: Date | undefined;
  readonly to?: Date | undefined;
  readonly archived: ArchivedFilter;
}

export interface CaseCounts {
  readonly total: number;
  readonly active: number;
  readonly closed: number;
  readonly archived: number;
}

export interface CasePage {
  readonly items: readonly ModerationCaseRow[];
  readonly page: number;
  readonly totalPages: number;
  readonly total: number;
}

export const CaseScanLimit = 1_000;
export const CasePageSize = 10;
const CaseScanPageSize = 200;
const ModlogConfigKey = "security";

export function caseTypeLabel(type: string | null | undefined): string {
  const value = (type ?? "case").toLowerCase().replaceAll("_", " ");
  return value.replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
}

export function normalizedCaseType(type: string | null | undefined): string {
  return (type ?? "").toUpperCase();
}

/**
 * Reads a case row's metadata as a plain JSON object without trusting its
 * stored shape. Prisma stores arbitrary JSON, so callers must narrow it.
 */
export function jsonObject(value: unknown): JsonObject {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  const out: JsonObject = {};
  for (const [key, entry] of Object.entries(value)) {
    const json = toJsonValue(entry);
    if (json !== undefined) out[key] = json;
  }
  return out;
}

function toJsonValue(value: unknown): JsonValue | undefined {
  if (value === null || typeof value === "string") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "boolean") return value;
  if (Array.isArray(value)) {
    return value
      .map(toJsonValue)
      .filter((entry): entry is JsonValue => entry !== undefined);
  }
  if (typeof value === "object") return jsonObject(value);
  return undefined;
}

export function isCaseArchived(
  row: Pick<ModerationCaseRow, "metadata">,
): boolean {
  return jsonObject(row.metadata).archived === true;
}

export function withCaseArchiveFlag(
  metadata: unknown,
  archived: boolean,
  actorId: string,
  now: Date = new Date(),
): JsonObject {
  const next = jsonObject(metadata);
  next.archived = archived;
  if (archived) {
    next.archivedAt = now.toISOString();
    next.archivedBy = actorId;
  } else {
    delete next.archivedAt;
    delete next.archivedBy;
  }
  return next;
}

/**
 * Loads a target's cases through the paginated repository method, capped at
 * `CaseScanLimit` rows. Moderation cases are immutable rows, so a bounded scan
 * is enough to filter and paginate them in memory.
 */
export async function loadTargetCases(
  services: ModuleServices,
  guildId: string,
  targetId: string,
): Promise<ModerationCaseRow[]> {
  const rows: ModerationCaseRow[] = [];
  for (let offset = 0; offset < CaseScanLimit; offset += CaseScanPageSize) {
    const page = await services.db.moderation.listForTarget(
      guildId,
      targetId,
      offset,
      CaseScanPageSize,
    );
    rows.push(...page);
    if (page.length < CaseScanPageSize) break;
  }
  return rows;
}

export function filterCases(
  rows: readonly ModerationCaseRow[],
  filters: CaseSearchFilters,
): ModerationCaseRow[] {
  const wantedType = filters.type ? normalizedCaseType(filters.type) : null;
  return rows.filter((row) => {
    if (row.targetId !== filters.targetId) return false;
    if (filters.moderatorId && row.moderatorId !== filters.moderatorId) {
      return false;
    }
    if (wantedType && normalizedCaseType(row.type) !== wantedType) return false;
    if (filters.active !== undefined && row.active !== filters.active) {
      return false;
    }

    const createdAt = new Date(row.createdAt).getTime();
    if (filters.from && createdAt < filters.from.getTime()) return false;
    if (filters.to && createdAt > filters.to.getTime()) return false;

    const archived = isCaseArchived(row);
    if (filters.archived === "exclude" && archived) return false;
    if (filters.archived === "only" && !archived) return false;
    return true;
  });
}

export function summarizeCases(
  rows: readonly ModerationCaseRow[],
): CaseCounts {
  let active = 0;
  let archived = 0;
  for (const row of rows) {
    if (row.active !== false) active++;
    if (isCaseArchived(row)) archived++;
  }
  return {
    total: rows.length,
    active,
    closed: rows.length - active,
    archived,
  };
}

export function paginateCases(
  rows: readonly ModerationCaseRow[],
  pageIndex: number,
  pageSize: number = CasePageSize,
): CasePage {
  const total = rows.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(1, Math.floor(pageIndex) + 1), totalPages);
  const start = (page - 1) * pageSize;
  return {
    items: rows.slice(start, start + pageSize),
    page,
    totalPages,
    total,
  };
}

export async function moderatorTags(
  client: Client,
  rows: readonly Pick<ModerationCaseRow, "moderatorId">[],
): Promise<Map<string, string>> {
  const ids = [...new Set(rows.map((row) => row.moderatorId))].slice(0, 10);
  const tags = new Map<string, string>();
  await Promise.all(
    ids.map(async (id) => {
      const user =
        client.users.cache.get(id) ??
        (await client.users.fetch(id).catch(() => null));
      tags.set(id, user?.tag ?? id);
    }),
  );
  return tags;
}

export function selectActiveWarnings(
  rows: readonly ModerationCaseRow[],
  userId: string,
): ModerationCaseRow[] {
  return rows.filter(
    (row) =>
      row.targetId === userId &&
      normalizedCaseType(row.type) === "WARN" &&
      row.active !== false &&
      !isCaseArchived(row),
  );
}

/**
 * Parses a slash-command date filter. A bare `YYYY-MM-DD` is anchored to UTC
 * start/end of day; any other value must parse as an ISO timestamp.
 */
export function parseDateBoundary(
  raw: string,
  endOfDay: boolean,
): Date | null {
  const value = raw.trim();
  if (!value) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const suffix = endOfDay ? "T23:59:59.999Z" : "T00:00:00.000Z";
    const date = new Date(`${value}${suffix}`);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function readChannelId(value: unknown): string | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const channelId = (value as { logChannelId?: unknown }).logChannelId;
  return typeof channelId === "string" && channelId.length > 0
    ? channelId
    : null;
}

/**
 * Posts a Components V2 card to the guild's core modlog channel. Returns false
 * when the channel is unset, unreadable, or the send failed.
 */
export async function sendModlogCard(
  services: ModuleServices,
  guildId: string,
  card: CardReply,
): Promise<boolean> {
  let section: unknown = null;
  try {
    section = await services.config.get(guildId, ModlogConfigKey);
  } catch {
    section = null;
  }
  const channelId = readChannelId(section);
  if (!channelId) return false;

  const channel = await services.client.channels
    .fetch(channelId)
    .catch(() => null);
  if (
    !channel?.isTextBased() ||
    channel.isDMBased() ||
    !("send" in channel) ||
    !("guildId" in channel) ||
    channel.guildId !== guildId
  ) {
    return false;
  }
  return channel
    .send(cardCreateOptions(card))
    .then(() => true)
    .catch(() => false);
}
