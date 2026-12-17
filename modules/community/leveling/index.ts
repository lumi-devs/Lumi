import {
  type CommandDefinition,
  claimCooldown,
  defineModule,
  isSnowflake,
  type ListenerDefinition,
  type ModuleDefinition,
  type ModuleServices,
} from "@lumi/module-kit";
import {
  type CardReply,
  type CardSection,
  ephemeralCard,
  makeCard,
  makeEmptyCard,
  makeErrorCard,
  mediaCard,
  type RenderedImage,
  renderAttachment,
  renderImage,
} from "@lumi/ui";
import {
  type ChatInputCommandInteraction,
  Events,
  type Guild,
  type GuildMember,
  type Interaction,
  type Message,
  MessageFlags,
  SlashCommandBuilder,
  type VoiceState,
} from "discord.js";
import { requireGuildId } from "../../shared/guards.js";
import {
  buildLeaderboardCard,
  leaderboardPage,
  resolveLeaderboardNames,
} from "../../shared/leaderboard.js";
import {
  channelEarnsXp,
  getLevelingConfig,
  type LevelingConfig,
  LevelingConfigSchema,
  rolesEarnXp,
} from "./config.js";
import {
  LevelingLeaderboardPrefix,
  LevelingModuleName,
  LevelingXpCooldownPrefix,
} from "./constants.js";
import { levelForTotalXp, levelProgress } from "./formulas.js";
import {
  applyRewardRoles,
  grantVoiceXp,
  grantXp,
  stopXpSink,
} from "./level-up.js";
import {
  BoostKey,
  registerXpBoosts,
  xpBoostMultiplier,
} from "./shopPerks.js";
import {
  clearVoiceSessions,
  flushSoloChannelSession,
  isAudible,
  voiceAudibleTransition,
} from "./voice-sessions.js";

async function requireGuildIdLocal(
  interaction: ChatInputCommandInteraction,
): Promise<string | null> {
  return requireGuildId(
    interaction,
    "Leveling commands can only be used inside a server.",
  );
}

const rankDef: CommandDefinition = {
  guildOnly: true,
  data: new SlashCommandBuilder()
    .setName("rank")
    .setDescription("Check your or another user's level")
    .addUserOption((o) =>
      o.setName("user").setDescription("User to check").setRequired(false),
    ),
  async execute(interaction, services) {
    const target = interaction.options.getUser("user") ?? interaction.user;
    const guildId = await requireGuildIdLocal(interaction);
    if (!guildId) return;

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const user = await services.db.leveling.findUser(guildId, target.id);

    if (!user) {
      await interaction.editReply(
        makeEmptyCard(
          "No XP yet",
          `${target.username} has not earned any XP.`,
          "Send a message or join a voice channel to start earning XP.",
        ),
      );
      return;
    }

    const config = await getLevelingConfig(services, guildId);

    const [ahead, totalUsers] = await Promise.all([
      services.db.leveling.rank(guildId, user.totalXp),
      services.db.leveling.count(guildId),
    ]);
    const rank = ahead + 1;

    const totalXp = Number(user.totalXp);
    const { level } = levelForTotalXp(config.levelFormula, totalXp);
    const progress = levelProgress(config.levelFormula, totalXp, level);
    const filled = Math.round(progress.progress * 10);
    const bar = `${"█".repeat(filled)}${"░".repeat(10 - filled)}`;
    const maxLevel = progress.xpForNext === 0;
    const nextReward =
      config.roleRewards.find((reward) => reward.level > progress.level) ??
      null;
    const earnedRewards = config.roleRewards.filter(
      (reward) => reward.level <= progress.level,
    ).length;

    const progressRows = [
      { label: "Level", value: String(progress.level) },
      { label: "Rank", value: `#${rank} of ${totalUsers}` },
      ...(maxLevel
        ? [
            {
              label: "XP",
              value: `${totalXp.toLocaleString("en-US")} · max level reached`,
            },
          ]
        : [
            {
              label: "XP into level",
              value: `${progress.xpIntoLevel.toLocaleString("en-US")} of ${(progress.xpIntoLevel + progress.xpForNext).toLocaleString("en-US")}`,
            },
            {
              label: "Progress",
              value: `${bar} ${Math.round(progress.progress * 100)}%`,
            },
            {
              label: "To next level",
              value: `${progress.xpForNext.toLocaleString("en-US")} XP`,
            },
          ]),
    ];

    const rewardRows =
      config.roleRewards.length === 0
        ? [
            "No role rewards are configured. An administrator can add them under Leveling in `/lumi`.",
          ]
        : [
            ...(nextReward
              ? [
                  {
                    label: `Level ${nextReward.level}`,
                    value: `<@&${nextReward.roleId}>`,
                  },
                ]
              : []),
            {
              label: "Earned",
              value: `${earnedRewards} of ${config.roleRewards.length} reward roles`,
            },
          ];

    const rewardsSection: CardSection = { label: "Rewards", rows: rewardRows };
    const sections: CardSection[] = [
      { label: "Progress", rows: progressRows },
      rewardsSection,
      {
        label: "Earning",
        rows: [
          { label: "Per message", value: `${config.xpPerMessage} XP` },
          {
            label: "Per voice minute",
            value: config.voiceEnabled
              ? `${config.voiceXpPerMinute} XP`
              : "Voice XP is off",
          },
          { label: "Cooldown", value: `${config.cooldownSeconds}s` },
        ],
      },
    ];

    const subtitle = `${target.username} · ${interaction.guild?.name ?? "This server"}`;
    const options = {
      subtitle,
      thumbnailUrl: target.displayAvatarURL({ size: 256, extension: "png" }),
    };

    let rendered: RenderedImage | null = null;
    try {
      const { generateRankCard } = await import("./rankCard.js");
      rendered = await renderImage(
        await generateRankCard({
          username: target.username,
          avatarUrl: target.displayAvatarURL({ size: 256, extension: "png" }),
          level: progress.level,
          xp: progress.xpIntoLevel,
          xpToNext: progress.xpForNext,
          rank,
          totalUsers,
          guildName: interaction.guild?.name,
        }),
        { name: "rank" },
      );
    } catch (error) {
      services.observability?.logger?.warn?.(
        "[leveling] rank card generation failed",
        { error },
      );
    }

    if (rendered) {
      await interaction.editReply({
        ...mediaCard("Rank", [rewardsSection], rendered.reference, [], {
          ...options,
          accent: "purple",
        }),
        files: [renderAttachment(rendered)],
      });
      return;
    }

    await interaction.editReply(
      makeCard("purple", "Rank", sections, options),
    );
  },
};

