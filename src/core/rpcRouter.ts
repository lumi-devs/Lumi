import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddonManager } from "@lumi/downloader";
import type { ModuleRpcRoute, ModuleServices } from "@lumi/module-kit";
import type { ModuleLoader } from "@lumi/module-runtime";
import type { HealthMonitor, Logger } from "@lumi/observability";
import type { PermitRepository } from "@lumi/permits";
import type { PrismaClient } from "@prisma/client";
import type { Client } from "discord.js";
import type { ClusterIpc } from "./cluster/ipc.js";
import { getSharedRedisClient } from "./cluster/redis.js";
import type { ClusterRegistry } from "./cluster/registry.js";
import type { SyncGuildCommands } from "./commandSync.js";
import { createAddonHandler } from "./rpc/addons.js";
import {
  createConfigHandler,
  createGuildHandler,
  createModuleHandler,
  createPermitNodesHandler,
  createStatusHandler,
} from "./rpc/guilds.js";
import { createPermitsHandler } from "./rpc/permits.js";
import {
  createRateLimiter,
  DefaultRateLimitPolicy,
  type RateLimiter,
  type RateLimitPolicy,
  type RateLimitRedis,
  rateLimitHeaders,
} from "./rpc/rateLimit.js";
import { createSettingsHandler } from "./rpc/settings.js";
import {
  createResponseFinisher,
  decodePathPart,
  isAuthorized,
  parseUrl,
  readJsonBody,
} from "./rpc/shared.js";

interface RegisteredRpcRoute {
  readonly module: string | null;
  readonly route: ModuleRpcRoute<ModuleServices>;
  readonly services: ModuleServices;
}

function matchPathPattern(
  pattern: string | RegExp,
  pathname: string,
): Record<string, string> | null {
  if (pattern instanceof RegExp) {
    const safeRegex = pattern.flags.includes("g")
      ? new RegExp(pattern.source, pattern.flags.replace("g", ""))
      : pattern;
    const match = pathname.match(safeRegex);
    if (!match) return null;
    return match.groups ? { ...match.groups } : {};
  }

  const patternSegments = pattern.split("/").filter(Boolean);
  const pathSegments = pathname.split("/").filter(Boolean);
  const hasWildcard = patternSegments.at(-1) === "*";
  const staticCount = hasWildcard
    ? patternSegments.length - 1
    : patternSegments.length;

  if (hasWildcard) {
    if (pathSegments.length < staticCount) return null;
  } else if (pathSegments.length !== staticCount) {
    return null;
  }

  const params: Record<string, string> = {};
  for (let i = 0; i < staticCount; i++) {
    const expected = patternSegments[i]!;
    const actual = pathSegments[i]!;
    if (expected.startsWith(":")) {
      const decoded = decodePathPart(actual);
      if (!decoded) return null;
      params[expected.slice(1)] = decoded;
    } else if (expected !== actual) {
      return null;
    }
  }

  if (hasWildcard) {
    params["*"] = pathSegments.slice(staticCount).join("/");
  }
  return params;
}

function normalizeMethods(
  method?: string | readonly string[],
): string[] | null {
  if (!method) return null;
  const list = typeof method === "string" ? [method] : method;
  return list.map((m) => m.toUpperCase());
}

function rateLimitCaller(
  req: IncomingMessage,
  authorized: boolean,
): string {
  const header = req.headers.authorization;
  if (authorized && header?.startsWith("Bearer ")) {
    const digest = createHash("sha256")
      .update(header.slice("Bearer ".length), "utf8")
      .digest("hex");
    return `token:${digest.slice(0, 32)}`;
  }
  return `ip:${req.socket.remoteAddress ?? "unknown"}`;
}

export class RpcRouteRegistry {
  private readonly routes: RegisteredRpcRoute[] = [];

  register(
    route: ModuleRpcRoute<ModuleServices>,
    options: { module?: string | null; services: ModuleServices },
  ): () => void {
    const entry: RegisteredRpcRoute = {
      module: options.module ?? null,
      route,
      services: options.services,
    };
    this.routes.push(entry);
    return () => {
      const index = this.routes.indexOf(entry);
      if (index >= 0) {
        this.routes.splice(index, 1);
      }
    };
  }

