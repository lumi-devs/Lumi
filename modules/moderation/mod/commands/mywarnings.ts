import type { CommandDefinition, ModuleServices } from "@lumi/module-kit";
import { errorMessage } from "@lumi/module-kit";
import {
  type CardReply,
  ephemeralCard,
  makeEmptyCard,
  makeInfoCard,
} from "@lumi/ui";
import { SlashCommandBuilder } from "discord.js";
import { replyError } from "../../../shared/replies.js";
import {
  caseTypeLabel,
  loadTargetCases,
  moderatorTags,
  selectActiveWarnings,
} from "../cases.js";

const MyWarningsLimit = 10;

export async function buildMyWarningsCard(
  services: ModuleServices,
  guildId: string,
  userId: string,
  userTag: string,
): Promise<CardReply> {
  const rows = await loadTargetCases(services, guildId, userId);
  const allWarnings = selectActiveWarnings(rows, userId);
  const warnings = allWarnings.slice(0, MyWarningsLimit);
  if (warnings.length === 0) {
    return makeEmptyCard(
      "Your active warnings",
      "You have no active warnings.",
    );
  }

  const tags = await moderatorTags(services.client, warnings);
  const lines = warnings.map((warning) => {
    const timestamp = Math.floor(new Date(warning.createdAt).getTime() / 1000);
    const when = Number.isFinite(timestamp) ? `<t:${timestamp}:d>` : "unknown";
    const reason = (warning.reason ?? "No reason recorded").slice(0, 120);
    const moderator = tags.get(warning.moderatorId) ?? warning.moderatorId;
    return `\`#${warning.caseNumber}\` ${caseTypeLabel(warning.type)} — ${reason} · ${moderator} · ${when}`;
  });

  return makeInfoCard("Your active warnings", lines, {
    subtitle: userTag,
    footer: `${allWarnings.length} active warning${allWarnings.length === 1 ? "" : "s"}${allWarnings.length > warnings.length ? ` · showing latest ${warnings.length}` : ""} · only visible to you`,
  });
}

export const myWarningsDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("mywarnings")
    .setDescription("Show your active warnings"),
  guildOnly: true,
  async execute(interaction, services) {
    const guildId = interaction.guildId;
    if (!guildId) {
      await replyError(interaction, "Server only", "Warnings are server-scoped.");
      return;
    }
    try {
      const card = await buildMyWarningsCard(
        services,
        guildId,
        interaction.user.id,
        interaction.user.tag,
      );
      await interaction.reply(ephemeralCard(card));
    } catch (e) {
      await replyError(interaction, "Warnings lookup failed", errorMessage(e));
    }
  },
};
