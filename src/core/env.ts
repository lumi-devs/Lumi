export type EnvSource = Readonly<Record<string, string | undefined>>;

export type NodeEnvironment = "development" | "test" | "production";

export interface RpcRateLimitConfig {
  /** Maximum requests allowed per caller inside one window. */
  readonly max: number;
  /** Sliding-window length in milliseconds. */
  readonly windowMs: number;
}

export interface BotEnvironment {
  readonly nodeEnv: NodeEnvironment;
  readonly isProduction: boolean;
  readonly botToken: string;
  readonly databaseUrl: string;
  readonly databasePoolSize: number;
  readonly redisUrl: string;
  readonly cacheNamespace: string;
  readonly ownerIds: readonly string[];
  readonly leanMemory: boolean;
  readonly clusterPortOffset: boolean;
  readonly shutdownTimeoutMs: number;
  readonly shard: {
    readonly totalShards: number;
    readonly shardsPerCluster: number;
    /** Raw explicit slice (`SHARDS=0-1,4`), validated but not expanded here. */
    readonly shardList: string | null;
    readonly clusterId: number;
    /** True when `CLUSTER_ID`/`LUMI_CLUSTER_ID` was provided, even as 0. */
    readonly clusterIdExplicit: boolean;
  };
  readonly metrics: {
    readonly enabled: boolean;
    readonly port: number;
  };
  readonly rpc: {
    readonly host: string;
    readonly port: number;
    /** Null only outside production on a loopback bind. */
    readonly token: string | null;
    readonly rateLimit: RpcRateLimitConfig;
  };
}

export interface ParseEnvOptions {
  /** Overrides `NODE_ENV` when deciding whether production secrets are mandatory. */
  readonly production?: boolean;
}

export class EnvValidationError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(
      `Invalid environment configuration:\n${issues
        .map((issue) => `  - ${issue}`)
        .join("\n")}`,
    );
    this.name = "EnvValidationError";
    this.issues = issues;
  }
}

const LoopbackHosts = new Set(["127.0.0.1", "localhost", "::1"]);
const SnowflakePattern = /^\d{16,22}$/;
const ShardListPattern = /^\d+(?:-\d+)?(?:\s*,\s*\d+(?:-\d+)?)*$/;
const DurationPattern = /^(\d+)(ms|s|m|h)?$/i;
const UnitMilliseconds: Record<string, number> = {
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
};
const TruthyBooleans = new Set(["true", "1", "yes"]);
const FalsyBooleans = new Set(["false", "0", "no"]);

function isLoopbackHost(host: string): boolean {
  return LoopbackHosts.has(host);
}

function parseNodeEnv(
  source: EnvSource,
  issues: string[],
): NodeEnvironment {
  const raw = source.NODE_ENV?.trim();
  if (!raw) return "development";
  if (raw === "development" || raw === "test" || raw === "production") {
    return raw;
  }
  issues.push(
    `NODE_ENV must be one of development, test, production (received "${raw}").`,
  );
  return "development";
}

