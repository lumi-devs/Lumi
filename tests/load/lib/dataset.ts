import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";

/** Real first-party module names, with their manifest default enablement. */
export const MODULE_SEEDS = [
  { name: "audio", defaultEnabled: true },
  { name: "economy", defaultEnabled: true },
  { name: "leveling", defaultEnabled: true },
  { name: "quote", defaultEnabled: true },
  { name: "stats", defaultEnabled: true },
  { name: "tickets", defaultEnabled: true },
  { name: "logs", defaultEnabled: true },
  { name: "mod", defaultEnabled: true },
  { name: "role-menus", defaultEnabled: true },
  { name: "autorole", defaultEnabled: true },
  { name: "bulkrole", defaultEnabled: true },
  { name: "stickyroles", defaultEnabled: true },
  { name: "voiceroles", defaultEnabled: true },
  { name: "antinuke", defaultEnabled: false },
  { name: "automod", defaultEnabled: false },
  { name: "autorecovery", defaultEnabled: false },
  { name: "backups", defaultEnabled: false },
  { name: "join-gate", defaultEnabled: false },
  { name: "panic", defaultEnabled: false },
  { name: "verification", defaultEnabled: false },
  { name: "afk", defaultEnabled: true },
  { name: "info", defaultEnabled: true },
  { name: "nick", defaultEnabled: true },
  { name: "reminders", defaultEnabled: true },
  { name: "tempvc", defaultEnabled: true },
] as const;

const CasesPerGuild = 8;
const SeedChunkSize = 2_000;
const DeleteChunkSize = 5_000;

const RunIdPrefix = "load-";
const CaseMarkerPrefix = "loadtest:";

export interface SeedResult {
  readonly runId: string;
  readonly guildIds: readonly string[];
  readonly counts: {
    readonly guilds: number;
    readonly guildModules: number;
    readonly moderationCases: number;
    readonly reminders: number;
  };
  readonly durationMs: number;
}

export interface CleanupResult {
  readonly guilds: number;
  readonly moderationCases: number;
  readonly reminders: number;
}

export function createRunId(): string {
  const stamp = new Date()
    .toISOString()
    .replace(/[-:.TZ]/g, "")
    .slice(0, 14);
  return `${RunIdPrefix}${stamp}-${randomUUID().slice(0, 8)}`;
}

export function guildIdFor(baseId: bigint, index: number): string {
  return (baseId + BigInt(index)).toString();
}

/** Deterministic target/moderator ids so the workload can query seeded rows. */
export function targetIdFor(guildId: string): string {
  return (BigInt(guildId) + 500_000n).toString();
}

export function moderatorIdFor(guildId: string): string {
  return (BigInt(guildId) + 700_000n).toString();
}

function guildSettings(runId: string, index: number): Prisma.InputJsonValue {
  const prefix = index % 5 === 0 ? "?" : index % 3 === 0 ? "!" : ",";
  return {
    __loadTest: runId,
    prefix,
    enforcePermits: index % 4 === 0,
    logChannels: {
      message: null,
      moderation: null,
      security: null,
      audit: null,
    },
    security: { logChannelId: null },
    economy: { enabled: index % 2 === 0 },
    tickets: { enabled: index % 2 === 1, panelChannelId: null },
  };
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

export async function seedDataset(
  prisma: PrismaClient,
  guildCount: number,
  runId: string,
): Promise<SeedResult> {
  const startedAt = performance.now();
  const baseId = BigInt(Date.now()) * 1_000_000n;
  const guildIds = Array.from({ length: guildCount }, (_, index) =>
    guildIdFor(baseId, index),
  );

  for (const rows of chunk(guildIds, SeedChunkSize)) {
    await prisma.guild.createMany({
      data: rows.map((id, offset) => ({
        id,
        name: `loadtest guild ${offset}`,
        ownerId: moderatorIdFor(id),
        settings: guildSettings(runId, offset),
      })),
      skipDuplicates: true,
    });
  }

  const moduleRows: Prisma.GuildModuleCreateManyInput[] = [];
  for (const guildId of guildIds) {
    for (const module of MODULE_SEEDS) {
      moduleRows.push({
        guildId,
        module: module.name,
        enabled: module.defaultEnabled,
      });
    }
  }
  for (const rows of chunk(moduleRows, SeedChunkSize)) {
    await prisma.guildModule.createMany({ data: rows, skipDuplicates: true });
  }

  const caseRows: Prisma.ModerationCaseCreateManyInput[] = [];
  for (const guildId of guildIds) {
    const targetId = targetIdFor(guildId);
    const moderatorId = moderatorIdFor(guildId);
    for (let caseNumber = 1; caseNumber <= CasesPerGuild; caseNumber++) {
      caseRows.push({
        guildId,
        caseNumber,
        type:
          caseNumber % 4 === 0
            ? "BAN"
            : caseNumber % 3 === 0
              ? "NOTE"
              : "WARN",
        targetId,
        moderatorId,
        reason: `${CaseMarkerPrefix}${runId}:case:${caseNumber}`,
        active: caseNumber % 5 !== 0,
      });
    }
  }
  for (const rows of chunk(caseRows, SeedChunkSize)) {
    await prisma.moderationCase.createMany({ data: rows, skipDuplicates: true });
  }

  const remindAt = new Date(Date.now() - 60_000);
  const reminderRows: Prisma.ReminderCreateManyInput[] = guildIds.map(
    (guildId) => ({
      guildId,
      userId: targetIdFor(guildId),
      channelId: null,
      message: `${CaseMarkerPrefix}${runId}:reminder`,
      remindAt,
      status: "pending",
    }),
  );
  for (const rows of chunk(reminderRows, SeedChunkSize)) {
    await prisma.reminder.createMany({ data: rows, skipDuplicates: true });
  }

  return {
    runId,
    guildIds,
    counts: {
      guilds: guildIds.length,
      guildModules: moduleRows.length,
      moderationCases: caseRows.length,
      reminders: reminderRows.length,
    },
    durationMs: performance.now() - startedAt,
  };
}

async function idsOfChunk(
  ids: readonly string[],
  remove: (ids: string[]) => Promise<number>,
): Promise<number> {
  let removed = 0;
  for (const rows of chunk(ids, DeleteChunkSize)) {
    removed += await remove(rows);
  }
  return removed;
}

/**
 * Removes every synthetic row for every run, including runs that crashed before
 * their own cleanup could execute. The marker columns are unique to this
 * harness, so the delete is safe on a disposable database.
 */
export async function cleanupDataset(
  prisma: PrismaClient,
): Promise<CleanupResult> {
  const guilds = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM guilds WHERE settings->>'__loadTest' LIKE ${`${RunIdPrefix}%`}
  `;
  const guildIds = guilds.map((row) => row.id);

  const moderationCases = await prisma.moderationCase.deleteMany({
    where: {
      OR: [
        ...(guildIds.length > 0 ? [{ guildId: { in: guildIds } }] : []),
        { reason: { startsWith: CaseMarkerPrefix } },
      ],
    },
  });

  const reminders = await prisma.reminder.deleteMany({
    where: {
      OR: [
        ...(guildIds.length > 0 ? [{ guildId: { in: guildIds } }] : []),
        { message: { startsWith: CaseMarkerPrefix } },
      ],
    },
  });

  const removedGuilds = await idsOfChunk(guildIds, async (ids) => {
    const result = await prisma.guild.deleteMany({ where: { id: { in: ids } } });
    return result.count;
  });

  return {
    guilds: removedGuilds,
    moderationCases: moderationCases.count,
    reminders: reminders.count,
  };
}
