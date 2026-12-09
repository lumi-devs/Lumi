import type { NamespacedCache } from "@lumi/cache";
import type { PrismaClient } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import {
  ConfigService,
  type GuildSettings,
} from "../../src/core/ConfigService.js";

describe("ConfigService", () => {
  it("returns the same frozen view on repeated reads", async () => {
    const raw = { prefix: ",", nested: { enabled: true } };
    const mockPrisma = {
      guild: { findUnique: vi.fn().mockResolvedValue({ settings: raw }) },
    } as unknown as PrismaClient;
    const mockCache = {
      getOrLoad: vi.fn().mockResolvedValue(raw),
      delete: vi.fn(),
    } as unknown as NamespacedCache<GuildSettings>;

    const service = new ConfigService({ prisma: mockPrisma, cache: mockCache });

    const first = await service.getAll("123");
    const second = await service.getAll("123");

    expect(second).toBe(first);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.nested)).toBe(true);
    expect(() => {
      (first as Record<string, unknown>).prefix = "!";
    }).toThrow(TypeError);
    expect(mockPrisma.guild.findUnique).not.toHaveBeenCalled();
  });

  it("isolates mutations from objects returned by earlier reads", async () => {
    let stored: GuildSettings = { prefix: "," };
    const mockPrisma = {
      guild: {
        findUnique: vi.fn(async () => ({ settings: stored })),
      },
      $transaction: vi
        .fn()
        .mockImplementation(
          async (callback: (tx: unknown) => Promise<unknown>) => {
            const tx = {
              guild: {
                findUnique: async () => ({ settings: stored }),
                upsert: async (input: {
                  create: { settings: GuildSettings };
                }) => {
                  stored = input.create.settings;
                },
              },
            };
            return callback(tx);
          },
        ),
    } as unknown as PrismaClient;
    const mockCache = {
      getOrLoad: vi
        .fn()
        .mockImplementation(
          async (
            _key: string,
            _ttl: number,
            loader: () => Promise<unknown>,
          ) => loader(),
        ),
      delete: vi.fn().mockResolvedValue(undefined),
    } as unknown as NamespacedCache<GuildSettings>;

    const service = new ConfigService({ prisma: mockPrisma, cache: mockCache });

    const before = await service.getAll("123");
    await service.set("123", "prefix", "!");
    const after = await service.getAll("123");

    expect(before).not.toBe(after);
    expect(before.prefix).toBe(",");
    expect(after.prefix).toBe("!");
  });

  it("merges registered defaults without inventing unknown keys", async () => {
    const mockPrisma = {
      guild: {
        findUnique: vi.fn().mockResolvedValue({
          settings: {
            logChannels: { moderation: "111111111111111111" },
            customModule: { anything: true },
          },
        }),
      },
    } as unknown as PrismaClient;

    const service = new ConfigService({ prisma: mockPrisma });
    service.registerDefaults("prefix", ",");
    service.registerDefaults("logChannels", {
      message: null,
      moderation: null,
      security: null,
      audit: null,
    });

    const settings = await service.getAll("123");

    expect(settings.prefix).toBe(",");
    expect(settings.logChannels).toEqual({
      message: null,
      moderation: "111111111111111111",
      security: null,
      audit: null,
    });
    expect(settings.customModule).toEqual({ anything: true });
    expect(Object.isFrozen(settings.logChannels)).toBe(true);
    expect(settings).not.toHaveProperty("notRegistered");
  });

  it("drops the cached guild on mutate (the cache publishes the invalidation)", async () => {
    const mockPrisma = {
      $transaction: vi
        .fn()
        .mockImplementation(
          async (callback: (tx: unknown) => Promise<unknown>) => {
            const tx = {
              guild: {
                findUnique: vi
                  .fn()
                  .mockResolvedValue({ settings: { existing: true } }),
                upsert: vi.fn().mockResolvedValue({}),
              },
            };
            return callback(tx);
          },
        ),
    } as unknown as PrismaClient;

    const mockCache = {
      delete: vi.fn().mockResolvedValue(undefined),
      getOrLoad: vi.fn(),
      set: vi.fn(),
    } as unknown as NamespacedCache<GuildSettings>;

    const service = new ConfigService({
      prisma: mockPrisma,
      cache: mockCache,
    });

    await service.set("123", "key", "value");

    expect(mockCache.delete).toHaveBeenCalledWith("123");
  });

  it("loads from database when cache misses", async () => {
    const mockPrisma = {
      guild: {
        findUnique: vi.fn().mockResolvedValue({ settings: { foo: "bar" } }),
      },
    } as unknown as PrismaClient;

    const mockCache = {
      getOrLoad: vi
        .fn()
        .mockImplementation(
          async (
            _key: string,
            _ttl: number,
            loader: () => Promise<unknown>,
          ) => {
            return loader();
          },
        ),
    } as unknown as NamespacedCache<GuildSettings>;

    const service = new ConfigService({
      prisma: mockPrisma,
      cache: mockCache,
    });

    const result = await service.get("123", "foo");

    expect(result).toBe("bar");
    expect(mockPrisma.guild.findUnique).toHaveBeenCalledWith({
      where: { id: "123" },
      select: { settings: true },
    });
  });
});
