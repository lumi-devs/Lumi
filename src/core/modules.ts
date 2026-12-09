import { resolve, sep } from "node:path";
import type { ModerationCaseKind } from "@lumi/db/moderation";
import { type AddonRuntime, validateAddon } from "@lumi/downloader";
import {
  type CommandDefinition,
  type ComponentHandlerDefinition,
  createLocalLocks,
  createModuleLocks,
  createScopedDataStore,
  type Disposer,
  type ModlogCaseRecord,
  type ModlogCaseTypeDefinition,
  type ModlogCloseCaseInput,
  type ModlogCreateCaseInput,
  type ModlogExpiredCasesInput,
  type ModuleCapabilityRegistry,
  type ModuleModlogService,
  type ModulePaths,
  type ModuleServices,
} from "@lumi/module-kit";
import type { LoadedModule, ModuleLoader } from "@lumi/module-runtime";
import type { Logger } from "@lumi/observability";
import type { InvalidationBus } from "@lumi/redis";
import { Prisma } from "@prisma/client";
import type {
  Client,
  RESTPostAPIApplicationCommandsJSONBody,
} from "discord.js";
import type { BotServices } from "./contracts.js";
import type { RpcRouteRegistry } from "./rpcRouter.js";

export type BuiltinCommandDefinition = CommandDefinition<BotServices>;

export interface RegisteredModuleCommand extends CommandDefinition<ModuleServices> {
  module: string;
}

export interface RegisteredBuiltinCommand extends CommandDefinition<BotServices> {
  module: null;
}

export type RegisteredCommand =
  RegisteredModuleCommand | RegisteredBuiltinCommand;

export interface RegisteredComponent extends ComponentHandlerDefinition<ModuleServices> {
  module: string;
}

type RuntimeListener = (...args: unknown[]) => Promise<void>;

const DefaultDrainTimeoutMs = 5_000;
const MaxCaseNumberAttempts = 5;
const BuiltinModerationKinds = new Set([
  "ban",
  "unban",
  "kick",
  "timeout",
  "warn",
  "note",
  "softban",
  "quarantine",
  "unquarantine",
  "voice",
  "unvoice",
]);

const sharedModlogCaseTypes = new Map<
  string,
  { definition: ModlogCaseTypeDefinition; owner?: string }
>();

export class CapabilityRegistry {
  private readonly entries = new Map<
    string,
    { api: unknown; version?: string; owner?: string }
  >();

  provide<T>(
    name: string,
    api: T,
    version?: string,
    owner?: string,
  ): () => void {
    this.entries.set(name, { api, version, owner });
    return () => {
      const current = this.entries.get(name);
      if (current?.api === api) {
        this.entries.delete(name);
      }
    };
  }

  get<T>(name: string): T | undefined {
    return this.entries.get(name)?.api as T | undefined;
  }

  has(name: string): boolean {
    return this.entries.has(name);
  }

  removeModule(moduleName: string): void {
    for (const [name, entry] of this.entries) {
      if (entry.owner === moduleName) {
        this.entries.delete(name);
      }
    }
  }

  forModule(moduleName?: string | null): ModuleCapabilityRegistry {
    const owner = moduleName ?? undefined;
    return {
      provide: <T>(name: string, api: T, version?: string) =>
        this.provide(name, api, version, owner),
      get: <T>(name: string) => this.get<T>(name),
      has: (name: string) => this.has(name),
    };
  }
}

export class ComponentRegistry {
  private readonly entries: RegisteredComponent[] = [];

  add(component: RegisteredComponent): void {
    if (!component.customIdPrefix && !component.customIdPattern) {
      throw new Error(
        `Component handler in module "${component.module}" must specify customIdPrefix or customIdPattern.`,
      );
    }
    const normalized: RegisteredComponent = component.customIdPattern
      ? {
          ...component,
          customIdPattern: new RegExp(
            component.customIdPattern.source,
            component.customIdPattern.flags.replace(/[gy]/g, ""),
          ),
        }
      : component;
    this.entries.push(normalized);
    this.entries.sort((a, b) => {
      const aLen = a.customIdPrefix?.length ?? -1;
      const bLen = b.customIdPrefix?.length ?? -1;
      return bLen - aLen;
    });
  }

