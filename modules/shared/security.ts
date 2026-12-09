import type { ModuleServices } from "@lumi/module-kit";
import { errorMessage } from "@lumi/module-kit";
import {
  type CardAccent,
  type CardBody,
  type CardReply,
  cardCreateOptions,
  makeCard,
} from "@lumi/ui";
import type { Guild, GuildMember } from "discord.js";
import type { z } from "zod";
import { botMember } from "./roles.js";
import {
  getSecurityConfig,
  type SecurityConfig,
  SecurityConfigSchema,
} from "./security-config.js";

export type SecurityResponse = "log" | "quarantine" | "ban" | "revoke-trust";
export type JoinAction = "log" | "kick" | "timeout" | "quarantine";

const KeyPrefix = "lumi:security";
const LocalWindowLimit = 10_000;
const DegradationNoticeMs = 10 * 60_000;
const TriggerRetentionDays = 7;

interface LocalWindow {
  count: number;
  expiresAt: number;
}

const localWindows = new Map<string, LocalWindow>();
const localLatches = new Map<string, number>();
const degradationNotices = new Map<string, number>();
let counterStoreHealthy = true;

export function securityKey(...parts: Array<string | number>): string {
  return [KeyPrefix, ...parts].join(":");
}

export function quarantineCacheKey(guildId: string, userId: string): string {
  return `lumi:mod:${guildId}:quarantine:${userId}`;
}

export const LockdownCapability = "security.lockdown";

export interface LockdownCapabilityApi {
  engage(guildId: string, reason: string): Promise<boolean>;
}

export type ModuleConfigResult<T> =
  | { readonly ok: true; readonly config: T }
  | { readonly ok: false; readonly error: unknown };

export async function readModuleConfig<T>(
  services: ModuleServices,
  guildId: string,
  key: string,
  schema: z.ZodType<T>,
  label: string,
): Promise<ModuleConfigResult<T>> {
  let stored: unknown;
  try {
    stored = await services.moduleConfig.read(
      guildId,
      key,
    );
  } catch (error) {
    services.observability?.logger?.warn?.(`[${label}] config read failed`, {
      guildId,
      error,
    });
    return { ok: false, error };
  }
  const parsed = schema.safeParse(stored ?? {});
  if (parsed.success) return { ok: true, config: parsed.data };

  services.observability?.logger?.warn?.(
    `[${label}] invalid configuration, refusing to apply defaults`,
    { guildId, issues: parsed.error.issues },
  );
  return { ok: false, error: parsed.error };
}

export async function readSecurityBundle<T>(
  services: ModuleServices,
  guildId: string,
  moduleKey: string,
  schema: z.ZodType<T>,
  label: string,
): Promise<{
  readonly config: T;
  readonly security: SecurityConfig;
} | null> {
  let settings: Record<string, unknown>;
  try {
    settings = await services.config.getAll(guildId);
  } catch (error) {
    services.observability?.logger?.warn?.(`[${label}] config read failed`, {
      guildId,
      error: errorMessage(error),
    });
    return null;
  }
  const config = schema.safeParse(settings[moduleKey] ?? {});
  const security = SecurityConfigSchema.safeParse(settings.security ?? {});
  if (!config.success || !security.success) {
    services.observability?.logger?.warn?.(
      `[${label}] invalid configuration, refusing to apply defaults`,
      {
        guildId,
        issues: [
          ...(config.success ? [] : config.error.issues),
          ...(security.success ? [] : security.error.issues),
        ],
      },
    );
    return null;
  }
  return { config: config.data, security: security.data };
}

function pruneLocalWindows(now: number): void {
  if (localWindows.size < LocalWindowLimit) return;
  for (const [key, window] of localWindows) {
    if (window.expiresAt <= now) localWindows.delete(key);
  }
}

