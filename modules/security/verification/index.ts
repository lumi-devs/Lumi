import { errorMessage } from "@lumi/foundation";
import {
  type CommandDefinition,
  defineModule,
  type ListenerDefinition,
  type ModuleDefinition,
  type ModuleServices,
  type TaskDefinition,
} from "@lumi/module-kit";
import {
  cardCreateOptions,
  createActionButton,
  ephemeralCard,
  makeErrorCard,
  makeInfoCard,
  makeSuccessCard,
  makeWarningCard,
  row,
} from "@lumi/ui";
import {
  type ButtonInteraction,
  ButtonStyle,
  type GuildMember,
  MessageFlags,
  SlashCommandBuilder,
} from "discord.js";
import { z } from "zod";
import { tryWithLock } from "../../shared/lock.js";
import {
  deleteStored,
  fetchMember,
  getStoredJson,
  readModuleConfig,
  securityCard,
  securityKey,
  sendSecurityLog,
  setStoredJson,
} from "../../shared/security.js";
import { getSecurityConfig } from "../core/config.js";
import {
  buildVerificationUrl,
  generateVerificationToken,
  hashVerificationToken,
  isHttpUrl,
  resolveWebBaseUrl,
} from "./token.js";

const ModuleName = "verification";

const VerificationConfigSchema = z.object({
  enabled: z.boolean().default(false),
  verifiedRoleId: z.string().nullable().default(null),
  pendingRoleId: z.string().nullable().default(null),
  timeoutMinutes: z.number().int().min(1).max(1440).default(10),
  kickOnTimeout: z.boolean().default(false),
  mode: z.enum(["emoji", "none", "web"]).default("emoji"),
  target: z.enum(["everyone", "suspicious"]).default("everyone"),
  webBaseUrl: z.preprocess(
    (value) =>
      typeof value === "string" && value.trim() === "" ? null : value,
    z
      .string()
      .trim()
      .refine(isHttpUrl, {
        message:
          "webBaseUrl must be an https URL (or http://localhost / http://127.0.0.1)",
      })
      .nullable()
      .default(null),
  ),
});

type VerificationConfig = z.infer<typeof VerificationConfigSchema>;

interface PendingEntry {
  userId: string;
  expiresAt: number;
}

const ButtonPrefix = "lumi:verify";

function pendingKey(guildId: string, userId: string): string {
  return securityKey("verification", "pending", guildId, userId);
}

function pendingSetKey(guildId: string): string {
  return securityKey("verification", "pending-set", guildId);
}

function verificationLockKey(guildId: string, userId: string): string {
  return securityKey("verification", "lock", guildId, userId);
}

function isSuspicious(member: GuildMember): boolean {
  if (!member.user.avatar) return true;
  return Date.now() - member.user.createdTimestamp < 7 * 86_400_000;
}

function verifyCard(member: GuildMember): ReturnType<typeof makeInfoCard> {
  return {
    ...makeInfoCard(
      "✅ Verification",
      [
        `Welcome <@${member.id}>!`,
        "",
        "Press the button below to prove you are human and unlock the server.",
      ],
      {
        actionRows: [
          row(
            createActionButton({
              customId: `${ButtonPrefix}:${member.guild.id}:${member.id}`,
              label: "Verify",
              emoji: "✅",
              style: ButtonStyle.Success,
            }),
          ),
        ],
      },
    ),
    allowedMentions: { users: [member.id] },
  };
}

function verifyWebCard(
  member: GuildMember,
  verifyUrl: string,
  timeoutMinutes: number,
): ReturnType<typeof makeInfoCard> {
  return {
    ...makeInfoCard(
      "✅ Verification",
      [
        `Welcome <@${member.id}>!`,
        "",
        "Press the button below to verify in your browser and unlock the server.",
        "",
        `This link expires in ${timeoutMinutes} minute${timeoutMinutes === 1 ? "" : "s"} or when used.`,
      ],
      {
        actionRows: [
          row(
            createActionButton({
              url: verifyUrl,
              label: "Verify in Browser",
              emoji: "🌐",
            }),
          ),
        ],
      },
    ),
    allowedMentions: { users: [member.id] },
  };
}

