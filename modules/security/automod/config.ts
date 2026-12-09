import type { ModuleServices } from "@lumi/module-kit";
import { errorMessage } from "@lumi/module-kit";
import { z } from "zod";
import {
  type ModuleConfigResult,
  readModuleConfig,
} from "../../shared/security.js";
import { AutomodModuleName } from "./constants.js";

const SnowflakeSchema = z.string().regex(/^\d{17,20}$/);

export const AutomodRuleSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  alert: z.boolean().default(false),
  log: z.boolean().default(true),
  delete: z.boolean().default(true),
  punish: z.boolean().default(true),
});

export type AutomodRuleSettings = z.infer<typeof AutomodRuleSettingsSchema>;

export const AutomodConfigSchema = z.object({
  perMessage: z.number().int().min(0).max(100).default(0),
  perMention: z.number().int().min(0).max(100).default(0),
  perDuplicate: z.number().int().min(0).max(100).default(0),
  perSimilar: z.number().int().min(0).max(100).default(0),
  similarityThreshold: z.number().min(0).max(1).default(0.85),
  perZalgo: z.number().int().min(0).max(100).default(0),
  perFilterHit: z.number().int().min(0).max(100).default(10),
  perAttachment: z.number().int().min(0).max(100).default(0),
  perEmoji: z.number().int().min(0).max(100).default(0),
  perLink: z.number().int().min(0).max(100).default(0),
  webhookMultiplier: z.number().int().min(1).max(20).default(1),
  decayPerMinute: z.number().int().min(1).max(100).default(10),
  warnThreshold: z.number().int().min(0).max(1000).default(0),
  timeoutThreshold: z.number().int().min(0).max(1000).default(0),
  quarantineThreshold: z.number().int().min(0).max(1000).default(0),
  timeoutMinutes: z.number().int().min(1).max(40320).default(10),
  multiplierEnabled: z.boolean().default(false),
  multiplierBase: z.number().int().min(2).max(10).default(2),
  panicRaiderCount: z.number().int().min(0).max(100).default(0),
  panicWindowSeconds: z.number().int().min(5).max(600).default(30),
  lockdownMentionThreshold: z.number().int().min(0).max(10000).default(0),
  lockdownWindowSeconds: z.number().int().min(5).max(600).default(30),
  lockdownDurationMinutes: z.number().int().min(1).max(1440).default(10),
  terms: z.array(z.string()).default([]),
  regexRules: z.array(z.string()).default([]),
  blockInvites: z.boolean().default(false),
  inviteAllowlist: z.array(z.string()).default([]),
  blockLinks: z.boolean().default(false),
  linkAllowlist: z.array(z.string()).default([]),
  maxMentions: z.number().int().min(0).max(50).default(0),
  maxCapsPercent: z.number().int().min(0).max(100).default(0),
  capsMinLength: z.number().int().min(1).max(500).default(12),
  filterTimeoutMinutes: z.number().int().min(0).max(40320).default(0),
  exemptRoleIds: z.array(SnowflakeSchema).max(50).default([]),
  exemptChannelIds: z.array(SnowflakeSchema).max(50).default([]),
  exemptUserIds: z.array(SnowflakeSchema).max(50).default([]),
  rules: z.record(z.string(), AutomodRuleSettingsSchema).default({}),
  logChannelId: z.string().nullable().default(null),
});

export type AutomodConfig = z.infer<typeof AutomodConfigSchema>;

export function readAutomodConfig(
  services: ModuleServices,
  guildId: string,
): Promise<ModuleConfigResult<AutomodConfig>> {
  return readModuleConfig(
    services,
    guildId,
    AutomodModuleName,
    AutomodConfigSchema,
    AutomodModuleName,
  );
}

export type AutomodConfigWrite =
  | { readonly ok: true; readonly config: AutomodConfig }
  | { readonly ok: false; readonly error: string };

/** Validates a complete config document before persisting it. */
export async function saveAutomodConfig(
  services: ModuleServices,
  guildId: string,
  config: AutomodConfig,
): Promise<AutomodConfigWrite> {
  const parsed = AutomodConfigSchema.safeParse(config);
  if (!parsed.success) {
    return {
      ok: false,
      error:
        parsed.error.issues[0]?.message ?? "The automod settings are invalid.",
    };
  }
  try {
    await services.moduleConfig.save(guildId, AutomodModuleName, parsed.data);
  } catch (error) {
    services.observability?.logger?.warn?.("automod config save failed", {
      guildId,
      error: errorMessage(error),
    });
    return { ok: false, error: "I could not save these automod settings." };
  }
  return { ok: true, config: parsed.data };
}
