import { describe, expect, it, vi } from "vitest";
import {
  type CommandSyncRedis,
  createCommandSync,
} from "../../src/core/commandSync.ts";
import { CommandRegistry } from "../../src/core/modules.ts";

class FakeRedis implements CommandSyncRedis {
  private readonly keys = new Map<string, string>();

  async set(
    key: string,
    value: string,
    _mode: "PX",
    _ttlMs: number,
    _nx: "NX",
  ): Promise<string | null> {
    if (this.keys.has(key)) return null;
    this.keys.set(key, value);
    return "OK";
  }

  async eval(
    _script: string,
    _numKeys: number,
    key: string,
    token: string,
  ): Promise<unknown> {
    if (this.keys.get(key) !== token) return 0;
    this.keys.delete(key);
    return 1;
  }
}

function makeLogger() {
  return {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
  };
}

function makeGuild(id: string, shardId = 0) {
  return {
    id,
    shardId,
    commands: { set: vi.fn().mockResolvedValue([]) },
  };
}

function makeClient(
  guilds: ReturnType<typeof makeGuild>[],
  options: { shardIds?: number[]; totalShards?: number } = {},
) {
  const globalSet = vi.fn().mockResolvedValue([]);
  const globalFetch = vi
    .fn()
    .mockResolvedValue(new Map([["1", { name: "play" }]]));
  return {
    client: {
      guilds: { cache: new Map(guilds.map((guild) => [guild.id, guild])) },
      application: { commands: { fetch: globalFetch, set: globalSet } },
      shard: {
        ids: options.shardIds ?? [0],
        count: options.totalShards ?? 1,
      },
    } as never,
    globalFetch,
    globalSet,
  };
}

function createSync(
  client: never,
  registry: CommandRegistry,
  redis: CommandSyncRedis,
  overrides: { shardIds?: number[]; clusterId?: number } = {},
) {
  const logger = makeLogger();
  const sync = createCommandSync({
    client,
    registry,
    moduleLoader: { isEnabled: () => true },
    logger,
    redis,
    clusterId: overrides.clusterId ?? 0,
    ...(overrides.shardIds ? { shardIds: overrides.shardIds } : {}),
    lockTtlMs: 30_000,
    minSyncIntervalMs: 0,
  });
  return { sync, logger };
}

describe("CommandSync", () => {
  it("clears global application commands on syncAll to prevent duplicates in slash list", async () => {
    const { client, globalFetch, globalSet } = makeClient([]);
    const registry = new CommandRegistry();
    const { sync, logger } = createSync(client, registry, new FakeRedis());

    await sync.syncAll();

    expect(globalFetch).toHaveBeenCalled();
    expect(globalSet).toHaveBeenCalledWith([]);
    expect(logger.info).toHaveBeenCalledWith(
      "Cleared duplicate global application commands",
      expect.objectContaining({ clearedCount: 1 }),
    );
  });

  it("only clears global commands from the designated cluster and shard", async () => {
    const first = makeClient([]);
    const second = makeClient([]);
    const registry = new CommandRegistry();

    await createSync(first.client, registry, new FakeRedis(), {
      clusterId: 1,
    }).sync.syncAll();
    expect(first.globalSet).not.toHaveBeenCalled();

    await createSync(second.client, registry, new FakeRedis(), {
      clusterId: 0,
      shardIds: [1],
    }).sync.syncAll();
    expect(second.globalSet).not.toHaveBeenCalled();
  });

  it("dedupes guild registration across replicas with the Redis lock", async () => {
    const guild = makeGuild("123456789012345678");
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    guild.commands.set.mockImplementation(async () => {
      await gate;
      return [];
    });
    const { client } = makeClient([guild]);
    const registry = new CommandRegistry();
    const redis = new FakeRedis();
    const first = createSync(client, registry, redis);
    const second = createSync(client, registry, redis);

    const running = first.sync.syncAll();
    await vi.waitFor(() =>
      expect(guild.commands.set).toHaveBeenCalledTimes(1),
    );

    await second.sync.syncAll();
    expect(guild.commands.set).toHaveBeenCalledTimes(1);

    release();
    await running;
  });

  it("skips guilds owned by another shard", async () => {
    const foreign = makeGuild("123456789012345678", 1);
    const owned = makeGuild("223456789012345678", 0);
    const { client } = makeClient([foreign, owned], {
      shardIds: [0],
      totalShards: 2,
    });
    const registry = new CommandRegistry();
    const { sync, logger } = createSync(client, registry, new FakeRedis(), {
      shardIds: [0],
    });

    await sync.syncAll();

    expect(foreign.commands.set).not.toHaveBeenCalled();
    expect(owned.commands.set).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith(
      "Command sync complete",
      expect.objectContaining({ guilds: 2, owned: 1, skipped: 1 }),
    );
  });

  it("caps guild payloads at Discord's 100-command limit", async () => {
    const guild = makeGuild("123456789012345678");
    const { client } = makeClient([guild]);
    const registry = new CommandRegistry();
    for (let index = 0; index < 101; index++) {
      registry.add({
        module: null,
        data: {
          name: `command-${index}`,
          toJSON: () => ({ name: `command-${index}` }),
        },
        execute: async () => {},
      } as never);
    }
    const { sync, logger } = createSync(client, registry, new FakeRedis());

    await sync.syncAll();

    const payload = guild.commands.set.mock.calls[0]?.[0] as unknown[];
    expect(payload).toHaveLength(100);
    expect(logger.warn).toHaveBeenCalledWith(
      "Guild command payload exceeds the Discord limit",
      expect.objectContaining({ requested: 101, limit: 100 }),
    );
  });
});
