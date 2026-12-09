import type { ModuleServices } from "@lumi/module-kit";
import { type CaseRecordResult, recordCase } from "./helpers.js";

export const TimeoutExpirySweepLimit = 200;

export interface TimeoutCaseOptions {
  readonly guildId: string;
  readonly targetId: string;
  readonly moderatorId: string;
  readonly reason: string;
  readonly durationMinutes: number;
  readonly channelId?: string;
  readonly messageId?: string;
  readonly metadata?: Record<string, unknown>;
}

/**
 * Creates a timeout case after a successful Discord timeout, closing the
 * target's previous active timeout case first so a renewal cannot leave a
 * stale case behind.
 */
export async function recordTimeoutCase(
  services: ModuleServices,
  options: TimeoutCaseOptions,
): Promise<CaseRecordResult> {
  const previous = await services.db.moderation
    .findActive(options.guildId, "timeout", options.targetId)
    .catch(() => null);
  if (previous) {
    await services.modlog
      ?.closeCase({
        guildId: options.guildId,
        caseId: previous.id,
        reason: "Replaced by a new timeout",
      })
      .catch(() => undefined);
  }

  return recordCase(services, {
    guildId: options.guildId,
    action: "timeout",
    targetId: options.targetId,
    moderatorId: options.moderatorId,
    reason: options.reason,
    ...(options.channelId ? { channelId: options.channelId } : {}),
    ...(options.messageId ? { messageId: options.messageId } : {}),
    durationMs: options.durationMinutes * 60_000,
    expiresAt: new Date(Date.now() + options.durationMinutes * 60_000),
    ...(options.metadata ? { metadata: options.metadata } : {}),
  });
}

/**
 * Closes timeout cases whose expiry passed, one call per case so every closure
 * is posted to the guild's modlog. `expiresBefore` makes the close a no-op if a
 * case was extended after it was listed.
 */
export async function closeExpiredTimeoutCases(
  services: ModuleServices,
  now: Date = new Date(),
): Promise<number> {
  const modlog = services.modlog;
  if (!modlog) return 0;

  let afterId: string | undefined;
  let closed = 0;
  for (;;) {
    const expired = await modlog.listExpiredCases({
      action: "timeout",
      before: now,
      limit: TimeoutExpirySweepLimit,
      ...(afterId ? { afterId } : {}),
    });
    if (expired.length === 0) break;

    for (const record of expired) {
      const result = await modlog.closeCase({
        guildId: record.guildId,
        caseId: record.id,
        reason: "Timeout expired",
        expiresBefore: now,
      });
      if (result) closed++;
    }

    if (expired.length < TimeoutExpirySweepLimit) break;
    afterId = expired.at(-1)?.id;
    if (!afterId) break;
  }

  return closed;
}