function incrementLocalWindow(
  key: string,
  amount: number,
  ttlMs: number,
): number {
  const now = Date.now();
  pruneLocalWindows(now);
  const existing = localWindows.get(key);
  if (!existing || existing.expiresAt <= now) {
    localWindows.set(key, { count: amount, expiresAt: now + ttlMs });
    return amount;
  }
  existing.count += amount;
  return existing.count;
}

function claimLocalLatch(key: string, ttlMs: number): boolean {
  const now = Date.now();
  const expiresAt = localLatches.get(key);
  if (expiresAt !== undefined && expiresAt > now) return false;
  localLatches.set(key, now + ttlMs);
  return true;
}

export async function incrementWindow(
  services: ModuleServices,
  key: string,
  windowSeconds: number,
  amount = 1,
): Promise<number> {
  const ttlMs = Math.max(1, windowSeconds * 1000);
  const cache = services.db.cache;
  if (cache.distributed) {
    try {
      const count = await cache.incrBy(key, amount, ttlMs);
      counterStoreHealthy = true;
      return count;
    } catch (error) {
      counterStoreHealthy = false;
      services.observability?.logger?.error?.(
        "security counter store unavailable, using in-process window",
        { key, error: errorMessage(error) },
      );
    }
  }
  return incrementLocalWindow(key, amount, ttlMs);
}

export async function claimTrigger(
  services: ModuleServices,
  key: string,
  windowSeconds: number,
): Promise<boolean> {
  const ttlMs = Math.max(1, windowSeconds * 1000);
  const cache = services.db.cache;
  if (cache.distributed) {
    try {
      const claimed = await cache.setNx(key, "1", ttlMs);
      counterStoreHealthy = true;
      return claimed;
    } catch (error) {
      counterStoreHealthy = false;
      services.observability?.logger?.error?.(
        "security trigger latch unavailable, using in-process latch",
        { key, error: errorMessage(error) },
      );
    }
  }
  return claimLocalLatch(key, ttlMs);
}

export function securityCounterStoreHealthy(
  services: ModuleServices,
): boolean {
  return services.db.cache.distributed && counterStoreHealthy;
}

export async function reportSecurityDegradation(
  services: ModuleServices,
  guildId: string,
  scope: string,
): Promise<void> {
  const key = `${scope}:${guildId}`;
  const now = Date.now();
  const last = degradationNotices.get(key);
  if (last !== undefined && now - last < DegradationNoticeMs) return;
  degradationNotices.set(key, now);
  services.observability?.logger?.error?.(
    `[${scope}] distributed counter store unavailable; detection is in-process only`,
    { guildId },
  );
  await sendSecurityLog(
    services,
    guildId,
    securityCard(
      "Security counters degraded",
      [
        {
          rows: [
            { label: "Module", value: scope },
            {
              label: "Problem",
              value: "The counter store is unavailable.",
            },
            {
              label: "Effect",
              value:
                "Thresholds count in this process only, so other replicas do not share them.",
            },
            {
              label: "Next",
              value: "Check the Redis connection; detection resumes in full when it returns.",
            },
          ],
        },
      ],
      { accent: "warning" },
    ),
  );
}

export async function getStoredJson<T>(
  services: ModuleServices,
  key: string,
): Promise<T | null> {
  return services.db.cache.get<T>(key);
}

export async function setStoredJson(
  services: ModuleServices,
  key: string,
  value: unknown,
  ttlSeconds?: number,
): Promise<void> {
  await services.db.cache.set(
    key,
    value,
    ttlSeconds === undefined ? undefined : ttlSeconds * 1000,
  );
}

export async function deleteStored(
  services: ModuleServices,
  key: string,
): Promise<void> {
  await services.db.cache.del(key);
}

export function isTrusted(
  member: GuildMember | null | undefined,
  guild: Guild,
  config: SecurityConfig,
): boolean {
  if (!member) return false;
  if (member.id === guild.ownerId) return true;
  return config.trustedRoleIds.some((roleId) => member.roles.cache.has(roleId));
}

