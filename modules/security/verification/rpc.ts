import { randomBytes, randomInt } from "node:crypto";
import {
  claimCooldown,
  type ModuleRpcContext,
  type ModuleServices,
  resolveManageableRole,
  withKeyLock,
} from "@lumi/module-kit";
import type { Guild, GuildMember } from "discord.js";
import { readModuleConfig, securityKey } from "../../shared/security.js";
import {
  type VerificationConfig,
  VerificationConfigSchema,
} from "./config.js";
import { clearPending, grantVerified } from "./state.js";
import {
  hashVerificationToken,
  VerificationTokenPattern,
} from "./token.js";

const ModuleName = "verification";
const PathPrefix = "/api/v1/guilds/:guildId/verification";
const CaptchaTtlMs = 600_000;

interface CaptchaRecord {
  readonly tokenHash: string;
  readonly answer: string;
}

type TokenState = "ready" | "used" | "expired" | "invalid";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function captchaKey(nonce: string): string {
  return securityKey(ModuleName, "captcha", nonce);
}

function challengeLockKey(nonce: string): string {
  return securityKey(ModuleName, "captcha-lock", nonce);
}

function readConfig(
  services: ModuleServices,
  guildId: string,
): Promise<
  | { ok: true; config: VerificationConfig }
  | { ok: false }
> {
  return readModuleConfig(
    services,
    guildId,
    ModuleName,
    VerificationConfigSchema,
    ModuleName,
  ).then((result) => (result.ok ? { ok: true, config: result.config } : { ok: false }));
}

async function readToken(
  services: ModuleServices,
  expectedGuildId: string | null,
  token: string,
): Promise<
  | { ok: false; state: "invalid" }
  | {
      ok: true;
      state: TokenState;
      record: {
        id: string;
        guildId: string;
        userId: string;
        expiresAt: Date;
        usedAt: Date | null;
      };
    }
> {
  const record = await services.db.verification.findTokenByHash(
    hashVerificationToken(token),
  );
  if (!record || (expectedGuildId !== null && record.guildId !== expectedGuildId)) {
    return { ok: false, state: "invalid" };
  }
  const state: TokenState =
    record.usedAt !== null
      ? "used"
      : record.expiresAt.getTime() <= Date.now()
        ? "expired"
        : "ready";
  return { ok: true, state, record };
}

async function fetchGuild(services: ModuleServices, guildId: string) {
  return (
    services.client.guilds.cache.get(guildId) ??
    (await services.client.guilds.fetch(guildId).catch(() => null))
  );
}

async function loadMember(
  services: ModuleServices,
  guildId: string,
  userId: string,
): Promise<{ guild: Guild; member: GuildMember } | null> {
  const guild = await fetchGuild(services, guildId);
  if (!guild) return null;
  const member = await guild.members.fetch(userId).catch(() => null);
  if (!member) return null;
  return { guild, member };
}

export function registerVerificationRoutes(
  services: ModuleServices,
): Array<() => void> {
  const register = services.rpc?.registerRoute.bind(services.rpc);
  if (!register) return [];
  return [
    register({
      path: `${PathPrefix}/:token`,
      method: "GET",
      handler: handleRenderer,
    }),
    register({
      path: `${PathPrefix}/:token/complete`,
      method: "POST",
      handler: handleComplete,
    }),
    register({
      path: "/api/v1/verification/:token",
      method: "GET",
      handler: handleRenderer,
    }),
    register({
      path: "/api/v1/verification/:token/complete",
      method: "POST",
      handler: handleComplete,
    }),
  ];
}