  removeModule(moduleName: string): void {
    for (let i = this.entries.length - 1; i >= 0; i--) {
      if (this.entries[i]?.module === moduleName) {
        this.entries.splice(i, 1);
      }
    }
  }

  match(customId: string): RegisteredComponent | undefined {
    for (const entry of this.entries) {
      if (entry.customIdPrefix && customId.startsWith(entry.customIdPrefix)) {
        return entry;
      }
      if (entry.customIdPattern?.test(customId)) {
        return entry;
      }
    }
    return undefined;
  }

  all(): RegisteredComponent[] {
    return [...this.entries];
  }

  get size(): number {
    return this.entries.length;
  }
}

export function commandPayloadForGuild(
  registry: CommandRegistry,
  loader: Pick<ModuleLoader, "isEnabled">,
  guildId: string,
): RESTPostAPIApplicationCommandsJSONBody[] {
  return registry
    .all()
    .filter(
      (command) =>
        !command.prefixOnly &&
        (command.module === null || loader.isEnabled(guildId, command.module)),
    )
    .map((command) => command.data.toJSON());
}

export interface ModuleHostLogger {
  info(message: string, meta?: unknown): void;
  warn(message: string, meta?: unknown): void;
  error(message: string, meta?: unknown): void;
}

function createModulePaths(moduleName: string): ModulePaths {
  const safeName = moduleName.replace(/[^a-zA-Z0-9._-]/g, "_");
  if (!safeName || safeName === "." || safeName === "..") {
    throw new Error(`Invalid module name for data path: "${moduleName}"`);
  }
  const dataDir = resolve(process.cwd(), "data", "modules", safeName);
  return {
    dataDir,
    resolveData(...parts: string[]): string {
      const target = resolve(dataDir, ...parts);
      if (target !== dataDir && !target.startsWith(`${dataDir}${sep}`)) {
        throw new Error(
          `Path traversal detected in module "${moduleName}": ${parts.join("/")}`,
        );
      }
      return target;
    },
  };
}

function createModuleLogger(baseLogger: Logger, moduleName: string): Logger {
  const maybeChild = (
    baseLogger as unknown as {
      child?: (bindings: Record<string, unknown>) => Logger;
    }
  ).child;
  if (typeof maybeChild === "function") {
    return maybeChild.call(baseLogger, { module: moduleName });
  }

  const withModuleMeta = (meta?: unknown) =>
    meta && typeof meta === "object" && !Array.isArray(meta)
      ? { module: moduleName, ...(meta as Record<string, unknown>) }
      : meta !== undefined
        ? { module: moduleName, meta }
        : { module: moduleName };

  return {
    debug(message: string, meta?: unknown): void {
      baseLogger.debug(`[${moduleName}] ${message}`, withModuleMeta(meta));
    },
    info(message: string, meta?: unknown): void {
      baseLogger.info(`[${moduleName}] ${message}`, withModuleMeta(meta));
    },
    warn(message: string, meta?: unknown): void {
      baseLogger.warn(`[${moduleName}] ${message}`, withModuleMeta(meta));
    },
    error(message: string, meta?: unknown): void {
      baseLogger.error(`[${moduleName}] ${message}`, withModuleMeta(meta));
    },
  };
}

const ModlogChannelSection = "security";

async function resolveGuildModlogChannelId(
  services: BotServices,
  guildId: string,
): Promise<string | null> {
  const settings = await services.configService.getAll(guildId);
  const section = settings[ModlogChannelSection];
  if (!section || typeof section !== "object" || Array.isArray(section)) {
    return null;
  }
  const value = (section as { logChannelId?: unknown }).logChannelId;
  return typeof value === "string" && value.length > 0 ? value : null;
}

interface ModerationCaseRow {
  id: string;
  caseNumber: number;
  guildId: string;
  type: string;
  targetId: string;
  moderatorId: string;
  reason: string | null;
  createdAt: Date;
}

