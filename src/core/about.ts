import { uptime } from "node:os";
import type { ModuleLoader } from "@lumi/module-runtime";
import {
  type CardReply,
  createActionButton,
  formatStatusBadge,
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
import type { ClusterRegistry } from "./cluster/registry.js";

interface AboutServices {
  client: Client;
  prisma: PrismaClient;
  redis: Redis;
  moduleLoader?: Pick<ModuleLoader, "listGlobal">;
  clusterRegistry?: ClusterRegistry;
}

const DocsUrl = "https://lumi-devs.github.io/Lumi-docs";
const SourceUrl = "https://github.com/lumi-devs/Lumi";
const SetupUrl = "https://github.com/lumi-devs/Lumi/blob/v2/develop/SETUP.md";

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
    return raw.match(/PostgreSQL\s+\d+(?:\.\d+)?/)?.[0] ?? "PostgreSQL";
  } catch {
    return "PostgreSQL";
  }
}

async function redisVersion(redis: Redis): Promise<string> {
  try {
    const info = await redis.info("server");
    const version = String(info).match(/redis_version:([^\r\n]+)/)?.[1];
    return version ? `Redis ${version}` : "Redis";
  } catch {
    return "Redis";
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

export interface AboutCardInput {
  readonly title: string;
  readonly subtitle: string;
  readonly footer: string;
  readonly thumbnailUrl?: string | undefined;
  readonly body: readonly string[];
  readonly inviteUrl: string;
}

export function renderAboutCard(input: AboutCardInput): CardReply {
  const linksRow = row(
    createActionButton({
      url: SourceUrl,
      label: "Source Code",
      style: ButtonStyle.Link,
    }),
    createActionButton({
      url: DocsUrl,
      label: "Docs",
      style: ButtonStyle.Link,
    }),
    createActionButton({
      url: input.inviteUrl,
      label: "Invite",
      style: ButtonStyle.Link,
    }),
    createActionButton({
      url: SetupUrl,
      label: "Setup Guide",
      style: ButtonStyle.Link,
    }),
  );

  return makeCard(undefined, input.title, [...input.body], {
    subtitle: input.subtitle,
    footer: input.footer,
    thumbnailUrl: input.thumbnailUrl,
    actionRows: [linksRow],
    separatorAboveActionRows: true,
  });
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

      let totalServerCount = localGuilds.length;
      let totalMemberCount = localMembers;
      let clusterInfo = "";

      if (services.clusterRegistry) {
        try {
          const aggregated =
            await services.clusterRegistry.getAggregatedMetrics();
          if (aggregated.totalClusters > 1) {
            totalServerCount = aggregated.totalGuilds;
            totalMemberCount = aggregated.totalMembers;
            clusterInfo = ` across \`${aggregated.totalClusters}\` clusters (\`${aggregated.totalShards}\` shards)`;
          }
        } catch {
          // Fall back to this process when cluster metrics are unavailable.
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
      const [database, redis] = await Promise.all([
        postgresVersion(services.prisma),
        redisVersion(services.redis),
      ]);
      const postgres = database.replace(/^PostgreSQL\s*/, "") || "unknown";
      const redisVersionNumber = redis.replace(/^Redis\s*/, "") || "unknown";
      const runtime =
        typeof Bun !== "undefined"
          ? `Bun v${Bun.version}`
          : `Node ${process.version}`;
      const pingMs = Math.max(0, Math.round(client.ws.ping));
      const statusBadge = formatStatusBadge("active", "ONLINE");
      const categories = Array.from(
        new Set(
          (services.moduleLoader?.listGlobal() ?? [])
            .map((module) => module.category?.trim())
            .filter((category): category is string => Boolean(category)),
        ),
      );
      const tagline =
        categories.length > 1
          ? `Self-hosted modular Discord bot for ${categories.slice(0, -1).join(", ")}, and ${categories.at(-1)}.`
          : categories.length === 1
            ? `Self-hosted modular Discord bot for ${categories[0]}.`
            : "Self-hosted modular Discord bot.";

      const card = renderAboutCard({
        title: "Lumi",
        subtitle: `v${pkg.version} · Modular Platform`,
        footer: "Lumi V2 - PostgreSQL + Redis + Components V2",
        thumbnailUrl: client.user?.displayAvatarURL({ size: 256 }),
        inviteUrl: inviteUrl(client) ?? "https://discord.com/oauth2/authorize",
        body: [
          `${statusBadge} · ${tagline}`,
          [
            "**Instance**",
            `• **Servers:** \`${formatCount(totalServerCount)}\`${clusterInfo} · **Members:** \`${formatCount(totalMemberCount)}\` · **Channels:** \`${formatCount(localChannels)}\``,
            `• **Bot Uptime:** <t:${bootTime}:R> · **Host Uptime:** <t:${hostBootTime}:R>`,
          ].join("\n"),
          [
            "**Performance**",
            `• **Gateway:** \`${pingMs} ms\` · **Memory:** \`${formatMb(memory.rss)}\` RSS (\`${formatMb(memory.heapUsed)}\` heap) · **CPU:** \`${cpuPercent.toFixed(1)}%\``,
          ].join("\n"),
          [
            "**Stack**",
            `• \`${runtime}\` · \`discord.js v${discordVersion}\` · \`PostgreSQL ${postgres}\` · \`Redis v${redisVersionNumber}\``,
          ].join("\n"),
        ],
      });

      await interaction.reply(card);
    },
  };
}
