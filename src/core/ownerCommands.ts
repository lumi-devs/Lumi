import type { DatabaseServices } from "@lumi/db";
import { errorMessage, isSnowflake } from "@lumi/module-kit";
import { isBotOwner } from "@lumi/permits";
import * as ui from "@lumi/ui";
import type { PrismaClient } from "@prisma/client";
import type {
  ButtonInteraction,
  ChatInputCommandInteraction,
  Client,
} from "discord.js";
import { MessageFlags, SlashCommandBuilder } from "discord.js";
import {
  clearGuildBlacklisted,
  clearUserBlacklisted,
  setGuildBlacklisted,
  setUserBlacklisted,
} from "./blacklist.js";
import type { ConfigService, GuildSettings } from "./ConfigService.js";
import type { DataLifecycleService } from "./dataLifecycle.js";
import type { ErrorStore } from "./errorStore.js";
import type { BuiltinCommandDefinition } from "./modules.js";
import { getOwnerPolicy, setOwnerPolicy } from "./ownerPolicy.js";

export interface OwnerCommandOptions {
  client: Client;
  prisma: PrismaClient;
  cache: DatabaseServices["cache"];
  configService: ConfigService;
  dataLifecycle: DataLifecycleService;
  errorStore: ErrorStore;
  reloadModule?: (name: string) => Promise<void>;
  listModules?: () => string[];
}

function formatErrorTimestamp(iso: string, style: "R" | "F" = "R"): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  return `<t:${Math.floor(ms / 1000)}:${style}>`;
}

function readGuildIdOption(
  interaction: ChatInputCommandInteraction,
): string | null {
  const guildId = interaction.options.getString("guild_id", true).trim();
  return isSnowflake(guildId) ? guildId : null;
}

async function replyJson(
  interaction: ChatInputCommandInteraction,
  filename: string,
  data: unknown,
): Promise<void> {
  const payload = {
    files: [
      {
        attachment: Buffer.from(JSON.stringify(data, null, 2)),
        name: filename,
      },
    ],
  };
  const card = ui.makeInfoCard("Export ready", `Attached \`${filename}\`.`);
  if (interaction.deferred) {
    await interaction.editReply({
      ...ui.cardMessage(card),
      ...payload,
    });
    return;
  }
  await interaction.reply({
    ...ui.ephemeralCard(card),
    ...payload,
  });
}

type UserDataResult = Awaited<
  ReturnType<DataLifecycleService["deleteUserData"]>
>;

function userDataCard(userId: string, result: UserDataResult): ui.CardReply {
  const rows: ui.CardRow[] = [
    { label: "Deleted rows", value: String(result.deleted) },
    { label: "Anonymised rows", value: String(result.anonymised) },
    {
      label: "Modules reporting",
      value: String(Object.keys(result.modules).length),
    },
  ];
  if (result.failures.length === 0) {
    return ui.makeSuccessCard("User data deleted", [{ rows }], {
      subtitle: `All stored data for <@${userId}> was removed or anonymised.`,
    });
  }
  return ui.makeWarningCard(
    "User data partly deleted",
    [
      { rows },
      {
        label: "Failures",
        rows: [
          `${result.failures.length} of ${Object.keys(result.modules).length} modules reported an error.`,
          ...result.failures
            .slice(0, 3)
            .map((failure) => `${failure.module}: ${failure.error}`),
        ],
      },
    ],
    {
      subtitle: `Some data for <@${userId}> could not be removed.`,
      footer:
        "Retry the command; the trace in the error log names each module.",
    },
  );
}

