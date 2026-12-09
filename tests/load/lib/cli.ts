import { parseArgs } from "node:util";

export interface LoadTestOptions {
  readonly guilds: number;
  readonly concurrency: number;
  readonly durationSeconds: number;
  readonly outputFile: string;
  readonly p95Ms: number;
  readonly p99Ms: number;
  readonly maxErrorRate: number;
  readonly rpcUrl: string | null;
  readonly rpcToken: string | null;
  readonly requestTimeoutMs: number;
}

export interface DatabaseTarget {
  readonly host: string;
  readonly database: string;
}

const PrivateHostPattern =
  /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\]|postgres|db|host\.docker\.internal|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2})$/;

const TestDatabasePattern = /(^|[-_])(test|loadtest|load|bench)([-_]|$)/i;

function positiveInteger(name: string, raw: string, max: number): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new Error(`${name} must be an integer between 1 and ${max}.`);
  }
  return value;
}

function positiveNumber(name: string, raw: string): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive number.`);
  }
  return value;
}

function ratio(name: string, raw: string): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`${name} must be between 0 and 1.`);
  }
  return value;
}

export function parseLoadTestOptions(argv: readonly string[]): LoadTestOptions {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      guilds: { type: "string", default: "1000" },
      concurrency: { type: "string", default: "32" },
      duration: { type: "string", default: "30" },
      out: { type: "string", default: "synthetic-load-results.json" },
      "p95-ms": { type: "string", default: "250" },
      "p99-ms": { type: "string", default: "750" },
      "max-error-rate": { type: "string", default: "0.01" },
      "rpc-url": { type: "string" },
      "rpc-token": { type: "string" },
      "request-timeout": { type: "string", default: "5000" },
    },
    strict: true,
    allowPositionals: false,
  });

  const rpcUrl = values["rpc-url"]?.replace(/\/+$/, "") ?? null;
  if (rpcUrl !== null && values["rpc-token"] === undefined) {
    throw new Error("--rpc-url requires --rpc-token.");
  }

  return {
    guilds: positiveInteger("--guilds", values.guilds, 100_000),
    concurrency: positiveInteger("--concurrency", values.concurrency, 512),
    durationSeconds: positiveInteger("--duration", values.duration, 3_600),
    outputFile: values.out,
    p95Ms: positiveNumber("--p95-ms", values["p95-ms"]),
    p99Ms: positiveNumber("--p99-ms", values["p99-ms"]),
    maxErrorRate: ratio("--max-error-rate", values["max-error-rate"]),
    rpcUrl,
    rpcToken: values["rpc-token"] ?? null,
    requestTimeoutMs: positiveInteger(
      "--request-timeout",
      values["request-timeout"],
      60_000,
    ),
  };
}

/**
 * Refuses to touch a database that does not look disposable. Both the host and
 * the database name must look local/test-only, so a production DATABASE_URL
 * cannot be selected by renaming a single segment.
 */
export function assertTestDatabase(databaseUrl: string): DatabaseTarget {
  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    throw new Error("DATABASE_URL is not a valid URL.");
  }

  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    throw new Error(`DATABASE_URL must be postgres, received ${parsed.protocol}.`);
  }

  const host = parsed.hostname;
  const database = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
  if (!PrivateHostPattern.test(host)) {
    throw new Error(
      `Refusing to run: DATABASE_URL host "${host}" is not loopback or private.`,
    );
  }
  if (!TestDatabasePattern.test(database)) {
    throw new Error(
      `Refusing to run: database "${database}" does not look disposable. ` +
        "Use a name containing test, loadtest, load, or bench.",
    );
  }

  return { host, database };
}
