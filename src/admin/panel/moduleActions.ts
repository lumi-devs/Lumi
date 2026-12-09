import type { ConfigField } from "@lumi/module-runtime";
import { ephemeralCard, makeErrorCard } from "@lumi/ui";
import type {
  AnySelectMenuInteraction,
  ButtonInteraction,
  ModalSubmitInteraction,
} from "discord.js";
import type { BotServices } from "../../core/contracts.js";
import {
  type MessageModalSubmit,
  type ModuleActionParams,
  showPanel,
} from "./common.js";
import {
  escalationActions,
  escalationEntries,
  escalationModal,
  escalationRemoveModal,
  nextEscalationCount,
  parseEscalationCount,
  parseEscalationDraft,
  renderEscalationEditor,
  serializeEscalation,
  upsertEscalation,
} from "./escalation.js";
import { renderModules } from "./moduleList.js";
import {
  fieldModal,
  fieldValue,
  findField,
  isModuleFeatureEnabled,
  isMulti,
  isPickerField,
  isSelectField,
  parseFieldInput,
  readModuleConfig,
  renderFieldEditor,
  renderModuleDetail,
  renderModuleResetConfirm,
  updateModuleConfig,
  writeModuleConfig,
} from "./moduleSettings.js";

function pageNumber(raw: string | undefined): number {
  return Number(raw) || 0;
}

export async function toggleModule(
  services: BotServices,
  guildId: string,
  moduleName: string,
): Promise<boolean> {
  const loaded = services.moduleLoader.getModule(moduleName);
  if (!loaded) return false;
  const wasEnabled = await isModuleFeatureEnabled(
    services,
    guildId,
    moduleName,
  );
  if (wasEnabled) await services.moduleManager.disable(guildId, moduleName);
  else await services.moduleManager.enable(guildId, moduleName);
  return wasEnabled;
}

