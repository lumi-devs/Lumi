import { errorMessage } from "@lumi/module-kit";
import {
  isBotOwner,
  isWhitelistScope,
  type Polarity,
  requiresBotOwner,
} from "@lumi/permits";
import { ephemeralCard, makeSuccessCard } from "@lumi/ui";
import type { ChatInputCommandInteraction } from "discord.js";
import type { BotServices } from "../../../core/contracts.js";
import {
  formatPermitNodeLines,
  isValidNode,
  parseNodeList,
  suggestPermitName,
  uniquePermitName,
} from "../../../core/permitNodes.js";
import { openPermitsRow, replyPermitError } from "./shared.js";

export async function createPermit(
  interaction: ChatInputCommandInteraction,
  services: BotServices,
): Promise<void> {
  const guildId = interaction.guildId;
  if (guildId === null) {
    await replyPermitError(
      interaction,
      "Permit",
      "This command can only be used in a server.",
    );
    return;
  }

  const nodes = parseNodeList(interaction.options.getString("nodes", true));
  const invalidNode = nodes.find((node) => !isValidNode(node));
  if (invalidNode !== undefined || nodes.length === 0) {
    await replyPermitError(
      interaction,
      "Invalid Node",
      invalidNode
        ? `\`${invalidNode}\` is not a valid permission node.`
        : "Use at least one node such as `mod.ban`, `admin.*`, or `*`.",
    );
    return;
  }

  const polarityValue = interaction.options.getString("polarity", true);
  if (polarityValue !== "Grant" && polarityValue !== "Deny") {
    await replyPermitError(
      interaction,
      "Invalid Polarity",
      "Polarity must be either `Grant` or `Deny`.",
    );
    return;
  }
  const polarity: Polarity = polarityValue;
  const whitelistScopes = Array.from(
    new Set(
      (interaction.options.getString("scopes") ?? "")
        .split(",")
        .map((scope) => scope.trim())
        .filter(Boolean),
    ),
  );
  const invalidScope = whitelistScopes.find(
    (scope) => !isWhitelistScope(scope),
  );
  if (invalidScope !== undefined) {
    await replyPermitError(
      interaction,
      "Invalid Whitelist Scope",
      `\`${invalidScope}\` is not a known security whitelist scope.`,
    );
    return;
  }
  if (
    requiresBotOwner({ nodes, whitelistScopes }) &&
    !isBotOwner(interaction.user.id)
  ) {
    await replyPermitError(
      interaction,
      "Bot Owner Only",
      "Only bot owners can create a permit with `*` or a security whitelist scope.",
    );
    return;
  }
  const requestedName = interaction.options.getString("name")?.trim();
  const permits = await services.permits.listPermits(guildId);
  const existingNames = new Set(permits.map((permit) => permit.name));
  if (requestedName && existingNames.has(requestedName)) {
    await replyPermitError(
      interaction,
      "Name Taken",
      `A permit named **${requestedName}** already exists.`,
    );
    return;
  }
  const position =
    interaction.options.getInteger("position") ??
    permits.reduce((next, permit) => Math.max(next, permit.position + 1), 0);
  const name =
    requestedName ??
    uniquePermitName(existingNames, suggestPermitName(nodes, polarity));

  try {
    const permit = await services.permits.createPermit({
      guildId,
      name,
      nodes,
      polarity,
      position,
      whitelistScopes,
      privileged: isBotOwner(interaction.user.id),
    });
    await interaction.reply(
      ephemeralCard(
        makeSuccessCard(
          "Permit Created",
          [
            `**Permit** #${permit.number}`,
            `**Name** ${permit.name}`,
            `**Nodes**\n${formatPermitNodeLines(permit.nodes)}`,
            `**Polarity** ${permit.polarity}`,
            `**Priority** ${permit.position}`,
            ...(permit.whitelistScopes.length > 0
              ? [`**Whitelist** ${permit.whitelistScopes.join(", ")}`]
              : []),
          ],
          {
            breadcrumbs: ["Admin", "Permits", "Create"],
            footer: `Permit #${permit.number}`,
            actionRows: openPermitsRow(),
          },
        ),
      ),
    );
  } catch (error: unknown) {
    await replyPermitError(
      interaction,
      "Create Failed",
      `Could not create the permit: ${errorMessage(error)}`,
    );
  }
}
