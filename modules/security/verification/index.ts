import { randomInt } from "node:crypto";
import {
  type CommandDefinition,
  defineModule,
  errorMessage,
  type ListenerDefinition,
  type ModuleDefinition,
  type ModuleServices,
  mapWithConcurrency,
  type TaskDefinition,
  withKeyLock,
  withTryKeyLock,
} from "@lumi/module-kit";
import {
  type CardReply,
  cardCreateOptions,
  cardMessage,
  createActionButton,
  ephemeralCard,
  formatTimestamp,
  makeErrorCard,
  makeInfoCard,
  makeSuccessCard,
  makeWarningCard,
  row,
  settingsCard,
} from "@lumi/ui";
import {
  ActionRowBuilder,
  type ButtonInteraction,
  ButtonStyle,
  type GuildMember,
  MessageFlags,
  ModalBuilder,
  type ModalSubmitInteraction,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import { fetchMember } from "../../shared/roles.js";
import {
  getStoredJson,
  isTrusted,
  type ModuleConfigResult,
  readModuleConfig,
  securityCard,
  securityKey,
  sendSecurityLog,
  setStoredJson,
} from "../../shared/security.js";
import { getSecurityConfig } from "../../shared/security-config.js";
import { countLabel, durationLabel } from "../../shared/ui-text.js";
import { type VerificationConfig, VerificationConfigSchema } from "./config.js";
import { registerVerificationRoutes } from "./rpc.js";
import {
  clearPending,
  grantVerified,
  pendingKey,
  pendingSetKey,
} from "./state.js";
import {
  buildVerificationUrl,
  generateVerificationToken,
  hashVerificationToken,
  resolveWebBaseUrl,
} from "./token.js";

const ModuleName = "verification";
const ButtonPrefix = "lumi:verify";
const AnswerFieldId = "answer";
const MaxAttempts = 3;
const ChallengeWords = [
  "anchor",
  "basket",
  "cobalt",
  "dagger",
  "ember",
  "falcon",
  "garnet",
  "harbor",
  "jasper",
  "kettle",
  "lantern",
  "meadow",
];

interface Challenge {
  question: string;
  answer: string;
}

type DeliveryMethod = "dm" | "channel" | "none" | "unknown";

interface PendingEntry {
  userId: string;
  expiresAt: number;
  challenge: Challenge;
  attempts: number;
  delivered: DeliveryMethod;
}

export function createChallenge(): Challenge {
  if (randomInt(2) === 0) {
    const left = randomInt(11, 90);
    const right = randomInt(11, 90);
    return {
      question: `What is ${left} + ${right}?`,
      answer: String(left + right),
    };
  }
  const word = ChallengeWords[randomInt(ChallengeWords.length)] ?? "anchor";
  return {
    question: `Type **${word}** backwards.`,
    answer: [...word].reverse().join(""),
  };
}

function matchesChallenge(challenge: Challenge, supplied: string): boolean {
  return (
    supplied.trim().toLowerCase() === challenge.answer.trim().toLowerCase()
  );
}

function verificationLockKey(guildId: string, userId: string): string {
  return securityKey(ModuleName, "lock", guildId, userId);
}

function isSuspicious(member: GuildMember): boolean {
  if (!member.user.avatar) return true;
  return Date.now() - member.user.createdTimestamp < 7 * 86_400_000;
}

function readConfig(
  services: ModuleServices,
  guildId: string,
): Promise<ModuleConfigResult<VerificationConfig>> {
  return readModuleConfig(
    services,
    guildId,
    ModuleName,
    VerificationConfigSchema,
    ModuleName,
  );
}

function verifyCard(
  member: GuildMember,
  challenge: Challenge,
  timeoutMinutes: number,
  fallback: boolean,
): CardReply {
  const expiresAt = new Date(Date.now() + timeoutMinutes * 60_000);
  return {
    ...makeInfoCard(
      "Verify to join",
      [
        {
          rows: [
            { label: "Question", value: challenge.question },
            { label: "Attempts", value: String(MaxAttempts) },
            { label: "Expires", value: formatTimestamp(expiresAt, "R") },
          ],
        },
      ],
      {
        subtitle: `Press Verify, answer the question, and ${member.guild.name} opens up.`,
        breadcrumbs: [member.guild.name, "Verification"],
        thumbnailUrl: member.guild.iconURL({ size: 128 }) ?? undefined,
        footer: fallback
          ? "Direct messages are closed, so the prompt was posted here instead."
          : undefined,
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
        separatorAboveActionRows: true,
      },
    ),
    allowedMentions: { users: [member.id] },
  };
}

function verifyWebCard(
  member: GuildMember,
  verifyUrl: string,
  timeoutMinutes: number,
): CardReply {
  const expiresAt = new Date(Date.now() + timeoutMinutes * 60_000);
  return {
    ...makeInfoCard(
      "Verify in your browser",
      [
        {
          rows: [
            { label: "Expires", value: formatTimestamp(expiresAt, "R") },
            { label: "Link", value: "Single use, tied to your account" },
            { label: "Next", value: "Open the link, then return to Discord." },
          ],
        },
      ],
      {
        subtitle: `One browser step unlocks ${member.guild.name}.`,
        breadcrumbs: [member.guild.name, "Verification"],
        thumbnailUrl: member.guild.iconURL({ size: 128 }) ?? undefined,
        actionRows: [
          row(
            createActionButton({
              url: verifyUrl,
              label: "Open verification",
              emoji: "🌐",
            }),
          ),
        ],
        separatorAboveActionRows: true,
      },
    ),
    allowedMentions: { users: [member.id] },
  };
}

async function dmMemberCard(
  services: ModuleServices,
  member: GuildMember,
  card: CardReply,
): Promise<boolean> {
  return member
    .send(cardCreateOptions(card))
    .then(() => true)
    .catch((error: unknown) => {
      services.observability?.logger?.warn?.("failed to DM verification card", {
        guildId: member.guild.id,
        userId: member.id,
        error: errorMessage(error),
      });
      return false;
    });
}

async function postChannelCard(
  services: ModuleServices,
  member: GuildMember,
  config: VerificationConfig,
  card: CardReply,
): Promise<boolean> {
  const channelId =
    config.verificationChannelId ?? member.guild.systemChannelId;
  if (!channelId) return false;
  const channel =
    member.guild.channels.cache.get(channelId) ??
    (await services.client.channels.fetch(channelId).catch(() => null));
  if (!channel?.isTextBased()) return false;
  if (!("send" in channel)) return false;
  return channel
    .send(cardCreateOptions(card))
    .then(() => true)
    .catch((error: unknown) => {
      services.observability?.logger?.warn?.(
        "failed to post verification card in channel",
        {
          guildId: member.guild.id,
          userId: member.id,
          channelId,
          error: errorMessage(error),
        },
      );
      return false;
    });
}

async function createWebVerificationUrl(
  services: ModuleServices,
  member: GuildMember,
  config: VerificationConfig,
  baseUrl: string,
): Promise<string | null> {
  const token = generateVerificationToken();
  const expiresAt = new Date(Date.now() + config.timeoutMinutes * 60_000);
  try {
    await services.db.verification.createToken({
      guildId: member.guild.id,
      userId: member.id,
      tokenHash: hashVerificationToken(token),
      expiresAt,
    });
    return buildVerificationUrl(baseUrl, token);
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
}

async function sendVerification(
  services: ModuleServices,
  member: GuildMember,
  config: VerificationConfig,
  challenge: Challenge,
): Promise<DeliveryMethod> {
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
        securityCard(
          "Web verification is misconfigured",
          [
            {
              rows: [
                { label: "Member", value: `<@${member.id}>` },
                {
                  label: "Problem",
                  value:
                    "Browser verification is on, but the web address is missing or invalid.",
                },
                {
                  label: "Next",
                  value: "Set a valid address in `/lumi` under Verification.",
                },
              ],
            },
          ],
          { accent: "warning", footer: `Member ID ${member.id}` },
        ),
      );
      return "none";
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
        securityCard(
          "Verification link not created",
          [
            {
              rows: [
                { label: "Member", value: `<@${member.id}>` },
                {
                  label: "Problem",
                  value: "The one-time verification link could not be saved.",
                },
                {
                  label: "Next",
                  value:
                    "Try `/verification send` again, then check database access.",
                },
              ],
            },
          ],
          { accent: "danger", footer: `Member ID ${member.id}` },
        ),
      );
      return "none";
    }

    const delivered = await dmMemberCard(
      services,
      member,
      verifyWebCard(member, verifyUrl, config.timeoutMinutes),
    );
    return delivered ? "dm" : "none";
  }

  const card = verifyCard(member, challenge, config.timeoutMinutes, false);
  if (await dmMemberCard(services, member, card)) return "dm";
  const posted = await postChannelCard(
    services,
    member,
    config,
    verifyCard(member, challenge, config.timeoutMinutes, true),
  );
  return posted ? "channel" : "none";
}

