import type {
  ModuleRpcContext,
  ModuleRpcRoute,
  ModuleServices,
} from "@lumi/module-kit";
import type { Guild } from "discord.js";
import {
  authorizeDashboardActor,
  type DashboardActor,
  isSnowflakeId,
} from "../../shared/dashboard-auth.js";
import {
  getLoggingConfig,
  type LoggingConfig,
  LoggingConfigKey,
  LoggingConfigSchema,
} from "./config.js";

const PathPrefix = "/api/v1/guilds/:guildId/logs/config";
const MaxIgnoredChannels = 100;

/** Channel-valued keys of `LoggingConfigSchema`, in operator order. */
const ChannelKeys = [
  "membersLogChannel",
  "messageLogChannel",
  "editLogChannel",
  "deleteLogChannel",
  "rolesLogChannel",
  "channelsLogChannel",
  "voiceLogChannel",
  "serverLogChannel",
  "moderationLogChannel",
] as const;

/** Boolean toggle keys of `LoggingConfigSchema`. */
const ToggleKeys = [
  "logMemberJoins",
  "logMemberLeaves",
  "logMemberNicknames",
  "logMemberRoles",
  "logMemberTimeouts",
  "logMemberProfiles",
  "logMessageCreates",
  "logMessageEdits",
  "logMessageDeletes",
  "logMessageBulkDeletes",
  "logRoleChanges",
  "logChannelChanges",
  "logThreadChanges",
  "logVoiceJoins",
  "logVoiceLeaves",
  "logVoiceMoves",
  "logVoiceStates",
  "logServerChanges",
  "logModerationActions",
] as const;

const ChannelKeySet: ReadonlySet<string> = new Set(ChannelKeys);
const ToggleKeySet: ReadonlySet<string> = new Set(ToggleKeys);

type Body = Record<string, unknown>;

function isRecord(value: unknown): value is Body {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readBody(ctx: ModuleRpcContext): Promise<Body | null> {
  try {
    const body = await ctx.readJsonBody();
    return isRecord(body) ? body : null;
  } catch {
    return null;
  }
}

async function authorizeRead(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<DashboardActor | null> {
  const result = await authorizeDashboardActor(
    services,
    ctx.params.guildId ?? "",
    ctx.url.searchParams.get("actorId"),
  );
  if (!result.ok) {
    ctx.finish(result.status, { error: result.error });
    return null;
  }
  return result.actor;
}

async function authorizeWrite(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<{ body: Body; actor: DashboardActor } | null> {
  const body = await readBody(ctx);
  if (!body) {
    ctx.finish(400, { error: "invalid_body" });
    return null;
  }
  const result = await authorizeDashboardActor(
    services,
    ctx.params.guildId ?? "",
    body.actorId,
  );
  if (!result.ok) {
    ctx.finish(result.status, { error: result.error });
    return null;
  }
  return { body, actor: result.actor };
}

/**
 * Resolves which of `ids` are channels of this guild. Cached channels answer
 * without a request; the remainder are fetched individually so a cross-guild
 * snowflake cannot be stored as a log destination.
 */
async function knownChannels(
  guild: Guild,
  ids: readonly string[],
): Promise<Set<string>> {
  const known = new Set<string>();
  const missing: string[] = [];
  for (const id of ids) {
    if (known.has(id)) continue;
    if (guild.channels.cache.has(id)) known.add(id);
    else missing.push(id);
  }
  if (missing.length > 0) {
    const fetched = await Promise.all(
      missing.map((id) =>
        guild.channels.fetch(id).catch(() => null),
      ),
    );
    for (const channel of fetched) {
      if (channel) known.add(channel.id);
    }
  }
  return known;
}

type PatchResult =
  | { ok: true; config: LoggingConfig }
  | { ok: false; error: string };

async function applyPatch(
  actor: DashboardActor,
  current: LoggingConfig,
  patch: Body,
): Promise<PatchResult> {
  const next: Record<string, unknown> = { ...current };
  const channelIds: string[] = [];

  for (const key of Object.keys(patch)) {
    if (key === "ignoredChannels") continue;
    if (!ChannelKeySet.has(key) && !ToggleKeySet.has(key)) {
      return { ok: false, error: `unknown_field: ${key}` };
    }
  }

  for (const key of ChannelKeys) {
    if (!(key in patch)) continue;
    const value = patch[key];
    if (value === null) {
      next[key] = null;
      continue;
    }
    if (!isSnowflakeId(value)) {
      return { ok: false, error: `invalid_channel: ${key}` };
    }
    next[key] = value;
    channelIds.push(value);
  }

  for (const key of ToggleKeys) {
    if (!(key in patch)) continue;
    const value = patch[key];
    if (typeof value !== "boolean") {
      return { ok: false, error: `invalid_toggle: ${key}` };
    }
    next[key] = value;
  }

  if ("ignoredChannels" in patch) {
    const value = patch.ignoredChannels;
    if (!Array.isArray(value) || value.length > MaxIgnoredChannels) {
      return { ok: false, error: "invalid_ignored_channels" };
    }
    const ids: string[] = [];
    for (const entry of value) {
      if (!isSnowflakeId(entry)) {
        return { ok: false, error: "invalid_ignored_channels" };
      }
      if (!ids.includes(entry)) ids.push(entry);
    }
    next.ignoredChannels = ids;
    channelIds.push(...ids);
  }

  if (channelIds.length > 0) {
    const known = await knownChannels(actor.guild, channelIds);
    const unknown = channelIds.find((id) => !known.has(id));
    if (unknown) return { ok: false, error: `channel_not_found: ${unknown}` };
  }

  const parsed = LoggingConfigSchema.safeParse(next);
  if (!parsed.success) {
    const [issue] = parsed.error.issues;
    const path = issue?.path.map(String).join(".") ?? "";
    const message = issue?.message ?? "Invalid configuration.";
    return { ok: false, error: path ? `${path}: ${message}` : message };
  }
  return { ok: true, config: parsed.data };
}

async function handleReadConfig(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<void> {
  const actor = await authorizeRead(ctx, services);
  if (!actor) return;
  ctx.finish(200, {
    config: await getLoggingConfig(services, actor.guild.id),
  });
}

async function handleSaveConfig(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<void> {
  const input = await authorizeWrite(ctx, services);
  if (!input) return;
  const { body, actor } = input;
  if (!isRecord(body.config)) {
    ctx.finish(400, { error: "invalid_body" });
    return;
  }

  const guildId = actor.guild.id;
  const current = await getLoggingConfig(services, guildId);
  const result = await applyPatch(actor, current, body.config);
  if (!result.ok) {
    ctx.finish(400, { error: result.error });
    return;
  }

  await services.moduleConfig.save(guildId, LoggingConfigKey, result.config);
  ctx.finish(200, { config: result.config });
}

export const loggingRpcRoutes: readonly ModuleRpcRoute[] = [
  {
    path: PathPrefix,
    method: "GET",
    handler: handleReadConfig,
  },
  {
    path: PathPrefix,
    method: "POST",
    handler: handleSaveConfig,
  },
];
