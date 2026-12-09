import type { NamespacedCache } from "@lumi/cache";
import type { DatabaseServices } from "@lumi/db";
import type { AddonManager } from "@lumi/downloader";
import type {
  ModlogCaseTypeDefinition,
  ModuleConfigService,
  ModuleRegistryAccess,
} from "@lumi/module-kit";
import type { ModuleLoader } from "@lumi/module-runtime";
import type { HealthMonitor, Logger } from "@lumi/observability";
import type { PermitRepository } from "@lumi/permits";
import type { DistributedScheduler } from "@lumi/scheduler";
import type * as Ui from "@lumi/ui";
import type { PrismaClient } from "@prisma/client";
import type { Client, PermissionFlagsBits } from "discord.js";
import type { Redis } from "ioredis";
import type { ConfigService } from "./ConfigService.js";
import type { ModuleManager } from "./ModuleManager.js";
import type { CapabilityRegistry } from "./modules.js";
import type { RpcRouteRegistry } from "./rpcRouter.js";
import type { ShopPerkRegistry } from "./shopPerks.js";

export const DefaultCommandTimeoutMs = 30_000;

export interface BotServices {
  readonly client: Client;
  readonly redis: Redis;
  readonly prisma: PrismaClient;
  readonly db: DatabaseServices;
  readonly configService: ConfigService;
  readonly permits: PermitRepository;
  readonly scheduler: DistributedScheduler;
  readonly moduleLoader: ModuleLoader;
  readonly moduleManager: ModuleManager;
  readonly addons: AddonManager;
  readonly moduleConfig: ModuleConfigService;
  readonly modules: ModuleRegistryAccess;
  readonly ui: typeof Ui;
  readonly discord: {
    readonly PermissionFlagsBits: typeof PermissionFlagsBits;
  };
  readonly observability: {
    readonly logger: Logger;
    readonly healthMonitor?: HealthMonitor;
  };
  readonly cacheRoot?: NamespacedCache<unknown>;
  readonly capabilities?: CapabilityRegistry;
  readonly rpcRegistry?: RpcRouteRegistry;
  readonly shop: ShopPerkRegistry;
  readonly modlogCaseTypes?: Map<
    string,
    { definition: ModlogCaseTypeDefinition; owner?: string }
  >;
}
