import type { DatabaseServices } from "@lumi/db";
import { type ModuleServices, tryKeyLock } from "@lumi/module-kit";
import { createMockModuleServices } from "@lumi/module-kit/testing";
import type { Guild, GuildMember } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import {
  applyRoleSelection,
  roleMenuLockKey,
} from "../../modules/role-menus/menu/service.js";
import { tempRoleSweep } from "../../modules/role-menus/menu/temp-roles.js";
import type {
  MenuGroup,
  MenuOption,
} from "../../modules/role-menus/menu/ui.js";

const GuildId = "111111111111111111";
const UserId = "222222222222222222";
const GroupId = "group-1";
const OwnerId = "333333333333333333";
const RoleA = "444444444444444444";
const RoleB = "555555555555555555";
const RoleC = "666666666666666666";

const BotHighest = { position: 100 };
const MemberHighest = { position: 1 };

interface FakeMember extends GuildMember {
  held: Set<string>;
}

function createGuild(): Guild {
  const roles = new Map([
    [GuildId, { id: GuildId, position: 0, managed: false }],
    [RoleA, { id: RoleA, position: 5, managed: false }],
    [RoleB, { id: RoleB, position: 6, managed: false }],
    [RoleC, { id: RoleC, position: 7, managed: false }],
  ]);
  return {
    id: GuildId,
    ownerId: OwnerId,
    roles: {
      cache: roles,
      fetch: async (roleId: string) => roles.get(roleId) ?? null,
    },
    members: {
      me: { permissions: { has: () => true }, roles: { highest: BotHighest } },
    },
  } as unknown as Guild;
}

interface FakeMemberState {
  member: FakeMember;
  readonly addCalls: string[][];
  readonly removeCalls: string[][];
  failAddCalls: number;
}

function createMember(held: readonly string[]): FakeMemberState {
  const state: FakeMemberState = {
    member: null as unknown as FakeMember,
    addCalls: [],
    removeCalls: [],
    failAddCalls: 0,
  };
  const roles = new Set(held);
  const member = {
    id: UserId,
    roles: {
      cache: { has: (roleId: string) => roles.has(roleId) },
      highest: MemberHighest,
      add: async (roleIds: string[]) => {
        state.addCalls.push([...roleIds]);
        if (state.failAddCalls > 0) {
          state.failAddCalls -= 1;
          throw new Error("add failed");
        }
        for (const roleId of roleIds) roles.add(roleId);
        return {} as GuildMember;
      },
      remove: async (roleIds: string[]) => {
        state.removeCalls.push([...roleIds]);
        for (const roleId of roleIds) roles.delete(roleId);
        return {} as GuildMember;
      },
    },
  } as unknown as FakeMember;
  member.held = roles;
  state.member = member;
  return state;
}

const options: readonly MenuOption[] = [
  {
    id: "option-a",
    groupId: GroupId,
    roleId: RoleA,
    label: "A",
    emoji: null,
    description: null,
    position: 0,
  },
  {
    id: "option-b",
    groupId: GroupId,
    roleId: RoleB,
    label: "B",
    emoji: null,
    description: null,
    position: 1,
  },
  {
    id: "option-c",
    groupId: GroupId,
    roleId: RoleC,
    label: "C",
    emoji: null,
    description: null,
    position: 2,
  },
];

function createGroup(overrides: Partial<MenuGroup> = {}): MenuGroup {
  return {
    id: GroupId,
    guildId: GuildId,
    name: "Colors",
    description: null,
    mode: "multiple",
    requireOne: false,
    autoToggle: false,
    maxSelections: null,
    tempDurationSeconds: null,
    ...overrides,
  };
}

function createServices() {
  const upsertTempRole = vi.fn(async () => undefined);
  const deleteTempRole = vi.fn(async () => ({ count: 1 }));
  const services = createMockModuleServices({
    db: {
      roleMenus: {
        upsertTempRole,
        deleteTempRole,
      } as unknown as DatabaseServices["roleMenus"],
    },
  });
  return { services, upsertTempRole, deleteTempRole };
}

