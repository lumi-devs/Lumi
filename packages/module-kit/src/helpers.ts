import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import {
  type ClientEvents,
  type Guild,
  type GuildMember,
  PermissionFlagsBits,
  type Role,
} from "discord.js";
import type { ZodType } from "zod";
import type { ListenerDefinition, ModuleServices } from "./types.js";

const SnowflakePattern = /^\d{17,20}$/;
const ConfigCacheTtlMs = 10_000;
const DefaultMaxImageBytes = 8 * 1024 * 1024;
const DefaultFetchTimeoutMs = 10_000;
const MaxRedirects = 3;

/**
 * Returns `true` if `value` is a valid Discord snowflake ID (17–20 digits).
 */
export function isSnowflake(value: unknown): value is string {
  return typeof value === "string" && SnowflakePattern.test(value);
}

/**
 * Returns `interaction.guild` or throws an `Error` if the interaction occurred
 * outside a guild.
 */
export function requireGuild(
  interaction: { guild: Guild | null },
  message = "This command can only be used in a server.",
): Guild {
  if (!interaction.guild) {
    throw new Error(message);
  }
  return interaction.guild;
}

/**
 * Returns `interaction.guildId` or throws an `Error` if the interaction
 * occurred outside a guild.
 */
export function requireGuildId(
  interaction: { guildId: string | null },
  message = "This command can only be used in a server.",
): string {
  if (!interaction.guildId) {
    throw new Error(message);
  }
  return interaction.guildId;
}

export interface ReadTypedConfigOptions<T> {
  ttlMs?: number;
  fallback?: T;
}

function typedConfigCacheKey(
  moduleName: string,
  guildId: string,
  key?: string,
): string {
  return `module-config:${moduleName}:${guildId}:${key ?? "__all__"}`;
}

/**
 * Reads and validates module config using the provided Zod schema, leveraging
 * `services.cache` when available. Logs and returns `options.fallback` if
 * reading or validation fails and a fallback is provided.
 */
export async function readTypedConfig<T>(
  services: ModuleServices,
  schema: ZodType<T>,
  key?: string,
  guildId = "global",
  options?: ReadTypedConfigOptions<T>,
): Promise<T> {
  const moduleName = services.moduleName ?? "default";
  const ttlMs = options?.ttlMs ?? ConfigCacheTtlMs;
  const cacheKey = typedConfigCacheKey(moduleName, guildId, key);

  try {
    const loader = async (): Promise<unknown> =>
      services.moduleConfig.read(guildId, moduleName, key);

    const raw = services.cache
      ? await services.cache.getOrLoad(cacheKey, ttlMs, loader)
      : await loader();

    return schema.parse(raw ?? {});
  } catch (error) {
    services.observability?.logger?.warn?.("readTypedConfig failed", {
      moduleName,
      guildId,
      key,
      error,
    });
    if (options?.fallback !== undefined) {
      return options.fallback;
    }
    throw error;
  }
}

/**
 * Invalidates the cached entry for `readTypedConfig`.
 */
export async function invalidateTypedConfig(
  services: ModuleServices,
  key?: string,
  guildId = "global",
): Promise<void> {
  if (!services.cache) return;
  const moduleName = services.moduleName ?? "default";
  await services.cache.delete(typedConfigCacheKey(moduleName, guildId, key));
}

function extractMemberRoleIds(member: unknown): string[] {
  if (!member || typeof member !== "object") return [];
  const roles = (member as { roles?: unknown }).roles;
  if (Array.isArray(roles)) {
    return roles.filter((r): r is string => typeof r === "string");
  }
  if (roles && typeof roles === "object" && "cache" in roles) {
    const cache = (roles as { cache?: { keys?: () => Iterable<string> } })
      .cache;
    if (cache && typeof cache.keys === "function") {
      return Array.from(cache.keys());
    }
  }
  return [];
}

