import type { CommandDefinition, ModuleServices } from "@lumi/module-kit";
import { errorMessage } from "@lumi/module-kit";
import {
  cardMessage,
  ephemeralCard,
  makeErrorCard,
  makeSuccessCard,
  makeWarningCard,
} from "@lumi/ui";
import {
  type ChatInputCommandInteraction,
  type Guild,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from "discord.js";
import { replyError } from "../../../shared/replies.js";
import { ModerationModuleName } from "../constants.js";
import {
  getReason,
  isTextGuildChannel,
  type ModerationTextChannel,
} from "../helpers.js";

const LockStateKey = "lock-state";
const ListPageSize = 200;

interface ChannelLockState {
  readonly existed: boolean;
  readonly allow: string;
  readonly deny: string;
}

function everyoneSendState(
  guild: Guild,
  channel: ModerationTextChannel,
): ChannelLockState {
  const overwrite =
    channel.permissionOverwrites.resolve(guild.roles.everyone.id) ?? null;
  if (!overwrite) {
    return { existed: false, allow: "0", deny: "0" };
  }
  return {
    existed: true,
    allow: overwrite.allow.bitfield.toString(),
    deny: overwrite.deny.bitfield.toString(),
  };
}

function restoredSendMessages(state: ChannelLockState): boolean | null {
  if (!state.existed) return null;
  const allow = BigInt(state.allow);
  const deny = BigInt(state.deny);
  if ((deny & PermissionFlagsBits.SendMessages) !== 0n) return false;
  if ((allow & PermissionFlagsBits.SendMessages) !== 0n) return true;
  return null;
}

async function recordPreLockState(
  services: ModuleServices,
  guild: Guild,
  channel: ModerationTextChannel,
): Promise<void> {
  const existing = await services.db.moduleData.get<ChannelLockState>(
    guild.id,
    ModerationModuleName,
    channel.id,
    LockStateKey,
  );
  if (existing) return;
  await services.db.moduleData.set<ChannelLockState>(
    guild.id,
    ModerationModuleName,
    channel.id,
    LockStateKey,
    everyoneSendState(guild, channel),
  );
}

async function lockChannel(
  services: ModuleServices,
  guild: Guild,
  channel: ModerationTextChannel,
  reason: string,
): Promise<void> {
  await recordPreLockState(services, guild, channel);
  await channel.permissionOverwrites.edit(
    guild.roles.everyone,
    { SendMessages: false },
    { reason },
  );
}

async function unlockChannel(
  services: ModuleServices,
  guild: Guild,
  channel: ModerationTextChannel,
  reason: string,
): Promise<boolean> {
  const state = await services.db.moduleData.get<ChannelLockState>(
    guild.id,
    ModerationModuleName,
    channel.id,
    LockStateKey,
  );
  if (!state) return false;
  await channel.permissionOverwrites.edit(
    guild.roles.everyone,
    { SendMessages: restoredSendMessages(state) },
    { reason },
  );
  await services.db.moduleData.delete(
    guild.id,
    ModerationModuleName,
    channel.id,
    LockStateKey,
  );
  return true;
}

async function listLockedChannelIds(
  services: ModuleServices,
  guildId: string,
): Promise<string[]> {
  const ids: string[] = [];
  let after: string | undefined;
  for (;;) {
    const page = await services.db.moduleData.list<ChannelLockState>({
      scope: "guild",
      guildId,
      moduleName: ModerationModuleName,
      key: LockStateKey,
      limit: ListPageSize,
      ...(after === undefined ? {} : { after: { id: after } }),
    });
    for (const row of page.rows) ids.push(row.targetId);
    if (!page.hasMore) break;
    const last = page.rows.at(-1)?.id;
    if (last === undefined) break;
    after = last;
  }
  return ids;
}

function summarize(restored: number, failed: number): string {
  return failed > 0 ? `${restored} (${failed} skipped)` : `${restored}`;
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
  botPermissions: [PermissionFlagsBits.ManageChannels],
  async execute(interaction, services) {
    const channel =
      interaction.options.getChannel("channel") ?? interaction.channel!;
    const reason = getReason(interaction);
    const guild = interaction.guild!;

    if (!isTextGuildChannel(channel)) {
      await replyError(interaction, "Invalid", "Can only lock text channels");
      return;
    }

    try {
      await lockChannel(services, guild, channel, reason);
      await interaction.reply(
        ephemeralCard(
          makeSuccessCard("Channel locked", [
            {
              rows: [
                { label: "Channel", value: `<#${channel.id}>` },
                { label: "Reason", value: reason },
              ],
            },
          ]),
        ),
      );
    } catch (e) {
      await replyError(interaction, "Lock failed", errorMessage(e));
    }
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
  botPermissions: [PermissionFlagsBits.ManageChannels],
  async execute(interaction, services) {
    const channel =
      interaction.options.getChannel("channel") ?? interaction.channel!;
    const reason = getReason(interaction);
    const guild = interaction.guild!;

    if (!isTextGuildChannel(channel)) {
      await replyError(interaction, "Invalid", "Can only unlock text channels");
      return;
    }

    try {
      const restored = await unlockChannel(services, guild, channel, reason);
      if (!restored) {
        await replyError(
          interaction,
          "Not recorded",
          "I have no permission snapshot for this channel, so I cannot restore it without guessing. Lock it with `/lock` first.",
        );
        return;
      }
      await interaction.reply(
        ephemeralCard(
          makeSuccessCard(
            "Channel unlocked",
            [
              {
                rows: [
                  { label: "Channel", value: `<#${channel.id}>` },
                  { label: "Reason", value: reason },
                ],
              },
            ],
            { subtitle: "Send Messages is back to its pre-lock state." },
          ),
        ),
      );
    } catch (e) {
      await replyError(interaction, "Unlock failed", errorMessage(e));
    }
  },
};

export const lockdownDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("lockdown")
    .setDescription("Lock every channel, or lift a previous lockdown")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommand((s) =>
      s
        .setName("on")
        .setDescription("Lock every text channel")
        .addStringOption((o) =>
          o
            .setName("reason")
            .setDescription("Reason for the lockdown")
            .setMaxLength(512)
            .setRequired(false),
        ),
    )
    .addSubcommand((s) =>
      s
        .setName("off")
        .setDescription("Restore every channel locked by /lock or /lockdown")
        .addStringOption((o) =>
          o
            .setName("reason")
            .setDescription("Reason for lifting the lockdown")
            .setMaxLength(512)
            .setRequired(false),
        ),
    ),
  requiredPermit: "mod.lockdown",
  botPermissions: [PermissionFlagsBits.ManageChannels],
  async execute(interaction, services) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      if (interaction.options.getSubcommand() === "off") {
        await liftLockdown(interaction, services);
        return;
      }
      await executeLockdown(interaction, services);
    } catch (e) {
      await replyError(interaction, "Lockdown failed", errorMessage(e));
    }
  },
};