async function postModlogCard(
  services: BotServices,
  guildId: string,
  title: string,
  lines: string[],
): Promise<void> {
  let channelId: string | null = null;
  try {
    channelId = await resolveGuildModlogChannelId(services, guildId);
  } catch (error) {
    services.observability?.logger?.warn?.(
      "Could not read the modlog channel for this guild",
      { guildId, error },
    );
  }
  if (!channelId || !services.client?.channels?.fetch || !services.ui?.makeCard) {
    return;
  }
  const channel = await services.client.channels
    .fetch(channelId)
    .catch(() => null);
  if (!channel?.isTextBased() || !("send" in channel)) return;
  try {
    const card = services.ui.makeCard("info", title, lines);
    await channel
      .send(services.ui.cardCreateOptions(card))
      .catch(() => undefined);
  } catch (error) {
    services.observability?.logger?.warn?.("modlog card could not be sent", {
      guildId,
      error,
    });
  }
}

function caseDurationSeconds(durationMs: number | undefined): number | null {
  if (durationMs === undefined) return null;
  return Math.max(0, Math.round(durationMs / 1000));
}

function toModlogRecord(created: ModerationCaseRow): ModlogCaseRecord {
  return {
    id: created.id,
    caseNumber: created.caseNumber,
    guildId: created.guildId,
    action: created.type,
    targetId: created.targetId,
    moderatorId: created.moderatorId,
    reason: created.reason ?? undefined,
    createdAt: created.createdAt,
  };
}

async function createCustomCase(
  services: BotServices,
  input: ModlogCreateCaseInput,
): Promise<ModerationCaseRow> {
  const caseType = input.action.toUpperCase();
  for (let attempt = 0; attempt < MaxCaseNumberAttempts; attempt++) {
    const latest = await services.prisma.moderationCase.findFirst({
      where: { guildId: input.guildId },
      orderBy: { caseNumber: "desc" },
      select: { caseNumber: true },
    });
    const caseNumber = (latest?.caseNumber ?? 0) + 1;
    try {
      return await services.prisma.moderationCase.create({
        data: {
          guildId: input.guildId,
          caseNumber,
          type: caseType,
          targetId: input.targetId,
          moderatorId: input.moderatorId,
          reason: input.reason ?? null,
          messageId: input.messageId ?? null,
          channelId: input.channelId ?? null,
          duration: caseDurationSeconds(input.durationMs),
          expiresAt: input.expiresAt ?? null,
          metadata: input.metadata as Prisma.InputJsonValue | undefined,
          active: true,
        },
      });
    } catch (error) {
      const conflict =
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002";
      if (!conflict || attempt === MaxCaseNumberAttempts - 1) {
        throw error;
      }
    }
  }
  throw new Error("Failed to allocate a moderation case number");
}

