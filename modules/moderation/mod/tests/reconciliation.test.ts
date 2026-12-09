import { createMockModuleServices } from "@lumi/module-kit/testing";
import { AuditLogEvent } from "discord.js";
import { describe, expect, it } from "vitest";
import {
  type AuditSnapshot,
  classifyAuditChange,
  dedupeDrifts,
  formatDriftLines,
  type ReconcileCase,
  readReconcileJournal,
  reconcileActionForCaseType,
  reconcileAuditDrift,
  rememberReconcilableCase,
} from "../reconciliation.js";

const GuildId = "111111111111111111";
const Base = new Date("2026-01-01T12:00:00.000Z");

function snapshot(overrides: Partial<AuditSnapshot> = {}): AuditSnapshot {
  return {
    entryId: "entry-1",
    action: "ban",
    targetId: "222222222222222222",
    targetIsBot: false,
    executorId: "333333333333333333",
    createdAt: Base,
    ...overrides,
  };
}

function reconcileCase(overrides: Partial<ReconcileCase> = {}): ReconcileCase {
  return {
    caseId: "case-id-1",
    caseNumber: 1,
    action: "ban",
    targetId: "222222222222222222",
    moderatorId: "333333333333333333",
    createdAt: Base,
    ...overrides,
  };
}

describe("audit reconciliation classification", () => {
  it("maps case types to reconcilable actions", () => {
    expect(reconcileActionForCaseType("BAN")).toBe("ban");
    expect(reconcileActionForCaseType("timeout")).toBe("timeout");
    expect(reconcileActionForCaseType("WARN")).toBeNull();
    expect(reconcileActionForCaseType(null)).toBeNull();
  });

  it("recognises bans, kicks, timeouts, and quarantine role adds", () => {
    expect(classifyAuditChange(AuditLogEvent.MemberBanAdd, [], [], null)).toBe(
      "ban",
    );
    expect(classifyAuditChange(AuditLogEvent.MemberKick, [], [], null)).toBe(
      "kick",
    );
    expect(
      classifyAuditChange(
        AuditLogEvent.MemberUpdate,
        ["communicationDisabledUntil"],
        [],
        null,
      ),
    ).toBe("timeout");
    expect(
      classifyAuditChange(
        AuditLogEvent.MemberRoleUpdate,
        ["$add"],
        ["quarantine-role"],
        "quarantine-role",
      ),
    ).toBe("quarantine");
    expect(
      classifyAuditChange(
        AuditLogEvent.MemberRoleUpdate,
        ["$add"],
        ["other-role"],
        "quarantine-role",
      ),
    ).toBeNull();
  });
});

describe("reconcileAuditDrift", () => {
  it("reports actions with no matching case", () => {
    const drifts = reconcileAuditDrift(GuildId, [snapshot()], []);
    expect(drifts).toHaveLength(1);
    expect(drifts[0]).toMatchObject({
      kind: "action_without_case",
      targetId: "222222222222222222",
      action: "ban",
    });
  });

  it("reports cases with no matching action", () => {
    const drifts = reconcileAuditDrift(GuildId, [], [reconcileCase()]);
    expect(drifts).toHaveLength(1);
    expect(drifts[0]).toMatchObject({
      kind: "case_without_action",
      caseNumber: 1,
    });
  });

  it("reports executor mismatches for matched pairs", () => {
    const drifts = reconcileAuditDrift(
      GuildId,
      [snapshot({ executorId: "999999999999999999" })],
      [reconcileCase()],
    );
    expect(drifts).toHaveLength(1);
    expect(drifts[0]).toMatchObject({
      kind: "executor_mismatch",
      caseNumber: 1,
      moderatorId: "333333333333333333",
      executorId: "999999999999999999",
    });
  });

  it("ignores pairs inside the tolerance window", () => {
    const drifts = reconcileAuditDrift(
      GuildId,
      [snapshot()],
      [reconcileCase({ createdAt: new Date(Base.getTime() + 60_000) })],
    );
    expect(drifts).toEqual([]);
  });

  it("ignores pairs outside the tolerance window", () => {
    const drifts = reconcileAuditDrift(
      GuildId,
      [snapshot()],
      [reconcileCase({ createdAt: new Date(Base.getTime() + 10 * 60_000) })],
    );
    expect(drifts.map((drift) => drift.kind)).toEqual([
      "action_without_case",
      "case_without_action",
    ]);
  });

  it("deduplicates the same drift within one run", () => {
    const drifts = reconcileAuditDrift(
      GuildId,
      [snapshot(), snapshot()],
      [],
    );
    const unique = dedupeDrifts(drifts);
    expect(unique).toHaveLength(1);
  });

  it("formats a report bounded to the requested line count", () => {
    const drifts = dedupeDrifts(
      reconcileAuditDrift(
        GuildId,
        [
          snapshot({ entryId: "a", targetId: "1" }),
          snapshot({ entryId: "b", targetId: "2" }),
        ],
        [],
      ),
    );
    expect(formatDriftLines(drifts, 1)).toHaveLength(1);
  });
});

describe("reconcile journal", () => {
  it("round-trips recent cases through module data", async () => {
    const services = createMockModuleServices({ moduleName: "mod" });
    await rememberReconcilableCase(services, GuildId, reconcileCase());

    await expect(readReconcileJournal(services, GuildId)).resolves.toEqual([
      reconcileCase(),
    ]);
  });

  it("drops malformed journal entries", async () => {
    const services = createMockModuleServices({ moduleName: "mod" });
    await services.data
      .guild(GuildId)
      .set("reconcile-cases", [{ caseId: "broken" }, null]);

    await expect(readReconcileJournal(services, GuildId)).resolves.toEqual([]);
  });
});
