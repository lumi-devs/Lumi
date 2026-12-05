import { handleHubInteraction, moduleCommands, PermitPanel } from "@lumi/admin";
import { isMusicEnabled } from "@lumi/audio";
import {
  ClusterIpc,
  ClusterRegistry,
  getShardListForCluster,
  parseShardList,
} from "@lumi/clustering";
import {
  boot,
  createAboutCommand,
  createAddonNotifier,
  createClient,
  createCoreServices,
  createDataLifecycleService,
  createErrorStore,
  createGuildSync,
  createHelpCommand,
  createOwnerCommands,
  createPingCommand,
  createRpcRouter,
  createRpcServer,
  errorMessage,
  logger,
  ModuleManager,
  redisOptionsFromEnv,
  registerClientEvents,
  registerShutdownHandlers,
  shutdown,
} from "@lumi/core";
import { connectDatabase, disconnectDatabase } from "@lumi/db";
import { AddonManager } from "@lumi/downloader";
import { createModuleLoader } from "@lumi/module-runtime";
import { type MetricsServer, startMetricsServer } from "@lumi/observability";
import { createRedisClient } from "@lumi/redis";
import * as ui from "@lumi/ui";
import { PermissionFlagsBits } from "discord.js";
import { createCommandSync } from "./core/commandSync.js";
import type { BotServices } from "./core/contracts.js";
import { createModuleConfigService } from "./core/moduleConfig.js";
import {
  CapabilityRegistry,
  CommandRegistry,
  ComponentRegistry,
  ModuleHost,
} from "./core/modules.js";
import { RpcRouteRegistry } from "./core/rpcRouter.js";
import { adminRegistry } from "./admin/panel/registry.js";
async function main(): Promise<void> {
  const clusterId = Number.parseInt(
    process.env.CLUSTER_ID ?? process.env.LUMI_CLUSTER_ID ?? "0",
    10,
  );
  const totalShards = Number.parseInt(
    process.env.TOTAL_SHARDS ?? process.env.SHARD_COUNT ?? "1",
    10,
  );
  const shardsPerCluster = Number.parseInt(
    process.env.SHARDS_PER_CLUSTER ?? "25",
    10,
  );
  const isClustered = totalShards > 1 || process.env.CLUSTER_ID !== undefined;
  const assignedShards = process.env.SHARDS
    ? parseShardList(process.env.SHARDS, totalShards)
    : isClustered
      ? getShardListForCluster(clusterId, totalShards, shardsPerCluster)
      : undefined;

  logger.info(
    isClustered
      ? `Starting Lumi v2 (Cluster ${clusterId}, shards: [${(assignedShards ?? [0]).join(", ")}], total: ${totalShards})...`
      : "Starting Lumi v2...",
  );

  const redis = createRedisClient(redisOptionsFromEnv());
  redis.on("error", (error) =>
    logger.error("Redis error", { error: error.message }),
  );
  await redis.connect();
  logger.info("Connected to Redis");

  const clusterRegistry = new ClusterRegistry(redis);
  const clusterIpc = new ClusterIpc(clusterId, redis);
  await clusterIpc.start();

  await connectDatabase();
  logger.info("Connected to Database");

  const client = createClient({
    shards: assignedShards,
    shardCount: isClustered ? totalShards : undefined,
    leanMemory: process.env.LEAN_MEMORY !== "false",
  });
  const coreServices = createCoreServices({ client, redis });
  clusterIpc.registerHandler("GET_GUILD_INFO", (data) => {
    if (!data || typeof data !== "object" || !("guildId" in data)) return null;
    const guildId = typeof data.guildId === "string" ? data.guildId : null;
    if (!guildId) return null;
    const guild = client.guilds.cache.get(guildId);
    if (!guild) return null;
    return {
      id: guild.id,
      name: guild.name,
      icon: guild.icon,
      memberCount: guild.memberCount,
    };
  });

  clusterRegistry.startHeartbeat(() => {
    const guilds = Array.from(client.guilds.cache.values());
    const memberCount = guilds.reduce(
      (sum: number, g: { memberCount?: number | null }) =>
        sum + (g.memberCount ?? 0),
      0,
    );
    return {
      clusterId,
      shardIds: assignedShards ?? [0],
      totalShards,
      guildCount: guilds.length,
      memberCount,
      ping: Math.max(0, Math.round(client.ws.ping)),
      memoryBytes: process.memoryUsage().rss,
      uptimeSec: Math.round(process.uptime()),
      status: client.isReady() ? "ready" : "connecting",
      updatedAt: Date.now(),
    };
  });
  const {
    prisma,
    permits: permitRepo,
    configService,
    scheduler,
    healthMonitor,
    helpers,
  } = coreServices;
  const errorStore = createErrorStore(redis);

  process.on("unhandledRejection", (error) => {
    logger.error("Unhandled rejection", { error });
    void errorStore.record({ error, source: "unhandledRejection" });
  });
  process.on("uncaughtException", (error) => {
    logger.error("Uncaught exception", { error });
    void errorStore
      .record({ error, source: "uncaughtException" })
      .finally(() => process.exit(1));
  });

  healthMonitor.register({
    name: "postgres",
    check: async () => {
      try {
        await prisma.$queryRaw`SELECT 1`;
        return { healthy: true, details: "connected" };
      } catch (error) {
        return {
          healthy: false,
          details: error instanceof Error ? error.message : "query failed",
        };
      }
    },
  });
  healthMonitor.register({
    name: "redis",
    check: async () => ({
      healthy: redis.status === "ready",
      details: redis.status,
    }),
  });
  healthMonitor.register({
    name: "discord",
    check: async () => ({
      healthy: client.isReady(),
      details: client.user?.tag ?? "not ready",
    }),
  });

  const moduleLoader = createModuleLoader();
  moduleLoader.addRoot("modules", "bundled");
  moduleLoader.addRoot("data/addons", "addon");

  const registry = new CommandRegistry();
  const components = new ComponentRegistry();
  const capabilities = new CapabilityRegistry();
  const rpcRegistry = new RpcRouteRegistry();
  const commandSync = createCommandSync({
    client,
    registry,
    moduleLoader,
    logger,
  });
  const syncGuildCommands = commandSync.syncGuild;

  const moduleManager = new ModuleManager(
    moduleLoader,
    prisma,
    commandSync.syncGuild,
    coreServices.invalidation,
  );
  const guildSync = createGuildSync({
    prisma,
    permits: permitRepo,
    moduleLoader,
    logger,
  });

  let host!: ModuleHost;

  const addonManager = new AddonManager({
    prisma,
    redis,
    logger,
    notify: createAddonNotifier(client),
    runtime: () => host,
  });

  const services: BotServices = {
    client,
    redis,
    prisma,
    helpers,
    configService,
    permits: permitRepo,
    scheduler,
    moduleLoader,
    moduleManager,
    addons: addonManager,
    moduleConfig: createModuleConfigService({
      config: configService,
    }),
    modules: {
      isEnabled: (guildId, moduleName) =>
        moduleLoader.isEnabled(guildId, moduleName),
    },
    ui,
    discord: { PermissionFlagsBits },
    observability: { healthMonitor, logger },
    cacheRoot: coreServices.cacheRoot,
    invalidation: coreServices.invalidation,
    capabilities,
    rpcRegistry,
  };

  host = new ModuleHost({
    client,
    loader: moduleLoader,
    registry,
    components,
    capabilities,
    rpcRegistry,
    services,
    logger,
    onAdminContribution: (moduleName, admin) =>
      adminRegistry.registerModuleAdmin(moduleName, admin),
    syncCommands: () => commandSync.syncAll(),
    invalidation: coreServices.invalidation,
  });
  const baseRpcPort = Number.parseInt(process.env.RPC_HTTP_PORT ?? "8091", 10);
  const rpcPort =
    clusterId > 0 && process.env.CLUSTER_PORT_OFFSET !== "false"
      ? baseRpcPort + clusterId
      : baseRpcPort;
  const rpcHost = process.env.RPC_HTTP_HOST ?? "127.0.0.1";
  const loopbackHosts = new Set(["127.0.0.1", "localhost", "::1"]);
  if (!loopbackHosts.has(rpcHost) && !process.env.RPC_INTERNAL_TOKEN) {
    throw new Error(
      `RPC_INTERNAL_TOKEN is required when binding RPC server to non-loopback host "${rpcHost}".`,
    );
  }
  const rpc = createRpcServer({
    port: rpcPort,
    host: rpcHost,
    logger,
    handler: createRpcRouter({
      client,
      prisma,
      healthMonitor,
      moduleLoader,
      addons: addonManager,
      permits: permitRepo,
      logger,
      token: process.env.RPC_INTERNAL_TOKEN,
      getSyncGuildCommands: () => syncGuildCommands,
      configCache: coreServices.configCache,
      invalidation: coreServices.invalidation,
      rpcRegistry,
      clusterRegistry,
      clusterIpc,
      totalShards,
      shardsPerCluster,
    }),
  });
  await rpc.start();
  logger.info("RPC server listening", { port: rpcPort });

  let metricsServer: MetricsServer | undefined;
  if (process.env.METRICS_ENABLED !== "false") {
    const baseMetricsPort = Number.parseInt(
      process.env.METRICS_PORT ?? "9090",
      10,
    );
    const metricsPort =
      clusterId > 0 && process.env.CLUSTER_PORT_OFFSET !== "false"
        ? baseMetricsPort + clusterId
        : baseMetricsPort;
    metricsServer = startMetricsServer(
      metricsPort,
      () => client.isReady(),
      logger,
    );
  }

  const dataLifecycle = createDataLifecycleService({
    loader: moduleLoader,
    services,
  });

  scheduler.register({
    name: "addons-autoupdate",
    cron: "* * * * *",
    handler: async () => {
      await addonManager.autoUpdate();
    },
  });

  host.addStatic([
    ...moduleCommands,
    createAboutCommand({
      client,
      prisma,
      redis,
      moduleLoader,
      clusterRegistry,
    }),
    createPingCommand({ client, prisma }),
    createHelpCommand({
      registry,
      loader: moduleLoader,
      permits: permitRepo,
      configService,
      client,
    }),
    ...createOwnerCommands({
      client,
      prisma,
      cache: helpers.cache,
      configService,
      dataLifecycle,
      errorStore,
      reloadModule: async (name: string) => {
        await host.reload(name);
      },
      listModules: () => moduleLoader.listAll().map((m) => m.manifest.name),
    }),
  ]);

  const discovered = await moduleLoader.discover();
  const activeModules = isMusicEnabled()
    ? discovered
    : discovered.filter((m) => m.manifest.name !== "audio");
  await host.load(activeModules);

  registerClientEvents({
    client,
    registry,
    components,
    moduleLoader,
    services,
    logger,
    errorStore,
    commandSync,
    guildSync,
    scheduler,
    trackModuleTask: (moduleName, promise) =>
      host.trackInFlight(moduleName, promise),
    onReady: () => host.notifyReady(),
    createPermitPanel: (guildId, interaction) =>
      new PermitPanel({ permitRepo, guildId, interaction, moduleLoader }),
    handleComponentInteraction: handleHubInteraction,
  });

  await boot({ token: process.env.BOT_TOKEN ?? "", client });
  logger.info("Lumi v2 is ready!");

  registerShutdownHandlers(logger, [
    { name: "drain", action: () => metricsServer?.setDraining(true) },
    { name: "scheduler", action: () => scheduler.stop() },
    { name: "rpc", action: () => rpc.stop() },
    { name: "modules", action: () => host.unloadAll() },
    { name: "discord", action: () => shutdown(client) },
    { name: "metrics", action: () => metricsServer?.stop() },
    { name: "config", action: () => configService.close() },
    { name: "invalidation", action: () => coreServices.invalidation.close() },
    { name: "database", action: () => disconnectDatabase() },
    { name: "cluster-ipc", action: () => clusterIpc.close() },
    {
      name: "cluster-registry",
      action: () => clusterRegistry.unregister(clusterId),
    },
    { name: "redis", action: () => redis.quit() },
  ]);
}

main().catch((error) => {
  logger.error("Fatal error", {
    error,
    message: errorMessage(error),
    stack: error instanceof Error ? error.stack : undefined,
  });
  process.exit(1);
});
