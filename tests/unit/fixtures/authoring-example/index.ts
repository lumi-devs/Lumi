import {
  type CommandDefinition,
  type ComponentHandlerDefinition,
  defineModule,
  type ListenerDefinition,
  type ModuleDataLifecycle,
  type ModuleRpcRoute,
  type ModuleServices,
  type TaskDefinition,
  TTL,
} from "@lumi/module-kit";
import { ephemeralCard, makeInfoCard, makeSuccessCard } from "@lumi/ui";
import { type Message, SlashCommandBuilder } from "discord.js";
import { z } from "zod";

const ConfigKey = "authoring-example";
const PermitNode = "authoring-example.manage";

const ConfigSchema = z.object({
  channelId: z.string().nullable().default(null),
  maxPerDay: z.number().int().min(1).max(50).default(5),
});

type Config = z.infer<typeof ConfigSchema>;

function scopedData(services: ModuleServices, guildId: string) {
  if (!services.data) throw new Error("Scoped data store is unavailable.");
  return services.data.guild(guildId);
}

async function readConfig(
  services: ModuleServices,
  guildId: string,
): Promise<Config> {
  const stored = await services.moduleConfig.read(
    guildId,
    services.moduleName ?? ConfigKey,
    ConfigKey,
  );
  return ConfigSchema.parse(stored ?? {});
}

const highlightCommand: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("highlight")
    .setDescription("Share a highlight with this server")
    .addStringOption((option) =>
      option
        .setName("text")
        .setDescription("What to highlight")
        .setMaxLength(200)
        .setRequired(true),
    ),
  requiredPermit: PermitNode,
  cooldownSeconds: 10,
  concurrency: 1,
  async execute(interaction, services) {
    const guildId = interaction.guildId;
    if (!guildId) {
      await interaction.reply(
        ephemeralCard(
          makeInfoCard("Server only", "Highlights are stored per server."),
        ),
      );
      return;
    }

    const config = await readConfig(services, guildId);
    const store = scopedData(services, guildId);
    const day = new Date().toISOString().slice(0, 10);
    const claim = await store.incrBounded(`days:${day}`, 1, {
      max: config.maxPerDay,
      ttlMs: TTL.moduleData,
    });
    if (!claim.ok) {
      await interaction.reply(
        ephemeralCard(
          makeInfoCard(
            "Daily limit reached",
            `This server allows ${config.maxPerDay} highlights per member per day.`,
          ),
        ),
      );
      return;
    }

    const text = interaction.options.getString("text", true);
    await store.set("last", { userId: interaction.user.id, text, at: Date.now() });
    await interaction.reply(
      ephemeralCard(
        makeSuccessCard("Highlight posted", [
          { label: "Author", value: `<@${interaction.user.id}>` },
          { label: "Text", value: text },
          {
            label: "Remaining today",
            value: String(Math.max(0, config.maxPerDay - claim.value)),
          },
        ]),
      ),
    );
  },
};

const dismissComponent: ComponentHandlerDefinition = {
  customIdPrefix: "authoring-example:dismiss:",
  guildOnly: true,
  async handler(interaction) {
    await interaction.reply(
      ephemeralCard(makeInfoCard("Dismissed", "The highlight was dismissed.")),
    );
  },
};

const activityListener: ListenerDefinition = {
  event: "messageCreate",
  async handler(message: Message, services: ModuleServices) {
    if (!message.inGuild() || message.author.bot) return;
    await services.db.cache.incr(
      `authoring-example:seen:${message.guildId}`,
      TTL.moduleData,
    );
  },
};

const pruneTask: TaskDefinition = {
  name: "prune-activity",
  cron: "0 4 * * *",
  timezone: "UTC",
  async handler(services) {
    for (const guild of services.client.guilds.cache.values()) {
      await services.db.cache.del(`authoring-example:seen:${guild.id}`);
    }
  },
};

const dataLifecycle: ModuleDataLifecycle = {
  async exportUserData(services, guildId, userId) {
    const last = await scopedData(services, guildId).get<{
      userId: string;
      text: string;
      at: number;
    }>("last");
    return last?.userId === userId ? last : null;
  },
  async deleteUserData(services, guildId, userId) {
    const last = await scopedData(services, guildId).get<{ userId: string }>(
      "last",
    );
    if (last?.userId !== userId) return { deleted: 0 };
    await scopedData(services, guildId).delete("last");
    return { deleted: 1 };
  },
};

const rpcRoutes: readonly ModuleRpcRoute[] = [
  {
    path: "/api/v1/guilds/:guildId/highlights",
    method: "GET",
    async handler(ctx, services) {
      const guildId = ctx.params.guildId ?? "";
      const last = await scopedData(services, guildId).get("last");
      ctx.finish(200, { last });
    },
  },
];

export default defineModule({
  name: "authoring-example",
  displayName: "Authoring Example",
  emoji: "🧪",
  description: "Reference module embedded in docs/authoring/module.md.",
  version: "1.0.0",
  config: ConfigSchema,
  dataLifecycle,
  commands: [highlightCommand],
  components: [dismissComponent],
  rpcRoutes,
  listeners: [activityListener],
  tasks: [pruneTask],
  permitNodes: [PermitNode],
  async onLoad(services) {
    services.observability.logger.info("[authoring-example] loaded");
    return [
      () => {
        services.observability.logger.info("[authoring-example] disposed");
      },
    ];
  },
  async onReady(services) {
    services.observability.logger.info("[authoring-example] ready");
  },
  async onUnload(services) {
    services.observability.logger.info("[authoring-example] unloaded");
  },
});
