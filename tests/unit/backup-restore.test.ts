import { ChannelType, Collection, type Guild } from "discord.js";
import { describe, expect, it } from "vitest";
import { runRestoreDrill } from "../../modules/security/backups/drill.js";
import {
  createSafetySnapshot,
  executeRestore,
  summarizeRestoreResults,
} from "../../modules/security/backups/executor.js";
import {
  buildRestorePlan,
  type RestoreOperation,
  type RestorePlan,
} from "../../modules/security/backups/plan.js";
import type {
  BackupChannel,
  BackupRole,
  GuildBackupData,
} from "../../modules/shared/backup-store/index.js";

const guildId = "123456789012345678";
const ownerId = "111111111111111111";
const botId = "222222222222222222";

function role(
  id: string,
  name: string,
  position: number,
  overrides: Partial<BackupRole> = {},
): BackupRole {
  return {
    id,
    name,
    position,
    color: 0,
    hoist: false,
    permissions: "0",
    mentionable: false,
    managed: false,
    ...overrides,
  };
}

function channel(
  id: string,
  name: string,
  type: BackupChannel["type"],
  position: number,
  overrides: Partial<BackupChannel> = {},
): BackupChannel {
  return {
    id,
    name,
    type,
    position,
    parentId: null,
    topic: null,
    nsfw: false,
    rateLimitPerUser: 0,
    bitrate: null,
    userLimit: null,
    permissionOverwrites: [],
    permissionsLocked: type === ChannelType.GuildCategory ? null : false,
    ...overrides,
  };
}

function everyone(): BackupRole {
  return role(guildId, "@everyone", 0);
}

function backupFixture(): GuildBackupData {
  return {
    version: 1,
    roles: [
      everyone(),
      role("role-member", "Member", 1),
      role("role-mod", "Moderator", 2, { permissions: "1024" }),
    ],
    channels: [
      channel("cat-main", "Main", ChannelType.GuildCategory, 0),
      channel("chan-general", "general", ChannelType.GuildText, 0, {
        parentId: "cat-main",
        permissionOverwrites: [
          { id: "role-mod", type: 0, allow: "1024", deny: "0" },
        ],
      }),
      channel("chan-lounge", "Lounge", ChannelType.GuildVoice, 1, {
        parentId: "cat-main",
      }),
    ],
  };
}

function emptyGuild(): GuildBackupData {
  return { version: 1, roles: [everyone()], channels: [] };
}

function kinds(plan: RestorePlan): string[] {
  return plan.operations.map((operation) => operation.kind);
}

function operation<K extends RestoreOperation["kind"]>(
  plan: RestorePlan,
  kind: K,
): Extract<RestoreOperation, { kind: K }> | undefined {
  return plan.operations.find(
    (candidate): candidate is Extract<RestoreOperation, { kind: K }> =>
      candidate.kind === kind,
  );
}