async function addPending(
  services: ModuleServices,
  member: GuildMember,
  config: VerificationConfig,
  challenge: Challenge,
  delivered: DeliveryMethod,
): Promise<void> {
  const expiresAt = Date.now() + config.timeoutMinutes * 60_000;
  await Promise.all([
    setStoredJson(
      services,
      pendingKey(member.guild.id, member.id),
      {
        userId: member.id,
        expiresAt,
        challenge,
        attempts: 0,
        delivered,
      } satisfies PendingEntry,
      config.timeoutMinutes * 60 + 3600,
    ),
    services.db.cache.sAdd(pendingSetKey(member.guild.id), member.id),
  ]);
}

async function updatePending(
  services: ModuleServices,
  guildId: string,
  entry: PendingEntry,
): Promise<void> {
  await setStoredJson(
    services,
    pendingKey(guildId, entry.userId),
    entry,
    Math.max(60, Math.ceil((entry.expiresAt - Date.now()) / 1000) + 3600),
  );
}

const onMemberAddListener: ListenerDefinition = {
  event: "guildMemberAdd",
  async handler(member: GuildMember, services: ModuleServices) {
    if (!services.modules.isEnabled(member.guild.id, ModuleName)) return;

    const read = await readConfig(services, member.guild.id);
    if (!read.ok) return;
    const config = read.config;
    if (config.target === "suspicious" && !isSuspicious(member)) return;

    const security = await getSecurityConfig(services, member.guild.id);
    if (security && isTrusted(member, member.guild, security)) return;

    if (config.mode === "none") {
      const granted = await grantVerified(services, member, config);
      await sendSecurityLog(
        services,
        member.guild.id,
        securityCard(
          "Member verified automatically",
          [
            {
              rows: [
                { label: "Member", value: `<@${member.id}>` },
                {
                  label: "Result",
                  value: granted
                    ? "Verified role granted"
                    : "Verified role missing or too high",
                },
              ],
            },
          ],
          {
            accent: granted ? "success" : "warning",
            footer: `Member ID ${member.id}`,
          },
        ),
      );
      return;
    }

    if (config.pendingRoleId) {
      await member.roles
        .add(config.pendingRoleId, "Awaiting verification")
        .catch(() => undefined);
    }
    const challenge = createChallenge();
    const delivered = await sendVerification(
      services,
      member,
      config,
      challenge,
    );
    await addPending(services, member, config, challenge, delivered);
    if (delivered === "none") {
      await sendSecurityLog(
        services,
        member.guild.id,
        securityCard(
          "Verification prompt not delivered",
          [
            {
              rows: [
                { label: "Member", value: `<@${member.id}>` },
                {
                  label: "Problem",
                  value: "No closed DM or usable verification channel.",
                },
                {
                  label: "Effect",
                  value:
                    "The member keeps the pending role and is not kicked when the timer ends.",
                },
                {
                  label: "Next",
                  value:
                    "Set a verification channel where I can post in `/lumi`.",
                },
              ],
            },
          ],
          { accent: "warning", footer: `Member ID ${member.id}` },
        ),
      );
    }
  },
};

