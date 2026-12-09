import { createMockModuleServices } from "@lumi/module-kit/testing";
import { describe, expect, it, vi } from "vitest";
import {
  filterCases,
  isCaseArchived,
  type ModerationCaseRow,
  paginateCases,
  parseDateBoundary,
  selectActiveWarnings,
  summarizeCases,
  withCaseArchiveFlag,
} from "../cases.js";
import { buildMyWarningsCard } from "../commands/mywarnings.js";

const GuildId = "111111111111111111";
const UserId = "222222222222222222";
const OtherUserId = "333333333333333333";
const ModeratorId = "444444444444444444";
const OtherModeratorId = "555555555555555555";

let nextCaseNumber = 1;

function row(overrides: Partial<ModerationCaseRow> = {}): ModerationCaseRow {
  const caseNumber = overrides.caseNumber ?? nextCaseNumber++;
  return {
    id: `case-${caseNumber}`,
    caseNumber,
    guildId: GuildId,
    type: "WARN",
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

describe("case filters", () => {
  it("filters by target, moderator, type, state, and date range", () => {
    const rows = [
      row({ type: "WARN", active: true }),
      row({ type: "BAN", active: true, moderatorId: OtherModeratorId }),
      row({ type: "KICK", active: false }),
      row({ type: "WARN", createdAt: new Date("2025-06-01T00:00:00.000Z") }),
    ];

    expect(
      filterCases(rows, { targetId: UserId, archived: "exclude" }),
    ).toHaveLength(4);

    expect(
      filterCases(rows, {
        targetId: UserId,
        type: "warn",
        archived: "exclude",
      }),
    ).toHaveLength(2);

    expect(
      filterCases(rows, {
        targetId: UserId,
        active: true,
        archived: "exclude",
      }),
    ).toHaveLength(3);

    expect(
      filterCases(rows, {
        targetId: UserId,
        moderatorId: OtherModeratorId,
        archived: "exclude",
      }),
    ).toHaveLength(1);

    const from = new Date("2025-12-01T00:00:00.000Z");
    const to = new Date("2026-01-02T00:00:00.000Z");
    expect(
      filterCases(rows, { targetId: UserId, from, to, archived: "exclude" }),
    ).toHaveLength(3);
  });

  it("hides archived cases by default and can select only them", () => {
    const rows = [
      row(),
      row({ metadata: { archived: true } }),
      row({ metadata: { archived: true } }),
    ];

    expect(
      filterCases(rows, { targetId: UserId, archived: "exclude" }),
    ).toHaveLength(1);
    expect(
      filterCases(rows, { targetId: UserId, archived: "include" }),
    ).toHaveLength(3);
    expect(
      filterCases(rows, { targetId: UserId, archived: "only" }),
    ).toHaveLength(2);
  });

  it("rejects cases belonging to another target", () => {
    const rows = [row({ targetId: OtherUserId })];
    expect(
      filterCases(rows, { targetId: UserId, archived: "exclude" }),
    ).toEqual([]);
  });

  it("counts active, closed, and archived cases", () => {
    const rows = [
      row(),
      row({ active: false }),
      row({ metadata: { archived: true } }),
    ];
    expect(summarizeCases(rows)).toEqual({
      total: 3,
      active: 2,
      closed: 1,
      archived: 1,
    });
  });
});

describe("case pagination", () => {
  it("clamps page numbers and slices rows", () => {
    const rows = Array.from({ length: 12 }, () => row());

    const first = paginateCases(rows, 0, 10);
    expect(first.items).toHaveLength(10);
    expect(first).toMatchObject({ page: 1, totalPages: 2, total: 12 });

    const second = paginateCases(rows, 1, 10);
    expect(second.items).toHaveLength(2);

    const clamped = paginateCases(rows, 99, 10);
    expect(clamped.page).toBe(2);
  });
});

describe("archive flag", () => {
  it("sets and clears the metadata flag without touching other keys", () => {
    const archived = withCaseArchiveFlag(
      { oldRoles: ["role-1"] },
      true,
      ModeratorId,
      new Date("2026-01-01T00:00:00.000Z"),
    );
    expect(archived).toMatchObject({
      archived: true,
      archivedBy: ModeratorId,
      oldRoles: ["role-1"],
    });
    expect(isCaseArchived(row({ metadata: archived }))).toBe(true);

    const cleared = withCaseArchiveFlag(archived, false, ModeratorId);
    expect(cleared.archived).toBe(false);
    expect(cleared.archivedAt).toBeUndefined();
    expect(isCaseArchived(row({ metadata: cleared }))).toBe(false);
  });

  it("parses date-only and ISO boundaries", () => {
    expect(parseDateBoundary("2026-02-03", false)?.toISOString()).toBe(
      "2026-02-03T00:00:00.000Z",
    );
    expect(parseDateBoundary("2026-02-03", true)?.toISOString()).toBe(
      "2026-02-03T23:59:59.999Z",
    );
    expect(parseDateBoundary("not-a-date", false)).toBeNull();
  });
});

describe("active warning selection", () => {
  it("only returns the caller's active, non-archived warnings", () => {
    const rows = [
      row({ type: "WARN", active: true }),
      row({ type: "WARN", active: false }),
      row({ type: "WARN", metadata: { archived: true } }),
      row({ type: "BAN", active: true }),
      row({ type: "WARN", active: true, targetId: OtherUserId }),
    ];

    const warnings = selectActiveWarnings(rows, UserId);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.targetId).toBe(UserId);
    expect(warnings[0]?.type).toBe("WARN");
  });

  it("builds a card using only the caller's warnings", async () => {
    const rows = [
      row({ type: "WARN", moderatorId: ModeratorId }),
      row({
        type: "WARN",
        targetId: OtherUserId,
        moderatorId: OtherModeratorId,
      }),
    ];
    const fetchUser = vi.fn(async (id: string) => ({
      id,
      tag: `${id}#0001`,
    }));
    const listForTarget = vi.fn(async () => [...rows]);
    const services = createMockModuleServices({
      moduleName: "mod",
      db: { moderation: { listForTarget } as never },
      client: {
        users: { cache: new Map(), fetch: fetchUser },
      } as never,
    });

    await buildMyWarningsCard(services, GuildId, UserId, "user#0001");

    expect(listForTarget).toHaveBeenCalledWith(GuildId, UserId, 0, 200);
    expect(fetchUser).toHaveBeenCalledWith(ModeratorId);
    expect(fetchUser).not.toHaveBeenCalledWith(OtherModeratorId);
  });
});
