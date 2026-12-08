import type { AddonFindingSummary, InstalledAddon } from "@lumi/downloader";
import { isBotOwner } from "@lumi/permits";
import {
  type CardReply,
  type CardRow,
  confirmCard,
  createActionButton,
  createBackButton,
  createPaginationRow,
  createStringSelectMenu,
  formatTimestamp,
  makeEmptyCard,
  row,
  settingRow,
  settingsCard,
  statusGlyph,
} from "@lumi/ui";
import {
  ActionRowBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import type { BotServices } from "../../core/contracts.js";
import { cut, guildIcon, type HubInteraction } from "./common.js";
import { isModuleFeatureEnabled } from "./moduleSettings.js";
import { ModulesPerPage } from "./modules.js";
import { paginate } from "./pages.js";

export type AddonView =
  | { kind: "home" }
  | { kind: "repos" }
  | { kind: "repo"; name: string }
  | { kind: "browse"; name: string; page: number }
  | { kind: "installed" }
  | { kind: "manage"; name: string }
  | { kind: "uninstall"; name: string }
  | { kind: "remove"; name: string }
  | { kind: "auto" };

const ReposPerPage = 25;
const IntervalChoices = [
  { label: "Every hour", value: "60" },
  { label: "Every 6 hours", value: "360" },
  { label: "Every 12 hours", value: "720" },
  { label: "Every day", value: "1440" },
  { label: "Every week", value: "10080" },
];

export function formatCommit(commit: string | null): string {
  return commit ? `\`${commit.slice(0, 7)}\`` : "unknown";
}

function pluralUnit(
  count: number,
  singular: string,
  plural = `${singular}s`,
): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function formatInterval(minutes: number): string {
  if (minutes % 10080 === 0) return pluralUnit(minutes / 10080, "week");
  if (minutes % 1440 === 0) return pluralUnit(minutes / 1440, "day");
  if (minutes % 60 === 0) return pluralUnit(minutes / 60, "hour");
  return pluralUnit(minutes, "minute");
}

export function healthGlyph(
  findings: AddonFindingSummary | undefined,
): string {
  if (!findings) return statusGlyph("enabled");
  if (findings.blocked > 0) return statusGlyph("failed");
  if (findings.advisory > 0) return statusGlyph("warning");
  return statusGlyph("enabled");
}

export function healthValue(
  findings: AddonFindingSummary | undefined,
): string {
  if (!findings) return "Not checked";
  if (findings.blocked > 0) {
    return `${pluralUnit(findings.blocked, "blocked finding")} · does not load`;
  }
  if (findings.advisory > 0) {
    return `${pluralUnit(findings.advisory, "advisory finding")} · loads`;
  }
  return "No findings";
}

export function addRepoModal(): ModalBuilder {
  return new ModalBuilder()
    .setCustomId("lumi:addon:addrepomodal")
    .setTitle("Add repository")
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId("url")
          .setLabel("HTTPS git URL")
          .setPlaceholder("https://github.com/owner/repo.git")
          .setMinLength(8)
          .setMaxLength(200)
          .setRequired(true)
          .setStyle(TextInputStyle.Short),
      ),
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId("name")
          .setLabel("Repository name (optional)")
          .setPlaceholder("Taken from the URL")
          .setMaxLength(64)
          .setRequired(false)
          .setStyle(TextInputStyle.Short),
      ),
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId("branch")
          .setLabel("Branch (blank for default)")
          .setMaxLength(64)
          .setRequired(false)
          .setStyle(TextInputStyle.Short),
      ),
    );
}

function homeRow(): ReturnType<typeof row> {
  return row(createBackButton("lumi:addon:home", "Back"));
}

function notOwnerCard(interaction: HubInteraction): CardReply {
  return settingsCard(
    "Add-ons",
    "Only bot owners can manage add-ons.",
    [
      {
        rows: [
          "Add your Discord user ID to `OWNER_IDS` and restart the bot to manage repositories and installs.",
        ],
      },
    ],
    [homeRow()],
    {
      accent: "warning",
      breadcrumbs: ["Hub", "Add-ons"],
      thumbnailUrl: guildIcon(interaction),
    },
  );
}

function findingsByName(
  findings: readonly AddonFindingSummary[],
): Map<string, AddonFindingSummary> {
  return new Map(findings.map((entry) => [entry.name, entry]));
}

