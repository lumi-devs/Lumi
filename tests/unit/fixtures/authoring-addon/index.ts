import {
  type CommandDefinition,
  type ComponentHandlerDefinition,
  defineModule,
  type ListenerDefinition,
  type ModuleDataLifecycle,
  type ModuleServices,
  type TaskDefinition,
} from "@lumi/module-kit";
import { ephemeralCard, makeInfoCard, makeSuccessCard } from "@lumi/ui";
import { type GuildMember, SlashCommandBuilder } from "discord.js";
import { z } from "zod";

const ConfigSchema = z.object({
  greeting: z.string().default("Hello from an add-on."),
});

const PermitNode = "authoring-addon.greet";

async function greeting(services: ModuleServices, guildId: string): Promise<string> {
  const stored = await services.moduleConfig.read(
    guildId,
    services.moduleName ?? "authoring-addon",
    "authoring-addon",
  );
  return ConfigSchema.parse(stored ?? {}).greeting;
}

const helloCommand: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("addon-hello")
    .setDescription("Say hello from a third-party add-on"),
  requiredPermit: PermitNode,
  async execute(interaction, services) {
    const guildId = interaction.guildId;
    if (!guildId || !services.data || !services.cache) {
      await interaction.reply(
        ephemeralCard(makeInfoCard("Unavailable", "This command needs a server.")),
      );
      return;
    }

    const count = await services.data.guild(guildId).incr("greetings", 1);
    await services.cache.set(`greetings:${guildId}`, count, 30_000);
    await interaction.reply(
      ephemeralCard(
        makeSuccessCard("Add-on speaking", [
          { label: "Greeting", value: await greeting(services, guildId) },
          { label: "Greetings served", value: String(count) },
        ]),
      ),
    );
  },
};

const ackComponent: ComponentHandlerDefinition = {
  customIdPrefix: "authoring-addon:ack:",
  guildOnly: true,
  async handler(interaction) {
    await interaction.reply(
      ephemeralCard(makeInfoCard("Acknowledged", "Handled by the add-on.")),
    );
  },
};

const welcomeListener: ListenerDefinition = {
  event: "guildMemberAdd",
  async handler(member: GuildMember, services: ModuleServices) {
    if (!services.data || member.user.bot) return;
    await services.data
      .member(member.guild.id, member.id)
      .set("welcomedAt", Date.now());
  },
};

const resetTask: TaskDefinition = {
  name: "reset-counters",
  cron: "0 0 1 * *",
  timezone: "UTC",
  async handler(services) {
    for (const guild of services.client.guilds.cache.values()) {
      await services.cache?.delete(`greetings:${guild.id}`);
    }
  },
};

const dataLifecycle: ModuleDataLifecycle = {
  async exportUserData(services, guildId, userId) {
    return services.data?.member(guildId, userId).get("welcomedAt") ?? null;
  },
  async deleteUserData(services, guildId, userId) {
    const existed = await services.data?.member(guildId, userId).delete("welcomedAt");
    return { deleted: existed ? 1 : 0 };
  },
};

export default defineModule({
  name: "authoring-addon",
  displayName: "Authoring Add-on",
  emoji: "🔌",
  description: "Reference add-on embedded in docs/authoring/addon.md.",
  version: "1.0.0",
  config: ConfigSchema,
  dataLifecycle,
  commands: [helloCommand],
  components: [ackComponent],
  listeners: [welcomeListener],
  tasks: [resetTask],
  permitNodes: [PermitNode],
  async onLoad(services) {
    services.observability.logger.info("[authoring-addon] loaded");
    return [];
  },
  async onUnload(services) {
    services.observability.logger.info("[authoring-addon] unloaded");
  },
});