const onMemberRemoveListener: ListenerDefinition = {
  event: "guildMemberRemove",
  async handler(member: GuildMember, services: ModuleServices) {
    await Promise.all([
      clearPending(services, member.guild.id, member.id),
      services.db.verification
        .deleteTokensForUser(member.guild.id, member.id)
        .catch((error: unknown) => {
          services.observability?.logger?.warn?.(
            "failed to revoke verification tokens on member leave",
            {
              guildId: member.guild.id,
              userId: member.id,
              error: errorMessage(error),
            },
          );
        }),
    ]);
  },
};

async function handleVerifyButton(
  interaction: ButtonInteraction,
  guildId: string,
  userId: string,
  services: ModuleServices,
): Promise<void> {
  if (interaction.user.id !== userId) {
    await interaction.reply(
      ephemeralCard(
        makeWarningCard("Not your prompt", [
          {
            label: "Next",
            value:
              "Open the verification message sent to you and press Verify there.",
          },
        ]),
      ),
    );
    return;
  }

  if (!services.modules.isEnabled(guildId, ModuleName)) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard("Verification is off", [
          {
            label: "Next",
            value:
              "An admin turned verification off for this server. Ask them to enable it in `/lumi`.",
          },
        ]),
      ),
    );
    return;
  }

  const read = await readConfig(services, guildId);
  if (!read.ok) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard("Verification unavailable", [
          {
            label: "Why",
            value: "I could not read this server's verification settings.",
          },
          {
            label: "Next",
            value: "Try again in a moment, then ask an admin to check `/lumi`.",
          },
        ]),
      ),
    );
    return;
  }
  if (read.config.mode !== "emoji") {
    await interaction.reply(
      ephemeralCard(
        makeWarningCard("This prompt is out of date", [
          {
            label: "Why",
            value: "Staff switched this server to browser verification.",
          },
          {
            label: "Next",
            value: "Ask a staff member to send you a new prompt.",
          },
        ]),
      ),
    );
    return;
  }

  const pending = await getStoredJson<PendingEntry>(
    services,
    pendingKey(guildId, userId),
  );
  if (!pending?.challenge || pending.expiresAt <= Date.now()) {
    if (pending) await clearPending(services, guildId, userId);
    await interaction.reply(
      ephemeralCard(
        makeInfoCard("Prompt expired", [
          {
            label: "Next",
            value: "Ask a staff member to send a new verification prompt.",
          },
        ]),
      ),
    );
    return;
  }

  const modal = new ModalBuilder()
    .setCustomId(`${ButtonPrefix}:answer:${guildId}:${userId}`)
    .setTitle("Server Verification")
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId(AnswerFieldId)
          .setLabel(pending.challenge.question.slice(0, 45))
          .setStyle(TextInputStyle.Short)
          .setMinLength(1)
          .setMaxLength(16)
          .setRequired(true),
      ),
    );
  await interaction.showModal(modal);
}

