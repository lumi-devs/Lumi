export type {
  EconomyFailureReason,
  EconomyGuard,
  EconomyOperationResult,
} from "@lumi/db/economy";

import type { ModuleDefinition } from "@lumi/module-contracts";

export type {
  CommandDefinition,
  ComponentHandlerDefinition,
  ConfigField,
  Disposer,
  ListenerDefinition,
  ModuleDataLifecycle,
  ModuleDefinition,
  ModuleManifest,
  ModuleRpcRoute,
  ModuleServices,
  ModuleShopService,
  ShopPerkDefinition,
  ShopPerkGrantResult,
  ShopPerkPurchase,
  TaskDefinition,
} from "@lumi/module-contracts";

export function defineModule<T extends ModuleDefinition>(def: T): T {
  return def;
}

export * from "./constants.js";
export * from "./data.js";
export * from "./errors.js";
export * from "./filters.js";
export * from "./helpers.js";
export * from "./lock.js";
export * from "./permissions.js";
export * from "./regex.js";
export * from "./types.js";