export function parseEnv(
  source: EnvSource = process.env,
  options: ParseEnvOptions = {},
): BotEnvironment {
  const issues: string[] = [];
  const nodeEnv = parseNodeEnv(source, issues);
  const production = options.production ?? nodeEnv === "production";

  const read = (name: string): string | undefined => source[name]?.trim() || undefined;

  const required = (name: string): string => {
    const value = read(name);
    if (value) return value;
    if (production) {
      issues.push(`${name} is required in production.`);
    }
    return "";
  };

  const optional = (name: string, fallback: string): string =>
    read(name) ?? fallback;

  const boolean = (name: string, fallback: boolean): boolean => {
    const raw = read(name);
    if (raw === undefined) return fallback;
    const normalized = raw.toLowerCase();
    if (TruthyBooleans.has(normalized)) return true;
    if (FalsyBooleans.has(normalized)) return false;
    issues.push(
      `${name} must be one of true/false/1/0/yes/no (received "${raw}").`,
    );
    return fallback;
  };

  const integer = (
    name: string,
    fallback: number,
    min: number,
    max: number,
  ): number => {
    const raw = read(name);
    if (raw === undefined) return fallback;
    if (!/^\d+$/.test(raw)) {
      issues.push(`${name} must be a whole number (received "${raw}").`);
      return fallback;
    }
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < min || value > max) {
      issues.push(`${name} must be an integer between ${min} and ${max}.`);
      return fallback;
    }
    return value;
  };

  const duration = (
    name: string,
    fallbackMs: number,
    minMs: number,
    maxMs: number,
  ): number => {
    const raw = read(name);
    if (raw === undefined) return fallbackMs;
    const match = DurationPattern.exec(raw);
    if (!match) {
      issues.push(
        `${name} must be a duration such as 15000, 15s, 1m or 1h (received "${raw}").`,
      );
      return fallbackMs;
    }
    const unit = (match[2] ?? "ms").toLowerCase();
    const value = Number(match[1]) * (UnitMilliseconds[unit] ?? 1);
    if (!Number.isSafeInteger(value) || value < minMs || value > maxMs) {
      issues.push(
        `${name} must be between ${minMs}ms and ${maxMs}ms (received "${raw}").`,
      );
      return fallbackMs;
    }
    return value;
  };

  const url = (
    name: string,
    fallback: string,
    protocols: readonly string[],
    requiredValue: boolean,
  ): string => {
    const raw = requiredValue ? required(name) : optional(name, fallback);
    if (!raw) return fallback;
    try {
      const parsed = new URL(raw);
      if (!protocols.includes(parsed.protocol)) {
        issues.push(
          `${name} must use one of the protocols ${protocols.join(", ")} (received "${parsed.protocol}").`,
        );
      }
    } catch {
      issues.push(`${name} must be a valid URL.`);
    }
    return raw;
  };

  const snowflakes = (name: string): readonly string[] => {
    const raw = read(name);
    if (!raw) return Object.freeze([]);
    const values = raw
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean);
    const invalid = values.filter((value) => !SnowflakePattern.test(value));
    if (invalid.length > 0) {
      issues.push(
        `${name} must be a comma-separated list of 16-22 digit user IDs (invalid: ${invalid.join(", ")}).`,
      );
    }
    return Object.freeze(values.filter((value) => SnowflakePattern.test(value)));
  };

  const botToken = required("BOT_TOKEN");
  const databaseUrl = url(
    "DATABASE_URL",
    "",
    ["postgresql:", "postgres:"],
    true,
  );
  const databasePoolSize = integer("DATABASE_POOL_SIZE", 10, 1, 200);
  const redisUrl = url(
    "REDIS_URL",
    "redis://localhost:6379/0",
    ["redis:", "rediss:"],
    true,
  );

  const rpcHost = optional("RPC_HTTP_HOST", "127.0.0.1");
  const rpcToken = required("RPC_INTERNAL_TOKEN");
  if (!rpcToken && !production && !isLoopbackHost(rpcHost)) {
    issues.push(
      `RPC_INTERNAL_TOKEN is required when RPC_HTTP_HOST is not a loopback address (received "${rpcHost}").`,
    );
  }

  const clusterIdRaw = read("CLUSTER_ID") ?? read("LUMI_CLUSTER_ID");
  const clusterIdExplicit = clusterIdRaw !== undefined;
  let clusterId = 0;
  if (clusterIdRaw !== undefined) {
    const parsed = Number.parseInt(clusterIdRaw, 10);
    if (
      !/^\d+$/.test(clusterIdRaw) ||
      !Number.isSafeInteger(parsed) ||
      parsed < 0 ||
      parsed > 1_000_000
    ) {
      issues.push(
        `CLUSTER_ID must be an integer between 0 and 1000000 (received "${clusterIdRaw}").`,
      );
    } else {
      clusterId = parsed;
    }
  }

  const shardList = read("SHARDS") ?? null;
  if (shardList !== null && !ShardListPattern.test(shardList)) {
    issues.push(
      `SHARDS must be a comma-separated list of shard ids or ranges such as "0-1,4" (received "${shardList}").`,
    );
  }

  const totalShards = integer(
    "TOTAL_SHARDS",
    integer("SHARD_COUNT", 1, 1, 65_535),
    1,
    65_535,
  );
  const shardsPerCluster = integer("SHARDS_PER_CLUSTER", 25, 1, 1_000);
  const cacheNamespace = optional("CACHE_NAMESPACE", "lumi");
  const ownerIds = snowflakes("OWNER_IDS");
  const leanMemory = boolean("LEAN_MEMORY", true);
  const clusterPortOffset = boolean("CLUSTER_PORT_OFFSET", true);
  const shutdownTimeoutMs = duration(
    "SHUTDOWN_TIMEOUT_MS",
    20_000,
    1_000,
    25_000,
  );
  const metricsEnabled = boolean("METRICS_ENABLED", true);
  const metricsPort = integer("METRICS_PORT", 9_090, 1, 65_535);
  const rpcPort = integer("RPC_HTTP_PORT", 8_091, 1, 65_535);
  const rateLimitMax = integer("RPC_RATE_LIMIT_MAX", 300, 1, 1_000_000);
  const rateLimitWindowMs = duration(
    "RPC_RATE_LIMIT_WINDOW",
    60_000,
    1_000,
    3_600_000,
  );

  if (issues.length > 0) {
    throw new EnvValidationError(issues);
  }

  return Object.freeze({
    nodeEnv,
    isProduction: production,
    botToken,
    databaseUrl,
    databasePoolSize,
    redisUrl,
    cacheNamespace,
    ownerIds,
    leanMemory,
    clusterPortOffset,
    shutdownTimeoutMs,
    shard: Object.freeze({
      totalShards,
      shardsPerCluster,
      shardList,
      clusterId,
      clusterIdExplicit,
    }),
    metrics: Object.freeze({ enabled: metricsEnabled, port: metricsPort }),
    rpc: Object.freeze({
      host: rpcHost,
      port: rpcPort,
      token: rpcToken || null,
      rateLimit: Object.freeze({
        max: rateLimitMax,
        windowMs: rateLimitWindowMs,
      }),
    }),
  });
}

let loaded: BotEnvironment | null = null;

/** Parses the process environment once and reuses the frozen result. */
export function loadEnv(
  source: EnvSource = process.env,
  options: ParseEnvOptions = {},
): BotEnvironment {
  loaded ??= parseEnv(source, options);
  return loaded;
}
