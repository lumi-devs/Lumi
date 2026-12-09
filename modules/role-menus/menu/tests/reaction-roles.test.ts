import { createMockModuleServices } from "@lumi/module-kit/testing";
import type { Guild, GuildMember } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import {
  handleReactionChange,
  sweepReactionBindings,
} from "../reaction-listener.js";
import {
  loadReactionMenu,
  type ReactionMenuRecord,
  saveReactionMenu,
} from "../reaction-store.js";
import type { GroupRecord } from "../service.js";

const GuildId = "guild-1";
const MessageId = "message-1";

interface RoleShape {
  readonly id: string;
  readonly position: number;
  readonly managed: boolean;
}

function role(id: string, position: number, managed = false): RoleShape {
  return { id, position, managed };
}

function option(
  id: string,
  roleId: string,
  emoji: string,
  position: number,
) {
  return {
    id,
    groupId: "group-1",
    roleId,
    label: id,
    emoji,
    description: null,
    position,
  };
}

function group(
  options: GroupRecord["options"],
  mode: "single" | "multiple" = "single",
): GroupRecord {
  return {
    id: "group-1",
    guildId: GuildId,
    name: "Colors",
    description: null,
    mode,
    requireOne: false,
    autoToggle: true,
    maxSelections: null,
    tempDurationSeconds: null,
    options,
  };
}

function binding(emoji: string, optionId: string, roleId: string) {
  return { emoji, optionId, roleId };
}

function record(
  bindings: ReactionMenuRecord["bindings"],
): ReactionMenuRecord {
  return {
    guildId: GuildId,
    groupId: "group-1",
    channelId: "channel-1",
    messageId: MessageId,
    created: false,
    bindings,
  };
}

interface HarnessInput {
  readonly group: GroupRecord;
  readonly heldRoleIds?: readonly string[];
  readonly storedRecord?: ReactionMenuRecord;
  readonly roleIds?: readonly string[];
  readonly channelFetch?: () => Promise<unknown>;
}

async function createHarness(input: HarnessInput) {
  const roleIds = input.roleIds ?? ["role-a", "role-b"];
  const roles = new Map(
    roleIds.map((id, index) => [id, role(id, 5 + index)] as const),
  );
  const memberRoles = new Map<string, RoleShape>();
  for (const roleId of input.heldRoleIds ?? []) {
    const held = roles.get(roleId);
    if (held) memberRoles.set(roleId, held);
  }

  const add = vi.fn(async (ids: readonly string[]) => {
    for (const id of ids) {
      const found = roles.get(id);
      if (found) memberRoles.set(id, found);
    }
  });
  const remove = vi.fn(async (ids: readonly string[]) => {
    for (const id of ids) memberRoles.delete(id);
  });

  const member = {
    id: "user-1",
    user: { bot: false },
    roles: {
      cache: memberRoles,
      highest: { position: 1 },
      add,
      remove,
    },
  } as unknown as GuildMember;

  const me = {
    id: "bot-1",
    user: { bot: true },
    permissions: { has: () => true },
    roles: {
      highest: {
        position: 20,
        comparePositionTo: (role: RoleShape) =>
          role.position < 20 ? 1 : role.position === 20 ? 0 : -1,
      },
    },
  };

  const guild = {
    id: GuildId,
    name: "Test Guild",
    ownerId: "owner-1",
    roles: {
      cache: roles,
      fetch: async (id: string) => roles.get(id) ?? null,
      premiumSubscriberRole: null,
    },
    members: {
      me,
      cache: new Map([[member.id, member]]),
      fetch: async () => member,
    },
  };

  const message = {
    id: MessageId,
    guildId: GuildId,
    guild,
    partial: false,
    reactions: { cache: { find: () => undefined } },
  };

  const warn = vi.fn<(message: string, meta?: unknown) => void>();
  const services = createMockModuleServices({
    moduleName: "role-menus",
    db: {
      roleMenus: {
        findGroupById: async (_guildId: string, groupId: string) =>
          groupId === input.group.id ? input.group : null,
        deleteTempRole: async () => undefined,
        upsertTempRole: async () => undefined,
      } as never,
    },
    client: {
      guilds: {
        cache: new Map([[GuildId, guild]]),
        fetch: async () => guild,
      },
      user: { id: "bot-1" },
      channels: {
        fetch: input.channelFetch ?? (async () => null),
      },
    } as never,
    observability: { logger: { warn } },
  });

  if (input.storedRecord) {
    await saveReactionMenu(services, input.storedRecord);
  }

  return {
    services,
    guild: guild as unknown as Guild,
    member,
    message,
    add,
    remove,
    warn,
  };
}

function reaction(
  message: unknown,
  emoji: { id: string | null; name: string | null },
) {
  return { partial: false, message, emoji } as never;
}