function totalsOf(findings: readonly AddonFindingSummary[]): {
  blocked: number;
  advisory: number;
} {
  return {
    blocked: findings.reduce((sum, entry) => sum + entry.blocked, 0),
    advisory: findings.reduce((sum, entry) => sum + entry.advisory, 0),
  };
}

async function renderHome(
  interaction: HubInteraction,
  services: BotServices,
  notice?: string,
): Promise<CardReply> {
  const [repos, installed, auto, findings] = await Promise.all([
    services.addons.listRepos(),
    services.addons.listInstalled(),
    services.addons.getAutoUpdate(),
    services.addons.listFindings(),
  ]);
  const health = findingsByName(findings);
  const totals = totalsOf(findings);

  const sections = installed.slice(0, 5).map((addon) =>
    settingRow(
      [
        `${healthGlyph(health.get(addon.name))} **${addon.name}** · v${addon.version ?? "unknown"}`,
        `-# ${addon.repoName}${addon.pinned ? " · pinned" : ""}`,
      ],
      {
        customId: `lumi:addon:manageone:${addon.name}`,
        label: "Manage",
        style: ButtonStyle.Secondary,
      },
    ),
  );

  const controls = row(
    createActionButton({
      customId: "lumi:addon:repos",
      label: "Repositories",
      style: ButtonStyle.Secondary,
    }),
    createActionButton({
      customId: "lumi:addon:installed",
      label: "Installed",
      style: ButtonStyle.Secondary,
    }),
    createActionButton({
      customId: "lumi:addon:auto",
      label: "Auto-update",
      style: auto.enabled ? ButtonStyle.Success : ButtonStyle.Secondary,
    }),
  );

  const sectionsBody =
    installed.length === 0
      ? []
      : [
          {
            label: "Checks",
            rows: [
              totals.blocked > 0
                ? `**Blocked** — ${pluralUnit(totals.blocked, "finding")} stop ${totals.blocked === 1 ? "an add-on" : "add-ons"} from loading`
                : "**Blocked** — none",
              totals.advisory > 0
                ? `**Advisory** — ${pluralUnit(totals.advisory, "guideline finding")}`
                : "**Advisory** — none",
            ],
          },
        ];

  const autoLabel = auto.enabled
    ? `auto-update every ${formatInterval(auto.intervalMinutes)}`
    : "auto-update off";

  return settingsCard(
    "Add-ons",
    `${pluralUnit(repos.length, "repository", "repositories")} · ${pluralUnit(installed.length, "add-on")} installed · ${autoLabel}`,
    [...(notice ? [{ rows: [notice] }] : []), ...sectionsBody],
    [controls],
    {
      breadcrumbs: ["Hub", "Add-ons"],
      thumbnailUrl: guildIcon(interaction),
      footer:
        installed.length > 5
          ? `${installed.length} installed · showing 5`
          : undefined,
      blocks: sections,
    },
  );
}

async function renderRepos(
  interaction: HubInteraction,
  services: BotServices,
  notice?: string,
): Promise<CardReply> {
  const repos = await services.addons.listRepos();
  const chrome = {
    breadcrumbs: ["Hub", "Add-ons", "Repositories"],
    thumbnailUrl: guildIcon(interaction),
  };
  const actions = [
    row(
      createActionButton({
        customId: "lumi:addon:addrepo",
        label: "Add repository",
        style: ButtonStyle.Success,
      }),
      createBackButton("lumi:addon:home", "Back"),
    ),
  ];

  if (repos.length === 0) {
    return makeEmptyCard(
      "Repositories",
      "No git repositories are tracked.",
      "Add one with **Add repository** below.",
      { ...chrome, actionRows: actions, separatorAboveActionRows: true },
    );
  }

  const select = row(
    createStringSelectMenu({
      customId: "lumi:addon:repo",
      placeholder: "Select a repository",
      options: repos.slice(0, ReposPerPage).map((repo) => ({
        label: repo.name,
        value: repo.name,
        description: `${repo.branch ?? "default branch"} · ${formatCommit(repo.commit)} · ${repo.installed} installed`,
      })),
    }),
  );

  return settingsCard(
    "Repositories",
    `${pluralUnit(repos.length, "repository", "repositories")} tracked. Select one to browse its add-ons.`,
    notice ? [{ rows: [notice] }] : [],
    [select, ...actions],
    chrome,
  );
}

