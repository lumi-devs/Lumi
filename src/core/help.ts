import { DefaultPrefix } from "@lumi/module-kit";
import type { ModuleLoader } from "@lumi/module-runtime";
import type { PermitRepository } from "@lumi/permits";
import {
  hasAdminAccess,
  hasPermitAccess,
  isBotOwner,
  roleIdsFrom,
} from "@lumi/permits";
import * as ui from "@lumi/ui";
import {
  type AnySelectMenuInteraction,
  type ButtonInteraction,
  ButtonStyle,
  type ChatInputCommandInteraction,
  MessageFlags,
  SlashCommandBuilder,
} from "discord.js";
import type { ConfigService } from "./ConfigService.js";
import type { BuiltinCommandDefinition, CommandRegistry } from "./modules.js";

interface HelpOptions {
  registry: CommandRegistry;
  loader: Pick<ModuleLoader, "getModule" | "isEnabled" | "listGlobal">;
  permits: PermitRepository;
  configService: ConfigService;
}

export interface HelpCommand {
  readonly name: string;
  readonly description: string;
}

export interface HelpEntry {
  readonly name: string;
  readonly displayName: string;
  readonly emoji: string;
  readonly purpose: string;
  readonly category: string;
  readonly enabled: boolean;
  readonly commands: readonly HelpCommand[];
}

export interface HelpCategoryPage {
  readonly category: string;
  readonly items: readonly HelpEntry[];
}

export interface HelpCatalogue {
  readonly entries: readonly HelpEntry[];
  readonly pages: readonly HelpCategoryPage[];
  readonly categoryNames: readonly string[];
  readonly enabledModules: number;
  readonly totalModules: number;
  readonly prefix: string | null;
  readonly thumbnailUrl?: string | undefined;
}

type HelpInteraction =
  | ChatInputCommandInteraction
  | ButtonInteraction
  | AnySelectMenuInteraction;

export const CoreCategory = "Core";
const CoreKey = "__core";
const ModulesPerPage = 3;
const CommandsPerPage = 5;

const purposeOf = (text: string, limit = 96): string => {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length === 0) return "No description";
  const stop = clean.indexOf(". ");
  const base = stop > 0 ? clean.slice(0, stop + 1) : clean;
  return base.length > limit ? `${base.slice(0, limit - 1)}…` : base;
};

const plural = (count: number, word: string): string =>
  `${count} ${word}${count === 1 ? "" : "s"}`;

const clampPage = (page: number, total: number): number =>
  Math.max(0, Math.min(Math.trunc(page) || 0, Math.max(0, total - 1)));

export function helpModuleLines(entry: HelpEntry): string[] {
  const marker = entry.enabled ? entry.emoji : ui.statusGlyph("disabled");
  const count =
    entry.commands.length > 0
      ? ` · ${plural(entry.commands.length, "command")}`
      : "";
  return [`${marker} **${entry.displayName}**${count}`, `-# ${entry.purpose}`];
}

export function cataloguePages(
  entries: readonly HelpEntry[],
): HelpCategoryPage[] {
  const groups = new Map<string, HelpEntry[]>();
  for (const entry of entries) {
    const group = groups.get(entry.category);
    if (group) group.push(entry);
    else groups.set(entry.category, [entry]);
  }

  const names = [...groups.keys()].sort((left, right) => {
    if (left === CoreCategory) return -1;
    if (right === CoreCategory) return 1;
    return left.localeCompare(right);
  });

  const pages: HelpCategoryPage[] = [];
  for (const category of names) {
    const items = [...(groups.get(category) ?? [])].sort((left, right) =>
      left.displayName.localeCompare(right.displayName),
    );
    const chunks = Math.max(1, Math.ceil(items.length / ModulesPerPage));
    for (let chunk = 0; chunk < chunks; chunk++) {
      pages.push({
        category,
        items: items.slice(
          chunk * ModulesPerPage,
          (chunk + 1) * ModulesPerPage,
        ),
      });
    }
  }
  return pages;
}

