import { handleHubInteraction, moduleCommands, PermitPanel } from "@lumi/admin";
import {
  configureDatabase,
  connectDatabase,
  disconnectDatabase,
} from "@lumi/db";
import { AddonManager } from "@lumi/downloader";
import { errorMessage } from "@lumi/module-kit";
import { createModuleLoader } from "@lumi/module-runtime";
import {
  gatewayGuilds,
  gatewayLatencySeconds,
  logger,
  type MetricsServer,
  modulesLoaded,
  schedulerJobsRunning,
  shardsOnline,
  shardsTotal,
  startMetricsServer,
} from "@lumi/observability";
import { createRedisClient } from "@lumi/redis";
import * as ui from "@lumi/ui";
import { Client, PermissionFlagsBits } from "discord.js";
import { version as BOT_VERSION } from "../package.json";
import { createAboutCommand } from "./core/about.js";
import { createAddonNotifier } from "./core/addonNotify.js";
import { createAdminCommand } from "./core/admin.js";
import { registerClientEvents } from "./core/clientEvents.js";
import { getProductionClientOptions } from "./core/cluster/clientOptions.js";
import { ClusterIpc } from "./core/cluster/ipc.js";
import { closeSharedRedisClient } from "./core/cluster/redis.js";
import { ClusterRegistry } from "./core/cluster/registry.js";
import {
  getShardListForCluster,
  parseShardList,
} from "./core/cluster/shards.js";
import { createCommandPolicyCommand } from "./core/commandPolicy.js";
import { createCommandSync } from "./core/commandSync.js";
import { createPingCommand } from "./core/commands.js";
import type { BotServices } from "./core/contracts.js";
import { createDataLifecycleService } from "./core/dataLifecycle.js";
import { loadEnv } from "./core/env.js";
import { createErrorStore } from "./core/errorStore.js";
import { createGuildSync } from "./core/guildSync.js";
import { registerCoreHealthChecks } from "./core/health.js";
import { createHelpCommand } from "./core/help.js";
import { boot, shutdown } from "./core/lifecycle.js";
import { ModuleManager } from "./core/ModuleManager.js";
import { createModuleConfigService } from "./core/moduleConfig.js";
import {
  CapabilityRegistry,
  CommandRegistry,
  ComponentRegistry,
  ModuleHost,
} from "./core/modules.js";
import {
  createOwnerCommands,
  handleOwnerComponent,
} from "./core/ownerCommands.js";
import { redisOptionsFromEnv } from "./core/redis.js";
import { createRpcServer } from "./core/rpc.js";
import { createRpcRouter, RpcRouteRegistry } from "./core/rpcRouter.js";
import { createCoreServices } from "./core/services.js";
import { ShopPerkRegistry } from "./core/shopPerks.js";
import { createShutdownCoordinator } from "./core/shutdown.js";

const env = loadEnv();
const shutdownCoordinator = createShutdownCoordinator(
  logger,
  env.shutdownTimeoutMs,
);

