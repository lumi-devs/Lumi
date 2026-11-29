import type { AddonRuntime } from "@lumi/downloader";
import {
  type CommandDefinition,
  type ModuleServices,
  createScopedDataStore,
} from "@lumi/module-kit";
import type { LoadedModule, ModuleLoader } from "@lumi/module-runtime";
import type { InvalidationBus } from "@lumi/redis";
import type {
  Client,
  RESTPostAPIApplicationCommandsJSONBody,
} from "discord.js";
import type { BotServices } from "./contracts.js";

export type BuiltinCommandDefinition = CommandDefinition<BotServices>;

export interface RegisteredModuleCommand extends CommandDefinition<ModuleServices> {
  module: string;
}

export interface RegisteredBuiltinCommand extends CommandDefinition<BotServices> {
  module: null;
}

export type RegisteredCommand =
  RegisteredModuleCommand | RegisteredBuiltinCommand;

type RuntimeListener = (...args: unknown[]) => Promise<void>;

export function commandPayloadForGuild(
  registry: CommandRegistry,
  loader: Pick<ModuleLoader, "isActive">,
  guildId: string,
): RESTPostAPIApplicationCommandsJSONBody[] {
  return registry
    .all()
    .filter(
      (command) =>
        !command.prefixOnly &&
        (command.module === null || loader.isActive(guildId, command.module)),
    )
    .map((command) => command.data.toJSON());
}

export interface ModuleHostLogger {
  info(message: string, meta?: unknown): void;
  warn(message: string, meta?: unknown): void;
  error(message: string, meta?: unknown): void;
}

export function servicesForModule(
  services: BotServices,
  moduleName?: string | null,
): ModuleServices {
  const view: ModuleServices = {
    client: services.client,
    permits: services.permits,
    config: services.configService,
    moduleConfig: services.moduleConfig,
    ui: services.ui,
    scheduler: services.scheduler,
    observability: services.observability,
    modules: services.modules,
    helpers: services.helpers,
    discord: services.discord,
    data:
      moduleName && services.helpers?.moduleData
        ? createScopedDataStore(services.helpers.moduleData, moduleName)
        : undefined,
  };
  return moduleName == null ? view : { ...view, moduleName };
}

export class CommandRegistry {
  private readonly commands = new Map<string, RegisteredCommand>();
  private readonly aliases = new Map<string, RegisteredCommand>();

  add(command: RegisteredCommand): boolean {
    const name = command.data.name.toLowerCase();
    if (this.commands.has(name)) return false;

    this.commands.set(name, command);
    for (const alias of command.aliases ?? []) {
      const key = alias.toLowerCase();
      if (this.commands.has(key) || this.aliases.has(key)) continue;
      this.aliases.set(key, command);
    }
    return true;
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
  services: BotServices;
  logger: ModuleHostLogger;
  syncCommands: () => Promise<void>;
  invalidation?: Pick<InvalidationBus, "subscribe">;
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
    if (typeof value.message?.guildId === "string") return value.message.guildId;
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
  private readonly disposers = new Map<string, Array<() => void>>();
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
  private unsubscribeInvalidation?: () => void;

  constructor(options: ModuleHostOptions) {
    this.options = options;
    this.unsubscribeInvalidation = options.invalidation?.subscribe(
      "modules",
      (keys) => {
        for (const key of keys) {
          const [guildId, moduleName, flag] = key.split(":");
          if (!guildId || !moduleName || (flag !== "0" && flag !== "1")) {
            continue;
          }
          void this.options.loader
            .setEnabled(moduleName, guildId, flag === "1")
            .catch((error) => {
              this.options.logger.error(
                "Failed to apply module invalidation",
                { guildId, moduleName, error },
              );
            });
        }
      },
    );
  }

  addStatic(commands: BuiltinCommandDefinition[]): void {
    for (const command of commands) {
      this.options.registry.add({ ...command, module: null });
    }
  }

  async load(discovered: LoadedModule[]): Promise<LoadedModule[]> {
    const loaded = await this.options.loader.loadAll(
      discovered,
      servicesForModule(this.options.services),
    );
    for (const module of loaded) {
      this.attach(module);
    }
    await this.options.syncCommands();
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
      servicesForModule(this.options.services),
    );
    if (!loaded) {
      throw new Error(`Add-on "${name}" failed to load.`);
    }
    const disabledRows =
      await this.options.services.prisma?.guildModule.findMany({
        where: { module: loaded.manifest.name, enabled: false },
        select: { guildId: true },
      });
    if (disabledRows) {
      await Promise.all(
        disabledRows.map((row) =>
          this.options.loader.setEnabled(
            loaded.manifest.name,
            row.guildId,
            false,
          ),
        ),
      );
    }
    this.attach(loaded);
    await this.options.syncCommands();
  }

