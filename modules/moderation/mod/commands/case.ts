import { randomUUID } from "node:crypto";
import type {
  CommandDefinition,
  ComponentHandlerDefinition,
  ListenerDefinition,
  ModuleServices,
} from "@lumi/module-kit";
import { errorMessage, isSnowflake } from "@lumi/module-kit";
import { hasPermitAccess, permitActorFromInteraction } from "@lumi/permits";
import {
  type CardAccent,
  type CardReply,
  type CardRow,
  createPaginationRow,
  ephemeralCard,
  formatPageFooter,
  makeCard,
  makeEmptyCard,
  makeErrorCard,
  makeInfoCard,
  makeSuccessCard,
} from "@lumi/ui";
import {
  type ButtonInteraction,
  type Client,
  SlashCommandBuilder,
} from "discord.js";
import { replyError } from "../../../shared/replies.js";
import {
  type ArchivedFilter,
  CasePageSize,
  type CaseSearchFilters,
  caseTypeLabel,
  filterCases,
  isCaseArchived,
  loadTargetCases,
  type ModerationCaseRow,
  moderatorTags,
  paginateCases,
  parseDateBoundary,
  summarizeCases,
  withCaseArchiveFlag,
} from "../cases.js";
import { ModerationModuleName } from "../constants.js";

const CaseSearchSessionTtlMs = 15 * 60_000;
const CaseHistoryLimit = 20;
const CaseTypeChoices = [
  "ban",
  "unban",
  "kick",
  "timeout",
  "warn",
  "note",
  "softban",
  "quarantine",
  "unquarantine",
  "voice_mute",
  "unvoice_mute",
] as const;

interface CaseSearchSession {
  token: string;
  userId: string;
  targetId: string;
  targetTag: string;
  moderatorId?: string;
  type?: string;
  active: "active" | "closed" | "all";
  from?: string;
  to?: string;
  archived: ArchivedFilter;
}

function caseSearchKey(token: string): string {
  return `case-search:${token}`;
}

function caseLine(
  guildId: string,
  row: ModerationCaseRow,
  offset: number,
  moderatorTag: string,
): string {
  const reason = (row.reason ?? "No reason recorded").slice(0, 80);
  const timestamp = Math.floor(new Date(row.createdAt).getTime() / 1000);
  const when = Number.isFinite(timestamp)
    ? `<t:${timestamp}:R>`
    : "unknown time";
  const caseNumber = row.caseNumber ?? offset + 1;
  const state =
    row.active === false ? "closed" : isCaseArchived(row) ? "archived" : "active";
  const link =
    row.messageId && row.channelId
      ? ` · [message](https://discord.com/channels/${guildId}/${row.channelId}/${row.messageId})`
      : "";
  return `\`#${caseNumber}\` **${caseTypeLabel(row.type)}** — ${reason} · ${moderatorTag} · ${when} · ${state}${link}`;
}

