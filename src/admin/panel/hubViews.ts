import { DefaultPrefix } from "@lumi/module-kit";
import { isBotOwner } from "@lumi/permits";
import {
  type CardReply,
  createActionButton,
  createBackButton,
  makeCard,
  makeEmptyCard,
  row,
  settingRow,
} from "@lumi/ui";
import {
  type ActionRowBuilder,
  ButtonStyle,
  type MessageActionRowComponentBuilder,
} from "discord.js";
import type { BotServices } from "../../core/contracts.js";
import { getOwnerPolicy } from "../../core/ownerPolicy.js";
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

async function renderHome(
  interaction: HubInteraction,
  services: BotServices,
): Promise<CardReply> {
  const guildId = interaction.guildId!;
  const client = interaction.client;
  const modules = services.moduleLoader.listGlobal();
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

  return makeCard(
    undefined,
    `🤖 ${client.user?.username ?? "Lumi"} Control Panel`,
    [
      "Manage this server from one place: modules, permissions, and settings.",
      [
        `⚙️ **${enabled}** of **${modules.length}** modules enabled`,
        `👥 **${members.toLocaleString("en-US")}** members`,
        `💻 Prefix \`${prefix}\``,
      ].join("\n"),
      [
        "**Modules** - enable, disable, and configure features",
        "**Permissions** - permits and access overrides",
        "**Settings** - command prefix and server options",
        ...(isBotOwner(interaction.user.id)
          ? ["**Add-ons** - install and update add-on modules"]
          : []),
      ]
        .map((line) => `-# ${line}`)
        .join("\n"),
    ],
    {
      breadcrumbs: ["Hub"],
      thumbnailUrl: guildIcon(interaction),
      footer: "Select a tab below to continue.",
      actionRows: [navigationRow("home", interaction)],
      separatorAboveActionRows: true,
    },
  );
}

export async function renderSettings(
  interaction: HubInteraction,
  services: BotServices,
): Promise<CardReply> {
  const guildId = interaction.guildId!;
  const settings = await services.configService.getAll(guildId);
  const policy = await getOwnerPolicy(services.db);
  const prefix = policy.allowCustomPrefix
    ? currentPrefix(settings)
    : DefaultPrefix;
  const enforcePermits = settings.enforcePermits === true;
  const otherKeys = Object.keys(settings).filter(
    (key) => key !== "prefix" && key !== "enforcePermits",
  );

  const sections = [
    settingRow(
      [
        `💻 **Command Prefix** - \`${prefix}\``,
        policy.allowCustomPrefix
          ? "-# Prefix commands run alongside slash commands."
          : "-# Custom prefixes are disabled by the bot owner.",
      ],
      {
        customId: "lumi:setprefix",
        label: "Edit",
        emoji: "✏️",
        style: ButtonStyle.Primary,
        disabled: !policy.allowCustomPrefix,
      },
    ),
    settingRow(
      [
        `🎨 **Server Branding** - ${policy.allowServerBranding ? "Available" : "Disabled"}`,
        policy.allowServerBranding
          ? "-# Customize the bot's avatar, banner, and bio for this server."
          : "-# Server branding is disabled by the bot owner.",
      ],
      {
        customId: "lumi:branding:open",
        label: "Customize",
        emoji: "🎨",
        style: ButtonStyle.Primary,
        disabled: !policy.allowServerBranding,
      },
    ),
    settingRow(
      [
        `🛡️ **Enforce Permits** - ${enforcePermits ? "On" : "Off"}`,
        "-# When on, Administrator and Manage Server no longer bypass permits.",
      ],
      {
        customId: "lumi:toggleenforce",
        label: enforcePermits ? "On" : "Off",
        style: enforcePermits ? ButtonStyle.Success : ButtonStyle.Secondary,
      },
    ),
  ];

  const rows: ActionRowBuilder<MessageActionRowComponentBuilder>[] = [
    row(
      createBackButton("lumi:home", "Back"),
      createActionButton({
        customId: "lumi:setreset",
        label: "Reset Prefix",
        emoji: "↩️",
        style: ButtonStyle.Secondary,
        disabled: prefix === DefaultPrefix,
      }),
    ),
  ];

  return makeCard(
    undefined,
    "🏰 Server Settings",
    otherKeys.length
      ? [
          `**Stored settings:** ${otherKeys
            .slice(0, 20)
            .map((key) => `\`${key}\``)
            .join(", ")}`,
        ]
      : [],
    {
      blocks: sections,
      breadcrumbs: ["Hub", "Settings"],
      thumbnailUrl: guildIcon(interaction),
      footer: "Guild configuration",
      actionRows: rows,
      separatorAboveActionRows: true,
    },
  );
}

async function renderPermits(
  interaction: HubInteraction,
  services: BotServices,
): Promise<CardReply> {
  const guildId = interaction.guildId!;
  const permits = await services.permits.listPermits(guildId);
  const shown = permits.slice(0, 10);
  const lines = shown.map(
    (permit) =>
      `${permit.polarity === "Deny" ? "⛔" : "✅"} **#${permit.number} ${permit.name}**${permit.builtin ? " 🔒" : ""} - ${formatPermitNodes(permit.nodes, 2)}`,
  );

  const rows: ActionRowBuilder<MessageActionRowComponentBuilder>[] = [
    row(
      createActionButton({
        customId: "lumi:permitpanel",
        label: "Manage Permits",
        emoji: "🛡️",
        style: ButtonStyle.Primary,
      }),
    ),
    navigationRow("permits", interaction),
  ];

  if (permits.length === 0) {
    return makeEmptyCard(
      "Permissions",
      "No permits are configured yet. Every command uses its default access.",
      "Create one with `/permit create`.",
      {
        breadcrumbs: ["Hub", "Permissions"],
        thumbnailUrl: guildIcon(interaction),
        actionRows: rows,
        separatorAboveActionRows: true,
      },
    );
  }

  return makeCard(
    undefined,
    "🛡️ Permissions",
    [
      lines.join("\n"),
      permits.length > shown.length
        ? `-# ...and ${permits.length - shown.length} more. Open the permit editor to see all.`
        : null,
      "-# Permits grant or deny specific permission nodes per user, role, or channel.",
    ].filter((line): line is string => Boolean(line)),
    {
      breadcrumbs: ["Hub", "Permissions"],
      thumbnailUrl: guildIcon(interaction),
      footer: `${permits.length} permit(s)`,
      actionRows: rows,
      separatorAboveActionRows: true,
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
