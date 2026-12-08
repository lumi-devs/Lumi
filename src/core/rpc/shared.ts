import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { httpRequestDuration, httpRequests } from "@lumi/observability";
import type { Client, Guild } from "discord.js";

const BodyReadTimeoutMs = 10_000;
const BodySizeLimitBytes = 128_000;
const LoopbackAddresses = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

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
      if (size > BodySizeLimitBytes) throw new Error("Body too large");
      chunks.push(buffer);
    }
    if (chunks.length === 0) return null;
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  };
  try {
    return await Promise.race([
      readAll(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Body read timeout")),
          timeoutMs,
        );
        timer.unref();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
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
  return pathname
    .split("/")
    .map((segment) => (/^\d{16,20}$/.test(segment) ? ":id" : segment))
    .join("/");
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
