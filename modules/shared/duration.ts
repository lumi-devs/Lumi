export const DurationUnitMs: Readonly<Record<string, number>> = {
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
};

const SingleDurationShape = /^\s*(\d+(?:\.\d+)?)\s*([smhdw])\s*$/i;
const CombinedDurationShape = /^(\d+(?:\.\d+)?\s*[smhdw]\s*)+$/i;
const DurationToken = /(\d+(?:\.\d+)?)\s*([smhdw])/gi;

/**
 * Error thrown by {@link parseDurationStrict} when a duration string is invalid
 * or exceeds an optional maximum.
 */
export class DurationParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DurationParseError";
  }
}

/**
 * Parses a single duration token (e.g. `"30s"`, `"1.5h"`, `"7d"`) into
 * milliseconds, returning `null` for invalid or non-positive inputs.
 */
export function parseDuration(input: string | null | undefined): number | null {
  if (typeof input !== "string") return null;
  const match = SingleDurationShape.exec(input);
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = (match[2] ?? "").toLowerCase();
  const multiplier = DurationUnitMs[unit];
  if (!Number.isFinite(amount) || amount <= 0 || multiplier === undefined) {
    return null;
  }
  return Math.round(amount * multiplier);
}

/**
 * Parses a combined duration string (e.g. `"1h30m"`, `"2d 12h"`) into
 * milliseconds, throwing {@link DurationParseError} on invalid input or when
 * exceeding `maxMs`.
 */
export function parseDurationStrict(
  input: string,
  maxMs?: number,
  maxMessage?: string,
): number {
  const value = input.trim();
  if (value.length === 0) {
    throw new DurationParseError(
      "Enter a duration such as `10m`, `2h`, or `1h30m`.",
    );
  }
  if (!CombinedDurationShape.test(value)) {
    throw new DurationParseError(
      "Use a duration like `10s`, `5m`, `2h`, `3d`, `1w`, or `1h30m`.",
    );
  }

  let total = 0;
  for (const match of value.matchAll(DurationToken)) {
    const amount = Number(match[1]);
    const unit = (match[2] ?? "").toLowerCase();
    const multiplier = DurationUnitMs[unit];
    if (!Number.isFinite(amount) || multiplier === undefined) {
      throw new DurationParseError("That duration is not valid.");
    }
    total += amount * multiplier;
  }

  if (total <= 0) {
    throw new DurationParseError("The duration must be greater than zero.");
  }
  if (maxMs !== undefined && total > maxMs) {
    throw new DurationParseError(
      maxMessage ?? "The duration exceeds the allowed maximum.",
    );
  }
  return total;
}

export interface DurationAmountOptions {
  maxMs?: number;
  maxMessage?: string;
  bareNumberUnit?: "s" | "m" | "h" | "d" | "w";
}

export function parseDurationAmount(
  input: string,
  options: DurationAmountOptions = {},
): number | null {
  const value = input.trim();
  if (value.length === 0) return null;

  const normalized =
    options.bareNumberUnit && /^\d+(?:\.\d+)?$/.test(value)
      ? `${value}${options.bareNumberUnit}`
      : value;

  try {
    return parseDurationStrict(normalized, options.maxMs, options.maxMessage);
  } catch {
    return null;
  }
}

/**
 * Formats milliseconds as compact units (e.g. `"1h 30m"`, `"1w 1h"`, `"0s"`).
 */
export function formatDuration(ms: number): string {
  let remaining = Math.max(0, Math.floor(ms / 1_000));
  if (remaining === 0) return "0s";

  const parts: string[] = [];
  for (const [unit, size] of [
    ["w", 604_800],
    ["d", 86_400],
    ["h", 3_600],
    ["m", 60],
    ["s", 1],
  ] as const) {
    const count = Math.floor(remaining / size);
    if (count > 0) {
      parts.push(`${count}${unit}`);
      remaining -= count * size;
    }
  }
  return parts.join(" ");
}

/**
 * Formats seconds rounded to minutes (e.g. `"0m"`, `"2m"`, `"1h"`, `"1h 30m"`).
 */
export function formatDurationMinutes(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0m";
  const totalMinutes = Math.round(seconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0) {
    return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  }
  return `${minutes}m`;
}

/**
 * Formats seconds as whole hours or minutes (e.g. `"2 hours"`, `"5 minutes"`).
 */
export function formatDurationWords(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0 minutes";
  if (seconds >= 3_600) {
    const hours = Math.ceil(seconds / 3_600);
    return `${hours} hour${hours === 1 ? "" : "s"}`;
  }
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}
