import { createMockModuleServices } from "@lumi/module-kit/testing";
import type { Guild, GuildMember, Role } from "discord.js";
import { PermissionFlagsBits } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { ModerationConfigKey, RestrictionStateKey } from "../constants.js";
import {
  applyRestriction,
  closeExpiredRestrictions,
  listActiveRestrictions,
  type RestrictionRecord,
  type RestrictionState,
  readRestrictionState,
  removeRestriction,
} from "../restrictions.js";

const guildId = "123456789012345678";
const memberId = "111111111111111111";
const otherMemberId = "222222222222222222";
const roleId = "333333333333333333";
const otherRoleId = "444444444444444444";
const actorId = "555555555555555555";
const ownerId = "999999999999999999";

interface RoleOptions {
  id?: string;
  name?: string;
  managed?: boolean;
  position?: number;
  administrator?: boolean;
}

function fakeRole(options: RoleOptions = {}): Role {
  const administrator = options.administrator ?? false;
  return {
    id: options.id ?? roleId,
    name: options.name ?? "Restricted",
    managed: options.managed ?? false,
    position: options.position ?? 5,
    permissions: {
      has: (flag: bigint) =>
        administrator && flag === PermissionFlagsBits.Administrator,
    },
  } as unknown as Role;
}

function fakeMember(
  id = memberId,
  held: readonly string[] = [],
): { member: GuildMember; held: Set<string>; add: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn> } {
  const heldRoles = new Set(held);
  const add = vi.fn(async (roleIds: readonly string[]) => {
    for (const roleId of roleIds) heldRoles.add(roleId);
    return null;
  });
  const remove = vi.fn(async (roleIds: readonly string[]) => {
    for (const roleId of roleIds) heldRoles.delete(roleId);
    return null;
  });
  return {
    member: {
      id,
      roles: {
        cache: { has: (id: string) => heldRoles.has(id) },
        add,
        remove,
      },
    } as unknown as GuildMember,
    held: heldRoles,
    add,
    remove,
  };
}

function fakeGuild(
  roles: readonly Role[],
  members: ReadonlyMap<string, GuildMember>,
): Guild {
  const cache = new Map(roles.map((role) => [role.id, role]));
  return {
    id: guildId,
    ownerId,
    roles: {
      cache,
      fetch: async (id: string) => cache.get(id) ?? null,
    },
    members: {
      me: { roles: { highest: { position: 100 } } },
      fetch: async (id: string) => members.get(id) ?? null,
    },
  } as unknown as Guild;
}

function fakeActor(position = 50): GuildMember {
  return {
    id: actorId,
    roles: { highest: { position } },
  } as unknown as GuildMember;
}

function caseRecord(caseNumber: number) {
  return {
    id: `case-${caseNumber}`,
    caseNumber,
    guildId,
    action: "RESTRICT_ATTACHMENTS",
    targetId: memberId,
    moderatorId: actorId,
    createdAt: new Date(),
  };
}

interface HarnessOptions {
  roles?: readonly Role[];
  restrictionRoles?: Record<string, string[]>;
  createCase?: ReturnType<typeof vi.fn>;
  closeCase?: ReturnType<typeof vi.fn>;
}

async function harness(options: HarnessOptions = {}) {
  const createCase =
    options.createCase ?? vi.fn(async () => caseRecord(1));
  const closeCase = options.closeCase ?? vi.fn(async () => caseRecord(1));
  const services = createMockModuleServices({
    moduleName: "mod",
    modlog: {
      registerCaseType: vi.fn(),
      createCase,
      closeCase,
      listExpiredCases: vi.fn(async () => []),
    } as never,
  });
  await services.moduleConfig.save(guildId, ModerationConfigKey, {
    restrictionRoles: options.restrictionRoles ?? { attachments: [roleId] },
    restrictionDefaultMinutes: 60,
  });
  const roles = options.roles ?? [fakeRole()];
  const { member, held, add, remove } = fakeMember();
  const guild = fakeGuild(roles, new Map([[memberId, member]]));
  return { services, guild, member, held, add, remove, createCase, closeCase };
}

