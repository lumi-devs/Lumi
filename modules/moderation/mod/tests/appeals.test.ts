import { createMockModuleServices } from "@lumi/module-kit/testing";
import {
  ChannelType,
  type Guild,
  type GuildMember,
  type ThreadChannel,
  type User,
} from "discord.js";
import { describe, expect, it, vi } from "vitest";
import {
  type AppealRecord,
  decideAppeal,
  openAppeal,
  resolveAppealCase,
} from "../appeals.js";
import type { ModerationCaseRow } from "../cases.js";

const GuildId = "111111111111111111";
const UserId = "222222222222222222";
const ModeratorId = "333333333333333333";

function caseRow(overrides: Partial<ModerationCaseRow> = {}): ModerationCaseRow {
  return {
    id: "case-id-1",
    caseNumber: 7,
    guildId: GuildId,
    type: "BAN",
    targetId: UserId,
    moderatorId: ModeratorId,
    reason: "Spam",
    messageId: null,
    channelId: null,
    metadata: {},
    duration: null,
    expiresAt: null,
    active: true,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    ...overrides,
  } as ModerationCaseRow;
}

function userStub(): User {
  return {
    id: UserId,
    tag: "user#0001",
    username: "user",
  } as unknown as User;
}

function moderatorStub(): GuildMember {
  return {
    id: ModeratorId,
    user: { tag: "mod#0001" },
    roles: { highest: { position: 10 } },
  } as unknown as GuildMember;
}

function threadStub() {
  return {
    id: "thread-1",
    isTextBased: () => true,
    isThread: () => true,
    members: { add: vi.fn(async () => undefined) },
    send: vi.fn(async () => undefined),
    delete: vi.fn(async () => undefined),
    setLocked: vi.fn(async () => undefined),
    setArchived: vi.fn(async () => undefined),
  } as unknown as ThreadChannel & {
    send: ReturnType<typeof vi.fn>;
    setLocked: ReturnType<typeof vi.fn>;
    setArchived: ReturnType<typeof vi.fn>;
  };
}

function parentStub(thread: ThreadChannel) {
  return {
    type: ChannelType.GuildText,
    isTextBased: () => true,
    isThread: () => false,
    threads: { create: vi.fn(async () => thread) },
  };
}

interface HarnessOptions {
  readonly rows?: readonly ModerationCaseRow[];
  readonly cooldownHours?: number;
  readonly createThread?: ReturnType<typeof vi.fn>;
  readonly member?: GuildMember | null;
  readonly closeCase?: ReturnType<typeof vi.fn>;
  readonly createCase?: ReturnType<typeof vi.fn>;
}

function harness(options: HarnessOptions = {}) {
  const rows = options.rows ?? [caseRow()];
  const thread = threadStub();
  const parent = parentStub(thread);
  const member = options.member ?? null;
  const banRemove = vi.fn(async () => undefined);
  const guild = {
    id: GuildId,
    ownerId: "999999999999999999",
    channels: { fetch: vi.fn(async () => parent) },
    bans: { remove: banRemove },
    members: { fetch: vi.fn(async () => member) },
  } as unknown as Guild;

  const findCase = (guildId: string, caseNumber: number) =>
    rows.find((row) => row.guildId === guildId && row.caseNumber === caseNumber) ??
    null;
  const createCase =
    options.createCase ??
    vi.fn(async () => ({
      id: "warn-id",
      caseNumber: 8,
      guildId: GuildId,
      action: "WARN",
      targetId: UserId,
      moderatorId: ModeratorId,
      createdAt: new Date(),
    }));
  const closeCase =
    options.closeCase ??
    vi.fn(async () => ({
      id: "case-id-1",
      caseNumber: 7,
      guildId: GuildId,
      action: "BAN",
      targetId: UserId,
      moderatorId: ModeratorId,
      createdAt: new Date(),
    }));

  const services = createMockModuleServices({
    moduleName: "mod",
    moduleConfig: {
      read: async () => ({
        appealsEnabled: true,
        appealChannelId: "444444444444444444",
        appealCooldownHours: options.cooldownHours ?? 0,
      }),
    },
    db: {
      moderation: {
        findByNumber: vi.fn(findCase),
        listForTarget: vi.fn(async () => [...rows]),
        amend: vi.fn(async (_guildId, caseNumber, patch) => {
          const row = findCase(GuildId, caseNumber);
          return row ? { ...row, ...patch } : null;
        }),
      } as never,
    },
    modlog: {
      registerCaseType: vi.fn(),
      createCase,
      closeCase,
      listExpiredCases: vi.fn(async () => []),
    } as never,
    client: {
      users: {
        fetch: vi.fn(async () => userStub()),
        cache: new Map(),
      },
      channels: {
        fetch: vi.fn(async () => thread),
      },
    } as never,
  });

  return {
    services,
    guild,
    thread,
    parent,
    banRemove,
    closeCase,
    createCase,
    findCase,
  };
}