export function commandPages(
  commands: readonly HelpCommand[],
): HelpCommand[][] {
  const pages: HelpCommand[][] = [];
  for (let index = 0; index < commands.length; index += CommandsPerPage) {
    pages.push(commands.slice(index, index + CommandsPerPage));
  }
  return pages;
}

const actorFor = (interaction: HelpInteraction) => {
  const guildId = interaction.guildId;
  return {
    guildId: guildId ?? null,
    userId: interaction.user.id,
    roleIds: roleIdsFrom(interaction.member, guildId ?? ""),
    channelId: interaction.channelId ?? null,
    guildOwnerId: interaction.guild?.ownerId ?? null,
  };
};

async function visibleCommands(
  options: HelpOptions,
  interaction: HelpInteraction,
): Promise<Map<string, HelpCommand[]>> {
  const { registry, loader, permits, configService } = options;
  const guildId = interaction.guildId;
  const deps = { permits, config: configService };
  const actor = actorFor(interaction);
  const access = { memberPermissions: interaction.memberPermissions ?? null };
  const grouped = new Map<string, HelpCommand[]>();

  const candidates = registry.all().filter((command) => {
    if (command.prefixOnly) return false;
    if (
      command.module &&
      (!guildId || !loader.isEnabled(guildId, command.module))
    ) {
      return false;
    }
    if (command.ownerOnly && !isBotOwner(interaction.user.id)) return false;
    return true;
  });

  const adminAllowed =
    guildId && candidates.some((command) => command.requiresAdmin)
      ? await hasAdminAccess(deps, actor, access)
      : false;

  const permitNodes = guildId
    ? Array.from(
        new Set(
          candidates
            .map((command) => command.requiredPermit)
            .filter((node): node is string => Boolean(node)),
        ),
      )
    : [];
  const permitAccess = new Map<string, boolean>();
  if (guildId && permitNodes.length > 0) {
    await Promise.all(
      permitNodes.map(async (node) => {
        permitAccess.set(
          node,
          await hasPermitAccess(deps, actor, node, access),
        );
      }),
    );
  }

  for (const command of candidates) {
    if (command.requiresAdmin && !adminAllowed) continue;
    if (
      command.requiredPermit &&
      !(guildId && permitAccess.get(command.requiredPermit))
    ) {
      continue;
    }

    const json = command.data.toJSON();
    const description =
      "description" in json && typeof json.description === "string"
        ? json.description
        : "";
    const key = command.module ?? CoreKey;
    const list = grouped.get(key) ?? [];
    list.push({ name: json.name, description });
    grouped.set(key, list);
  }

  for (const list of grouped.values()) {
    list.sort((left, right) => left.name.localeCompare(right.name));
  }
  return grouped;
}

async function buildCatalogue(
  options: HelpOptions,
  interaction: HelpInteraction,
): Promise<HelpCatalogue> {
  const commands = await visibleCommands(options, interaction);
  const entries: HelpEntry[] = [];

  for (const summary of interaction.guildId
    ? options.loader.listGlobal()
    : []) {
    const entryCommands = commands.get(summary.name) ?? [];
    const enabled = interaction.guildId
      ? options.loader.isEnabled(interaction.guildId, summary.name)
      : false;
    if (entryCommands.length === 0 && enabled) continue;
    entries.push({
      name: summary.name,
      displayName: summary.displayName,
      emoji: summary.emoji,
      purpose: purposeOf(summary.description),
      category: summary.category?.trim() || "Other",
      enabled,
      commands: entryCommands,
    });
  }

  const coreCommands = commands.get(CoreKey) ?? [];
  if (coreCommands.length > 0) {
    entries.unshift({
      name: CoreKey,
      displayName: "Core",
      emoji: "🧩",
      purpose: "Commands built into Lumi itself.",
      category: CoreCategory,
      enabled: true,
      commands: coreCommands,
    });
  }

  const pages = cataloguePages(entries);
  const settings = interaction.guildId
    ? await options.configService.getAll(interaction.guildId)
    : null;
  const prefix =
    typeof settings?.prefix === "string" && settings.prefix.length > 0
      ? settings.prefix
      : interaction.guildId
        ? DefaultPrefix
        : null;

  return {
    entries,
    pages,
    categoryNames: [...new Set(entries.map((entry) => entry.category))],
    enabledModules: entries.filter((entry) => entry.enabled).length,
    totalModules: entries.length,
    prefix,
    thumbnailUrl: interaction.guild?.iconURL({ size: 128 }) ?? undefined,
  };
}