async function renderRepo(
  interaction: HubInteraction,
  services: BotServices,
  name: string,
  notice?: string,
): Promise<CardReply> {
  const repo = (await services.addons.listRepos()).find(
    (entry) => entry.name === name,
  );
  if (!repo) {
    return makeEmptyCard(
      "Repository",
      "That repository is no longer tracked.",
      "Open Repositories to pick another one.",
      {
        breadcrumbs: ["Hub", "Add-ons", "Repositories"],
        thumbnailUrl: guildIcon(interaction),
        actionRows: [row(createBackButton("lumi:addon:repos", "Back"))],
        separatorAboveActionRows: true,
      },
    );
  }

  const rows: CardRow[] = [
    { label: "URL", value: `\`${repo.url}\`` },
    { label: "Branch", value: repo.branch ?? "Default" },
    { label: "Commit", value: formatCommit(repo.commit) },
    { label: "Installed add-ons", value: String(repo.installed) },
  ];

  return settingsCard(
    repo.name,
    "Repository tracked for browsing and installs.",
    [...(notice ? [{ rows: [notice] }] : []), { label: "Details", rows }],
    [
      row(
        createActionButton({
          customId: `lumi:addon:browse:${repo.name}:0`,
          label: "Browse",
          style: ButtonStyle.Primary,
        }),
        createActionButton({
          customId: `lumi:addon:update:${repo.name}`,
          label: "Update",
          style: ButtonStyle.Secondary,
        }),
        createActionButton({
          customId: `lumi:addon:remove:${repo.name}`,
          label: "Remove",
          style: ButtonStyle.Danger,
          disabled: repo.installed > 0,
        }),
        createBackButton("lumi:addon:repos", "Back"),
      ),
    ],
    {
      breadcrumbs: ["Hub", "Add-ons", "Repositories", repo.name],
      thumbnailUrl: guildIcon(interaction),
      footer:
        repo.installed > 0
          ? "Remove is blocked while add-ons from this repository are installed."
          : undefined,
    },
  );
}

async function renderBrowse(
  interaction: HubInteraction,
  services: BotServices,
  name: string,
  page: number,
  notice?: string,
): Promise<CardReply> {
  const modules = await services.addons.listRepoModules(name).catch(() => []);
  const {
    items,
    page: current,
    totalPages,
  } = paginate(modules, page, ModulesPerPage);

  const chrome = {
    breadcrumbs: ["Hub", "Add-ons", "Repositories", name],
    thumbnailUrl: guildIcon(interaction),
  };
  const actions = [
    ...(totalPages > 1
      ? [
          createPaginationRow({
            customIdPrefix: `lumi:addon:browse:${name}`,
            currentPage: current,
            totalPages,
          }),
        ]
      : []),
    row(
      createActionButton({
        customId: `lumi:addon:view:${name}`,
        label: "Repository",
        style: ButtonStyle.Secondary,
      }),
      createBackButton("lumi:addon:repos", "All repositories"),
    ),
  ];

  if (modules.length === 0) {
    return makeEmptyCard(
      "No add-ons found",
      `**${name}** has no folders with a valid manifest.`,
      "Update the repository and browse again.",
      { ...chrome, actionRows: actions.slice(-1), separatorAboveActionRows: true },
    );
  }

  return settingsCard(
    name,
    `${modules.length} add-ons in this repository · page ${current + 1} of ${totalPages}`,
    notice ? [{ rows: [notice] }] : [],
    actions,
    {
      ...chrome,
      blocks: items.map((module) =>
        settingRow(
          [
            `${module.emoji} **${module.displayName}** · v${module.version}`,
            `-# ${cut(module.description, 120)}`,
          ],
          module.installed
            ? {
                customId: "lumi:addon:installed",
                label: "Installed",
                disabled: true,
              }
            : {
                customId: `lumi:addon:install:${name}:${module.name}`,
                label: "Install",
                style: ButtonStyle.Success,
              },
        ),
      ),
    },
  );
}

function addonRow(addon: InstalledAddon, health?: AddonFindingSummary) {
  return {
    label: addon.pinned ? `${addon.name} (pinned)` : addon.name,
    value: `v${addon.version ?? "unknown"} · ${addon.repoName} · ${healthValue(health)}`,
  };
}

