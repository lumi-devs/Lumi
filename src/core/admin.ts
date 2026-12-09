import { DefaultPrefix } from "@lumi/module-kit";
import type { ModuleLoader } from "@lumi/module-runtime";
import {
  hasAdminAccess,
  hasPermitAccess,
  isBotOwner,
  type PermitRepository,
  roleIdsFrom,
} from "@lumi/permits";
import * as ui from "@lumi/ui";
import {
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  SlashCommandBuilder,
} from "discord.js";
import type { ConfigService } from "./ConfigService.js";
import type { BuiltinCommandDefinition, CommandRegistry } from "./modules.js";

interface AdminOptions {
  registry: CommandRegistry;
  loader: Pick<ModuleLoader, "getModule" | "isEnabled" | "listGlobal">;
  permits: PermitRepository;
  configService: ConfigService;
}

type AdminInteraction = ChatInputCommandInteraction | ButtonInteraction;

interface AdminEntry {
  group: string;
  invocation: string;
  description: string;
  requirement: string;
}

const CommandsPerPage = 8;
const OwnerGroup = "Bot owner";

const clip = (value: string, limit: number): string =>
  value.length > limit ? `${value.slice(0, limit - 1)}…` : value;

function actorFor(interaction: AdminInteraction) {
  const guildId = interaction.guildId ?? null;
  return {
    guildId,
    userId: interaction.user.id,
    roleIds: roleIdsFrom(interaction.member, guildId ?? ""),
    channelId: interaction.channelId ?? null,
    guildOwnerId: interaction.guild?.ownerId ?? null,
  };
}

async function collectEntries(
  options: AdminOptions,
  interaction: AdminInteraction,
): Promise<AdminEntry[]> {
  const { registry, loader, permits, configService } = options;
  const guildId = interaction.guildId;
  const deps = { permits, config: configService };
  const actor = actorFor(interaction);
  const access = { memberPermissions: interaction.memberPermissions ?? null };
  const groups = new Map<string, string>();
  for (const summary of loader.listGlobal()) {
    groups.set(summary.name, summary.displayName);
  }

  const candidates = registry.all().filter((command) => {
    const gated =
      command.ownerOnly || command.requiresAdmin || command.requiredPermit;
    if (!gated) return false;
    if (command.module && (!guildId || !loader.isEnabled(guildId, command.module))) {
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

  const entries: AdminEntry[] = [];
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
    const requirement = command.ownerOnly
      ? "Bot owners only"
      : command.requiredPermit
        ? `Permit ${command.requiredPermit}`
        : "Manage Server or admin permit";

    entries.push({
      group: command.ownerOnly
        ? OwnerGroup
        : command.module
          ? (groups.get(command.module) ?? command.module)
          : "Core",
      invocation: command.prefixOnly
        ? `,${json.name}`
        : `/${json.name}`,
      description,
      requirement,
    });
  }

  entries.sort((left, right) => {
    if (left.group !== right.group) {
      if (left.group === OwnerGroup) return 1;
      if (right.group === OwnerGroup) return -1;
      return left.group.localeCompare(right.group);
    }
    return left.invocation.localeCompare(right.invocation);
  });
  return entries;
}

function pageCount(entries: readonly AdminEntry[]): number {
  return Math.max(1, Math.ceil(entries.length / CommandsPerPage));
}

function renderPage(
  entries: readonly AdminEntry[],
  requestedPage: number,
  prefix: string,
): ui.CardReply {
  const totalPages = pageCount(entries);
  const page = Math.max(0, Math.min(Math.trunc(requestedPage) || 0, totalPages - 1));
  const visible = entries.slice(
    page * CommandsPerPage,
    (page + 1) * CommandsPerPage,
  );

  if (visible.length === 0) {
    return ui.makeEmptyCard(
      "Admin",
      "No admin commands are available to you here.",
      "You need Manage Server, an admin permit, or a bot owner role. Ask the server owner to grant access.",
    );
  }

  const rows = visible.map(
    (entry) =>
      `**${entry.invocation}** · ${entry.group}\n-# ${clip(entry.description, 120) || "No description"} · ${entry.requirement}`,
  );

  const actions =
    totalPages > 1
      ? [
          ui.createPaginationRow({
            customIdPrefix: "admin:page",
            currentPage: page,
            totalPages,
          }),
        ]
      : [];

  return ui.makeCard(
    "info",
    "Admin",
    [{ label: "Commands you can run", rows }],
    {
      subtitle:
        "Administrative commands available to you. Owner commands use the message prefix.",
      footer:
        totalPages > 1
          ? `${ui.formatPageFooter(page, totalPages, `${entries.length} commands`)} · Prefix ${prefix}`
          : `Prefix ${prefix}`,
      actionRows: actions,
    },
  );
}

async function settingsPrefix(
  configService: ConfigService,
  guildId: string | null,
): Promise<string> {
  if (!guildId) return DefaultPrefix;
  const settings = await configService.getAll(guildId).catch(() => null);
  return typeof settings?.prefix === "string" && settings.prefix.length > 0
    ? settings.prefix
    : DefaultPrefix;
}

export function createAdminCommand(options: AdminOptions): BuiltinCommandDefinition {
  return {
    data: new SlashCommandBuilder()
      .setName("admin")
      .setDescription("List the admin commands you can run"),
    async execute(interaction) {
      const entries = await collectEntries(options, interaction);
      const prefix = await settingsPrefix(options.configService, interaction.guildId);
      await interaction.reply(ui.ephemeralCard(renderPage(entries, 0, prefix)));
    },
  };
}

export async function handleAdminComponent(
  interaction: ButtonInteraction,
  options: AdminOptions,
): Promise<boolean> {
  if (!interaction.customId.startsWith("admin:page:")) return false;
  const page = Number(interaction.customId.split(":")[3] ?? 0);
  const entries = await collectEntries(options, interaction);
  const prefix = await settingsPrefix(options.configService, interaction.guildId);
  await interaction.update(
    renderPage(entries, Number.isFinite(page) ? page : 0, prefix),
  );
  return true;
}
