import type { IncomingMessage, ServerResponse } from "node:http";
import type { NamespacedCache } from "@lumi/cache";
import type { DatabaseServices } from "@lumi/db";
import type { HealthMonitor, Logger } from "@lumi/observability";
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
  read(guildId: string, key: string): Promise<unknown>;
  save(guildId: string, key: string, value: unknown): Promise<void>;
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
  expiresAt?: Date;
  channelId?: string;
  messageId?: string;
  metadata?: Record<string, unknown>;
}

export interface ModlogCloseCaseInput {
  guildId: string;
  caseId: string;
  reason?: string;
  /** Refuse to close when the case no longer expires at or before this instant. */
  expiresBefore?: Date;
}

export interface ModlogExpiredCasesInput {
  action: string;
  before: Date;
  limit?: number;
  afterId?: string;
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
  closeCase(input: ModlogCloseCaseInput): Promise<ModlogCaseRecord | null>;
  listExpiredCases(
    input: ModlogExpiredCasesInput,
  ): Promise<ModlogCaseRecord[]>;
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

export interface ModuleLockService {
  readonly distributed: boolean;
  takeLock(key: string, ttlMs: number): Promise<(() => Promise<void>) | null>;
  setNx(key: string, value: string, ttlMs: number): Promise<boolean>;
  getString(key: string): Promise<string | null>;
}

export interface ShopPerkPurchase {
  guildId: string;
  userId: string;
  purchaseId: string;
  expiresAt: number | null;
  quantity: number;
}

export type ShopPerkGrantResult =
  | { ok: true; detail?: string }
  | { ok: false; detail: string };

export interface ShopPerkDefinition {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly defaultPrice?: number;
  readonly defaultDurationDays?: number;
  grant(purchase: ShopPerkPurchase): Promise<ShopPerkGrantResult>;
  revoke?(purchase: ShopPerkPurchase): Promise<void>;
}

export interface ModuleShopService {
  register(perk: ShopPerkDefinition): () => void;
  get(key: string): ShopPerkDefinition | undefined;
  list(): ShopPerkDefinition[];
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
  db: DatabaseServices;
  locks: ModuleLockService;
  data: ScopedDataStore;
  cache?: NamespacedCache<unknown>;
  paths?: ModulePaths;
  capabilities?: ModuleCapabilityRegistry;
  shop?: ModuleShopService;
  modlog?: ModuleModlogService;
  rpc?: ModuleRpcService;
  readonly moduleName?: string;
}

export type { ScopedDataAccessor, ScopedDataStore };

export interface AddonServices extends Omit<ModuleServices, "db"> {
  db: Pick<ModuleServices["db"], "cache">;
}

export interface CommandDefinition<S = ModuleServices> {
  data:
    | SlashCommandBuilder
    | SlashCommandOptionsOnlyBuilder
    | SlashCommandSubcommandsOnlyBuilder;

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
  timeoutMs?: number;
}

export type ComponentInteraction =
  MessageComponentInteraction | ModalSubmitInteraction;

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
  onLoad?: (services: ModuleServices) => Promise<Disposer[]>;
  onUnload?: (services: ModuleServices) => Promise<void>;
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