describe("role menu plan application", () => {
  it("issues one role call per direction", async () => {
    const { services } = createServices();
    const state = createMember([RoleA]);

    const result = await applyRoleSelection(
      services,
      createGuild(),
      state.member,
      createGroup(),
      options,
      [RoleB, RoleC],
      "replace",
    );

    expect(result).toMatchObject({
      ok: true,
      addedRoleIds: [RoleB, RoleC],
      removedRoleIds: [RoleA],
      changed: true,
    });
    expect(state.removeCalls).toEqual([[RoleA]]);
    expect(state.addCalls).toEqual([[RoleB, RoleC]]);
  });

  it("restores removed roles when the grant fails", async () => {
    const { services } = createServices();
    const state = createMember([RoleA]);
    state.failAddCalls = 1;

    const result = await applyRoleSelection(
      services,
      createGuild(),
      state.member,
      createGroup(),
      options,
      [RoleB],
      "replace",
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toContain("previous roles were restored");
    }
    expect(state.removeCalls).toEqual([[RoleA]]);
    expect(state.addCalls).toEqual([[RoleB], [RoleA]]);
    expect(state.member.held.has(RoleA)).toBe(true);
    expect(state.member.held.has(RoleB)).toBe(false);
  });

  it("does not write temp rows when the grant fails", async () => {
    const { services, upsertTempRole } = createServices();
    const state = createMember([]);
    state.failAddCalls = 1;

    const result = await applyRoleSelection(
      services,
      createGuild(),
      state.member,
      createGroup({ tempDurationSeconds: 3_600 }),
      options,
      [RoleB],
      "replace",
    );

    expect(result.ok).toBe(false);
    expect(upsertTempRole).not.toHaveBeenCalled();
  });

  it("records temp rows with the group and option after a successful grant", async () => {
    const { services, upsertTempRole } = createServices();
    const state = createMember([]);

    const result = await applyRoleSelection(
      services,
      createGuild(),
      state.member,
      createGroup({ tempDurationSeconds: 3_600 }),
      options,
      [RoleB],
      "replace",
    );

    expect(result).toMatchObject({ ok: true, temporary: true });
    expect(upsertTempRole).toHaveBeenCalledTimes(1);
    expect(upsertTempRole).toHaveBeenCalledWith(
      GuildId,
      UserId,
      RoleB,
      expect.any(Date),
      GroupId,
      "option-b",
    );
  });

  it("clears every held option role for an empty replace selection", async () => {
    const { services } = createServices();
    const state = createMember([RoleA, RoleB]);

    const result = await applyRoleSelection(
      services,
      createGuild(),
      state.member,
      createGroup(),
      options,
      [],
      "replace",
    );

    expect(result).toMatchObject({
      ok: true,
      removedRoleIds: [RoleA, RoleB],
    });
    expect(state.removeCalls).toEqual([[RoleA, RoleB]]);
  });

  it("toggles a held role for button selections", async () => {
    const { services } = createServices();
    const state = createMember([RoleA]);

    const result = await applyRoleSelection(
      services,
      createGuild(),
      state.member,
      createGroup({ autoToggle: true }),
      options,
      [RoleA],
      "toggle",
    );

    expect(result).toMatchObject({ ok: true, removedRoleIds: [RoleA] });
    expect(state.removeCalls).toEqual([[RoleA]]);
    expect(state.addCalls).toEqual([]);
  });
});

describe("temporary role sweep locking", () => {
  function createSweepServices(held: boolean) {
    const claimExpiredTempRole = vi.fn(async () => ({ count: 1 }));
    const removeRole = vi.fn(async () => ({}));
    const rows = [
      {
        id: "row-1",
        guildId: GuildId,
        userId: UserId,
        roleId: RoleA,
        groupId: GroupId,
        expiresAt: new Date(Date.now() - 60_000),
      },
    ];
    const guild = {
      id: GuildId,
      members: {
        cache: new Map([
          [
            UserId,
            {
              id: UserId,
              roles: {
                cache: { has: () => held },
                remove: removeRole,
              },
            },
          ],
        ]),
        fetch: async () => null,
      },
    };
    const services = createMockModuleServices({
      db: {
        roleMenus: {
          listExpiredTempRoles: async () => rows,
          claimExpiredTempRole,
        } as unknown as DatabaseServices["roleMenus"],
      },
      client: {
        guilds: {
          cache: new Map([[GuildId, guild]]),
          fetch: async () => null,
        },
      } as unknown as ModuleServices["client"],
    });
    return { services, claimExpiredTempRole, removeRole };
  }

  it("skips a row whose member lock is held", async () => {
    const { services, claimExpiredTempRole, removeRole } =
      createSweepServices(true);
    const release = await tryKeyLock(
      services,
      roleMenuLockKey(GuildId, UserId, GroupId),
      15_000,
    );
    expect(release).not.toBeNull();

    await tempRoleSweep.handler(services);

    expect(claimExpiredTempRole).not.toHaveBeenCalled();
    expect(removeRole).not.toHaveBeenCalled();
    await release?.();
  });

  it("claims the row and removes the role once the lock is free", async () => {
    const { services, claimExpiredTempRole, removeRole } =
      createSweepServices(true);

    await tempRoleSweep.handler(services);

    expect(claimExpiredTempRole).toHaveBeenCalledTimes(1);
    expect(removeRole).toHaveBeenCalledWith(
      RoleA,
      "Temporary role menu expired",
    );
  });

  it("claims rows for roles the member no longer holds", async () => {
    const { services, claimExpiredTempRole, removeRole } =
      createSweepServices(false);

    await tempRoleSweep.handler(services);

    expect(claimExpiredTempRole).toHaveBeenCalledTimes(1);
    expect(removeRole).not.toHaveBeenCalled();
  });
});