async function main(): Promise<void> {
  const clusterId = env.shard.clusterId;
  const totalShards = env.shard.totalShards;
  const shardsPerCluster = env.shard.shardsPerCluster;
  const isClustered = totalShards > 1 || env.shard.clusterIdExplicit;
  const assignedShards = env.shard.shardList
    ? parseShardList(env.shard.shardList, totalShards)
    : isClustered
      ? getShardListForCluster(clusterId, totalShards, shardsPerCluster)
      : undefined;

  if (isClustered && (!assignedShards || assignedShards.length === 0)) {
    throw new Error(
      `No shards assigned to cluster ${clusterId} (TOTAL_SHARDS=${totalShards}, SHARDS_PER_CLUSTER=${shardsPerCluster}` +
        `${env.shard.shardList ? `, SHARDS=${env.shard.shardList}` : ""}). ` +
        "Check the shard layout before starting this process.",
    );
  }

  logger.info(
    isClustered
      ? `Starting Lumi v2 (Cluster ${clusterId}, shards: [${(assignedShards ?? [0]).join(", ")}], total: ${totalShards})...`
      : "Starting Lumi v2...",
  );

  const redis = createRedisClient(
    redisOptionsFromEnv({ REDIS_URL: env.redisUrl }),
  );
  shutdownCoordinator.add({ name: "redis", action: () => redis.quit() });
  redis.on("error", (error) =>
    logger.error("Redis error", { error: error.message }),
  );
  await redis.connect();
  logger.info("Connected to Redis");

  const clusterRegistry = new ClusterRegistry(redis);
  const clusterIpc = new ClusterIpc(clusterId, redis);
  await clusterIpc.start();
  logger.info("Cluster IPC started");

  shutdownCoordinator.installSignalHandlers();
  shutdownCoordinator.add({
    name: "cluster-registry",
    action: () => clusterRegistry.unregister(clusterId),
  });
  shutdownCoordinator.add({
    name: "cluster-ipc",
    action: () => clusterIpc.close(),
  });
  shutdownCoordinator.add({
    name: "coordination-redis",
    action: () => closeSharedRedisClient(),
  });

  configureDatabase({ poolMax: env.databasePoolSize });
  await connectDatabase();
  shutdownCoordinator.add({
    name: "database",
    action: () => disconnectDatabase(),
  });
  logger.info("Connected to Database");

  const client = new Client(
    getProductionClientOptions({
      shards: assignedShards,
      shardCount: isClustered ? totalShards : undefined,
      leanMemory: env.leanMemory,
    }),
  );
  shutdownCoordinator.add({ name: "discord", action: () => shutdown(client) });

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

  const coreServices = createCoreServices({
    redis,
    clusterId,
    cacheNamespace: env.cacheNamespace,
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
    cacheRoot,
    db,
  } = coreServices;
  shutdownCoordinator.add({
    name: "invalidation",
    action: () => coreServices.invalidation.close(),
  });
  shutdownCoordinator.add({
    name: "cache",
    action: () => cacheRoot.close(),
  });

  const moduleLoader = createModuleLoader({ botVersion: BOT_VERSION });
  moduleLoader.addRoot("modules", "bundled");
  moduleLoader.addRoot("data/addons", "addon");

  const errorStore = createErrorStore(redis);

  process.on("unhandledRejection", (error) => {
    logger.error("Unhandled rejection", { error });
    void errorStore.record({ error, source: "unhandledRejection" });
  });
  process.on("uncaughtException", (error) => {
    logger.error("Uncaught exception", { error });
    void errorStore
      .record({ error, source: "uncaughtException" })
      .finally(() => shutdownCoordinator.run().finally(() => process.exit(1)));
  });

  registerCoreHealthChecks({
    healthMonitor,
    prisma,
    redis,
    client,
    moduleLoader,
    cacheRoot,
    scheduler,
    clusterId,
  });

  const registry = new CommandRegistry();
  const components = new ComponentRegistry();
  const capabilities = new CapabilityRegistry();
  const rpcRegistry = new RpcRouteRegistry();
  const shop = new ShopPerkRegistry();
  const modlogCaseTypes = new Map();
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
    db,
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
    capabilities,
    rpcRegistry,
    shop,
    modlogCaseTypes,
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
    syncCommands: () => commandSync.syncAll(),
    invalidation: coreServices.invalidation,
  });
  shutdownCoordinator.add({
    name: "modules",
    action: () => host.unloadAll(),
  });
  shutdownCoordinator.add({
    name: "scheduler",
    action: () => scheduler.stop(),
  });
  const baseRpcPort = env.rpc.port;
  const rpcPort =
    clusterId > 0 && env.clusterPortOffset
      ? baseRpcPort + clusterId
      : baseRpcPort;
  const rpcHost = env.rpc.host;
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
      token: env.rpc.token ?? undefined,
      rateLimit: env.rpc.rateLimit,
      getSyncGuildCommands: () => syncGuildCommands,
      configCache: coreServices.configCache,
      configService: coreServices.configService,
      invalidation: coreServices.invalidation,
      rpcRegistry,
      clusterRegistry,
      clusterIpc,
      redis,
    }),
  });
  await rpc.start();
  shutdownCoordinator.add({ name: "rpc", action: () => rpc.stop() });
  logger.info("RPC server listening", { port: rpcPort });

  let metricsServer: MetricsServer | undefined;
  if (env.metrics.enabled) {
    const baseMetricsPort = env.metrics.port;
    const metricsPort =
      clusterId > 0 && env.clusterPortOffset
        ? baseMetricsPort + clusterId
        : baseMetricsPort;
    metricsServer = startMetricsServer(
      metricsPort,
      () => client.isReady(),
      logger,
      {
        onScrape: () => {
          gatewayGuilds.set(client.guilds.cache.size);
          const pingMs = client.ws.ping;
          if (Number.isFinite(pingMs) && pingMs >= 0) {
            gatewayLatencySeconds.set(pingMs / 1000);
          }
          const shardMap = client.ws.shards;
          shardsTotal.set(shardMap.size);
          let online = 0;
          for (const shard of shardMap.values()) {
            if (shard.status === 0) online += 1;
          }
          shardsOnline.set(online);
          modulesLoaded.set(moduleLoader.listAll().length);
          schedulerJobsRunning.set(scheduler.status().running);
        },
      },
    );
    shutdownCoordinator.add({
      name: "metrics",
      action: () => metricsServer?.stop(),
    });
    shutdownCoordinator.add({
      name: "drain",
      action: () => metricsServer?.setDraining(true),
    });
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

  scheduler.register({
    name: "module-data-retention",
    cron: "*/5 * * * *",
    handler: async () => {
      const deleted = await db.moduleData.sweepExpired();
      if (deleted > 0) {
        logger.debug("module_data retention sweep removed expired rows", {
          deleted,
        });
      }
    },
  });

  host.addStatic([
    ...moduleCommands,
    createAboutCommand({
      client,
      prisma,
      redis,
      clusterRegistry,
      moduleLoader,
    }),
    createPingCommand({ client, prisma }),
    createCommandPolicyCommand({ registry, configService }),
    createHelpCommand({
      registry,
      loader: moduleLoader,
      permits: permitRepo,
      configService,
    }),
    createAdminCommand({
      registry,
      loader: moduleLoader,
      permits: permitRepo,
      configService,
    }),
    ...createOwnerCommands({
      client,
      prisma,
      cache: db.cache,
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
  await guildSync.seedModuleEnablement(
    discovered.map((module) => module.manifest),
  );
  await host.load(discovered);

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
      new PermitPanel({
        permitRepo,
        guildId,
        interaction,
        moduleLoader,
        config: configService,
      }),
    handleComponentInteraction: async (interaction, botServices) => {
      if (interaction.isButton()) {
        if (
          await handleOwnerComponent(interaction, { client, dataLifecycle })
        ) {
          return true;
        }
      }
      return handleHubInteraction(interaction, botServices);
    },
  });

  await boot({ token: env.botToken, client });
  logger.info("Lumi v2 is ready!");
}

main().catch(async (error) => {
  logger.error("Fatal error", {
    error,
    message: errorMessage(error),
    stack: error instanceof Error ? error.stack : undefined,
  });
  await shutdownCoordinator.run();
  process.exit(1);
});