async function handleVerifyModal(
  interaction: ModalSubmitInteraction,
  guildId: string,
  userId: string,
  services: ModuleServices,
): Promise<void> {
  if (interaction.user.id !== userId) {
    await interaction.reply(
      ephemeralCard(
        makeWarningCard("Not your prompt", [
          {
            label: "Next",
            value:
              "Open the verification message sent to you and press Verify there.",
          },
        ]),
      ),
    );
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  if (!services.modules.isEnabled(guildId, ModuleName)) {
    await interaction.editReply(
      cardMessage(
        makeErrorCard("Verification is off", [
          {
            label: "Next",
            value:
              "An admin turned verification off for this server. Ask them to enable it in `/lumi`.",
          },
        ]),
      ),
    );
    return;
  }

  const read = await readConfig(services, guildId);
  if (!read.ok) {
    await interaction.editReply(
      cardMessage(
        makeErrorCard("Verification unavailable", [
          {
            label: "Why",
            value: "I could not read this server's verification settings.",
          },
          {
            label: "Next",
            value: "Try again in a moment, then ask an admin to check `/lumi`.",
          },
        ]),
      ),
    );
    return;
  }
  const config = read.config;

  let acquired = false;
  const outcome = await withKeyLock(
    services,
    verificationLockKey(guildId, userId),
    async () => {
      acquired = true;
      const pending = await getStoredJson<PendingEntry>(
        services,
        pendingKey(guildId, userId),
      );
      if (!pending?.challenge || pending.expiresAt <= Date.now()) {
        if (pending) await clearPending(services, guildId, userId);
        return makeInfoCard("Prompt expired", [
          {
            label: "Next",
            value: "Ask a staff member to send a new verification prompt.",
          },
        ]);
      }

      if (pending.attempts >= MaxAttempts) {
        await clearPending(services, guildId, userId);
        return makeErrorCard("Prompt closed", [
          { label: "Attempts", value: `${MaxAttempts} of ${MaxAttempts} used` },
          {
            label: "Next",
            value: "Ask a staff member to send a new verification prompt.",
          },
        ]);
      }

      const supplied = interaction.fields.getTextInputValue(AnswerFieldId);
      if (!matchesChallenge(pending.challenge, supplied)) {
        const attempts = pending.attempts + 1;
        const remaining = MaxAttempts - attempts;
        if (remaining <= 0) {
          await clearPending(services, guildId, userId);
          return makeWarningCard("Prompt closed", [
            {
              label: "Attempts",
              value: `${attempts} of ${MaxAttempts} used`,
            },
            {
              label: "Next",
              value: "Ask a staff member to send a new verification prompt.",
            },
          ]);
        }
        await updatePending(services, guildId, { ...pending, attempts });
        return makeWarningCard("That answer did not match", [
          {
            label: "Attempts left",
            value: `${remaining} of ${MaxAttempts}`,
          },
          {
            label: "Next",
            value: "Press Verify again and re-read the question.",
          },
        ]);
      }

      const guild =
        interaction.guild ??
        services.client.guilds.cache.get(guildId) ??
        (await services.client.guilds.fetch(guildId).catch(() => null));
      if (!guild) {
        return makeErrorCard("Server unavailable", [
          {
            label: "Next",
            value: "Try again in a moment. If it keeps failing, contact staff.",
          },
        ]);
      }

      const member = await fetchMember(guild, userId);
      if (!member) {
        return makeErrorCard("You are not in this server", [
          {
            label: "Next",
            value: "Join the server again, then verify.",
          },
        ]);
      }

      const granted = await grantVerified(services, member, config);
      if (!granted) {
        return makeErrorCard("The verified role is not ready", [
          {
            label: "Why",
            value:
              "The verified role is missing or sits above my highest role.",
          },
          {
            label: "Next",
            value: "Ask an admin to fix the verified role in `/lumi`.",
          },
        ]);
      }

      await clearPending(services, guildId, userId);
      services.observability?.logger?.info?.("member verified", {
        guildId,
        userId,
      });
      return makeSuccessCard("You are verified", [
        { label: "Server", value: guild.name },
        ...(config.verifiedRoleId
          ? [{ label: "Role", value: `<@&${config.verifiedRoleId}>` }]
          : []),
      ]);
    },
    { lockTtlMs: 10_000, deadlineMs: 2_000 },
  ).catch((error) => {
    if (acquired) throw error;
    return null;
  });

  if (!outcome) {
    await interaction.editReply(
      cardMessage(
        makeWarningCard("One check at a time", [
          {
            label: "Next",
            value: "Wait a few seconds and submit the answer again.",
          },
        ]),
      ),
    );
    return;
  }

  await interaction.editReply(cardMessage(outcome));
}

const onInteractionListener: ListenerDefinition = {
  event: "interactionCreate",
  async handler(
    interaction: ButtonInteraction | ModalSubmitInteraction,
    services: ModuleServices,
  ) {
    if (interaction.isButton()) {
      if (!interaction.customId.startsWith(`${ButtonPrefix}:`)) return;
      const parts = interaction.customId.split(":");
      if (parts.length !== 4) return;
      const [, , guildId, userId] = parts;
      if (!guildId || !userId) return;
      if (interaction.guildId && guildId !== interaction.guildId) return;
      await handleVerifyButton(interaction, guildId, userId, services);
      return;
    }
    if (interaction.isModalSubmit()) {
      if (!interaction.customId.startsWith(`${ButtonPrefix}:answer:`)) return;
      const parts = interaction.customId.split(":");
      if (parts.length !== 5) return;
      const [, , , guildId, userId] = parts;
      if (!guildId || !userId) return;
      if (interaction.guildId && guildId !== interaction.guildId) return;
      await handleVerifyModal(interaction, guildId, userId, services);
    }
  },
};

const verificationSweep: TaskDefinition = {
  name: "verification-sweep",
  cron: "*/1 * * * *",
  async handler(services) {
    await mapWithConcurrency(
      [...services.client.guilds.cache.values()],
      5,
      async (guild) => {
        try {
          const members = await services.db.cache.sMembers(
            pendingSetKey(guild.id),
          );
          if (members.length === 0) return;

          const read = services.modules.isEnabled(guild.id, ModuleName)
            ? await readConfig(services, guild.id)
            : null;
          const config = read?.ok ? read.config : null;

        await mapWithConcurrency(members, 5, async (userId) => {
          await withTryKeyLock(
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

              if (!config) {
                await clearPending(services, guild.id, userId);
                return;
              }

              const member = await fetchMember(guild, userId);
              if (!member) {
                await clearPending(services, guild.id, userId);
                return;
              }

              const deliverable =
                pending.delivered === "dm" || pending.delivered === "channel";
              if (!deliverable) {
                if (config.pendingRoleId) {
                  await member.roles
                    .remove(
                      config.pendingRoleId,
                      "Verification prompt undelivered",
                    )
                    .catch(() => undefined);
                }
                await clearPending(services, guild.id, userId);
                await sendSecurityLog(
                  services,
                  guild.id,
                  securityCard(
                    "Verification prompt undelivered",
                    [
                      {
                        rows: [
                          { label: "Member", value: `<@${userId}>` },
                          {
                            label: "Action",
                            value: "Pending role removed, member not kicked",
                          },
                        ],
                      },
                    ],
                    { accent: "muted", footer: `Member ID ${userId}` },
                  ),
                );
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
                securityCard(
                  "Verification timed out",
                  [
                    {
                      rows: [
                        { label: "Member", value: `<@${userId}>` },
                        {
                          label: "Action",
                          value: config.kickOnTimeout
                            ? "Kicked"
                            : "Pending role removed",
                        },
                      ],
                    },
                  ],
                  { accent: "warning", footer: `Member ID ${userId}` },
                ),
              );
            },
          );
        });
      } catch (error) {
        services.observability?.logger?.warn?.(
          "verification sweep failed for guild",
          { guildId: guild.id, error: errorMessage(error) },
        );
      }
      },
    );
  },
};

