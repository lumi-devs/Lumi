import {
  type CommandDefinition,
  type Disposer,
  defineModule,
  errorMessage,
  type ListenerDefinition,
  type ModuleDefinition,
  type ModuleServices,
  mapWithConcurrency,
  type TaskDefinition,
} from "@lumi/module-kit";
import { hasPermitAccess, permitActorFromInteraction } from "@lumi/permits";
import {
  confirmCard,
  ephemeralCard,
  formatTimestamp,
  makeErrorCard,
  makeSuccessCard,
  makeWarningCard,
  settingsCard,
} from "@lumi/ui";
import { type ButtonInteraction, type Guild, SlashCommandBuilder } from "discord.js";
import { requireGuild } from "../../shared/guards.js";
import {
  deleteStored,
  getStoredJson,
  LockdownCapability,
  type LockdownCapabilityApi,
  notifyGuildOwner,
  readModuleConfig,
  securityCard,
  securityKey,
  sendSecurityLog,
  setStoredJson,
} from "../../shared/security.js";
import { durationLabel } from "../../shared/ui-text.js";
import { PanicRoutes } from "./dashboard.js";
import {
  clearLocalLockdownStates,
  endLockdown,
  engageLockdown,
  expireIfDue,
  type PanicConfig,
  PanicConfigSchema,
  readLockdown,
} from "./state.js";

const ModuleName = "panic";
const ConfirmPrefix = "lumi:panic";
const ConfirmTtlSeconds = 300;

interface PendingConfirmation {
  readonly minutes: number;
  readonly reason: string;
  readonly expiresAt: number;
}

function confirmationKey(guildId: string, userId: string): string {
  return securityKey("panic", "confirm", guildId, userId);
}

async function startLockdown(
  services: ModuleServices,
  guild: Guild,
  config: PanicConfig,
  minutes: number,
  reason: string,
  by: string,
): Promise<boolean> {
  const state = await engageLockdown(services, guild.id, {
    minutes,
    reason,
    by,
    lockedModules: config.lockedModules,
  });
  if (!state) return false;
  await sendSecurityLog(
    services,
    guild.id,
    securityCard(
      "Panic mode engaged",
      [
        {
          rows: [
            { label: "Reason", value: reason },
            { label: "Started by", value: by },
            { label: "Until", value: formatTimestamp(new Date(state.until), "R") },
            {
              label: "Locked modules",
              value: state.lockedModules.join(", ") || "None",
            },
          ],
        },
      ],
      { accent: "danger" },
    ),
  );
  if (config.notifyOwners) {
    await notifyGuildOwner(
      services,
      guild,
      [
        { label: "Server", value: guild.name },
        { label: "Reason", value: reason },
        { label: "Until", value: formatTimestamp(new Date(state.until), "R") },
        {
          label: "Locked modules",
          value: state.lockedModules.join(", ") || "None",
        },
      ],
      "Panic mode engaged",
      { accent: "danger" },
    );
  }
  return true;
}

function confirmStartCard(
  guild: Guild,
  config: PanicConfig,
  userId: string,
  minutes: number,
  reason: string,
) {
  return confirmCard(
    "Start lockdown?",
    [
      {
        label: "This will",
        rows: [
          {
            label: "Stop",
            value:
              "Every mutating command for everyone except the server owner.",
          },
          { label: "Duration", value: durationLabel(minutes) },
          {
            label: "Locked modules",
            value: config.lockedModules.join(", ") || "None",
          },
        ],
      },
      {
        label: "Reason",
        rows: [reason],
      },
      {
        rows: [
          "-# Ends automatically, or earlier with `/panic end`. Nothing changes until you confirm.",
        ],
      },
    ],
    {
      confirmId: `${ConfirmPrefix}:confirm:${guild.id}:${userId}`,
      cancelId: `${ConfirmPrefix}:cancel:${guild.id}:${userId}`,
      danger: true,
      confirmLabel: "Start lockdown",
      cancelLabel: "Cancel",
    },
  );
}