/** Applies a plan to a snapshot the way Discord would, for idempotency checks. */
function simulate(current: GuildBackupData, plan: RestorePlan): GuildBackupData {
  const roleIds = new Map<string, string>();
  const channelIds = new Map<string, string>();
  const roles = [...current.roles];
  const channels = [...current.channels];
  let counter = 0;

  for (const op of plan.operations) {
    if (op.kind === "role.update") roleIds.set(op.ref, op.targetId);
    if (op.kind === "channel.update") channelIds.set(op.ref, op.targetId);
  }
  for (const op of plan.operations) {
    if (op.kind === "role.create") {
      counter += 1;
      const id = `live-role-${counter}`;
      roleIds.set(op.ref, id);
      roles.push({ ...op.role, id, managed: false });
    }
    if (op.kind === "channel.create") {
      counter += 1;
      const id = `live-channel-${counter}`;
      channelIds.set(op.ref, id);
      channels.push({ ...op.channel, id });
    }
  }
  for (const op of plan.operations) {
    if (op.kind === "role.update") {
      const index = roles.findIndex((entry) => entry.id === op.targetId);
      if (index >= 0) roles[index] = { ...op.role, id: op.targetId };
    }
    if (op.kind === "channel.update") {
      const index = channels.findIndex((entry) => entry.id === op.targetId);
      if (index >= 0) channels[index] = { ...op.channel, id: op.targetId };
    }
    if (op.kind === "role.delete") {
      const index = roles.findIndex((entry) => entry.id === op.targetId);
      if (index >= 0) roles.splice(index, 1);
    }
    if (op.kind === "channel.delete") {
      const index = channels.findIndex((entry) => entry.id === op.targetId);
      if (index >= 0) channels.splice(index, 1);
    }
  }

  const remapped = channels.map((entry) => ({
    ...entry,
    id: channelIds.get(entry.id) ?? entry.id,
    parentId: entry.parentId
      ? (channelIds.get(entry.parentId) ?? entry.parentId)
      : null,
    permissionOverwrites: entry.permissionOverwrites.map((overwrite) => ({
      ...overwrite,
      id:
        overwrite.id === guildId
          ? guildId
          : (roleIds.get(overwrite.id) ?? overwrite.id),
    })),
  }));

  for (const op of plan.operations) {
    if (op.kind === "channel.overwrites") {
      const id = channelIds.get(op.ref) ?? op.ref;
      const index = remapped.findIndex((entry) => entry.id === id);
      if (index < 0) continue;
      const target = remapped[index]!;
      remapped[index] = {
        ...target,
        permissionsLocked: op.mode === "lock",
        permissionOverwrites:
          op.mode === "lock"
            ? target.permissionOverwrites
            : op.channel.permissionOverwrites.map((overwrite) => ({
                ...overwrite,
                id:
                  overwrite.id === guildId
                    ? guildId
                    : (roleIds.get(overwrite.id) ?? overwrite.id),
              })),
      };
    }
    if (op.kind === "roles.positions") {
      for (const entry of op.entries) {
        const id = entry.targetId ?? roleIds.get(entry.ref) ?? null;
        const index = roles.findIndex((candidate) => candidate.id === id);
        if (index >= 0) roles[index] = { ...roles[index]!, position: entry.position };
      }
    }
    if (op.kind === "channels.positions") {
      for (const entry of op.entries) {
        const id = entry.targetId ?? channelIds.get(entry.ref) ?? null;
        const index = remapped.findIndex((candidate) => candidate.id === id);
        if (index >= 0) {
          remapped[index] = { ...remapped[index]!, position: entry.position };
        }
      }
    }
  }

  return { version: 1, roles, channels: remapped };
}

function plan(overrides: {
  backup?: GuildBackupData;
  current?: GuildBackupData;
  prune?: boolean;
} = {}): RestorePlan {
  return buildRestorePlan({
    guildId,
    backup: overrides.backup ?? backupFixture(),
    current: overrides.current ?? emptyGuild(),
    prune: overrides.prune ?? false,
  });
}

interface FakeGuildOptions {
  createChannel?: (name: string) => Promise<{ id: string; name: string }>;
  createRole?: (name: string) => Promise<{ id: string; name: string }>;
  permissions?: boolean;
  highestPosition?: number;
}

function fakeGuild(options: FakeGuildOptions = {}): Guild {
  const highestPosition = options.highestPosition ?? 100;
  return {
    id: guildId,
    ownerId,
    members: {
      me: {
        id: botId,
        permissions: { has: () => options.permissions ?? true },
        roles: { highest: { position: highestPosition } },
      },
    },
    roles: {
      everyone: { id: guildId, position: 0, managed: false },
      cache: new Collection(),
      create: async (data: { name: string }) => {
        if (options.createRole) return options.createRole(data.name);
        return { id: `created-role-${data.name}`, name: data.name };
      },
      setPositions: async () => undefined,
    },
    channels: {
      cache: new Collection(),
      create: async (data: { name: string }) => {
        if (options.createChannel) return options.createChannel(data.name);
        return { id: `created-channel-${data.name}`, name: data.name };
      },
      setPositions: async () => undefined,
    },
  } as unknown as Guild;
}