type LeaderboardType = "overall" | "voice";

function parseLeaderboardType(
  value: string | null | undefined,
): LeaderboardType {
  return value === "voice" ? "voice" : "overall";
}

async function renderLeaderboard(
  config: LevelingConfig,
  guild: Guild | null,
  guildId: string,
  requestedPage: number,
  services: ModuleServices,
  ownerId: string,
  boardType: LeaderboardType = "overall",
): Promise<CardReply> {
  const perPage = 10;
  const isVoice = boardType === "voice";

  const total = await services.db.leveling.count(guildId);
  const { page, totalPages, offset } = leaderboardPage(
    requestedPage,
    total,
    perPage,
  );

  const users = await services.db.leveling.leaderboard(
    guildId,
    isVoice ? "voiceMinutes" : "xp",
    perPage,
    offset,
  );
  if (users.length === 0) {
    return makeEmptyCard(
      "No XP yet",
      "Nobody has earned XP in this server.",
      "Send a message or join a voice channel to start the board.",
    );
  }

  const names = guild
    ? await resolveLeaderboardNames(
        guild,
        users.map((user: { userId: string }) => user.userId),
      )
    : new Map<string, string>();

  const lines = users.map(
    (
      u: { userId: string; totalXp: bigint; voiceMinutes: number },
      i: number,
    ) => {
      const name = names.get(u.userId) ?? "Former member";
      if (boardType === "voice") {
        return `**#${offset + i + 1}** ${name} · ${u.voiceMinutes.toLocaleString("en-US")} voice minutes`;
      }
      const totalXp = Number(u.totalXp);
      const { level } = levelForTotalXp(config.levelFormula, totalXp);
      const progress = levelProgress(config.levelFormula, totalXp, level);
      return `**#${offset + i + 1}** ${name} · Level ${progress.level} · ${totalXp.toLocaleString("en-US")} XP (${progress.xpForNext.toLocaleString("en-US")} to next)`;
    },
  );

  return buildLeaderboardCard({
    title: boardType === "voice" ? "Voice leaderboard" : "XP leaderboard",
    subtitle: guild?.name,
    accent: "purple",
    lines,
    page,
    totalPages,
    total,
    customIdPrefix: `${LevelingLeaderboardPrefix}${boardType}:${ownerId}`,
  });
}

