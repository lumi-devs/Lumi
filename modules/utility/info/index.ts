import {
  type CommandDefinition,
  type ComponentHandlerDefinition,
  defineModule,
  isSnowflake,
  type ModuleDefinition,
} from "@lumi/module-kit";
import {
  type CardReply,
  createActionButton,
  ephemeralCard,
  formatTimestamp,
  makeErrorCard,
  makeInfoCard,
  mediaCard,
  row,
} from "@lumi/ui";
import {
  ButtonStyle,
  type ChatInputCommandInteraction,
  type GuildMember,
  MessageFlags,
  SlashCommandBuilder,
  type User,
} from "discord.js";
import { z } from "zod";

const UtilityConfigSchema = z.object({});

const InfoIds = {
  prefix: "utility:",
  avatarView: (userId: string) => `utility:avatar:view:${userId}`,
  bannerView: (userId: string) => `utility:banner:view:${userId}`,
} as const;

interface AvatarCardOptions {
  displayName: string;
  userId: string;
  avatarUrl: string | null;
  reveal: boolean;
}

const avatarLink = (url: string) =>
  row(
    createActionButton({
      label: "Avatar link",
      url,
    }),
  );

const buildAvatarCard = ({
  displayName,
  userId,
  avatarUrl,
  reveal,
}: AvatarCardOptions) => {
  if (!avatarUrl) {
    return makeInfoCard(`${displayName}'s avatar`, "No avatar is set.");
  }
  if (!reveal) {
    return makeInfoCard(
      `${displayName}'s avatar`,
      "Open the full image with the button below.",
      {
        actionRows: [
          row(
            createActionButton({
              customId: InfoIds.avatarView(userId),
              label: "View avatar",
              style: ButtonStyle.Primary,
            }),
          ),
        ],
      },
    );
  }
  return mediaCard(`${displayName}'s avatar`, [], avatarUrl, [
    avatarLink(avatarUrl),
  ]);
};

interface BannerCardOptions {
  displayName: string;
  userId: string;
  bannerUrl: string | null;
  reveal: boolean;
}

const buildBannerCard = ({
  displayName,
  userId,
  bannerUrl,
  reveal,
}: BannerCardOptions) => {
  if (!bannerUrl) {
    return makeInfoCard(`${displayName}'s banner`, "No banner is set.");
  }
  if (!reveal) {
    return makeInfoCard(
      `${displayName}'s banner`,
      "Open the full image with the button below.",
      {
        actionRows: [
          row(
            createActionButton({
              customId: InfoIds.bannerView(userId),
              label: "View banner",
              style: ButtonStyle.Primary,
            }),
          ),
        ],
      },
    );
  }
  return mediaCard(`${displayName}'s banner`, [], bannerUrl, [
    row(
      createActionButton({
        label: "Open banner",
        url: bannerUrl,
      }),
    ),
  ]);
};

function buildUserProfileCard(
  target: User,
  member: GuildMember | null,
): CardReply {
  const account = [
    { label: "Username", value: target.tag },
    { label: "Created", value: formatTimestamp(target.createdAt, "F") },
  ];
  if (target.bot) account.push({ label: "Account", value: "Bot" });

  const sections = [{ label: "Account", rows: account }];
  if (member) {
    const roleCount = Math.max(0, member.roles.cache.size - 1);
    sections.push({
      label: "Member",
      rows: [
        {
          label: "Joined",
          value: member.joinedTimestamp
            ? formatTimestamp(new Date(member.joinedTimestamp), "F")
            : "Unknown",
        },
        { label: "Top role", value: member.roles.highest.toString() },
        {
          label: "Roles",
          value: `${roleCount} role${roleCount === 1 ? "" : "s"}`,
        },
      ],
    });
  }

  return makeInfoCard(`👤 ${target.displayName}`, sections, {
    subtitle: `@${target.username}`,
    thumbnailUrl: target.displayAvatarURL({ size: 256 }),
  });
}

const avatarDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("avatar")
    .setDescription("Get a user's avatar")
    .addUserOption((o) =>
      o
        .setName("user")
        .setDescription("User to get avatar for")
        .setRequired(false),
    ),
  aliases: ["av"],
  async execute(interaction) {
    const target = interaction.options.getUser("user") ?? interaction.user;
    const isSelf = target.id === interaction.user.id;
    const avatarUrl = target.displayAvatarURL({
      size: 4096,
      extension: "png",
    });
    const card = buildAvatarCard({
      displayName: target.displayName,
      userId: target.id,
      avatarUrl,
      reveal: isSelf,
    });

    await interaction.reply(isSelf ? card : ephemeralCard(card));
  },
};

const bannerDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("banner")
    .setDescription("Get a user's banner")
    .addUserOption((o) =>
      o
        .setName("user")
        .setDescription("User to get banner for")
        .setRequired(false),
    ),
  aliases: ["b"],
  async execute(interaction) {
    const target = interaction.options.getUser("user") ?? interaction.user;
    const isSelf = target.id === interaction.user.id;
    await interaction.deferReply(
      isSelf ? undefined : { flags: MessageFlags.Ephemeral },
    );
    const user = await interaction.client.users
      .fetch(target.id, { force: true })
      .catch(() => target);
    const banner = user.bannerURL({ size: 512, extension: "png" });
    const card = buildBannerCard({
      displayName: target.displayName,
      userId: target.id,
      bannerUrl: banner ?? null,
      reveal: isSelf,
    });

    await interaction.editReply(card);
  },
};

const utilityViewComponent: ComponentHandlerDefinition = {
  customIdPrefix: InfoIds.prefix,
  async handler(interaction) {
    if (!interaction.isButton()) return;
    const parts = interaction.customId.split(":");
    if (parts.length !== 4 || parts[2] !== "view") return;
    const kind =
      parts[1] === "avatar"
        ? "avatar"
        : parts[1] === "banner"
          ? "banner"
          : null;
    if (!kind) return;

    const userId = parts[3];
    if (!userId || !isSnowflake(userId)) return;
    const user = await interaction.client.users
      .fetch(userId, { force: true })
      .catch(() => null);
    if (!user) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Unavailable",
            "That user's image could not be loaded.",
          ),
        ),
      );
      return;
    }

    const card =
      kind === "avatar"
        ? buildAvatarCard({
            displayName: user.displayName,
            userId: user.id,
            avatarUrl: user.displayAvatarURL({ size: 4096, extension: "png" }),
            reveal: true,
          })
        : buildBannerCard({
            displayName: user.displayName,
            userId: user.id,
            bannerUrl: user.bannerURL({ size: 512, extension: "png" }) ?? null,
            reveal: true,
          });

    await interaction.reply(ephemeralCard(card));
  },
};

const whoisDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("whois")
    .setDescription("Get information about a user")
    .addUserOption((o) =>
      o.setName("user").setDescription("User to lookup").setRequired(false),
    ),
  async execute(interaction) {
    const target = interaction.options.getUser("user") ?? interaction.user;
    const member = interaction.guild?.members.cache.get(target.id) ?? null;

    await interaction.reply(buildUserProfileCard(target, member));
  },
};

const serverinfoDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("serverinfo")
    .setDescription("Get information about the server"),
  async execute(interaction) {
    if (!interaction.guild) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Server only",
            "This command can only be used in a server.",
          ),
        ),
      );
      return;
    }
    const guild = interaction.guild;
    const banner = guild.bannerURL({ size: 512 });

    await interaction.reply(
      makeInfoCard(
        `🏰 ${guild.name}`,
        [
          {
            label: "Server",
            rows: [
              { label: "Owner", value: `<@${guild.ownerId}>` },
              { label: "Created", value: formatTimestamp(guild.createdAt, "F") },
              {
                label: "Verification",
                value: guild.verificationLevel.toString(),
              },
            ],
          },
          {
            label: "Size",
            rows: [
              { label: "Members", value: String(guild.memberCount) },
              { label: "Channels", value: String(guild.channels.cache.size) },
              { label: "Roles", value: String(guild.roles.cache.size) },
              {
                label: "Boosts",
                value: `${guild.premiumSubscriptionCount ?? 0} · level ${guild.premiumTier}`,
              },
            ],
          },
        ],
        {
          thumbnailUrl: guild.iconURL({ size: 256 }) ?? undefined,
          headerImages: banner ? [banner] : undefined,
        },
      ),
    );
  },
};

async function showRoleInfo(
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  const role = interaction.options.getRole("role", true);

  if (
    !role ||
    !("members" in role) ||
    !("hexColor" in role) ||
    !("position" in role)
  ) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard("Role not found", "That role is not in this server."),
      ),
    );
    return;
  }

  await interaction.reply(
    makeInfoCard(
      `🎭 ${role.name}`,
      [
        {
          label: "Role",
          rows: [
            { label: "Colour", value: role.hexColor },
            { label: "Position", value: String(role.position) },
            { label: "Members", value: String(role.members.size) },
            { label: "Created", value: formatTimestamp(role.createdAt, "F") },
          ],
        },
        {
          label: "Settings",
          rows: [
            { label: "Hoisted", value: role.hoist ? "Yes" : "No" },
            { label: "Mentionable", value: role.mentionable ? "Yes" : "No" },
            { label: "Managed", value: role.managed ? "Yes" : "No" },
          ],
        },
      ],
    ),
  );
}