export function createOwnerCommands(
  options: OwnerCommandOptions,
): BuiltinCommandDefinition[] {
  const { client, prisma, cache, configService, dataLifecycle, errorStore } =
    options;

  return [
    {
      ownerOnly: true,
      prefixOnly: true,
      data: new SlashCommandBuilder()
        .setName("owner")
        .setDescription("Bot owner operations")
        .addSubcommand((command) =>
          command
            .setName("privacy_export")
            .setDescription("Export a user's stored data")
            .addUserOption((option) =>
              option
                .setName("user")
                .setDescription("User to export")
                .setRequired(true),
            )
            .addStringOption((option) =>
              option
                .setName("guild_id")
                .setDescription("Guild ID for guild-scoped data")
                .setRequired(true),
            ),
        )
        .addSubcommand((command) =>
          command
            .setName("privacy_delete")
            .setDescription("Delete or anonymise a user's stored data")
            .addUserOption((option) =>
              option
                .setName("user")
                .setDescription("User to delete")
                .setRequired(true),
            )
            .addStringOption((option) =>
              option
                .setName("guild_id")
                .setDescription("Guild ID for guild-scoped data")
                .setRequired(true),
            )
            .addBooleanOption((option) =>
              option
                .setName("confirm")
                .setDescription("Skip the confirmation prompt")
                .setRequired(false),
            ),
        )
        .addSubcommand((command) =>
          command
            .setName("servers_list")
            .setDescription("List servers the bot is in"),
        )
        .addSubcommand((command) =>
          command
            .setName("servers_leave")
            .setDescription("Make the bot leave a server")
            .addStringOption((option) =>
              option
                .setName("guild_id")
                .setDescription("Guild ID to leave")
                .setRequired(true),
            )
            .addBooleanOption((option) =>
              option
                .setName("confirm")
                .setDescription("Skip the confirmation prompt")
                .setRequired(false),
            ),
        )
        .addSubcommand((command) =>
          command
            .setName("blacklist_guild_add")
            .setDescription("Block a guild")
            .addStringOption((option) =>
              option
                .setName("guild_id")
                .setDescription("Guild ID")
                .setRequired(true),
            )
            .addStringOption((option) =>
              option.setName("reason").setDescription("Reason"),
            ),
        )
        .addSubcommand((command) =>
          command
            .setName("blacklist_guild_remove")
            .setDescription("Unblock a guild")
            .addStringOption((option) =>
              option
                .setName("guild_id")
                .setDescription("Guild ID")
                .setRequired(true),
            ),
        )
        .addSubcommand((command) =>
          command
            .setName("blacklist_guild_list")
            .setDescription("List blocked guilds"),
        )
        .addSubcommand((command) =>
          command
            .setName("blacklist_user_add")
            .setDescription("Block a user")
            .addUserOption((option) =>
              option.setName("user").setDescription("User").setRequired(true),
            )
            .addStringOption((option) =>
              option.setName("reason").setDescription("Reason"),
            ),
        )
        .addSubcommand((command) =>
          command
            .setName("blacklist_user_remove")
            .setDescription("Unblock a user")
            .addUserOption((option) =>
              option.setName("user").setDescription("User").setRequired(true),
            ),
        )
        .addSubcommand((command) =>
          command
            .setName("blacklist_user_list")
            .setDescription("List blocked users"),
        )
        .addSubcommand((command) =>
          command
            .setName("config_export")
            .setDescription("Export a guild's configuration")
            .addStringOption((option) =>
              option
                .setName("guild_id")
                .setDescription("Guild ID")
                .setRequired(true),
            ),
        )
        .addSubcommand((command) =>
          command
            .setName("config_import")
            .setDescription("Import a guild configuration")
            .addStringOption((option) =>
              option
                .setName("guild_id")
                .setDescription("Guild ID")
                .setRequired(true),
            )
            .addAttachmentOption((option) =>
              option
                .setName("file")
                .setDescription("Configuration JSON")
                .setRequired(true),
            )
            .addBooleanOption((option) =>
              option
                .setName("confirm")
                .setDescription("Confirm replacing the current configuration")
                .setRequired(true),
            ),
        )
        .addSubcommand((command) =>
          command
            .setName("errors_list")
            .setDescription("List recent recorded errors")
            .addIntegerOption((option) =>
              option
                .setName("limit")
                .setDescription("Number of records (1-20)")
                .setMinValue(1)
                .setMaxValue(20),
            ),
        )
        .addSubcommand((command) =>
          command
            .setName("reload")
            .setDescription(
              "Hot-reload an add-on or module from disk without restarting",
            )
            .addStringOption((option) => {
              const examples = options.listModules?.().slice(0, 2) ?? [];
              const desc =
                examples.length > 0
                  ? `Module name (e.g. ${examples.join(", ")})`
                  : "Module name";
              return option
                .setName("module")
                .setDescription(desc)
                .setRequired(true)
                .setAutocomplete(true);
            }),
        )
        .addSubcommand((command) =>
          command
            .setName("errors_trace")
            .setDescription("Show a recorded error trace")
            .addStringOption((option) =>
              option.setName("id").setDescription("Trace ID").setRequired(true),
            ),
        )
        .addSubcommand((command) =>
          command
            .setName("policy")
            .setDescription("View or update global prefix and branding policies")
            .addBooleanOption((option) =>
              option
                .setName("allow_custom_prefix")
                .setDescription("Allow servers to set custom prefixes")
                .setRequired(false),
            )
            .addBooleanOption((option) =>
              option
                .setName("allow_server_branding")
                .setDescription("Allow servers to customize bot avatar, banner, and bio")
                .setRequired(false),
            ),
        ),
      async autocomplete(interaction): Promise<void> {
        const focused = interaction.options.getFocused().toLowerCase();
        const modules = options.listModules ? options.listModules() : [];
        const filtered = modules
          .filter((m) => m.toLowerCase().includes(focused))
          .slice(0, 25);
        await interaction.respond(filtered.map((m) => ({ name: m, value: m })));
      },
      async execute(interaction): Promise<void> {
        const subcommand = interaction.options.getSubcommand();
        const reply = (title: string, body: string) =>
          interaction.deferred
            ? interaction.editReply(ui.cardMessage(ui.makeInfoCard(title, body)))
            : interaction.reply(ui.ephemeralCard(ui.makeInfoCard(title, body)));
        const fail = (body: string) =>
          interaction.deferred
            ? interaction.editReply(
                ui.cardMessage(ui.makeErrorCard("Owner action failed", body)),
              )
            : interaction.reply(
                ui.ephemeralCard(ui.makeErrorCard("Owner action failed", body)),
              );
        const invalidGuildId = () =>
          fail("Enter a valid Discord server ID (17-20 digits).");

        switch (subcommand) {
          case "privacy_export": {
            const user = interaction.options.getUser("user", true);
            const guildId = readGuildIdOption(interaction);
            if (!guildId) {
              await invalidGuildId();
              return;
            }
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });
            await replyJson(
              interaction,
              `user-data-${user.id}-${guildId}.json`,
              await dataLifecycle.exportUserData(guildId, user.id),
            );
            return;
          }
          case "privacy_delete": {
            const user = interaction.options.getUser("user", true);
            const guildId = readGuildIdOption(interaction);
            if (!guildId) {
              await invalidGuildId();
              return;
            }
            if (interaction.options.getBoolean("confirm") !== true) {
              await interaction.reply(
                ui.ephemeralCard(
                  ui.confirmCard(
                    "Delete user data",
                    [
                      `This removes every row **${user.tag}** stored in this server and anonymises the rest.`,
                      "Deleted data cannot be restored.",
                    ],
                    {
                      confirmId: `owner:confirm:privacy_delete:${guildId}:${user.id}`,
                      cancelId: "owner:cancel",
                      danger: true,
                      confirmLabel: "Delete data",
                      cancelLabel: "Cancel",
                    },
                  ),
                ),
              );
              return;
            }
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });
            const result = await dataLifecycle.deleteUserData(guildId, user.id);
            await interaction.editReply(
              ui.cardMessage(userDataCard(user.id, result)),
            );
            return;
          }
          case "servers_list": {
            const guilds = [...client.guilds.cache.values()]
              .sort((left, right) => right.memberCount - left.memberCount)
              .slice(0, 30)
              .map(
                (guild) =>
                  `**${guild.name}**: ${guild.memberCount.toLocaleString("en-US")} members · \`${guild.id}\``,
              );
            await reply(
              "Servers",
              ui.fitLines(guilds) || "The bot is not in any servers.",
            );
            return;
          }
          case "servers_leave": {
            const guildId = readGuildIdOption(interaction);
            if (!guildId) {
              await invalidGuildId();
              return;
            }
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });
            const guild =
              client.guilds.cache.get(guildId) ??
              (await client.guilds.fetch(guildId).catch(() => null));
            if (!guild) {
              await fail(
                "The bot is not in that server. Check the ID with `servers_list`.",
              );
              return;
            }
            if (interaction.options.getBoolean("confirm") !== true) {
              await interaction.editReply(
                ui.cardMessage(
                  ui.confirmCard(
                    "Leave server",
                    [
                      `The bot leaves **${guild.name}** and stops answering commands there.`,
                      "Stored data for that server stays until you delete it.",
                    ],
                    {
                      confirmId: `owner:confirm:servers_leave:${guild.id}`,
                      cancelId: "owner:cancel",
                      danger: true,
                      confirmLabel: "Leave server",
                      cancelLabel: "Cancel",
                    },
                  ),
                ),
              );
              return;
            }
            await guild.leave();
            await reply("Server left", `Left **${guild.name}**.`);
            return;
          }
          case "blacklist_guild_add": {
            const guildId = readGuildIdOption(interaction);
            if (!guildId) {
              await invalidGuildId();
              return;
            }
            const reason = interaction.options.getString("reason");
            await setGuildBlacklisted(prisma, cache, guildId, reason);
            await reply(
              "Guild blocked",
              `\`${guildId}\` can no longer use the bot.`,
            );
            return;
          }
          case "blacklist_guild_remove": {
            const guildId = readGuildIdOption(interaction);
            if (!guildId) {
              await invalidGuildId();
              return;
            }
            await clearGuildBlacklisted(prisma, cache, guildId);
            await reply(
              "Guild unblocked",
              `\`${guildId}\` can use the bot again.`,
            );
            return;
          }
          case "blacklist_guild_list": {
            const rows = await prisma.guildBlacklist.findMany({
              orderBy: { createdAt: "desc" },
              take: 50,
            });
            await reply(
              "Blocked guilds",
              ui.fitLines(
                rows.map(
                  (row) =>
                    `\`${row.guildId}\`: ${row.reason ?? "No reason given"}`,
                ),
              ) || "No blocked guilds.",
            );
            return;
          }
          case "blacklist_user_add": {
            const user = interaction.options.getUser("user", true);
            const reason = interaction.options.getString("reason");
            await setUserBlacklisted(prisma, cache, user.id, reason);
            await reply(
              "User blocked",
              `${user.tag} can no longer use the bot.`,
            );
            return;
          }
          case "blacklist_user_remove": {
            const user = interaction.options.getUser("user", true);
            await clearUserBlacklisted(prisma, cache, user.id);
            await reply("User unblocked", `${user.tag} can use the bot again.`);
            return;
          }
          case "blacklist_user_list": {
            const rows = await prisma.userBlacklist.findMany({
              orderBy: { createdAt: "desc" },
              take: 50,
            });
            await reply(
              "Blocked users",
              ui.fitLines(
                rows.map(
                  (row) =>
                    `\`${row.userId}\`: ${row.reason ?? "No reason given"}`,
                ),
              ) || "No blocked users.",
            );
            return;
          }
          case "config_export": {
            const guildId = readGuildIdOption(interaction);
            if (!guildId) {
              await invalidGuildId();
              return;
            }
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });
            await replyJson(
              interaction,
              `guild-config-${guildId}.json`,
              await configService.getAll(guildId),
            );
            return;
          }
          case "config_import": {
            const guildId = readGuildIdOption(interaction);
            if (!guildId) {
              await invalidGuildId();
              return;
            }
            if (!interaction.options.getBoolean("confirm", true)) {
              await fail(
                "Nothing was imported. Importing replaces every setting in that server; run the command again with confirm set to true.",
              );
              return;
            }
            const attachment = interaction.options.getAttachment("file", true);
            if (attachment.size > 1_000_000) {
              await fail(
                "That file is larger than 1 MB. Split it or export a smaller configuration.",
              );
              return;
            }
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });
            try {
              const response = await fetch(attachment.url, {
                signal: AbortSignal.timeout(10_000),
              });
              if (!response.ok) {
                await fail(
                  `The attachment could not be downloaded (HTTP ${response.status}). Re-upload the file and try again.`,
                );
                return;
              }
              const parsed = (await response.json()) as unknown;
              if (
                !parsed ||
                typeof parsed !== "object" ||
                Array.isArray(parsed)
              ) {
                await fail(
                  "That file is not a JSON object. Export the configuration again and import that file.",
                );
                return;
              }
              await configService.replaceAll(guildId, parsed as GuildSettings);
              await reply(
                "Configuration imported",
                `Every setting in \`${guildId}\` was replaced.`,
              );
            } catch (error) {
              await fail(
                `The configuration was not imported: ${errorMessage(error)}`,
              );
            }
            return;
          }
          case "errors_list": {
            const rows = await errorStore.recent(
              interaction.options.getInteger("limit") ?? 10,
            );
            await reply(
              "Recent errors",
              ui.fitLines(
                rows.map(
                  (row) =>
                    `**${row.source}**: ${row.message}\n-# ${formatErrorTimestamp(row.at, "R")} · trace ${row.id}`,
                ),
              ) || "No recorded errors.",
            );
            return;
          }
          case "errors_trace": {
            const row = await errorStore.get(
              interaction.options.getString("id", true),
            );
            if (!row) {
              await fail(
                "No error exists with that ID. List recent errors to copy a current one.",
              );
              return;
            }
            await reply(
              "Error trace",
              ui.fitLines([
                `**Source**: ${row.source}`,
                `**At**: ${formatErrorTimestamp(row.at, "F")}`,
                `**Guild**: ${row.guildId ?? "Direct message"}`,
                `**User**: ${row.userId ?? "Unknown"}`,
                `**Command**: ${row.command ?? "Unknown"}`,
                "```",
                row.stack ?? row.message,
                "```",
              ]),
            );
            return;
          }
          case "reload": {
            if (!options.reloadModule) {
              await fail(
                "This process cannot reload modules. Restart the bot to pick up the change.",
              );
              return;
            }
            const name = interaction.options
              .getString("module", true)
              .trim()
              .toLowerCase();
            const startedAt = Date.now();
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });
            try {
              await options.reloadModule(name);
              const elapsed = Date.now() - startedAt;
              await interaction.editReply(
                ui.cardMessage(
                  ui.makeSuccessCard(
                    "Module reloaded",
                    `${name} stopped and started again in ${elapsed} ms. Commands and listeners are live.`,
                  ),
                ),
              );
            } catch (error) {
              await interaction.editReply(
                ui.cardMessage(
                  ui.makeErrorCard("Reload failed", [
                    `${name} could not be reloaded: ${errorMessage(error)}`,
                    "**Next:** fix the module and reload it again, or restart the bot if it stopped responding.",
                  ]),
                ),
              );
            }
            return;
          }
          case "policy": {
            const allowCustomPrefix = interaction.options.getBoolean(
              "allow_custom_prefix",
            );
            const allowServerBranding = interaction.options.getBoolean(
              "allow_server_branding",
            );
            const dbPolicyStore = {
              cache: options.cache,
              moduleData: options.prisma
                ? ({
                    get: async (
                      guildId: string | null,
                      moduleName: string,
                      targetId: string,
                      key: string,
                    ) => {
                      const row = await options.prisma.moduleData.findFirst({
                        where: {
                          scope: "global",
                          guildId,
                          moduleName,
                          targetId,
                          key,
                        },
                      });
                      return row?.value ?? null;
                    },
                    set: async (
                      guildId: string | null,
                      moduleName: string,
                      targetId: string,
                      key: string,
                      value: unknown,
                    ) => {
                      const existing = await options.prisma.moduleData.findFirst({
                        where: {
                          scope: "global",
                          guildId,
                          moduleName,
                          targetId,
                          key,
                        },
                      });
                      if (existing) {
                        return options.prisma.moduleData.update({
                          where: { id: existing.id },
                          data: { value: value as never },
                        });
                      }
                      return options.prisma.moduleData.create({
                        data: {
                          scope: "global",
                          guildId,
                          moduleName,
                          targetId,
                          key,
                          value: value as never,
                        },
                      });
                    },
                  } as never)
                : (undefined as never),
            };
            const policy =
              allowCustomPrefix !== null || allowServerBranding !== null
                ? await setOwnerPolicy(dbPolicyStore, {
                    ...(allowCustomPrefix !== null ? { allowCustomPrefix } : {}),
                    ...(allowServerBranding !== null
                      ? { allowServerBranding }
                      : {}),
                  })
                : await getOwnerPolicy(dbPolicyStore);
            await reply(
              "Owner policy",
              [
                `Custom prefixes: **${policy.allowCustomPrefix ? "Allowed" : "Disabled"}**`,
                `Server branding: **${policy.allowServerBranding ? "Allowed" : "Disabled"}**`,
              ].join("\n"),
            );
            return;
          }
          default:
            await fail("That owner subcommand is not implemented.");
        }
      },
    },
  ];
}

