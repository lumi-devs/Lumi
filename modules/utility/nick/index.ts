import {
  type CommandDefinition,
  defineModule,
  type ModuleDefinition,
  type ModuleServices,
} from "@lumi/module-kit";
import { hasPermitAccess, permitActorFromInteraction } from "@lumi/permits";
import { ephemeralCard, makeErrorCard, makeSuccessCard } from "@lumi/ui";
import {
  type APIInteractionGuildMember,
  type Guild,
  type GuildMember,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from "discord.js";
import { z } from "zod";
import { botMember, roleIdsOf } from "../../shared/roles.js";
import { canChangeNickname } from "./hierarchy.js";

const NickConfigSchema = z.object({
  allowSelfNick: z.boolean().default(false),
  maxLength: z.number().int().min(1).max(32).default(32),
});

type NickConfig = z.infer<typeof NickConfigSchema>;

const NickConfigKey = "nick";

const getNickConfig = async (
  services: ModuleServices,
  guildId: string,
): Promise<NickConfig> =>
  NickConfigSchema.parse(
    (await services.moduleConfig.read(
      guildId,
      services.moduleName ?? NickConfigKey,
      NickConfigKey,
    )) ?? {},
  );

type AnyGuildMember =
  GuildMember | APIInteractionGuildMember | null | undefined;

function topRolePosition(guild: Guild, member: AnyGuildMember): number {
  return roleIdsOf(member).reduce((top, roleId) => {
    const position = guild.roles.cache.get(roleId)?.position ?? 0;
    return Math.max(top, position);
  }, 0);
}


const nickDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("nick")
    .setDescription("Change your nickname or a lower-ranked member's nickname")
    .addUserOption((option) =>
      option
        .setName("user")
        .setDescription("Member to rename (defaults to you)")
        .setRequired(false),
    )
    .addStringOption((option) =>
      option
        .setName("nickname")
        .setDescription("New nickname (leave empty to reset)")
        .setRequired(false)
        .setMaxLength(32),
    ),
  async execute(interaction, services) {
    const guild = interaction.guild;
    if (!guild) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Server only",
            "Nicknames can only be changed in a server.",
          ),
        ),
      );
      return;
    }

    const config = await getNickConfig(services, guild.id);
    const requestedUser = interaction.options.getUser("user");
    const isSelf = !requestedUser || requestedUser.id === interaction.user.id;

    if (isSelf) {
      if (!config.allowSelfNick) {
        await interaction.reply(
          ephemeralCard(
            makeErrorCard(
              "Self nicknames disabled",
              "Changing your own nickname is disabled on this server.",
            ),
          ),
        );
        return;
      }
    } else if (
      !(await hasPermitAccess(
        services,
        permitActorFromInteraction(interaction),
        "mod.nick",
        { memberPermissions: interaction.memberPermissions ?? null },
      ))
    ) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Missing permit",
            "You need the `mod.nick` permit to change nicknames of other users.",
          ),
        ),
      );
      return;
    }

    const trimmed = interaction.options.getString("nickname");
    const nickname = trimmed === null ? null : trimmed.trim();

    if (nickname !== null && nickname.length > config.maxLength) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Nickname too long",
            `Nicknames can be at most ${config.maxLength} characters.`,
          ),
        ),
      );
      return;
    }

    const nextNickname = nickname && nickname.length > 0 ? nickname : null;

    if (isSelf) {
      const self = await guild.members
        .fetch(interaction.user.id)
        .catch(() => null);
      if (!self) {
        await interaction.reply(
          ephemeralCard(
            makeErrorCard("Member not found", "Could not load your member record."),
          ),
        );
        return;
      }

      try {
        await self.setNickname(nextNickname, "Self nickname change");
      } catch {
        await interaction.reply(
          ephemeralCard(
            makeErrorCard(
              "Cannot change",
              "Discord did not allow that nickname change.",
            ),
          ),
        );
        return;
      }

      await interaction.reply(
        ephemeralCard(
          makeSuccessCard("Nickname changed", [
            {
              rows: [
                {
                  label: "Nickname",
                  value: nickname ? `\`${nickname}\`` : "Reset to username",
                },
              ],
            },
          ]),
        ),
      );
      return;
    }

    const target = await guild.members
      .fetch(requestedUser.id)
      .catch(() => null);
    if (!target) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Member not found", "That user is not in this server."),
        ),
      );
      return;
    }

    if (target.id === (interaction.client?.user?.id ?? guild.members.me?.id)) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Cannot change", "I cannot change my own nickname."),
        ),
      );
      return;
    }

    const decision = canChangeNickname({
      actorTopRolePosition: topRolePosition(guild, interaction.member),
      targetTopRolePosition: topRolePosition(guild, target),
      actorIsGuildOwner: interaction.user.id === guild.ownerId,
      targetIsGuildOwner: target.id === guild.ownerId,
    });

    if (!decision.allowed) {
      await interaction.reply(
        ephemeralCard(makeErrorCard("Cannot change", decision.reason)),
      );
      return;
    }

    const me = await botMember(guild);
    if (!me) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Cannot verify",
            "Could not load my server member record.",
          ),
        ),
      );
      return;
    }

    if (!me.permissions.has(PermissionFlagsBits.ManageNicknames)) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Permission missing",
            "I need the **Manage Nicknames** permission.",
          ),
        ),
      );
      return;
    }

    const botHighest = me.roles?.highest?.position;
    const targetManageable =
      botHighest !== undefined
        ? target.id !== guild.ownerId &&
          botHighest > target.roles.highest.position
        : target.manageable;

    if (!targetManageable) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Cannot change",
            "That member's highest role is above mine.",
          ),
        ),
      );
      return;
    }

    try {
      await target.setNickname(
        nextNickname,
        `Changed by ${interaction.user.tag}`,
      );
    } catch {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Cannot change",
            "Discord did not allow that nickname change.",
          ),
        ),
      );
      return;
    }

    await interaction.reply(
      ephemeralCard(
        makeSuccessCard("Nickname changed", [
          {
            rows: [
              { label: "Member", value: `<@${target.id}>` },
              {
                label: "Nickname",
                value: nickname ? `\`${nickname}\`` : "Reset to username",
              },
            ],
          },
        ]),
      ),
    );
  },
};

const nickModule: ModuleDefinition = defineModule({
  name: "nick",
  displayName: "Nicknames",
  emoji: "📛",
  description:
    "Nickname changes with hierarchy checks and optional self-service",
  version: "2.0.0",
  config: NickConfigSchema,
  commands: [nickDef],
  listeners: [],
  permitNodes: ["mod.nick"],
  tasks: [],
  async onLoad(services) {
    services.observability.logger.info("[nick] Module loaded");
    return [];
  },
  async onUnload(services) {
    services.observability.logger.info("[nick] Module unloaded");
  },
});

export default nickModule;