async function viewCase(
  interaction: Parameters<CommandDefinition["execute"]>[0],
  services: ModuleServices,
): Promise<void> {
  const caseId = interaction.options.getInteger("id", true);
  const guildId = interaction.guildId!;

  const modCase = await services.db.moderation.findByNumber(guildId, caseId);

  if (!modCase) {
    await replyError(interaction, "Not found", `Case #${caseId} does not exist`);
    return;
  }

  const [moderator, target] = await Promise.all([
    interaction.client.users.fetch(modCase.moderatorId).catch(() => null),
    interaction.client.users.fetch(modCase.targetId).catch(() => null),
  ]);
  const createdAt = Math.floor(new Date(modCase.createdAt).getTime() / 1000);
  const updatedAt = Math.floor(new Date(modCase.updatedAt).getTime() / 1000);
  const caseType = caseTypeLabel(modCase.type);
  const rows: CardRow[] = [
    { label: "Target", value: target?.tag ?? "Unknown user" },
    { label: "Moderator", value: moderator?.tag ?? "Unknown moderator" },
    { label: "Reason", value: modCase.reason ?? "No reason recorded" },
  ];
  if (modCase.messageId && modCase.channelId) {
    rows.push({
      label: "Message",
      value: `[Jump to message](https://discord.com/channels/${guildId}/${modCase.channelId}/${modCase.messageId})`,
    });
  } else if (modCase.channelId) {
    rows.push({ label: "Channel", value: `<#${modCase.channelId}>` });
  }
  if (isCaseArchived(modCase)) {
    rows.push({ label: "Archive", value: "Archived (hidden from default lists)" });
  }

  const accent: CardAccent = modCase.active === false ? "muted" : "info";

  await interaction.reply(
    ephemeralCard(
      makeCard(accent, `Case #${modCase.caseNumber}`, [{ rows }], {
        subtitle: caseType,
        statusBadge: {
          status: modCase.active === false ? "closed" : "active",
          label: modCase.active === false ? "Closed" : "Active",
        },
        thumbnailUrl: target?.displayAvatarURL({ size: 128 }),
        footer:
          updatedAt > createdAt
            ? `Created <t:${createdAt}:F> · Updated <t:${updatedAt}:R>`
            : `Created <t:${createdAt}:F>`,
      }),
    ),
  );
}

async function editCase(
  interaction: Parameters<CommandDefinition["execute"]>[0],
  services: ModuleServices,
): Promise<void> {
  const caseId = interaction.options.getInteger("id", true);
  const reason = interaction.options.getString("reason", true).slice(0, 512);
  const guildId = interaction.guildId!;

  const updated = await services.db.moderation.amend(guildId, caseId, {
    reason,
  });
  if (!updated) {
    await replyError(interaction, "Not found", `Case #${caseId} does not exist`);
    return;
  }

  await interaction.reply(
    ephemeralCard(
      makeSuccessCard("Case updated", [
        {
          rows: [
            { label: "Case", value: `#${updated.caseNumber}` },
            { label: "Reason", value: reason },
          ],
        },
      ]),
    ),
  );
}

async function archiveCase(
  interaction: Parameters<CommandDefinition["execute"]>[0],
  services: ModuleServices,
  archived: boolean,
): Promise<void> {
  const caseNumber = interaction.options.getInteger("id", true);
  const guildId = interaction.guildId!;
  const modCase = await services.db.moderation.findByNumber(
    guildId,
    caseNumber,
  );
  if (!modCase) {
    await replyError(
      interaction,
      "Not found",
      `Case #${caseNumber} does not exist`,
    );
    return;
  }

  const alreadyArchived = isCaseArchived(modCase);
  if (alreadyArchived === archived) {
    await replyError(
      interaction,
      archived ? "Already archived" : "Not archived",
      `Case #${caseNumber} is ${archived ? "already archived" : "not archived"}.`,
    );
    return;
  }

  const updated = await services.db.moderation.amend(guildId, caseNumber, {
    metadata: withCaseArchiveFlag(
      modCase.metadata,
      archived,
      interaction.user.id,
    ),
  });
  if (!updated) {
    await replyError(
      interaction,
      "Archive failed",
      `Case #${caseNumber} could not be updated.`,
    );
    return;
  }

  await interaction.reply(
    ephemeralCard(
      makeSuccessCard(archived ? "Case archived" : "Case unarchived", [
        {
          rows: [
            { label: "Case", value: `#${updated.caseNumber}` },
            {
              label: "Visibility",
              value: archived
                ? "Hidden from default case lists; still searchable."
                : "Visible in default case lists.",
            },
          ],
        },
      ]),
    ),
  );
}

function filterSummary(session: CaseSearchSession): string {
  const parts = [`Target ${session.targetTag}`];
  if (session.moderatorId) parts.push(`moderator <@${session.moderatorId}>`);
  if (session.type) parts.push(session.type.toUpperCase());
  if (session.active !== "all") parts.push(session.active);
  if (session.archived !== "exclude") parts.push(`archived: ${session.archived}`);
  return parts.join(" · ");
}