const panicExpiryTask: TaskDefinition = {
  name: "panic-expiry",
  cron: "*/1 * * * *",
  async handler(services) {
    await mapWithConcurrency(
      [...services.client.guilds.cache.values()],
      5,
      async (guild) => {
        try {
          if (!services.modules.isEnabled(guild.id, ModuleName)) return;
          const expired = await expireIfDue(services, guild.id);
          if (!expired) return;
          await sendSecurityLog(
            services,
            guild.id,
            securityCard(
              "Panic mode lifted",
              [{ rows: [{ label: "Reason", value: "Timer expired" }] }],
              { accent: "success" },
            ),
          );
        } catch (error) {
          services.observability?.logger?.warn?.(
            "panic expiry check failed for guild",
            { guildId: guild.id, error: errorMessage(error) },
          );
        }
      },
    );
  },
};

const panicCommand: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("panic")
    .setDescription("Control server lockdown")
    .addSubcommand((sub) =>
      sub
        .setName("start")
        .setDescription("Engage lockdown")
        .addStringOption((option) =>
          option
            .setName("reason")
            .setDescription("Why lockdown is starting")
            .setRequired(false),
        )
        .addIntegerOption((option) =>
          option
            .setName("minutes")
            .setDescription("Duration in minutes")
            .setMinValue(1)
            .setMaxValue(1440)
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub.setName("end").setDescription("Lift lockdown"),
    )
    .addSubcommand((sub) =>
      sub.setName("status").setDescription("Show lockdown status"),
    ),
  guildOnly: true,
  requiredPermit: "admin.config",
  async execute(interaction, services) {
    const guild = await requireGuild(interaction, "Panic mode runs per server.");
    if (!guild) return;
    const read = await readModuleConfig(
      services,
      guild.id,
      ModuleName,
      PanicConfigSchema,
      ModuleName,
    );
    if (!read.ok) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Panic mode unavailable", [
            {
              label: "Why",
              value: "I could not read this server's panic settings.",
            },
            {
              label: "Next",
              value: "Try again in a moment, then check `/lumi`.",
            },
          ]),
        ),
      );
      return;
    }
    const config = read.config;
    const sub = interaction.options.getSubcommand();

    if (sub === "status") {
      const state = await readLockdown(services, guild.id);
      const enabled = services.modules.isEnabled(guild.id, ModuleName);
      const lockedModules = state?.lockedModules ?? config.lockedModules;
      await interaction.reply(
        ephemeralCard(
          settingsCard(
            "Panic mode",
            state
              ? "Lockdown holds every mutating command until the timer ends"
              : "No lockdown is running · start one with `/panic start`",
            [
              {
                label: "Lockdown",
                rows: state
                  ? [
                      {
                        label: "Until",
                        value: formatTimestamp(new Date(state.until), "R"),
                      },
                      {
                        label: "Started",
                        value: formatTimestamp(new Date(state.startedAt), "f"),
                      },
                      { label: "Started by", value: state.by },
                      { label: "Reason", value: state.reason },
                    ]
                  : ["No lockdown is active. `/panic start` begins one."],
              },
              {
                label: "When it starts",
                rows: [
                  {
                    label: "Duration",
                    value: durationLabel(config.durationMinutes),
                  },
                  {
                    label: "Locked modules",
                    value: lockedModules.join(", ") || "None",
                  },
                  {
                    label: "Owner DM",
                    value: config.notifyOwners
                      ? "Sent when lockdown starts"
                      : "Off",
                  },
                ],
              },
            ],
            [],
            {
              accent: state ? "danger" : "info",
              statusBadge: {
                status: state ? "online" : "paused",
                label: state ? "Active" : "Inactive",
              },
              thumbnailUrl: interaction.guild?.iconURL({ size: 256 }) ?? undefined,
              footer: enabled
                ? undefined
                : "Panic mode is disabled for this server, so lockdown cannot start.",
            },
          ),
        ),
      );
      return;
    }

    if (sub === "end") {
      await endLockdown(services, guild.id);
      await sendSecurityLog(
        services,
        guild.id,
        securityCard(
          "Panic mode lifted",
          [
            {
              rows: [
                { label: "Lifted by", value: `<@${interaction.user.id}>` },
                { label: "Effect", value: "Mutating commands resumed" },
              ],
            },
          ],
          { accent: "success" },
        ),
      );
      await interaction.reply(
        ephemeralCard(
          makeSuccessCard("Lockdown lifted", [
            {
              label: "Effect",
              value: "Mutating commands work again for every member.",
            },
          ]),
        ),
      );
      return;
    }

    const minutes =
      interaction.options.getInteger("minutes") ?? config.durationMinutes;
    const reason =
      interaction.options.getString("reason") ?? "Manual activation";
    const current = await readLockdown(services, guild.id);
    if (current) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Lockdown already active", [
            {
              label: "Until",
              value: formatTimestamp(new Date(current.until), "R"),
            },
            { label: "Reason", value: current.reason },
            { label: "Next", value: "Run `/panic end` to lift it early." },
          ]),
        ),
      );
      return;
    }

    await setStoredJson(
      services,
      confirmationKey(guild.id, interaction.user.id),
      {
        minutes,
        reason,
        expiresAt: Date.now() + ConfirmTtlSeconds * 1000,
      } satisfies PendingConfirmation,
      ConfirmTtlSeconds,
    );
    await interaction.reply(
      ephemeralCard(
        confirmStartCard(guild, config, interaction.user.id, minutes, reason),
      ),
    );
  },
};