describe("restriction apply", () => {
  it("applies the roles, records a case, and stores a durable expiry", async () => {
    const { services, guild, member, held, add, createCase } = await harness();

    const result = await applyRestriction({
      services,
      guild,
      member,
      actor: fakeActor(),
      type: "attachments",
      durationMs: 60 * 60_000,
      reason: "Spamming images",
      caseLink: { channelId: "666666666666666666" },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.extended).toBe(false);
    expect(result.caseRecorded).toBe(true);
    expect(add).toHaveBeenCalledWith([roleId], "Spamming images");
    expect(held.has(roleId)).toBe(true);
    expect(createCase).toHaveBeenCalledWith(
      expect.objectContaining({
        guildId,
        action: "restrict_attachments",
        targetId: memberId,
        moderatorId: actorId,
        reason: "Spamming images",
        channelId: "666666666666666666",
        expiresAt: expect.any(Date),
        metadata: {
          restrictionType: "attachments",
          roleIds: [roleId],
          previousCaseId: null,
        },
      }),
    );

    const state = await readRestrictionState(services, guildId, memberId);
    expect(state.attachments?.caseNumber).toBe(1);
    expect(state.attachments?.roleIds).toEqual([roleId]);
    expect(Date.parse(state.attachments?.expiresAt ?? "")).toBeGreaterThan(
      Date.now(),
    );
  });

  it("extends an existing restriction and replaces its case", async () => {
    const createCase = vi
      .fn()
      .mockResolvedValueOnce(caseRecord(1))
      .mockResolvedValueOnce(caseRecord(2));
    const closeCase = vi.fn(async () => caseRecord(1));
    const { services, guild, member, remove } = await harness({
      createCase,
      closeCase,
    });

    const first = await applyRestriction({
      services,
      guild,
      member,
      actor: fakeActor(),
      type: "attachments",
      durationMs: 60 * 60_000,
      reason: "First",
    });
    expect(first.ok).toBe(true);
    const firstState = await readRestrictionState(services, guildId, memberId);

    const second = await applyRestriction({
      services,
      guild,
      member,
      actor: fakeActor(),
      type: "attachments",
      durationMs: 30 * 60_000,
      reason: "Second",
    });

    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.extended).toBe(true);
    expect(second.record.caseNumber).toBe(2);
    expect(closeCase).toHaveBeenCalledWith({
      guildId,
      caseId: "case-1",
      reason: "Replaced by a restriction extension",
    });
    expect(remove).not.toHaveBeenCalled();
    expect(new Date(second.record.expiresAt).getTime()).toBeGreaterThan(
      Date.parse(firstState.attachments?.expiresAt ?? ""),
    );
    const state = await readRestrictionState(services, guildId, memberId);
    expect(Object.keys(state)).toEqual(["attachments"]);
  });

  it("refuses roles above the bot without touching the member", async () => {
    const { services, guild, member, add, createCase } = await harness({
      roles: [fakeRole({ position: 100, name: "Too High" })],
    });

    const result = await applyRestriction({
      services,
      guild,
      member,
      actor: fakeActor(150),
      type: "attachments",
      durationMs: 60 * 60_000,
      reason: "Nope",
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("roles");
    if (result.reason !== "roles") return;
    expect(result.problems).toEqual([
      { kind: "bot-hierarchy", roleId, roleName: "Too High" },
    ]);
    expect(add).not.toHaveBeenCalled();
    expect(createCase).not.toHaveBeenCalled();
  });

  it("refuses roles above the acting moderator", async () => {
    const { services, guild, member, add } = await harness({
      roles: [fakeRole({ position: 60, name: "Staff" })],
    });

    const result = await applyRestriction({
      services,
      guild,
      member,
      actor: fakeActor(50),
      type: "attachments",
      durationMs: 60 * 60_000,
      reason: "Nope",
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("roles");
    if (result.reason !== "roles") return;
    expect(result.problems).toEqual([
      { kind: "actor-hierarchy", roleId, roleName: "Staff" },
    ]);
    expect(add).not.toHaveBeenCalled();
  });

  it("fails loudly when the configured role no longer exists", async () => {
    const { services, guild, member, add, createCase } = await harness({
      roles: [],
    });

    const result = await applyRestriction({
      services,
      guild,
      member,
      actor: fakeActor(),
      type: "attachments",
      durationMs: 60 * 60_000,
      reason: "Nope",
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("roles");
    if (result.reason !== "roles") return;
    expect(result.problems).toEqual([{ kind: "missing", roleId }]);
    expect(add).not.toHaveBeenCalled();
    expect(createCase).not.toHaveBeenCalled();
  });

  it("refuses unconfigured restriction types", async () => {
    const { services, guild, member } = await harness({ roles: [fakeRole()] });

    const result = await applyRestriction({
      services,
      guild,
      member,
      actor: fakeActor(),
      type: "voice",
      durationMs: 60 * 60_000,
      reason: "Nope",
    });

    expect(result).toEqual({ ok: false, reason: "unconfigured" });
  });

  it("refuses roles that carry Administrator", async () => {
    const { services, guild, member } = await harness({
      roles: [fakeRole({ administrator: true, name: "Admin" })],
    });

    const result = await applyRestriction({
      services,
      guild,
      member,
      actor: fakeActor(),
      type: "attachments",
      durationMs: 60 * 60_000,
      reason: "Nope",
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    if (result.reason !== "roles") throw new Error("expected role problems");
    expect(result.problems).toEqual([
      { kind: "administrator", roleId, roleName: "Admin" },
    ]);
  });
});

describe("restriction removal", () => {
  it("removes roles, closes the case, and clears the state", async () => {
    const { services, guild, member, held, remove, closeCase } =
      await harness();
    await applyRestriction({
      services,
      guild,
      member,
      actor: fakeActor(),
      type: "attachments",
      durationMs: 60 * 60_000,
      reason: "Applied",
    });

    const result = await removeRestriction({
      services,
      guild,
      member,
      type: "attachments",
      reason: "Lifted",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rolesRemoved).toBe(1);
    expect(result.caseClosed).toBe(true);
    expect(remove).toHaveBeenCalledWith([roleId], "Lifted");
    expect(held.has(roleId)).toBe(false);
    expect(closeCase).toHaveBeenCalledWith({
      guildId,
      caseId: "case-1",
      reason: "Lifted",
    });
    expect(await readRestrictionState(services, guildId, memberId)).toEqual({});
  });

  it("reports when there is nothing to remove", async () => {
    const { services, guild, member } = await harness();

    const result = await removeRestriction({
      services,
      guild,
      member,
      type: "attachments",
      reason: "Lifted",
    });

    expect(result).toEqual({ ok: false, reason: "not-restricted" });
  });
});

describe("restriction expiry sweep", () => {
  it("removes expired roles, closes their cases, and keeps active records", async () => {
    const expired: RestrictionRecord = {
      type: "attachments",
      caseId: "case-1",
      caseNumber: 1,
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
      appliedAt: new Date(Date.now() - 3_600_000).toISOString(),
      moderatorId: actorId,
      reason: "Expired",
      roleIds: [roleId],
    };
    const active: RestrictionRecord = {
      type: "voice",
      caseId: "case-2",
      caseNumber: 2,
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      appliedAt: new Date().toISOString(),
      moderatorId: actorId,
      reason: "Still on",
      roleIds: [otherRoleId],
    };

    const roles = [fakeRole(), fakeRole({ id: otherRoleId })];
    const primary = fakeMember(memberId, [roleId]);
    const other = fakeMember(otherMemberId, [otherRoleId]);
    const guild = fakeGuild(
      roles,
      new Map([
        [memberId, primary.member],
        [otherMemberId, other.member],
      ]),
    );

    const expiredState: RestrictionState = { attachments: expired };
    const mixedState: RestrictionState = {
      attachments: { ...expired, roleIds: [otherRoleId] },
      voice: active,
    };

    const list = vi.fn(async () => ({
      hasMore: false,
      rows: [
        {
          id: "row-1",
          key: RestrictionStateKey,
          guildId,
          targetId: memberId,
          value: expiredState,
        },
        {
          id: "row-2",
          key: RestrictionStateKey,
          guildId,
          targetId: otherMemberId,
          value: mixedState,
        },
      ],
    }));
    const sweepServices = createMockModuleServices({
      moduleName: "mod",
      db: { moduleData: { list } as never },
      modlog: {
        registerCaseType: vi.fn(),
        createCase: vi.fn(),
        closeCase: vi.fn(async () => caseRecord(1)),
        listExpiredCases: vi.fn(async () => []),
      } as never,
    });
    sweepServices.client.guilds.cache.set(guildId, guild);
    // Seed the same state in the sweep services' own store.
    await sweepServices.data
      .member(guildId, otherMemberId)
      .set(RestrictionStateKey, mixedState);

    const closed = await closeExpiredRestrictions(sweepServices);

    expect(closed).toBe(2);
    expect(primary.remove).toHaveBeenCalledWith(
      [roleId],
      "Restriction expired",
    );
    expect(primary.held.has(roleId)).toBe(false);
    // The other member's role is still required by their active voice
    // restriction, so the sweep must leave it in place.
    expect(other.remove).not.toHaveBeenCalled();
    expect(other.held.has(otherRoleId)).toBe(true);
    expect(
      await sweepServices.data
        .member(guildId, memberId)
        .get(RestrictionStateKey),
    ).toBeNull();
    const remaining = await sweepServices.data
      .member(guildId, otherMemberId)
      .get<RestrictionState>(RestrictionStateKey);
    expect(remaining).toEqual({ voice: active });
  });
});

describe("restriction listing", () => {
  it("lists active restrictions sorted by type and hides expired ones", async () => {
    const { services } = await harness();
    const now = Date.now();
    await services.data
      .member(guildId, memberId)
      .set<RestrictionState>(RestrictionStateKey, {
        voice: {
          type: "voice",
          caseId: "case-2",
          caseNumber: 2,
          expiresAt: new Date(now + 60_000).toISOString(),
          appliedAt: new Date(now).toISOString(),
          moderatorId: actorId,
          reason: "Voice",
          roleIds: [otherRoleId],
        },
        attachments: {
          type: "attachments",
          caseId: "case-1",
          caseNumber: 1,
          expiresAt: new Date(now + 120_000).toISOString(),
          appliedAt: new Date(now).toISOString(),
          moderatorId: actorId,
          reason: "Images",
          roleIds: [roleId],
        },
        emoji: {
          type: "emoji",
          caseId: "case-3",
          caseNumber: 3,
          expiresAt: new Date(now - 60_000).toISOString(),
          appliedAt: new Date(now - 120_000).toISOString(),
          moderatorId: actorId,
          reason: "Expired",
          roleIds: [roleId],
        },
      });

    const active = await listActiveRestrictions(services, guildId, memberId);
    expect(active.map((record) => record.type)).toEqual([
      "attachments",
      "voice",
    ]);
  });
});
