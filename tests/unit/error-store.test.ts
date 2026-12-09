import { describe, expect, it, vi } from "vitest";
import {
  createErrorStore,
  fingerprintError,
} from "../../src/core/errorStore.js";

type Fn = () => unknown;

class FakeRedis {
  readonly hashes = new Map<string, Map<string, string>>();
  readonly zsets = new Map<string, Map<string, number>>();
  readonly strings = new Map<string, string>();

  multi() {
    const ops: Fn[] = [];
    const chain = {
      hsetnx: (key: string, field: string, value: string) => {
        ops.push(() => this.hsetnx(key, field, value));
        return chain;
      },
      hincrby: (key: string, field: string, delta: number) => {
        ops.push(() => this.hincrby(key, field, delta));
        return chain;
      },
      hset: (
        key: string,
        fieldOrMap: string | Record<string, string>,
        value?: string,
      ) => {
        ops.push(() => this.hset(key, fieldOrMap, value));
        return chain;
      },
      expire: (key: string, seconds: number) => {
        ops.push(() => this.expire(key, seconds));
        return chain;
      },
      zadd: (key: string, score: number, member: string) => {
        ops.push(() => this.zadd(key, score, member));
        return chain;
      },
      zremrangebyrank: (key: string, start: number, stop: number) => {
        ops.push(() => this.zremrangebyrank(key, start, stop));
        return chain;
      },
      exec: async () => ops.map((op) => op()),
    };
    return chain;
  }

  async hsetnx(key: string, field: string, value: string) {
    const hash = this.hash(key);
    if (hash.has(field)) return 0;
    hash.set(field, value);
    return 1;
  }

  async hincrby(key: string, field: string, delta: number) {
    const hash = this.hash(key);
    const next = Number(hash.get(field) ?? 0) + delta;
    hash.set(field, String(next));
    return next;
  }

  pipeline() {
    const ops: Fn[] = [];
    const chain = {
      hgetall: (key: string) => {
        ops.push(() => this.hgetall(key));
        return chain;
      },
      exec: async () => Promise.all(ops.map(async (op) => [null, await op()])),
    };
    return chain;
  }

  async hset(
    key: string,
    fieldOrMap: string | Record<string, string>,
    value?: string,
  ) {
    const hash = this.hash(key);
    if (typeof fieldOrMap === "string") {
      hash.set(fieldOrMap, value ?? "");
      return 1;
    }
    let added = 0;
    for (const [k, v] of Object.entries(fieldOrMap)) {
      if (!hash.has(k)) added += 1;
      hash.set(k, v);
    }
    return added;
  }

  async expire(_key: string, _seconds: number) {
    return 1;
  }

  async zadd(key: string, score: number, member: string) {
    const set = this.zset(key);
    set.set(member, score);
    return 1;
  }

  async zremrangebyrank(key: string, start: number, stop: number) {
    const sorted = [...this.zset(key).entries()].sort(
      (left, right) => left[1] - right[1],
    );
    const from = start < 0 ? Math.max(0, sorted.length + start) : start;
    const to = stop < 0 ? sorted.length + stop : stop;
    let removed = 0;
    for (const [member] of sorted.slice(from, to + 1)) {
      this.zset(key).delete(member);
      removed += 1;
    }
    return removed;
  }

  async zrevrange(key: string, start: number, stop: number) {
    const sorted = [...this.zset(key).entries()].sort(
      (left, right) => right[1] - left[1],
    );
    return sorted.slice(start, stop + 1).map(([member]) => member);
  }

  async hgetall(key: string) {
    return Object.fromEntries(this.hash(key));
  }

  async set(
    key: string,
    value: string,
    _mode: "PX",
    _ttl: number,
    nx: "NX",
  ) {
    if (nx === "NX" && this.strings.has(key)) return null;
    this.strings.set(key, value);
    return "OK";
  }

  private hash(key: string): Map<string, string> {
    let hash = this.hashes.get(key);
    if (!hash) {
      hash = new Map();
      this.hashes.set(key, hash);
    }
    return hash;
  }

  private zset(key: string): Map<string, number> {
    let set = this.zsets.get(key);
    if (!set) {
      set = new Map();
      this.zsets.set(key, set);
    }
    return set;
  }
}

function makeError(message: string, frame: string): Error {
  const error = new Error(message);
  error.stack = `Error: ${message}\n    at ${frame} (/app/src/file.ts:10:5)`;
  return error;
}

function store(
  redis: FakeRedis,
  options: {
    maxRecords?: number;
    fetch?: typeof fetch;
    webhookUrl?: string;
  } = {},
) {
  return createErrorStore(redis as never, {
    maxRecords: options.maxRecords,
    fetch: options.fetch,
    webhookUrl: options.webhookUrl,
  });
}

describe("error store", () => {
  it("fingerprints name, normalized message, and top frame", () => {
    const first = makeError(
      "Missing guild 123456789012345678",
      "handleGuild",
    );
    const second = makeError(
      "Missing guild 223456789012345678",
      "handleGuild",
    );
    const other = makeError("Missing guild 123456789012345678", "otherFrame");

    expect(fingerprintError(first)).toBe(fingerprintError(second));
    expect(fingerprintError(first)).not.toBe(fingerprintError(other));
  });

  it("tracks count, firstSeen, and lastSeen per fingerprint", async () => {
    const redis = new FakeRedis();
    const errors = store(redis);
    const error = makeError("boom 123456789012345678", "run");

    const first = await errors.record({ error, source: "dispatch" });
    const second = await errors.record({ error, source: "dispatch" });

    expect(second.id).toBe(first.id);
    expect(second.count).toBe(2);
    expect(second.firstSeen).toBe(first.firstSeen);
    expect(second.lastSeen >= first.lastSeen).toBe(true);

    const fetched = await errors.get(first.id);
    expect(fetched?.count).toBe(2);
    expect(fetched?.message).toBe("boom <id>");
  });

  it("bounds the recent index with an LRU cap", async () => {
    const redis = new FakeRedis();
    const errors = store(redis, { maxRecords: 2 });

    for (let index = 0; index < 3; index++) {
      await errors.record({
        error: makeError(`failure ${index}`, "run"),
        source: "test",
      });
    }

    const recent = await errors.recent(10);
    expect(recent).toHaveLength(2);
    expect(recent.map((row) => row.message)).not.toContain("failure 0");
  });

  it("alerts once per fingerprint during the cooldown", async () => {
    const redis = new FakeRedis();
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 204 });
    const errors = store(redis, {
      fetch: fetchMock as unknown as typeof fetch,
      webhookUrl: "https://example.test/webhook",
    });
    const error = makeError("alert me", "run");

    await errors.record({ error, source: "test" });
    await errors.record({ error, source: "test" });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    const body = JSON.parse(
      (fetchMock.mock.calls[0]![1] as { body: string }).body,
    ) as { content: string };
    expect(body.content).toContain("Count: 1");

    await errors.record({
      error: makeError("different failure", "run"),
      source: "test",
    });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });
});