async function seedAppeal(
  services: ReturnType<typeof harness>["services"],
  overrides: Partial<AppealRecord> = {},
): Promise<AppealRecord> {
  const record: AppealRecord = {
    caseId: "case-id-1",
    caseNumber: 7,
    userId: UserId,
    threadId: "thread-1",
    reason: "Please review",
    status: "open",
    createdAt: new Date().toISOString(),
    ...overrides,
  };
  await services.data.guild(GuildId).set(`appeal:${record.caseId}`, record);
  return record;
}

describe("appeals", () => {
  it("opens a private thread and records the appeal", async () => {
    const { services, guild, thread, parent } = harness();

    const result = await openAppeal({
      services,
      guild,
      user: userStub(),
      caseNumber: 7,
      reason: "Please review",
    });

    expect(result.ok).toBe(true);
    expect(parent.threads.create).toHaveBeenCalledWith(
      expect.objectContaining({ type: ChannelType.PrivateThread }),
    );
    expect(thread.send).toHaveBeenCalled();
    const stored = await services.data
      .guild(GuildId)
      .get<AppealRecord>("appeal:case-id-1");
    expect(stored).toMatchObject({
      caseNumber: 7,
      userId: UserId,
      status: "open",
    });
  });

  it("rejects a second appeal for the same case", async () => {
    const { services, guild } = harness();
    await seedAppeal(services);

    const result = await openAppeal({
      services,
      guild,
      user: userStub(),
      caseNumber: 7,
      reason: "Again",
    });

    expect(result).toMatchObject({
      ok: false,
      title: "Appeal already open",
    });
  });

  it("enforces the configured cooldown across cases", async () => {
    const { services, guild } = harness({
      cooldownHours: 24,
      rows: [caseRow(), caseRow({ id: "case-id-2", caseNumber: 8 })],
    });

    const first = await openAppeal({
      services,
      guild,
      user: userStub(),
      caseNumber: 7,
      reason: "First",
    });
    expect(first.ok).toBe(true);

    const second = await openAppeal({
      services,
      guild,
      user: userStub(),
      caseNumber: 8,
      reason: "Second",
    });
    expect(second).toMatchObject({ ok: false, title: "Cooldown" });
  });

  it("refuses appeals for another user's case", async () => {
    const { services } = harness();
    const eligibility = await resolveAppealCase(
      services,
      GuildId,
      "555555555555555555",
      7,
    );
    expect(eligibility).toMatchObject({ ok: false, title: "Not your case" });
  });

  it("refuses appeals for archived cases", async () => {
    const { services } = harness({
      rows: [caseRow({ metadata: { archived: true } })],
    });
    const eligibility = await resolveAppealCase(services, GuildId, UserId, 7);
    expect(eligibility).toMatchObject({ ok: false, title: "Case archived" });
  });

  it("revokes a ban and is idempotent on a second decision", async () => {
    const { services, guild, banRemove, closeCase } = harness();
    await seedAppeal(services);

    const first = await decideAppeal({
      services,
      guild,
      caseNumber: 7,
      decision: "revoke",
      moderator: moderatorStub(),
      reason: "Not spam",
    });

    expect(first.ok).toBe(true);
    expect(banRemove).toHaveBeenCalledWith(UserId, "Not spam");
    expect(closeCase).toHaveBeenCalledWith(
      expect.objectContaining({ caseId: "case-id-1" }),
    );
    const stored = await services.data
      .guild(GuildId)
      .get<AppealRecord>("appeal:case-id-1");
    expect(stored?.status).toBe("revoked");

    const second = await decideAppeal({
      services,
      guild,
      caseNumber: 7,
      decision: "revoke",
      moderator: moderatorStub(),
      reason: "Not spam",
    });

    expect(second).toMatchObject({ ok: true, alreadyDecided: true });
    expect(banRemove).toHaveBeenCalledTimes(1);
    expect(closeCase).toHaveBeenCalledTimes(1);
  });

  it("reduces a timeout and records a replacement warning", async () => {
    const timeout = vi.fn(async () => undefined);
    const member = {
      id: UserId,
      isCommunicationDisabled: () => true,
      timeout,
    } as unknown as GuildMember;
    const { services, guild, createCase } = harness({
      rows: [caseRow({ type: "TIMEOUT" })],
      member,
    });
    await seedAppeal(services);

    const result = await decideAppeal({
      services,
      guild,
      caseNumber: 7,
      decision: "reduce",
      moderator: moderatorStub(),
      reason: "Shorten",
    });

    expect(result.ok).toBe(true);
    expect(timeout).toHaveBeenCalledWith(null, "Shorten");
    expect(createCase).toHaveBeenCalledWith(
      expect.objectContaining({ action: "warn", targetId: UserId }),
    );
  });

  it("upholds without reversing the punishment", async () => {
    const { services, guild, banRemove, closeCase } = harness();
    await seedAppeal(services);

    const result = await decideAppeal({
      services,
      guild,
      caseNumber: 7,
      decision: "uphold",
      moderator: moderatorStub(),
      reason: "Valid",
    });

    expect(result.ok).toBe(true);
    expect(banRemove).not.toHaveBeenCalled();
    expect(closeCase).not.toHaveBeenCalled();
    const stored = await services.data
      .guild(GuildId)
      .get<AppealRecord>("appeal:case-id-1");
    expect(stored?.status).toBe("upheld");
  });
});
