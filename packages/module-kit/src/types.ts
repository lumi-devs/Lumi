import type { IncomingMessage, ServerResponse } from "node:http";
import type { NamespacedCache } from "@lumi/cache";
import type { DbHelpers } from "@lumi/db";
import type { Logger } from "@lumi/foundation";
import type { HealthMonitor } from "@lumi/observability";
import type { PermitRepository } from "@lumi/permits";
import type { DistributedScheduler } from "@lumi/scheduler";
import type * as Ui from "@lumi/ui";
import type {
  AutocompleteInteraction,
  ChatInputCommandInteraction,
  Client,
  MessageComponentInteraction,
  ModalSubmitInteraction,
  PermissionFlagsBits,
  PermissionResolvable,
  RESTPostAPIApplicationCommandsJSONBody,
  SlashCommandBuilder,
  SlashCommandOptionsOnlyBuilder,
  SlashCommandSubcommandsOnlyBuilder,
} from "discord.js";
import type { ScopedDataAccessor, ScopedDataStore } from "./data.js";

export interface ModuleConfigAccess {
  get(guildId: string, key: string): Promise<unknown>;
  set(guildId: string, key: string, value: unknown): Promise<void>;
  getAll(guildId: string): Promise<Record<string, unknown>>;
  update(
    guildId: string,
    key: string,
    updater: (value: unknown) => unknown,
  ): Promise<unknown>;
  reset(guildId: string, key: string): Promise<void>;
}

export interface ModuleRegistryAccess {
  isEnabled(guildId: string, moduleName: string): boolean;
}

export interface ModuleConfigService {
  read(guildId: string, moduleName: string, key?: string): Promise<unknown>;
  save(
    guildId: string,
    moduleName: string,
    key: string,
    value: unknown,
  ): Promise<void>;
}

export interface ModulePaths {
  dataDir: string;
  bundledDir?: string;
  resolveData(...parts: string[]): string;
}

export interface ModuleCapabilityRegistry {
  provide<T>(name: string, api: T, version?: string): () => void;
  get<T>(name: string): T | undefined;
  has(name: string): boolean;
}

export interface ModlogCaseTypeDefinition {
  name: string;
  defaultTitle: string;
  emoji?: string;
  color?: number;
}

export interface ModlogCreateCaseInput {
  guildId: string;
  action: string;
  targetId: string;
  moderatorId: string;
  reason?: string;
  durationMs?: number;
  metadata?: Record<string, unknown>;
}

export interface ModlogCaseRecord {
  id: string;
  caseNumber: number;
  guildId: string;
  action: string;
  targetId: string;
  moderatorId: string;
  reason?: string;
  createdAt: Date;
}

export interface ModuleModlogService {
  registerCaseType(definition: ModlogCaseTypeDefinition): void | Promise<void>;
  createCase(input: ModlogCreateCaseInput): Promise<ModlogCaseRecord | null>;
}

export interface ModuleRpcContext {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  pathname: string;
  method: string;
  params: Record<string, string>;
  finish(status: number, body: unknown): void;
  readJsonBody(timeoutMs?: number): Promise<unknown>;
}

export interface ModuleRpcRoute<S = ModuleServices> {
  path: string | RegExp;
  method?: string | readonly string[];
  auth?: boolean;
  handler: (ctx: ModuleRpcContext, services: S) => Promise<void> | void;
}

export interface ModuleRpcService {
  registerRoute(route: ModuleRpcRoute<ModuleServices>): () => void;
}

export interface ModuleInvalidationService {
  invalidate(namespace: string, keys: string[]): Promise<void>;
}

export interface ModuleServices {
  discord: { PermissionFlagsBits: typeof PermissionFlagsBits };
  permits: PermitRepository;
  config: ModuleConfigAccess;
  moduleConfig: ModuleConfigService;
  ui: typeof Ui;
  scheduler: DistributedScheduler;
  observability: { logger: Logger; healthMonitor?: HealthMonitor };
  client: Client;
  modules: ModuleRegistryAccess;
  helpers: DbHelpers;
  data?: ScopedDataStore;
  cache?: NamespacedCache<unknown>;
  invalidation?: ModuleInvalidationService;
  paths?: ModulePaths;
  capabilities?: ModuleCapabilityRegistry;
  modlog?: ModuleModlogService;
  rpc?: ModuleRpcService;
  readonly moduleName?: string;
}

export type { ScopedDataAccessor, ScopedDataStore };

export type CommandData =
  | SlashCommandBuilder
  | SlashCommandOptionsOnlyBuilder
  | SlashCommandSubcommandsOnlyBuilder
  | CommandDataStub;

export interface CommandDataStub {
  readonly name: string;

  toJSON(): RESTPostAPIApplicationCommandsJSONBody;
}

export interface CommandDefinition<S = ModuleServices> {
  data: CommandData;

  execute: (
    interaction: ChatInputCommandInteraction,
    services: S,
  ) => Promise<void>;
  autocomplete?: (
    interaction: AutocompleteInteraction,
    services: S,
  ) => Promise<void>;
  aliases?: readonly string[];
  prefixOnly?: boolean;
  requiredPermit?: string;
  requiresAdmin?: boolean;
  ownerOnly?: boolean;
  guildOnly?: boolean;
  dmPermission?: boolean;
  defaultMemberPermissions?: bigint | null;
  botPermissions?: readonly PermissionResolvable[];
  userPermissions?: readonly PermissionResolvable[];
  cooldownSeconds?: number;
  concurrency?: number;
}

export type ComponentInteraction =
  | MessageComponentInteraction
  | ModalSubmitInteraction;

export interface ComponentHandlerDefinition<S = ModuleServices> {
  customIdPrefix?: string;
  customIdPattern?: RegExp;
  guildOnly?: boolean;
  requiresAdmin?: boolean;
  ownerOnly?: boolean;
  requiredPermit?: string;
  botPermissions?: readonly PermissionResolvable[];
  userPermissions?: readonly PermissionResolvable[];
  cooldownSeconds?: number;
  handler: (interaction: ComponentInteraction, services: S) => Promise<void>;
}

export interface ListenerDefinition {
  event: string;

  handler: (...args: never[]) => Promise<void>;
  once?: boolean;
}

export interface TaskDefinition {
  name: string;
  cron: string;
  handler: (services: ModuleServices) => Promise<void>;
  timezone?: string;
}

export interface UserDataDeletionResult {
  deleted?: number;
  anonymised?: number;
  notes?: string[];
}

export interface ModuleDataLifecycle {
  exportUserData?: (
    services: ModuleServices,
    guildId: string,
    userId: string,
  ) => Promise<unknown>;
  deleteUserData?: (
    services: ModuleServices,
    guildId: string,
    userId: string,
  ) => Promise<UserDataDeletionResult | undefined>;
}