  removeModule(moduleName: string): void {
    for (let i = this.routes.length - 1; i >= 0; i--) {
      if (this.routes[i]?.module === moduleName) {
        this.routes.splice(i, 1);
      }
    }
  }

  get size(): number {
    return this.routes.length;
  }

  allowsUnauthenticated(pathname: string): boolean {
    return this.routes.some(
      (entry) =>
        entry.route.auth === false &&
        matchPathPattern(entry.route.path, pathname) !== null,
    );
  }

  async dispatch(
    req: IncomingMessage,
    res: ServerResponse,
    options: { token: string | undefined; logger?: Logger },
  ): Promise<boolean> {
    const startedAt = performance.now();
    let url: URL;
    try {
      url = parseUrl(req);
    } catch {
      const finish = createResponseFinisher(req, res, "/", startedAt);
      finish(400, { error: "invalid_url" });
      return true;
    }
    const pathname = url.pathname;
    const method = (req.method ?? "GET").toUpperCase();

    let pathMatched = false;
    let matchedAuthFalse = false;
    let matchedEntry: RegisteredRpcRoute | null = null;
    let matchedParams: Record<string, string> = {};

    for (const entry of this.routes) {
      const params = matchPathPattern(entry.route.path, pathname);
      if (!params) continue;
      pathMatched = true;
      if (entry.route.auth === false) {
        matchedAuthFalse = true;
      }
      const allowedMethods = normalizeMethods(entry.route.method);
      if (!allowedMethods || allowedMethods.includes(method)) {
        matchedEntry = entry;
        matchedParams = params;
        break;
      }
    }

    if (!pathMatched) return false;

    const firstMatchedPattern = this.routes.find(
      (entry) => matchPathPattern(entry.route.path, pathname) !== null,
    )?.route.path;
    const metricRoute =
      typeof matchedEntry?.route.path === "string"
        ? matchedEntry.route.path
        : typeof firstMatchedPattern === "string"
          ? firstMatchedPattern
          : pathname;

    const finish = createResponseFinisher(req, res, metricRoute, startedAt);
    if (!matchedEntry) {
      if (!matchedAuthFalse && !isAuthorized(req, options.token)) {
        finish(401, { error: "unauthorized" });
        return true;
      }
      finish(405, { error: "method_not_allowed" });
      return true;
    }

    if (
      matchedEntry.route.auth !== false &&
      !isAuthorized(req, options.token)
    ) {
      finish(401, { error: "unauthorized" });
      return true;
    }

    try {
      await matchedEntry.route.handler(
        {
          req,
          res,
          url,
          pathname,
          method,
          params: matchedParams,
          finish,
          readJsonBody: (timeoutMs) => readJsonBody(req, timeoutMs),
        },
        matchedEntry.services,
      );
    } catch (error) {
      options.logger?.error("Module RPC route handler failed", {
        module: matchedEntry.module,
        pathname,
        method,
        error,
      });
      if (!res.writableEnded) {
        finish(500, { error: "internal_error" });
      }
    }
    return true;
  }
}

export interface RpcRouterOptions {
  readonly client: Client;
  readonly prisma: PrismaClient;
  readonly healthMonitor: HealthMonitor;
  readonly moduleLoader: ModuleLoader;
  readonly addons: AddonManager;
  readonly permits: PermitRepository;
  readonly logger: Logger;
  readonly token: string | undefined;
  readonly getSyncGuildCommands: () => SyncGuildCommands | undefined;
  readonly configCache: { delete(...keys: string[]): Promise<void> };
  readonly configService: {
    get(guildId: string, key: string): Promise<unknown>;
    set(guildId: string, key: string, value: unknown): Promise<void>;
    reset(guildId: string, key: string): Promise<void>;
  };
  readonly invalidation?: {
    invalidate(keys: string[]): Promise<void>;
  };
  readonly rpcRegistry?: RpcRouteRegistry;
  readonly clusterRegistry?: ClusterRegistry;
  readonly clusterIpc?: ClusterIpc;
  /** Coordination Redis for the shared rate limiter. */
  readonly redis?: RateLimitRedis;
  /** Test seam; production always uses the Redis-backed limiter. */
  readonly rateLimiter?: RateLimiter;
  readonly rateLimit?: RateLimitPolicy;
}