async function deliverWebVerificationCard(
  services: ModuleServices,
  member: GuildMember,
  card: ReturnType<typeof makeInfoCard>,
): Promise<boolean> {
  return member
    .send(cardCreateOptions(card))
    .then(() => true)
    .catch((error: unknown) => {
      services.observability?.logger?.warn?.(
        "failed to DM web verification link",
        {
          guildId: member.guild.id,
          userId: member.id,
          error: errorMessage(error),
        },
      );
      return false;
    });
}

async function deliverVerificationCard(
  services: ModuleServices,
  member: GuildMember,
  card: ReturnType<typeof makeInfoCard>,
): Promise<boolean> {
  const guild = member.guild;
  const security = await getSecurityConfig(services, guild.id);
  if (security.logChannelId) {
    const channel = await services.client.channels
      .fetch(security.logChannelId)
      .catch(() => null);
    if (channel?.isTextBased() && "send" in channel) {
      const sent = await channel
        .send(cardCreateOptions(card))
        .then(() => true)
        .catch(() => false);
      if (sent) return true;
    }
  }
  return member
    .send(cardCreateOptions(card))
    .then(() => true)
    .catch(() => false);
}

async function createWebVerificationUrl(
  services: ModuleServices,
  member: GuildMember,
  config: VerificationConfig,
  baseUrl: string,
): Promise<string | null> {
  const tokens = services.helpers.verification;
  const token = generateVerificationToken();
  const expiresAt = new Date(Date.now() + config.timeoutMinutes * 60_000);
  try {
    await tokens.createToken({
      guildId: member.guild.id,
      userId: member.id,
      tokenHash: hashVerificationToken(token),
      expiresAt,
    });
  } catch (error) {
    services.observability?.logger?.error?.(
      "web verification token creation failed",
      {
        guildId: member.guild.id,
        userId: member.id,
        error: errorMessage(error),
      },
    );
    return null;
  }

  return buildVerificationUrl(baseUrl, token);
}

async function sendVerification(
  services: ModuleServices,
  member: GuildMember,
  config: VerificationConfig,
): Promise<boolean> {
  if (config.mode === "web") {
    const baseUrl = resolveWebBaseUrl(config.webBaseUrl);
    if (!baseUrl) {
      services.observability?.logger?.error?.(
        "web verification requested without a valid webBaseUrl",
        { guildId: member.guild.id, userId: member.id },
      );
      await sendSecurityLog(
        services,
        member.guild.id,
        securityCard("⚠️ Verification Misconfigured", [
          `**Member**\n<@${member.id}>`,
          "**Error**\nWeb verification is enabled, but `webBaseUrl` is missing or invalid.",
        ]),
      );
      return false;
    }

    const verifyUrl = await createWebVerificationUrl(
      services,
      member,
      config,
      baseUrl,
    );
    if (!verifyUrl) {
      await sendSecurityLog(
        services,
        member.guild.id,
        securityCard("⚠️ Verification Error", [
          `**Member**\n<@${member.id}>`,
          "**Error**\nFailed to create web verification token.",
        ]),
      );
      return false;
    }

    return deliverWebVerificationCard(
      services,
      member,
      verifyWebCard(member, verifyUrl, config.timeoutMinutes),
    );
  }

  return deliverVerificationCard(services, member, verifyCard(member));
}

async function addPending(
  services: ModuleServices,
  member: GuildMember,
  config: VerificationConfig,
): Promise<void> {
  const expiresAt = Date.now() + config.timeoutMinutes * 60_000;
  await setStoredJson(
    services,
    pendingKey(member.guild.id, member.id),
    { userId: member.id, expiresAt } satisfies PendingEntry,
    config.timeoutMinutes * 60 + 3600,
  );
  await services.helpers.cache.sAdd(pendingSetKey(member.guild.id), member.id);
}

