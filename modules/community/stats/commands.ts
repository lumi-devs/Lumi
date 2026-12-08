import type {
  CommandDefinition,
  ListenerDefinition,
  ModuleServices,
} from "@lumi/module-kit";
import { hasPermitAccess, permitActorFromInteraction } from "@lumi/permits";
import { ephemeralCard, makeErrorCard } from "@lumi/ui";
import {
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Interaction,
  SlashCommandBuilder,
  type SlashCommandSubcommandBuilder,
} from "discord.js";
import { getStatsConfig, type StatsConfig } from "./config.js";
import {
  DefaultLookback,
  LookbackValues,
  StatsModuleName,
  StatsPermitNode,
} from "./constants.js";
import { parseLookback } from "./ranges.js";
import {
  defaultState,
  editStats,
  parseStatsId,
  replyStats,
  type StatsState,
  TopTypes,
} from "./render.js";

function addLookbackOption(
  subcommand: SlashCommandSubcommandBuilder,
): SlashCommandSubcommandBuilder {
  return subcommand.addStringOption((option) =>
    option
      .setName("lookback")
      .setDescription("Time range to report")
      .addChoices(...LookbackValues.map((value) => ({ name: value, value })))
      .setRequired(false),
  );
}

export const statsCommand: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("stats")
    .setDescription("View server statistics")
    .setDMPermission(false)
    .addSubcommand((sub) =>
      addLookbackOption(
        sub.setName("server").setDescription("Server overview"),
      ),
    )
    .addSubcommand((sub) =>
      addLookbackOption(sub.setName("members").setDescription("Member growth")),
    )
    .addSubcommand((sub) =>
      addLookbackOption(
        sub.setName("channels").setDescription("Channel activity"),
      ),
    )
    .addSubcommand((sub) =>
      addLookbackOption(
        sub.setName("status").setDescription("Member statuses"),
      ),
    )
    .addSubcommand((sub) =>
      addLookbackOption(
        sub.setName("messages").setDescription("Message activity"),
      ),
    )
    .addSubcommand((sub) =>
      addLookbackOption(sub.setName("voice").setDescription("Voice activity")),
    )
    .addSubcommand((sub) =>
      addLookbackOption(
        sub
          .setName("user")
          .setDescription("Statistics for a member")
          .addUserOption((option) =>
            option
              .setName("target")
              .setDescription("Member to inspect")
              .setRequired(false),
          ),
      ),
    )
    .addSubcommand((sub) =>
      addLookbackOption(
        sub
          .setName("top")
          .setDescription("Leaderboards")
          .addStringOption((option) =>
            option
              .setName("type")
              .setDescription("Leaderboard to show")
              .addChoices(
                { name: "Message users", value: "message-users" },
                { name: "Voice users", value: "voice-users" },
                { name: "Message channels", value: "message-channels" },
                { name: "Voice channels", value: "voice-channels" },
              )
              .setRequired(false),
          )
          .addIntegerOption((option) =>
            option
              .setName("page")
              .setDescription("Page number")
              .setMinValue(1)
              .setRequired(false),
          ),
      ),
    ),
  async execute(interaction, services) {
    const guild = interaction.guild;
    if (!guild || !interaction.guildId) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Server only",
            "Stats can only be used in a server. Run the command in a server channel.",
          ),
        ),
      );
      return;
    }
    if (!services.modules.isEnabled(guild.id, StatsModuleName)) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Stats disabled",
            "The Stats module is off on this server. An administrator can enable it with `/lumi`.",
          ),
        ),
      );
      return;
    }

    const config = await getStatsConfig(services, guild.id);
    if (!(await canViewStats(interaction, services, config))) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Permit required",
            `This server restricts stats to the **${StatsPermitNode}** permit. Ask an administrator for access.`,
          ),
        ),
      );
      return;
    }

    const sub = interaction.options.getSubcommand(true) as StatsState["sub"];
    const lookback = parseLookback(
      interaction.options.getString("lookback") ?? DefaultLookback,
    );
    let target = "";
    let page = 1;

    if (sub === "user") {
      const user = interaction.options.getUser("target") ?? interaction.user;
      target = user.id;
    } else if (sub === "top") {
      const requested = interaction.options.getString("type");
      target = TopTypes.includes(requested as (typeof TopTypes)[number])
        ? (requested as string)
        : TopTypes[0]!;
      page = interaction.options.getInteger("page") ?? 1;
    }

    const state = defaultState(sub, interaction.user.id, {
      lookback,
      target,
      page,
    });
    await replyStats(interaction, services, guild, state);
  },
};

export async function canViewStats(
  interaction: ChatInputCommandInteraction | ButtonInteraction,
  services: ModuleServices,
  config: StatsConfig,
): Promise<boolean> {
  if (config.public) return true;
  return hasPermitAccess(
    services,
    permitActorFromInteraction(interaction),
    StatsPermitNode,
    { memberPermissions: interaction.memberPermissions ?? null },
  );
}

async function handleStatsButton(
  interaction: ButtonInteraction,
  services: ModuleServices,
): Promise<void> {
  const parsed = parseStatsId(interaction.customId);
  if (!parsed) return;
  if (!interaction.guildId || !interaction.guild) return;

  if (interaction.user.id !== parsed.state.ownerId) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Not your panel",
          "This statistics panel belongs to another member. Run `/stats` to open your own.",
        ),
      ),
    );
    return;
  }
  if (!services.modules.isEnabled(interaction.guild.id, StatsModuleName)) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Stats disabled",
          "The Stats module is off on this server. An administrator can enable it with `/lumi`.",
        ),
      ),
    );
    return;
  }

  const config = await getStatsConfig(services, interaction.guild.id);
  if (!(await canViewStats(interaction, services, config))) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Permit required",
          `This server restricts stats to the **${StatsPermitNode}** permit. Ask an administrator for access.`,
        ),
      ),
    );
    return;
  }

  await interaction.deferUpdate();
  try {
    await editStats(interaction, services, interaction.guild, parsed.state);
  } catch (error) {
    const logger = (
      services as {
        observability?: {
          logger?: { warn?: (message: string, meta?: unknown) => void };
        };
      }
    ).observability?.logger;
    logger?.warn?.("[stats] button render failed", { error });
    await interaction
      .editReply(
        makeErrorCard(
          "Stats unavailable",
          "The chart could not be generated. Press Refresh; if it keeps failing, ask an administrator to check the bot logs.",
        ),
      )
      .catch(() => undefined);
  }
}

const statsInteractionListener: ListenerDefinition = {
  event: "interactionCreate",
  async handler(interaction: Interaction, services: ModuleServices) {
    if (!interaction.isButton()) return;
    if (!interaction.customId.startsWith("stats:")) return;
    await handleStatsButton(interaction, services);
  },
};

export const statsListeners = [statsInteractionListener];
