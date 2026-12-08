import { uptime } from "node:os";
import type { ModuleLoader } from "@lumi/module-runtime";
import {
  type CardReply,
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
import type { ClusterRegistry } from "./cluster/registry.js";

interface AboutServices {
  client: Client;
  prisma: PrismaClient;
  redis: Redis;
  clusterRegistry?: ClusterRegistry;
  moduleLoader?: Pick<ModuleLoader, "listGlobal">;
}

const DocsUrl = "https://lumi-devs.github.io/Lumi-docs";

const number = (value: number): string => value.toLocaleString("en-US");

const formatMb = (bytes: number): string =>
  `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export interface AboutPitchInput {
  readonly name: string;
  readonly avatarUrl?: string | undefined;
  readonly inviteUrl: string;
  readonly moduleCount: number;
}

export function renderAboutPitch(input: AboutPitchInput): CardReply {
  return makeCard(
    "info",
    input.name,
    [
      {
        rows: [
          "A self-hosted Discord platform for moderation, community, and server operations.",
          "Every feature is a module you can switch on or off per server.",
        ],
      },
      {
        label: "What it does",
        rows: [
          {
            label: "Moderation",
            value:
              "warnings escalate to timeout, kick, ban, or quarantine at the thresholds you set",
          },
          {
            label: "Modules",
            value:
              input.moduleCount > 0
                ? `${number(input.moduleCount)} features, each enabled per server in \`/lumi\``
                : "each feature is a module you enable per server in `/lumi`",
          },
          {
            label: "Permits",
            value:
              "allow or deny a single permission node for a user, role, or channel",
          },
        ],
      },
    ],
    {
      subtitle: "Modular Discord bot",
      thumbnailUrl: input.avatarUrl,
      actionRows: [
        row(
          createActionButton({
            url: input.inviteUrl,
            label: "Invite",
            style: ButtonStyle.Link,
          }),
          createActionButton({
            url: DocsUrl,
            label: "Docs",
            style: ButtonStyle.Link,
          }),
        ),
      ],
      separatorAboveActionRows: true,
    },
  );
}

export interface AboutVersionInput {
  readonly version: string;
  readonly servers: number;
  readonly members: number;
  readonly channels: number;
  readonly clusters?: number | undefined;
  readonly shards?: number | undefined;
  readonly botUptime: number;
  readonly hostUptime: number;
  readonly gatewayMs: number;
  readonly memoryRss: number;
  readonly memoryHeap: number;
  readonly cpuPercent: number;
  readonly runtime: string;
  readonly postgres: string;
  readonly redis: string;
}

const clusterSuffix = (clusters?: number, shards?: number): string => {
  if (!clusters || clusters < 2) return "";
  const parts = [`${number(clusters)} clusters`];
  if (shards) parts.push(`${number(shards)} shards`);
  return ` · ${parts.join(", ")}`;
};

export function renderAboutVersions(input: AboutVersionInput): CardReply {
  const bootTime = Math.floor((Date.now() - input.botUptime) / 1000);
  const hostBootTime = Math.floor((Date.now() - input.hostUptime) / 1000);

  return makeCard(
    "info",
    "Versions",
    [
      {
        label: "Instance",
        rows: [
          {
            label: "Servers",
            value: `${number(input.servers)}${clusterSuffix(input.clusters, input.shards)}`,
          },
          { label: "Members", value: number(input.members) },
          { label: "Channels", value: number(input.channels) },
        ],
      },
      {
        label: "Runtime",
        rows: [
          { label: "Lumi", value: `v${input.version}` },
          { label: "Engine", value: input.runtime },
          { label: "discord.js", value: `v${discordVersion}` },
          { label: "PostgreSQL", value: input.postgres },
          { label: "Redis", value: input.redis },
        ],
      },
      {
        label: "Health",
        rows: [
          { label: "Gateway", value: `${Math.round(input.gatewayMs)} ms` },
          {
            label: "Memory",
            value: `${formatMb(input.memoryRss)} RSS · ${formatMb(input.memoryHeap)} heap`,
          },
          { label: "CPU", value: `${input.cpuPercent.toFixed(1)}%` },
          {
            label: "Uptime",
            value: `<t:${bootTime}:R> · host <t:${hostBootTime}:R>`,
          },
        ],
      },
    ],
    { subtitle: "Instance statistics and runtime versions" },
  );
}

const splitVersion = (raw: string, label: string): string =>
  raw.match(new RegExp(`${label}\\s+(\\d+(?:\\.\\d+)?)`))?.[1] ?? "unknown";

async function postgresVersion(prisma: PrismaClient): Promise<string> {
  try {
    const rows =
      (await prisma.$queryRaw`SELECT version() AS version`) as Array<{
        version?: string;
      }>;
    return splitVersion(rows[0]?.version ?? "", "PostgreSQL");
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

function inviteUrl(client: Client): string {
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
    return "https://discord.com/oauth2/authorize";
  }
}

async function pitchCard(services: AboutServices): Promise<CardReply> {
  return renderAboutPitch({
    name: services.client.user?.username ?? "Lumi",
    avatarUrl: services.client.user?.displayAvatarURL({ size: 256 }),
    inviteUrl: inviteUrl(services.client),
    moduleCount: services.moduleLoader?.listGlobal().length ?? 0,
  });
}

async function versionsCard(services: AboutServices): Promise<CardReply> {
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

  let servers = localGuilds.length;
  let members = localMembers;
  let clusters: number | undefined;
  let shards: number | undefined;

  if (services.clusterRegistry) {
    try {
      const aggregated = await services.clusterRegistry.getAggregatedMetrics();
      if (aggregated.totalClusters > 1) {
        servers = aggregated.totalGuilds;
        members = aggregated.totalMembers;
        clusters = aggregated.totalClusters;
        shards = aggregated.totalShards;
      }
    } catch {
      clusters = undefined;
      shards = undefined;
    }
  }

  const memory = process.memoryUsage();
  const cpu = process.cpuUsage();
  const cpuPercent = Math.min(
    999,
    ((cpu.user + cpu.system) / 1_000_000 / Math.max(1, process.uptime())) * 100,
  );
  const [postgres, redis] = await Promise.all([
    postgresVersion(services.prisma),
    redisVersion(services.redis),
  ]);

  return renderAboutVersions({
    version: pkg.version,
    servers,
    members,
    channels: localChannels,
    clusters,
    shards,
    botUptime: client.uptime ?? Math.round(process.uptime() * 1000),
    hostUptime: uptime() * 1000,
    gatewayMs: Math.max(0, client.ws.ping),
    memoryRss: memory.rss,
    memoryHeap: memory.heapUsed,
    cpuPercent,
    runtime:
      typeof Bun !== "undefined" ? `Bun v${Bun.version}` : `Node ${process.version}`,
    postgres,
    redis,
  });
}

export function createAboutCommand(services: AboutServices) {
  return {
    data: new SlashCommandBuilder()
      .setName("about")
      .setDescription("What Lumi is and what it can do")
      .addSubcommand((subcommand) =>
        subcommand
          .setName("versions")
          .setDescription("Instance statistics and runtime versions"),
      ),
    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
      const subcommand = interaction.options.getSubcommand(false);
      const card =
        subcommand === "versions"
          ? await versionsCard(services)
          : await pitchCard(services);
      await interaction.reply(ephemeralCard(card));
    },
  };
}

export const AboutLinks = { DocsUrl } as const;