async function clearPending(
  services: ModuleServices,
  guildId: string,
  userId: string,
): Promise<void> {
  await deleteStored(services, pendingKey(guildId, userId));
  await services.helpers.cache.sRem(pendingSetKey(guildId), userId);
}

async function grantVerified(
  services: ModuleServices,
  member: GuildMember,
  config: VerificationConfig,
): Promise<boolean> {
  if (!config.verifiedRoleId) return false;
  return member.roles
    .add(config.verifiedRoleId, "Verification complete")
    .then(async () => {
      if (config.pendingRoleId) {
        await member.roles
          .remove(config.pendingRoleId, "Verification complete")
          .catch(() => undefined);
      }
      return true;
    })
    .catch((error: unknown) => {
      services.observability?.logger?.warn?.("verification role grant failed", {
        guildId: member.guild.id,
        userId: member.id,
        error: errorMessage(error),
      });
      return false;
    });
}

const onMemberAddListener: ListenerDefinition = {
  event: "guildMemberAdd",
  async handler(member: GuildMember, services: ModuleServices) {
    const config = await readModuleConfig(
      services,
      member.guild.id,
      ModuleName,
      VerificationConfigSchema,
      ModuleName,
    );
    if (!config.enabled) return;
    if (config.target === "suspicious" && !isSuspicious(member)) return;

    if (config.mode === "none") {
      const granted = await grantVerified(services, member, config);
      await sendSecurityLog(
        services,
        member.guild.id,
        securityCard("✅ Auto-Verified", [
          `**Member**\n<@${member.id}>`,
          `**Result**\n${granted ? "Verified" : "Role not configured"}`,
        ]),
      );
      return;
    }

    if (config.pendingRoleId) {
      await member.roles
        .add(config.pendingRoleId, "Awaiting verification")
        .catch(() => undefined);
    }
    await addPending(services, member, config);
    await sendVerification(services, member, config);
  },
};

const onMemberRemoveListener: ListenerDefinition = {
  event: "guildMemberRemove",
  async handler(member: GuildMember, services: ModuleServices) {
    await clearPending(services, member.guild.id, member.id);
  },
};

