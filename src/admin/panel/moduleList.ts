import {
  type CardReply,
  createPaginationRow,
  createStringSelectMenu,
  formatPageFooter,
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
import {
  cut,
  guildIcon,
  type HubInteraction,
  navigationRow,
} from "./common.js";
import { isModuleFeatureEnabled } from "./moduleSettings.js";
import { ModulesPerPage, moduleItems } from "./modules.js";
import { paginate } from "./pages.js";

export async function moduleStates(
  services: BotServices,
  guildId: string,
  modules: readonly { name: string }[],
): Promise<Map<string, boolean>> {
  const entries = await Promise.all(
    modules.map(
      async (module) =>
        [
          module.name,
          await isModuleFeatureEnabled(services, guildId, module.name),
        ] as const,
    ),
  );
  return new Map(entries);
}

export async function renderModules(
  interaction: HubInteraction,
  services: BotServices,
  page = 0,
  notice?: string,
): Promise<CardReply> {
  const guildId = interaction.guildId!;
  const allModules = services.moduleLoader.listGlobal();
  const states = await moduleStates(services, guildId, allModules);
  const modules = moduleItems(allModules, (name) => states.get(name) ?? false);

  if (modules.length === 0) {
    return makeEmptyCard(
      "Modules",
      "No modules are loaded on this bot.",
      "Bot owners can install more from the Add-ons tab.",
      {
        breadcrumbs: ["Hub", "Modules"],
        thumbnailUrl: guildIcon(interaction),
        actionRows: [navigationRow("modules", interaction)],
        separatorAboveActionRows: true,
      },
    );
  }

  const {
    items: shown,
    page: currentPage,
    totalPages,
  } = paginate(modules, page, ModulesPerPage);

  const sections = shown.map((module, index) => {
    const previous = shown[index - 1];
    const status = `${module.enabled ? "Enabled" : "Disabled"}${
      module.origin === "addon" ? " · Add-on" : ""
    }`;
    const lines =
      !previous || previous.category !== module.category
        ? [
            `**${module.category}**`,
            `${module.emoji} **${module.displayName}** - ${status}\n-# ${cut(module.description || "No description", 80)}`,
          ]
        : [
            `${module.emoji} **${module.displayName}** - ${status}\n-# ${cut(module.description || "No description", 80)}`,
          ];
    return settingRow(lines, {
      customId: `lumi:modopen:${module.name}:0`,
      label: "Open",
      style: ButtonStyle.Primary,
    });
  });

  const rows: ActionRowBuilder<MessageActionRowComponentBuilder>[] = [];
  if (totalPages > 1) {
    const jumpOptions = Array.from({ length: totalPages }, (_, index) => {
      const first = modules[index * ModulesPerPage]!;
      const last =
        modules[
          Math.min(modules.length - 1, (index + 1) * ModulesPerPage - 1)
        ]!;
      const section =
        first.category === last.category
          ? first.category
          : `${first.category} → ${last.category}`;
      return {
        label: cut(`${section} · ${index + 1}/${totalPages}`, 100),
        value: String(index),
        description: cut(
          `Modules ${index * ModulesPerPage + 1}-${Math.min(modules.length, (index + 1) * ModulesPerPage)} of ${modules.length}`,
          100,
        ),
      };
    }).slice(0, 25);
    rows.push(
      row(
        createStringSelectMenu({
          customId: "lumi:mods:jump",
          placeholder: "Jump to a page",
          options: jumpOptions,
        }),
      ),
    );
    rows.push(
      createPaginationRow({
        customIdPrefix: "lumi:mods",
        currentPage,
        totalPages,
      }),
    );
  }

  const enabledCount = modules.filter((module) => module.enabled).length;

  return makeCard(
    undefined,
    "⚙️ Feature Modules",
    notice ? [`**${notice}**`] : [],
    {
      breadcrumbs: ["Hub", "Modules"],
      thumbnailUrl: guildIcon(interaction),
      footer: formatPageFooter(
        currentPage,
        totalPages,
        `${enabledCount} of ${modules.length} enabled`,
      ),
      blocks: sections,
      actionRows: [navigationRow("modules", interaction), ...rows],
      separatorAboveActionRows: true,
    },
  );
}
