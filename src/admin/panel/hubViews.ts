import { DefaultPrefix } from "@lumi/module-kit";
import {
  type CardReply,
  type CardRow,
  createActionButton,
  makeEmptyCard,
  row,
  settingRow,
  settingsCard,
} from "@lumi/ui";
import {
  type ActionRowBuilder,
  ButtonStyle,
  type MessageActionRowComponentBuilder,
} from "discord.js";
import type { BotServices } from "../../core/contracts.js";
import { formatPermitNodes } from "../../core/permitNodes.js";
import { renderAddonPanel } from "./addonViews.js";
import {
  guildIcon,
  type HubInteraction,
  type HubView,
  navigationRow,
} from "./common.js";
import { moduleStates, renderModules } from "./moduleList.js";

function currentPrefix(settings: Record<string, unknown>): string {
  return typeof settings.prefix === "string" && settings.prefix.length > 0
    ? settings.prefix
    : DefaultPrefix;
}

const count = (value: number): string => value.toLocaleString("en-US");

async function renderHome(
  interaction: HubInteraction,
  services: BotServices,
): Promise<CardReply> {
  const guildId = interaction.guildId!;
  const client = interaction.client;
  const allModules = services.moduleLoader.listGlobal();
  const modules = allModules.filter((module) => module.origin === "bundled");
  const states = await moduleStates(services, guildId, modules);
  const enabled = modules.filter(
    (module) => states.get(module.name) ?? false,
  ).length;
  const settings = await services.configService.getAll(guildId);
  const prefix = currentPrefix(settings);
  const members =
    interaction.guild?.memberCount ??
    interaction.guild?.members.cache.size ??
    0;

  return settingsCard(
    `${client.user?.username ?? "Lumi"} control panel`,
    "Modules, permits, and settings for this server.",
    [
      {
        label: "Status",
        rows: [
          { label: "Modules", value: `${enabled} of ${modules.length} enabled` },
          { label: "Members", value: count(members) },
          { label: "Prefix", value: `\`${prefix}\`` },
        ],
      },
      {
        label: "Sections",
        rows: [
          {
            label: "Modules",
            value: "turn features on or off and edit their settings",
          },
          {
            label: "Permissions",
            value: "grant or deny single permission nodes",
          },
          {
            label: "Add-ons",
            value: "install modules from a git repository",
          },
        ],
      },
    ],
    [navigationRow("home")],
    {
      breadcrumbs: ["Hub"],
      thumbnailUrl: guildIcon(interaction),
    },
  );
}

export async function renderSettings(
  interaction: HubInteraction,
  services: BotServices,
): Promise<CardReply> {
  const guildId = interaction.guildId!;
  const settings = await services.configService.getAll(guildId);
  const prefix = currentPrefix(settings);
  const enforcePermits = settings.enforcePermits === true;

  const sections = [
    settingRow(
      [
        `**Command prefix** — \`${prefix}\``,
        "-# Prefix commands run alongside slash commands.",
      ],
      {
        customId: "lumi:setprefix",
        label: "Edit",
        style: ButtonStyle.Primary,
      },
    ),
    settingRow(
      [
        `**Enforce permits** — ${enforcePermits ? "On" : "Off"}`,
        "-# When on, Administrator and Manage Server no longer bypass permits.",
      ],
      {
        customId: "lumi:toggleenforce",
        label: enforcePermits ? "Turn off" : "Turn on",
        style: enforcePermits ? ButtonStyle.Secondary : ButtonStyle.Success,
      },
    ),
  ];

  const rows: ActionRowBuilder<MessageActionRowComponentBuilder>[] = [
    navigationRow("settings"),
    row(
      createActionButton({
        customId: "lumi:setreset",
        label: "Reset prefix",
        style: ButtonStyle.Secondary,
        disabled: prefix === DefaultPrefix,
      }),
    ),
  ];

  return settingsCard(
    "Server settings",
    "Command prefix and server-wide switches.",
    [],
    rows,
    {
      breadcrumbs: ["Hub", "Settings"],
      thumbnailUrl: guildIcon(interaction),
      footer: `Default prefix · \`${DefaultPrefix}\``,
      blocks: sections,
    },
  );
}

async function renderPermits(
  interaction: HubInteraction,
  services: BotServices,
): Promise<CardReply> {
  const guildId = interaction.guildId!;
  const permits = await services.permits.listPermits(guildId);
  const denies = permits.filter((permit) => permit.polarity === "Deny").length;
  const shown = permits.slice(0, 5);
  const chrome = {
    breadcrumbs: ["Hub", "Permissions"],
    thumbnailUrl: guildIcon(interaction),
  };

  const manageRow = row(
    createActionButton({
      customId: "lumi:permitpanel",
      label: "Manage permits",
      style: ButtonStyle.Primary,
    }),
  );

  if (permits.length === 0) {
    return makeEmptyCard(
      "Permissions",
      "No permits are configured. Everyone falls back to their roles and Discord permissions.",
      "Create one with `/permit create`.",
      {
        ...chrome,
        actionRows: [navigationRow("permits"), manageRow],
        separatorAboveActionRows: true,
      },
    );
  }

  const rows: CardRow[] = shown.map((permit) => ({
    label: `#${permit.number} ${permit.name}`,
    value: `${permit.polarity === "Deny" ? "denies" : "grants"} ${formatPermitNodes(permit.nodes, 2)}${permit.builtin ? " · built-in" : ""}`,
  }));

  return settingsCard(
    "Permissions",
    "Permits grant or deny specific permission nodes per user, role, or channel.",
    [{ label: "Configured", rows }],
    [navigationRow("permits"), manageRow],
    {
      ...chrome,
      footer: `${permits.length} permits · ${denies} deny`,
    },
  );
}

export function renderHubPanel(
  view: HubView,
  interaction: HubInteraction,
  services: BotServices,
  notice?: string,
): Promise<CardReply> {
  switch (view) {
    case "modules":
      return renderModules(interaction, services, 0, notice);
    case "settings":
      return renderSettings(interaction, services);
    case "permits":
      return renderPermits(interaction, services);
    case "addons":
      return renderAddonPanel(interaction, services, { kind: "home" });
    default:
      return renderHome(interaction, services);
  }
}