const onInteractionListener: ListenerDefinition = {
  event: "interactionCreate",
  async handler(interaction: ButtonInteraction, services: ModuleServices) {
    if (!interaction.isButton()) return;
    if (!interaction.customId.startsWith(`${ButtonPrefix}:`)) return;
    if (!interaction.guildId) return;

    const [, , guildId, userId] = interaction.customId.split(":");
    if (!guildId || !userId) return;
    if (guildId !== interaction.guildId) return;
    if (interaction.user.id !== userId) {
      await interaction.reply(
        ephemeralCard(
          makeWarningCard(
            "Not Your Verification",
            "This verification prompt belongs to another member.",
          ),
        ),
      );
      return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const config = await readModuleConfig(
      services,
      guildId,
      ModuleName,
      VerificationConfigSchema,
      ModuleName,
    );
    if (!config.enabled) {
      await interaction.editReply(
        ephemeralCard(
          makeErrorCard(
            "Verification Disabled",
            "Verification is not enabled.",
          ),
        ),
      );
      return;
    }

    if (config.mode !== "emoji") {
      await interaction.editReply(
        ephemeralCard(
          makeErrorCard(
            "Verification Mode Changed",
            "Button verification is not enabled for this server.",
          ),
        ),
      );
      return;
    }

    const locked = await tryWithLock(
      services,
      verificationLockKey(guildId, userId),
      10_000,
      async () => {
        const pending = await getStoredJson<PendingEntry>(
          services,
          pendingKey(guildId, userId),
        );
        if (!pending || pending.expiresAt <= Date.now()) {
          if (pending) await clearPending(services, guildId, userId);
          return ephemeralCard(
            makeInfoCard(
              "Verification Expired",
              "This verification prompt has expired. Ask a staff member to restart it.",
            ),
          );
        }

        const guild =
          interaction.guild ??
          services.client.guilds.cache.get(guildId) ??
          null;
        if (!guild) {
          return ephemeralCard(
            makeErrorCard("Server Missing", "This server is unavailable."),
          );
        }
        const member = await fetchMember(guild, userId);
        if (!member) {
          return ephemeralCard(
            makeErrorCard(
              "Member Missing",
              "You are no longer in this server.",
            ),
          );
        }

        const granted = await grantVerified(services, member, config);
        if (!granted) {
          return ephemeralCard(
            makeErrorCard(
              "Verification Unavailable",
              "The verified role is not configured or I cannot assign it.",
            ),
          );
        }

        await clearPending(services, guildId, userId);
        services.observability?.logger?.info?.("member verified", {
          guildId,
          userId,
        });
        return ephemeralCard(
          makeSuccessCard(
            "Verified",
            "You now have access to the server. Welcome!",
          ),
        );
      },
      2_000,
    );

    if (!locked.ok) {
      await interaction.editReply(
        ephemeralCard(
          makeWarningCard(
            "Verification Busy",
            "Verification is already being processed. Please try again in a moment.",
          ),
        ),
      );
      return;
    }

    await interaction.editReply(locked.value);
  },
};

const verificationSweep: TaskDefinition = {
  name: "verification-sweep",
  cron: "*/1 * * * *",
  async handler(services) {
    for (const guild of services.client.guilds.cache.values()) {
      try {
        const members = await services.helpers.cache.sMembers(
          pendingSetKey(guild.id),
        );
        if (members.length === 0) continue;

        const moduleEnabled = services.modules.isEnabled(guild.id, ModuleName);
        const config = moduleEnabled
          ? await readModuleConfig(
              services,
              guild.id,
              ModuleName,
              VerificationConfigSchema,
              ModuleName,
            )
          : null;

        for (const userId of members) {
          await tryWithLock(
            services,
            verificationLockKey(guild.id, userId),
            10_000,
            async () => {
              const pending = await getStoredJson<PendingEntry>(
                services,
                pendingKey(guild.id, userId),
              );
              if (!pending) {
                await clearPending(services, guild.id, userId);
                return;
              }
              if (pending.expiresAt > Date.now()) return;

              if (!config?.enabled) {
                await clearPending(services, guild.id, userId);
                return;
              }

              const member = await fetchMember(guild, userId);
              if (!member) {
                await clearPending(services, guild.id, userId);
                return;
              }

              if (config.kickOnTimeout) {
                await member
                  .kick("Verification timed out")
                  .catch(() => undefined);
              } else if (config.pendingRoleId) {
                await member.roles
                  .remove(config.pendingRoleId, "Verification timed out")
                  .catch(() => undefined);
              }
              await clearPending(services, guild.id, userId);
              await sendSecurityLog(
                services,
                guild.id,
                securityCard("⌛ Verification Expired", [
                  `**Member**\n<@${userId}>`,
                  `**Action**\n${config.kickOnTimeout ? "Kicked" : "Pending role removed"}`,
                ]),
              );
            },
            0,
          );
        }
      } catch (error) {
        services.observability?.logger?.warn?.(
          "verification sweep failed for guild",
          { guildId: guild.id, error: errorMessage(error) },
        );
      }
    }
  },
};

const verificationTokenCleanup: TaskDefinition = {
  name: "verification-token-cleanup",
  cron: "0 * * * *",
  async handler(services) {
    const tokens = services.helpers.verification;

    try {
      const count = await tokens.deleteExpiredTokens(new Date());
      if (count > 0) {
        services.observability?.logger?.info?.(
          "expired verification tokens cleaned",
          { count },
        );
      }
    } catch (error) {
      services.observability?.logger?.warn?.(
        "verification token cleanup failed",
        { error: errorMessage(error) },
      );
    }
  },
};

const verificationCommand: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("verification")
    .setDescription("Manage member verification")
    .setDMPermission(false)
    .addSubcommand((sub) =>
      sub
        .setName("send")
        .setDescription("Send a verification prompt")
        .addUserOption((option) =>
          option
            .setName("user")
            .setDescription("Member to verify")
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub.setName("status").setDescription("Show verification status"),
    ),
  guildOnly: true,
  requiredPermit: "admin.config",
  async execute(interaction, services) {
    if (!interaction.guildId) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Server Only", "Verification runs per server."),
        ),
      );
      return;
    }
    const config = await readModuleConfig(
      services,
      interaction.guildId,
      ModuleName,
      VerificationConfigSchema,
      ModuleName,
    );
    const sub = interaction.options.getSubcommand();

    if (sub === "status") {
      const pending = await services.helpers.cache.sCard(
        pendingSetKey(interaction.guildId),
      );
      await interaction.reply(
        ephemeralCard(
          makeInfoCard("✅ Verification", [
            `**Status**\n${config.enabled ? "Enabled" : "Disabled"}`,
            `**Mode**\n${config.mode}`,
            `**Target**\n${config.target}`,
            `**Pending members**\n${pending}`,
            `**Verified role**\n${config.verifiedRoleId ? `<@&${config.verifiedRoleId}>` : "Not configured"}`,
            `**Timeout**\n${config.timeoutMinutes}m (${config.kickOnTimeout ? "kick" : "remove role"})`,
          ]),
        ),
      );
      return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const user = interaction.options.getUser("user", true);
    const guild =
      interaction.guild ??
      services.client.guilds.cache.get(interaction.guildId);
    if (!guild) {
      await interaction.editReply(
        ephemeralCard(
          makeErrorCard("Server Missing", "This server is unavailable."),
        ),
      );
      return;
    }
    const member = await fetchMember(guild, user.id);
    if (!member) {
      await interaction.editReply(
        ephemeralCard(
          makeErrorCard("Member Missing", "That user is not in this server."),
        ),
      );
      return;
    }
    await addPending(services, member, config);
    const sent = await sendVerification(services, member, config);
    await interaction.editReply(
      ephemeralCard(
        sent
          ? makeSuccessCard(
              "Verification Sent",
              `Sent a verification prompt to <@${member.id}>.`,
            )
          : makeErrorCard(
              "Verification Failed",
              "Could not send the verification prompt. Check configuration or member DMs.",
            ),
      ),
    );
  },
};

