import { errorMessage } from "@lumi/module-kit";
import {
  permitEnforcementEnabled,
  roleIdsFrom,
} from "@lumi/permits";
import {
  buildSafeActionRows,
  createActionButton,
  createBackButton,
  makeErrorCard,
  row,
} from "@lumi/ui";
import { ButtonStyle } from "discord.js";
import { allExplanationCard } from "../../permits/explain.js";

import type { PermitHost } from "./host.js";

async function runExplain(host: PermitHost, userId: string): Promise<boolean> {
  const interaction = host.interaction;
  const guild = interaction.guild;
  if (!guild) {
    await interaction.update(await host.mainCard(0));
    return true;
  }

  try {
    const member = await guild.members.fetch(userId);
    const roleIds = roleIdsFrom(member, guild.id);
    const nodes = await host.nodeCatalog();
    const managerBypass = !(await permitEnforcementEnabled(
      host.config,
      guild.id,
    ));
    const results = await host.permitRepo.explainPermitNodes(
      {
        guildId: host.guildId,
        userId,
        roleIds,
        guildOwnerId: guild.ownerId,
        managerBypass,
        memberPermissions: member.permissions,
      },
      nodes,
    );
    await interaction.update(
      allExplanationCard(results, {
        userId,
        actionRows: buildSafeActionRows([
          row(
            createActionButton({
              customId: "permit_explain",
              label: "Check another",
              style: ButtonStyle.Primary,
            }),
            createBackButton("permit_back_main", "Back to Permits"),
          ),
        ]),
      }),
    );
  } catch (error: unknown) {
    await interaction.update(
      makeErrorCard(
        "Check failed",
        `The member could not be evaluated: ${errorMessage(error)}\n**Next:** try again, or start a new check from the permit list.`,
      ),
    );
  }
  return true;
}

export async function handleExplainAction(
  host: PermitHost,
  customId: string,
): Promise<boolean> {
  if (customId !== "permit_explain") return false;
  await host.interaction.update(await host.explainCard());
  return true;
}

export async function handleExplainSelect(
  host: PermitHost,
  customId: string,
): Promise<boolean> {
  const interaction = host.interaction;
  if (customId !== "permit_explain_user" || !interaction.isUserSelectMenu()) {
    return false;
  }
  const userId = interaction.values[0];
  if (userId === undefined) return true;
  return runExplain(host, userId);
}