function noDelay(): Promise<void> {
  return Promise.resolve();
}

describe("buildRestorePlan ordering", () => {
  it("plans roles, categories, channels, overwrites, then positions", () => {
    const built = plan();

    expect(kinds(built)).toEqual([
      "role.create",
      "role.create",
      "roles.positions",
      "channel.create",
      "channel.create",
      "channel.create",
      "channel.overwrites",
      "channels.positions",
    ]);
    expect(built.supported).toBe(true);
  });

  it("creates categories before the channels that use them", () => {
    const built = plan();
    const category = operation(built, "channel.create");
    const creates = built.operations.filter(
      (entry) => entry.kind === "channel.create",
    );

    expect(category?.channel.type).toBe(ChannelType.GuildCategory);
    expect(creates.map((entry) => entry.ref)).toEqual([
      "cat-main",
      "chan-general",
      "chan-lounge",
    ]);
    const general = creates.find((entry) => entry.ref === "chan-general");
    expect(general?.channel.parentId).toBe("cat-main");
  });

  it("orders role creates by ascending position", () => {
    const built = plan();
    const names = built.operations
      .filter((entry) => entry.kind === "role.create")
      .map((entry) => entry.name);

    expect(names).toEqual(["Member", "Moderator"]);
  });
});

describe("buildRestorePlan counts", () => {
  it("reports create and update counts for the dry run", () => {
    const counts = plan().counts;

    expect(counts.rolesCreated).toBe(2);
    expect(counts.rolesUpdated).toBe(0);
    expect(counts.categoriesCreated).toBe(1);
    expect(counts.channelsCreated).toBe(2);
    expect(counts.overwritesWritten).toBe(1);
    expect(counts.positionsChanged).toBe(5);
    expect(counts.rolesDeleted).toBe(0);
    expect(counts.channelsDeleted).toBe(0);
    expect(counts.extraRoles).toBe(0);
    expect(counts.extraChannels).toBe(0);
  });

  it("marks changed live resources as updates instead of creates", () => {
    const current = emptyGuild();
    current.roles.push(role("role-member", "Member", 1));
    current.roles.push(role("role-mod", "Moderator", 2, { permissions: "8" }));

    const built = plan({ current });

    expect(built.counts.rolesCreated).toBe(0);
    expect(built.counts.rolesUpdated).toBe(1);
    const update = operation(built, "role.update");
    expect(update?.name).toBe("Moderator");
    expect(update?.fields).toEqual(["permissions"]);
  });
});

describe("buildRestorePlan idempotency", () => {
  it("has nothing left to do after applying the plan once", () => {
    const first = plan();
    const afterFirst = simulate(emptyGuild(), first);

    const second = plan({ current: afterFirst });

    expect(kinds(second)).toEqual([]);
    expect(second.counts.rolesCreated).toBe(0);
    expect(second.counts.channelsCreated).toBe(0);
    expect(second.counts.categoriesCreated).toBe(0);
    expect(second.counts.overwritesWritten).toBe(0);
  });

  it("keeps working the same when the backup is restored twice", () => {
    const first = plan();
    const afterFirst = simulate(emptyGuild(), first);
    const second = plan({ current: afterFirst });
    const afterSecond = simulate(afterFirst, second);

    expect(afterSecond.roles.length).toBe(afterFirst.roles.length);
    expect(afterSecond.channels.length).toBe(afterFirst.channels.length);
  });
});