const verificationTokenCleanup: TaskDefinition = {
  name: "verification-token-cleanup",
  cron: "0 * * * *",
  async handler(services) {
    try {
      const count = await services.db.verification.deleteExpiredTokens(
        new Date(),
      );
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
          makeErrorCard("Server only", [
            { label: "Why", value: "Verification runs per server." },
            {
              label: "Next",
              value: "Run `/verification status` inside a server.",
            },
          ]),
        ),
      );
      return;
    }

    const read = await readConfig(services, interaction.guildId);
    if (!read.ok) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Verification unavailable", [
            {
              label: "Why",
              value: "I could not read this server's verification settings.",
            },
            { label: "Next", value: "Try again, then check `/lumi`." },
          ]),
        ),
      );
      return;
    }
    const config = read.config;
    const sub = interaction.options.getSubcommand();

    if (sub === "status") {
      const pending = await services.db.cache.sCard(
        pendingSetKey(interaction.guildId),
      );
      const enabled = services.modules.isEnabled(
        interaction.guildId,
        ModuleName,
      );
      const modeLabel =
        config.mode === "emoji"
          ? "One question, answered here"
          : config.mode === "web"
            ? "One-time browser link"
            : "No challenge, role granted on join";
      const deliverable = config.verifiedRoleId
        ? `<@&${config.verifiedRoleId}>`
        : "Missing · nobody can finish verification";

      await interaction.reply(
        ephemeralCard(
          settingsCard(
            "Verification",
            "How new members prove they are human · settings in `/lumi`",
            [
              {
                label: "Setup",
                rows: [
                  { label: "Mode", value: modeLabel },
                  { label: "Verified role", value: deliverable },
                  {
                    label: "Pending role",
                    value: config.pendingRoleId
                      ? `<@&${config.pendingRoleId}>`
                      : "None · members keep their current roles",
                  },
                  {
                    label: "Prompt channel",
                    value: config.verificationChannelId
                      ? `<#${config.verificationChannelId}>`
                      : "Server system channel",
                  },
                ],
              },
              {
                label: "Timing",
                rows: [
                  {
                    label: "Expires after",
                    value: durationLabel(config.timeoutMinutes),
                  },
                  {
                    label: "On timeout",
                    value: config.kickOnTimeout
                      ? "Kick the member"
                      : "Remove the pending role",
                  },
                  {
                    label: "Who verifies",
                    value:
                      config.target === "everyone"
                        ? "Every new member"
                        : "Accounts without an avatar or younger than 7 days",
                  },
                  {
                    label: "Waiting now",
                    value: countLabel(pending, "member"),
                  },
                ],
              },
            ],
            [],
            {
              statusBadge: {
                status: enabled ? "online" : "paused",
                label: enabled ? "Active" : "Off",
              },
              thumbnailUrl:
                interaction.guild?.iconURL({ size: 256 }) ?? undefined,
              footer: config.verifiedRoleId
                ? undefined
                : "Set a verified role before the next member joins.",
            },
          ),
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
        cardMessage(
          makeErrorCard("Server unavailable", [
            {
              label: "Next",
              value: "Try again in a moment.",
            },
          ]),
        ),
      );
      return;
    }

    const member = await fetchMember(guild, user.id);
    if (!member) {
      await interaction.editReply(
        cardMessage(
          makeErrorCard("Not in this server", [
            {
              label: "Next",
              value: "Ask them to join first, then send the prompt again.",
            },
          ]),
        ),
      );
      return;
    }

    if (config.mode === "none") {
      const granted = await grantVerified(services, member, config);
      await interaction.editReply(
        cardMessage(
          granted
            ? makeSuccessCard("Member verified", [
                { label: "Member", value: `<@${member.id}>` },
                ...(config.verifiedRoleId
                  ? [{ label: "Role", value: `<@&${config.verifiedRoleId}>` }]
                  : []),
              ])
            : makeErrorCard("The verified role is not ready", [
                {
                  label: "Why",
                  value:
                    "The verified role is missing or sits above my highest role.",
                },
                {
                  label: "Next",
                  value: "Fix the verified role in `/lumi`, then try again.",
                },
              ]),
        ),
      );
      return;
    }

    const challenge = createChallenge();
    const delivered = await sendVerification(
      services,
      member,
      config,
      challenge,
    );
    if (delivered === "none") {
      const fallbackChannel =
        config.verificationChannelId ?? guild.systemChannelId;
      await interaction.editReply(
        cardMessage(
          makeErrorCard("Could not deliver the prompt", [
            {
              label: "Why",
              value: fallbackChannel
                ? "Their direct messages are closed and I cannot post in the prompt channel."
                : "Their direct messages are closed and no prompt channel is set.",
            },
            {
              label: "Next",
              value:
                "Give me permission to post in the verification channel in `/lumi`.",
            },
          ]),
        ),
      );
      return;
    }
    await addPending(services, member, config, challenge, delivered);
    await interaction.editReply(
      cardMessage(
        makeSuccessCard("Verification sent", [
          { label: "Member", value: `<@${member.id}>` },
          {
            label: "Delivered by",
            value:
              delivered === "dm"
                ? "Direct message"
                : `<#${config.verificationChannelId ?? guild.systemChannelId}>`,
          },
          {
            label: "Expires",
            value: formatTimestamp(
              new Date(Date.now() + config.timeoutMinutes * 60_000),
              "R",
            ),
          },
        ]),
      ),
    );
  },
};

