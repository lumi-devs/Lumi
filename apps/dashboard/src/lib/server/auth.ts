import { logger } from "@lumi/observability";
import { error, type RequestEvent, redirect } from "@sveltejs/kit";
import { SnowflakePattern } from "#lib/snowflake.js";
import {
  canManageGuild,
  DiscordError,
  fetchUserGuilds,
  type GuildSummary,
  refreshOAuthToken,
} from "./discord.js";
import { serverConfig } from "./env.js";
import { isBotOwner } from "./permissions.js";
import { readSession, type SessionRecord, saveSession } from "./session.js";
import type { GuildAccess } from "./types.js";
import { assertCsrf } from "./validation.js";

export function requireSession(event: RequestEvent): SessionRecord {
  if (!event.locals.session) {
    const next = encodeURIComponent(event.url.pathname + event.url.search);
    throw redirect(303, `/auth/login?returnTo=${next}`);
  }
  return event.locals.session;
}

export function requireBotOwner(event: RequestEvent): SessionRecord {
  const session = requireSession(event);
  if (!isBotOwner(session.userId, serverConfig().ownerIds)) {
    throw error(403, "Only bot owners can manage add-ons.");
  }
  return session;
}

export function guildAccessFromSummary(guild: GuildSummary): GuildAccess {
  return {
    id: guild.id,
    name: guild.name,
    icon: guild.icon ?? null,
    owner: Boolean(guild.owner),
  };
}

const refreshInFlight = new Map<string, Promise<SessionRecord>>();

async function validAccessToken(event: RequestEvent): Promise<string> {
  const session = requireSession(event);
  if (session.tokenExpiresAt > Date.now() + 30_000) {
    return session.accessToken;
  }
  const sessionId = event.locals.sessionId;
  if (!sessionId || !session.refreshToken) {
    throw redirect(303, "/auth/login?error=expired");
  }

  let promise = refreshInFlight.get(sessionId);
  if (!promise) {
    promise = (async () => {
      const current = await readSession(sessionId);
      if (current && current.record.tokenExpiresAt > Date.now() + 30_000) {
        return current.record;
      }
      const tokenToRefresh =
        current?.record.refreshToken ?? session.refreshToken!;
      const token = await refreshOAuthToken(tokenToRefresh);
      const updated: SessionRecord = {
        ...(current?.record ?? session),
        accessToken: token.access_token,
        refreshToken: token.refresh_token ?? tokenToRefresh,
        tokenExpiresAt: Date.now() + token.expires_in * 1000,
      };
      await saveSession(sessionId, updated);
      return updated;
    })().finally(() => {
      refreshInFlight.delete(sessionId);
    });
    refreshInFlight.set(sessionId, promise);
  }

  try {
    const updated = await promise;
    event.locals.session = updated;
    return updated.accessToken;
  } catch (refreshError) {
    logger.warn("[dashboard] oauth refresh failed", refreshError);
    throw redirect(303, "/auth/login?error=expired");
  }
}

export async function manageableGuilds(
  event: RequestEvent,
): Promise<GuildAccess[]> {
  if (event.locals.guildCache) {
    return Array.from(event.locals.guildCache.values());
  }

  const token = await validAccessToken(event);
  const session = requireSession(event);
  let guilds: GuildSummary[];
  try {
    guilds = await fetchUserGuilds(token, session.userId);
  } catch (fetchError) {
    if (fetchError instanceof DiscordError) {
      logger.error("[dashboard] fetchUserGuilds failed:", {
        status: fetchError.status,
        message: fetchError.message,
        body: fetchError.body,
      });
    } else {
      logger.error("[dashboard] fetchUserGuilds unexpected error:", fetchError);
    }
    if (
      fetchError instanceof DiscordError &&
      (fetchError.status === 401 || fetchError.status === 403)
    ) {
      throw redirect(303, "/auth/login?error=expired");
    }
    throw fetchError;
  }

  const cache = new Map<string, GuildAccess>();
  for (const guild of guilds) {
    if (canManageGuild(guild)) {
      cache.set(guild.id, guildAccessFromSummary(guild));
    }
  }
  event.locals.guildCache = cache;
  return Array.from(cache.values());
}

export async function requireGuildAccess(
  event: RequestEvent,
  guildId: string,
): Promise<GuildAccess> {
  if (!SnowflakePattern.test(guildId)) {
    throw error(404, "Server not found.");
  }

  requireSession(event);
  if (!event.locals.guildCache) await manageableGuilds(event);
  const guild = event.locals.guildCache?.get(guildId);
  if (!guild) {
    throw error(
      403,
      "You do not have Manage Server in this server, or the server is unavailable.",
    );
  }
  return guild;
}

export async function requireGuildId(event: RequestEvent): Promise<string> {
  const guildId = event.params.guildId ?? "";
  await requireGuildAccess(event, guildId);
  return guildId;
}

export async function requireGuildForm(
  event: RequestEvent,
): Promise<{ guildId: string; userId: string; data: FormData }> {
  const guildId = await requireGuildId(event);
  const data = await event.request.formData();
  const userId = assertCsrf(event, data);
  return { guildId, userId, data };
}
