import { describe, expect, it, vi } from "vitest";
import { registerVerificationRoutes } from "../../modules/security/verification/rpc.ts";
import {
  hashVerificationToken,
  VerificationTokenLength,
} from "../../modules/security/verification/token.ts";
import { createInMemoryLockService } from "./fixtures/moduleLocks.ts";

const GuildId = "123456789012345678";
const UserId = "223456789012345678";

function token(): string {
  return "a".repeat(VerificationTokenLength);
}

function services(overrides: Record<string, unknown> = {}) {
  const registered: Array<{
    handler: (ctx: never, svc: never) => Promise<void>;
  }> = [];
  const guild = {
    id: GuildId,
    name: "Test Guild",
    iconURL: () => null,
    ownerId: "523456789012345678",
    roles: {
      cache: new Map([
        [
          "333456789012345678",
          {
            id: "333456789012345678",
            name: "Member",
            position: 1,
            managed: false,
          },
        ],
        [
          "443456789012345678",
          {
            id: "443456789012345678",
            name: "Unverified",
            position: 1,
            managed: false,
          },
        ],
      ]),
      fetch: async () => null,
    },
    members: {
      me: {
        id: "999456789012345678",
        roles: {
          highest: { position: 100, comparePositionTo: () => 1 },
        },
        permissions: { has: () => true },
      },
      fetch: async () => ({
        id: UserId,
        guild: { id: GuildId },
        roles: {
          add: vi.fn(async () => {}),
          remove: vi.fn(async () => {}),
        },
      }),
    },
  };
  const config = {
    verifiedRoleId: "333456789012345678",
    pendingRoleId: "443456789012345678",
    verificationChannelId: null,
    timeoutMinutes: 10,
    kickOnTimeout: false,
    mode: "web",
    target: "everyone",
    webBaseUrl: null,
  };

  const cacheSet = vi.fn(
    async (_key: string, _value: unknown, _ttlMs: number) => {},
  );
  const cacheGet = vi.fn(async (_key: string): Promise<unknown> => null);

  return {
    client: {
      guilds: { cache: new Map([[GuildId, guild]]), fetch: async () => guild },
      users: {
        cache: new Map([
          [
            UserId,
            { id: UserId, username: "member", displayAvatarURL: () => null },
          ],
        ]),
        fetch: async () => null,
      },
      user: { id: "999456789012345678" },
    },
    db: {
      verification: {
        findTokenByHash: vi.fn(),
        claimToken: vi.fn(async () => 1),
        releaseToken: vi.fn(async () => 1),
      },
      cache: {
        set: cacheSet,
        get: cacheGet,
        del: vi.fn(async () => {}),
        sRem: vi.fn(async () => 1),
      },
    },
    locks: createInMemoryLockService(),
    moduleConfig: { read: async () => config },
    modules: { isEnabled: () => true },
    modlog: { createCase: vi.fn(async () => null) },
    observability: { logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } },
    rpc: {
      registerRoute: (route: {
        handler: (ctx: never, svc: never) => Promise<void>;
      }) => {
        registered.push(route);
        return () => {};
      },
    },
    moduleName: "verification",
    registered,
    cacheSet,
    cacheGet,
    ...overrides,
  };
}

function context(
  path: string,
  params: Record<string, string>,
  body: unknown = null,
) {
  const result = { status: 0, body: null as unknown };
  const ctx = {
    req: {} as never,
    res: {} as never,
    url: new URL(path, "http://localhost"),
    pathname: path,
    method: body === null ? "GET" : "POST",
    params,
    finish(status: number, payload: unknown) {
      result.status = status;
      result.body = payload;
    },
    readJsonBody: async () => body,
  };
  return { ctx, result };
}

function renderer(
  svc: ReturnType<typeof services>,
  params: Record<string, string>,
) {
  registerVerificationRoutes(svc as never);
  const route = svc.registered[0]!;
  return { handler: route.handler, params };
}

describe("verification RPC", () => {
  it("reports an unusable token as invalid", async () => {
    const svc = services();
    const { handler, params } = renderer(svc, { token: "not-a-token" });
    const { ctx, result } = context("/api/v1/verification/not-a-token", params);

    await handler(ctx as never, svc as never);

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ state: "invalid" });
  });

  it("maps used, expired, and disabled tokens to their states", async () => {
    const used = services();
    used.db.verification.findTokenByHash.mockResolvedValue({
      id: "t1",
      guildId: GuildId,
      userId: UserId,
      expiresAt: new Date(Date.now() + 60_000),
      usedAt: new Date(),
    });
    const first = renderer(used, { token: token() });
    const usedResult = context("/api/v1/verification/x", first.params);
    await first.handler(usedResult.ctx as never, used as never);
    expect(usedResult.result.body).toMatchObject({ state: "used" });

    const expired = services();
    expired.db.verification.findTokenByHash.mockResolvedValue({
      id: "t1",
      guildId: GuildId,
      userId: UserId,
      expiresAt: new Date(Date.now() - 60_000),
      usedAt: null,
    });
    const second = renderer(expired, { token: token() });
    const expiredResult = context("/api/v1/verification/x", second.params);
    await second.handler(expiredResult.ctx as never, expired as never);
    expect(expiredResult.result.body).toMatchObject({ state: "expired" });

    const disabled = services({ modules: { isEnabled: () => false } });
    disabled.db.verification.findTokenByHash.mockResolvedValue({
      id: "t1",
      guildId: GuildId,
      userId: UserId,
      expiresAt: new Date(Date.now() + 60_000),
      usedAt: null,
    });
    const third = renderer(disabled, { token: token() });
    const disabledResult = context("/api/v1/verification/x", third.params);
    await third.handler(disabledResult.ctx as never, disabled as never);
    expect(disabledResult.result.body).toMatchObject({ state: "disabled" });
  });

  it("issues a captcha for a ready token and completes it", async () => {
    const svc = services();
    const raw = token();
    svc.db.verification.findTokenByHash.mockResolvedValue({
      id: "t1",
      guildId: GuildId,
      userId: UserId,
      expiresAt: new Date(Date.now() + 60_000),
      usedAt: null,
    });

    registerVerificationRoutes(svc as never);
    const readRoute = svc.registered[2]!;
    const read = context("/api/v1/verification/x", { token: raw });
    await readRoute.handler(read.ctx as never, svc as never);

    expect(read.result.status).toBe(200);
    const body = read.result.body as {
      state: string;
      captcha: { nonce: string; question: string };
    };
    expect(body.state).toBe("ready");
    expect(body.captcha.question).toMatch(/^What is \d+ \+ \d+\?$/);
    expect(svc.cacheSet).toHaveBeenCalled();

    const stored = svc.cacheSet.mock.calls[0]?.[1] as {
      tokenHash: string;
      answer: string;
    };
    expect(stored.tokenHash).toBe(hashVerificationToken(raw));

    svc.cacheGet.mockResolvedValue(stored);
    const completeRoute = svc.registered[3]!;
    const complete = context(
      "/api/v1/verification/x/complete",
      { token: raw },
      { nonce: body.captcha.nonce, answer: stored.answer },
    );
    await completeRoute.handler(complete.ctx as never, svc as never);

    expect(complete.result.status).toBe(200);
    expect(complete.result.body).toMatchObject({ ok: true });
    expect(svc.db.verification.claimToken).toHaveBeenCalled();
    expect(svc.modlog.createCase).toHaveBeenCalled();
  });
});
