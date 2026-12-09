import { createMockModuleServices } from "@lumi/module-kit/testing";
import { describe, expect, it } from "vitest";
import { getStickyRolesConfig } from "../config.js";
import {
  buildSnapshotRoleIds,
  isSnapshotExpired,
  planStickyRestore,
  type StickyRoleMeta,
} from "../logic.js";
import {
  loadStickySnapshot,
  pruneSnapshotRoles,
  saveStickySnapshot,
} from "../store.js";

function role(
  id: string,
  position: number,
  managed = false,
): StickyRoleMeta {
  return { id, position, managed };
}

function services() {
  return createMockModuleServices({ moduleName: "stickyroles" });
}

describe("sticky role configuration", () => {
  it("returns defaults when no settings are stored", async () => {
    const mock = services();
    const config = await getStickyRolesConfig(mock, "guild-1");
    expect(config).toMatchObject({
      restoreOnRejoin: true,
      snapshotTtlDays: 30,
      restoreMutedRole: false,
    });
  });

  it("returns null instead of defaults for malformed settings", async () => {
    const mock = services();
    await mock.moduleConfig.save("guild-1", "stickyroles", {
      restoreOnRejoin: "yes",
    });
    expect(await getStickyRolesConfig(mock, "guild-1")).toBeNull();
  });
});

describe("sticky role snapshots", () => {
  it("filters everyone, managed, booster, mute, excluded, and truncates", () => {
    const roles = [
      role("everyone", 0),
      role("managed", 30, true),
      role("booster", 25),
      role("mute", 20),
      role("excluded", 15),
      role("high", 10),
      role("low", 5),
    ];

    const roleIds = buildSnapshotRoleIds({
      roles,
      everyoneRoleId: "everyone",
      boosterRoleId: "booster",
      muteRoleId: "mute",
      excludedRoleIds: ["excluded"],
      restoreMutedRole: false,
      maxRoles: 50,
    });

    expect(roleIds).toEqual(["high", "low"]);
  });

  it("keeps the mute role only when restoring it is configured", () => {
    const roles = [role("mute", 20), role("member", 10)];

    expect(
      buildSnapshotRoleIds({
        roles,
        everyoneRoleId: "everyone",
        boosterRoleId: null,
        muteRoleId: "mute",
        excludedRoleIds: [],
        restoreMutedRole: true,
        maxRoles: 50,
      }),
    ).toEqual(["mute", "member"]);
  });

  it("bounds the snapshot to 50 roles by position", () => {
    const roles = Array.from({ length: 60 }, (_value, index) =>
      role(`role-${index}`, index),
    );

    const roleIds = buildSnapshotRoleIds({
      roles,
      everyoneRoleId: "everyone",
      boosterRoleId: null,
      muteRoleId: null,
      excludedRoleIds: [],
      restoreMutedRole: false,
      maxRoles: 50,
    });

    expect(roleIds).toHaveLength(50);
    expect(roleIds[0]).toBe("role-59");
    expect(roleIds.at(-1)).toBe("role-10");
  });
});

describe("sticky role restore planning", () => {
  const roles = new Map<string, StickyRoleMeta>([
    ["low", role("low", 5)],
    ["high", role("high", 20)],
    ["held", role("held", 4)],
  ]);

  it("applies only existing roles below the bot's highest role", () => {
    const plan = planStickyRestore({
      snapshotRoleIds: ["low", "high", "held", "deleted"],
      currentRoleIds: new Set(["held"]),
      roles,
      everyoneRoleId: "everyone",
      botTopPosition: 10,
      botIsOwner: false,
      muteRoleId: null,
      memberHasMuteRole: false,
      restoreMutedRole: false,
    });

    expect(plan.applyRoleIds).toEqual(["low"]);
    expect(plan.skippedRoleIds).toEqual(["high"]);
    expect(plan.alreadyHeldRoleIds).toEqual(["held"]);
    expect(plan.missingRoleIds).toEqual(["deleted"]);
  });

  it("lets the guild owner bypass the role position check", () => {
    const plan = planStickyRestore({
      snapshotRoleIds: ["high"],
      currentRoleIds: new Set(),
      roles,
      everyoneRoleId: "everyone",
      botTopPosition: 1,
      botIsOwner: true,
      muteRoleId: null,
      memberHasMuteRole: false,
      restoreMutedRole: false,
    });

    expect(plan.applyRoleIds).toEqual(["high"]);
  });

  it("lets an active mute win over the snapshot", () => {
    const plan = planStickyRestore({
      snapshotRoleIds: ["low", "mute"],
      currentRoleIds: new Set(["mute"]),
      roles: new Map([...roles, ["mute", role("mute", 6)]]),
      everyoneRoleId: "everyone",
      botTopPosition: 10,
      botIsOwner: false,
      muteRoleId: "mute",
      memberHasMuteRole: true,
      restoreMutedRole: false,
    });

    expect(plan.blockedByMute).toBe(true);
    expect(plan.applyRoleIds).toEqual([]);
  });

  it("does not restore the mute role unless configured", () => {
    const plan = planStickyRestore({
      snapshotRoleIds: ["mute", "low"],
      currentRoleIds: new Set(),
      roles: new Map([...roles, ["mute", role("mute", 6)]]),
      everyoneRoleId: "everyone",
      botTopPosition: 10,
      botIsOwner: false,
      muteRoleId: "mute",
      memberHasMuteRole: false,
      restoreMutedRole: false,
    });

    expect(plan.applyRoleIds).toEqual(["low"]);
    expect(plan.skippedRoleIds).toEqual(["mute"]);
  });
});

describe("sticky role snapshot storage", () => {
  it("expires a snapshot after its TTL", async () => {
    const mock = services();
    const capturedAt = Date.now();
    await saveStickySnapshot(mock, {
      guildId: "guild-1",
      userId: "user-1",
      roleIds: ["role-a"],
      capturedAt,
      ttlMs: 5_000,
    });

    expect(
      await loadStickySnapshot(mock, "guild-1", "user-1", capturedAt + 4_999),
    ).not.toBeNull();
    expect(isSnapshotExpired(capturedAt, 5_000, capturedAt + 5_000)).toBe(true);
    expect(
      await loadStickySnapshot(mock, "guild-1", "user-1", capturedAt + 5_000),
    ).toBeNull();
  });

  it("prunes deleted roles lazily and keeps the remaining snapshot", async () => {
    const mock = services();
    const capturedAt = Date.now();
    await saveStickySnapshot(mock, {
      guildId: "guild-1",
      userId: "user-1",
      roleIds: ["role-a", "role-b"],
      capturedAt,
      ttlMs: 5_000,
    });
    const snapshot = await loadStickySnapshot(
      mock,
      "guild-1",
      "user-1",
      capturedAt,
    );
    expect(snapshot).not.toBeNull();

    await pruneSnapshotRoles(
      mock,
      "guild-1",
      "user-1",
      snapshot!,
      ["role-b"],
    );

    const pruned = await loadStickySnapshot(
      mock,
      "guild-1",
      "user-1",
      capturedAt,
    );
    expect(pruned?.roleIds).toEqual(["role-a"]);
  });
});