export async function notifyGuildOwner(
  services: ModuleServices,
  guild: Guild,
  body: CardBody,
  title: string,
  opts: SecurityCardOptions = {},
): Promise<void> {
  const owner = await services.client.users
    .fetch(guild.ownerId)
    .catch(() => null);
  if (!owner) return;
  await owner
    .send(cardCreateOptions(securityCard(title, body, opts)))
    .catch(() => undefined);
}

export async function sendSecurityLog(
  services: ModuleServices,
  guildId: string,
  card: CardReply,
): Promise<void> {
  const config = await getSecurityConfig(services, guildId);
  if (!config?.logChannelId) return;
  const channel = await services.client.channels
    .fetch(config.logChannelId)
    .catch(() => null);
  if (!channel?.isTextBased()) return;
  if (!("send" in channel)) return;
  await channel.send(cardCreateOptions(card)).catch(() => undefined);
}

export async function fetchMember(
  guild: Guild,
  userId: string,
): Promise<GuildMember | null> {
  return guild.members.fetch(userId).catch(() => null);
}

export interface AutomaticCaseInput {
  readonly guildId: string;
  readonly action: string;
  readonly targetId: string;
  readonly reason: string;
  readonly durationMs?: number;
  readonly expiresAt?: Date;
  readonly metadata?: Record<string, unknown>;
}

/** Records an automatic punishment as a moderation case, best effort. */
export async function recordAutomaticCase(
  services: ModuleServices,
  input: AutomaticCaseInput,
): Promise<void> {
  try {
    await services.modlog?.createCase({
      guildId: input.guildId,
      action: input.action,
      targetId: input.targetId,
      moderatorId: services.client.user?.id ?? "0",
      reason: input.reason,
      ...(input.durationMs !== undefined
        ? { durationMs: input.durationMs }
        : {}),
      ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
      metadata: { automatic: true, ...input.metadata },
    });
  } catch (error) {
    services.observability?.logger?.warn?.(
      "security automatic case could not be recorded",
      {
        guildId: input.guildId,
        action: input.action,
        targetId: input.targetId,
        error: errorMessage(error),
      },
    );
  }
}

async function applyQuarantineRoles(
  services: ModuleServices,
  member: GuildMember,
  quarantineRoleId: string,
  reason: string,
): Promise<boolean> {
  const botHighestPosition = (await botMember(member.guild))?.roles.highest
    .position;
  const preserved = member.roles.cache
    .filter(
      (role) =>
        role.id !== member.guild.id &&
        (role.managed ||
          Boolean(role.tags?.premiumSubscriberRole) ||
          (botHighestPosition !== undefined &&
            role.position >= botHighestPosition)),
    )
    .map((role) => role.id);
  const targetRoles = [...new Set([quarantineRoleId, ...preserved])];
  return member.roles
    .set(targetRoles, reason)
    .then(async () => {
      await services.db.cache
        .setString(quarantineCacheKey(member.guild.id, member.id), "true")
        .catch(() => undefined);
      return true;
    })
    .catch((error: unknown) => {
      services.observability?.logger?.warn?.("security quarantine failed", {
        guildId: member.guild.id,
        targetId: member.id,
        error: errorMessage(error),
      });
      return false;
    });
}

async function applyRevokeTrust(
  services: ModuleServices,
  guild: Guild,
  config: SecurityConfig,
  member: GuildMember,
  reason: string,
): Promise<string> {
  const held = config.trustedRoleIds.filter((roleId) =>
    member.roles.cache.has(roleId),
  );
  if (held.length === 0) return "failed";
  const manageable = held.filter(
    (roleId) => guild.roles.cache.get(roleId)?.editable === true,
  );
  if (manageable.length === 0) return "failed";

  await setStoredJson(
    services,
    securityKey("antinuke", "pre-revoke", guild.id, member.id),
    { roles: manageable, at: Date.now() },
    TriggerRetentionDays * 86_400,
  );
  return member.roles
    .remove(manageable, reason)
    .then(() => "trust-revoked")
    .catch((error: unknown) => {
      services.observability?.logger?.warn?.("security trust revocation failed", {
        guildId: guild.id,
        targetId: member.id,
        error: errorMessage(error),
      });
      return "failed";
    });
}