async function searchRows(
  services: ModuleServices,
  guildId: string,
  session: CaseSearchSession,
): Promise<ModerationCaseRow[]> {
  const rows = await loadTargetCases(services, guildId, session.targetId);
  const filters: CaseSearchFilters = {
    targetId: session.targetId,
    ...(session.moderatorId ? { moderatorId: session.moderatorId } : {}),
    ...(session.type ? { type: session.type } : {}),
    ...(session.active === "all"
      ? {}
      : { active: session.active === "active" }),
    ...(session.from ? { from: new Date(session.from) } : {}),
    ...(session.to ? { to: new Date(session.to) } : {}),
    archived: session.archived,
  };
  return filterCases(rows, filters);
}

async function buildSearchCard(
  services: ModuleServices,
  client: Client,
  guildId: string,
  session: CaseSearchSession,
  pageIndex: number,
): Promise<CardReply> {
  const rows = await searchRows(services, guildId, session);
  const counts = summarizeCases(rows);
  const page = paginateCases(rows, pageIndex);

  if (rows.length === 0) {
    return makeEmptyCard(
      `🔎 Cases for ${session.targetTag}`,
      "No cases match those filters.",
      undefined,
      { footer: filterSummary(session) },
    );
  }

  const tags = await moderatorTags(client, page.items);
  const offset = (page.page - 1) * CasePageSize;
  const lines = page.items.map((row, index) =>
    caseLine(
      guildId,
      row,
      offset + index,
      tags.get(row.moderatorId) ?? row.moderatorId,
    ),
  );

  return makeCard("info", `🔎 Cases for ${session.targetTag}`, lines, {
    subtitle: filterSummary(session),
    footer: `${formatPageFooter(page.page - 1, page.totalPages, counts.total)} · ${counts.active} active · ${counts.archived} archived`,
    actionRows:
      page.totalPages > 1
        ? [
            createPaginationRow({
              customIdPrefix: `mod:casesearch:${session.token}`,
              currentPage: page.page - 1,
              totalPages: page.totalPages,
            }),
          ]
        : [],
    separatorAboveActionRows: true,
  });
}

async function searchCases(
  interaction: Parameters<CommandDefinition["execute"]>[0],
  services: ModuleServices,
): Promise<void> {
  const guildId = interaction.guildId!;
  const target = interaction.options.getUser("user", true);
  const moderator = interaction.options.getUser("moderator");
  const type = interaction.options.getString("type");
  const activeOption = interaction.options.getString("active");
  const active: "active" | "closed" | "all" =
    activeOption === "active" || activeOption === "closed"
      ? activeOption
      : "all";
  const fromRaw = interaction.options.getString("from");
  const toRaw = interaction.options.getString("to");
  const archivedOption = interaction.options.getString("archived");
  const archived: ArchivedFilter =
    archivedOption === "include" || archivedOption === "only"
      ? archivedOption
      : "exclude";
  const pageIndex = Math.max(
    0,
    (interaction.options.getInteger("page") ?? 1) - 1,
  );

  const from = fromRaw ? parseDateBoundary(fromRaw, false) : null;
  const to = toRaw ? parseDateBoundary(toRaw, true) : null;
  if ((fromRaw && !from) || (toRaw && !to)) {
    await replyError(
      interaction,
      "Invalid date",
      "Use `YYYY-MM-DD` or an ISO timestamp.",
    );
    return;
  }
  if (from && to && from.getTime() > to.getTime()) {
    await replyError(
      interaction,
      "Invalid range",
      "`from` must be before `to`.",
    );
    return;
  }

  const session: CaseSearchSession = {
    token: randomUUID(),
    userId: interaction.user.id,
    targetId: target.id,
    targetTag: target.tag,
    ...(moderator ? { moderatorId: moderator.id } : {}),
    ...(type ? { type } : {}),
    active,
    ...(from ? { from: from.toISOString() } : {}),
    ...(to ? { to: to.toISOString() } : {}),
    archived,
  };
  await services.data
    .guild(guildId)
    .set(caseSearchKey(session.token), session, {
      ttlMs: CaseSearchSessionTtlMs,
    });

  const card = await buildSearchCard(
    services,
    interaction.client,
    guildId,
    session,
    pageIndex,
  );
  await interaction.reply(ephemeralCard(card));
}

