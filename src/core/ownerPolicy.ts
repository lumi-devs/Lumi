import type { DatabaseServices } from "@lumi/db";

export interface OwnerPolicy {
  readonly allowCustomPrefix: boolean;
  readonly allowServerBranding: boolean;
}

export const DefaultOwnerPolicy: OwnerPolicy = Object.freeze({
  allowCustomPrefix: true,
  allowServerBranding: true,
});

const PolicyCacheKey = "core:owner:policy";
const PolicyCacheTtlMs = 60_000;
const PolicyModule = "core";
const PolicyTarget = "owner-policy";
const PolicyKey = "policy";

function normalizePolicy(raw: unknown): OwnerPolicy {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return DefaultOwnerPolicy;
  }
  const record = raw as Record<string, unknown>;
  return {
    allowCustomPrefix:
      typeof record.allowCustomPrefix === "boolean"
        ? record.allowCustomPrefix
        : DefaultOwnerPolicy.allowCustomPrefix,
    allowServerBranding:
      typeof record.allowServerBranding === "boolean"
        ? record.allowServerBranding
        : DefaultOwnerPolicy.allowServerBranding,
  };
}

export async function getOwnerPolicy(
  db: Pick<DatabaseServices, "cache" | "moduleData">,
): Promise<OwnerPolicy> {
  const cached = await db.cache.getOrLoad<OwnerPolicy>(
    PolicyCacheKey,
    PolicyCacheTtlMs,
    async () => {
      const stored = await db.moduleData.get<unknown>(
        null,
        PolicyModule,
        PolicyTarget,
        PolicyKey,
      );
      return normalizePolicy(stored);
    },
  );
  return cached ?? DefaultOwnerPolicy;
}

export async function setOwnerPolicy(
  db: Pick<DatabaseServices, "cache" | "moduleData">,
  patch: Partial<OwnerPolicy>,
): Promise<OwnerPolicy> {
  const current = await getOwnerPolicy(db);
  const next: OwnerPolicy = {
    allowCustomPrefix: patch.allowCustomPrefix ?? current.allowCustomPrefix,
    allowServerBranding:
      patch.allowServerBranding ?? current.allowServerBranding,
  };
  await db.moduleData.set(null, PolicyModule, PolicyTarget, PolicyKey, next);
  await db.cache.set(PolicyCacheKey, next, PolicyCacheTtlMs);
  return next;
}
