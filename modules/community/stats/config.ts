import { isSnowflake } from "@lumi/module-kit";
import { z } from "zod";
import { isIgnoredId } from "../../shared/guards.js";
import { StatsConfigKey } from "./constants.js";

const SnowflakeIdSchema = z
  .string()
  .refine(isSnowflake, "Expected a Discord snowflake ID.");

export const StatsConfigSchema = z.object({
  public: z.boolean().default(true),
  ignoredChannels: z.array(SnowflakeIdSchema).default([]),
  ignoredRoles: z.array(SnowflakeIdSchema).default([]),
});

export type StatsConfig = z.infer<typeof StatsConfigSchema>;

interface ConfigServices {
  moduleConfig: {
    read(guildId: string, moduleName: string, key?: string): Promise<unknown>;
  };
  moduleName?: string;
}

export async function getStatsConfig(
  services: ConfigServices,
  guildId: string,
): Promise<StatsConfig> {
  const stored = await services.moduleConfig.read(guildId, StatsConfigKey);
  const parsed = StatsConfigSchema.safeParse(stored ?? {});
  return parsed.success ? parsed.data : StatsConfigSchema.parse({});
}

export function isIgnoredChannel(
  config: StatsConfig,
  channelId: string | null | undefined,
): boolean {
  return isIgnoredId(config.ignoredChannels, channelId);
}

export function isIgnoredMember(
  config: StatsConfig,
  member:
    | {
        roles?: { cache?: { keys(): IterableIterator<string> } };
        user?: { bot?: boolean };
      }
    | null
    | undefined,
): boolean {
  if (!member) return false;
  if (member.user?.bot) return true;
  const roles = member.roles?.cache;
  if (!roles) return false;
  for (const roleId of roles.keys()) {
    if (config.ignoredRoles.includes(roleId)) return true;
  }
  return false;
}