describe("reaction role changes", () => {
  it("grants a role when a member adds the binding reaction", async () => {
    const colors = group([
      option("option-a", "role-a", "🟥", 0),
      option("option-b", "role-b", "🟦", 1),
    ]);
    const harness = await createHarness({
      group: colors,
      storedRecord: record([binding("unicode:🟥", "option-a", "role-a")]),
    });

    await handleReactionChange(
      reaction(harness.message, { id: null, name: "🟥" }),
      { id: "user-1", bot: false } as never,
      harness.services,
      "add",
    );

    expect(harness.add).toHaveBeenCalledWith(
      ["role-a"],
      "Role menu: Colors",
    );
    expect(harness.remove).not.toHaveBeenCalled();
  });

  it("removes a role when the member removes the reaction", async () => {
    const colors = group([
      option("option-a", "role-a", "🟥", 0),
      option("option-b", "role-b", "🟦", 1),
    ]);
    const harness = await createHarness({
      group: colors,
      heldRoleIds: ["role-a"],
      storedRecord: record([binding("unicode:🟥", "option-a", "role-a")]),
    });

    await handleReactionChange(
      reaction(harness.message, { id: null, name: "🟥" }),
      { id: "user-1", bot: false } as never,
      harness.services,
      "remove",
    );

    expect(harness.remove).toHaveBeenCalledWith(
      ["role-a"],
      "Role menu: Colors",
    );
    expect(harness.add).not.toHaveBeenCalled();
  });

  it("enforces unique role sets by swapping the held role", async () => {
    const colors = group([
      option("option-a", "role-a", "🟥", 0),
      option("option-b", "role-b", "🟦", 1),
    ]);
    const harness = await createHarness({
      group: colors,
      heldRoleIds: ["role-a"],
      storedRecord: record([binding("unicode:🟦", "option-b", "role-b")]),
    });

    await handleReactionChange(
      reaction(harness.message, { id: null, name: "🟦" }),
      { id: "user-1", bot: false } as never,
      harness.services,
      "add",
    );

    expect(harness.remove).toHaveBeenCalledWith(
      ["role-a"],
      "Role menu: Colors",
    );
    expect(harness.add).toHaveBeenCalledWith(
      ["role-b"],
      "Role menu: Colors",
    );
    expect([...harness.member.roles.cache.keys()]).toEqual(["role-b"]);
  });

  it("ignores bot reactions", async () => {
    const colors = group([option("option-a", "role-a", "🟥", 0)]);
    const harness = await createHarness({
      group: colors,
      storedRecord: record([binding("unicode:🟥", "option-a", "role-a")]),
    });

    await handleReactionChange(
      reaction(harness.message, { id: null, name: "🟥" }),
      { id: "bot-2", bot: true } as never,
      harness.services,
      "add",
    );

    expect(harness.add).not.toHaveBeenCalled();
    expect(harness.remove).not.toHaveBeenCalled();
  });

  it("ignores reactions outside a guild", async () => {
    const colors = group([option("option-a", "role-a", "🟥", 0)]);
    const harness = await createHarness({ group: colors });
    const dmMessage = {
      id: MessageId,
      guildId: null,
      guild: null,
      partial: false,
      reactions: { cache: { find: () => undefined } },
    };

    await handleReactionChange(
      reaction(dmMessage, { id: null, name: "🟥" }),
      { id: "user-1", bot: false } as never,
      harness.services,
      "add",
    );

    expect(harness.add).not.toHaveBeenCalled();
  });

  it("prunes a binding whose role was deleted", async () => {
    const colors = group([
      option("option-a", "role-a", "🟥", 0),
      option("option-b", "role-b", "🟦", 1),
    ]);
    const harness = await createHarness({
      group: colors,
      roleIds: ["role-a"],
      storedRecord: record([binding("unicode:🟦", "option-b", "role-b")]),
    });

    await handleReactionChange(
      reaction(harness.message, { id: null, name: "🟦" }),
      { id: "user-1", bot: false } as never,
      harness.services,
      "add",
    );

    expect(await loadReactionMenu(harness.services, GuildId, MessageId)).toBeNull();
    expect(harness.add).not.toHaveBeenCalled();
  });
});

describe("reaction binding sweep", () => {
  it("drops a binding whose message was deleted", async () => {
    const colors = group([option("option-a", "role-a", "🟥", 0)]);
    const harness = await createHarness({
      group: colors,
      storedRecord: record([binding("unicode:🟥", "option-a", "role-a")]),
      channelFetch: async () => ({
        messages: { fetch: async () => null },
      }),
    });

    await sweepReactionBindings(harness.services, harness.guild);

    expect(await loadReactionMenu(harness.services, GuildId, MessageId)).toBeNull();
  });

  it("drops a binding whose group no longer exists", async () => {
    const colors = group([option("option-a", "role-a", "🟥", 0)]);
    const harness = await createHarness({
      group: colors,
      storedRecord: record([binding("unicode:🟥", "option-a", "role-a")]),
      channelFetch: async () => ({
        messages: { fetch: async () => harness.message },
      }),
    });
    const services = createMockModuleServices({
      moduleName: "role-menus",
      db: {
        roleMenus: {
          findGroupById: async () => null,
        } as never,
      },
      client: {
        guilds: {
          cache: new Map([[GuildId, harness.guild]]),
          fetch: async () => harness.guild,
        },
        user: { id: "bot-1" },
        channels: {
          fetch: async () => ({
            messages: { fetch: async () => harness.message },
          }),
        },
      } as never,
    });
    await saveReactionMenu(
      services,
      record([binding("unicode:🟥", "option-a", "role-a")]),
    );

    await sweepReactionBindings(services, harness.guild);

    expect(await loadReactionMenu(services, GuildId, MessageId)).toBeNull();
  });
});
