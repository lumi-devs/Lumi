import type { PrismaClient } from "@prisma/client";
import { MinCustomPermitNumber } from "./constants.js";

export type PermitDelegateSource = Pick<PrismaClient, "permit">;

export function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "P2002"
  );
}

export function isPermitNumberConflict(error: unknown): boolean {
  if (!isUniqueConstraintError(error)) return false;
  const target = (error as { meta?: { target?: unknown } }).meta?.target;
  if (Array.isArray(target)) return target.includes("number");
  return typeof target === "string" && target.includes("number");
}

export async function nextPermitNumber(
  db: PermitDelegateSource,
  guildId: string,
  minimum = 1,
): Promise<number> {
  const permits = await db.permit.findMany({
    where: { guildId },
    select: { number: true },
    orderBy: { number: "asc" },
  });

  let number = minimum;
  for (const permit of permits) {
    if (permit.number === number) number += 1;
    else if (permit.number > number) break;
  }
  return number;
}

export async function nextCustomPermitNumber(
  db: PermitDelegateSource,
  guildId: string,
): Promise<number> {
  return nextPermitNumber(db, guildId, MinCustomPermitNumber);
}
