import { describe, expect, it } from "vitest";
import {
  type EnvSource,
  EnvValidationError,
  parseEnv,
} from "../../src/core/env.js";

const ProductionEnv: EnvSource = {
  NODE_ENV: "production",
  BOT_TOKEN: "bot-token",
  DATABASE_URL: "postgresql://lumi:secret@postgres:5432/lumi",
  REDIS_URL: "redis://localhost:6379/0",
  RPC_INTERNAL_TOKEN: "rpc-token",
};

function expectIssues(source: EnvSource): readonly string[] {
  try {
    parseEnv(source);
  } catch (error) {
    expect(error).toBeInstanceOf(EnvValidationError);
    return (error as EnvValidationError).issues;
  }
  throw new Error("Expected parseEnv to throw");
}

describe("parseEnv", () => {
  it("parses a valid production environment and freezes it", () => {
    const env = parseEnv({
      ...ProductionEnv,
      OWNER_IDS: "123456789012345678, 223456789012345678",
      TOTAL_SHARDS: "8",
      SHARDS_PER_CLUSTER: "4",
      SHARDS: "0-1,4",
      METRICS_ENABLED: "0",
      LEAN_MEMORY: "NO",
      CLUSTER_PORT_OFFSET: "yes",
      SHUTDOWN_TIMEOUT_MS: "25s",
      RPC_RATE_LIMIT_MAX: "120",
      RPC_RATE_LIMIT_WINDOW: "30s",
      RPC_HTTP_HOST: "0.0.0.0",
    });

    expect(env.isProduction).toBe(true);
    expect(env.botToken).toBe("bot-token");
    expect(env.redisUrl).toBe("redis://localhost:6379/0");
    expect(env.ownerIds).toEqual([
      "123456789012345678",
      "223456789012345678",
    ]);
    expect(env.shard).toEqual({
      totalShards: 8,
      shardsPerCluster: 4,
      shardList: "0-1,4",
      clusterId: 0,
      clusterIdExplicit: false,
    });
    expect(env.metrics).toEqual({ enabled: false, port: 9_090 });
    expect(env.leanMemory).toBe(false);
    expect(env.clusterPortOffset).toBe(true);
    expect(env.shutdownTimeoutMs).toBe(25_000);
    expect(env.rpc.token).toBe("rpc-token");
    expect(env.rpc.rateLimit).toEqual({ max: 120, windowMs: 30_000 });

    expect(Object.isFrozen(env)).toBe(true);
    expect(Object.isFrozen(env.rpc)).toBe(true);
    expect(Object.isFrozen(env.rpc.rateLimit)).toBe(true);
    expect(Object.isFrozen(env.shard)).toBe(true);
    expect(Object.isFrozen(env.ownerIds)).toBe(true);
  });

  it("reports every missing production secret in one aggregated error", () => {
    const issues = expectIssues({ NODE_ENV: "production" });

    expect(issues).toEqual(
      expect.arrayContaining([
        "BOT_TOKEN is required in production.",
        "DATABASE_URL is required in production.",
        "REDIS_URL is required in production.",
        "RPC_INTERNAL_TOKEN is required in production.",
      ]),
    );
    expect(issues).toHaveLength(4);
  });

  it.each(["true", "1", "yes", "TRUE", "Yes"])(
    "accepts the truthy boolean spelling %s",
    (value) => {
      expect(parseEnv({ ...ProductionEnv, METRICS_ENABLED: value }).metrics.enabled).toBe(true);
    },
  );

  it.each(["false", "0", "no", "FALSE", "No"])(
    "accepts the falsy boolean spelling %s",
    (value) => {
      expect(parseEnv({ ...ProductionEnv, METRICS_ENABLED: value }).metrics.enabled).toBe(false);
    },
  );

  it("rejects boolean values outside the documented set", () => {
    const issues = expectIssues({
      ...ProductionEnv,
      METRICS_ENABLED: "on",
      LEAN_MEMORY: "maybe",
    });

    expect(issues).toEqual(
      expect.arrayContaining([
        'METRICS_ENABLED must be one of true/false/1/0/yes/no (received "on").',
        'LEAN_MEMORY must be one of true/false/1/0/yes/no (received "maybe").',
      ]),
    );
  });

  it("validates integer ranges and durations", () => {
    const issues = expectIssues({
      ...ProductionEnv,
      RPC_HTTP_PORT: "70000",
      METRICS_PORT: "abc",
      SHUTDOWN_TIMEOUT_MS: "1m",
      RPC_RATE_LIMIT_WINDOW: "soon",
      SHARDS: "0-1,nope",
    });

    expect(issues).toEqual(
      expect.arrayContaining([
        "RPC_HTTP_PORT must be an integer between 1 and 65535.",
        'METRICS_PORT must be a whole number (received "abc").',
        'SHUTDOWN_TIMEOUT_MS must be between 1000ms and 25000ms (received "1m").',
        'RPC_RATE_LIMIT_WINDOW must be a duration such as 15000, 15s, 1m or 1h (received "soon").',
        'SHARDS must be a comma-separated list of shard ids or ranges such as "0-1,4" (received "0-1,nope").',
      ]),
    );
  });

  it("validates URLs, snowflakes, and NODE_ENV", () => {
    const issues = expectIssues({
      ...ProductionEnv,
      DATABASE_URL: "mysql://localhost/lumi",
      REDIS_URL: "not a url",
      OWNER_IDS: "abc,123",
      NODE_ENV: "prod",
    });

    expect(issues).toEqual(
      expect.arrayContaining([
        'DATABASE_URL must use one of the protocols postgresql:, postgres: (received "mysql:").',
        "REDIS_URL must be a valid URL.",
        "OWNER_IDS must be a comma-separated list of 16-22 digit user IDs (invalid: abc, 123).",
        'NODE_ENV must be one of development, test, production (received "prod").',
      ]),
    );
  });

  it("defaults non-production values", () => {
    const env = parseEnv({});

    expect(env.isProduction).toBe(false);
    expect(env.nodeEnv).toBe("development");
    expect(env.redisUrl).toBe("redis://localhost:6379/0");
    expect(env.ownerIds).toEqual([]);
    expect(env.rpc.token).toBeNull();
    expect(env.shutdownTimeoutMs).toBe(20_000);
    expect(env.rpc.rateLimit).toEqual({ max: 300, windowMs: 60_000 });
  });

  it("requires an RPC token whenever the bind leaves loopback", () => {
    expectIssues({ RPC_HTTP_HOST: "0.0.0.0" });
    expect(parseEnv({ RPC_HTTP_HOST: "127.0.0.1" }).rpc.token).toBeNull();
  });

  it("reads CLUSTER_ID and its LUMI_CLUSTER_ID alias", () => {
    expect(parseEnv({ CLUSTER_ID: "3" }).shard.clusterId).toBe(3);
    expect(parseEnv({ LUMI_CLUSTER_ID: "7" }).shard.clusterId).toBe(7);
    expect(parseEnv({ CLUSTER_ID: "0" }).shard.clusterIdExplicit).toBe(true);
    expectIssues({ CLUSTER_ID: "nope" });
  });
});
