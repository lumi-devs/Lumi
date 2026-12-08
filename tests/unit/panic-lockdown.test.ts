import { createMockModuleServices } from "@lumi/module-kit/testing";
import { createKeys } from "@lumi/redis";
import { describe, expect, it, vi } from "vitest";
import {
  endLockdown,
  engageLockdown,
  panicKey,
  readLockdown,
} from "../../modules/security/panic/state.ts";
import { securityKey } from "../../modules/shared/security.ts";
import { runCommandGuards } from "../../src/core/commandGuards.ts";

const keys = createKeys();
const guildId = "123456789012345678";

function redisWithPanic(active: boolean) {
  return {
    get: vi.fn(async (key: string) => {
      if (key === keys.panic(guildId)) {
        return active
          ? JSON.stringify({ until: Date.now() + 60_000 })
          : null;
      }
      return null;
    }),
  };
}

function services(redis: unknown) {
  return {
    redis,
    db: { cache: { distributed: false } as never },
    permits: {
      explainPermit: vi.fn(async () => ({ allowed: true, rows: [] })),
      hasWhitelistScope: vi.fn(async () => false),
    },
    configService: { get: vi.fn(async () => false) },
    observability: { logger: { warn: vi.fn() } },
  } as never;
}

function command(overrides: Record<string, unknown> = {}) {
  return {
    module: "mod",
    data: { name: "ban", default_member_permissions: null },
    execute: async () => undefined,
    ...overrides,
  } as never;
}

function guardInput(options: {
  redis: unknown;
  command?: unknown;
  userId?: string;
  guildOwnerId?: string;
  panicEnabled?: boolean;
}) {
  return {
    command: options.command ?? command(),
    client: {} as never,
    services: services(options.redis),
    moduleLoader: {
      isEnabled: (_guild: string, module: string) =>
        module === "panic" ? (options.panicEnabled ?? true) : true,
    },
    guildId,
    guildOwnerId: options.guildOwnerId ?? "999999999999999999",
    userId: options.userId ?? "111111111111111111",
    roleIds: [],
    memberPermissions: null,
    hasMember: true,
    replyError: vi.fn(async () => undefined),
  };
}

describe("panic lockdown enforcement", () => {
  it("uses the redis panic key owned by the state writer", () => {
    expect(panicKey(guildId)).toBe(keys.panic(guildId));
    expect(panicKey(guildId)).toBe(securityKey("panic", guildId));
  });

  it("engages and clears the lockdown state and module locks", async () => {
    const mock = createMockModuleServices({
      db: { cache: { distributed: true } as never },
    });
    const state = await engageLockdown(mock, guildId, {
      minutes: 5,
      reason: "test",
      by: "tester",
      lockedModules: ["mod"],
    });
    expect(state?.lockedModules).toEqual(["mod"]);
    await expect(readLockdown(mock, guildId)).resolves.toMatchObject({
      reason: "test",
    });
    await expect(
      mock.db.cache.getString(keys.moduleLock(guildId, "mod")),
    ).resolves.toBe("1");

    await endLockdown(mock, guildId);
    await expect(readLockdown(mock, guildId)).resolves.toBeNull();
    await expect(
      mock.db.cache.getString(keys.moduleLock(guildId, "mod")),
    ).resolves.toBeNull();
  });

  it("does not engage twice", async () => {
    const mock = createMockModuleServices({
      db: { cache: { distributed: true } as never },
    });
    await engageLockdown(mock, guildId, {
      minutes: 5,
      reason: "first",
      by: "tester",
      lockedModules: ["mod"],
    });
    const again = await engageLockdown(mock, guildId, {
      minutes: 5,
      reason: "second",
      by: "tester",
      lockedModules: ["mod"],
    });
    expect(again).toBeNull();
    await endLockdown(mock, guildId);
  });

  it("denies a mutating command for a regular member during lockdown", async () => {
    const input = guardInput({
      redis: redisWithPanic(true),
      command: command({ requiredPermit: "mod.ban" }),
    });
    const result = await runCommandGuards(input as never);
    expect(result.allowed).toBe(false);
    expect(input.replyError).toHaveBeenCalledWith(
      "Panic Mode Active",
      expect.stringContaining("frozen"),
    );
  });

  it("allows the guild owner during lockdown", async () => {
    const input = guardInput({
      redis: redisWithPanic(true),
      command: command({ requiredPermit: "mod.ban" }),
      userId: "999999999999999999",
      guildOwnerId: "999999999999999999",
    });
    const result = await runCommandGuards(input as never);
    expect(result.allowed).toBe(true);
  });

  it("allows the panic command itself during lockdown", async () => {
    const input = guardInput({
      redis: redisWithPanic(true),
      command: command({ module: "panic", requiredPermit: "admin.config" }),
    });
    const result = await runCommandGuards(input as never);
    expect(result.allowed).toBe(true);
  });

  it("allows non-mutating commands during lockdown", async () => {
    const input = guardInput({
      redis: redisWithPanic(true),
      command: command({ data: { name: "leaderboard" } }),
    });
    const result = await runCommandGuards(input as never);
    expect(result.allowed).toBe(true);
  });

  it("does not enforce when the panic module is disabled", async () => {
    const input = guardInput({
      redis: redisWithPanic(true),
      command: command({ requiredPermit: "mod.ban" }),
      panicEnabled: false,
    });
    const result = await runCommandGuards(input as never);
    expect(result.allowed).toBe(true);
  });

  it("does not enforce an expired lockdown", async () => {
    const input = guardInput({
      redis: redisWithPanic(false),
      command: command({ requiredPermit: "mod.ban" }),
    });
    const result = await runCommandGuards(input as never);
    expect(result.allowed).toBe(true);
  });
});