async function executeLockdown(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
): Promise<void> {
  const reason = getReason(interaction);
  const guild = interaction.guild!;

  const channels = [...guild.channels.cache.values()].filter(
    isTextGuildChannel,
  );

  const results = await Promise.allSettled(
    channels.map((channel) => lockChannel(services, guild, channel, reason)),
  );

  let succeeded = 0;
  let failed = 0;
  for (const result of results) {
    if (result.status === "fulfilled") succeeded++;
    else failed++;
  }

  const card =
    channels.length > 0 && succeeded === 0
      ? makeErrorCard("Lockdown failed", [
          {
            rows: [
              { label: "Channels locked", value: `0 (${failed} failed)` },
              { label: "Reason", value: reason },
            ],
          },
          {
            rows: [
              "Check that I have **Manage Channels** in every channel, then run `/lockdown on` again.",
            ],
          },
        ])
      : makeWarningCard("Server locked down", [
          {
            rows: [
              { label: "Channels locked", value: summarize(succeeded, failed) },
              { label: "Reason", value: reason },
              { label: "Undo", value: "`/lockdown off`" },
            ],
          },
        ]);

  await interaction.editReply(cardMessage(card));
}

async function liftLockdown(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
): Promise<void> {
  const reason = getReason(interaction);
  const guild = interaction.guild!;

  const channelIds = await listLockedChannelIds(services, guild.id);
  if (channelIds.length === 0) {
    await interaction.editReply(
      cardMessage(
        makeWarningCard("Nothing to restore", [
          "No channel has a recorded pre-lock state.",
          "Lock a channel with `/lock` or `/lockdown on` first.",
        ]),
      ),
    );
    return;
  }

  let restored = 0;
  let skipped = 0;
  for (const channelId of channelIds) {
    const channel =
      guild.channels.cache.get(channelId) ??
      (await guild.channels.fetch(channelId).catch(() => null));
    if (!channel || !isTextGuildChannel(channel)) {
      await services.db.moduleData
        .delete(guild.id, ModerationModuleName, channelId, LockStateKey)
        .catch(() => undefined);
      skipped++;
      continue;
    }
    try {
      const result = await unlockChannel(services, guild, channel, reason);
      if (result) restored++;
      else skipped++;
    } catch {
      skipped++;
    }
  }

  const rows = [
    { label: "Channels restored", value: summarize(restored, skipped) },
    { label: "Reason", value: reason },
  ];
  const card =
    restored === 0
      ? makeErrorCard("Lockdown not lifted", [
          { rows },
          {
            rows: [
              "Check that I have **Manage Channels** in the affected channels, then try again.",
            ],
          },
        ])
      : skipped > 0
        ? makeWarningCard("Lockdown lifted, some channels skipped", [{ rows }])
        : makeSuccessCard("Lockdown lifted", [{ rows }]);

  await interaction.editReply(cardMessage(card));
}
