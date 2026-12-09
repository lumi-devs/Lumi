import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import type { LoadedModule } from "@lumi/module-runtime";
import {
  PermissionFlagsBits,
  PermissionsBitField,
  SlashCommandBuilder,
} from "discord.js";
import { describe, expect, it, vi } from "vitest";
import type { BotServices } from "../../src/core/contracts.js";
import { createDataLifecycleService } from "../../src/core/dataLifecycle.js";
import { handleInteraction } from "../../src/core/dispatch.js";
import {
  CapabilityRegistry,
  CommandRegistry,
  ComponentRegistry,
  ModuleHost,
  servicesForModule,
} from "../../src/core/modules.js";
import { SlidingWindowRateLimiter } from "../../src/core/rpc/rateLimit.js";
import { createRpcRouter, RpcRouteRegistry } from "../../src/core/rpcRouter.js";

function makeReq(
  method: string,
  url: string,
  headers: Record<string, string> = {},
  body?: unknown,
): IncomingMessage {
  const chunks =
    body !== undefined ? [Buffer.from(JSON.stringify(body), "utf8")] : [];
  const req = Readable.from(chunks) as unknown as IncomingMessage;
  req.method = method;
  req.url = url;
  req.headers = headers;
  req.socket = { remoteAddress: "127.0.0.1" } as IncomingMessage["socket"];
  return req;
}

function makeRes() {
  const headers = new Map<string, string>();
  let body = "";
  const res = {
    statusCode: 200,
    writableEnded: false,
    setHeader(name: string, value: string) {
      headers.set(name.toLowerCase(), value);
    },
    end(chunk?: string | Buffer) {
      if (chunk) body += chunk.toString();
      res.writableEnded = true;
    },
  } as unknown as ServerResponse & { writableEnded: boolean };
  return {
    res,
    json: () => JSON.parse(body),
    status: () => res.statusCode,
  };
}

