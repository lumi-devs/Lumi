import {
  type CommandDefinition,
  type ComponentHandlerDefinition,
  defineModule,
  type ListenerDefinition,
  type ModuleDefinition,
  type ModuleServices,
  requireGuildId,
  type TaskDefinition,
} from "@lumi/module-kit";
import {
  hasPermitAccess,
  permitActorFromInteraction,
} from "@lumi/permits";
import {
  ephemeralCard,
} from "@lumi/ui";
import {
  ChannelType,
  type DMChannel,
  type Guild,
  type NonThreadGuildBasedChannel,
  SlashCommandBuilder,
  type VoiceState,
} from "discord.js";
import { replyError } from "../../shared/replies.js";
import {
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
import { cleanupGuild, reconcileAllGuilds } from "./reconcile.js";
import { adminPanelCard } from "./ui-admin.js";
import { handleVoiceStateChange } from "./voice.js";

const tempVcSweepTask: TaskDefinition = {
  name: "tempvc-sweep",
  cron: "*/1 * * * *",
  handler: async (services) => {
    await sweepExpiredTempChannels(services);
  },
};

const tempVcReconcileTask: TaskDefinition = {
  name: "tempvc-reconcile",
  cron: "0 * * * *",
  handler: async (services) => {
    await reconcileAllGuilds(services);
  },
};

const tempvcCommand: CommandDefinition = {
  guildOnly: true,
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
        "Server only",
        "Temporary voice controls only work inside a server.",
      );
      return;
    }

    if (!isModuleEnabled(services, guildId)) {
      await replyError(
        interaction,
        "Module disabled",
        "The tempvc module is disabled on this server.",
      );
      return;
    }

    const subcommand = interaction.options.getSubcommand();

    if (subcommand === "admin") {
      if (
        !(await hasPermitAccess(
          services,
          permitActorFromInteraction(interaction),
          "tempvc.admin",
          { memberPermissions: interaction.memberPermissions ?? null },
        ))
      ) {
        await replyError(
          interaction,
          "Staff only",
          "You need the **tempvc.admin** permit or **Manage Server** to use generator management.",
        );
        return;
      }
      const config = await getTempVcConfig(services, guildId);
      const card = adminPanelCard(interaction.guild ?? null, config);
      await interaction.reply(ephemeralCard(card));
      return;
    }

    const member =
      interaction.guild?.members.cache.get(interaction.user.id) ??
      (await interaction.guild?.members
        .fetch(interaction.user.id)
        .catch(() => null)) ??
      null;
    const channelId = member?.voice?.channelId;
    if (!channelId) {
      await replyError(
        interaction,
        "Not connected",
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
        "Not managed",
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

const tempvcComponent: ComponentHandlerDefinition = {
  customIdPrefix: "tempvc:",
  guildOnly: true,
  async handler(interaction, services) {
    if (interaction.isButton() || interaction.isAnySelectMenu()) {
      await handleTempVcInteraction(interaction, services);
    }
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
      await services.db.utility.tempvc.delete(channel.id);
    }
  },
};

const onGuildDeleteListener: ListenerDefinition = {
  event: "guildDelete",
  async handler(guild: Guild, services: ModuleServices) {
    await cleanupGuild(services, guild.id);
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
      return services.db.utility.tempvc.listOwned(guildId, userId);
    },
    async deleteUserData(services, guildId, userId) {
      const result = await services.db.utility.tempvc.deleteByOwner(
        guildId,
        userId,
      );
      return { deleted: result.count };
    },
  },
  commands: [tempvcCommand],
  components: [tempvcComponent],
  listeners: [
    onVoiceStateListener,
    onChannelDeleteListener,
    onGuildDeleteListener,
  ],
  permitNodes: ["tempvc.admin"],
  tasks: [tempVcSweepTask, tempVcReconcileTask],
  async onLoad(services) {
    void sweepExpiredTempChannels(services).catch((error) =>
      services.observability?.logger?.warn?.("tempvc initial sweep failed", {
        error,
      }),
    );
    void reconcileAllGuilds(services).catch((error) =>
      services.observability?.logger?.warn?.(
        "tempvc initial reconcile failed",
        { error },
      ),
    );
    services.observability.logger.info("[tempvc] Module loaded");
    return [];
  },
  async onUnload(services) {
    clearLocalCreateCooldowns();
    clearChannelExpirationTimers();
    services.observability.logger.info("[tempvc] Module unloaded");
  },
});

export default tempvcModule;
