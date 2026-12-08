import type {
  CommandDefinition,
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
  makeSuccessCard,
} from "@lumi/ui";
import {
  type ButtonInteraction,
  type Client,
  SlashCommandBuilder,
} from "discord.js";
import { replyError } from "../../../shared/replies.js";
import { ModerationModuleName } from "../constants.js";

const caseTypeLabel = (type: string | null | undefined): string => {
  const value = (type ?? "case").toLowerCase();
  return `${value.slice(0, 1).toUpperCase()}${value.slice(1)}`;
};

async function viewCase(
  interaction: Parameters<CommandDefinition["execute"]>[0],
  services: ModuleServices,
): Promise<void> {
  const caseId = interaction.options.getInteger("id", true);
  const guildId = interaction.guildId!;

  const modCase = await services.db.moderation.findByNumber(
    guildId,
    caseId,
  );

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

export const caseDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("case")
    .setDescription("View or edit a moderation case")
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
    ),
  requiredPermit: "mod.case",
  async execute(interaction, services) {
    const sub = interaction.options.getSubcommand();
    if (sub !== "view" && sub !== "edit") {
      await replyError(
        interaction,
        "Usage",
        "Use `/case view` or `/case edit`.",
      );
      return;
    }
    try {
      if (sub === "edit") {
        await editCase(interaction, services);
        return;
      }
      await viewCase(interaction, services);
    } catch (e) {
      await replyError(
        interaction,
        sub === "edit" ? "Case update failed" : "Case lookup failed",
        errorMessage(e),
      );
    }
  },
};

const CasesPerPage = 10;

async function buildCasesCard(
  client: Client,
  services: ModuleServices,
  guildId: string,
  targetId: string,
  targetTag: string,
  pageIndex: number,
): Promise<CardReply> {
  const total = await services.db.moderation.countForTarget(
    guildId,
    targetId,
  );
  const totalPages = Math.max(1, Math.ceil(total / CasesPerPage));
  const page = Math.min(Math.max(1, pageIndex + 1), totalPages);

  const cases = await services.db.moderation.listForTarget(
    guildId,
    targetId,
    (page - 1) * CasesPerPage,
    CasesPerPage,
  );

  if (cases.length === 0) {
    return makeEmptyCard(
      `📋 Cases for ${targetTag}`,
      "No moderation cases for this user.",
      undefined,
      { footer: formatPageFooter(0, 1, total) },
    );
  }

  const offset = (page - 1) * CasesPerPage;
  const lines = cases.map(
    (
      c: {
        moderatorId: string;
        reason?: string | null;
        createdAt: Date | string;
        type?: string | null;
        caseNumber?: number | null;
        messageId?: string | null;
        channelId?: string | null;
      },
      i: number,
    ) => {
      const moderator = client.users.cache.get(c.moderatorId);
      const reason = (c.reason ?? "No reason recorded").slice(0, 80);
      const timestamp = Math.floor(new Date(c.createdAt).getTime() / 1000);
      const when = Number.isFinite(timestamp)
        ? `<t:${timestamp}:R>`
        : "unknown time";
      const caseType = caseTypeLabel(c.type);
      const caseNumber = c.caseNumber ?? offset + i + 1;
      const link =
        c.messageId && c.channelId
          ? ` · [message](https://discord.com/channels/${guildId}/${c.channelId}/${c.messageId})`
          : "";
      return `\`#${caseNumber}\` **${caseType}** — ${reason} · ${moderator?.tag ?? "Unknown moderator"} · ${when}${link}`;
    },
  );

  return makeCard("info", `📋 Cases for ${targetTag}`, lines, {
    footer: formatPageFooter(page - 1, totalPages, total),
    actionRows: [
      createPaginationRow({
        customIdPrefix: `mod:cases:${targetId}`,
        currentPage: page - 1,
        totalPages,
      }),
    ],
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
  async execute(interaction, services) {
    const target = interaction.options.getUser("user", true);
    const page = interaction.options.getInteger("page") ?? 1;
    try {
      const card = await buildCasesCard(
        interaction.client,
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
        interaction.client,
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