const stackCards = (...cards: readonly ui.CardReply[]): ui.CardReply => ({
  flags: MessageFlags.IsComponentsV2,
  components: cards.flatMap((card) => card.components),
  allowedMentions: { parse: [] },
});

function summaryCard(catalogue: HelpCatalogue): ui.CardReply {
  const rows: ui.CardRow[] = [
    {
      label: "Modules",
      value: `${catalogue.enabledModules} enabled of ${catalogue.totalModules}`,
    },
    {
      label: "Categories",
      value: String(catalogue.categoryNames.length),
    },
  ];
  if (catalogue.prefix) {
    rows.push({ label: "Prefix", value: `\`${catalogue.prefix}\`` });
  }

  return ui.makeCard("info", "Help", [{ rows }], {
    subtitle:
      "Commands you can use here, grouped by module. Pick a category, then open a module.",
    footer:
      catalogue.totalModules === 0 ? "No modules are installed." : undefined,
    thumbnailUrl: catalogue.thumbnailUrl,
  });
}

function categoryActions(
  catalogue: HelpCatalogue,
  pageIndex: number,
): ui.Row[] {
  const actions: ui.Row[] = [];
  if (catalogue.categoryNames.length > 1) {
    const firstPageOfCategory = new Map<string, number>();
    for (const [index, page] of catalogue.pages.entries()) {
      if (!firstPageOfCategory.has(page.category)) {
        firstPageOfCategory.set(page.category, index);
      }
    }
    actions.push(
      ui.row(
        ui.createStringSelectMenu({
          customId: "help:goto",
          placeholder: "Jump to a category",
          options: catalogue.categoryNames.slice(0, 25).map((name) => ({
            label: name,
            value: String(firstPageOfCategory.get(name) ?? 0),
            description: plural(
              catalogue.entries.filter((entry) => entry.category === name)
                .length,
              "module",
            ),
            default: catalogue.pages[pageIndex]?.category === name,
          })),
        }),
      ),
    );
  }
  if (catalogue.pages.length > 1) {
    actions.push(
      ui.createPaginationRow({
        customIdPrefix: "help:page",
        currentPage: pageIndex,
        totalPages: catalogue.pages.length,
      }),
    );
  }
  return actions;
}

export function renderCatalogue(
  catalogue: HelpCatalogue,
  requestedPage: number,
): ui.CardReply {
  const pages = catalogue.pages;
  if (pages.length === 0) {
    return ui.makeEmptyCard(
      "Help",
      "No commands are available to you here.",
      "Ask an admin to enable a module with `/lumi`, or check the docs.",
      { thumbnailUrl: catalogue.thumbnailUrl },
    );
  }

  const pageIndex = clampPage(requestedPage, pages.length);
  const page = pages[pageIndex]!;
  const inCategory = catalogue.entries.filter(
    (entry) => entry.category === page.category,
  );
  const pagesBefore = pages
    .slice(0, pageIndex)
    .filter((candidate) => candidate.category === page.category).length;
  const start = pagesBefore * ModulesPerPage + 1;
  const end = start + page.items.length - 1;
  const context =
    inCategory.length > page.items.length
      ? `Modules ${start}–${end} of ${inCategory.length} in this category.`
      : plural(inCategory.length, "module");

  const categoryCard = ui.settingsCard(
    page.category === CoreCategory ? "Core commands" : page.category,
    context,
    [],
    categoryActions(catalogue, pageIndex),
    {
      blocks: page.items.map((entry) =>
        ui.settingRow(helpModuleLines(entry), {
          customId: `help:open:${entry.name}:${pageIndex}`,
          label: "Open",
          style: ButtonStyle.Secondary,
        }),
      ),
      footer:
        pages.length > 1
          ? ui.formatPageFooter(pageIndex, pages.length)
          : undefined,
    },
  );

  return stackCards(summaryCard(catalogue), categoryCard);
}

