import type { DbHelpers } from "@lumi/db";
import type { Logger } from "@lumi/foundation";
import type { HealthMonitor } from "@lumi/observability";
import type { PermitRepository } from "@lumi/permits";
import type { DistributedScheduler } from "@lumi/scheduler";
import type * as Ui from "@lumi/ui";
import type { ScopedDataAccessor, ScopedDataStore } from "./data.js";
import type {
  AutocompleteInteraction,
  ChatInputCommandInteraction,
  Client,
  PermissionFlagsBits,
  PermissionResolvable,
  RESTPostAPIApplicationCommandsJSONBody,
  SlashCommandBuilder,
  SlashCommandOptionsOnlyBuilder,
  SlashCommandSubcommandsOnlyBuilder,
} from "discord.js";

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
