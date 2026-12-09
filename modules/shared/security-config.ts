import {
  errorMessage,
  isSnowflake,
  type ModuleServices,
} from "@lumi/module-kit";
import { z } from "zod";

const SnowflakeSchema = z
  .string()
  .refine(isSnowflake, "Expected a Discord snowflake ID.");

export const SecurityConfigSchema = z.object({
  logChannelId: z.string().nullable().default(null),
  quarantineRoleId: z.string().nullable().default(null),
  trustedRoleIds: z.array(SnowflakeSchema).max(50).default([]),
});

export type SecurityConfig = z.infer<typeof SecurityConfigSchema>;

export const SecurityConfigKey = "security";

export async function getSecurityConfig(
  services: ModuleServices,
  guildId: string,
): Promise<SecurityConfig | null> {
  let stored: unknown;
  try {
    stored = await services.config.get(guildId, SecurityConfigKey);
  } catch (error) {
    services.observability?.logger?.warn?.("security config read failed", {
      guildId,
      error: errorMessage(error),
    });
    return null;
  }
  const parsed = SecurityConfigSchema.safeParse(stored ?? {});
  if (parsed.success) return parsed.data;
  services.observability?.logger?.warn?.("security config is invalid", {
    guildId,
    issues: parsed.error.issues,
  });
  return null;
}
