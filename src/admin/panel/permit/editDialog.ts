import { errorMessage } from "@lumi/module-kit";
import {
  isBotOwner,
  isWhitelistScope,
  requiresBotOwner,
} from "@lumi/permits";
import { ephemeralCard, makeErrorCard, makeSuccessCard } from "@lumi/ui";
import {
  ActionRowBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import { isValidNode, parseNodeList } from "../../../core/permitNodes.js";
import { cut } from "../common.js";
import type { PermitHost } from "./host.js";

export async function showEditModal(
  host: PermitHost,
  permitId: number,
): Promise<void> {
  const interaction = host.interaction;
  if (!interaction.isButton()) return;

  const permit = await host.permitRepo.getPermit(host.guildId, permitId);
  if (!permit) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Permit not found",
          "That permit no longer exists. Go back to the list and pick another one.",
        ),
      ),
    );
    return;
  }
  if (!host.canManagePrivilegedPermit(permit)) {
    await interaction.reply(ephemeralCard(host.privilegedPermitError()));
    return;
  }

  const modal = new ModalBuilder()
    .setCustomId(`permit_edit_modal:${permitId}`)
    .setTitle(cut(`Edit permit: ${permit.name}`, 45));

  modal.addComponents(
    new ActionRowBuilder<TextInputBuilder>().addComponents(
      new TextInputBuilder()
        .setCustomId("name")
        .setLabel("Permit Name")
        .setStyle(TextInputStyle.Short)
        .setValue(permit.name)
        .setRequired(true)
        .setMaxLength(64),
    ),
    new ActionRowBuilder<TextInputBuilder>().addComponents(
      new TextInputBuilder()
        .setCustomId("nodes")
        .setLabel("Permission Nodes (comma-separated)")
        .setStyle(TextInputStyle.Paragraph)
        .setValue(permit.nodes.join(", "))
        .setRequired(true)
        .setMaxLength(1000),
    ),
    new ActionRowBuilder<TextInputBuilder>().addComponents(
      new TextInputBuilder()
        .setCustomId("polarity")
        .setLabel("Polarity (Grant/Deny)")
        .setStyle(TextInputStyle.Short)
        .setValue(permit.polarity)
        .setRequired(true)
        .setMaxLength(5),
    ),
    new ActionRowBuilder<TextInputBuilder>().addComponents(
      new TextInputBuilder()
        .setCustomId("schedule")
        .setLabel("Cron Schedule (optional)")
        .setStyle(TextInputStyle.Short)
        .setValue(typeof permit.schedule === "string" ? permit.schedule : "")
        .setRequired(false),
    ),
    new ActionRowBuilder<TextInputBuilder>().addComponents(
      new TextInputBuilder()
        .setCustomId("whitelist")
        .setLabel("Security Whitelist Scopes (optional)")
        .setStyle(TextInputStyle.Short)
        .setValue(permit.whitelistScopes.join(", "))
        .setPlaceholder("security.total, security.antinuke, security.automod")
        .setRequired(false)
        .setMaxLength(200),
    ),
  );

  await interaction.showModal(modal);
}

export async function handleEditSubmit(
  host: PermitHost,
  permitId: number,
): Promise<void> {
  const interaction = host.interaction;
  if (!interaction.isModalSubmit()) return;

  const permit = await host.permitRepo.getPermit(host.guildId, permitId);
  if (!permit) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Permit not found",
          "That permit no longer exists. Go back to the list and pick another one.",
        ),
      ),
    );
    return;
  }

  if (permit.builtin) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Built-in permit",
          "Built-in permits cannot be edited. Change its assignments instead.",
        ),
      ),
    );
    return;
  }

  if (!host.canManagePrivilegedPermit(permit)) {
    await interaction.reply(ephemeralCard(host.privilegedPermitError()));
    return;
  }

  const name = interaction.fields.getTextInputValue("name").trim();
  const nodes = parseNodeList(
    interaction.fields.getTextInputValue("nodes").trim(),
  );
  const rawPolarity = interaction.fields.getTextInputValue("polarity").trim();
  const schedule =
    interaction.fields.getTextInputValue("schedule").trim() || null;
  const whitelistScopes = Array.from(
    new Set(
      interaction.fields
        .getTextInputValue("whitelist")
        .split(",")
        .map((scope) => scope.trim())
        .filter(Boolean),
    ),
  );
  const invalidScope = whitelistScopes.find(
    (scope) => !isWhitelistScope(scope),
  );
  if (invalidScope !== undefined) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Unknown whitelist scope",
          `\`${invalidScope}\` is not a whitelist scope. Pick one from the suggestions.`,
        ),
      ),
    );
    return;
  }

  if (!name || nodes.length === 0) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Missing fields",
          "Add a permit name and at least one permission node, then save again.",
        ),
      ),
    );
    return;
  }

  if (
    requiresBotOwner({ nodes, whitelistScopes }) &&
    !isBotOwner(interaction.user.id)
  ) {
    await interaction.reply(ephemeralCard(host.privilegedPermitError()));
    return;
  }

  const invalidNode = nodes.find((node) => !isValidNode(node));
  if (invalidNode !== undefined) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Unknown node",
          `\`${invalidNode}\` is not a permission node. Pick one from the suggestions.`,
        ),
      ),
    );
    return;
  }

  if (rawPolarity !== "Grant" && rawPolarity !== "Deny") {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Unknown polarity",
          "Polarity must be `Grant` or `Deny`. Pick one from the list.",
        ),
      ),
    );
    return;
  }

  try {
    await host.permitRepo.updatePermit(host.guildId, permitId, {
      name,
      nodes,
      polarity: rawPolarity,
      whitelistScopes,
      schedule,
      privileged: isBotOwner(interaction.user.id),
    });

    await interaction.update(await host.detailCard(permitId));
    await interaction.followUp(
      ephemeralCard(
        makeSuccessCard("Permit updated", `Saved changes to **${name}**.`, {
          footer: `Permit #${permit.number}`,
        }),
      ),
    );
  } catch (error: unknown) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Update failed",
          `The permit was not saved: ${errorMessage(error)}`,
        ),
      ),
    );
  }
}