describe("buildRestorePlan destructive behaviour", () => {
  it("never plans deletes unless prune is set", () => {
    const current = emptyGuild();
    current.roles.push(role("role-old", "Old", 3));
    current.channels.push(
      channel("chan-old", "old", ChannelType.GuildText, 0),
    );

    const additive = plan({ current });
    expect(kinds(additive)).not.toContain("role.delete");
    expect(kinds(additive)).not.toContain("channel.delete");
    expect(additive.counts.extraRoles).toBe(1);
    expect(additive.counts.extraChannels).toBe(1);

    const pruned = plan({ current, prune: true });
    expect(kinds(pruned)).toContain("role.delete");
    expect(kinds(pruned)).toContain("channel.delete");
    expect(pruned.counts.rolesDeleted).toBe(1);
    expect(pruned.counts.channelsDeleted).toBe(1);
  });

  it("leaves ambiguous channels alone even when pruning", () => {
    const current = emptyGuild();
    current.channels.push(
      channel("live-a", "general", ChannelType.GuildText, 0),
      channel("live-b", "general", ChannelType.GuildText, 1),
    );

    const built = plan({ current, prune: true });

    expect(built.operations.some((entry) => entry.kind === "channel.delete")).toBe(
      false,
    );
    expect(
      built.warnings.some((warning) => warning.includes("matches 2 live channels")),
    ).toBe(true);
    expect(built.counts.extraChannels).toBe(0);
  });

  it("leaves ambiguous roles alone even when pruning", () => {
    const current = emptyGuild();
    current.roles.push(role("live-a", "Member", 1), role("live-b", "Member", 2));

    const built = plan({ current, prune: true });

    expect(built.operations.some((entry) => entry.kind === "role.delete")).toBe(
      false,
    );
    expect(
      built.warnings.some((warning) => warning.includes("matches 2 live roles")),
    ).toBe(true);
    expect(built.counts.extraRoles).toBe(0);
  });

  it("never deletes @everyone or the channel in use", () => {
    const current = emptyGuild();
    current.channels.push(
      channel("chan-command", "commands", ChannelType.GuildText, 0),
    );
    const built = buildRestorePlan({
      guildId,
      backup: backupFixture(),
      current,
      prune: true,
      protectedChannelIds: ["chan-command"],
    });

    expect(built.operations.some((entry) => entry.kind === "role.delete")).toBe(
      false,
    );
    expect(
      built.operations.some(
        (entry) => entry.kind === "channel.delete" && entry.ref === "chan-command",
      ),
    ).toBe(false);
    expect(built.warnings.some((warning) => warning.includes("#commands"))).toBe(
      true,
    );
  });
});

describe("buildRestorePlan versions", () => {
  it("refuses an unsupported backup version without planning anything", () => {
    const built = buildRestorePlan({
      guildId,
      backup: { version: 2, roles: [], channels: [] },
      current: emptyGuild(),
    });

    expect(built.supported).toBe(false);
    expect(built.operations).toEqual([]);
    expect(built.backupVersion).toBe(2);
    expect(built.warnings[0]).toContain("version 2");
  });
});

describe("executeRestore", () => {
  it("aborts before mutating when the bot lacks Manage Roles", async () => {
    const outcome = await executeRestore(fakeGuild({ permissions: false }), {}, plan(), {
      sleep: noDelay,
    });

    expect(outcome.aborted).toBe(true);
    expect(outcome.abortReason).toContain("ManageRoles");
    expect(outcome.results).toEqual([]);
  });

  it("stops on a permission error and reports what did not run", async () => {
    let created = 0;
    const guild = fakeGuild({
      createChannel: async (name) => {
        created += 1;
        if (created === 1) {
          throw Object.assign(new Error("Missing Permissions"), { code: 50013 });
        }
        return { id: `created-${name}`, name };
      },
    });

    const outcome = await executeRestore(guild, {}, plan(), { sleep: noDelay });
    const summary = summarizeRestoreResults(outcome.results);

    expect(outcome.aborted).toBe(true);
    expect(summary.failed).toHaveLength(1);
    const failedAt = outcome.results.findIndex((entry) => entry.status === "failed");
    expect(failedAt).toBeGreaterThanOrEqual(0);
    expect(
      outcome.results
        .slice(failedAt + 1)
        .every((entry) => entry.status === "skipped"),
    ).toBe(true);
    expect(
      outcome.results
        .slice(failedAt + 1)
        .every((entry) => entry.detail === "Not attempted because the restore stopped."),
    ).toBe(true);
  });

  it("keeps going when one resource disappeared", async () => {
    let created = 0;
    const guild = fakeGuild({
      createChannel: async (name) => {
        created += 1;
        if (created === 1) {
          throw Object.assign(new Error("Unknown Channel"), { code: 10003 });
        }
        return { id: `created-${name}`, name };
      },
    });

    const outcome = await executeRestore(guild, {}, plan(), { sleep: noDelay });
    const summary = summarizeRestoreResults(outcome.results);

    expect(outcome.aborted).toBe(false);
    expect(summary.failed).toHaveLength(0);
    expect(summary.skipped.length).toBeGreaterThan(0);
    expect(summary.applied).toBeGreaterThan(0);
  });

  it("reports per-operation progress", async () => {
    const stages: string[] = [];
    const outcome = await executeRestore(fakeGuild(), {}, plan(), {
      sleep: noDelay,
      onProgress: (progress) => {
        stages.push(progress.stage);
      },
    });

    expect(outcome.aborted).toBe(false);
    expect(stages.length).toBeGreaterThan(0);
    expect(stages.at(-1)).toBe("positions");
  });
});

