import { errorMessage } from "@lumi/foundation";
import type { CommandDefinition } from "@lumi/module-kit";
import {
  ephemeralCard,
  makeErrorCard,
  makeSuccessCard,
  makeWarningCard,
} from "@lumi/ui";
import {
  type ChatInputCommandInteraction,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from "discord.js";
import { replyError } from "../../../shared/replies.js";
import { getReason, isTextGuildChannel } from "../helpers.js";

async function setChannelLock(
  interaction: ChatInputCommandInteraction,
  lock: boolean,
): Promise<void> {
  const channel =
    interaction.options.getChannel("channel") ?? interaction.channel!;
  const reason = getReason(interaction);
  const guild = interaction.guild!;
  const verb = lock ? "lock" : "unlock";

  if (!isTextGuildChannel(channel)) {
    await replyError(interaction, "Invalid", `Can only ${verb} text channels`);
    return;
  }

  try {
    await channel.permissionOverwrites.edit(
      guild.roles.everyone,
      { SendMessages: lock ? false : null },
      { reason },
    );

    await interaction.reply(
      ephemeralCard(
        makeSuccessCard(lock ? "Locked" : "Unlocked", [
          `**Channel**\n${channel}`,
          `**Reason**\n${reason}`,
        ]),
      ),
    );
  } catch (e) {
    await replyError(
      interaction,
      `${lock ? "Lock" : "Unlock"} failed`,
      errorMessage(e),
    );
  }
}

export const lockDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("lock")
    .setDescription("Lock a channel")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
    .addChannelOption((o) =>
      o.setName("channel").setDescription("Channel to lock").setRequired(false),
    )
    .addStringOption((o) =>
      o
        .setName("reason")
        .setDescription("Reason for lock")
        .setMaxLength(512)
        .setRequired(false),
    ),
  requiredPermit: "mod.lock",
  async execute(interaction) {
    await setChannelLock(interaction, true);
  },
};

export const unlockDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("unlock")
    .setDescription("Unlock a channel")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
    .addChannelOption((o) =>
      o
        .setName("channel")
        .setDescription("Channel to unlock")
        .setRequired(false),
    )
    .addStringOption((o) =>
      o
        .setName("reason")
        .setDescription("Reason for unlock")
        .setMaxLength(512)
        .setRequired(false),
    ),
  requiredPermit: "mod.lock",
  async execute(interaction) {
    await setChannelLock(interaction, false);
  },
};

export const lockdownDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("lockdown")
    .setDescription("Lock all channels in the server")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addStringOption((o) =>
      o
        .setName("reason")
        .setDescription("Reason for lockdown")
        .setMaxLength(512)
        .setRequired(false),
    ),
  requiredPermit: "mod.lockdown",
  async execute(interaction) {
    const reason = getReason(interaction);
    const guild = interaction.guild!;

    try {
      const channels = guild.channels.cache.filter((c) =>
        isTextGuildChannel(c),
      );
      const results = await Promise.allSettled(
        [...channels.values()].map((channel) =>
          channel.permissionOverwrites.edit(
            guild.roles.everyone,
            { SendMessages: false },
            { reason },
          ),
        ),
      );

      let succeeded = 0;
      let failed = 0;
      for (const result of results) {
        if (result.status === "fulfilled") succeeded++;
        else failed++;
      }

      const card =
        channels.size > 0 && succeeded === 0
          ? makeErrorCard("Lockdown failed", [
              `**Channels locked**\n0 (${failed} failed)`,
              `**Reason**\n${reason}`,
            ])
          : makeWarningCard("Lockdown", [
              `**Channels locked**\n${succeeded}${failed > 0 ? ` (${failed} failed)` : ""}`,
              `**Reason**\n${reason}`,
            ]);

      await interaction.reply(ephemeralCard(card));
    } catch (e) {
      await replyError(interaction, "Lockdown failed", errorMessage(e));
    }
  },
};
