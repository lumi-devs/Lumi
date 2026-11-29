export type {
  EconomyFailureReason,
  EconomyGuard,
  EconomyOperationResult,
} from "@lumi/db";

import type { ChatInputCommandInteraction } from "discord.js";
import type {
  CommandDefinition,
  ComponentHandlerDefinition,
  ListenerDefinition,
  ModuleDataLifecycle,
  ModuleRpcRoute,
  ModuleServices,
  TaskDefinition,
} from "./types.js";

export type { ConfigField } from "@lumi/module-runtime";

export interface ModuleDefinition {
  name: string;
  displayName: string;
  emoji: string;
  description: string;
  version: string;
  config: unknown;
  dataLifecycle?: ModuleDataLifecycle;
  commands: readonly CommandDefinition[];
  components?: readonly ComponentHandlerDefinition[];
  rpcRoutes?: readonly ModuleRpcRoute[];
  listeners: readonly ListenerDefinition[];
  tasks: readonly TaskDefinition[];
  permitNodes?: readonly string[];
  onLoad: (services: ModuleServices) => Promise<Disposer[]>;
  onUnload: (services: ModuleServices) => Promise<void>;
  onReady?: (services: ModuleServices) => Promise<void>;
  onCommandError?: (
    error: unknown,
    interaction: ChatInputCommandInteraction,
    services: ModuleServices,
  ) => Promise<boolean>;
  dependencies?: Readonly<Record<string, string>>;
  requirements?: readonly string[];
  conflicts?: readonly string[];
}

export type Disposer = () => void | Promise<void>;

export function defineModule<T extends ModuleDefinition>(def: T): T {
  return def;
}

export * from "./data.js";
export * from "./helpers.js";
export * from "./lock.js";
export * from "./permissions.js";
export * from "./types.js";