describe("createSafetySnapshot", () => {
  it("stores the live structure with a pre-restore reason", async () => {
    const stored: Array<{ reason: string; guildId: string }> = [];
    const services = {
      db: {
        security: {
          createBackup: async (input: {
            guildId: string;
            reason: string;
            data: unknown;
          }) => {
            stored.push({ reason: input.reason, guildId: input.guildId });
            return {
              id: "snapshot-1",
              guildId: input.guildId,
              reason: input.reason,
              data: input.data,
              createdAt: new Date(),
            };
          },
        },
      },
    };
    const guild = {
      id: guildId,
      roles: { cache: new Collection() },
      channels: { cache: new Collection() },
    } as unknown as Guild;

    const snapshot = await createSafetySnapshot(services as never, guild, "backup-7");

    expect(snapshot?.id).toBe("snapshot-1");
    expect(stored).toEqual([
      { reason: "pre-restore:backup-7", guildId },
    ]);
  });
});

describe("runRestoreDrill", () => {
  function drill(built: {
    backup?: GuildBackupData;
    current?: GuildBackupData;
    permissions?: boolean;
  }) {
    return runRestoreDrill({
      guildId,
      backup: built.backup ?? backupFixture(),
      current: built.current ?? emptyGuild(),
      heldPermissions: { has: () => built.permissions ?? true },
      botHighestPosition: 100,
      botIsOwner: false,
    });
  }

  it("passes a consistent backup", () => {
    const result = drill({});

    expect(result.ok).toBe(true);
    expect(result.findings.some((finding) => finding.severity === "error")).toBe(
      false,
    );
    expect(result.stats.roles).toBe(3);
    expect(result.stats.categories).toBe(1);
  });

  it("rejects an unsupported version", () => {
    const result = runRestoreDrill({
      guildId,
      backup: { version: 3, roles: [], channels: [] },
      current: emptyGuild(),
      heldPermissions: { has: () => true },
      botHighestPosition: 100,
      botIsOwner: false,
    });

    expect(result.ok).toBe(false);
    expect(result.findings[0]?.code).toBe("unsupported-version");
  });

  it("flags channels whose category is missing from the backup", () => {
    const broken = backupFixture();
    broken.channels.push(
      channel("chan-orphan", "orphan", ChannelType.GuildText, 5, {
        parentId: "cat-gone",
      }),
    );

    const result = drill({ backup: broken });

    expect(result.ok).toBe(false);
    expect(
      result.findings.some((finding) => finding.code === "missing-category-ref"),
    ).toBe(true);
  });

  it("flags missing bot permissions", () => {
    const result = drill({ permissions: false });

    expect(result.ok).toBe(false);
    expect(
      result.findings.some((finding) => finding.code === "missing-permissions"),
    ).toBe(true);
  });

  it("reports how much of the backup is missing", () => {
    const result = drill({});

    expect(
      result.findings.find((finding) => finding.code === "missing-roles")?.message,
    ).toContain("2 roles");
    expect(
      result.findings.find((finding) => finding.code === "missing-channels")
        ?.message,
    ).toContain("3 channels");
  });
});