async function showChannelInfo(
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  const channel =
    interaction.options.getChannel("channel") ?? interaction.channel;

  if (!channel || !("guildId" in channel) || !channel.name) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard("Channel not found", "That channel is not in this server."),
      ),
    );
    return;
  }

  const rows = [
    { label: "Type", value: channel.type.toString() },
  ];

  if ("isTextBased" in channel && channel.isTextBased()) {
    rows.push(
      { label: "NSFW", value: "nsfw" in channel && channel.nsfw ? "Yes" : "No" },
      {
        label: "Topic",
        value: "topic" in channel ? (channel.topic ?? "Not set") : "N/A",
      },
    );
  }
  if ("isVoiceBased" in channel && channel.isVoiceBased()) {
    rows.push(
      {
        label: "Bitrate",
        value:
          "bitrate" in channel ? `${Math.round(channel.bitrate / 1000)} kbps` : "N/A",
      },
      {
        label: "User limit",
        value:
          "userLimit" in channel
            ? channel.userLimit === 0
              ? "Unlimited"
              : String(channel.userLimit)
            : "N/A",
      },
    );
  }

  await interaction.reply(
    makeInfoCard("📺 Channel info", [{ rows }], {
      subtitle: `#${channel.name}`,
    }),
  );
}

async function showEmojiInfo(
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  const emojiInput = interaction.options.getString("emoji", true);
  const match = emojiInput.match(/<a?:(\w+):(\d+)>/);

  if (!match) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Custom emoji required",
          "Pass a custom emoji, for example `<:name:id>`.",
        ),
      ),
    );
    return;
  }

  const emoji = interaction.guild?.emojis.cache.get(match[2]);
  if (!emoji) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard("Emoji not found", "That emoji is not in this server."),
      ),
    );
    return;
  }

  await interaction.reply(
    makeInfoCard(
      `😀 ${emoji.name}`,
      [
        {
          rows: [
            { label: "Animated", value: emoji.animated ? "Yes" : "No" },
            { label: "Managed", value: emoji.managed ? "Yes" : "No" },
            { label: "Requires colons", value: emoji.requiresColons ? "Yes" : "No" },
            { label: "Created", value: formatTimestamp(emoji.createdAt, "F") },
            { label: "Image", value: `[Open](${emoji.url})` },
          ],
        },
      ],
      {
        thumbnailUrl: emoji.url,
        footer: `Emoji ${emoji.id}`,
      },
    ),
  );
}

const infoDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("info")
    .setDescription("Show information about a user, channel, role, or emoji")
    .addSubcommand((sub) =>
      sub
        .setName("user")
        .setDescription("Show a member's profile")
        .addUserOption((o) =>
          o
            .setName("user")
            .setDescription("Member to look up")
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("channel")
        .setDescription("Show information about a channel")
        .addChannelOption((o) =>
          o
            .setName("channel")
            .setDescription("Channel to lookup")
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("role")
        .setDescription("Show information about a role")
        .addRoleOption((o) =>
          o.setName("role").setDescription("Role to lookup").setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("emoji")
        .setDescription("Show information about a custom emoji")
        .addStringOption((o) =>
          o
            .setName("emoji")
            .setDescription("Custom emoji to lookup")
            .setRequired(true),
        ),
    ),
  async execute(interaction) {
    const subcommand = interaction.options.getSubcommand(true);
    if (subcommand === "user") {
      const target = interaction.options.getUser("user") ?? interaction.user;
      const member = interaction.guild?.members.cache.get(target.id) ?? null;
      await interaction.reply(buildUserProfileCard(target, member));
      return;
    }
    if (subcommand === "role") {
      await showRoleInfo(interaction);
      return;
    }
    if (subcommand === "emoji") {
      await showEmojiInfo(interaction);
      return;
    }
    await showChannelInfo(interaction);
  },
};

const utilityModule: ModuleDefinition = defineModule({
  name: "info",
  displayName: "Info Commands",
  emoji: "🔧",
  description:
    "Avatar, banner, whois, serverinfo, and consolidated info command",
  version: "2.0.0",
  config: UtilityConfigSchema,
  commands: [avatarDef, bannerDef, whoisDef, serverinfoDef, infoDef],
  components: [utilityViewComponent],
  listeners: [],
  tasks: [],
});

export default utilityModule;