export async function handleModuleAction(
  interaction: ButtonInteraction | AnySelectMenuInteraction,
  services: BotServices,
  params: ModuleActionParams,
): Promise<boolean> {
  const { guildId, action, target, extra, extra2 } = params;
  switch (action) {
    case "mods": {
      const page = interaction.isStringSelectMenu()
        ? pageNumber(interaction.values[0])
        : pageNumber(extra);
      await showPanel(interaction, () =>
        renderModules(interaction, services, page),
      );
      return true;
    }
    case "modopen": {
      if (interaction.isStringSelectMenu()) return true;
      await showPanel(interaction, () =>
        renderModuleDetail(interaction, services, target, pageNumber(extra)),
      );
      return true;
    }
    case "modtoggle": {
      await showPanel(interaction, async () => {
        const wasEnabled = await toggleModule(services, guildId, target);
        return renderModuleDetail(
          interaction,
          services,
          target,
          pageNumber(extra),
          `Module ${wasEnabled ? "disabled" : "enabled"}.`,
        );
      });
      return true;
    }
    case "modreset": {
      await showPanel(interaction, async () =>
        renderModuleResetConfirm(services, target, pageNumber(extra)),
      );
      return true;
    }
    case "modresetdo": {
      await showPanel(interaction, async () => {
        await writeModuleConfig(services, guildId, target, {});
        return renderModuleDetail(
          interaction,
          services,
          target,
          pageNumber(extra),
          "Settings reset to their defaults.",
        );
      });
      return true;
    }
    case "modpage": {
      await showPanel(interaction, () =>
        renderModuleDetail(
          interaction,
          services,
          target,
          pageNumber(extra2),
        ),
      );
      return true;
    }
    case "modsec": {
      if (!interaction.isStringSelectMenu()) return true;
      await showPanel(interaction, () =>
        renderModuleDetail(
          interaction,
          services,
          target,
          pageNumber(interaction.values[0]),
        ),
      );
      return true;
    }
    case "modbool": {
      const field = findField(services, target, extra);
      if (!field) return true;
      await showPanel(interaction, async () => {
        await updateModuleConfig(services, guildId, target, (config) => {
          config[field.key] = !fieldValue(field, config);
          return config;
        });
        return renderModuleDetail(
          interaction,
          services,
          target,
          pageNumber(extra2),
        );
      });
      return true;
    }
    case "modfield": {
      const field = findField(services, target, extra);
      if (!field) return true;
      const pageIndex = pageNumber(extra2);
      if (
        field.type === "escalation" ||
        isPickerField(field) ||
        isSelectField(field)
      ) {
        await showPanel(interaction, () =>
          renderFieldEditor(interaction, services, target, extra, pageIndex),
        );
      } else {
        const config = await readModuleConfig(services, guildId, target);
        await interaction.showModal(
          fieldModal(target, field, pageIndex, fieldValue(field, config)),
        );
      }
      return true;
    }
    case "modinput": {
      const field = findField(services, target, extra);
      if (!field) return true;
      const config = await readModuleConfig(services, guildId, target);
      await interaction.showModal(
        fieldModal(
          target,
          field,
          pageNumber(extra2),
          fieldValue(field, config),
        ),
      );
      return true;
    }
    case "modpick": {
      if (!interaction.isAnySelectMenu()) return true;
      const field = findField(services, target, extra);
      if (!field) return true;
      const chosen = interaction.values;
      const selectedValue = isMulti(field) ? chosen : chosen[0];
      await showPanel(interaction, async () => {
        await updateModuleConfig(services, guildId, target, (config) => {
          if (
            selectedValue === undefined ||
            (Array.isArray(selectedValue) && selectedValue.length === 0)
          ) {
            delete config[field.key];
          } else {
            config[field.key] = selectedValue;
          }
          return config;
        });
        return renderFieldEditor(
          interaction,
          services,
          target,
          extra,
          pageNumber(extra2),
        );
      });
      return true;
    }
    case "modclear": {
      await showPanel(interaction, async () => {
        await updateModuleConfig(services, guildId, target, (config) => {
          delete config[extra];
          return config;
        });
        return renderFieldEditor(
          interaction,
          services,
          target,
          extra,
          pageNumber(extra2),
        );
      });
      return true;
    }
    case "escedit": {
      if (!interaction.isStringSelectMenu()) return true;
      const field = findField(services, target, extra);
      if (field?.type !== "escalation") return true;
      const config = await readModuleConfig(services, guildId, target);
      const entries = escalationEntries(
        fieldValue(field, config),
        escalationActions(field),
      );
      const entry = entries.find(
        (item) => String(item.count) === interaction.values[0],
      );
      await interaction.showModal(
        escalationModal(field, target, pageNumber(extra2), entry),
      );
      return true;
    }
    case "escnew": {
      const field = findField(services, target, extra);
      if (field?.type !== "escalation") return true;
      const config = await readModuleConfig(services, guildId, target);
      const entries = escalationEntries(
        fieldValue(field, config),
        escalationActions(field),
      );
      await interaction.showModal(
        escalationModal(
          field,
          target,
          pageNumber(extra2),
          undefined,
          nextEscalationCount(entries),
        ),
      );
      return true;
    }
    case "escremove": {
      const field = findField(services, target, extra);
      if (field?.type !== "escalation") return true;
      const config = await readModuleConfig(services, guildId, target);
      const entries = escalationEntries(
        fieldValue(field, config),
        escalationActions(field),
      );
      await interaction.showModal(
        escalationRemoveModal(field, target, pageNumber(extra2), entries),
      );
      return true;
    }
    default:
      return false;
  }
}

export async function handleModuleModal(
  interaction: ModalSubmitInteraction,
  services: BotServices,
  guildId: string,
  moduleName: string,
  fieldKey: string,
  pageIndex: string,
): Promise<void> {
  const field = findField(services, moduleName, fieldKey);
  if (!field) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard("Unknown Setting", "That setting no longer exists."),
      ),
    );
    return;
  }

  const raw = interaction.fields.getTextInputValue("value");
  let parsedValue: unknown;
  const clearField = raw.trim().length === 0;
  if (!clearField) {
    try {
      parsedValue = parseFieldInput(field, raw);
    } catch (error) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Invalid Value",
            error instanceof Error ? error.message : "Enter a valid value.",
          ),
        ),
      );
      return;
    }
  }

  await updateModuleConfig(services, guildId, moduleName, (config) => {
    if (clearField) delete config[field.key];
    else config[field.key] = parsedValue;
    return config;
  });
  const card = await renderModuleDetail(
    interaction,
    services,
    moduleName,
    pageNumber(pageIndex),
    `${field.label} updated.`,
  );
  if (interaction.isFromMessage()) {
    await (interaction as MessageModalSubmit).update(card);
  } else {
    await interaction.reply(card);
  }
}

