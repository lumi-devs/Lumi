import type { ModuleLoader } from "@lumi/module-runtime";
import { commandDurationSeconds, commandsExecuted } from "@lumi/observability";
import { hasAdminAccess, isBotOwner, roleIdsFrom } from "@lumi/permits";
import * as ui from "@lumi/ui";
import {
  type AnySelectMenuInteraction,
  type ButtonInteraction,
  type Client,
  type Interaction,
  type ModalSubmitInteraction,
  PermissionsBitField,
} from "discord.js";
import { handleAdminComponent } from "./admin.js";
import { isBlocked } from "./blacklist.js";
import {
  requireAdminAccess,
  runCommandGuards,
  runComponentGuards,
} from "./commandGuards.js";
import { scheduleInteractionAutoDelete } from "./commandPolicy.js";
import { handlePingButton } from "./commands.js";
import type { BotServices } from "./contracts.js";
import type { ErrorStore } from "./errorStore.js";
import { commandErrorCard } from "./errors.js";
import { handleHelpComponent } from "./help.js";
import {
  type CommandRegistry,
  type ComponentRegistry,
  servicesForModule,
} from "./modules.js";

export interface PermitPanelLike {
  handleModalSubmit(interaction: ModalSubmitInteraction): Promise<void>;
  handleInteraction(interaction: ButtonInteraction): Promise<void>;
  handleSelectMenu(interaction: AnySelectMenuInteraction): Promise<void>;
}

export type BotInteraction =
  ButtonInteraction | AnySelectMenuInteraction | ModalSubmitInteraction;

export interface DispatchContext {
  client: Client;
  registry: CommandRegistry;
  components?: ComponentRegistry;
  moduleLoader: ModuleLoader;
  services: BotServices;
  logger: { error(message: string, meta?: unknown): void };
  errorStore: ErrorStore;
  trackModuleTask?: (moduleName: string, promise: Promise<unknown>) => void;
  createPermitPanel(
    guildId: string,
    interaction: BotInteraction,
  ): PermitPanelLike;
  handleComponentInteraction?: (
    interaction: BotInteraction,
    services: BotServices,
  ) => Promise<boolean>;
}

async function handleAutocomplete(
  interaction: Interaction,
  context: DispatchContext,
): Promise<void> {
  if (!interaction.isAutocomplete()) return;
  const command = context.registry.get(interaction.commandName);
  if (!command) {
    await interaction.respond([]).catch(() => undefined);
    return;
  }
  if (command.ownerOnly && !isBotOwner(interaction.user.id)) {
    await interaction.respond([]).catch(() => undefined);
    return;
  }
  if (command.requiresAdmin) {
    const allowed =
      interaction.guildId !== null &&
      (await hasAdminAccess(
        {
          permits: context.services.permits,
          config: context.services.configService,
          observability: context.services.observability,
        },
        {
          guildId: interaction.guildId,
          userId: interaction.user.id,
          roleIds: interaction.guildId
            ? roleIdsFrom(interaction.member, interaction.guildId)
            : [],
          guildOwnerId: interaction.guild?.ownerId ?? null,
        },
        { memberPermissions: interaction.memberPermissions ?? null },
      ));
    if (!allowed) {
      await interaction.respond([]).catch(() => undefined);
      return;
    }
  }
  if (
    command.autocomplete &&
    (!command.module ||
      !interaction.guildId ||
      context.moduleLoader.isEnabled(interaction.guildId, command.module))
  ) {
    if (command.module === null) {
      await command.autocomplete(interaction, context.services);
    } else {
      const origin =
        context.moduleLoader.getModule?.(command.module)?.origin ?? "bundled";
      await command.autocomplete(
        interaction,
        servicesForModule(context.services, command.module, origin),
      );
    }
    return;
  }
  await interaction.respond([]).catch(() => undefined);
}

function replyInteractionError(interaction: Interaction) {
  return async (title: string, body: string): Promise<void> => {
    if (!interaction.isRepliable()) return;
    await interaction
      .reply(ui.ephemeralCard(ui.makeErrorCard(title, body)))
      .catch(() => undefined);
  };
}