export function renderModuleHelp(
  entry: HelpEntry,
  cataloguePage: number,
  commandPage: number,
): ui.CardReply {
  const back = ui.row(
    ui.createBackButton(`help:page:${Math.max(0, cataloguePage)}`, "Back to help"),
  );

  if (!entry.enabled) {
    return ui.settingsCard(
      `${ui.statusGlyph("disabled")} ${entry.displayName}`,
      entry.purpose,
      [
        {
          rows: [
            "This module is turned off on this server, so its commands are hidden.",
            "An admin can turn it on in `/lumi` → Modules.",
          ],
        },
      ],
      [back],
      { accent: "muted" },
    );
  }

  const pages = commandPages(entry.commands);
  if (pages.length === 0) {
    return ui.makeEmptyCard(
      `${entry.emoji} ${entry.displayName}`,
      "No commands in this module are available to you.",
      "A permit may be needed. Ask an admin to check `/permit`.",
      { actionRows: [back], separatorAboveActionRows: true },
    );
  }

  const pageIndex = clampPage(commandPage, pages.length);
  const commands = pages[pageIndex]!;
  const actions = [back];
  if (pages.length > 1) {
    actions.push(
      ui.createPaginationRow({
        customIdPrefix: `help:commands:${entry.name}:${Math.max(0, cataloguePage)}`,
        currentPage: pageIndex,
        totalPages: pages.length,
      }),
    );
  }

  return ui.settingsCard(
    `${entry.emoji} ${entry.displayName}`,
    entry.purpose,
    [
      {
        rows: commands.map((command) => ({
          label: `/${command.name}`,
          value: command.description || "No description",
        })),
      },
    ],
    actions,
    {
      footer:
        pages.length > 1
          ? ui.formatPageFooter(
              pageIndex,
              pages.length,
              plural(entry.commands.length, "command"),
            )
          : plural(entry.commands.length, "command"),
    },
  );
}

export function createHelpCommand(
  options: HelpOptions,
): BuiltinCommandDefinition {
  return {
    data: new SlashCommandBuilder()
      .setName("help")
      .setDescription("Browse the command catalogue"),
    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
      const catalogue = await buildCatalogue(options, interaction);
      await interaction.reply(ui.ephemeralCard(renderCatalogue(catalogue, 0)));
    },
  };
}

export async function handleHelpComponent(
  interaction: ButtonInteraction | AnySelectMenuInteraction,
  options: HelpOptions,
): Promise<boolean> {
  const id = interaction.customId;
  if (!id.startsWith("help:")) return false;

  const [, action, target, extra, extra2] = id.split(":");
  if (
    action !== "goto" &&
    action !== "page" &&
    action !== "open" &&
    action !== "commands"
  ) {
    return false;
  }

  const catalogue = await buildCatalogue(options, interaction);

  if (action === "goto") {
    const page = Number((interaction as AnySelectMenuInteraction).values[0]);
    await interaction.update(
      renderCatalogue(catalogue, Number.isFinite(page) ? page : 0),
    );
    return true;
  }

  if (action === "page") {
    const requested =
      target === "prev" || target === "next"
        ? Number(extra ?? 0) || 0
        : Number(target ?? 0) || 0;
    await interaction.update(renderCatalogue(catalogue, requested));
    return true;
  }

  if (action === "open") {
    const entry = catalogue.entries.find((item) => item.name === target);
    if (!entry) {
      await interaction.update(
        renderCatalogue(catalogue, Number(extra ?? 0) || 0),
      );
      return true;
    }
    await interaction.update(renderModuleHelp(entry, Number(extra ?? 0) || 0, 0));
    return true;
  }

  if (action === "commands") {
    const entry = catalogue.entries.find((item) => item.name === target);
    if (!entry) {
      await interaction.update(renderCatalogue(catalogue, 0));
      return true;
    }
    const paged = extra2 === "prev" || extra2 === "next";
    const requested = paged
      ? Number(id.split(":")[5] ?? 0) || 0
      : Number(extra2 ?? 0) || 0;
    await interaction.update(
      renderModuleHelp(entry, Number(extra ?? 0) || 0, requested),
    );
    return true;
  }

  return false;
}
