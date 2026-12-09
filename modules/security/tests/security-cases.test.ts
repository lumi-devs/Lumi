import { createMockModuleServices } from "@lumi/module-kit/testing";
import type { Guild, GuildMember } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import {
  applyJoinAction,
  applyResponse,
} from "../../shared/security.js";
import { SecurityConfigSchema } from "../../shared/security-config.js";

function servicesWithCases(createCase: ReturnType<typeof vi.fn>) {
  return createMockModuleServices({
    modlog: {
      registerCaseType: vi.fn(),
      createCase,
      closeCase: vi.fn(async () => null),
      listExpiredCases: vi.fn(async () => []),
    } as never,
  });
}

const config = SecurityConfigSchema.parse({});

describe("security automatic cases", () => {
  it("records a ban with automatic metadata and the response reason", async () => {
    const createCase = vi.fn(async () => null);
    const services = servicesWithCases(createCase);
    const guild = {
      id: "guild-1",
      ownerId: "owner-1",
      client: { user: { id: "bot-1" } },
      bans: { create: vi.fn(async () => ({})) },
      members: { fetch: vi.fn(async () => null) },
    } as unknown as Guild;

    const outcome = await applyResponse(
      services,
      guild,
      config,
      "target-1",
      "ban",
      "Anti-nuke: ban threshold exceeded",
    );

    expect(outcome).toBe("banned");
    expect(createCase).toHaveBeenCalledWith({
      guildId: "guild-1",
      action: "ban",
      targetId: "target-1",
      moderatorId: "bot-user-id",
      reason: "Anti-nuke: ban threshold exceeded",
      metadata: { automatic: true, source: "security" },
    });
  });

  it("records a join-gate timeout with its expiry", async () => {
    const createCase = vi.fn(async () => null);
    const services = servicesWithCases(createCase);
    const member = {
      id: "target-1",
      guild: { id: "guild-1" },
      timeout: vi.fn(async () => undefined),
    } as unknown as GuildMember;

    const outcome = await applyJoinAction(
      services,
      config,
      member,
      "timeout",
      "Join gate: account age < 1h",
    );

    expect(outcome).toBe("timed out");
    expect(createCase).toHaveBeenCalledWith(
      expect.objectContaining({
        guildId: "guild-1",
        action: "timeout",
        targetId: "target-1",
        durationMs: 10 * 60_000,
        reason: "Join gate: account age < 1h",
        metadata: { automatic: true, source: "join-gate" },
      }),
    );
  });

  it("records a join-gate kick with automatic metadata", async () => {
    const createCase = vi.fn(async () => null);
    const services = servicesWithCases(createCase);
    const member = {
      id: "target-2",
      guild: { id: "guild-1" },
      kick: vi.fn(async () => undefined),
    } as unknown as GuildMember;

    const outcome = await applyJoinAction(
      services,
      config,
      member,
      "kick",
      "Join gate: unverified bot",
    );

    expect(outcome).toBe("kicked");
    expect(createCase).toHaveBeenCalledWith({
      guildId: "guild-1",
      action: "kick",
      targetId: "target-2",
      moderatorId: "bot-user-id",
      reason: "Join gate: unverified bot",
      metadata: { automatic: true, source: "join-gate" },
    });
  });

  it("does not create a case for log-only responses", async () => {
    const createCase = vi.fn(async () => null);
    const services = servicesWithCases(createCase);
    const guild = {
      id: "guild-1",
      ownerId: "owner-1",
      client: { user: { id: "bot-1" } },
      bans: { create: vi.fn(async () => ({})) },
      members: { fetch: vi.fn(async () => null) },
    } as unknown as Guild;

    const outcome = await applyResponse(
      services,
      guild,
      config,
      "target-3",
      "log",
      "Anti-nuke: permission-grant threshold exceeded",
    );

    expect(outcome).toBe("logged");
    expect(createCase).not.toHaveBeenCalled();
  });
});