async function handleChatInput(
  interaction: Interaction,
  context: DispatchContext,
): Promise<void> {
  if (!interaction.isChatInputCommand()) return;
  const replyError = replyInteractionError(interaction);
  const command = context.registry.get(interaction.commandName);
  if (!command) {
    await replyError("Unknown Command", "That command is not registered.");
    return;
  }

  const memberPermissions =
    interaction.memberPermissions ??
    (interaction.member &&
    "permissions" in interaction.member &&
    typeof interaction.member.permissions !== "string"
      ? interaction.member.permissions
      : null);

  const botPermissions =
    interaction.appPermissions ??
    (interaction.channelId
      ? interaction.guild?.members?.me?.permissionsIn(interaction.channelId)
      : interaction.guild?.members?.me?.permissions) ??
    null;
  const guard = await runCommandGuards({
    command,
    client: context.client,
    services: context.services,
    moduleLoader: context.moduleLoader,
    guildId: interaction.guildId,
    guildOwnerId: interaction.guild?.ownerId,
    channelId: interaction.channelId ?? undefined,
    channel: interaction.channel,
    userId: interaction.user.id,
    roleIds: interaction.guildId
      ? roleIdsFrom(interaction.member, interaction.guildId)
      : [],
    memberPermissions,
    botPermissions,
    hasMember: "member" in interaction,
    replyError,
  });
  if (!guard.allowed) return;
  const release = guard.release;
  const rollbackCooldown = guard.rollbackCooldown;

  const loadedModule =
    command.module !== null
      ? context.moduleLoader.getModule?.(command.module)
      : undefined;
  const moduleServices =
    command.module !== null
      ? servicesForModule(
          context.services,
          command.module,
          loadedModule?.origin ?? "bundled",
        )
      : undefined;

  const startedAt = performance.now();
  try {
    if (command.module === null) {
      await command.execute(interaction, context.services);
    } else {
      await command.execute(interaction, moduleServices!);
    }
    const labels = {
      command: interaction.commandName,
      module: command.module ?? "builtin",
      status: "ok",
    };
    commandsExecuted.inc(labels);
    commandDurationSeconds.observe(
      labels,
      (performance.now() - startedAt) / 1000,
    );
  } catch (error) {
    await rollbackCooldown?.().catch(() => undefined);
    if (command.module !== null && loadedModule?.definition.onCommandError) {
      let handled = false;
      try {
        handled = await loadedModule.definition.onCommandError(
          error,
          interaction,
          moduleServices!,
        );
      } catch (hookError) {
        context.logger.error("Module onCommandError hook failed", {
          module: command.module,
          command: interaction.commandName,
          error: hookError,
        });
      }
      if (handled) {
        const labels = {
          command: interaction.commandName,
          module: command.module,
          status: "error",
        };
        commandsExecuted.inc(labels);
        commandDurationSeconds.observe(
          labels,
          (performance.now() - startedAt) / 1000,
        );
        return;
      }
    }

    const record = await context.errorStore
      .record({
        error,
        source: "command",
        guildId: interaction.guildId ?? undefined,
        userId: interaction.user.id,
        command: interaction.commandName,
      })
      .catch((recordError) => {
        context.logger.error("Failed to record command error", {
          error: recordError,
        });
        return null;
      });
    context.logger.error("Command failed", {
      command: interaction.commandName,
      guildId: interaction.guildId,
      traceId: record?.id,
      error,
    });
    const labels = {
      command: interaction.commandName,
      module: command.module ?? "builtin",
      status: "error",
    };
    commandsExecuted.inc(labels);
    commandDurationSeconds.observe(
      labels,
      (performance.now() - startedAt) / 1000,
    );
    await deliverErrorCard(interaction, error, record?.id, context.logger);
  } finally {
    await release?.();
    await scheduleInteractionAutoDelete(interaction, {
      configService: context.services.configService,
      moduleLoader: context.moduleLoader,
    });
  }
}

async function deliverErrorCard(
  interaction: {
    deferred: boolean;
    replied: boolean;
    editReply: (
      options: ReturnType<typeof commandErrorCard>,
    ) => Promise<unknown>;
    followUp: (
      options: ReturnType<typeof commandErrorCard>,
    ) => Promise<unknown>;
    reply: (options: ReturnType<typeof commandErrorCard>) => Promise<unknown>;
  },
  error: unknown,
  traceId: string | undefined,
  logger: DispatchContext["logger"],
): Promise<void> {
  const card = commandErrorCard(error, traceId);
  if (interaction.deferred && !interaction.replied) {
    await interaction.editReply(card).catch((err) => {
      logger.error("Failed to deliver error edit to interaction", {
        traceId,
        error: err,
      });
    });
  } else if (interaction.replied) {
    await interaction.followUp(card).catch((err) => {
      logger.error("Failed to deliver error followUp to interaction", {
        traceId,
        error: err,
      });
    });
  } else {
    await interaction.reply(card).catch((err) => {
      logger.error("Failed to deliver error reply to interaction", {
        traceId,
        error: err,
      });
    });
  }
}

