import type { IncomingMessage, ServerResponse } from "node:http";
import type { ModuleLoader } from "@lumi/module-runtime";
import type { HealthMonitor } from "@lumi/observability";
import type { PermitRepository } from "@lumi/permits";
import type { PrismaClient } from "@prisma/client";
import type { Client } from "discord.js";
import type { ClusterIpc } from "../cluster/ipc.js";
import type { ClusterRegistry } from "../cluster/registry.js";
import { deleteGuildModuleState, setGuildModuleEnabled } from "../ModuleManager.js";
import { permitNodeCatalog } from "../permitNodes.js";
import { authorizeGuildActor } from "./authz.js";
import {
  createResponseFinisher,
  decodePathPart,
  isAuthorized,
  parseUrl,
  readJsonBody,
  resolveGuild,
} from "./shared.js";

export interface StatusRouteOptions {
  client: Client;
  healthMonitor: HealthMonitor;
  moduleLoader: Pick<ModuleLoader, "listGlobal">;
  token: string | undefined;
  clusterRegistry?: ClusterRegistry;
}

export interface PermitNodesRouteOptions {
  moduleLoader: ModuleLoader;
  permits: PermitRepository;
  token: string | undefined;
}

export interface GuildRouteOptions {
  client: Client;
  token: string | undefined;
  clusterIpc?: ClusterIpc;
}
export interface ModuleRouteOptions {
  moduleLoader: Pick<ModuleLoader, "listGlobal" | "setEnabled" | "isEnabled">;
  client?: Client;
  permits?: PermitRepository;
  config?: { get(guildId: string, key: string): Promise<unknown> };
  prisma?: PrismaClient;
  syncCommands?: (guildId: string) => Promise<void>;
  invalidation?: {
    invalidate(keys: string[]): Promise<void>;
  };
  token: string | undefined;
}

export interface ConfigRouteOptions {
  configCache: { delete(...keys: string[]): Promise<void> };
  invalidation?: {
    invalidate(keys: string[]): Promise<void>;
  };
  token: string | undefined;
}

export function createModuleHandler(
  options: ModuleRouteOptions,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const { moduleLoader, prisma, syncCommands, invalidation, token } = options;
  return async function handleModuleStateRequest(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const startedAt = performance.now();
    const url = parseUrl(req);
    const route = url.pathname;
    const method = req.method ?? "GET";
    const finish = createResponseFinisher(req, res, route, startedAt);

    if (!isAuthorized(req, token)) {
      finish(401, { error: "unauthorized" });
      return;
    }

    const catalogMatch = route.match(/^\/api\/v1\/guilds\/([0-9]+)\/modules$/);
    if (catalogMatch) {
      if (method !== "GET") {
        finish(405, { error: "method_not_allowed" });
        return;
      }
      const guildId = catalogMatch[1]!;
      const modules = moduleLoader.listGlobal().map((module) => ({
        ...module,
        enabled: moduleLoader.isEnabled(guildId, module.name),
      }));
      finish(200, { modules });
      return;
    }

    const stateMatch = route.match(
      /^\/api\/v1\/guilds\/([0-9]+)\/modules\/([^/]+)\/state$/,
    );
    const staleMatch = route.match(
      /^\/api\/v1\/guilds\/([0-9]+)\/modules\/([^/]+)$/,
    );
    if (!stateMatch && !staleMatch) {
      finish(404, { error: "not found" });
      return;
    }

    if (staleMatch) {
      if (method !== "DELETE") {
        finish(405, { error: "method_not_allowed" });
        return;
      }
      const guildId = staleMatch[1]!;
      const moduleName = decodePathPart(staleMatch[2] ?? "");
      if (!moduleName) {
        finish(400, { error: "invalid_path" });
        return;
      }
      let payload: unknown;
      try {
        payload = await readJsonBody(req);
      } catch {
        finish(400, { error: "invalid_body" });
        return;
      }
      const actorId = (payload as { actorId?: unknown } | null)?.actorId;
      if (!options.client || !options.permits || !options.config) {
        finish(503, { error: "authorization_unavailable" });
        return;
      }
      const actor = await authorizeGuildActor({
        client: options.client,
        permits: options.permits,
        config: options.config,
        guildId,
        userId: actorId,
      });
      if (!actor.ok) {
        finish(actor.status, { error: actor.error });
        return;
      }
      if (
        moduleLoader.listGlobal().some((module) => module.name === moduleName)
      ) {
        finish(400, { error: "module_still_loaded" });
        return;
      }
      const removed = await deleteGuildModuleState({
        prisma,
        invalidation,
        guildId,
        moduleName,
      });
      if (removed === 0) {
        finish(404, { error: "state_not_found" });
        return;
      }
      finish(200, { ok: true });
      return;
    }

    if (method !== "POST") {
      finish(405, { error: "method_not_allowed" });
      return;
    }

    const guildId = stateMatch![1]!;
    const moduleName = decodePathPart(stateMatch![2] ?? "");
    if (!moduleName) {
      finish(400, { error: "invalid_path" });
      return;
    }

    let payload: unknown;
    try {
      payload = await readJsonBody(req);
    } catch {
      finish(400, { error: "invalid_body" });
      return;
    }
    const enabled = (payload as { enabled?: unknown } | null)?.enabled;
    if (typeof enabled !== "boolean") {
      finish(400, { error: "invalid_body" });
      return;
    }

    const actorId = (payload as { actorId?: unknown } | null)?.actorId;
    if (!options.client || !options.permits || !options.config) {
      finish(503, { error: "authorization_unavailable" });
      return;
    }
    const actor = await authorizeGuildActor({
      client: options.client,
      permits: options.permits,
      config: options.config,
      guildId,
      userId: actorId,
    });
    if (!actor.ok) {
      finish(actor.status, { error: actor.error });
      return;
    }

    if (
      !moduleLoader.listGlobal().some((module) => module.name === moduleName)
    ) {
      finish(404, { error: "module_not_found" });
      return;
    }

    await setGuildModuleEnabled({
      moduleLoader,
      prisma,
      syncCommands,
      invalidation,
      guildId,
      moduleName,
      enabled,
    });
    finish(200, { module: moduleName, enabled });
  };
}