const leaderboardDef: CommandDefinition = {
  guildOnly: true,
  data: new SlashCommandBuilder()
    .setName("leaderboard")
    .setDescription("View the server XP leaderboard")
    .addIntegerOption((o) =>
      o
        .setName("page")
        .setDescription("Page number")
        .setMinValue(1)
        .setRequired(false),
    )
    .addStringOption((o) =>
      o
        .setName("type")
        .setDescription("Leaderboard type")
        .addChoices(
          { name: "Overall XP", value: "overall" },
          { name: "Voice Minutes", value: "voice" },
        )
        .setRequired(false),
    ),
  async execute(interaction, services) {
    const page = interaction.options.getInteger("page") ?? 1;
    const boardType = parseLeaderboardType(
      interaction.options.getString("type"),
    );
    const guildId = await requireGuildIdLocal(interaction);
    if (!guildId) return;
    const config = await getLevelingConfig(services, guildId);
    const card = await renderLeaderboard(
      config,
      interaction.guild,
      guildId,
      page,
      services,
      interaction.user.id,
      boardType,
    );
    await interaction.reply(ephemeralCard(card));
  },
};

const leaderboardListener: ListenerDefinition = {
  event: "interactionCreate",
  async handler(interaction: Interaction, services: ModuleServices) {
    if (
      !interaction.isButton() ||
      !interaction.customId.startsWith(LevelingLeaderboardPrefix)
    )
      return;

    const parts = interaction.customId.split(":");
    if (parts.length !== 6) return;
    const [, , boardType, ownerId, action, token] = parts;
    if (!ownerId || !isSnowflake(ownerId)) return;
    if (action !== "prev" && action !== "next") return;
    if (interaction.user.id !== ownerId) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Not your panel",
            "This leaderboard belongs to another member. Run `/leaderboard` to open your own.",
          ),
        ),
      );
      return;
    }

    const page = Number.parseInt(token ?? "0", 10);
    const guildId = interaction.guildId;
    if (!Number.isFinite(page) || !guildId) return;

    try {
      await interaction.deferUpdate();
      const config = await getLevelingConfig(services, guildId);
      const card = await renderLeaderboard(
        config,
        interaction.guild,
        guildId,
        page + 1,
        services,
        ownerId,
        parseLeaderboardType(boardType),
      );
      await interaction.editReply(card);
    } catch (error) {
      services.observability.logger.warn(
        "[leveling] leaderboard pagination failed",
        { guildId, error },
      );
      if (interaction.deferred || interaction.replied) {
        await interaction
          .editReply(
            makeErrorCard(
              "Leaderboard unavailable",
              "Could not load that leaderboard page.",
            ),
          )
          .catch(() => undefined);
      }
    }
  },
};

function getXpMultiplier(
  member: GuildMember,
  config: LevelingConfig,
  channelId: string,
): number {
  let roleMultiplier = 1;
  for (const entry of config.multiplierRoles) {
    if (member.roles.cache.has(entry.roleId)) {
      roleMultiplier = Math.max(roleMultiplier, entry.multiplier);
    }
  }

  let channelMultiplier = 1;
  for (const entry of config.channelMultipliers) {
    if (entry.channelId === channelId) {
      channelMultiplier = Math.max(channelMultiplier, entry.multiplier);
    }
  }

  return config.globalMultiplier * roleMultiplier * channelMultiplier;
}

const onMessageListener: ListenerDefinition = {
  event: "messageCreate",
  async handler(message: Message, services: ModuleServices) {
    if (!message.inGuild() || message.author.bot) return;

    const guildId = message.guildId;
    if (!services.modules.isEnabled(guildId, LevelingModuleName)) return;
    const config = await getLevelingConfig(services, guildId);

    if (message.content.length < config.minMessageLength) return;
    if (!channelEarnsXp(config, message.channelId)) return;

    let member = message.member;
    if (
      !member &&
      (config.ignoredRoles.length > 0 || config.whitelistedRoles.length > 0)
    ) {
      member = await message.guild.members
        .fetch(message.author.id)
        .catch(() => null);
    }
    if (member && !rolesEarnXp(config, member.roles.cache.keys())) return;
    if (
      !member &&
      (config.ignoredRoles.length > 0 || config.whitelistedRoles.length > 0)
    ) {
      return;
    }

    const multiplier = member
      ? getXpMultiplier(member, config, message.channelId)
      : config.globalMultiplier;
    const boost = await xpBoostMultiplier(services, guildId, message.author.id);
    const xp = Math.floor(config.xpPerMessage * multiplier * boost);
    if (xp <= 0) return;

    const claim = await claimCooldown(
      services,
      `${LevelingXpCooldownPrefix}${guildId}:${message.author.id}`,
      config.cooldownSeconds * 1000,
    );
    if (!claim.ok) return;

    grantXp(services, config, {
      guildId,
      userId: message.author.id,
      amount: xp,
      member,
      guild: message.guild,
      messageCount: 1,
      lastXpAt: new Date(),
      fallbackChannelId: message.channelId,
    });
  },
};