async function replyEscalationError(
  interaction: ModalSubmitInteraction,
  message: string,
): Promise<void> {
  await interaction.reply(
    ephemeralCard(makeErrorCard("Invalid Escalation", message)),
  );
}

async function renderEscalationAfterChange(
  interaction: ModalSubmitInteraction,
  field: ConfigField,
  moduleName: string,
  pageIndex: string,
  value: unknown,
  notice: string,
): Promise<void> {
  const card = renderEscalationEditor(
    interaction,
    field,
    moduleName,
    pageNumber(pageIndex),
    value,
    notice,
  );
  if (interaction.isFromMessage()) {
    await (interaction as MessageModalSubmit).update(card);
  } else {
    await interaction.reply(ephemeralCard(card));
  }
}

export async function handleEscalationSave(
  interaction: ModalSubmitInteraction,
  services: BotServices,
  guildId: string,
  moduleName: string,
  fieldKey: string,
  pageIndex: string,
  originalCount: string,
): Promise<void> {
  const field = findField(services, moduleName, fieldKey);
  if (field?.type !== "escalation") {
    await replyEscalationError(
      interaction,
      "That escalation setting no longer exists.",
    );
    return;
  }

  const actions = escalationActions(field);
  let draft: ReturnType<typeof parseEscalationDraft>;
  try {
    draft = parseEscalationDraft(
      interaction.fields.getTextInputValue("count"),
      interaction.fields.getTextInputValue("action"),
      interaction.fields.getTextInputValue("duration"),
      actions,
    );
  } catch (error) {
    await replyEscalationError(
      interaction,
      error instanceof Error ? error.message : "Enter a valid rule.",
    );
    return;
  }

  const previous = originalCount === "new" ? null : Number(originalCount);
  const updatedConfig = await updateModuleConfig(
    services,
    guildId,
    moduleName,
    (config) => {
      const entries = escalationEntries(fieldValue(field, config), actions);
      const base =
        previous !== null && Number.isInteger(previous)
          ? entries.filter((entry) => entry.count !== previous)
          : entries;
      const next = upsertEscalation(base, draft);
      config[fieldKey] = serializeEscalation(next, actions);
      return config;
    },
  );
  const quarantineMissing =
    draft.action === "quarantine" &&
    (typeof updatedConfig.quarantineRoleId !== "string" ||
      updatedConfig.quarantineRoleId.length === 0);
  await renderEscalationAfterChange(
    interaction,
    field,
    moduleName,
    pageIndex,
    updatedConfig[fieldKey],
    quarantineMissing
      ? `Saved the ${draft.count}-warning rule. Quarantine role has no value yet: pick one in Moderation settings before this rule runs.`
      : `Saved the ${draft.count}-warning rule.`,
  );
}

export async function handleEscalationRemove(
  interaction: ModalSubmitInteraction,
  services: BotServices,
  guildId: string,
  moduleName: string,
  fieldKey: string,
  pageIndex: string,
): Promise<void> {
  const field = findField(services, moduleName, fieldKey);
  if (field?.type !== "escalation") {
    await replyEscalationError(
      interaction,
      "That escalation setting no longer exists.",
    );
    return;
  }

  let count: number;
  try {
    count = parseEscalationCount(interaction.fields.getTextInputValue("count"));
  } catch (error) {
    await replyEscalationError(
      interaction,
      error instanceof Error ? error.message : "Enter a valid warning count.",
    );
    return;
  }

  const actions = escalationActions(field);
  let found = true;
  const updatedConfig = await updateModuleConfig(
    services,
    guildId,
    moduleName,
    (config) => {
      const entries = escalationEntries(fieldValue(field, config), actions);
      if (!entries.some((entry) => entry.count === count)) {
        found = false;
        return config;
      }
      const next = entries.filter((entry) => entry.count !== count);
      config[fieldKey] = serializeEscalation(next, actions);
      return config;
    },
  );
  if (!found) {
    await replyEscalationError(
      interaction,
      `No escalation rule exists for ${count} warnings.`,
    );
    return;
  }
  await renderEscalationAfterChange(
    interaction,
    field,
    moduleName,
    pageIndex,
    updatedConfig[fieldKey],
    `Removed the ${count}-warning rule.`,
  );
}