function createModuleModlog(
  services: BotServices,
  caseTypes: Map<
    string,
    { definition: ModlogCaseTypeDefinition; owner?: string }
  >,
  moduleName?: string,
): ModuleModlogService {
  return {
    registerCaseType(definition: ModlogCaseTypeDefinition): void {
      caseTypes.set(definition.name.toUpperCase(), {
        definition,
        owner: moduleName,
      });
    },
    async createCase(
      input: ModlogCreateCaseInput,
    ): Promise<ModlogCaseRecord | null> {
      const normalizedAction = input.action.toLowerCase();
      const created = BuiltinModerationKinds.has(normalizedAction)
        ? await services.db.moderation.create({
            guildId: input.guildId,
            kind: normalizedAction as ModerationCaseKind,
            targetId: input.targetId,
            moderatorId: input.moderatorId,
            reason: input.reason ?? null,
            messageId: input.messageId ?? null,
            channelId: input.channelId ?? null,
            duration: caseDurationSeconds(input.durationMs),
            expiresAt: input.expiresAt ?? null,
            metadata: input.metadata as Prisma.InputJsonValue | undefined,
          })
        : await createCustomCase(services, input);

      const typeDef = caseTypes.get(created.type.toUpperCase())?.definition;
      const prefix = typeDef?.emoji ? `${typeDef.emoji} ` : "";
      await postModlogCard(
        services,
        input.guildId,
        `${prefix}${typeDef?.defaultTitle ?? created.type} · Case #${created.caseNumber}`,
        [
          `**Target:** <@${created.targetId}> (\`${created.targetId}\`)`,
          `**Moderator:** <@${created.moderatorId}> (\`${created.moderatorId}\`)`,
          ...(created.reason ? [`**Reason:** ${created.reason}`] : []),
        ],
      );

      return toModlogRecord(created);
    },
    async closeCase(
      input: ModlogCloseCaseInput,
    ): Promise<ModlogCaseRecord | null> {
      const existing = await services.prisma.moderationCase.findFirst({
        where: { id: input.caseId, guildId: input.guildId, active: true },
      });
      if (!existing) return null;
      if (
        input.expiresBefore &&
        (!existing.expiresAt || existing.expiresAt > input.expiresBefore)
      ) {
        return null;
      }
      const claimed = await services.prisma.moderationCase.updateMany({
        where: {
          id: existing.id,
          guildId: input.guildId,
          active: true,
          ...(input.expiresBefore
            ? { expiresAt: { lte: input.expiresBefore } }
            : {}),
        },
        data: { active: false },
      });
      if (claimed.count === 0) return null;
      const closed = await services.prisma.moderationCase.findUnique({
        where: { id: existing.id },
      });
      if (!closed) return null;
      await postModlogCard(
        services,
        input.guildId,
        `Case #${closed.caseNumber} closed`,
        [
          `**Target:** <@${closed.targetId}> (\`${closed.targetId}\`)`,
          `**Type:** ${closed.type}`,
          ...(input.reason ? [`**Reason:** ${input.reason}`] : []),
        ],
      );
      return toModlogRecord(closed);
    },
    async listExpiredCases(
      input: ModlogExpiredCasesInput,
    ): Promise<ModlogCaseRecord[]> {
      const limit = Math.min(500, Math.max(1, Math.floor(input.limit ?? 100)));
      const rows = await services.prisma.moderationCase.findMany({
        where: {
          type: input.action.toUpperCase(),
          active: true,
          expiresAt: { lte: input.before },
          ...(input.afterId ? { id: { gt: input.afterId } } : {}),
        },
        orderBy: { id: "asc" },
        take: limit,
      });
      return rows.map(toModlogRecord);
    },
  };
}

function isZodSchema(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { safeParse?: unknown }).safeParse === "function" &&
    typeof (value as { parse?: unknown }).parse === "function"
  );
}

/**
 * A module that publishes config fields must declare the Zod schema that
 * writes are validated against. Without it the settings RPC would have to
 * guess a shape, and two writers could persist different config builds.
 */
export function assertModuleConfigSchema(
  module: Pick<LoadedModule, "manifest" | "definition">,
): void {
  const fields = module.manifest.configFields ?? [];
  if (fields.length === 0) return;
  if (!isZodSchema(module.definition.config)) {
    throw new Error(
      `Module "${module.manifest.name}" declares ${fields.length} config field(s) in its manifest but its definition has no Zod config schema.`,
    );
  }
}

export function servicesForModule(
  services: BotServices,
  moduleName?: string | null,
  origin: "bundled" | "addon" = "bundled",
): ModuleServices {
  const logger =
    moduleName && services.observability?.logger
      ? createModuleLogger(services.observability.logger, moduleName)
      : services.observability?.logger;

  const observability = services.observability
    ? {
        ...services.observability,
        logger: logger ?? services.observability.logger,
      }
    : services.observability;

  const cache =
    moduleName && services.cacheRoot
      ? services.cacheRoot.namespace(`mod:${moduleName}`)
      : undefined;

  const paths = moduleName ? createModulePaths(moduleName) : undefined;
  const capabilities = services.capabilities?.forModule(moduleName);
  const shop = services.shop?.forModule(moduleName);
  const modlog = createModuleModlog(
    services,
    sharedModlogCaseTypes,
    moduleName ?? undefined,
  );

  const view = {
    client: services.client,
    permits: services.permits,
    config: services.configService,
    moduleConfig: services.moduleConfig,
    ui: services.ui,
    scheduler: services.scheduler,
    observability,
    modules: services.modules,
    db: services.db,
    locks: services.db?.cache
      ? createModuleLocks(services.db.cache)
      : createLocalLocks(),
    discord: services.discord,
    cache,
    paths,
    capabilities,
    shop,
    modlog,
    ...(moduleName != null ? { moduleName } : {}),
  } as unknown as ModuleServices;

  if (moduleName && services.rpcRegistry) {
    const rpcRegistry = services.rpcRegistry;
    view.rpc = {
      registerRoute: (route) =>
        rpcRegistry.register(route, { module: moduleName, services: view }),
    };
  }

  if (origin === "addon") {
    if (services.db) {
      view.db = { cache: services.db.cache } as ModuleServices["db"];
    }
  }

  if (moduleName && services.db?.moduleData) {
    view.data = createScopedDataStore(
      services.db.moduleData,
      moduleName,
      view,
    );
  }

  return view;
}

