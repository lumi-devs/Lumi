import { timingSafeEqual } from "node:crypto";
import {
  type ActionFailure,
  error,
  fail,
  type RequestEvent,
} from "@sveltejs/kit";
import { type ZodType, z } from "zod";
import { SnowflakePattern } from "#lib/snowflake.js";

export function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function assertCsrf(event: RequestEvent, data: FormData): string {
  const session = event.locals.session;
  if (!session) throw error(401, "Sign in again to continue.");
  const submitted = data.get("_csrf");
  if (
    typeof submitted !== "string" ||
    !safeEqual(submitted, session.csrfToken)
  ) {
    throw error(
      403,
      "Invalid or expired form token. Reload the page and retry.",
    );
  }
  return session.userId;
}

export function formString(
  data: FormData,
  name: string,
  fallback = "",
): string {
  const value = data.get(name);
  return typeof value === "string" ? value : fallback;
}

export function checkbox(data: FormData, name: string): boolean {
  const value = data.get(name);
  return value === "on" || value === "true" || value === "1";
}

export function parseInput<T>(
  schema: ZodType<T>,
  value: unknown,
): { ok: true; data: T } | { ok: false; message: string } {
  const parsed = schema.safeParse(value);
  if (parsed.success) return { ok: true, data: parsed.data };
  const first = parsed.error.issues[0];
  const path = first?.path.length ? `${first.path.join(".")}: ` : "";
  return { ok: false, message: `${path}${first?.message ?? "Invalid input."}` };
}

export const IdSchema = z
  .string()
  .trim()
  .refine((value) => SnowflakePattern.test(value), {
    message: "Expected a Discord snowflake ID.",
  });

export const OptionalIdSchema = z
  .string()
  .trim()
  .refine((value) => value === "" || SnowflakePattern.test(value), {
    message: "Expected a Discord snowflake ID or an empty value.",
  })
  .transform((value) => (value === "" ? null : value));

const NaiveDateTimePattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/;

export function parseDateTimeInZone(
  value: string,
  timeZone: string | null | undefined,
): Date | null | undefined {
  const trimmed = value.trim();
  if (trimmed === "") return null;

  if (!NaiveDateTimePattern.test(trimmed)) {
    const parsed = Date.parse(trimmed);
    return Number.isNaN(parsed) ? undefined : new Date(parsed);
  }

  const zone = timeZone?.trim() || "UTC";
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return undefined;
  }

  const [datePart, timePart] = trimmed.split("T");
  const [year, month, day] = datePart!.split("-").map(Number);
  const [hour, minute, second = 0] = timePart!.split(":").map(Number);
  const wallMs = Date.UTC(year!, month! - 1, day!, hour!, minute!, second);
  const wall = new Date(wallMs);
  if (
    wall.getUTCFullYear() !== year ||
    wall.getUTCMonth() !== month! - 1 ||
    wall.getUTCDate() !== day ||
    wall.getUTCHours() !== hour ||
    wall.getUTCMinutes() !== minute
  ) {
    return undefined;
  }

  const offsetAt = (instant: number): number => {
    const parts = formatter.formatToParts(new Date(instant));
    const read = (type: string): number =>
      Number(parts.find((part) => part.type === type)?.value);
    return (
      Date.UTC(
        read("year"),
        read("month") - 1,
        read("day"),
        read("hour"),
        read("minute"),
        read("second"),
      ) - instant
    );
  };

  let instant = wallMs;
  for (let pass = 0; pass < 2; pass++) instant = wallMs - offsetAt(instant);
  return new Date(instant);
}

export function splitList(value: string): string[] {
  return Array.from(
    new Set(
      value
        .split(/[\n,]+/)
        .map((entry) => entry.trim())
        .filter(Boolean),
    ),
  );
}

export function splitLines(value: string): string[] {
  return Array.from(
    new Set(
      value
        .split(/\r?\n/)
        .map((entry) => entry.trim())
        .filter(Boolean),
    ),
  );
}

export type DomainFailureStatus = 400 | 403 | 404 | 409 | 500 | 502 | 503;

export type DomainResult<
  T extends Record<string, unknown> = { success: string },
> =
  | ({ ok: true } & T)
  | { ok: false; status: DomainFailureStatus; error: string };

export function actionResult<T extends Record<string, unknown>>(
  result: DomainResult<T>,
): ActionFailure<{ error: string }> | Omit<T, "ok"> {
  if (!result.ok) return fail(result.status, { error: result.error });
  const { ok: _, ...rest } = result;
  return rest;
}

export function optionalText(data: FormData, name: string): string | null {
  const value = formString(data, name).trim();
  return value === "" ? null : value;
}

export { z };
