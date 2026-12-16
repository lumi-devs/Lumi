import type { ModuleServices } from "@lumi/module-kit";
import { createMockModuleServices } from "@lumi/module-kit/testing";
import {
  AuditLogEvent,
  type Guild,
  type GuildAuditLogsEntry,
} from "discord.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { incrementWindow } from "../../../shared/security.js";
import antiNukeModule, {
  AntiNukeConfigSchema,
  trustedVelocityBreach,
} from "../index.ts";

const listener = antiNukeModule.listeners[0]!;
const run = (entry: unknown, guild: Guild, services: ModuleServices) =>
  (
    listener.handler as unknown as (
      entry: GuildAuditLogsEntry,
      guild: Guild,
      services: ModuleServices,
    ) => Promise<void>
  )(entry as GuildAuditLogsEntry, guild, services);

interface HarnessOptions {
  config?: Record<string, unknown>;
  security?: Record<string, unknown>;
  cache?: Record<string, unknown>;
  capabilities?: Record<string, unknown>;
  executor?: unknown;
  guild?: Record<string, unknown>;
  logger?: Record<string, unknown>;
}

function harness(options: HarnessOptions = {}) {
  const bansCreate = vi.fn(async () => ({}));
  const guild = {
    id: "guild-1",
    name: "Guild",
    ownerId: "owner-1",
    client: { user: { id: "bot-1" } },
    bans: { create: bansCreate },
    members: {
      fetch: vi.fn(async () => options.executor ?? null),
    },
    roles: { cache: new Map() },
    ...options.guild,
  } as unknown as Guild;

  const security = {
    logChannelId: null,
    quarantineRoleId: null,
    trustedRoleIds: [],
    ...options.security,
  };

  const warn = vi.fn();
  const services = createMockModuleServices({
    moduleName: "antinuke",
    moduleConfig: {
      read: async () => options.config ?? {},
      save: async () => undefined,
    },
    config: {
      get: async (_guildId: string, key: string) =>
        key === "security" ? security : false,
      set: async () => undefined,
      getAll: async () => ({ security }),
      update: async (
        _guildId: string,
        _key: string,
        updater: (value: unknown) => unknown,
      ) => updater(undefined),
      reset: async () => undefined,
    },
    observability: { logger: { warn, ...options.logger } },
    db: {
      cache: {
        distributed: true,
        ...options.cache,
      } as never,
    },
    ...(options.capabilities
      ? { capabilities: options.capabilities as never }
      : {}),
  });

  return { guild, services, bansCreate, warn };
}

const entry = (
  action: AuditLogEvent,
  executorId = "raider-1",
  extra: Record<string, unknown> = {},
) =>
  ({
    action,
    executorId,
    targetId: "target-1",
    changes: [],
    ...extra,
  }) as unknown as GuildAuditLogsEntry;