export function createConfigHandler(
  options: ConfigRouteOptions,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const { configCache, token } = options;

  return async function handleConfigRequest(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const startedAt = performance.now();
    const url = parseUrl(req);
    const route = url.pathname;
    const method = req.method ?? "GET";
    const finish = createResponseFinisher(req, res, route, startedAt);

    if (!isAuthorized(req, token)) {
      finish(401, { error: "unauthorized" });
      return;
    }

    const match = route.match(
      /^\/api\/v1\/guilds\/([0-9]+)\/config\/invalidate$/,
    );
    if (!match) {
      finish(404, { error: "not found" });
      return;
    }
    if (method !== "POST") {
      finish(405, { error: "method_not_allowed" });
      return;
    }

    const guildId = match[1]!;
    await configCache.delete(guildId);
    finish(200, { ok: true });
  };
}

export function createPermitNodesHandler(
  options: PermitNodesRouteOptions,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const { moduleLoader, permits, token } = options;

  return async function handlePermitNodesRequest(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const startedAt = performance.now();
    const url = parseUrl(req);
    const route = url.pathname;
    const finish = createResponseFinisher(req, res, route, startedAt);

    if (route === "/api/v1/permits/nodes") {
      if (!isAuthorized(req, token)) {
        finish(401, { error: "unauthorized" });
        return;
      }

      const guildId = url.searchParams.get("guild_id") ?? undefined;

      try {
        const nodes = await permitNodeCatalog(
          permits,
          moduleLoader,
          guildId ?? "",
        );
        finish(200, { nodes });
      } catch {
        finish(500, { error: "internal_error" });
      }
      return;
    }

    finish(404, { error: "not found" });
  };
}

export function createGuildHandler(
  options: GuildRouteOptions,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const { client, token } = options;

  return async function handleGuildRequest(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const startedAt = performance.now();
    const url = parseUrl(req);
    const route = url.pathname;
    const finish = createResponseFinisher(req, res, route, startedAt);

    const match = route.match(/^\/api\/v1\/guilds\/([0-9]+)$/);
    if (match) {
      if (!isAuthorized(req, token)) {
        finish(401, { error: "unauthorized" });
        return;
      }

      const guildId = match[1]!;
      const guild = resolveGuild(guildId, client);
      if (guild) {
        finish(200, {
          id: guild.id,
          name: guild.name,
          icon: guild.icon,
          memberCount: guild.memberCount,
        });
        return;
      }

      if (options.clusterIpc) {
        const remoteGuild = await options.clusterIpc.firstReply<{
          id: string;
          name: string;
          icon: string | null;
          memberCount: number;
        }>("GET_GUILD_INFO", { guildId });
        if (remoteGuild) {
          finish(200, remoteGuild);
          return;
        }
      }

      finish(404, { error: "guild_not_found" });
      return;
    }

    finish(404, { error: "not found" });
  };
}

export function createStatusHandler(
  options: StatusRouteOptions,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const { client, healthMonitor, moduleLoader, token } = options;

  return async function handleStatusRequest(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const startedAt = performance.now();
    const url = parseUrl(req);
    const route = url.pathname;
    const finish = createResponseFinisher(req, res, route, startedAt);

    if (route === "/healthz") {
      const checks = await healthMonitor.runChecks();
      const authorized = isAuthorized(req, token);
      finish(checks.healthy ? 200 : 503, {
        ok: checks.healthy,
        ready: client.isReady(),
        checks: checks.results.map((result) =>
          authorized ? result : { name: result.name, healthy: result.healthy },
        ),
      });
      return;
    }

    if (route === "/ready" || route === "/readyz") {
      finish(client.isReady() ? 200 : 503, { ready: client.isReady() });
      return;
    }

    if (route === "/api/v1/status") {
      if (!isAuthorized(req, token)) {
        finish(401, { error: "unauthorized" });
        return;
      }
      let totalGuilds = client.guilds.cache.size;
      let totalUsers = client.users.cache.size;
      let clusterCount = 1;

      if (options.clusterRegistry) {
        try {
          const metrics = await options.clusterRegistry.getAggregatedMetrics();
          if (metrics.totalClusters > 1) {
            totalGuilds = metrics.totalGuilds;
            totalUsers = metrics.totalMembers;
            clusterCount = metrics.totalClusters;
          }
        } catch {
          // Fallback to local count
        }
      }

      finish(200, {
        bot: client.user?.tag ?? null,
        guilds: totalGuilds,
        users: totalUsers,
        clusters: clusterCount,
        modules: moduleLoader.listGlobal(),
      });
      return;
    }

    finish(404, { error: "not found" });
  };
}