export interface PermitInteractionLike {
  guildId: string | null;
  guild?: { ownerId?: string } | null;
  channelId?: string | null;
  user: { id: string };
  member?: unknown;
}

/**
 * Consistently evaluates a permit node against `services.permits.explainPermit`,
 * respecting the guild's `enforcePermits` setting.
 */
export async function hasPermitAccess(
  services: ModuleServices,
  interaction: PermitInteractionLike,
  node: string,
): Promise<boolean> {
  if (!interaction.guildId) return false;
  try {
    const enforcePermits =
      (await services.config.get(interaction.guildId, "enforcePermits")) ===
      true;
    const result = await services.permits.explainPermit(
      {
        guildId: interaction.guildId,
        userId: interaction.user.id,
        roleIds: extractMemberRoleIds(interaction.member),
        ...(interaction.channelId ? { channelId: interaction.channelId } : {}),
        ...(interaction.guild?.ownerId
          ? { guildOwnerId: interaction.guild.ownerId }
          : {}),
        permitNode: node,
        managerBypass: !enforcePermits,
      },
      services.client,
    );
    return result?.allowed === true;
  } catch (error) {
    services.observability?.logger?.warn?.("permit access check failed", {
      guildId: interaction.guildId,
      userId: interaction.user.id,
      node,
      error,
    });
    return false;
  }
}

/**
 * Resolves a guild from `services.client.guilds` cache or fetches it, returning
 * `null` if unavailable.
 */
export async function resolveGuild(
  services: ModuleServices,
  guildId: string,
): Promise<Guild | null> {
  const cached = services.client.guilds.cache.get(guildId);
  if (cached) return cached;
  return services.client.guilds.fetch(guildId).catch(() => null);
}

/**
 * Resolves a guild member from `guild.members` cache or fetches it, returning
 * `null` if unavailable.
 */
export async function resolveMember(
  guild: Guild,
  userId: string,
): Promise<GuildMember | null> {
  const cached = guild.members.cache.get(userId);
  if (cached) return cached;
  return guild.members.fetch(userId).catch(() => null);
}

/**
 * Resolves the bot's `GuildMember` in `guild`, falling back to `fetchMe()`.
 */
export async function resolveBotMember(
  guild: Guild,
): Promise<GuildMember | null> {
  return guild.members.me ?? guild.members.fetchMe().catch(() => null);
}

/**
 * Checks whether the bot can manage `member` in `guild` based on bot status,
 * ownership, `ManageRoles` permission, and role hierarchy.
 */
export function canManageMember(
  guild: Guild,
  member: GuildMember,
  me: GuildMember | null = guild.members.me,
): { ok: boolean; reason?: string } {
  if (member.user.bot) {
    return { ok: false, reason: "Cannot manage bot members." };
  }
  if (member.id === guild.ownerId) {
    return { ok: false, reason: "Cannot manage the server owner." };
  }
  if (!me) {
    return { ok: false, reason: "Bot member is not cached in this guild." };
  }
  if (!me.permissions.has(PermissionFlagsBits.ManageRoles)) {
    return { ok: false, reason: "Bot lacks the Manage Roles permission." };
  }
  if (
    me.id !== guild.ownerId &&
    member.roles.highest.position >= me.roles.highest.position
  ) {
    return {
      ok: false,
      reason:
        "Target member's highest role is higher than or equal to the bot's highest role.",
    };
  }
  return { ok: true };
}

/**
 * Checks whether the bot can manage `role` in `guild` based on permissions,
 * integration management, and role hierarchy.
 */