export async function applyResponse(
  services: ModuleServices,
  guild: Guild,
  config: SecurityConfig,
  targetId: string,
  response: SecurityResponse,
  reason: string,
): Promise<string> {
  if (response === "log") return "logged";
  if (targetId === guild.ownerId || targetId === guild.client.user?.id) {
    return "failed";
  }

  const member = await fetchMember(guild, targetId);
  if (response === "revoke-trust") {
    if (!member) return "failed";
    return applyRevokeTrust(services, guild, config, member, reason);
  }
  if (response === "ban") {
    const banned = await guild.bans
      .create(targetId, { reason })
      .then(() => true)
      .catch((error: unknown) => {
        services.observability?.logger?.warn?.("security ban failed", {
          guildId: guild.id,
          targetId,
          error: errorMessage(error),
        });
        return false;
      });
    if (!banned) return "failed";
    await recordAutomaticCase(services, {
      guildId: guild.id,
      action: "ban",
      targetId,
      reason,
      metadata: { source: "security" },
    });
    return "banned";
  }

  if (!config.quarantineRoleId) return "failed";
  if (!member) return "failed";
  const quarantined = await applyQuarantineRoles(
    services,
    member,
    config.quarantineRoleId,
    reason,
  );
  if (!quarantined) return "failed";
  await recordAutomaticCase(services, {
    guildId: guild.id,
    action: "quarantine",
    targetId,
    reason,
    metadata: { source: "security" },
  });
  return "quarantined";
}

export async function applyJoinAction(
  services: ModuleServices,
  config: SecurityConfig,
  member: GuildMember,
  action: JoinAction,
  reason: string,
): Promise<string> {
  switch (action) {
    case "log":
      return "logged";
    case "kick": {
      const kicked = await member
        .kick(reason)
        .then(() => true)
        .catch(() => false);
      if (!kicked) return "failed";
      await recordAutomaticCase(services, {
        guildId: member.guild.id,
        action: "kick",
        targetId: member.id,
        reason,
        metadata: { source: "join-gate" },
      });
      return "kicked";
    }
    case "timeout": {
      const durationMs = 10 * 60_000;
      const timed = await member
        .timeout(durationMs, reason)
        .then(() => true)
        .catch(() => false);
      if (!timed) return "failed";
      await recordAutomaticCase(services, {
        guildId: member.guild.id,
        action: "timeout",
        targetId: member.id,
        reason,
        durationMs,
        expiresAt: new Date(Date.now() + durationMs),
        metadata: { source: "join-gate" },
      });
      return "timed out";
    }
    case "quarantine": {
      if (!config.quarantineRoleId) return "failed";
      const quarantined = await applyQuarantineRoles(
        services,
        member,
        config.quarantineRoleId,
        reason,
      );
      if (!quarantined) return "failed";
      await recordAutomaticCase(services, {
        guildId: member.guild.id,
        action: "quarantine",
        targetId: member.id,
        reason,
        metadata: { source: "join-gate" },
      });
      return "quarantined";
    }
  }
}

export interface SecurityCardOptions {
  readonly accent?: CardAccent;
  readonly footer?: string;
  readonly thumbnailUrl?: string;
}

export function securityCard(
  title: string,
  body: CardBody,
  opts: SecurityCardOptions = {},
): CardReply {
  return makeCard(opts.accent ?? "info", title, body, {
    footer: opts.footer,
    thumbnailUrl: opts.thumbnailUrl,
  });
}