async function caseHistory(
  interaction: Parameters<CommandDefinition["execute"]>[0],
  services: ModuleServices,
): Promise<void> {
  const guildId = interaction.guildId!;
  const target = interaction.options.getUser("user", true);
  const rows = await loadTargetCases(services, guildId, target.id);
  const recent = rows.slice(0, CaseHistoryLimit);
  const tags = await moderatorTags(interaction.client, recent);

  if (rows.length === 0) {
    await interaction.reply(
      ephemeralCard(
        makeEmptyCard(
          `🕘 History for ${target.tag}`,
          "No moderation cases for this user.",
        ),
      ),
    );
    return;
  }

  const lines = recent.map((row) => {
    const timestamp = Math.floor(new Date(row.createdAt).getTime() / 1000);
    const when = Number.isFinite(timestamp) ? `<t:${timestamp}:f>` : "unknown";
    const reason = (row.reason ?? "No reason recorded").slice(0, 80);
    const state =
      row.active === false
        ? "closed"
        : isCaseArchived(row)
          ? "archived"
          : "active";
    return `${when} · \`#${row.caseNumber}\` **${caseTypeLabel(row.type)}** — ${reason} · ${tags.get(row.moderatorId) ?? row.moderatorId} · ${state}`;
  });

  await interaction.reply(
    ephemeralCard(
      makeInfoCard(`🕘 History for ${target.tag}`, lines, {
        thumbnailUrl: target.displayAvatarURL({ size: 128 }),
        footer: `Showing the ${recent.length} most recent of ${rows.length} case(s)`,
      }),
    ),
  );
}

