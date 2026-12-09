import { SnowflakePattern } from "#lib/snowflake.js";

export function parseOwnerIds(value: string | null | undefined): string[] {
  const ids = (value ?? "")
    .split(/[\s,]+/)
    .map((id) => id.trim())
    .filter((id) => SnowflakePattern.test(id));
  return Array.from(new Set(ids));
}

export function isBotOwner(
  userId: string | null | undefined,
  ownerIds: readonly string[],
): boolean {
  return (
    typeof userId === "string" && userId.length > 0 && ownerIds.includes(userId)
  );
}