const verificationModule: ModuleDefinition = defineModule({
  name: ModuleName,
  displayName: "Verification",
  emoji: "✅",
  description:
    "Member verification with emoji captcha, pending/verified roles, and timeout sweep",
  version: "2.0.0",
  config: VerificationConfigSchema,
  dataLifecycle: {
    async exportUserData(services, guildId, userId) {
      const [tokens, pending] = await Promise.all([
        services.helpers.verification.listTokensForUser(guildId, userId),
        getStoredJson<PendingEntry>(services, pendingKey(guildId, userId)),
      ]);
      return { tokens, pending };
    },
    async deleteUserData(services, guildId, userId) {
      const [deleted, pending] = await Promise.all([
        services.helpers.verification.deleteTokensForUser(guildId, userId),
        getStoredJson<PendingEntry>(services, pendingKey(guildId, userId)),
      ]);
      await clearPending(services, guildId, userId);
      return { deleted: deleted + (pending ? 1 : 0) };
    },
  },
  commands: [verificationCommand],
  listeners: [
    onMemberAddListener,
    onMemberRemoveListener,
    onInteractionListener,
  ],
  tasks: [verificationSweep, verificationTokenCleanup],
  async onLoad(services) {
    services.observability.logger.info(`[${ModuleName}] Module loaded`);
    return [];
  },
  async onUnload(services) {
    services.observability.logger.info(`[${ModuleName}] Module unloaded`);
  },
});

export default verificationModule;