export function canManageRole(
  guild: Guild,
  role: Role,
  me: GuildMember | null = guild.members.me,
): { ok: boolean; reason?: string } {
  if (role.id === guild.id) {
    return { ok: false, reason: "Cannot manage the @everyone role." };
  }
  if (role.managed) {
    return { ok: false, reason: "Cannot manage an integration-managed role." };
  }
  if (!me) {
    return { ok: false, reason: "Bot member is not cached in this guild." };
  }
  if (!me.permissions.has(PermissionFlagsBits.ManageRoles)) {
    return { ok: false, reason: "Bot lacks the Manage Roles permission." };
  }
  if (
    me.id !== guild.ownerId &&
    me.roles.highest.comparePositionTo(role) <= 0
  ) {
    return {
      ok: false,
      reason: "Target role is higher than or equal to the bot's highest role.",
    };
  }
  return { ok: true };
}

/**
 * Fetches `roleId` in `guild`, resolves the bot member, and checks
 * `canManageRole`.
 */
export async function resolveManageableRole(
  guild: Guild,
  roleId: string,
): Promise<
  { ok: true; role: Role } | { ok: false; role: Role | null; reason: string }
> {
  const role =
    guild.roles.cache.get(roleId) ??
    (await guild.roles.fetch(roleId).catch(() => null));
  if (!role) {
    return { ok: false, role: null, reason: "Role not found." };
  }
  const me = await resolveBotMember(guild);
  if (!me) {
    return {
      ok: false,
      role,
      reason: "Bot member is not available in this guild.",
    };
  }
  const check = canManageRole(guild, role, me);
  if (!check.ok) {
    return {
      ok: false,
      role,
      reason: check.reason ?? "Bot cannot manage this role.",
    };
  }
  return { ok: true, role };
}

/**
 * Returns `true` if `error` is a Discord API/HTTP error matching any of
 * `codes`.
 */
export function isDiscordErrorCode(
  error: unknown,
  ...codes: number[]
): boolean {
  if (!error || typeof error !== "object" || codes.length === 0) {
    return false;
  }
  const record = error as { code?: unknown; rawError?: { code?: unknown } };
  const code =
    typeof record.code === "number"
      ? record.code
      : typeof record.rawError?.code === "number"
        ? record.rawError.code
        : undefined;
  return code !== undefined && codes.includes(code);
}

/**
 * Maps `items` through `fn` with at most `limit` concurrent promises,
 * preserving input order.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const concurrency = Math.max(
    1,
    Math.min(items.length, Number.isFinite(limit) ? Math.floor(limit) : 1),
  );
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  const workers = Array.from({ length: concurrency }, async () => {
    while (nextIndex < items.length) {
      const idx = nextIndex;
      nextIndex += 1;
      results[idx] = await fn(items[idx] as T, idx);
    }
  });

  await Promise.all(workers);
  return results;
}

export interface TypedListenerDefinition<E extends keyof ClientEvents> {
  event: E;
  once?: boolean;
  handler: (...args: [...ClientEvents[E], ModuleServices]) => Promise<void>;
}

/**
 * Defines a typed Discord.js event listener while returning a
 * `ListenerDefinition` compatible with `ModuleDefinition.listeners`.
 */
export function defineListener<E extends keyof ClientEvents>(
  def: TypedListenerDefinition<E>,
): ListenerDefinition {
  return def as unknown as ListenerDefinition;
}

function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (
    parts.length !== 4 ||
    parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
  ) {
    return true;
  }
  const [a, b, c] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && c === 0) return true;
  if (a === 192 && b === 0 && c === 2) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true;
  return false;
}

