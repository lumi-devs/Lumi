import { createMockModuleServices } from "@lumi/module-kit/testing";
import { describe, expect, it, vi } from "vitest";
import {
  deleteVoiceRoleMapping,
  reconcileVoiceSessions,
} from "../voice.js";

interface SessionRow {
  id: string;
  guildId: string;
  userId: string;
  channelId: string;
  roleId: string;
  joinedAt: Date;
  graceUntil: Date | null;
}

function session(userId: string, overrides: Partial<SessionRow> = {}): SessionRow {
  return {
    id: `session-${userId}`,
    guildId: "guild-1",
    userId,
    channelId: "voice-1",
    roleId: "role-a",
    joinedAt: new Date(0),
    graceUntil: null,
    ...overrides,
  };
}

function createGuild(voice: Record<string, string> = {}) {
  const role = { id: "role-a", position: 1, managed: false };
  const member = {
    id: "user-1",
    roles: {
      cache: new Map([["role-a", role]]),
      add: vi.fn(async () => {}),
      remove: vi.fn(async () => {
        member.roles.cache.delete("role-a");
      }),
    },
  };
  const guild = {
    id: "guild-1",
    ownerId: "owner-1",
    roles: { cache: new Map([["role-a", role]]) },
    voiceStates: {
      cache: new Map(
        Object.entries(voice).map(([userId, channelId]) => [
          userId,
          { channelId },
        ]),
      ),
    },
    members: {
      me: { id: "bot-1", roles: { highest: { position: 10 } } },
      cache: new Map([["user-1", member]]),
      fetch: vi.fn(async () => member),
    },
  };
  return { guild, member };
}

function createServices(
  voiceRole: Record<string, unknown>,
  guild: unknown | null,
) {
  return createMockModuleServices({
    moduleName: "voiceroles",
    db: { roles: { voiceRole } as never },
    client: {
      guilds: {
        cache: new Map(guild ? [["guild-1", guild]] : []),
        fetch: async () => guild,
      },
    } as never,
  });
}

describe("voiceroles reconciliation", () => {
  it("removes the role and the session when the member is not in voice", async () => {
    const rows = [session("user-1")];
    const deleteSession = vi.fn(async () => {});
    const { guild, member } = createGuild();
    const services = createServices(
      {
        listSessions: async () => rows,
        deleteSession,
      },
      guild,
    );

    const result = await reconcileVoiceSessions(services, 1_000);

    expect(result).toEqual({ removed: 1, kept: 0 });
    expect(member.roles.remove).toHaveBeenCalledTimes(1);
    expect(deleteSession).toHaveBeenCalledWith("session-user-1");
  });

  it("keeps a session whose member is still in the mapped channel", async () => {
    const deleteSession = vi.fn(async () => {});
    const { guild, member } = createGuild({ "user-1": "voice-1" });
    const services = createServices(
      {
        listSessions: async () => [session("user-1")],
        deleteSession,
      },
      guild,
    );

    const result = await reconcileVoiceSessions(services, 1_000);

    expect(result).toEqual({ removed: 0, kept: 1 });
    expect(member.roles.remove).not.toHaveBeenCalled();
    expect(deleteSession).not.toHaveBeenCalled();
  });

  it("keeps a session that is still inside its grace window", async () => {
    const deleteSession = vi.fn(async () => {});
    const { guild } = createGuild();
    const services = createServices(
      {
        listSessions: async () => [
          session("user-1", { graceUntil: new Date(5_000) }),
        ],
        deleteSession,
      },
      guild,
    );

    const result = await reconcileVoiceSessions(services, 1_000);

    expect(result).toEqual({ removed: 0, kept: 1 });
    expect(deleteSession).not.toHaveBeenCalled();
  });
});

describe("voiceroles mapping deletion", () => {
  it("strips the role from session holders before deleting the mapping", async () => {
    const deleteSession = vi.fn(async () => {});
    const deleteMapping = vi.fn(async () => true);
    const { guild, member } = createGuild();
    const services = createServices(
      {
        findSessionsForChannel: async () => [session("user-1")],
        deleteSession,
        deleteMapping,
      },
      guild,
    );

    const removed = await deleteVoiceRoleMapping(services, "guild-1", "voice-1");

    expect(removed).toBe(true);
    expect(member.roles.remove).toHaveBeenCalledTimes(1);
    expect(deleteSession).toHaveBeenCalledWith("session-user-1");
    expect(deleteMapping).toHaveBeenCalledWith("guild-1", "voice-1");
  });

  it("keeps the session row when the guild is unavailable", async () => {
    const deleteSession = vi.fn(async () => {});
    const deleteMapping = vi.fn(async () => true);
    const services = createServices(
      {
        findSessionsForChannel: async () => [session("user-1")],
        deleteSession,
        deleteMapping,
      },
      null,
    );

    const removed = await deleteVoiceRoleMapping(services, "guild-1", "voice-1");

    expect(removed).toBe(true);
    expect(deleteSession).not.toHaveBeenCalled();
    expect(deleteMapping).toHaveBeenCalledWith("guild-1", "voice-1");
  });
});
