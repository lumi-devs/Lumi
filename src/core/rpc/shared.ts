import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { httpRequestDuration, httpRequests } from "@lumi/observability";
import type { Client, Guild } from "discord.js";

const BodyReadTimeoutMs = 10_000;
const BodySizeLimitBytes = 128_000;
const LoopbackAddresses = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

export class RpcBodyError extends Error {
  constructor(
    public readonly status: 400 | 408 | 413,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "RpcBodyError";
  }
}

export function isJsonRecord(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function readJsonBody(
  req: IncomingMessage,
  timeoutMs = BodyReadTimeoutMs,
): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  let timer: NodeJS.Timeout | undefined;
  const readAll = async (): Promise<unknown> => {
    for await (const chunk of req) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buffer.length;
      if (size > BodySizeLimitBytes) {
        req.destroy();
        throw new RpcBodyError(413, "payload_too_large", "Body too large");
      }
      chunks.push(buffer);
    }
    if (chunks.length === 0) return null;
    try {
      return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      throw new RpcBodyError(400, "invalid_body", "Invalid JSON body");
    }
  };
  try {
    return await Promise.race([
      readAll(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          req.destroy();
          reject(new RpcBodyError(408, "body_timeout", "Body read timeout"));
        }, timeoutMs);
        timer.unref();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function readJsonRecord(
  req: IncomingMessage,
  timeoutMs = BodyReadTimeoutMs,
): Promise<
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; status: number; error: string }
> {
  try {
    const body = await readJsonBody(req, timeoutMs);
    if (!isJsonRecord(body)) {
      return { ok: false, status: 400, error: "invalid_body" };
    }
    return { ok: true, body };
  } catch (error) {
    if (error instanceof RpcBodyError) {
      return { ok: false, status: error.status, error: error.code };
    }
    return { ok: false, status: 400, error: "invalid_body" };
  }
}

export function parseUrl(req: IncomingMessage): URL {
  return new URL(req.url ?? "/", "http://localhost");
}

function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

export function decodePathPart(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

export function isAuthorized(
  req: IncomingMessage,
  token: string | undefined,
): boolean {
  if (!token) {
    // Without a shared secret, only processes on the same host may use the
    // control API. Public binds still require RPC_INTERNAL_TOKEN.
    return LoopbackAddresses.has(req.socket.remoteAddress ?? "");
  }
  const prefix = "Bearer ";
  const header = req.headers.authorization;
  if (!header?.startsWith(prefix)) return false;
  return timingSafeEqual(sha256(header.slice(prefix.length)), sha256(token));
}

function normalizeRoute(pathname: string): string {
  const segments = pathname
    .split("/")
    .map((segment) => (/^\d+$/.test(segment) ? ":id" : segment));

  // Collapse known dynamic name segments so Prometheus route labels stay bounded.
  if (
    segments[1] === "api" &&
    segments[2] === "v1" &&
    segments[3] === "addons" &&
    (segments[4] === "repos" || segments[4] === "modules") &&
    segments[5]
  ) {
    segments[5] = ":name";
  } else if (
    segments[1] === "api" &&
    segments[2] === "v1" &&
    segments[3] === "guilds" &&
    segments[4] === ":id" &&
    (segments[5] === "modules" || segments[5] === "settings") &&
    segments[6]
  ) {
    segments[6] = ":module";
  }

  return segments.join("/");
}

export function createResponseFinisher(
  req: IncomingMessage,
  res: ServerResponse,
  route: string,
  startedAt: number,
): (status: number, body: unknown) => void {
  const method = req.method ?? "GET";
  const label = normalizeRoute(route);
  return (status: number, body: unknown): void => {
    if (res.writableEnded) return;
    const seconds = (performance.now() - startedAt) / 1000;
    httpRequests.inc({ method, route: label, status: String(status) });
    httpRequestDuration.observe(
      { method, route: label, status: String(status) },
      seconds,
    );
    res.setHeader("content-type", "application/json");
    res.statusCode = status;
    res.end(JSON.stringify(body));
  };
}

export function resolveGuild(guildId: string, client: Client): Guild | null {
  return client.guilds.cache.get(guildId) ?? null;
}