function parseIpv6Words(ip: string): number[] | null {
  const zoneIdx = ip.indexOf("%");
  const clean = (zoneIdx === -1 ? ip : ip.slice(0, zoneIdx)).toLowerCase();
  if (!clean) return null;

  let normalized = clean;
  const lastColon = clean.lastIndexOf(":");
  if (lastColon !== -1 && clean.slice(lastColon + 1).includes(".")) {
    const v4Part = clean.slice(lastColon + 1);
    if (isIP(v4Part) !== 4) return null;
    const octets = v4Part.split(".").map(Number);
    if (octets.length !== 4) return null;
    const [a, b, c, d] = octets as [number, number, number, number];
    const hi = ((a << 8) | b).toString(16);
    const lo = ((c << 8) | d).toString(16);
    normalized = `${clean.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const doubleColonParts = normalized.split("::");
  if (doubleColonParts.length > 2) return null;

  let segments: string[];
  if (doubleColonParts.length === 2) {
    const left = doubleColonParts[0] ? doubleColonParts[0].split(":") : [];
    const right = doubleColonParts[1] ? doubleColonParts[1].split(":") : [];
    const missing = 8 - (left.length + right.length);
    if (missing < 0) return null;
    segments = [
      ...left,
      ...Array.from({ length: missing }, () => "0"),
      ...right,
    ];
  } else {
    segments = normalized.split(":");
  }

  if (segments.length !== 8) return null;
  const words: number[] = [];
  for (const seg of segments) {
    if (!/^[0-9a-f]{1,4}$/.test(seg)) return null;
    words.push(Number.parseInt(seg, 16));
  }
  return words;
}

function wordsToIpv4(hi: number, lo: number): string {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

function normalizeIpv6Mapped(ip: string): string | null {
  const words = parseIpv6Words(ip);
  if (!words) return null;
  if (
    words[0] === 0 &&
    words[1] === 0 &&
    words[2] === 0 &&
    words[3] === 0 &&
    words[4] === 0 &&
    words[5] === 0xffff
  ) {
    return wordsToIpv4(words[6]!, words[7]!);
  }
  return null;
}

function isBlockedIpv6(ip: string): boolean {
  const words = parseIpv6Words(ip);
  if (!words) return true;

  const [w0, w1, w2, w3, w4, w5] = words as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];

  // ::/96 (unspecified, loopback ::1, and deprecated IPv4-compatible IPv6)
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0) {
    return true;
  }

  // ::ffff:0:0/96 (IPv4-mapped IPv6)
  const mappedV4 = normalizeIpv6Mapped(ip);
  if (mappedV4) return isBlockedIpv4(mappedV4);

  // ::ffff:0:0:0/96 (IPv4-translated IPv6, RFC 2765)
  if (
    w0 === 0 &&
    w1 === 0 &&
    w2 === 0 &&
    w3 === 0 &&
    w4 === 0xffff &&
    w5 === 0
  ) {
    return true;
  }

  // 64:ff9b::/96 (NAT64 well-known prefix) and 64:ff9b:1::/48 (NAT64 local-use)
  if (w0 === 0x0064 && w1 === 0xff9b) {
    if (w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0) return true;
    if (w2 === 0x0001) return true;
  }

  // 2002::/16 (6to4)
  if (w0 === 0x2002) return true;

  // fc00::/7 (unique local)
  if ((w0 & 0xfe00) === 0xfc00) return true;
  // fe80::/10 (link-local)
  if ((w0 & 0xffc0) === 0xfe80) return true;
  // ff00::/8 (multicast)
  if ((w0 & 0xff00) === 0xff00) return true;
  // 100::/64 (discard) or 2001:db8::/32 (documentation)
  if (w0 === 0x0100 && w1 === 0 && w2 === 0 && w3 === 0) return true;
  if (w0 === 0x2001 && w1 === 0x0db8) return true;

  return false;
}

function isBlockedIp(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) return isBlockedIpv4(ip);
  if (version === 6) return isBlockedIpv6(ip);
  return true;
}

async function resolveAndValidateHost(
  rawUrl: string,
): Promise<{ parsed: URL; address: string; family: 4 | 6 }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Invalid image URL.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported protocol: ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error("URLs with embedded credentials are not allowed.");
  }

  const hostname = parsed.hostname
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "")
    .toLowerCase();
  if (
    !hostname ||
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname === "metadata.google.internal"
  ) {
    throw new Error("Blocked target hostname.");
  }

  const literalVersion = isIP(hostname);
  if (literalVersion === 4 || literalVersion === 6) {
    if (isBlockedIp(hostname)) {
      throw new Error("Blocked private or reserved IP address.");
    }
    return { parsed, address: hostname, family: literalVersion };
  }

  const records = await dnsLookup(hostname, { all: true, verbatim: true });
  if (records.length === 0) {
    throw new Error("DNS resolution returned no addresses.");
  }
  for (const record of records) {
    if (isBlockedIp(record.address)) {
      throw new Error("Resolved IP address is private or reserved.");
    }
  }
  const primary = records[0]!;
  return {
    parsed,
    address: primary.address,
    family: primary.family === 6 ? 6 : 4,
  };
}

function pinnedRequest(
  parsed: URL,
  address: string,
  family: 4 | 6,
  timeoutMs: number,
  maxBytes: number,
): Promise<{
  status: number;
  headers: http.IncomingHttpHeaders;
  buffer: Buffer;
}> {
  return new Promise((resolve, reject) => {
    const transport = parsed.protocol === "https:" ? https : http;
    const req = transport.request(
      parsed,
      {
        method: "GET",
        timeout: timeoutMs,
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          "user-agent": "lumi-bot/2.0",
          accept: "image/*,*/*;q=0.8",
        },
        lookup: (_host, opts, cb) => {
          if (opts && typeof opts === "object" && "all" in opts && opts.all) {
            cb(null, [{ address, family }] as never);
            return;
          }
          cb(null, address, family);
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          resolve({ status, headers: res.headers, buffer: Buffer.alloc(0) });
          return;
        }

        const contentLength = Number(res.headers["content-length"]);
        if (Number.isFinite(contentLength) && contentLength > maxBytes) {
          res.destroy();
          reject(new Error(`Image exceeds max size of ${maxBytes} bytes.`));
          return;
        }

        const chunks: Buffer[] = [];
        let total = 0;
        res.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total > maxBytes) {
            res.destroy();
            reject(new Error(`Image exceeds max size of ${maxBytes} bytes.`));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          resolve({
            status,
            headers: res.headers,
            buffer: Buffer.concat(chunks),
          });
        });
        res.on("error", reject);
      },
    );

    req.on("timeout", () => {
      req.destroy(new Error(`Image fetch timed out after ${timeoutMs}ms.`));
    });
    req.on("error", reject);
    req.end();
  });
}

/**
 * SSRF-hardened, DNS-pinned image fetcher that blocks private, loopback,
 * link-local, and metadata IP ranges across redirects.
 */
export async function safeFetchImage(
  url: string,
  options: { maxBytes?: number; timeoutMs?: number } = {},
): Promise<{ buffer: Buffer; contentType: string }> {
  const maxBytes = options.maxBytes ?? DefaultMaxImageBytes;
  const timeoutMs = options.timeoutMs ?? DefaultFetchTimeoutMs;

  let currentUrl = url;
  for (let hop = 0; hop <= MaxRedirects; hop += 1) {
    const { parsed, address, family } =
      await resolveAndValidateHost(currentUrl);
    const response = await pinnedRequest(
      parsed,
      address,
      family,
      timeoutMs,
      maxBytes,
    );

    if (
      response.status >= 300 &&
      response.status < 400 &&
      response.headers.location
    ) {
      if (hop === MaxRedirects) {
        throw new Error("Too many redirects while fetching image.");
      }
      currentUrl = new URL(response.headers.location, parsed).toString();
      continue;
    }

    if (response.status < 200 || response.status >= 300) {
      throw new Error(`Image fetch failed with HTTP ${response.status}.`);
    }

    const rawContentType = response.headers["content-type"] ?? "";
    const contentType =
      rawContentType.split(";")[0]?.trim().toLowerCase() ?? "";
    if (!contentType.startsWith("image/")) {
      throw new Error(
        `Unexpected content-type "${contentType || "unknown"}"; expected image/*.`,
      );
    }

    return { buffer: response.buffer, contentType };
  }

  throw new Error("Image fetch failed.");
}