async function renderInstalled(
  interaction: HubInteraction,
  services: BotServices,
  notice?: string,
): Promise<CardReply> {
  const [installed, findings] = await Promise.all([
    services.addons.listInstalled(),
    services.addons.listFindings(),
  ]);
  const health = findingsByName(findings);
  const chrome = {
    breadcrumbs: ["Hub", "Add-ons", "Installed"],
    thumbnailUrl: guildIcon(interaction),
  };
  const actions = [
    row(
      createActionButton({
        customId: "lumi:addon:repos",
        label: "Repositories",
        style: ButtonStyle.Secondary,
      }),
      createBackButton("lumi:addon:home", "Back"),
    ),
  ];

  if (installed.length === 0) {
    return makeEmptyCard(
      "Installed",
      "No add-ons are installed.",
      "Browse a tracked repository and install a module.",
      { ...chrome, actionRows: actions, separatorAboveActionRows: true },
    );
  }

  const select = row(
    createStringSelectMenu({
      customId: "lumi:addon:manage",
      placeholder: "Manage an add-on",
      options: installed.slice(0, 25).map((addon) => ({
        label: addon.name,
        value: addon.name,
        description: `v${addon.version ?? "?"} · ${addon.repoName}${addon.pinned ? " · pinned" : ""}`,
      })),
    }),
  );

  const rows: CardRow[] = installed
    .slice(0, 5)
    .map((addon) => addonRow(addon, health.get(addon.name)));

  return settingsCard(
    "Installed",
    `${pluralUnit(installed.length, "add-on")} installed on this bot.`,
    [...(notice ? [{ rows: [notice] }] : []), { label: "Add-ons", rows }],
    [select, ...actions],
    {
      ...chrome,
      footer:
        installed.length > 5
          ? `${installed.length} installed · showing 5`
          : undefined,
    },
  );
}

async function renderManage(
  interaction: HubInteraction,
  services: BotServices,
  name: string,
  notice?: string,
): Promise<CardReply> {
  const [installed, findings] = await Promise.all([
    services.addons.listInstalled(),
    services.addons.listFindings(),
  ]);
  const addon = installed.find((entry) => entry.name === name);
  if (!addon) {
    return makeEmptyCard(
      "Add-on",
      "That add-on is no longer installed.",
      "Open Installed to pick another one.",
      {
        breadcrumbs: ["Hub", "Add-ons", "Installed"],
        thumbnailUrl: guildIcon(interaction),
        actionRows: [row(createBackButton("lumi:addon:installed", "Back"))],
        separatorAboveActionRows: true,
      },
    );
  }

  const health = findings.find((entry) => entry.name === name);
  const enabled = await isModuleFeatureEnabled(
    services,
    interaction.guildId!,
    addon.name,
  );

  const rows: CardRow[] = [
    { label: "Commit", value: formatCommit(addon.commit) },
    {
      label: "Pinned",
      value: addon.pinned ? "Yes · excluded from updates" : "No",
    },
    {
      label: "Installed",
      value: formatTimestamp(addon.installedAt, "R"),
    },
    {
      label: "Checks",
      value: `${healthValue(health)}${health?.reasons.length ? `\n-# ${cut(health.reasons[0] ?? "", 90)}` : ""}`,
    },
  ];

  return settingsCard(
    `${healthGlyph(health)} ${addon.name}`,
    `${addon.repoName} · v${addon.version ?? "unknown"}`,
    [...(notice ? [{ rows: [notice] }] : []), { label: "Details", rows }],
    [
      row(
        createActionButton({
          customId: `lumi:modopen:${addon.name}:0`,
          label: "Settings",
          style: ButtonStyle.Primary,
        }),
        createActionButton({
          customId: `lumi:addon:toggle:${addon.name}`,
          label: enabled ? "Disable" : "Enable",
          style: enabled ? ButtonStyle.Secondary : ButtonStyle.Success,
        }),
        createActionButton({
          customId: `lumi:addon:pin:${addon.name}`,
          label: addon.pinned ? "Unpin" : "Pin",
          style: ButtonStyle.Secondary,
        }),
        createActionButton({
          customId: `lumi:addon:uninstall:${addon.name}`,
          label: "Uninstall",
          style: ButtonStyle.Danger,
        }),
      ),
      row(createBackButton("lumi:addon:installed", "Back")),
    ],
    {
      accent: enabled ? "info" : "muted",
      statusBadge: {
        status: enabled ? "enabled" : "disabled",
        label: enabled ? "Enabled" : "Disabled",
      },
      breadcrumbs: ["Hub", "Add-ons", "Installed", addon.name],
      thumbnailUrl: guildIcon(interaction),
    },
  );
}