async function handleComponent(
  interaction: Interaction,
  context: DispatchContext,
): Promise<void> {
  if (
    !interaction.isButton() &&
    !interaction.isAnySelectMenu() &&
    !interaction.isModalSubmit()
  ) {
    return;
  }

  if (
    interaction.isButton() &&
    (await handlePingButton(interaction, context.services))
  ) {
    return;
  }
  if (
    interaction.isButton() &&
    (await handleAdminComponent(interaction, {
      registry: context.registry,
      loader: context.moduleLoader,
      permits: context.services.permits,
      configService: context.services.configService,
    }))
  ) {
    return;
  }
  if (
    (interaction.isButton() || interaction.isAnySelectMenu()) &&
    (await handleHelpComponent(interaction, {
      registry: context.registry,
      loader: context.moduleLoader,
      permits: context.services.permits,
      configService: context.services.configService,
    }))
  ) {
    return;
  }
  if (
    context.handleComponentInteraction &&
    (await context.handleComponentInteraction(interaction, context.services))
  ) {
    return;
  }

  const registeredComponent = context.components?.find(interaction.customId);
  if (registeredComponent) {
    let memberPermissions:
      PermissionsBitField | Readonly<PermissionsBitField> | null =
      interaction.memberPermissions ?? null;
    if (
      !memberPermissions &&
      interaction.member &&
      "permissions" in interaction.member
    ) {
      const rawPerms = interaction.member.permissions;
      if (typeof rawPerms === "string") {
        try {
          memberPermissions = new PermissionsBitField(BigInt(rawPerms));
        } catch {
          memberPermissions = null;
        }
      } else {
        memberPermissions = rawPerms ?? null;
      }
    }
    const botPermissions =
      interaction.appPermissions ??
      (interaction.channelId
        ? interaction.guild?.members?.me?.permissionsIn(interaction.channelId)
        : interaction.guild?.members?.me?.permissions) ??
      null;
    const scopeKey =
      registeredComponent.customIdPrefix ??
      registeredComponent.customIdPattern?.source ??
      registeredComponent.module;

    const guard = await runComponentGuards({
      component: registeredComponent,
      scopeKey,
      client: context.client,
      services: context.services,
      moduleLoader: context.moduleLoader,
      guildId: interaction.guildId,
      guildOwnerId: interaction.guild?.ownerId,
      channelId: interaction.channelId ?? undefined,
      userId: interaction.user.id,
      roleIds: interaction.guildId
        ? roleIdsFrom(interaction.member, interaction.guildId)
        : [],
      memberPermissions,
      botPermissions,
      hasMember: Boolean(interaction.member),
      replyError: replyInteractionError(interaction),
    });
    if (!guard.allowed) return;

    const execution = (async () => {
      try {
        const origin =
          context.moduleLoader.getModule?.(registeredComponent.module)
            ?.origin ?? "bundled";
        await registeredComponent.handler(
          interaction,
          servicesForModule(
            context.services,
            registeredComponent.module,
            origin,
          ),
        );
      } catch (error) {
        const record = await context.errorStore
          .record({
            error,
            source: "component",
            guildId: interaction.guildId ?? undefined,
            userId: interaction.user.id,
            command: interaction.customId,
          })
          .catch((recordError) => {
            context.logger.error("Failed to record component error", {
              error: recordError,
            });
            return null;
          });
        context.logger.error("Component handler failed", {
          module: registeredComponent.module,
          customId: interaction.customId,
          guildId: interaction.guildId,
          traceId: record?.id,
          error,
        });
        await deliverErrorCard(interaction, error, record?.id, context.logger);
      } finally {
        await guard.release?.();
      }
    })();
    context.trackModuleTask?.(registeredComponent.module, execution);
    await execution;
    return;
  }

  if (!interaction.customId.startsWith("permit_")) return;

  const guildId = interaction.guildId;
  if (!guildId) return;
  const allowed = await requireAdminAccess({
    client: context.client,
    services: context.services,
    guildId,
    guildOwnerId: interaction.guild?.ownerId,
    userId: interaction.user.id,
    roleIds: roleIdsFrom(interaction.member, guildId),
    memberPermissions: interaction.memberPermissions,
    hasMember: "member" in interaction,
    message: "You need **Manage Server** or an admin permit to manage permits.",
    replyError: replyInteractionError(interaction),
  });
  if (!allowed) return;

  const panel = context.createPermitPanel(guildId, interaction);
  if (interaction.isModalSubmit()) {
    await panel.handleModalSubmit(interaction);
  } else if (interaction.isButton()) {
    await panel.handleInteraction(interaction);
  } else {
    await panel.handleSelectMenu(interaction);
  }
}

export async function handleInteraction(
  interaction: Interaction,
  context: DispatchContext,
): Promise<void> {
  try {
    if (!isBotOwner(interaction.user.id)) {
      const blocked = await isBlocked(
        context.services.prisma,
        context.services.db.cache,
        interaction.guildId,
        interaction.user.id,
      );
      if (blocked) {
        if (interaction.isAutocomplete()) {
          await interaction.respond([]).catch(() => undefined);
        } else if (interaction.isRepliable()) {
          await interaction
            .reply(
              ui.ephemeralCard(
                ui.makeErrorCard(
                  "Unavailable",
                  "You cannot use Lumi in this context.",
                ),
              ),
            )
            .catch(() => undefined);
        }
        return;
      }
    }

    if (interaction.isAutocomplete()) {
      await handleAutocomplete(interaction, context);
      return;
    }
    if (interaction.isChatInputCommand()) {
      await handleChatInput(interaction, context);
      return;
    }
    await handleComponent(interaction, context);
  } catch (error) {
    const record = await context.errorStore.record({
      error,
      source: "interaction",
      guildId: interaction.guildId ?? undefined,
      userId: interaction.user.id,
    });
    context.logger.error("Unhandled interaction error", {
      type: interaction.type,
      customId: "customId" in interaction ? interaction.customId : undefined,
      traceId: record.id,
      error,
    });
    if (interaction.isRepliable()) {
      await deliverErrorCard(interaction, error, record.id, context.logger);
    }
  }
}
