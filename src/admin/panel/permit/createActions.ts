import { errorMessage } from "@lumi/module-kit";
import { isBotOwner, requiresBotOwner } from "@lumi/permits";
import { ephemeralCard, makeErrorCard, makeSuccessCard } from "@lumi/ui";
import {
  ActionRowBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import {
  isValidNode,
  namespaceForNode,
  suggestPermitName,
  uniquePermitName,
} from "../../../core/permitNodes.js";
import { defaultNamespace } from "../../permits/format.js";
import { replyEphemeralError } from "../common.js";
import { CreateSubmitId, readCreateDraft } from "./draft.js";
import type { CreateFlow, PermitHost } from "./host.js";

const SelectOptionLimit = 25;

async function activeCreateFlow(host: PermitHost): Promise<CreateFlow | null> {
  const draft = readCreateDraft(host.interaction.message ?? null);
  if (draft) return draft;
  await host.interaction.update(await host.mainCard(0));
  return null;
}

function showCreateNameModal(
  host: PermitHost,
  flow: CreateFlow,
): Promise<void> {
  const interaction = host.interaction;
  if (!interaction.isButton()) return Promise.resolve();

  const modal = new ModalBuilder()
    .setCustomId("permit_create_name_modal")
    .setTitle("Name permit");
  modal.addComponents(
    new ActionRowBuilder<TextInputBuilder>().addComponents(
      new TextInputBuilder()
        .setCustomId("name")
        .setLabel("Permit Name")
        .setStyle(TextInputStyle.Short)
        .setValue(flow.name ?? suggestPermitName(flow.nodes, flow.polarity))
        .setRequired(true)
        .setMaxLength(64),
    ),
  );
  return interaction.showModal(modal);
}

export async function handleCreateAction(
  host: PermitHost,
  customId: string,
): Promise<boolean> {
  const interaction = host.interaction;

  if (customId === "permit_create") {
    const nodes = await host.creatableNodeCatalog();
    const flow: CreateFlow = {
      kind: "create",
      namespace: defaultNamespace(nodes),
      nodes: [],
      polarity: "Grant",
      name: undefined,
    };
    await interaction.update(await host.createCard(flow));
    return true;
  }

  if (customId === "permit_create_clear") {
    const flow = await activeCreateFlow(host);
    if (!flow) return true;
    await interaction.update(
      await host.createCard({ ...flow, nodes: [], name: undefined }),
    );
    return true;
  }

  if (customId !== CreateSubmitId && customId !== "permit_create_name") {
    if (!customId.startsWith(`${CreateSubmitId}:`)) return false;
  }

  const flow = await activeCreateFlow(host);
  if (!flow) return true;

  if (customId === "permit_create_name") {
    await showCreateNameModal(host, flow);
    return true;
  }

  return submitCreate(host, flow);
}

async function submitCreate(
  host: PermitHost,
  flow: CreateFlow,
): Promise<boolean> {
  const interaction = host.interaction;
  if (flow.nodes.length === 0) {
    await interaction.update(await host.createCard(flow));
    return true;
  }

  if (
    requiresBotOwner({ nodes: flow.nodes, whitelistScopes: [] }) &&
    !isBotOwner(interaction.user.id)
  ) {
    await interaction.reply(ephemeralCard(host.privilegedPermitError()));
    return true;
  }

  try {
    const permits = await host.permitRepo.listPermits(host.guildId);
    const existingNames = new Set(permits.map((permit) => permit.name));
    const requested = flow.name?.trim();
    if (requested && existingNames.has(requested)) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Name already used",
            `A permit named **${requested}** already exists. Pick a different name.`,
          ),
        ),
      );
      return true;
    }

    const name =
      requested ??
      uniquePermitName(
        existingNames,
        suggestPermitName(flow.nodes, flow.polarity),
      );

    const position = permits.reduce(
      (next, permit) => Math.max(next, permit.position + 1),
      0,
    );
    const permit = await host.permitRepo.createPermit({
      guildId: host.guildId,
      name,
      nodes: flow.nodes,
      polarity: flow.polarity,
      position,
      privileged: isBotOwner(interaction.user.id),
    });
    await interaction.update(await host.detailCard(permit.id));
    await interaction.followUp(
      ephemeralCard(
        makeSuccessCard(
          "Permit created",
          `**#${permit.number} ${permit.name}** is ready to use.`,
          { footer: `Permit #${permit.number}` },
        ),
      ),
    );
  } catch (error: unknown) {
    await replyEphemeralError(
      interaction,
      "Create Failed",
      `Could not create the permit: ${errorMessage(error)}`,
    );
  }
  return true;
}

export async function handleCreateSelect(
  host: PermitHost,
  customId: string,
): Promise<boolean> {
  const interaction = host.interaction;
  if (!interaction.isStringSelectMenu()) return false;

  if (customId !== "permit_create_namespace") {
    if (
      customId !== "permit_create_node" &&
      customId !== "permit_create_node_remove" &&
      customId !== "permit_create_polarity"
    ) {
      return false;
    }
  }

  const flow = await activeCreateFlow(host);
  if (!flow) return true;

  if (customId === "permit_create_namespace") {
    const value = interaction.values[0];
    if (value === undefined) return true;
    await interaction.update(
      await host.createCard({ ...flow, namespace: value }),
    );
    return true;
  }

  if (customId === "permit_create_node") {
    const otherNamespaces = flow.nodes.filter(
      (node) => namespaceForNode(node) !== flow.namespace,
    );
    const currentNamespace = interaction.values
      .filter(isValidNode)
      .filter((node) => namespaceForNode(node) === flow.namespace);
    await interaction.update(
      await host.createCard({
        ...flow,
        nodes: [...otherNamespaces, ...currentNamespace].slice(
          0,
          SelectOptionLimit,
        ),
      }),
    );
    return true;
  }

  if (customId === "permit_create_node_remove") {
    const removed = new Set(interaction.values);
    await interaction.update(
      await host.createCard({
        ...flow,
        nodes: flow.nodes.filter((node) => !removed.has(node)),
      }),
    );
    return true;
  }

  const value = interaction.values[0];
  if (value !== "Grant" && value !== "Deny") return true;
  await interaction.update(await host.createCard({ ...flow, polarity: value }));
  return true;
}

export async function handleCreateNameSubmit(host: PermitHost): Promise<void> {
  const interaction = host.interaction;
  if (!interaction.isModalSubmit()) return;

  const flow = readCreateDraft(interaction.message ?? null);
  if (!flow) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Draft expired",
          "That permit draft expired. Open Create permit to start a new one.",
        ),
      ),
    );
    return;
  }

  const name = interaction.fields.getTextInputValue("name").trim();
  if (name.length === 0) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Missing name",
          "Enter a name before creating the permit.",
        ),
      ),
    );
    return;
  }

  await interaction.update(
    await host.createCard({ ...flow, name: name.slice(0, 64) }),
  );
}