function renderUninstallConfirm(addon: InstalledAddon): CardReply {
  return confirmCard(
    "Uninstall add-on",
    [
      `**${addon.name}** stops running and its commands disappear from this bot.`,
      "The repository copy is kept, so you can install it again.",
    ],
    {
      confirmId: `lumi:addon:uninstalldo:${addon.name}`,
      cancelId: `lumi:addon:manageone:${addon.name}`,
      danger: true,
      confirmLabel: "Uninstall",
      cancelLabel: "Cancel",
      footer: `${addon.repoName} · v${addon.version ?? "unknown"}`,
    },
  );
}

function renderRemoveConfirm(name: string): CardReply {
  return confirmCard(
    "Remove repository",
    [
      `The bot stops tracking **${name}** and deletes its cached copy.`,
      "No add-ons are installed from it, so nothing stops running.",
    ],
    {
      confirmId: `lumi:addon:removedo:${name}`,
      cancelId: `lumi:addon:view:${name}`,
      danger: true,
      confirmLabel: "Remove",
      cancelLabel: "Cancel",
    },
  );
}

async function renderAutoUpdate(
  interaction: HubInteraction,
  services: BotServices,
  notice?: string,
): Promise<CardReply> {
  const auto = await services.addons.getAutoUpdate();

  return settingsCard(
    "Auto-update",
    auto.enabled
      ? `On · every ${formatInterval(auto.intervalMinutes)}`
      : "Off · installed add-ons only change when you update them",
    [
      {
        rows: [
          ...(notice ? [notice] : []),
          {
            label: "Last check",
            value: auto.lastCheckedAt
              ? formatTimestamp(auto.lastCheckedAt, "R")
              : "Never",
          },
          "A failed update rolls back to the commit the bot was running.",
        ],
      },
    ],
    [
      row(
        createActionButton({
          customId: "lumi:addon:autotoggle",
          label: auto.enabled ? "Turn off" : "Turn on",
          style: auto.enabled ? ButtonStyle.Secondary : ButtonStyle.Success,
        }),
        createBackButton("lumi:addon:home", "Back"),
      ),
      row(
        createStringSelectMenu({
          customId: "lumi:addon:interval",
          placeholder: "Update interval",
          options: IntervalChoices,
        }),
      ),
    ],
    {
      breadcrumbs: ["Hub", "Add-ons", "Auto-update"],
      thumbnailUrl: guildIcon(interaction),
    },
  );
}

export async function renderAddonPanel(
  interaction: HubInteraction,
  services: BotServices,
  view: AddonView,
  notice?: string,
): Promise<CardReply> {
  if (!isBotOwner(interaction.user.id)) {
    return notOwnerCard(interaction);
  }

  switch (view.kind) {
    case "repos":
      return renderRepos(interaction, services, notice);
    case "repo":
      return renderRepo(interaction, services, view.name, notice);
    case "browse":
      return renderBrowse(interaction, services, view.name, view.page, notice);
    case "installed":
      return renderInstalled(interaction, services, notice);
    case "manage":
      return renderManage(interaction, services, view.name, notice);
    case "uninstall": {
      const addon = (await services.addons.listInstalled()).find(
        (entry) => entry.name === view.name,
      );
      return addon
        ? renderUninstallConfirm(addon)
        : makeEmptyCard(
            "Add-on",
            "That add-on is no longer installed.",
            "Open Installed to pick another one.",
            {
              thumbnailUrl: guildIcon(interaction),
              actionRows: [row(createBackButton("lumi:addon:installed", "Back"))],
              separatorAboveActionRows: true,
            },
          );
    }
    case "remove":
      return renderRemoveConfirm(view.name);
    case "auto":
      return renderAutoUpdate(interaction, services, notice);
    default:
      return renderHome(interaction, services, notice);
  }
}
