export interface InactivityTicket {
  id: string;
  guildId: string;
  status: string;
  lastActivityAt: Date | string;
}

function timeOf(value: Date | string): number {
  const date = value instanceof Date ? value : new Date(value);
  return date.getTime();
}

export type InactivityAction = "warn" | "close" | null;

export interface InactivityDecision {
  closeAfterMs: number;
  warningBeforeMs: number;
  /** The last message is staff's and the opener still has to answer. */
  awaitingUser: boolean;
  /** lastActivityAt (ms) that a warning was already sent for. */
  warnedForActivityAtMs?: number | null;
}

/**
 * Chooses the single automation step for one ticket. A staff message waiting on
 * the opener suppresses both the warning and the auto-close.
 */
export function decideInactivityAction(
  ticket: InactivityTicket,
  now: Date,
  decision: InactivityDecision,
): InactivityAction {
  if (ticket.status !== "open") return null;
  if (decision.awaitingUser) return null;
  if (
    !Number.isFinite(decision.closeAfterMs) ||
    decision.closeAfterMs <= 0
  ) {
    return null;
  }

  const lastActivity = timeOf(ticket.lastActivityAt);
  if (!Number.isFinite(lastActivity)) return null;

  const closeAt = lastActivity + decision.closeAfterMs;
  if (now.getTime() >= closeAt) return "close";

  const warningBeforeMs = Math.max(
    0,
    decision.warningBeforeMs ?? 0,
  );
  if (warningBeforeMs <= 0 || warningBeforeMs >= decision.closeAfterMs) {
    return null;
  }
  const warningAt = closeAt - warningBeforeMs;
  if (
    now.getTime() >= warningAt &&
    decision.warnedForActivityAtMs !== lastActivity
  ) {
    return "warn";
  }
  return null;
}
