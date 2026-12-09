import { DefaultPrefix } from "@lumi/module-kit";
import type { ConfigField } from "@lumi/module-runtime";
import {
  type CardReply,
  type CardRow,
  type CardSection,
  confirmCard,
  createActionButton,
  createBackButton,
  createChannelSelectMenu,
  createPaginationRow,
  createRoleSelectMenu,
  createStringSelectMenu,
  formatPageFooter,
  makeErrorCard,
  row,
  settingsCard,
} from "@lumi/ui";
import {
  ActionRowBuilder,
  ButtonStyle,
  ChannelType,
  type MessageActionRowComponentBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import type { BotServices } from "../../core/contracts.js";
import { cut, guildIcon, type HubInteraction } from "./common.js";
import { fieldPages } from "./configFields.js";
import { escalationSummary, renderEscalationEditor } from "./escalation.js";

const FieldsPerPage = 4;
const MaxOptions = 25;

type FieldValue = unknown;

export function fieldValue(
  field: ConfigField,
  config: Record<string, unknown>,
): FieldValue {
  const stored = config[field.key];
  return stored === undefined || stored === null || stored === ""
    ? field.default
    : stored;
}

export function formatFieldValue(
  field: ConfigField,
  value: FieldValue,
): string {
  switch (field.type) {
    case "boolean":
      return value ? "On" : "Off";
    case "channel":
      return value ? `<#${value}>` : "None";
    case "role":
      return value ? `<@&${value}>` : "None";
    case "multi-channel": {
      const values = Array.isArray(value) ? value : [];
      return values.length
        ? values.map((id) => `<#${id}>`).join(", ")
        : "None";
    }
    case "multi-role": {
      const values = Array.isArray(value) ? value : [];
      return values.length
        ? values.map((id) => `<@&${id}>`).join(", ")
        : "None";
    }
    case "number":
      return Number.isFinite(Number(value))
        ? `\`${Number(value)}\``
        : "None";
    case "escalation":
      return escalationSummary(value);
    case "json": {
      if (value === undefined || value === null) return "None";
      const encoded = JSON.stringify(value);
      return encoded ? `\`${cut(encoded, 80)}\`` : "None";
    }
    default: {
      const text = value === undefined || value === null ? "" : String(value);
      if (text.trim().length === 0) return "Empty";
      return `\`${cut(text, 100)}\``;
    }
  }
}

export function isSelectField(field: ConfigField): boolean {
  return Array.isArray(field.choices) && field.choices.length > 0;
}

export function isPickerField(field: ConfigField): boolean {
  return (
    field.type === "channel" ||
    field.type === "role" ||
    field.type === "multi-channel" ||
    field.type === "multi-role"
  );
}

export function isMulti(field: ConfigField): boolean {
  return field.type === "multi-channel" || field.type === "multi-role";
}

function configKeyFor(services: BotServices, moduleName: string): string {
  return moduleByName(services, moduleName)?.manifest.configKey ?? moduleName;
}

export async function readModuleConfig(
  services: BotServices,
  guildId: string,
  moduleName: string,
): Promise<Record<string, unknown>> {
  const value = await services.configService.get(
    guildId,
    configKeyFor(services, moduleName),
  );
  return value && typeof value === "object" && !Array.isArray(value)
    ? { ...(value as Record<string, unknown>) }
    : {};
}

export async function writeModuleConfig(
  services: BotServices,
  guildId: string,
  moduleName: string,
  config: Record<string, unknown>,
): Promise<void> {
  await services.configService.set(
    guildId,
    configKeyFor(services, moduleName),
    config,
  );
}

export async function updateModuleConfig(
  services: BotServices,
  guildId: string,
  moduleName: string,
  updater: (config: Record<string, unknown>) => Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const result = await services.configService.update(
    guildId,
    configKeyFor(services, moduleName),
    (current) => {
      const record =
        current && typeof current === "object" && !Array.isArray(current)
          ? { ...(current as Record<string, unknown>) }
          : {};
      return updater(record);
    },
  );
  return result && typeof result === "object" && !Array.isArray(result)
    ? (result as Record<string, unknown>)
    : {};
}

function moduleByName(services: BotServices, name: string) {
  return services.moduleLoader
    .listAll()
    .find((module) => module.manifest.name === name);
}

export async function isModuleFeatureEnabled(
  services: BotServices,
  guildId: string,
  moduleName: string,
): Promise<boolean> {
  return services.moduleLoader.isEnabled(guildId, moduleName);
}

export function findField(
  services: BotServices,
  moduleName: string,
  key: string,
): ConfigField | undefined {
  return moduleByName(services, moduleName)?.manifest.configFields?.find(
    (field) => field.key === key,
  );
}

function fieldRow(
  field: ConfigField,
  value: FieldValue,
  action: CardRow["action"],
): CardRow {
  const required = field.required ? " (required)" : "";
  const description = field.description
    ? `\n-# ${cut(field.description, 90)}`
    : "";
  return {
    label: `${field.label}${required}`,
    value: `${formatFieldValue(field, value)}${description}`,
    action,
  };
}

export async function renderModuleDetail(
  interaction: HubInteraction,
  services: BotServices,
  moduleName: string,
  pageIndex = 0,
  notice?: string,
): Promise<CardReply> {
  const guildId = interaction.guildId!;
  const loaded = moduleByName(services, moduleName);
  if (!loaded) {
    return makeErrorCard("Unknown module", "That module is no longer loaded.", {
      breadcrumbs: ["Hub", "Modules"],
      thumbnailUrl: guildIcon(interaction),
      actionRows: [
        row(createBackButton("lumi:mods:0", "Back to modules")),
      ],
      separatorAboveActionRows: true,
    });
  }
  const meta = loaded.manifest;
  const fields = meta.configFields ?? [];
  const pages = fieldPages(fields, FieldsPerPage);
  const total = Math.max(1, pages.length);
  const safePage = Math.max(0, Math.min(pageIndex, total - 1));
  const page = pages[safePage] ?? { label: "General", fields: [] };
  const current = page.fields;
  const config = await readModuleConfig(services, guildId, moduleName);
  const enabled = await isModuleFeatureEnabled(services, guildId, moduleName);

  const settings: CardRow[] = current.map((field) => {
    const value = fieldValue(field, config);
    if (field.type === "boolean") {
      const isOn = Boolean(value);
      return fieldRow(field, value, {
        customId: `lumi:modbool:${moduleName}:${field.key}:${safePage}`,
        label: isOn ? "Turn off" : "Turn on",
        style: isOn ? ButtonStyle.Secondary : ButtonStyle.Success,
      });
    }
    return fieldRow(field, value, {
      customId: `lumi:modfield:${moduleName}:${field.key}:${safePage}`,
      label: "Edit",
      style: ButtonStyle.Secondary,
    });
  });

  const sections: CardSection[] = [
    ...(notice ? [{ rows: [notice] }] : []),
    {
      label: current.length === 0 ? "Settings" : page.label,
      rows:
        current.length === 0
          ? ["This module has no settings. Its commands work as installed."]
          : settings,
    },
  ];

  const rows: ActionRowBuilder<MessageActionRowComponentBuilder>[] = [];
  if (pages.length > 1) {
    rows.push(
      row(
        createStringSelectMenu({
          customId: `lumi:modsec:${moduleName}`,
          placeholder: "Jump to a settings group",
          options: pages.map((entry, index) => ({
            label: cut(entry.label, 100),
            value: String(index),
            description: `${entry.fields.length} of ${fields.length} settings`,
            default: index === safePage,
          })),
        }),
      ),
    );
    rows.push(
      createPaginationRow({
        customIdPrefix: `lumi:modpage:${moduleName}`,
        currentPage: safePage,
        totalPages: total,
      }),
    );
  }

  rows.push(
    row(
      createActionButton({
        customId: `lumi:modreset:${moduleName}:${safePage}`,
        label: "Reset settings",
        style: ButtonStyle.Secondary,
        disabled: fields.length === 0,
      }),
      createActionButton({
        customId: `lumi:modtoggle:${moduleName}:${safePage}`,
        label: enabled ? "Disable module" : "Enable module",
        style: enabled ? ButtonStyle.Danger : ButtonStyle.Success,
      }),
      createBackButton("lumi:mods:0", "Back to modules"),
    ),
  );

  return settingsCard(
    `${meta.emoji} ${meta.displayName}`,
    cut(meta.description || "No description.", 140),
    sections,
    rows,
    {
      accent: enabled ? "info" : "muted",
      statusBadge: {
        status: enabled ? "enabled" : "disabled",
        label: enabled ? "Enabled" : "Disabled",
      },
      breadcrumbs: ["Hub", "Modules"],
      thumbnailUrl: guildIcon(interaction),
      footer:
        fields.length === 0
          ? undefined
          : formatPageFooter(safePage, total, `${fields.length} settings`),
    },
  );
}

export function renderModuleResetConfirm(
  services: BotServices,
  moduleName: string,
  pageIndex: number,
): CardReply {
  const loaded = moduleByName(services, moduleName);
  const name = loaded?.manifest.displayName ?? moduleName;
  const fieldCount = loaded?.manifest.configFields?.length ?? 0;
  return confirmCard(
    "Reset module settings",
    [
      `Every setting in **${name}** goes back to its default value.`,
      "This does not turn the module off or delete stored data.",
    ],
    {
      confirmId: `lumi:modresetdo:${moduleName}:${pageIndex}`,
      cancelId: `lumi:modopen:${moduleName}:${pageIndex}`,
      danger: true,
      confirmLabel: "Reset settings",
      cancelLabel: "Cancel",
      footer: `${fieldCount} settings · ${name}`,
    },
  );
}

function channelTypesFor(field: ConfigField): ChannelType[] {
  const configured = field.channelTypes;
  if (Array.isArray(configured) && configured.length > 0) {
    return configured as ChannelType[];
  }
  return [
    ChannelType.GuildText,
    ChannelType.GuildVoice,
    ChannelType.GuildCategory,
    ChannelType.GuildAnnouncement,
    ChannelType.GuildStageVoice,
    ChannelType.GuildForum,
  ];
}

export async function renderFieldEditor(
  interaction: HubInteraction,
  services: BotServices,
  moduleName: string,
  fieldKey: string,
  pageIndex: number,
): Promise<CardReply> {
  const guildId = interaction.guildId!;
  const loaded = moduleByName(services, moduleName);
  const field = loaded?.manifest.configFields?.find(
    (item) => item.key === fieldKey,
  );
  if (!loaded || !field) {
    return makeErrorCard("Unknown setting", "That setting no longer exists.", {
      breadcrumbs: ["Hub", "Modules"],
      thumbnailUrl: guildIcon(interaction),
      actionRows: [
        row(createBackButton("lumi:mods:0", "Back to modules")),
      ],
      separatorAboveActionRows: true,
    });
  }

  const config = await readModuleConfig(services, guildId, moduleName);
  const value = fieldValue(field, config);
  if (field.type === "escalation") {
    return renderEscalationEditor(
      interaction,
      field,
      moduleName,
      pageIndex,
      value,
    );
  }
  const rows: ActionRowBuilder<MessageActionRowComponentBuilder>[] = [];

  if (isSelectField(field)) {
    rows.push(
      row(
        createStringSelectMenu({
          customId: `lumi:modpick:${moduleName}:${fieldKey}:${pageIndex}`,
          placeholder: cut(field.label, 100),
          options: (field.choices ?? []).slice(0, MaxOptions).map((choice) => ({
            label: cut(choice, 100),
            value: choice,
            default: choice === value,
          })),
        }),
      ),
    );
  } else if (field.type === "channel" || field.type === "multi-channel") {
    rows.push(
      row(
        createChannelSelectMenu({
          customId: `lumi:modpick:${moduleName}:${fieldKey}:${pageIndex}`,
          placeholder: cut(field.label, 100),
          channelTypes: channelTypesFor(field),
          minValues: 0,
          maxValues: isMulti(field) ? MaxOptions : 1,
        }),
      ),
    );
  } else if (field.type === "role" || field.type === "multi-role") {
    rows.push(
      row(
        createRoleSelectMenu({
          customId: `lumi:modpick:${moduleName}:${fieldKey}:${pageIndex}`,
          placeholder: cut(field.label, 100),
          minValues: 0,
          maxValues: isMulti(field) ? MaxOptions : 1,
        }),
      ),
    );
  } else {
    rows.push(
      row(
        createActionButton({
          customId: `lumi:modinput:${moduleName}:${fieldKey}:${pageIndex}`,
          label: "Enter value",
          style: ButtonStyle.Primary,
        }),
      ),
    );
  }

  rows.push(
    row(
      createActionButton({
        customId: `lumi:modclear:${moduleName}:${fieldKey}:${pageIndex}`,
        label: "Clear",
        style: ButtonStyle.Secondary,
        disabled: value === undefined || value === null || value === "",
      }),
      createBackButton(`lumi:modopen:${moduleName}:${pageIndex}`),
    ),
  );

  return settingsCard(
    `${loaded.manifest.emoji} ${loaded.manifest.displayName}`,
    `Edit ${field.label.toLowerCase()}`,
    [
      {
        rows: [
          fieldRow(field, value, undefined),
          ...(field.required
            ? ["This setting is required. Clearing it uses the default."]
            : []),
        ],
      },
    ],
    rows,
    {
      breadcrumbs: [
        "Hub",
        "Modules",
        loaded.manifest.displayName,
        field.label,
      ],
      thumbnailUrl: guildIcon(interaction),
    },
  );
}

export function parseFieldInput(field: ConfigField, raw: string): FieldValue {
  const value = raw.trim();
  if (field.type === "number") {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) throw new Error("Enter a valid number.");
    return parsed;
  }
  if (field.type === "boolean") return value === "true" || value === "on";
  if (field.type === "multi-channel" || field.type === "multi-role") {
    return value
      .split(/[\s,]+/)
      .map((part) => part.trim())
      .filter(Boolean);
  }
  if (field.type === "json") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      throw new Error("Enter valid JSON.");
    }
    if (parsed === null || typeof parsed !== "object") {
      throw new Error("JSON settings must be an object or array.");
    }
    return parsed;
  }
  return value;
}

export function prefixModal(): ModalBuilder {
  return new ModalBuilder()
    .setCustomId("lumi:setprefixmodal")
    .setTitle("Change command prefix")
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId("prefix")
          .setLabel("Prefix")
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(5)
          .setPlaceholder(DefaultPrefix),
      ),
    );
}

export function fieldModal(
  moduleName: string,
  field: ConfigField,
  pageIndex: number,
  value: FieldValue,
): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(`lumi:modinput:${moduleName}:${field.key}:${pageIndex}`)
    .setTitle(cut(`Edit ${field.label}`, 45))
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId("value")
          .setLabel(cut(field.label, 45))
          .setStyle(
            field.type === "json" ||
              (field.type === "string" &&
                field.description &&
                field.description.length > 60)
              ? TextInputStyle.Paragraph
              : TextInputStyle.Short,
          )
          .setRequired(false)
          .setMaxLength(field.type === "json" ? 4000 : 400)
          .setPlaceholder(cut(field.description ?? "", 100))
          .setValue(
            value === undefined || value === null
              ? ""
              : field.type === "json"
                ? JSON.stringify(value, null, 2).slice(0, 4000)
                : String(value),
          ),
      ),
    );
}
