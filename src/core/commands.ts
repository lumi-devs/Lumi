import { totalmem } from "node:os";
import { cacheL1Hits, cacheL2Hits, cacheMisses } from "@lumi/observability";
import {
  type CardReply,
  createActionButton,
  makeCard,
  row,
} from "@lumi/ui";
import type { PrismaClient } from "@prisma/client";
import {
  type ButtonInteraction,
  ButtonStyle,
  type ChatInputCommandInteraction,
  type Client,
  SlashCommandBuilder,
} from "discord.js";

const ShardsPerPage = 10;

function formatUptime(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const parts: string[] = [];
  if (h > 0) parts.push(`${h}h`);
  if (m > 0 || h > 0) parts.push(`${m}m`);
  parts.push(`${s}s`);
  return parts.join(" ");
}

interface CounterSnapshot {
  values: Array<{ value: number }>;
}

function sumCounter(metric: CounterSnapshot): number {
  return metric.values.reduce((total, entry) => total + entry.value, 0);
}

async function getCacheHitRatio(): Promise<number> {
  const [l1, l2, misses] = await Promise.all([
    cacheL1Hits.get(),
    cacheL2Hits.get(),
    cacheMisses.get(),
  ]);
  const hitCount = sumCounter(l1) + sumCounter(l2);
  const total = hitCount + sumCounter(misses);
  return total > 0 ? (hitCount / total) * 100 : 0;
}

async function getDbLatency(prisma: PrismaClient): Promise<number> {
  const startedAt = Date.now();
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch {}
  return Date.now() - startedAt;
}

interface ShardBlockInput {
  shardId: number;
  ping: number;
  uptime: number;
  cpuPercent: number;
  rss: number;
  ramPercent: number;
  servers: number;
  members: number;
}

function buildShardBlock(input: ShardBlockInput): string {
  return [
    `__🟢 **Shard [${input.shardId}]:** __`,
    `⠀📡 ${Math.round(input.ping)}ms · ⏱️ ${formatUptime(input.uptime)}`,
    `⠀**CPU**: ${Math.round(input.cpuPercent)}% . 📊 **RAM:** ${(input.rss / 1024 / 1024).toFixed(1)} MB . **(${input.ramPercent.toFixed(2)}%)**  `,
    `⠀📈 **Servers:** ${input.servers}· 👥 **Members:** ${input.members}`,
  ].join("\n");
}

function totalPagesFor(shardCount: number): number {
  return Math.max(1, Math.ceil(shardCount / ShardsPerPage));
}

async function buildPingComponents(
  client: Client,
  dbLatency: number,
  page: number,
): Promise<CardReply> {
  const shardIds = Array.from(client.ws.shards.keys());
  const totalPages = totalPagesFor(shardIds.length);
  const safePage = Math.max(0, Math.min(page, totalPages - 1));
  const pageShardIds =
    shardIds.length === 0
      ? [0]
      : shardIds.slice(
          safePage * ShardsPerPage,
          safePage * ShardsPerPage + ShardsPerPage,
        );

  const mem = process.memoryUsage();
  const cpu = process.cpuUsage();
  const cpuPercent = Math.min(
    999,
    ((cpu.user + cpu.system) / 1_000_000 / Math.max(1, process.uptime())) * 100,
  );
  const ramPercent = (mem.rss / totalmem()) * 100;
  const uptime = client.uptime ?? Math.round(process.uptime() * 1000);
  const cacheHitRatio = await getCacheHitRatio();
  const guilds = Array.from(client.guilds.cache.values());

  const shardBlocks = pageShardIds.map((shardId) => {
    const shard = client.ws.shards.get(shardId);
    const shardGuilds = guilds.filter(
      (guild) => (guild.shardId ?? 0) === shardId,
    );
    return buildShardBlock({
      shardId,
      ping: shard?.ping ?? client.ws.ping ?? 0,
      uptime,
      cpuPercent,
      rss: mem.rss,
      ramPercent,
      servers: shardGuilds.length,
      members: shardGuilds.reduce(
        (sum, guild) => sum + (guild.memberCount ?? 0),
        0,
      ),
    });
  });

  const botName = client.user?.username ?? "Lumi";
  const externalServices = [
    "### External Services:",
    `⠀🧠 **Cache:** ${cacheHitRatio.toFixed(1)}% hit ratio `,
    `⠀ 🐘 **Database:** \`${dbLatency}ms\``,
  ].join("\n");

  const actionRows = [
    row(
      createActionButton({
        customId: `ping:p:${safePage - 1}:${dbLatency}`,
        emoji: "◀️",
        style: ButtonStyle.Secondary,
        disabled: safePage === 0,
      }),
      createActionButton({
        customId: `ping:p:${safePage + 1}:${dbLatency}`,
        emoji: "▶️",
        style: ButtonStyle.Secondary,
        disabled: safePage === totalPages - 1,
      }),
    ),
  ];

  return makeCard(
    undefined,
    "",
    [`__## ${botName} Status:__`, ...shardBlocks, externalServices],
    {
      hideTitle: true,
      noAccent: true,
      actionRows,
      separatorAboveActionRows: true,
    },
  );
}

export function createPingCommand(services: {
  prisma: PrismaClient;
  client: Client;
}) {
  return {
    data: new SlashCommandBuilder()
      .setName("ping")
      .setDescription("Check bot latency and gateway heartbeat"),
    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
      const dbLatency = await getDbLatency(services.prisma);
      await interaction.reply(
        await buildPingComponents(services.client, dbLatency, 0),
      );
    },
  };
}

export async function handlePingButton(
  interaction: ButtonInteraction,
  services: { client: Client },
): Promise<boolean> {
  const [prefix, action, pageText, latencyText] = interaction.customId.split(":");
  if (prefix !== "ping" || action !== "p" || !pageText) return false;

  const page = Number.parseInt(pageText, 10);
  if (!Number.isInteger(page)) return false;
  const dbLatency = Number.parseInt(latencyText ?? "", 10);

  await interaction.update(
    await buildPingComponents(
      services.client,
      Number.isFinite(dbLatency) ? dbLatency : 0,
      page,
    ),
  );
  return true;
}
