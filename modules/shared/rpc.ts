import type { ModuleRpcContext } from "@lumi/module-kit";

export type JsonRecord = Record<string, unknown>;

export function isJsonRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isoTimestamp(timestamp: number | null): string | null {
  return timestamp === null ? null : new Date(timestamp).toISOString();
}

export async function readJsonBody(
  ctx: ModuleRpcContext,
): Promise<JsonRecord | null> {
  try {
    const body = await ctx.readJsonBody();
    return isJsonRecord(body) ? body : null;
  } catch {
    return null;
  }
}
