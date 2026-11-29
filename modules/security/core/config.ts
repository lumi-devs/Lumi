import type { ModuleServices } from "@lumi/module-kit";
import { z } from "zod";
import { readModuleConfig } from "../../shared/security.js";

const SnowflakeSchema = z.string().regex(/^\d{17,20}$/);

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
): Promise<SecurityConfig> {
  return readModuleConfig(
    { ...services, moduleName: SecurityConfigKey },
    guildId,
    SecurityConfigKey,
    SecurityConfigSchema,
    SecurityConfigKey,
  );
}