export const caseDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("case")
    .setDescription("View, edit, search, or archive moderation cases")
    .addSubcommand((sub) =>
      sub
        .setName("view")
        .setDescription("View a moderation case")
        .addIntegerOption((o) =>
          o
            .setName("id")
            .setDescription("Case ID")
            .setMinValue(1)
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("edit")
        .setDescription("Change the reason recorded on a case")
        .addIntegerOption((o) =>
          o
            .setName("id")
            .setDescription("Case ID")
            .setMinValue(1)
            .setRequired(true),
        )
        .addStringOption((o) =>
          o
            .setName("reason")
            .setDescription("New reason")
            .setMaxLength(512)
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("search")
        .setDescription("Search a user's cases with filters")
        .addUserOption((o) =>
          o
            .setName("user")
            .setDescription("Target user whose cases to search")
            .setRequired(true),
        )
        .addUserOption((o) =>
          o
            .setName("moderator")
            .setDescription("Only cases issued by this moderator")
            .setRequired(false),
        )
        .addStringOption((o) =>
          o
            .setName("type")
            .setDescription("Only cases of this type")
            .setRequired(false)
            .addChoices(
              ...CaseTypeChoices.map((type) => ({ name: type, value: type })),
            ),
        )
        .addStringOption((o) =>
          o
            .setName("active")
            .setDescription("Case state filter")
            .setRequired(false)
            .addChoices(
              { name: "active", value: "active" },
              { name: "closed", value: "closed" },
              { name: "all", value: "all" },
            ),
        )
        .addStringOption((o) =>
          o
            .setName("from")
            .setDescription("Earliest date (YYYY-MM-DD or ISO)")
            .setMaxLength(40)
            .setRequired(false),
        )
        .addStringOption((o) =>
          o
            .setName("to")
            .setDescription("Latest date (YYYY-MM-DD or ISO)")
            .setMaxLength(40)
            .setRequired(false),
        )
        .addStringOption((o) =>
          o
            .setName("archived")
            .setDescription("Archived case visibility")
            .setRequired(false)
            .addChoices(
              { name: "hide (default)", value: "exclude" },
              { name: "include", value: "include" },
              { name: "only archived", value: "only" },
            ),
        )
        .addIntegerOption((o) =>
          o
            .setName("page")
            .setDescription("Page number")
            .setMinValue(1)
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("archive")
        .setDescription("Hide a case from default lists (still searchable)")
        .addIntegerOption((o) =>
          o
            .setName("id")
            .setDescription("Case ID")
            .setMinValue(1)
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("unarchive")
        .setDescription("Return an archived case to default lists")
        .addIntegerOption((o) =>
          o
            .setName("id")
            .setDescription("Case ID")
            .setMinValue(1)
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("history")
        .setDescription("Show a user's moderation case timeline")
        .addUserOption((o) =>
          o.setName("user").setDescription("User to inspect").setRequired(true),
        ),
    ),
  requiredPermit: "mod.case",
  guildOnly: true,
  async execute(interaction, services) {
    const sub = interaction.options.getSubcommand();
    try {
      switch (sub) {
        case "view":
          await viewCase(interaction, services);
          return;
        case "edit":
          await editCase(interaction, services);
          return;
        case "search":
          await searchCases(interaction, services);
          return;
        case "archive":
          await archiveCase(interaction, services, true);
          return;
        case "unarchive":
          await archiveCase(interaction, services, false);
          return;
        case "history":
          await caseHistory(interaction, services);
          return;
        default:
          await replyError(
            interaction,
            "Usage",
            "Use `/case view`, `edit`, `search`, `archive`, `unarchive`, or `history`.",
          );
      }
    } catch (e) {
      await replyError(interaction, "Case command failed", errorMessage(e));
    }
  },
};

async function buildCasesCard(
  services: ModuleServices,
  guildId: string,
  targetId: string,
  targetTag: string,
  pageIndex: number,
): Promise<CardReply> {
  const all = await loadTargetCases(services, guildId, targetId);
  const visible = all.filter((modCase) => !isCaseArchived(modCase));
  const page = paginateCases(visible, pageIndex);
  const hidden = all.length - visible.length;

  if (visible.length === 0) {
    return makeEmptyCard(
      `📋 Cases for ${targetTag}`,
      "No moderation cases for this user.",
      undefined,
      {
        footer:
          hidden > 0
            ? `${hidden} archived case(s) hidden`
            : formatPageFooter(0, 1, 0),
      },
    );
  }

  const tags = await moderatorTags(services.client, page.items);
  const lines = page.items.map((row, index) =>
    caseLine(
      guildId,
      row,
      (page.page - 1) * CasePageSize + index,
      tags.get(row.moderatorId) ?? row.moderatorId,
    ),
  );

  return makeCard("info", `📋 Cases for ${targetTag}`, lines, {
    footer: `${formatPageFooter(page.page - 1, page.totalPages, page.total)}${hidden > 0 ? ` · ${hidden} archived hidden` : ""}`,
    actionRows:
      page.totalPages > 1
        ? [
            createPaginationRow({
              customIdPrefix: `mod:cases:${targetId}`,
              currentPage: page.page - 1,
              totalPages: page.totalPages,
            }),
          ]
        : [],
    separatorAboveActionRows: true,
  });
}

export const casesDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("cases")
    .setDescription("List moderation cases for a user")
    .addUserOption((o) =>
      o
        .setName("user")
        .setDescription("User to view cases for")
        .setRequired(true),
    )
    .addIntegerOption((o) =>
      o
        .setName("page")
        .setDescription("Page number")
        .setMinValue(1)
        .setRequired(false),
    ),
  requiredPermit: "mod.case",
  guildOnly: true,
  async execute(interaction, services) {
    const target = interaction.options.getUser("user", true);
    const page = interaction.options.getInteger("page") ?? 1;
    try {
      const card = await buildCasesCard(
        services,
        interaction.guildId!,
        target.id,
        target.tag,
        page - 1,
      );
      await interaction.reply(ephemeralCard(card));
    } catch (e) {
      await replyError(interaction, "Cases lookup failed", errorMessage(e));
    }
  },
};

export const casesPaginationListener: ListenerDefinition = {
  event: "interactionCreate",
  async handler(interaction: ButtonInteraction, services: ModuleServices) {
    if (!interaction.isButton()) return;
    if (!interaction.customId.startsWith("mod:cases:")) return;

    const [prefix, scope, targetId, action, pageValue] =
      interaction.customId.split(":");
    if (prefix !== "mod" || scope !== "cases" || !targetId) return;
    if (action !== "prev" && action !== "next") return;
    if (!isSnowflake(targetId)) {
      await replyError(interaction, "Invalid target", "Invalid user ID.");
      return;
    }

    const guildId = interaction.guildId;
    if (!guildId) return;
    if (!(services.modules?.isEnabled(guildId, ModerationModuleName) ?? true)) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Module disabled",
            "The moderation module is disabled on this server.",
          ),
        ),
      );
      return;
    }

    if (
      !(await hasPermitAccess(
        services,
        permitActorFromInteraction(interaction),
        "mod.case",
        { memberPermissions: interaction.memberPermissions ?? null },
      ))
    ) {
      await replyError(
        interaction,
        "Missing permit",
        "You do not have permission to view moderation cases.",
      );
      return;
    }

    const pageIndex = Number.parseInt(pageValue ?? "0", 10);

    await interaction.deferUpdate().catch(() => {});

    try {
      const target = await interaction.client.users
        .fetch(targetId)
        .catch(() => null);
      const card = await buildCasesCard(
        services,
        guildId,
        targetId,
        target?.tag ?? targetId,
        Number.isFinite(pageIndex) ? pageIndex : 0,
      );
      await interaction.editReply(card);
    } catch (e) {
      await interaction
        .editReply(makeErrorCard("Cases failed", errorMessage(e)))
        .catch(() => {});
    }
  },
};

