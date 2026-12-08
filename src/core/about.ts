import { uptime } from "node:os";
import type { ClusterRegistry } from "@lumi/clustering";
import {
  buildSafeActionRows,
  createActionButton,
  ephemeralCard,
  makeCard,
  row,
} from "@lumi/ui";
import type { PrismaClient } from "@prisma/client";
import {
  ButtonStyle,
  type ChatInputCommandInteraction,
  type Client,
  version as discordVersion,
  OAuth2Scopes,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from "discord.js";
import type { Redis } from "ioredis";
import pkg from "../../package.json" with { type: "json" };

interface AboutServices {
  client: Client;
  prisma: PrismaClient;
  redis: Redis;
  clusterRegistry?: ClusterRegistry;
}

const formatCount = (value: number): string =>
  value >= 1000 ? `${(value / 1000).toFixed(1)}K` : String(value);

const formatMb = (bytes: number): string =>
  `${(bytes / 1024 / 1024).toFixed(1)} MB`;

async function postgresVersion(prisma: PrismaClient): Promise<string> {
  try {
    const rows =
      (await prisma.$queryRaw`SELECT version() AS version`) as Array<{
        version?: string;
      }>;
    const raw = rows[0]?.version ?? "";
    return raw.match(/PostgreSQL\s+(\d+(?:\.\d+)?)/)?.[1] ?? "unknown";
  } catch {
    return "unknown";
  }
}

async function redisVersion(redis: Redis): Promise<string> {
  try {
    const info = await redis.info("server");
    return String(info).match(/redis_version:([^\r\n]+)/)?.[1] ?? "unknown";
  } catch {
    return "unknown";
  }
}

function inviteUrl(client: Client): string | null {
  try {
    return client.generateInvite({
      scopes: [OAuth2Scopes.Bot, OAuth2Scopes.ApplicationsCommands],
      permissions: [
        PermissionFlagsBits.AddReactions,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.BanMembers,
        PermissionFlagsBits.ChangeNickname,
        PermissionFlagsBits.DeafenMembers,
        PermissionFlagsBits.EmbedLinks,
        PermissionFlagsBits.KickMembers,
        PermissionFlagsBits.ManageChannels,
        PermissionFlagsBits.ManageMessages,
        PermissionFlagsBits.ManageNicknames,
        PermissionFlagsBits.ManageRoles,
        PermissionFlagsBits.ManageThreads,
        PermissionFlagsBits.MoveMembers,
        PermissionFlagsBits.MuteMembers,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.SendMessagesInThreads,
        PermissionFlagsBits.ModerateMembers,
        PermissionFlagsBits.UseExternalEmojis,
        PermissionFlagsBits.ViewChannel,
      ],
    });
  } catch {
    return null;
  }
}

export function createAboutCommand(services: AboutServices) {
  return {
    data: new SlashCommandBuilder()
      .setName("about")
      .setDescription(
        "Show information, statistics, and architecture for Lumi",
      ),
    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
      const client = services.client;
      const localGuilds = Array.from(client.guilds.cache.values());
      const localMembers = localGuilds.reduce(
        (sum, guild) => sum + (guild.memberCount ?? 0),
        0,
      );
      const localChannels = localGuilds.reduce(
        (sum, guild) => sum + guild.channels.cache.size,
        0,
      );

      let totalServers = localGuilds.length;
      let totalMembers = localMembers;
      let clusterInfo = "";

      if (services.clusterRegistry) {
        try {
          const aggregated =
            await services.clusterRegistry.getAggregatedMetrics();
          if (aggregated.totalClusters > 1) {
            totalServers = aggregated.totalGuilds;
            totalMembers = aggregated.totalMembers;
            clusterInfo = ` across ${aggregated.totalClusters} clusters (${aggregated.totalShards} shards)`;
          }
        } catch {
          // Use local metrics when cluster metrics are unavailable.
        }
      }

      const memory = process.memoryUsage();
      const cpu = process.cpuUsage();
      const cpuPercent = Math.min(
        999,
        ((cpu.user + cpu.system) / 1_000_000 / Math.max(1, process.uptime())) *
          100,
      );
      const botUptime = client.uptime ?? Math.round(process.uptime() * 1000);
      const bootTime = Math.floor((Date.now() - botUptime) / 1000);
      const hostBootTime = Math.floor((Date.now() - uptime() * 1000) / 1000);
      const [postgres, redis] = await Promise.all([
        postgresVersion(services.prisma),
        redisVersion(services.redis),
      ]);
      const runtime =
        typeof Bun !== "undefined"
          ? `Bun v${Bun.version}`
          : `Node ${process.version}`;
      const pingMs = Math.max(0, Math.round(client.ws.ping));

      const body = [
        "A fast, self-hosted Discord platform built around hot-swappable modules, fine-grained permits, and native Components V2.",
        [
          "**Instance**",
          `• **Servers:** ${formatCount(totalServers)}${clusterInfo} · **Members:** ${formatCount(totalMembers)} · **Channels:** ${formatCount(localChannels)}`,
          `• **Bot Uptime:** <t:${bootTime}:R> · **Host Uptime:** <t:${hostBootTime}:R>`,
        ].join("\n"),
        [
          "**Performance**",
          `• **Gateway:** ${pingMs} ms · **Memory:** ${formatMb(memory.rss)} RSS (${formatMb(memory.heapUsed)} heap) · **CPU:** ${cpuPercent.toFixed(1)}%`,
        ].join("\n"),
        [
          "**Stack**",
          `• __${runtime}__ · __discord.js v${discordVersion}__ · __PostgreSQL ${postgres}__ · __Redis v${redis}__`,
        ].join("\n"),
      ];

      const linksRow = row(
        createActionButton({
          url: "https://github.com/lumi-devs/Lumi",
          label: "Source Code",
          style: ButtonStyle.Link,
        }),
        createActionButton({
          url: "https://lumi-devs.github.io/Lumi-docs",
          label: "Docs",
          style: ButtonStyle.Link,
        }),
        createActionButton({
          url: inviteUrl(client) ?? "https://discord.com/oauth2/authorize",
          label: "Invite",
          style: ButtonStyle.Link,
        }),
        createActionButton({
          url: "https://github.com/lumi-devs/Lumi/blob/v2/develop/SETUP.md",
          label: "Setup Guide",
          style: ButtonStyle.Link,
        }),
      );

      const card = makeCard(undefined, "Lumi", body, {
        subtitle: `__v${pkg.version}__ · Modular Discord Platform`,
        footer: "Lumi V2 — PostgreSQL + Redis + Components V2",
        thumbnailUrl: client.user?.displayAvatarURL({ size: 256 }),
        actionRows: buildSafeActionRows([linksRow]),
        separatorAboveActionRows: true,
      });

      await interaction.reply(ephemeralCard(card));
    },
  };
}