const confirmListener: ListenerDefinition = {
  event: "interactionCreate",
  async handler(interaction: ButtonInteraction, services: ModuleServices) {
    if (!interaction.isButton()) return;
    if (!interaction.customId.startsWith(`${ConfirmPrefix}:`)) return;
    const [, , action, guildId, userId] = interaction.customId.split(":");
    if (!action || !guildId || !userId) return;
    if (interaction.user.id !== userId) {
      await interaction.reply(
        ephemeralCard(
          makeWarningCard("Not your confirmation", [
            {
              label: "Next",
              value: "Run `/panic start` yourself to get your own prompt.",
            },
          ]),
        ),
      );
      return;
    }

    const guild = interaction.guild ?? services.client.guilds.cache.get(guildId);
    if (!guild) {
      await interaction.update(
        ephemeralCard(
          makeErrorCard("Server unavailable", [
            { label: "Why", value: "I cannot see this server right now." },
          ]),
        ),
      );
      return;
    }

    if (action !== "confirm") {
      await deleteStored(services, confirmationKey(guildId, userId)).catch(
        () => undefined,
      );
      await interaction.update(
        ephemeralCard(
          makeWarningCard("Lockdown cancelled", [
            { label: "Effect", value: "Nothing changed." },
          ]),
        ),
      );
      return;
    }

    const pending = await getStoredJson<PendingConfirmation>(
      services,
      confirmationKey(guildId, userId),
    );
    if (!pending || pending.expiresAt <= Date.now()) {
      await interaction.update(
        ephemeralCard(
          makeWarningCard("This prompt expired", [
            {
              label: "Next",
              value: "Run `/panic start` again to get a fresh confirmation.",
            },
          ]),
        ),
      );
      return;
    }

    const member = await guild.members
      .fetch(interaction.user.id)
      .catch(() => null);
    const permitted =
      member !== null &&
      (await hasPermitAccess(
        services,
        permitActorFromInteraction({
          guildId,
          guild,
          channelId: interaction.channelId,
          user: interaction.user,
          member,
        }),
        "admin.config",
        { memberPermissions: member.permissions },
      ));
    if (!permitted) {
      await interaction.update(
        ephemeralCard(
          makeErrorCard("You cannot start lockdown", [
            {
              label: "Why",
              value: "You no longer have the `admin.config` permit.",
            },
            { label: "Next", value: "Ask an admin to start it for you." },
          ]),
        ),
      );
      return;
    }

    if (!services.modules.isEnabled(guildId, ModuleName)) {
      await interaction.update(
        ephemeralCard(
          makeWarningCard("Panic mode is off", [
            {
              label: "Next",
              value: "Enable the panic module in `/lumi`, then try again.",
            },
          ]),
        ),
      );
      return;
    }

    await interaction.deferUpdate().catch(() => undefined);

    const read = await readModuleConfig(
      services,
      guildId,
      ModuleName,
      PanicConfigSchema,
      ModuleName,
    );
    if (!read.ok) {
      await interaction.editReply(
        ephemeralCard(
          makeErrorCard("Panic mode unavailable", [
            {
              label: "Why",
              value: "I could not read this server's panic settings.",
            },
          ]),
        ),
      );
      return;
    }

    await deleteStored(services, confirmationKey(guildId, userId)).catch(
      () => undefined,
    );

    const engaged = await startLockdown(
      services,
      guild,
      read.config,
      pending.minutes,
      pending.reason,
      `<@${interaction.user.id}>`,
    );
    if (!engaged) {
      const active = await readLockdown(services, guildId);
      await interaction.editReply(
        ephemeralCard(
          makeErrorCard("Lockdown already active", [
            ...(active
              ? [
                  {
                    label: "Until",
                    value: formatTimestamp(new Date(active.until), "R"),
                  },
                  { label: "Reason", value: active.reason },
                ]
              : []),
            { label: "Next", value: "Run `/panic end` to lift it." },
          ]),
        ),
      );
      return;
    }

    await interaction.editReply(
      ephemeralCard(
        makeSuccessCard("Lockdown engaged", [
          { label: "Duration", value: durationLabel(pending.minutes) },
          { label: "Reason", value: pending.reason },
          {
            label: "Locked modules",
            value: read.config.lockedModules.join(", ") || "None",
          },
          {
            label: "Until",
            value: formatTimestamp(
              new Date(Date.now() + pending.minutes * 60_000),
              "R",
            ),
          },
        ]),
      ),
    );
  },
};

