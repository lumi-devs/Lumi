import type { ModuleServices } from "@lumi/module-kit";
import { z } from "zod";
import { readConfig } from "../../shared/roles.js";
export const VoiceRolesModuleName = "voiceroles";
export const VoiceRolesConfigKey = "voiceroles";
export const VoiceRolesConfigSchema = z.object({
  defaultGraceSeconds: z.number().int().min(0).max(86400).default(0),
});

export type VoiceRolesConfig = z.infer<typeof VoiceRolesConfigSchema>;

/**
 * Reads and validates the guild's voiceroles configuration.
 */
export async function getVoiceRolesConfig(
  services: ModuleServices,
  guildId: string,
): Promise<VoiceRolesConfig> {
  return readConfig(
    services,
    guildId,
    VoiceRolesConfigKey,
    VoiceRolesConfigSchema,
    VoiceRolesModuleName,
  );
}
