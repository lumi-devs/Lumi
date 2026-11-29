import { afterEach, describe, expect, it, vi } from "vitest";
import { startMetricsServer } from "../../packages/observability/src/server.ts";

describe("startMetricsServer", () => {
  const originalBun = (globalThis as { Bun?: unknown }).Bun;

  afterEach(() => {
    (globalThis as { Bun?: unknown }).Bun = originalBun;
  });

  function setup(options?: {
    ready?: () => boolean;
    isLive?: () => boolean;
    isDraining?: () => boolean;
  }) {
    let fetchHandler!: (request: Request) => Promise<Response>;
    const stop = vi.fn();
    (globalThis as { Bun?: unknown }).Bun = {
      serve: vi.fn(
        (config: { fetch: (request: Request) => Promise<Response> }) => {
          fetchHandler = config.fetch;
          return { stop };
        },
      ),
    };

    const server = startMetricsServer(
      9090,
      options?.ready ?? (() => true),
      { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
      options
        ? { isLive: options.isLive, isDraining: options.isDraining }
        : undefined,
    );

    const request = (path: string) =>
      fetchHandler(new Request(`http://localhost:9090${path}`));

    return { server, request, stop };
  }

  it("returns 200 on /healthz and /readyz when live, ready, and not draining", async () => {
    const { request } = setup();

    const health = await request("/healthz");
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true, draining: false });

    const ready = await request("/readyz");
    expect(ready.status).toBe(200);
    expect(await ready.json()).toEqual({ ok: true });
  });

  it("keeps /healthz 200 while /readyz returns 503 when draining", async () => {
    const { server, request } = setup();

    server.setDraining(true);

    const health = await request("/healthz");
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true, draining: true });

    const ready = await request("/readyz");
    expect(ready.status).toBe(503);
    expect(await ready.json()).toEqual({ ok: false, draining: true });
  });

  it("returns 503 on /readyz when not ready even if not draining", async () => {
    const { request } = setup({ ready: () => false });

    const ready = await request("/readyz");
    expect(ready.status).toBe(503);
    expect(await ready.json()).toEqual({ ok: false, draining: false });
  });

  it("returns 503 on /healthz when options.isLive returns false", async () => {
    const { request } = setup({ isLive: () => false });

    const health = await request("/healthz");
    expect(health.status).toBe(503);
    expect(await health.json()).toEqual({ ok: false, draining: false });
  });

  it("respects options.isDraining", async () => {
    const { request } = setup({ isDraining: () => true });

    const ready = await request("/readyz");
    expect(ready.status).toBe(503);
    expect(await ready.json()).toEqual({ ok: false, draining: true });
  });
});
