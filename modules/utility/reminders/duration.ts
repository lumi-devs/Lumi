import {
  DurationParseError,
  formatDuration,
  parseDurationStrict,
} from "../../shared/duration.js";

export const MaxReminderDurationMs = 365 * 24 * 60 * 60 * 1000;

export { DurationParseError, formatDuration };

export function parseDuration(input: string): number {
  return parseDurationStrict(
    input,
    MaxReminderDurationMs,
    "Reminders can be scheduled at most one year ahead.",
  );
}
