import { requireGuildId } from "@lumi/foundation";
import {
  type CommandDefinition,
  defineModule,
  type ListenerDefinition,
  type ModuleDefinition,
  type ModuleServices,
  type TaskDefinition,
} from "@lumi/module-kit";
import { ephemeralCard } from "@lumi/ui";
import {
  ChannelType,
  type DMChannel,
  type GuildMember,
  type Interaction,
  type NonThreadGuildBasedChannel,
  SlashCommandBuilder,
  type VoiceState,
} from "discord.js";
import { replyError } from "../../shared/replies.js";
import { canUseTempVcAdmin } from "./access.js";
import {
  clearConfigCache,
  getTempVcConfig,
  isModuleEnabled,
} from "./config.js";
import { handleTempVcInteraction } from "./interactions.js";
import {
  buildControlPanelForChannel,
  cancelChannelExpiration,
  clearChannelExpirationTimers,
  clearLocalCreateCooldowns,
  findTempChannel,
  sweepExpiredTempChannels,
  TempVcConfigSchema,
} from "./panel.js";
import { adminPanelCard } from "./ui-admin.js";
import { handleVoiceStateChange } from "./voice.js";

const tempVcSweepTask: TaskDefinition = {
  name: "tempvc-sweep",
  cron: "*/1 * * * *",
  handler: async (services) => {
    await sweepExpiredTempChannels(services);
  },
};

const tempvcCommand: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("tempvc")
    .setDescription("Temporary voice channel controls and generator management")
    .addSubcommand((sub) =>
      sub.setName("panel").setDescription("Open your temp VC control panel"),
    )
    .addSubcommand((sub) =>
      sub
        .setName("admin")
        .setDescription("Manage voice generator channels (staff only)"),
    ),
  async execute(interaction, services) {
    const guildId = requireGuildId(interaction.guildId);
    if (!guildId) {
      await replyError(
        interaction,
        "Server Only",
        "Temporary voice controls only work inside a server.",
      );
      return;
    }

    if (!isModuleEnabled(services, guildId)) {
      await replyError(
        interaction,
        "Module Disabled",
        "The tempvc module is disabled on this server.",
      );
      return;
    }

    const subcommand = interaction.options.getSubcommand();

    if (subcommand === "admin") {
      if (!(await canUseTempVcAdmin(interaction, services))) {
        await replyError(
          interaction,
          "Staff Only",
          "You need the **tempvc.admin** permit or **Manage Server** to use generator management.",
        );
        return;
      }
      const config = await getTempVcConfig(services, guildId);
      const card = adminPanelCard(interaction.guild ?? null, config);
      await interaction.reply(ephemeralCard(card));
      return;
    }

    const member = interaction.member as GuildMember | null;
    const channelId = member?.voice?.channelId;
    if (!channelId) {
      await replyError(
        interaction,
        "Not Connected",
        "Join your temporary voice channel first, then run `/tempvc panel` again.",
      );
      return;
    }

    const card = await buildControlPanelForChannel(
      services,
      guildId,
      channelId,
    );
    if (!card) {
      await replyError(
        interaction,
        "Not Managed",
        "This voice channel is not a managed temporary channel.",
      );
      return;
    }

    await interaction.reply(card);
  },
};

const onVoiceStateListener: ListenerDefinition = {
  event: "voiceStateUpdate",
  async handler(
    oldState: VoiceState,
    newState: VoiceState,
    services: ModuleServices,
  ) {
    await handleVoiceStateChange(oldState, newState, services);
  },
};

const onInteractionListener: ListenerDefinition = {
  event: "interactionCreate",
  async handler(interaction: Interaction, services: ModuleServices) {
    if (
      !interaction.isButton() &&
      !interaction.isAnySelectMenu() &&
      !interaction.isModalSubmit()
    ) {
      return;
    }
    await handleTempVcInteraction(interaction, services);
  },
};

const onChannelDeleteListener: ListenerDefinition = {
  event: "channelDelete",
  async handler(
    channel: DMChannel | NonThreadGuildBasedChannel,
    services: ModuleServices,
  ) {
    if (channel.type !== ChannelType.GuildVoice) return;
    cancelChannelExpiration(channel.id);
    if (await findTempChannel(services, channel.id)) {
      await services.helpers.utility.tempvc.delete(channel.id);
    }
  },
};

const tempvcModule: ModuleDefinition = defineModule({
  name: "tempvc",
  displayName: "Temporary Voice",
  emoji: "🔊",
  description:
    "Join-to-create temporary voice channels with ownership controls",
  version: "2.0.0",
  config: TempVcConfigSchema,
  dataLifecycle: {
    async exportUserData(services, guildId, userId) {
      return services.helpers.utility.tempvc.listOwned(guildId, userId);
    },
    async deleteUserData(services, guildId, userId) {
      const result = await services.helpers.utility.tempvc.deleteByOwner(
        guildId,
        userId,
      );
      return { deleted: result.count };
    },
  },
  commands: [tempvcCommand],
  listeners: [
    onVoiceStateListener,
    onInteractionListener,
    onChannelDeleteListener,
  ],
  tasks: [tempVcSweepTask],
  async onLoad(services) {
    void sweepExpiredTempChannels(services).catch(() => undefined);
    services.observability.logger.info("[tempvc] Module loaded");
    return [];
  },
  async onUnload(services) {
    clearLocalCreateCooldowns();
    clearConfigCache();
    clearChannelExpirationTimers();
    services.observability.logger.info("[tempvc] Module unloaded");
  },
});

export default tempvcModule;
