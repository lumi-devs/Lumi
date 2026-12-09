import type { IncomingMessage, ServerResponse } from "node:http";
import { isSnowflake } from "@lumi/module-kit";
import type { ModuleLoader } from "@lumi/module-runtime";
import type { PermitRepository } from "@lumi/permits";
import type { Client } from "discord.js";
import { z } from "zod";
import { authorizeGuildActor } from "./authz.js";
import {
  createResponseFinisher,
  decodePathPart,
  parseUrl,
  readJsonBody,
} from "./shared.js";

export interface SettingsRouteOptions {
  readonly client: Client;
  readonly permits: PermitRepository;
  readonly moduleLoader: ModuleLoader;
  readonly configService: {
    get(guildId: string, key: string): Promise<unknown>;
    set(guildId: string, key: string, value: unknown): Promise<void>;
    reset(guildId: string, key: string): Promise<void>;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isZodSchema(value: unknown): value is {
  safeParse(input: unknown): {
    success: boolean;
    data?: unknown;
    error?: { issues: Array<{ path: PropertyKey[]; message: string }> };
  };
} {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { safeParse?: unknown }).safeParse === "function" &&
    typeof (value as { parse?: unknown }).parse === "function"
  );
}

function configKeyFor(
  moduleLoader: ModuleLoader,
  moduleName: string,
): string | null {
  const module = moduleLoader.getModule(moduleName);
  if (!module) return null;
  return module.manifest.configKey ?? module.manifest.name;
}

const SnowflakeSchema = z
  .string()
  .refine(isSnowflake, "Expected a Discord snowflake ID.");
const LogChannelSchema = SnowflakeSchema.optional();

const CoreSettingsSchema = z.object({
  prefix: z
    .string()
    .trim()
    .min(1)
    .max(5)
    .refine((value) => !/\s/.test(value), {
      message: "The prefix cannot contain whitespace.",
    }),
  enforcePermits: z.boolean(),
  logChannels: z.object({
    message: LogChannelSchema,
    moderation: LogChannelSchema,
    security: LogChannelSchema,
    audit: LogChannelSchema,
  }),
});

export function createSettingsHandler(
  options: SettingsRouteOptions,
): (req: IncomingMessage, res: ServerResponse) => Promise<boolean> {
  const { client, permits, moduleLoader, configService } = options;

  return async function handleSettingsRequest(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<boolean> {
    const url = parseUrl(req);
    const route = url.pathname;
    const method = (req.method ?? "GET").toUpperCase();

    const updateMatch = route.match(/^\/api\/v1\/guilds\/([0-9]+)\/settings$/);
    const coreMatch = route.match(
      /^\/api\/v1\/guilds\/([0-9]+)\/settings\/core$/,
    );
    const resetMatch = route.match(
      /^\/api\/v1\/guilds\/([0-9]+)\/settings\/([^/]+)$/,
    );
    if (!updateMatch && !coreMatch && !resetMatch) return false;

    const startedAt = performance.now();
    const finish = createResponseFinisher(req, res, route, startedAt);

    let payload: unknown;
    try {
      payload = await readJsonBody(req);
    } catch {
      finish(400, { error: "invalid_body" });
      return true;
    }
    if (!isRecord(payload)) {
      finish(400, { error: "invalid_body" });
      return true;
    }

    const guildId = updateMatch?.[1] ?? coreMatch?.[1] ?? resetMatch?.[1] ?? "";
    const actor = await authorizeGuildActor({
      client,
      permits,
      config: configService,
      guildId,
      userId: payload.actorId,
    });
    if (!actor.ok) {
      finish(actor.status, { error: actor.error });
      return true;
    }

    if (coreMatch) {
      if (method !== "POST") {
        finish(405, { error: "method_not_allowed" });
        return true;
      }
      const parsed = CoreSettingsSchema.safeParse({
        prefix: payload.prefix,
        enforcePermits: payload.enforcePermits,
        logChannels: payload.logChannels,
      });
      if (!parsed.success) {
        const [issue] = parsed.error.issues;
        const path = issue?.path.map(String).join(".") ?? "";
        const message = issue?.message ?? "Invalid settings.";
        finish(400, { error: path ? `${path}: ${message}` : message });
        return true;
      }
      await Promise.all([
        configService.set(guildId, "prefix", parsed.data.prefix),
        configService.set(
          guildId,
          "enforcePermits",
          parsed.data.enforcePermits,
        ),
        configService.set(guildId, "logChannels", parsed.data.logChannels),
      ]);
      finish(200, { ok: true });
      return true;
    }

    if (updateMatch) {
      if (method !== "POST") {
        finish(405, { error: "method_not_allowed" });
        return true;
      }
      const moduleName =
        typeof payload.module === "string" ? payload.module.trim() : "";
      if (!moduleName || !isRecord(payload.patch)) {
        finish(400, { error: "invalid_body" });
        return true;
      }

      const module = moduleLoader.getModule(moduleName);
      if (!module) {
        finish(404, { error: "module_not_found" });
        return true;
      }
      if (!isZodSchema(module.definition.config)) {
        finish(500, { error: "module_config_schema_missing" });
        return true;
      }

      const configKey = module.manifest.configKey ?? module.manifest.name;
      const current = await configService.get(guildId, configKey);
      const merged = {
        ...(isRecord(current) ? current : {}),
        ...payload.patch,
      };
      const parsed = module.definition.config.safeParse(merged);
      if (!parsed.success) {
        const [issue] = parsed.error?.issues ?? [];
        const path = issue?.path.map(String).join(".") ?? "";
        const message = issue?.message ?? "Invalid configuration.";
        finish(400, {
          error: path ? `${path}: ${message}` : message,
        });
        return true;
      }

      await configService.set(guildId, configKey, parsed.data);
      finish(200, { ok: true, module: moduleName, config: parsed.data });
      return true;
    }

    if (method !== "DELETE") {
      finish(405, { error: "method_not_allowed" });
      return true;
    }
    const moduleName = decodePathPart(resetMatch?.[2] ?? "");
    if (!moduleName) {
      finish(400, { error: "invalid_path" });
      return true;
    }
    const configKey = configKeyFor(moduleLoader, moduleName);
    if (!configKey) {
      finish(404, { error: "module_not_found" });
      return true;
    }
    await configService.reset(guildId, configKey);
    finish(200, { ok: true });
    return true;
  };
}