function describeOwner(module: string | null): string {
  return module === null ? "the bot core" : `module "${module}"`;
}

export class CommandRegistry {
  private readonly commands = new Map<string, RegisteredCommand>();
  private readonly aliases = new Map<string, RegisteredCommand>();

  add(command: RegisteredCommand): void {
    const name = command.data.name.toLowerCase();
    const existing = this.commands.get(name);
    if (existing) {
      throw new Error(
        `Duplicate command /${name}: already registered by ${describeOwner(existing.module)} and cannot be registered by ${describeOwner(command.module)}.`,
      );
    }

    this.commands.set(name, command);
    for (const alias of command.aliases ?? []) {
      const key = alias.toLowerCase();
      if (this.commands.has(key) || this.aliases.has(key)) continue;
      this.aliases.set(key, command);
    }
  }

  removeModule(moduleName: string): void {
    for (const [name, command] of this.commands) {
      if (command.module === moduleName) this.commands.delete(name);
    }
    for (const [alias, command] of this.aliases) {
      if (command.module === moduleName) this.aliases.delete(alias);
    }
  }

  get(name: string): RegisteredCommand | undefined {
    const key = name.toLowerCase();
    return this.commands.get(key) ?? this.aliases.get(key);
  }

  all(): RegisteredCommand[] {
    return Array.from(this.commands.values());
  }

  payload(): RESTPostAPIApplicationCommandsJSONBody[] {
    return this.all()
      .filter((command) => !command.prefixOnly)
      .map((command) => command.data.toJSON());
  }

  get size(): number {
    return this.commands.size;
  }

  get aliasCount(): number {
    return this.aliases.size;
  }
}

export interface ModuleHostOptions {
  client: Client;
  loader: ModuleLoader;
  registry: CommandRegistry;
  components?: ComponentRegistry;
  capabilities?: CapabilityRegistry;
  rpcRegistry?: RpcRouteRegistry;
  services: BotServices;
  logger: ModuleHostLogger;
  syncCommands: () => Promise<void>;
  invalidation?: Pick<InvalidationBus, "subscribe">;
  drainTimeoutMs?: number;
}

function guildIdFrom(args: unknown[]): string | null {
  for (const arg of args) {
    if (typeof arg !== "object" || arg === null) continue;
    const value = arg as {
      id?: unknown;
      guildId?: unknown;
      guild?: { id?: unknown };
      message?: { guildId?: unknown; guild?: { id?: unknown } };
      ownerId?: unknown;
      roles?: unknown;
    };
    if (typeof value.guildId === "string") return value.guildId;
    if (typeof value.guild?.id === "string") return value.guild.id;
    if (typeof value.message?.guildId === "string")
      return value.message.guildId;
    if (typeof value.message?.guild?.id === "string")
      return value.message.guild.id;
    if (
      typeof value.id === "string" &&
      ("ownerId" in value || "roles" in value)
    ) {
      return value.id;
    }
  }
  return null;
}

export class ModuleHost implements AddonRuntime {
  private readonly disposers = new Map<string, Disposer[]>();
  private readonly inFlight = new Map<string, Set<Promise<unknown>>>();
  private readonly readyNotified = new Set<string>();
  private readonly eventListeners = new Map<
    string,
    Array<{
      once: boolean;
      handler: (...args: unknown[]) => void;
    }>
  >();
  private readonly eventDispatchers = new Map<
    string,
    (...args: unknown[]) => void
  >();
  private readonly options: ModuleHostOptions;
  private readonly components: ComponentRegistry;
  private readonly capabilities: CapabilityRegistry;
  private readonly rpcRegistry?: RpcRouteRegistry;
  private unsubscribeInvalidation?: () => void;

