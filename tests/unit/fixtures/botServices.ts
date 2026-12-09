import { PermissionFlagsBits } from "discord.js";
import { vi } from "vitest";
import type { BotServices } from "../../../src/core/contracts.js";

export function baseBotServices(
  overrides: Partial<Record<keyof BotServices, unknown>> = {},
): BotServices {
  return {
    client: {
      channels: { fetch: vi.fn(async () => null) },
      guilds: { cache: new Map() },
      isReady: () => false,
    },
    redis: undefined,
    prisma: undefined,
    db: {
      cache: {
        incr: vi.fn(async () => 1),
        takeLock: vi.fn(async () => async () => {}),
        getOrLoad: vi.fn(async () => false),
      },
      moderation: {
        create: vi.fn(async (input: Record<string, unknown>) => ({
          id: "case-1",
          caseNumber: 1,
          guildId: input.guildId,
          type: String(input.kind).toUpperCase(),
          targetId: input.targetId,
          moderatorId: input.moderatorId,
          reason: input.reason ?? null,
          createdAt: new Date("2026-01-01T00:00:00.000Z"),
        })),
      },
      moduleData: {
        get: vi.fn(async () => null),
        set: vi.fn(async () => {}),
        delete: vi.fn(async () => true),
      },
    },
    configService: {
      getAll: vi.fn(async () => ({})),
      get: vi.fn(async () => undefined),
      set: vi.fn(async () => {}),
      update: vi.fn(async () => undefined),
      reset: vi.fn(async () => {}),
    },
    permits: {
      check: vi.fn(async () => ({ allowed: true })),
    },
    scheduler: {
      register: vi.fn(),
      unregister: vi.fn(),
    },
    moduleLoader: {
      isEnabled: vi.fn(() => true),
      getModule: vi.fn(),
    },
    moduleManager: {},
    addons: {},
    moduleConfig: {
      read: vi.fn(async () => null),
      save: vi.fn(async () => {}),
    },
    modules: { isEnabled: vi.fn(() => true) },
    ui: {
      makeCard: vi.fn((_c, title, lines) => ({ title, lines })),
      cardCreateOptions: vi.fn((card) => card),
      ephemeralCard: vi.fn((card) => ({ ...card, ephemeral: true })),
      makeErrorCard: vi.fn((title, body) => ({ title, body })),
    },
    discord: { PermissionFlagsBits },
    observability: {
      logger: {
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
      },
    },
    ...overrides,
  } as unknown as BotServices;
}
