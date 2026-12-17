import type { ModuleServices } from "@lumi/module-kit";
import { normalizeQuestions, type TicketQuestion } from "./config.js";
import { TicketChannelCachePrefix } from "./constants.js";
import { escapeHtml } from "./html.js";

export interface TicketCategoryRecord {
  id: string;
  guildId: string;
  name: string;
  emoji: string | null;
  description: string | null;
  staffRoleIds: string[];
  pingRoleIds: string[];
  requiredRoleIds: string[];
  questions: unknown;
  namingTemplate: string;
  defaultPriority: string;
  openingMessage: string | null;
  cooldownSeconds: number;
  memberLimit: number;
  totalLimit: number;
  claimingEnabled: boolean;
  feedbackEnabled: boolean;
  position: number;
  enabled: boolean;
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface TicketRecord {
  id: string;
  guildId: string;
  categoryId: string | null;
  category?: TicketCategoryRecord | null;
  channelId: string;
  userId: string;
  status: string;
  claimedBy: string | null;
  claimedAt: Date | string | null;
  firstResponseAt: Date | string | null;
  firstResponseBy: string | null;
  priority: string;
  subject: string | null;
  closeReason: string | null;
  closedBy: string | null;
  closedAt: Date | string | null;
  transcriptUrl: string | null;
  feedback: number | null;
  feedbackComment: string | null;
  lastActivityAt: Date | string;
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface TicketPanelRecord {
  id: string;
  guildId: string;
  channelId: string;
  messageId: string | null;
  title: string;
  description: string | null;
  categoryIds: string[];
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface TicketMessageRecord {
  id: string;
  ticketId: string;
  messageId: string | null;
  authorId: string;
  authorName: string;
  content: string;
  attachments: unknown;
  createdAt: Date | string;
}

export interface TicketNoteRecord {
  id: string;
  ticketId: string;
  authorId: string;
  content: string;
  createdAt: Date | string;
}

export interface AttachmentMetadata {
  name: string;
  url: string;
  size: number;
  contentType: string | null;
}

export function attachmentMetadata(attachments: unknown): AttachmentMetadata[] {
  const collection = attachments as {
    values?: () => Iterable<{
      name?: string;
      url?: string;
      size?: number;
      contentType?: string | null;
    }>;
  };
  const values =
    typeof collection?.values === "function" ? [...collection.values()] : [];
  return values
    .filter((entry) => typeof entry?.url === "string" && entry.url.length > 0)
    .map((entry) => ({
      name: entry.name ?? "attachment",
      url: entry.url ?? "",
      size: typeof entry.size === "number" ? entry.size : 0,
      contentType: entry.contentType ?? null,
    }));
}

const ChannelCachePrefix = TicketChannelCachePrefix;
const ChannelL1TtlMs = 5_000;
const ChannelPositiveTtlMs = 60_000;
const ChannelNegativeTtlMs = 30_000;
const ChannelMaxEntries = 5_000;
const NullSentinel = "__null__";

interface ChannelL1Entry {
  readonly value: TicketRecord | null;
  readonly expiresAtMs: number;
}

const channelL1 = new Map<string, ChannelL1Entry>();
const channelInflight = new Map<string, Promise<TicketRecord | null>>();

function getChannelL1(channelId: string): ChannelL1Entry | undefined {
  const entry = channelL1.get(channelId);
  if (!entry) return undefined;
  if (entry.expiresAtMs <= Date.now()) {
    channelL1.delete(channelId);
    return undefined;
  }
  return entry;
}

function setChannelL1(
  channelId: string,
  value: TicketRecord | null,
  ttlMs: number,
): void {
  if (channelL1.size >= ChannelMaxEntries && !channelL1.has(channelId)) {
    const oldestKey = channelL1.keys().next().value;
    if (oldestKey !== undefined) channelL1.delete(oldestKey);
  }
  channelL1.delete(channelId);
  channelL1.set(channelId, { value, expiresAtMs: Date.now() + ttlMs });
}

/**
 * Invalidates both L1 and L2 cached ticket lookups for a thread channel.
 */
export async function invalidateTicketChannelCache(
  services: ModuleServices,
  channelId: string,
): Promise<void> {
  channelL1.delete(channelId);
  const cache = services.db?.cache;
  if (cache?.distributed) {
    await cache.del(`${ChannelCachePrefix}${channelId}`).catch((error) => {
      services.observability?.logger?.warn?.(
        "[tickets] channel cache delete failed",
        { channelId, error },
      );
    });
  }
}

/**
 * Clears the process-local L1 channel-to-ticket cache on module unload.
 */
export function clearTicketChannelCache(): void {
  channelL1.clear();
  channelInflight.clear();
}

/**
 * Looks up a ticket by Discord channel/thread ID using a bounded L1+L2 cache
 * with negative caching and singleflight request coalescing.
 */
export async function findTicketByChannel(
  services: ModuleServices,
  channelId: string,
): Promise<TicketRecord | null> {
  const hit = getChannelL1(channelId);
  if (hit !== undefined) return hit.value;

  const existingFlight = channelInflight.get(channelId);
  if (existingFlight) return existingFlight;

  const cache = services.db?.cache;
  const redisKey = `${ChannelCachePrefix}${channelId}`;

  const flight = (async (): Promise<TicketRecord | null> => {
    if (cache?.distributed) {
      try {
        const raw = await cache.getString(redisKey);
        if (raw === NullSentinel) {
          setChannelL1(channelId, null, ChannelL1TtlMs);
          return null;
        }
        if (raw !== null) {
          const parsed = JSON.parse(raw) as TicketRecord;
          setChannelL1(channelId, parsed, ChannelL1TtlMs);
          return parsed;
        }
      } catch (error) {
        services.observability?.logger?.warn?.(
          "[tickets] channel cache read failed",
          { channelId, error },
        );
      }
    }

    try {
      const record = (await services.db.tickets.findTicketByChannel(
        channelId,
      )) as TicketRecord | null;
      const l2Ttl =
        record !== null ? ChannelPositiveTtlMs : ChannelNegativeTtlMs;
      setChannelL1(channelId, record, ChannelL1TtlMs);
      if (cache?.distributed) {
        if (record !== null) {
          await cache.set(redisKey, record, l2Ttl).catch((error) => {
            services.observability?.logger?.warn?.(
              "[tickets] channel cache write failed",
              { channelId, error },
            );
          });
        } else {
          await cache
            .setString(redisKey, NullSentinel, l2Ttl)
            .catch((error) => {
              services.observability?.logger?.warn?.(
                "[tickets] channel cache negative write failed",
                { channelId, error },
              );
            });
        }
      }
      return record;
    } catch (error) {
      services.observability?.logger?.warn?.(
        "[tickets] channel ticket lookup failed",
        { channelId, error },
      );
      return null;
    }
  })();

  channelInflight.set(channelId, flight);
  try {
    return await flight;
  } finally {
    if (channelInflight.get(channelId) === flight) {
      channelInflight.delete(channelId);
    }
  }
}

export async function findTicketById(
  services: ModuleServices,
  ticketId: string,
): Promise<TicketRecord | null> {
  try {
    return (await services.db.tickets.findTicketById(
      ticketId,
    )) as TicketRecord | null;
  } catch {
    return null;
  }
}

export async function findPanel(
  services: ModuleServices,
  panelId: string,
): Promise<TicketPanelRecord | null> {
  try {
    return (await services.db.tickets.findPanel(
      panelId,
    )) as TicketPanelRecord | null;
  } catch {
    return null;
  }
}

export async function findCategory(
  services: ModuleServices,
  guildId: string,
  categoryId: string,
): Promise<TicketCategoryRecord | null> {
  try {
    return (await services.db.tickets.findCategory(
      guildId,
      categoryId,
    )) as TicketCategoryRecord | null;
  } catch {
    return null;
  }
}

export async function listCategories(
  services: ModuleServices,
  guildId: string,
  options: { enabledOnly?: boolean; ids?: readonly string[] } = {},
): Promise<TicketCategoryRecord[]> {
  try {
    const rows = (await services.db.tickets.listCategories(
      guildId,
      options,
    )) as TicketCategoryRecord[];
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

export async function countOpenTickets(
  services: ModuleServices,
  guildId: string,
  userId: string,
): Promise<number> {
  try {
    return await services.db.tickets.countOpenTickets(guildId, userId);
  } catch {
    return 0;
  }
}

export async function countOpenTicketsForCategory(
  services: ModuleServices,
  guildId: string,
  userId: string,
  categoryId: string,
): Promise<number> {
  try {
    return await services.db.tickets.countOpenTicketsForCategory(
      guildId,
      userId,
      categoryId,
    );
  } catch {
    return 0;
  }
}

export async function countOpenTicketsInCategory(
  services: ModuleServices,
  guildId: string,
  categoryId: string,
): Promise<number> {
  try {
    return await services.db.tickets.countOpenTicketsInCategory(
      guildId,
      categoryId,
    );
  } catch {
    return 0;
  }
}

export async function findLatestTicketForUserCategory(
  services: ModuleServices,
  guildId: string,
  userId: string,
  categoryId: string,
): Promise<{ id: string; createdAt: Date | string } | null> {
  try {
    return (await services.db.tickets.findLatestTicketForUserCategory(
      guildId,
      userId,
      categoryId,
    )) as { id: string; createdAt: Date | string } | null;
  } catch {
    return null;
  }
}

export async function countGuildTickets(
  services: ModuleServices,
  guildId: string,
): Promise<number> {
  try {
    return await services.db.tickets.countGuildTickets(guildId);
  } catch {
    return 0;
  }
}

export async function isBlacklisted(
  services: ModuleServices,
  guildId: string,
  userId: string,
): Promise<boolean> {
  try {
    return await services.db.tickets.isBlacklisted(guildId, userId);
  } catch {
    return false;
  }
}

export async function listTicketMessages(
  services: ModuleServices,
  ticketId: string,
): Promise<TicketMessageRecord[]> {
  try {
    const rows = (await services.db.tickets.listMessages(
      ticketId,
    )) as TicketMessageRecord[];
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

export async function listTicketNotes(
  services: ModuleServices,
  ticketId: string,
): Promise<TicketNoteRecord[]> {
  try {
    const rows = (await services.db.tickets.listNotes(
      ticketId,
    )) as TicketNoteRecord[];
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

export interface ArchivedMessageInput {
  id: string;
  content: string;
  author: { id: string; username: string; globalName?: string | null };
  member?: { displayName?: string | null } | null;
  createdAt?: Date | string;
  attachments?: unknown;
}

/**
 * Archives a batch of Discord messages for one ticket in a single write. Empty
 * messages (no text and no attachments) are skipped; already-archived ids are
 * filtered by the database helper.
 */
export async function archiveMessages(
  services: ModuleServices,
  ticketId: string,
  messages: readonly ArchivedMessageInput[],
): Promise<number> {
  const rows = messages.flatMap((message) => {
    const attachments = attachmentMetadata(message.attachments);
    if (!message.content.trim() && attachments.length === 0) return [];
    return [
      {
        ticketId,
        messageId: message.id,
        authorId: message.author.id,
        authorName:
          message.member?.displayName ??
          message.author.globalName ??
          message.author.username,
        content: escapeHtml(message.content),
        attachments,
        ...(message.createdAt ? { createdAt: new Date(message.createdAt) } : {}),
      },
    ];
  });
  if (rows.length === 0) return 0;
  try {
    return await services.db.tickets.createMessages(rows);
  } catch {
    return 0;
  }
}

export async function archiveMessage(
  services: ModuleServices,
  ticketId: string,
  message: ArchivedMessageInput,
): Promise<boolean> {
  return (await archiveMessages(services, ticketId, [message])) > 0;
}

export function questionsOf(category: TicketCategoryRecord): TicketQuestion[] {
  return normalizeQuestions(category.questions);
}