export function createRpcRouter(
  options: RpcRouterOptions,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const {
    client,
    prisma,
    healthMonitor,
    moduleLoader,
    addons,
    permits,
    logger,
    token,
    rpcRegistry,
  } = options;
  const limiter =
    options.rateLimiter ??
    createRateLimiter({
      redis: options.redis ?? getSharedRedisClient(),
      policy: options.rateLimit ?? DefaultRateLimitPolicy,
    });
  const statusHandler = createStatusHandler({
    client,
    healthMonitor,
    moduleLoader,
    token,
    clusterRegistry: options.clusterRegistry,
  });
  const nodesHandler = createPermitNodesHandler({
    moduleLoader,
    permits,
  });
  const guildHandler = createGuildHandler({
    client,
    clusterIpc: options.clusterIpc,
  });
  const addonHandler = createAddonHandler({ addons, logger: options.logger });
  const moduleHandler = createModuleHandler({
    moduleLoader,
    client,
    permits,
    config: options.configService,
    prisma,
    syncCommands: (guildId) =>
      options.getSyncGuildCommands()?.(guildId) ?? Promise.resolve(),
    invalidation: options.invalidation,
  });
  const configHandler = createConfigHandler({
    configCache: options.configCache,
  });
  const settingsHandler = createSettingsHandler({
    client,
    permits,
    moduleLoader,
    configService: options.configService,
  });
  const permitsHandler = createPermitsHandler({
    client,
    prisma,
    permits,
    config: options.configService,
  });

  return async (req, res) => {
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://localhost");
    } catch {
      res.setHeader("content-type", "application/json");
      res.statusCode = 400;
      res.end(JSON.stringify({ error: "invalid_url" }));
      return;
    }

    const startedAt = performance.now();
    const isProbe =
      url.pathname === "/healthz" ||
      url.pathname === "/ready" ||
      url.pathname === "/readyz";

    if (isProbe) {
      await statusHandler(req, res);
      return;
    }

    const authorized = isAuthorized(req, token);
    const finish = createResponseFinisher(req, res, url.pathname, startedAt);

    try {
      const decision = await limiter.take(rateLimitCaller(req, authorized));
      for (const [name, value] of Object.entries(rateLimitHeaders(decision))) {
        res.setHeader(name, value);
      }

      if (!decision.allowed) {
        res.setHeader("retry-after", String(decision.retryAfterSeconds));
        finish(429, { error: "rate_limited" });
        return;
      }
    } catch (error) {
      logger.warn("RPC rate limiter unavailable; failing open", {
        pathname: url.pathname,
        error,
      });
    }

    // Every route except the unauthenticated liveness/readiness probes and
    // module routes with auth: false is gated here; handlers only handle their payload.
    const isPublicModuleRoute =
      !authorized && Boolean(rpcRegistry?.allowsUnauthenticated(url.pathname));
    if (!authorized && !isPublicModuleRoute) {
      finish(401, { error: "unauthorized" });
      return;
    }

    if (url.pathname.startsWith("/api/v1/addons")) {
      await addonHandler(req, res);
      return;
    }

    if (url.pathname === "/api/v1/permits/nodes") {
      await nodesHandler(req, res);
      return;
    }

    if (/^\/api\/v1\/guilds\/[0-9]+\/config\/invalidate$/.test(url.pathname)) {
      await configHandler(req, res);
      return;
    }

    if (
      /^\/api\/v1\/guilds\/[0-9]+\/modules(?:\/[^/]+(?:\/state)?)?$/.test(
        url.pathname,
      )
    ) {
      await moduleHandler(req, res);
      return;
    }

    if (await settingsHandler(req, res)) return;

    if (await permitsHandler(req, res)) return;

    if (
      rpcRegistry &&
      (await rpcRegistry.dispatch(req, res, { token, logger }))
    ) {
      return;
    }

    if (url.pathname.startsWith("/api/v1/guilds/")) {
      await guildHandler(req, res);
      return;
    }

    await statusHandler(req, res);
  };
}