const onVoiceStateListener: ListenerDefinition = {
  event: Events.VoiceStateUpdate,
  async handler(
    oldState: VoiceState,
    newState: VoiceState,
    services: ModuleServices,
  ) {
    const member = newState.member ?? oldState.member;
    if (!member || member.user.bot) return;
    const guild = newState.guild ?? oldState.guild;
    const guildId = guild.id;
    if (!services.modules.isEnabled(guildId, LevelingModuleName)) return;

    const config = await getLevelingConfig(services, guildId);
    if (!config.voiceEnabled) return;

    const nowMs = Date.now();
    const soloFlush = flushSoloChannelSession(
      guildId,
      oldState,
      newState,
      member.id,
      nowMs,
    );
    if (soloFlush) {
      const soloMinutes = Math.floor(soloFlush.elapsedMs / 60000);
      if (soloMinutes >= 1) {
        await grantVoiceXp(
          services,
          guild,
          soloFlush.member,
          soloMinutes,
          config,
        );
      }
    }

    const was = isAudible(oldState);
    const is =
      rolesEarnXp(config, member.roles.cache.keys()) && isAudible(newState);
    const elapsed = voiceAudibleTransition(guildId, member.id, was, is, nowMs);
    if (elapsed === null) return;
    const minutes = Math.floor(elapsed / 60000);
    if (minutes < 1) return;

    await grantVoiceXp(services, guild, member, minutes, config);
  },
};

const onMemberRemoveListener: ListenerDefinition = {
  event: Events.GuildMemberRemove,
  async handler(member: GuildMember, services: ModuleServices) {
    const guildId = member.guild.id;
    if (!services.modules.isEnabled(guildId, LevelingModuleName)) return;
    const config = await getLevelingConfig(services, guildId);
    if (config.keepXpOnLeave) return;

    await services.db.leveling
      .deleteUser(guildId, member.id)
      .catch((error: unknown) =>
        services.observability?.logger?.warn?.(
          "[leveling] failed to clear member XP on leave",
          { guildId, userId: member.id, error },
        ),
      );
  },
};

const onMemberAddListener: ListenerDefinition = {
  event: Events.GuildMemberAdd,
  async handler(member: GuildMember, services: ModuleServices) {
    const guildId = member.guild.id;
    if (!services.modules.isEnabled(guildId, LevelingModuleName)) return;
    const config = await getLevelingConfig(services, guildId);
    if (!config.keepXpOnLeave) return;
    const user = await services.db.leveling.findUser(guildId, member.id);
    if (!user) return;

    const { level } = levelForTotalXp(
      config.levelFormula,
      Number(user.totalXp),
    );
    if (level <= 1) return;

    await applyRewardRoles(services, config, member, level);
  },
};

const levelingModule: ModuleDefinition = defineModule({
  name: LevelingModuleName,
  displayName: "Leveling",
  emoji: "📈",
  description:
    "XP, levels, role rewards, and leaderboards with voice XP support",
  version: "2.1.0",
  config: LevelingConfigSchema,
  dataLifecycle: {
    async exportUserData(services, guildId, userId) {
      const [user, xpBoost] = await Promise.all([
        services.db.leveling.findUser(guildId, userId),
        services.data.member(guildId, userId).get(BoostKey),
      ]);
      if (!user && !xpBoost) return null;
      return {
        ...(user
          ? {
              guildId: user.guildId,
              userId: user.userId,
              xp: Number(user.xp),
              level: user.level,
              totalXp: Number(user.totalXp),
              voiceMinutes: user.voiceMinutes,
              messageCount: user.messageCount,
              lastXpAt: user.lastXpAt,
              updatedAt: user.updatedAt,
            }
          : {}),
        ...(xpBoost ? { xpBoost } : {}),
      };
    },
    async deleteUserData(services, guildId, userId) {
      const deleted = await services.db.leveling.deleteUser(guildId, userId);
      const storeDeleted = await services.data
        .member(guildId, userId)
        .clear();
      return { deleted: deleted + storeDeleted };
    },
  },
  commands: [rankDef, leaderboardDef],
  listeners: [
    onMessageListener,
    leaderboardListener,
    onVoiceStateListener,
    onMemberAddListener,
    onMemberRemoveListener,
  ],
  tasks: [],
  async onLoad(services) {
    return registerXpBoosts(services);
  },
  async onUnload(services) {
    clearVoiceSessions();
    await stopXpSink();
    services.observability.logger.info("[leveling] Module unloaded");
  },
});

export default levelingModule;