describe("anti-nuke detection", () => {
  afterEach(async () => {
    await incrementWindow(createMockModuleServices(), "antinuke:test-reset", 1);
  });

  it("propagates a failing counter store instead of counting in-process", async () => {
    const { guild, services, bansCreate } = harness({
      config: { maxBans: 1, responseBans: "ban", windowSeconds: 60 },
      cache: {
        incrBy: async () => {
          throw new Error("redis down");
        },
        setNx: async () => {
          throw new Error("redis down");
        },
      },
    });

    await expect(
      run(entry(AuditLogEvent.MemberBanAdd), guild, services),
    ).rejects.toThrow("redis down");
    expect(bansCreate).not.toHaveBeenCalled();
  });

  it("trips on the aggregate window when action types are mixed", async () => {
    const { guild, services, bansCreate } = harness({
      config: {
        maxBans: 5,
        maxKicks: 5,
        maxChannelDeletes: 5,
        maxRoleDeletes: 5,
        maxTotal: 3,
        responseTotal: "ban",
        windowSeconds: 60,
      },
    });

    await run(entry(AuditLogEvent.MemberBanAdd, "raider-2"), guild, services);
    await run(entry(AuditLogEvent.MemberKick, "raider-2"), guild, services);
    await run(entry(AuditLogEvent.ChannelDelete, "raider-2"), guild, services);
    expect(bansCreate).not.toHaveBeenCalled();

    await run(entry(AuditLogEvent.RoleDelete, "raider-2"), guild, services);
    expect(bansCreate).toHaveBeenCalledTimes(1);
  });

  it("ignores permission edits on roles other than @everyone", async () => {
    const { guild, services, bansCreate, warn } = harness({
      config: {
        maxPermissionGrants: 1,
        responsePermissionGrant: "ban",
        windowSeconds: 60,
      },
    });
    const change = {
      key: "permissions",
      old: "0",
      new: String(1n << 3n),
    };

    for (let i = 0; i < 3; i++) {
      await run(
        entry(AuditLogEvent.RoleUpdate, "raider-3", {
          targetId: "role-1",
          changes: [change],
        }),
        guild,
        services,
      );
    }

    expect(bansCreate).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalledWith(
      "anti-nuke threshold exceeded",
      expect.anything(),
    );

    for (let i = 0; i < 2; i++) {
      await run(
        entry(AuditLogEvent.RoleUpdate, "raider-3", {
          targetId: guild.id,
          changes: [change],
        }),
        guild,
        services,
      );
    }
    expect(warn).toHaveBeenCalledWith(
      "anti-nuke threshold exceeded",
      expect.objectContaining({ action: "permission-grant" }),
    );
  });

  it("defaults the permission-grant response to log", () => {
    const config = AntiNukeConfigSchema.parse({});
    expect(config.responsePermissionGrant).toBe("log");
    expect(config.maxTotal).toBe(5);
    expect(config.responseTrustedAbuse).toBe("revoke-trust");
  });

  it("revokes trusted roles when a trusted executor trips the aggregate window", async () => {
    const remove = vi.fn(async () => undefined);
    const trustedRole = "123456789012345678";
    const executor = {
      id: "raider-4",
      permissions: { has: () => false },
      roles: {
        cache: new Map([[trustedRole, { id: trustedRole }]]),
        has: (id: string) => id === trustedRole,
        remove,
      },
    };
    const { guild, services } = harness({
      config: { maxTotal: 1, windowSeconds: 60 },
      security: { trustedRoleIds: [trustedRole] },
      executor,
      guild: {
        roles: {
          cache: new Map([[trustedRole, { id: trustedRole, editable: true }]]),
        },
      },
    });

    await run(entry(AuditLogEvent.MemberBanAdd, "raider-4"), guild, services);
    await run(entry(AuditLogEvent.MemberBanAdd, "raider-4"), guild, services);

    expect(remove).toHaveBeenCalledWith(
      [trustedRole],
      expect.stringContaining("Anti-nuke"),
    );
  });

  it("never trips on the guild owner's own actions", async () => {
    const engage = vi.fn(async () => true);
    const { guild, services, bansCreate } = harness({
      config: { maxTotal: 1, maxBans: 1, responseBans: "ban" },
      capabilities: { get: () => ({ engage }) },
    });

    for (let i = 0; i < 5; i++) {
      await run(entry(AuditLogEvent.MemberBanAdd, "owner-1"), guild, services);
    }

    expect(bansCreate).not.toHaveBeenCalled();
    expect(engage).not.toHaveBeenCalled();
  });

  it("engages lockdown on an aggregate breach for an untrusted executor", async () => {
    const engage = vi.fn(async () => true);
    const { guild, services } = harness({
      config: { maxTotal: 1, responseTotal: "ban", windowSeconds: 60 },
      capabilities: { get: () => ({ engage }) },
    });

    await run(entry(AuditLogEvent.MemberBanAdd, "raider-5"), guild, services);
    await run(entry(AuditLogEvent.MemberBanAdd, "raider-5"), guild, services);

    expect(engage).toHaveBeenCalledWith(
      guild.id,
      expect.stringContaining("destructive actions"),
    );
  });
});

describe("trusted executor velocity", () => {
  const config = (over: Record<string, number> = {}) => ({
    trustedMaxPerMinute: 8,
    trustedMaxPerHour: 40,
    ...over,
  });

  it("trips the minute window just above the limit", () => {
    expect(trustedVelocityBreach(config(), 8, 8)).toBeNull();
    expect(trustedVelocityBreach(config(), 9, 9)).toEqual({
      action: "trusted-minute",
      max: 8,
    });
  });

  it("trips the hour window when the minute window is quiet", () => {
    expect(trustedVelocityBreach(config(), 3, 41)).toEqual({
      action: "trusted-hour",
      max: 40,
    });
  });

  it("is disabled when either limit is zero", () => {
    expect(
      trustedVelocityBreach(config({ trustedMaxPerMinute: 0 }), 999, 3),
    ).toBeNull();
    expect(
      trustedVelocityBreach(config({ trustedMaxPerHour: 0 }), 3, 9999),
    ).toBeNull();
  });

  it("tracks trusted velocity independently per action type", async () => {
    const trustedRole = "123456789012345678";
    const remove = vi.fn(async () => ({}));
    const { guild, services } = harness({
      config: {
        maxTotal: 10,
        betrayalGuardEnabled: true,
        trustedMaxPerMinute: 2,
        trustedMaxPerHour: 40,
        responseTrustedAbuse: "revoke-trust",
      },
      security: { trustedRoleIds: [trustedRole] },
      executor: {
        id: "trusted-user",
        roles: {
          cache: new Map([[trustedRole, { id: trustedRole }]]),
          has: (id: string) => id === trustedRole,
          remove,
        },
        permissions: { has: () => false },
      },
      guild: {
        roles: {
          cache: new Map([[trustedRole, { id: trustedRole, editable: true }]]),
        },
      },
    });

    // 2 bans + 2 channel deletes = 4 total actions (< maxTotal=10), and <= 2 per action type
    await run(entry(AuditLogEvent.MemberBanAdd, "trusted-user"), guild, services);
    await run(entry(AuditLogEvent.MemberBanAdd, "trusted-user"), guild, services);
    await run(entry(AuditLogEvent.ChannelDelete, "trusted-user"), guild, services);
    await run(entry(AuditLogEvent.ChannelDelete, "trusted-user"), guild, services);
    expect(remove).not.toHaveBeenCalled();

    // 3rd ban exceeds trustedMaxPerMinute (2) for the ban action type
    await run(entry(AuditLogEvent.MemberBanAdd, "trusted-user"), guild, services);
    expect(remove).toHaveBeenCalledWith(
      [trustedRole],
      expect.stringContaining("Anti-nuke"),
    );
  });
});