async function handleRenderer(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<void> {
  const expectedGuildId = ctx.params.guildId ?? null;
  const token = ctx.params.token ?? "";
  if (!VerificationTokenPattern.test(token)) {
    ctx.finish(200, {
      state: "invalid",
      guild: null,
      user: null,
      roles: null,
      captcha: null,
    });
    return;
  }

  const resolved = await readToken(services, expectedGuildId, token);
  if (!resolved.ok) {
    ctx.finish(200, {
      state: "invalid",
      guild: null,
      user: null,
      roles: null,
      captcha: null,
    });
    return;
  }
  if (resolved.state !== "ready") {
    ctx.finish(200, {
      state: resolved.state,
      guild: null,
      user: null,
      roles: null,
      captcha: null,
    });
    return;
  }

  const guildId = resolved.record.guildId;
  const guild = await fetchGuild(services, guildId);
  if (!guild) {
    ctx.finish(404, { error: "guild_not_found" });
    return;
  }
  const renderer = {
    guild: {
      id: guild.id,
      name: guild.name,
      icon: guild.iconURL({ size: 128 }) ?? null,
    },
    user: null as null | { id: string; username: string; avatar: string | null },
    roles: null as null | {
      verifiedId: string;
      verifiedName: string;
      pendingName: string | null;
    },
    captcha: null as null | { nonce: string; question: string },
  };

  const user =
    services.client.users.cache.get(resolved.record.userId) ??
    (await services.client.users.fetch(resolved.record.userId).catch(() => null));
  if (user) {
    renderer.user = {
      id: user.id,
      username: user.username,
      avatar: user.displayAvatarURL({ size: 128 }),
    };
  }

  if (!services.modules.isEnabled(guildId, ModuleName)) {
    ctx.finish(200, { state: "disabled", ...renderer });
    return;
  }
  const read = await readConfig(services, guildId);
  if (!read.ok) {
    ctx.finish(200, { state: "misconfigured", ...renderer });
    return;
  }
  const config = read.config;
  if (config.mode !== "web") {
    ctx.finish(200, { state: "disabled", ...renderer });
    return;
  }
  const verifiedRole = config.verifiedRoleId
    ? (guild.roles.cache.get(config.verifiedRoleId) ??
      (await guild.roles.fetch(config.verifiedRoleId).catch(() => null)))
    : null;
  if (!config.verifiedRoleId || !verifiedRole) {
    ctx.finish(200, { state: "misconfigured", ...renderer });
    return;
  }
  const pendingRole = config.pendingRoleId
    ? guild.roles.cache.get(config.pendingRoleId)
    : null;
  renderer.roles = {
    verifiedId: verifiedRole.id,
    verifiedName: verifiedRole.name,
    pendingName: pendingRole?.name ?? null,
  };

  const left = randomInt(11, 90);
  const right = randomInt(11, 90);
  const nonce = randomBytes(16).toString("base64url");
  const captcha: CaptchaRecord = {
    tokenHash: hashVerificationToken(token),
    answer: String(left + right),
  };
  await services.db.cache.set(captchaKey(nonce), captcha, CaptchaTtlMs);
  renderer.captcha = { nonce, question: `What is ${left} + ${right}?` };

  ctx.finish(200, { state: "ready", ...renderer });
}

async function handleComplete(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<void> {
  const expectedGuildId = ctx.params.guildId ?? null;
  const token = ctx.params.token ?? "";
  const body = await ctx.readJsonBody().catch(() => null);
  if (!isRecord(body)) {
    ctx.finish(400, { error: "invalid_body" });
    return;
  }
  const nonce = typeof body.nonce === "string" ? body.nonce : "";
  const answer =
    typeof body.answer === "string"
      ? body.answer
      : typeof body.answer === "number"
        ? String(body.answer)
        : "";
  if (!nonce || !VerificationTokenPattern.test(token) || !answer) {
    ctx.finish(400, { error: "invalid_token" });
    return;
  }

  const resolved = await readToken(services, expectedGuildId, token);
  if (!resolved.ok) {
    ctx.finish(400, { error: "invalid_token" });
    return;
  }
  if (resolved.state === "used") {
    ctx.finish(400, { error: "token_used" });
    return;
  }
  if (resolved.state === "expired") {
    ctx.finish(400, { error: "token_expired" });
    return;
  }

  const guildId = resolved.record.guildId;
  const read = await readConfig(services, guildId);
  const verifiedRoleId = read.ok ? read.config.verifiedRoleId : null;
  if (
    !services.modules.isEnabled(guildId, ModuleName) ||
    !read.ok ||
    read.config.mode !== "web" ||
    !verifiedRoleId
  ) {
    ctx.finish(409, { error: "verification_unavailable" });
    return;
  }
  const config = read.config;

  const burst = await claimCooldown(
    services,
    securityKey(ModuleName, "submit", guildId, hashVerificationToken(token)),
    2_000,
  );
  if (!burst.ok) {
    ctx.finish(429, { error: "rate_limited" });
    return;
  }

  let captchaError: "captcha_expired" | "captcha_invalid" | null = null;
  await withKeyLock(services, challengeLockKey(nonce), async () => {
    const stored = await services.db.cache.get<CaptchaRecord>(
      captchaKey(nonce),
    );
    if (!stored) {
      captchaError = "captcha_expired";
      return;
    }
    await services.db.cache.del(captchaKey(nonce));
    if (
      stored.tokenHash !== hashVerificationToken(token) ||
      stored.answer.trim() !== answer.trim()
    ) {
      captchaError = "captcha_invalid";
    }
  });
  if (captchaError) {
    ctx.finish(400, { error: captchaError });
    return;
  }

  const claimed = await services.db.verification.claimToken(
    resolved.record.id,
    new Date(),
  );
  if (claimed === 0) {
    ctx.finish(409, { error: "token_already_claimed" });
    return;
  }

  const target = await loadMember(services, guildId, resolved.record.userId);
  if (!target) {
    await services.db.verification.releaseToken(resolved.record.id);
    ctx.finish(502, {
      error: "role_grant_failed",
      message: "The member is not in the server.",
    });
    return;
  }

  const roleCheck = await resolveManageableRole(
    target.guild,
    verifiedRoleId,
  );
  if (!roleCheck.ok) {
    await services.db.verification.releaseToken(resolved.record.id);
    ctx.finish(502, {
      error: "role_grant_failed",
      message: roleCheck.reason,
    });
    return;
  }

  const granted = await grantVerified(services, target.member, config);
  if (!granted) {
    await services.db.verification.releaseToken(resolved.record.id);
    ctx.finish(502, {
      error: "role_grant_failed",
      message:
        "The verified role is missing or sits above my highest role.",
    });
    return;
  }

  await clearPending(services, guildId, resolved.record.userId);
  await services.modlog?.createCase({
    guildId,
    action: "verification",
    targetId: resolved.record.userId,
    moderatorId: services.client.user?.id ?? "0",
    reason: "Completed web verification",
    metadata: { source: "dashboard", verifiedRoleId: config.verifiedRoleId },
  });

  ctx.finish(200, {
    ok: true,
    verifiedRoleId: config.verifiedRoleId,
    pendingRoleRemoved: Boolean(config.pendingRoleId),
  });
}