const verificationModule: ModuleDefinition = defineModule({
  name: ModuleName,
  displayName: "Verification",
  emoji: "✅",
  description:
    "Member verification with a typed challenge, pending/verified roles, DM-or-channel delivery, and timeout sweep",
  version: "2.0.0",
  config: VerificationConfigSchema,
  dataLifecycle: {
    async exportUserData(services, guildId, userId) {
      const [tokens, pending] = await Promise.all([
        services.db.verification.listTokensForUser(guildId, userId),
        getStoredJson<PendingEntry>(services, pendingKey(guildId, userId)),
      ]);
      return { tokens, pending };
    },
    async deleteUserData(services, guildId, userId) {
      const [deleted, pending] = await Promise.all([
        services.db.verification.deleteTokensForUser(guildId, userId),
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
  permitNodes: ["admin.config"],
  tasks: [verificationSweep, verificationTokenCleanup],
  async onLoad(services) {
    services.modlog?.registerCaseType({
      name: "verification",
      defaultTitle: "Verification failure",
      emoji: "🛡️",
    });
    services.observability.logger.info(`[${ModuleName}] Module loaded`);
    return registerVerificationRoutes(services);
  },
  async onUnload(services) {
    services.observability.logger.info(`[${ModuleName}] Module unloaded`);
  },
});

export default verificationModule;