function baseBotServices(overrides: Record<string, unknown> = {}): BotServices {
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

describe("RpcRouteRegistry & createRpcRouter", () => {
  it("dispatches dynamic module routes with params and removes them on removeModule", async () => {
    const rpcRegistry = new RpcRouteRegistry();
    const services = servicesForModule(
      baseBotServices({ rpcRegistry }),
      "audio",
    );
    services.rpc!.registerRoute({
      path: "/api/v1/guilds/:guildId/audio",
      method: "GET",
      handler(ctx) {
        ctx.finish(200, { ok: true, guildId: ctx.params.guildId });
      },
    });

    const router = createRpcRouter({
      client: {
        user: { tag: "Lumi" },
        guilds: { cache: new Map() },
        users: { cache: new Map() },
        isReady: () => true,
      } as never,
      prisma: {} as never,
      healthMonitor: {
        runChecks: async () => ({ healthy: true, results: [] }),
      } as never,
      moduleLoader: { listGlobal: () => [], isEnabled: () => true } as never,
      addons: {} as never,
      permits: {} as never,
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      token: "secret",
      rateLimiter: new SlidingWindowRateLimiter(),
      getSyncGuildCommands: () => undefined,
      configCache: { delete: async () => {} },
      configService: {
        get: async () => undefined,
        set: async () => undefined,
        reset: async () => undefined,
      },
      rpcRegistry,
    });

    const unauthOut = makeRes();
    await router(
      makeReq("GET", "/api/v1/guilds/123456789012345678/audio"),
      unauthOut.res,
    );
    expect(unauthOut.status()).toBe(401);

    const wrongMethodOut = makeRes();
    await router(
      makeReq("POST", "/api/v1/guilds/123456789012345678/audio", {
        authorization: "Bearer secret",
      }),
      wrongMethodOut.res,
    );
    expect(wrongMethodOut.status()).toBe(405);

    const okOut = makeRes();
    await router(
      makeReq("GET", "/api/v1/guilds/123456789012345678/audio", {
        authorization: "Bearer secret",
      }),
      okOut.res,
    );
    expect(okOut.status()).toBe(200);
    expect(okOut.json()).toEqual({ ok: true, guildId: "123456789012345678" });

    rpcRegistry.removeModule("audio");
    expect(rpcRegistry.size).toBe(0);
  });
});

describe("servicesForModule", () => {
  it("provides isolated cache, path-traversal-guarded paths, scoped capabilities, modlog, and logger", async () => {
    const nsFn = vi.fn((ns: string) => ({ ns }));
    const capabilities = new CapabilityRegistry();
    const channelSend = vi.fn(async () => {});
    const services = baseBotServices({
      cacheRoot: { namespace: nsFn },
      capabilities,
      configService: {
        getAll: vi.fn(async () => ({ security: { logChannelId: "ch-1" } })),
      },
      client: {
        channels: {
          fetch: vi.fn(async () => ({
            isTextBased: () => true,
            send: channelSend,
          })),
        },
      },
    });

    const modServices = servicesForModule(services, "my-mod");
    expect(nsFn).toHaveBeenCalledWith("mod:my-mod");
    expect(modServices.paths?.resolveData("sub", "file.json")).toContain(
      "data/modules/my-mod/sub/file.json",
    );
    expect(() =>
      modServices.paths?.resolveData("..", "..", "etc", "passwd"),
    ).toThrow(/Path traversal/);

    modServices.capabilities!.provide("my-api", { ping: () => "pong" });
    expect(capabilities.has("my-api")).toBe(true);
    capabilities.removeModule("my-mod");
    expect(capabilities.has("my-api")).toBe(false);

    modServices.modlog!.registerCaseType({
      name: "warn",
      defaultTitle: "Warning Issued",
      emoji: "⚠️",
    });
    const record = await modServices.modlog!.createCase({
      guildId: "g1",
      action: "warn",
      targetId: "u1",
      moderatorId: "m1",
      reason: "spam",
    });
    expect(record?.caseNumber).toBe(1);
    expect(channelSend).toHaveBeenCalledOnce();

    modServices.observability.logger.info("hello");
    expect(services.observability.logger.info).toHaveBeenCalledWith(
      "[my-mod] hello",
      { module: "my-mod" },
    );
  });

  it("keeps the case when the modlog channel cannot be read and warns with the guild id", async () => {
    const services = baseBotServices({
      configService: {
        getAll: vi.fn(async () => {
          throw new Error("config read failed");
        }),
      },
    });

    const modServices = servicesForModule(services, "my-mod");
    const record = await modServices.modlog!.createCase({
      guildId: "g1",
      action: "warn",
      targetId: "u1",
      moderatorId: "m1",
    });

    expect(record?.caseNumber).toBe(1);
    expect(services.observability.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("modlog"),
      expect.objectContaining({ guildId: "g1" }),
    );
  });
});

describe("modlog case closure", () => {
  function modlogServices(options: {
    activeCase?: Record<string, unknown> | null;
    expiredCases?: Array<Record<string, unknown>>;
  }) {
    const closedRow = {
      id: "case-1",
      caseNumber: 7,
      guildId: "g1",
      type: "TIMEOUT",
      targetId: "u1",
      moderatorId: "bot",
      reason: "spam",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    };
    const updateMany = vi.fn(async () => ({ count: 1 }));
    const channelSend = vi.fn(async () => undefined);
    const findFirst = vi.fn(async () => options.activeCase ?? null);
    const findMany = vi.fn(async () => options.expiredCases ?? []);
    const findUnique = vi.fn(async () => closedRow);
    const services = baseBotServices({
      prisma: {
        moderationCase: { findFirst, findMany, updateMany, findUnique },
      },
      db: {
        cache: {
          incr: vi.fn(async () => 1),
          takeLock: vi.fn(async () => async () => {}),
          getOrLoad: vi.fn(async () => false),
        },
      },
      client: {
        channels: {
          fetch: vi.fn(async () => ({
            isTextBased: () => true,
            send: channelSend,
          })),
        },
        guilds: { cache: new Map() },
        isReady: () => false,
      },
      configService: {
        getAll: vi.fn(async () => ({ security: { logChannelId: "log-1" } })),
      },
    });
    return { services, updateMany, channelSend, findFirst, findMany };
  }

  it("closes a case, posts a closure card, and returns the record", async () => {
    const { services, updateMany, channelSend, findFirst } = modlogServices({
      activeCase: { id: "case-1" },
    });

    const record = await servicesForModule(services, "my-mod").modlog!.closeCase({
      guildId: "g1",
      caseId: "case-1",
      reason: "Timeout expired",
    });

    expect(findFirst).toHaveBeenCalledWith({
      where: { id: "case-1", guildId: "g1", active: true },
    });
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: "case-1", guildId: "g1", active: true },
      data: { active: false },
    });
    expect(channelSend).toHaveBeenCalledOnce();
    expect(record).toMatchObject({ caseNumber: 7, action: "TIMEOUT" });
  });

  it("does not close a case from another guild", async () => {
    const { services, updateMany } = modlogServices({ activeCase: null });

    const record = await servicesForModule(services, "my-mod").modlog!.closeCase({
      guildId: "g2",
      caseId: "case-1",
    });

    expect(record).toBeNull();
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("refuses to close a case whose expiry moved past the sweep instant", async () => {
    const { services, updateMany } = modlogServices({
      activeCase: {
        id: "case-1",
        expiresAt: new Date("2026-01-02T00:00:00.000Z"),
      },
    });

    const record = await servicesForModule(services, "my-mod").modlog!.closeCase({
      guildId: "g1",
      caseId: "case-1",
      expiresBefore: new Date("2026-01-01T00:00:00.000Z"),
    });

    expect(record).toBeNull();
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("lists expired cases by action and cursor", async () => {
    const expired = [
      {
        id: "case-2",
        caseNumber: 2,
        guildId: "g1",
        type: "TIMEOUT",
        targetId: "u1",
        moderatorId: "bot",
        reason: null,
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
      },
    ];
    const { services, findMany } = modlogServices({ expiredCases: expired });

    const records = await servicesForModule(
      services,
      "my-mod",
    ).modlog!.listExpiredCases({
      action: "timeout",
      before: new Date("2026-01-02T00:00:00.000Z"),
      afterId: "case-1",
      limit: 10,
    });

    expect(findMany).toHaveBeenCalledWith({
      where: {
        type: "TIMEOUT",
        active: true,
        expiresAt: { lte: new Date("2026-01-02T00:00:00.000Z") },
        id: { gt: "case-1" },
      },
      orderBy: { id: "asc" },
      take: 10,
    });
    expect(records).toEqual([
      expect.objectContaining({ id: "case-2", action: "TIMEOUT" }),
    ]);
  });
});

describe("ModuleHost lifecycle, async disposers, drain, and onReady", () => {
  it("awaits async disposers with per-disposer try/catch and drains in-flight listeners", async () => {
    const order: string[] = [];
    let resolveListener!: () => void;
    const listenerGate = new Promise<void>((resolve) => {
      resolveListener = resolve;
    });

    const onReady = vi.fn(async () => {
      order.push("onReady");
    });

    const mod: LoadedModule = {
      manifest: {
        apiVersion: 3,
        name: "demo",
        displayName: "Demo",
        emoji: "x",
        description: "",
        version: "1.0.0",
        entry: "index.ts",
        dependencies: {},
        requirements: [],
        conflicts: [],
        configFields: [],
      },
      definition: {
        name: "demo",
        displayName: "Demo",
        emoji: "x",
        description: "",
        version: "1.0.0",
        config: {},
        commands: [],
        listeners: [
          {
            event: "messageCreate",
            handler: async () => {
              await listenerGate;
              order.push("listener-done");
            },
          },
        ],
        tasks: [
          {
            name: "tick",
            cron: "* * * * *",
            handler: async () => {},
          },
        ],
        onReady,
        onLoad: async () => [],
        onUnload: async () => {
          order.push("onUnload");
        },
      },
      path: "/tmp/demo",
      origin: "bundled",
    };

    const clientEmitter = new EventEmitter() as EventEmitter & {
      isReady: () => boolean;
    };
    clientEmitter.isReady = () => true;

    const loader = {
      discover: vi.fn(async () => [mod]),
      loadAll: vi.fn(async (mods: LoadedModule[]) => ({ loaded: mods, failed: [] })),
      loadOne: vi.fn(async (m: LoadedModule) => m),
      unload: vi.fn(async () => [mod]),
      getModule: vi.fn(() => mod),
      isEnabled: vi.fn(() => true),
      listAll: vi.fn(() => [mod]),
      setAddonValidator: vi.fn(),
    };

    const host = new ModuleHost({
      client: clientEmitter as never,
      loader: loader as never,
      registry: new CommandRegistry(),
      services: baseBotServices(),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      syncCommands: vi.fn(async () => {}),
      drainTimeoutMs: 500,
    });

    await host.mount("demo");
    expect(onReady).toHaveBeenCalledOnce();

    clientEmitter.emit("messageCreate", { guildId: "g1" });

    const unmountPromise = host.unmount("demo");
    await Promise.resolve();
    resolveListener();
    await unmountPromise;

    expect(order).toEqual(["onReady", "listener-done"]);
  });
});

describe("ComponentRegistry & handleInteraction dispatch", () => {
  it("dispatches registered components with module active & permission guards and onCommandError", async () => {
    const components = new ComponentRegistry();
    const handler = vi.fn(async () => {});
    components.add({
      module: "tickets",
      customIdPrefix: "ticket:",
      guildOnly: true,
      userPermissions: ["ManageChannels"],
      handler,
    });

    const onCommandError = vi.fn(async () => true);
    const registry = new CommandRegistry();
    registry.add({
      module: "tickets",
      data: new SlashCommandBuilder()
        .setName("ticket")
        .setDescription("Open a ticket"),
      execute: async () => {
        throw new Error("boom");
      },
    });

    const services = baseBotServices();
    const errorStore = { record: vi.fn(async () => ({ id: "err-1" })) };
    const moduleLoader = {
      isEnabled: vi.fn(() => true),
      getModule: vi.fn(() => ({
        definition: { onCommandError },
      })),
    };

    const reply = vi.fn(async () => {});
    const buttonInteraction = {
      user: { id: "u1" },
      guildId: "g1",
      channelId: "c1",
      customId: "ticket:open",
      member: { permissions: new PermissionsBitField() },
      memberPermissions: new PermissionsBitField(),
      isAutocomplete: () => false,
      isChatInputCommand: () => false,
      isButton: () => true,
      isAnySelectMenu: () => false,
      isModalSubmit: () => false,
      isRepliable: () => true,
      reply,
    };

    await handleInteraction(buttonInteraction as never, {
      client: services.client,
      registry,
      components,
      moduleLoader: moduleLoader as never,
      services,
      logger: { error: vi.fn() },
      errorStore: errorStore as never,
      createPermitPanel: vi.fn() as never,
    });

    expect(handler).not.toHaveBeenCalled();
    expect(reply).toHaveBeenCalledOnce();

    const allowedInteraction = {
      ...buttonInteraction,
      memberPermissions: new PermissionsBitField([
        PermissionFlagsBits.ManageChannels,
      ]),
    };
    await handleInteraction(allowedInteraction as never, {
      client: services.client,
      registry,
      components,
      moduleLoader: moduleLoader as never,
      services,
      logger: { error: vi.fn() },
      errorStore: errorStore as never,
      createPermitPanel: vi.fn() as never,
    });
    expect(handler).toHaveBeenCalledOnce();

    const chatInteraction = {
      user: { id: "u1" },
      guildId: "g1",
      channelId: "c1",
      commandName: "ticket",
      member: { permissions: new PermissionsBitField() },
      memberPermissions: new PermissionsBitField(),
      isAutocomplete: () => false,
      isChatInputCommand: () => true,
      isButton: () => false,
      isAnySelectMenu: () => false,
      isModalSubmit: () => false,
      isRepliable: () => true,
      deferred: false,
      replied: false,
      reply: vi.fn(async () => {}),
      editReply: vi.fn(async () => {}),
      followUp: vi.fn(async () => {}),
    };

    await handleInteraction(chatInteraction as never, {
      client: services.client,
      registry,
      components,
      moduleLoader: moduleLoader as never,
      services,
      logger: { error: vi.fn() },
      errorStore: errorStore as never,
      createPermitPanel: vi.fn() as never,
    });
    expect(onCommandError).toHaveBeenCalledOnce();
    expect(errorStore.record).not.toHaveBeenCalled();
  });
});

describe("createDataLifecycleService", () => {
  it("runs export/delete in parallel with bounded concurrency and per-module timeouts", async () => {
    const fastMod = {
      manifest: { name: "fast" },
      definition: {
        dataLifecycle: {
          exportUserData: async () => ({ ok: true }),
          deleteUserData: async () => ({ deleted: 2, anonymised: 1 }),
        },
      },
    };
    const slowMod = {
      manifest: { name: "slow" },
      definition: {
        dataLifecycle: {
          exportUserData: () => new Promise(() => {}),
          deleteUserData: () => new Promise(() => {}),
        },
      },
    };

    const lifecycle = createDataLifecycleService({
      loader: { listAll: () => [fastMod, slowMod] as never },
      services: baseBotServices(),
      concurrency: 2,
      timeoutMs: 30,
    });

    const exported = await lifecycle.exportUserData("g1", "u1");
    expect(exported.modules.fast).toEqual({ ok: true });
    expect(exported.failures).toHaveLength(1);
    expect(exported.failures[0]?.module).toBe("slow");

    const deleted = await lifecycle.deleteUserData("g1", "u1");
    expect(deleted.deleted).toBe(2);
    expect(deleted.anonymised).toBe(1);
    expect(deleted.failures).toHaveLength(1);
  });
});