const panicModule: ModuleDefinition = defineModule({
  name: ModuleName,
  displayName: "Panic Mode",
  emoji: "🚨",
  description:
    "Guild lockdown: freezes mutating commands for non-owners and locks the configured modules",
  version: "2.0.0",
  config: PanicConfigSchema,
  commands: [panicCommand],
  listeners: [confirmListener],
  permitNodes: ["admin.config"],
  tasks: [panicExpiryTask],
  async onLoad(services) {
    const disposers: Disposer[] = [];
    const capabilities = services.capabilities;
    if (capabilities) {
      const api: LockdownCapabilityApi = {
        async engage(guildId, reason) {
          if (!services.modules.isEnabled(guildId, ModuleName)) return false;
          const read = await readModuleConfig(
            services,
            guildId,
            ModuleName,
            PanicConfigSchema,
            ModuleName,
          );
          if (!read.ok) return false;
          const guild = services.client.guilds.cache.get(guildId);
          if (!guild) return false;
          return startLockdown(
            services,
            guild,
            read.config,
            read.config.durationMinutes,
            reason,
            "anti-nuke",
          );
        },
      };
      disposers.push(capabilities.provide(LockdownCapability, api, "1.0.0"));
    }
    services.observability.logger.info(`[${ModuleName}] Module loaded`);
    if (services.rpc) {
      for (const route of PanicRoutes) {
        disposers.push(services.rpc.registerRoute(route));
      }
    }
    return disposers;
  },
  async onUnload(services) {
    clearLocalLockdownStates();
    services.observability.logger.info(`[${ModuleName}] Module unloaded`);
  },
});

export default panicModule;
