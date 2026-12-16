import type { Logger } from "./logger.js";
import { registry } from "./metrics.js";

export interface MetricsServerOptions {
  isLive?: () => boolean;
  isDraining?: () => boolean;
  onScrape?: () => void | Promise<void>;
}

export interface MetricsServer {
  stop(): void;
  setDraining(draining: boolean): void;
}

export function startMetricsServer(
  port: number,
  isReady: () => boolean,
  logger: Logger,
  options?: MetricsServerOptions,
): MetricsServer {
  let draining = false;
  const isDraining = (): boolean =>
    draining || (options?.isDraining?.() ?? false);

  const hostname = process.env.METRICS_HOST ?? "127.0.0.1";
  const server = Bun.serve({
    hostname,
    port,
    fetch: async (request) => {
      const url = new URL(request.url);
      if (url.pathname === "/metrics") {
        await options?.onScrape?.();
        return new Response(await registry.metrics(), {
          headers: { "content-type": registry.contentType },
        });
      }
      if (url.pathname === "/healthz") {
        const live = options?.isLive?.() !== false;
        return Response.json(
          { ok: live, draining: isDraining() },
          { status: live ? 200 : 503 },
        );
      }
      if (url.pathname === "/readyz") {
        const currentDraining = isDraining();
        const ready = isReady() && !currentDraining;
        return Response.json(
          ready ? { ok: true } : { ok: false, draining: currentDraining },
          { status: ready ? 200 : 503 },
        );
      }
      return new Response("not found", { status: 404 });
    },
  });

  logger.info(`metrics server listening on port ${port}`);

  return {
    stop: () => server.stop(true),
    setDraining: (nextDraining: boolean) => {
      draining = nextDraining;
    },
  };
}