export interface OwnerComponentOptions {
  readonly client: Client;
  readonly dataLifecycle: DataLifecycleService;
}

export async function handleOwnerComponent(
  interaction: ButtonInteraction,
  options: OwnerComponentOptions,
): Promise<boolean> {
  const id = interaction.customId;
  if (!id.startsWith("owner:")) return false;

  if (!isBotOwner(interaction.user.id)) {
    await interaction
      .reply(
        ui.ephemeralCard(
          ui.makeErrorCard(
            "Bot owners only",
            "Only bot owners can confirm this action.",
          ),
        ),
      )
      .catch(() => undefined);
    return true;
  }

  const [, action, subcommand, first, second] = id.split(":");

  if (action === "cancel") {
    await interaction
      .update(ui.makeInfoCard("Cancelled", "Nothing was changed."))
      .catch(() => undefined);
    return true;
  }

  if (action !== "confirm") return false;

  if (subcommand === "privacy_delete") {
    if (!first || !second || !isSnowflake(first) || !isSnowflake(second)) {
      return false;
    }
    await interaction.deferUpdate();
    const result = await options.dataLifecycle.deleteUserData(first, second);
    await interaction.editReply(userDataCard(second, result));
    return true;
  }

  if (subcommand === "servers_leave") {
    if (!first || !isSnowflake(first)) return false;
    await interaction.deferUpdate();
    const guild =
      options.client.guilds.cache.get(first) ??
      (await options.client.guilds.fetch(first).catch(() => null));
    if (!guild) {
      await interaction.editReply(
        ui.makeErrorCard(
          "Server not found",
          "The bot is no longer in that server. Nothing was changed.",
        ),
      );
      return true;
    }
    await guild.leave();
    await interaction.editReply(
      ui.makeInfoCard("Server left", `Left **${guild.name}**.`),
    );
    return true;
  }

  return false;
}