  has(name: string): boolean {
    return Boolean(this.options.loader.getModule(name));
  }

  async unmount(name: string): Promise<void> {
    const removed = await this.options.loader.unload(name);
    for (const module of removed) {
      this.detach(module.manifest.name);
    }
    await this.options.syncCommands();
  }

  async unloadAll(): Promise<void> {
    this.unsubscribeInvalidation?.();
    this.unsubscribeInvalidation = undefined;
    const names = this.options.loader
      .listAll()
      .map((module) => module.manifest.name);
    for (const name of names) {
      this.detach(name);
    }
    for (const [event, dispatcher] of this.eventDispatchers) {
      this.options.client.off(event, dispatcher);
    }
    this.eventListeners.clear();
    this.eventDispatchers.clear();
    this.disposers.clear();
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

    this.detach(target.manifest.name);
    await this.options.loader.reload(target.manifest.name);
    const loaded = this.options.loader.getModule(target.manifest.name);
    if (loaded) {
      const disabledRows =
        await this.options.services.prisma?.guildModule.findMany({
          where: { module: loaded.manifest.name, enabled: false },
          select: { guildId: true },
        });
      if (disabledRows) {
        await Promise.all(
          disabledRows.map((row) =>
            this.options.loader.setEnabled(
              loaded.manifest.name,
              row.guildId,
              false,
            ),
          ),
        );
      }
      this.attach(loaded);
    }
    await this.options.syncCommands();
  }

  private attach(module: LoadedModule): void {
    this.detach(module.manifest.name);

    const moduleName = module.manifest.name;
    const moduleServices = servicesForModule(this.options.services, moduleName);
    const disposers: Array<() => void> = [];
    for (const listener of module.definition.listeners ?? []) {
      const handler = listener.handler as RuntimeListener;
      const event = listener.event;
      const wrapped = (...args: unknown[]) => {
        const guildId = guildIdFrom(args);
        if (
          guildId &&
          !this.options.loader.isActive(guildId, module.manifest.name)
        ) {
          return;
        }
        void handler(...args, moduleServices).catch((error) =>
          this.options.logger.error(
            `[${moduleName}] listener ${event} failed:`,
            error,
          ),
        );
      };
      const binding = { once: Boolean(listener.once), handler: wrapped };
      this.addEventListener(event, binding);
      disposers.push(() => this.removeEventListener(event, binding));
    }
    this.disposers.set(moduleName, disposers);

    const scheduler = this.options.services.scheduler;
    for (const task of module.definition.tasks ?? []) {
      const jobName = `${moduleName}:${task.name}`;
      scheduler.register({
        name: jobName,
        cron: task.cron,
        timezone: task.timezone,
        handler: () => task.handler(moduleServices),
      });
      disposers.push(() => scheduler.unregister(jobName));
    }

    for (const command of module.definition.commands ?? []) {
      if (!this.options.registry.add({ ...command, module: moduleName })) {
        this.options.logger.warn(
          `Command /${command.data.name} from ${moduleName} collides with an existing command.`,
        );
      }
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

  private detach(name: string): void {
    for (const dispose of this.disposers.get(name) ?? []) {
      dispose();
    }
    this.disposers.delete(name);
    this.options.registry.removeModule(name);
  }
}