  constructor(options: ModuleHostOptions) {
    this.options = options;
    this.components = options.components ?? new ComponentRegistry();
    this.capabilities =
      options.capabilities ??
      options.services.capabilities ??
      new CapabilityRegistry();
    this.rpcRegistry = options.rpcRegistry ?? options.services.rpcRegistry;

    options.loader.setAddonValidator(validateAddon);

    const loaderWithResolver = options.loader as unknown as {
      setServicesResolver?: (
        fn: (name: string, origin: "bundled" | "addon") => ModuleServices,
      ) => void;
    };
    if (typeof loaderWithResolver.setServicesResolver === "function") {
      loaderWithResolver.setServicesResolver((name, origin) =>
        this.servicesFor(name, origin),
      );
    }

    this.unsubscribeInvalidation = options.invalidation?.subscribe((keys) => {
      for (const key of keys) {
        const [scope, guildId, moduleName, flag] = key.split(":");
        if (scope !== "modules" || !guildId || !moduleName) continue;
        if (flag !== "0" && flag !== "1") continue;
        void this.options.loader
          .setEnabled(moduleName, guildId, flag === "1")
          .catch((error) => {
            this.options.logger.error("Failed to apply module invalidation", {
              guildId,
              moduleName,
              error,
            });
          });
      }
    });
  }

  private servicesFor(
    moduleName?: string | null,
    origin: "bundled" | "addon" = "bundled",
  ): ModuleServices {
    const baseServices: BotServices = {
      ...this.options.services,
      capabilities: this.capabilities,
      rpcRegistry: this.rpcRegistry,
    };
    return servicesForModule(baseServices, moduleName, origin);
  }

  private async syncCommandsIfReady(): Promise<void> {
    if (!this.options.client.isReady()) return;
    await this.options.syncCommands();
  }

  trackInFlight(moduleName: string, promise: Promise<unknown>): void {
    let set = this.inFlight.get(moduleName);
    if (!set) {
      set = new Set();
      this.inFlight.set(moduleName, set);
    }
    set.add(promise);
    void promise
      .catch(() => undefined)
      .finally(() => {
        set.delete(promise);
        if (set.size === 0 && this.inFlight.get(moduleName) === set) {
          this.inFlight.delete(moduleName);
        }
      });
  }

  private async drainInFlight(moduleName: string): Promise<void> {
    const pending = this.inFlight.get(moduleName);
    if (!pending || pending.size === 0) return;

    const timeoutMs = this.options.drainTimeoutMs ?? DefaultDrainTimeoutMs;
    await Promise.race([
      Promise.allSettled(Array.from(pending)),
      new Promise<void>((resolveDrain) => {
        const timer = setTimeout(resolveDrain, timeoutMs);
        timer.unref();
      }),
    ]);
  }

  private async invokeOnReady(module: LoadedModule): Promise<void> {
    const name = module.manifest.name;
    if (this.readyNotified.has(name)) return;
    const onReady = module.definition.onReady;
    if (!onReady) return;
    this.readyNotified.add(name);
    const execution = Promise.resolve()
      .then(() => onReady(this.servicesFor(name)))
      .catch((error) => {
        this.options.logger.error(`[${name}] onReady hook failed:`, error);
      });
    this.trackInFlight(name, execution);
    await execution;
  }

  async notifyReady(): Promise<void> {
    await Promise.allSettled(
      this.options.loader.listAll().map((module) => this.invokeOnReady(module)),
    );
  }

  addStatic(commands: BuiltinCommandDefinition[]): void {
    for (const command of commands) {
      this.options.registry.add({ ...command, module: null });
    }
  }

  async load(discovered: LoadedModule[]): Promise<LoadedModule[]> {
    const { loaded } = await this.options.loader.loadAll(
      discovered,
      this.servicesFor(),
    );
    for (const module of loaded) {
      await this.attach(module);
    }
    await this.syncCommandsIfReady();
    return loaded;
  }

