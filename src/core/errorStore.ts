import { createHash } from "node:crypto";
import { errorMessage } from "@lumi/module-kit";
import { logger } from "@lumi/observability";
import type { Redis } from "ioredis";

const IndexKey = "lumi:errors:index";
const RecordKeyPrefix = "lumi:errors:record:";
const AlertKeyPrefix = "lumi:errors:alert:";
const DefaultMaxRecords = 200;
const RecordTtlSeconds = 7 * 24 * 60 * 60;
const DefaultAlertCooldownMs = 15 * 60 * 1_000;
const WebhookTimeoutMs = 5_000;
const MaxMessageLength = 1_000;
const MaxStackLength = 8_000;

export interface ErrorRecord {
  /** Stable fingerprint; also the trace id shown by owner commands. */
  id: string;
  fingerprint: string;
  /** Last-seen timestamp; kept as `at` for existing consumers. */
  at: string;
  firstSeen: string;
  lastSeen: string;
  count: number;
  source: string;
  message: string;
  stack?: string;
  guildId?: string;
  userId?: string;
  command?: string;
}

export type ErrorInput = Omit<
  ErrorRecord,
  "id" | "fingerprint" | "at" | "firstSeen" | "lastSeen" | "count" | "message" | "stack"
> & {
  error: unknown;
};

export interface ErrorStoreOptions {
  /** Optional single webhook for first-seen fingerprints. */
  webhookUrl?: string;
  /** Per-fingerprint alert cooldown. */
  alertCooldownMs?: number;
  /** Maximum fingerprints kept in the recent index. */
  maxRecords?: number;
  fetch?: typeof fetch;
}

export interface ErrorStore {
  record(input: ErrorInput): Promise<ErrorRecord>;
  recent(limit?: number): Promise<ErrorRecord[]>;
  get(id: string): Promise<ErrorRecord | null>;
}

function normalizeMessage(message: string): string {
  return message
    .replace(
      /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
      "<uuid>",
    )
    .replace(/\b\d{15,20}\b/g, "<id>")
    .replace(/\b0x[0-9a-f]+\b/gi, "<hex>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MaxMessageLength);
}

function topFrame(stack: string | undefined): string {
  if (!stack) return "";
  for (const line of stack.split("\n").slice(1)) {
    const frame = line.trim();
    if (!frame.startsWith("at ")) continue;
    return frame
      .replace(/:\d+:\d+\)?$/u, ")")
      .replace(/:\d+\)?$/u, ")")
      .slice(0, 300);
  }
  return "";
}

export function fingerprintError(error: unknown): string {
  const name = error instanceof Error ? error.name : typeof error;
  const message = normalizeMessage(errorMessage(error));
  const stack = error instanceof Error ? error.stack : undefined;
  return createHash("sha256")
    .update(`${name}\n${message}\n${topFrame(stack)}`)
    .digest("hex")
    .slice(0, 32);
}

function toRecord(raw: Record<string, string>): ErrorRecord | null {
  const id = raw.id;
  if (!id) return null;
  const lastSeen = raw.lastSeen ?? new Date(0).toISOString();
  return {
    id,
    fingerprint: id,
    at: lastSeen,
    firstSeen: raw.firstSeen ?? lastSeen,
    lastSeen,
    count: Number(raw.count) || 1,
    source: raw.source ?? "",
    message: raw.message ?? "",
    ...(raw.stack ? { stack: raw.stack } : {}),
    ...(raw.guildId ? { guildId: raw.guildId } : {}),
    ...(raw.userId ? { userId: raw.userId } : {}),
    ...(raw.command ? { command: raw.command } : {}),
  };
}

export function createErrorStore(
  redis: Redis,
  options: ErrorStoreOptions = {},
): ErrorStore {
  const webhookUrl =
    options.webhookUrl ??
    process.env.ERROR_WEBHOOK_URL ??
    process.env.LUMI_ERROR_WEBHOOK_URL;
  const alertCooldownMs =
    options.alertCooldownMs ?? DefaultAlertCooldownMs;
  const maxRecords = Math.max(1, Math.trunc(options.maxRecords ?? DefaultMaxRecords));
  const fetchImpl = options.fetch ?? fetch;

  async function alert(record: ErrorRecord): Promise<void> {
    if (!webhookUrl) return;
    let acquired: string | null;
    try {
      acquired = await redis.set(
        `${AlertKeyPrefix}${record.fingerprint}`,
        "1",
        "PX",
        alertCooldownMs,
        "NX",
      );
    } catch (error) {
      logger.warn("Error alert cooldown check failed", { error });
      return;
    }
    if (acquired !== "OK") return;

    const lines = [
      `**${record.source}** — ${record.message}`,
      `Count: ${record.count} · First: ${record.firstSeen} · Last: ${record.lastSeen}`,
      `Trace: ${record.id}`,
      ...(record.guildId ? [`Guild: ${record.guildId}`] : []),
      ...(record.userId ? [`User: ${record.userId}`] : []),
      ...(record.command ? [`Command: ${record.command}`] : []),
    ];
    try {
      const response = await fetchImpl(webhookUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: lines.join("\n") }),
        signal: AbortSignal.timeout(WebhookTimeoutMs),
      });
      if (!response.ok) {
        logger.warn("Error alert webhook rejected the payload", {
          status: response.status,
        });
      }
    } catch (error) {
      logger.warn("Error alert webhook failed", { error });
    }
  }

  return {
    async record(input): Promise<ErrorRecord> {
      const error = input.error;
      const fingerprint = fingerprintError(error);
      const recordKey = `${RecordKeyPrefix}${fingerprint}`;
      const now = new Date().toISOString();
      const stack =
        error instanceof Error
          ? error.stack?.slice(0, MaxStackLength)
          : undefined;

      const multi = redis.multi();
      multi.hsetnx(recordKey, "firstSeen", now);
      multi.hincrby(recordKey, "count", 1);
      const fields: Record<string, string> = {
        id: fingerprint,
        lastSeen: now,
        source: input.source,
        message: normalizeMessage(errorMessage(error)),
      };
      if (stack) fields.stack = stack;
      if (input.guildId) fields.guildId = input.guildId;
      if (input.userId) fields.userId = input.userId;
      if (input.command) fields.command = input.command;
      for (const [field, value] of Object.entries(fields)) {
        multi.hset(recordKey, field, value);
      }
      multi.expire(recordKey, RecordTtlSeconds);
      multi.zadd(IndexKey, Date.now(), fingerprint);
      multi.zremrangebyrank(IndexKey, 0, -(maxRecords + 1));
      await multi.exec();

      const raw = await redis.hgetall(recordKey);
      const record = toRecord(raw);
      if (!record) {
        throw new Error("Failed to read back the recorded error.");
      }
      void alert(record);
      return record;
    },

    async recent(limit = 10): Promise<ErrorRecord[]> {
      const count = Number.isFinite(limit)
        ? Math.max(1, Math.min(maxRecords, Math.trunc(limit)))
        : 10;
      const ids = await redis.zrevrange(IndexKey, 0, count - 1);
      if (ids.length === 0) return [];
      const rows = await Promise.all(
        ids.map((id) => redis.hgetall(`${RecordKeyPrefix}${id}`)),
      );
      return rows.flatMap((row) => {
        const record = toRecord(row);
        return record ? [record] : [];
      });
    },

    async get(id): Promise<ErrorRecord | null> {
      const raw = await redis.hgetall(`${RecordKeyPrefix}${id}`);
      return toRecord(raw);
    },
  };
}
