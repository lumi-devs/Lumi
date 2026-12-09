import type { NamespacedCache } from "@lumi/cache";
import { DefaultPrefix, TTL } from "@lumi/module-kit";
import type { Prisma, PrismaClient } from "@prisma/client";

export type GuildSettings = Record<string, unknown>;

const MaxConfigAttempts = 5;
const ModlogChannelSection = "security";

const asSettings = (value: unknown): GuildSettings =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as GuildSettings)
    : {};

function isRetryableConfigConflict(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return false;
  }
  const { code } = error as { code?: unknown };
  return code === "P2002" || code === "P2034";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) {
    return value;
  }
  Object.freeze(value);
  for (const nested of Object.values(value)) {
    deepFreeze(nested);
  }
  return value;
}

export interface ConfigServiceOptions {
  readonly prisma: PrismaClient;
  readonly cache?: NamespacedCache<GuildSettings>;
  readonly defaults?: Readonly<Record<string, unknown>>;
}

/**
 * Frozen-by-default guild configuration.
 *
 * Reads share one frozen view per cached database object, so hot paths (prefix
 * resolution, permit checks, module guards) perform no cloning. Mutations read
 * the row inside a Serializable transaction, change a fresh copy, and drop the
 * cache entry; the next read builds a new frozen view.
 */
export class ConfigService {
  private readonly defaults = new Map<string, unknown>();
  private views = new WeakMap<GuildSettings, GuildSettings>();

  constructor(private readonly options: ConfigServiceOptions) {
    for (const [key, value] of Object.entries(options.defaults ?? {})) {
      this.registerDefaults(key, value);
    }
  }

  registerDefaults(key: string, value: unknown): void {
    this.defaults.set(key, deepFreeze(structuredClone(value)));
    this.views = new WeakMap();
  }

  private async load(guildId: string): Promise<GuildSettings> {
    const guild = await this.options.prisma.guild.findUnique({
      where: { id: guildId },
      select: { settings: true },
    });
    return asSettings(guild?.settings);
  }

  private view(settings: GuildSettings): GuildSettings {
    const existing = this.views.get(settings);
    if (existing) return existing;

    const merged: GuildSettings = { ...settings };
    for (const [key, fallback] of this.defaults) {
      const stored = settings[key];
      if (stored === undefined) {
        merged[key] = fallback;
      } else if (isPlainObject(stored) && isPlainObject(fallback)) {
        merged[key] = Object.freeze({ ...fallback, ...stored });
      } else {
        merged[key] = stored;
      }
    }

    const frozen = deepFreeze(merged);
    this.views.set(settings, frozen);
    return frozen;
  }

  private async read(guildId: string): Promise<GuildSettings> {
    const settings = this.options.cache
      ? await this.options.cache.getOrLoad(
          guildId,
          TTL.guildConfig,
          () => this.load(guildId),
        )
      : await this.load(guildId);
    return this.view(asSettings(settings));
  }

  private async mutate(
    guildId: string,
    mutate: (settings: GuildSettings) => GuildSettings,
  ): Promise<GuildSettings> {
    for (let attempt = 1; attempt <= MaxConfigAttempts; attempt++) {
      try {
        const settings = await this.options.prisma.$transaction(
          async (tx) => {
            const guild = await tx.guild.findUnique({
              where: { id: guildId },
              select: { settings: true },
            });
            const next = mutate(structuredClone(asSettings(guild?.settings)));
            const value = next as Prisma.InputJsonValue;
            await tx.guild.upsert({
              where: { id: guildId },
              update: { settings: value },
              create: { id: guildId, settings: value },
            });
            return next;
          },
          { isolationLevel: "Serializable" },
        );
        await this.options.cache?.delete(guildId);
        return settings;
      } catch (error) {
        if (
          attempt === MaxConfigAttempts ||
          !isRetryableConfigConflict(error)
        ) {
          throw error;
        }
      }
    }
    throw new Error("Failed to update guild configuration");
  }

  async getAll(guildId: string): Promise<GuildSettings> {
    return this.read(guildId);
  }

  async get(guildId: string, key: string): Promise<unknown> {
    const settings = await this.read(guildId);
    return settings[key];
  }

  async set(guildId: string, key: string, value: unknown): Promise<void> {
    await this.update(guildId, key, () => value);
  }

  async update(
    guildId: string,
    key: string,
    updater: (value: unknown) => unknown,
  ): Promise<unknown> {
    const settings = await this.mutate(guildId, (current) => {
      current[key] = updater(current[key]);
      return current;
    });
    return settings[key];
  }

  async reset(guildId: string, key: string): Promise<void> {
    await this.mutate(guildId, (settings) => {
      delete settings[key];
      return settings;
    });
  }

  async replaceAll(guildId: string, settings: GuildSettings): Promise<void> {
    await this.mutate(guildId, () => structuredClone(settings));
  }
}

/**
 * Core guild-settings defaults. Registered on every ConfigService that core
 * wiring creates, so a read always produces a typed shape for these keys while
 * unknown module keys pass through untouched.
 */
export const CoreConfigDefaults: Readonly<Record<string, unknown>> =
  Object.freeze({
    prefix: DefaultPrefix,
    enforcePermits: false,
    logChannels: Object.freeze({
      message: null,
      moderation: null,
      security: null,
      audit: null,
    }),
    [ModlogChannelSection]: Object.freeze({ logChannelId: null }),
    commands: Object.freeze({
      disabled: Object.freeze([]),
      channels: Object.freeze({}),
      silent: true,
    }),
    channels: Object.freeze({
      ignored: Object.freeze([]),
      ignoredCategories: Object.freeze([]),
      autoDeleteResponses: 0,
    }),
  });

export function registerCoreConfigDefaults(config: ConfigService): void {
  for (const [key, value] of Object.entries(CoreConfigDefaults)) {
    config.registerDefaults(key, value);
  }
}