  async mount(name: string): Promise<void> {
    const discovered = await this.options.loader.discover();
    const target = discovered.find((module) => module.manifest.name === name);
    if (!target) {
      throw new Error(`Add-on "${name}" was not discovered.`);
    }

    const loaded = await this.options.loader.loadOne(
      target,
      this.servicesFor(),
    );
    await this.attach(loaded);
    if (this.options.client.isReady?.()) {
      await this.invokeOnReady(loaded);
    }
    await this.syncCommandsIfReady();
  }

  has(name: string): boolean {
    return Boolean(this.options.loader.getModule(name));
  }

  private collectUnloadOrder(rootName: string): string[] {
    const loaded = this.options.loader.listAll?.() ?? [];
    if (!loaded.some((mod) => mod.manifest.name === rootName)) {
      return [rootName];
    }

    const dependentsByModule = new Map<string, Set<string>>();
    for (const mod of loaded) {
      for (const dep of Object.keys(mod.manifest.dependencies ?? {})) {
        let set = dependentsByModule.get(dep);
        if (!set) {
          set = new Set();
          dependentsByModule.set(dep, set);
        }
        set.add(mod.manifest.name);
      }
    }

    const toUnload = new Set<string>([rootName]);
    const queue = [rootName];
    while (queue.length > 0) {
      const current = queue.shift()!;
      for (const dependent of dependentsByModule.get(current) ?? []) {
        if (!toUnload.has(dependent)) {
          toUnload.add(dependent);
          queue.push(dependent);
        }
      }
    }

    const visited = new Set<string>();
    const visiting = new Set<string>();
    const order: string[] = [];
    const visit = (modName: string): void => {
      if (
        visited.has(modName) ||
        visiting.has(modName) ||
        !toUnload.has(modName)
      ) {
        return;
      }
      visiting.add(modName);
      for (const dependent of dependentsByModule.get(modName) ?? []) {
        if (toUnload.has(dependent)) {
          visit(dependent);
        }
      }
      visiting.delete(modName);
      visited.add(modName);
      order.push(modName);
    };

    visit(rootName);
    return order;
  }

  async unmount(name: string): Promise<void> {
    const order = this.collectUnloadOrder(name);
    for (const moduleName of order) {
      await this.detach(moduleName);
      await this.drainInFlight(moduleName);
    }
    const removed = await this.options.loader.unload(name);
    for (const module of removed) {
      if (!order.includes(module.manifest.name)) {
        await this.detach(module.manifest.name);
        await this.drainInFlight(module.manifest.name);
      }
    }
    await this.syncCommandsIfReady();
  }

  async unloadAll(): Promise<void> {
    this.unsubscribeInvalidation?.();
    this.unsubscribeInvalidation = undefined;
    const names = this.options.loader
      .listAll()
      .map((module) => module.manifest.name);
    for (const name of names) {
      await this.detach(name);
      await this.drainInFlight(name);
    }
    for (const [event, dispatcher] of this.eventDispatchers) {
      this.options.client.off(event, dispatcher);
    }
    this.eventListeners.clear();
    this.eventDispatchers.clear();
    this.disposers.clear();
    this.inFlight.clear();
    for (const name of names) {
      try {
        await this.options.loader.unload(name);
      } catch (error) {
        this.options.logger.error("Failed to unload module", {
          module: name,
          error,
        });
      }
    }
  }

  async reload(name: string): Promise<void> {
    const target = this.options.loader.getModule(name);
    if (!target) return;

    await this.detach(target.manifest.name);
    await this.drainInFlight(target.manifest.name);
    await this.options.loader.reload(target.manifest.name);
    const loaded = this.options.loader.getModule(target.manifest.name);
    if (loaded) {
      await this.attach(loaded);
      if (this.options.client.isReady?.()) {
        await this.invokeOnReady(loaded);
      }
    }
    await this.syncCommandsIfReady();
  }