export const caseSearchPaginationComponent: ComponentHandlerDefinition = {
  customIdPrefix: "mod:casesearch:",
  guildOnly: true,
  requiredPermit: "mod.case",
  async handler(interaction, services) {
    if (!interaction.isButton()) return;
    const [, , token, action, pageValue] = interaction.customId.split(":");
    if (action !== "prev" && action !== "next") return;
    if (!token) {
      await replyError(interaction, "Invalid search", "This search is malformed.");
      return;
    }
    const guildId = interaction.guildId;
    if (!guildId) return;

    const session = await services.data
      .guild(guildId)
      .get<CaseSearchSession>(caseSearchKey(token))
      .catch(() => null);
    if (!session) {
      await replyError(
        interaction,
        "Search expired",
        "Run `/case search` again to refresh these results.",
      );
      return;
    }
    if (session.userId !== interaction.user.id) {
      await replyError(
        interaction,
        "Not your search",
        "Run `/case search` to page through your own results.",
      );
      return;
    }

    const pageIndex = Number.parseInt(pageValue ?? "0", 10);
    await interaction.deferUpdate().catch(() => {});
    try {
      const card = await buildSearchCard(
        services,
        interaction.client,
        guildId,
        session,
        Number.isFinite(pageIndex) ? pageIndex : 0,
      );
      await interaction.editReply(card);
    } catch (e) {
      await interaction
        .editReply(makeErrorCard("Search failed", errorMessage(e)))
        .catch(() => {});
    }
  },
};