  private async attach(module: LoadedModule): Promise<void> {
    assertModuleConfigSchema(module);
    await this.detach(module.manifest.name);

    const moduleName = module.manifest.name;
    const moduleServices = this.servicesFor(moduleName);
    const disposers: Disposer[] = [];
    for (const listener of module.definition.listeners ?? []) {
      const handler = listener.handler as RuntimeListener;
      const event = listener.event;
      const wrapped = (...args: unknown[]) => {
        const guildId = guildIdFrom(args);
        if (
          guildId &&
          !this.options.loader.isEnabled(guildId, module.manifest.name)
        ) {
          return;
        }
        const execution = handler(...args, moduleServices).catch((error) =>
          this.options.logger.error(
            `[${moduleName}] listener ${event} failed:`,
            error,
          ),
        );
        this.trackInFlight(moduleName, execution);
      };
      const binding = { once: Boolean(listener.once), handler: wrapped };
      this.addEventListener(event, binding);
      disposers.push(() => this.removeEventListener(event, binding));
    }

    const scheduler = this.options.services.scheduler;
    /**
     * Task contract: the scheduler runs every due job on every replica and the
     * job name plus lock are cluster-scoped, so a handler must iterate only the
     * guilds this process can see (`client.guilds.cache`, its own shard set)
     * and never assume it is the only replica running the task.
     */
    for (const task of module.definition.tasks ?? []) {
      const jobName = `${moduleName}:${task.name}`;
      scheduler.register({
        name: jobName,
        cron: task.cron,
        timezone: task.timezone,
        handler: () => {
          const execution = Promise.resolve(task.handler(moduleServices));
          this.trackInFlight(moduleName, execution);
          return execution;
        },
      });
      disposers.push(() => scheduler.unregister(jobName));
    }

    for (const component of module.definition.components ?? []) {
      this.components.add({ ...component, module: moduleName });
    }

    if (this.rpcRegistry) {
      for (const route of module.definition.rpcRoutes ?? []) {
        disposers.push(
          this.rpcRegistry.register(route, {
            module: moduleName,
            services: moduleServices,
          }),
        );
      }
    }

    this.disposers.set(moduleName, disposers);

    for (const command of module.definition.commands ?? []) {
      this.options.registry.add({ ...command, module: moduleName });
    }
  }

  private addEventListener(
    event: string,
    binding: {
      once: boolean;
      handler: (...args: unknown[]) => void;
    },
  ): void {
    const listeners = this.eventListeners.get(event) ?? [];
    listeners.push(binding);
    this.eventListeners.set(event, listeners);

    if (this.eventDispatchers.has(event)) return;
    const dispatcher = (...args: unknown[]) => {
      const current = this.eventListeners.get(event);
      if (!current) return;
      for (const entry of [...current]) {
        if (entry.once) this.removeEventListener(event, entry);
        entry.handler(...args);
      }
    };
    this.eventDispatchers.set(event, dispatcher);
    this.options.client.on(event, dispatcher);
  }

  private removeEventListener(
    event: string,
    binding: {
      once: boolean;
      handler: (...args: unknown[]) => void;
    },
  ): void {
    const listeners = this.eventListeners.get(event);
    if (!listeners) return;
    const index = listeners.indexOf(binding);
    if (index >= 0) listeners.splice(index, 1);
    if (listeners.length > 0) return;

    this.eventListeners.delete(event);
    const dispatcher = this.eventDispatchers.get(event);
    if (!dispatcher) return;
    this.eventDispatchers.delete(event);
    this.options.client.off(event, dispatcher);
  }

  private async detach(name: string): Promise<void> {
    this.readyNotified.delete(name);
    const disposers = this.disposers.get(name) ?? [];
    this.disposers.delete(name);
    for (const dispose of disposers) {
      try {
        await dispose();
      } catch (error) {
        this.options.logger.error(
          `[${name}] disposer failed during detach:`,
          error,
        );
      }
    }
    this.options.registry.removeModule(name);
    this.components.removeModule(name);
    this.capabilities.removeModule(name);
    this.options.services.shop?.removeModule(name);
    this.rpcRegistry?.removeModule(name);
    for (const [caseType, entry] of sharedModlogCaseTypes) {
      if (entry.owner === name) {
        sharedModlogCaseTypes.delete(caseType);
      }
    }
  }
}
