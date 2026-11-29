import {
  type CardOptions,
  type CardReply,
  createActionButton,
  ephemeralCard,
  makeErrorCard,
  row,
  type Tab,
  tabRow,
} from "@lumi/ui";
import {
  type ActionRowBuilder,
  type AnySelectMenuInteraction,
  type ButtonBuilder,
  type ButtonInteraction,
  ButtonStyle,
  type ChatInputCommandInteraction,
  type MessageActionRowComponentBuilder,
  type ModalSubmitInteraction,
} from "discord.js";

export type HubView = "home" | "modules" | "settings" | "permits" | "addons";

export function parsePermitId(raw: string | undefined): number | null {
  if (!raw || raw.trim().length === 0) return null;
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export type HubInteraction =
  | ChatInputCommandInteraction
  | ButtonInteraction
  | AnySelectMenuInteraction
  | ModalSubmitInteraction;

export type PanelInteraction =
  ButtonInteraction | AnySelectMenuInteraction | ModalSubmitInteraction;

export type MessageModalSubmit = ModalSubmitInteraction & {
  update(reply: CardReply): Promise<unknown>;
};

export interface ModuleActionParams {
  readonly guildId: string;
  readonly action: string;
  readonly target: string;
  readonly extra: string;
  readonly extra2: string;
}

const HubTabs: Tab[] = [
  { id: "home", label: "Overview", emoji: "🏠" },
  { id: "modules", label: "Modules", emoji: "⚙️" },
  { id: "permits", label: "Permissions", emoji: "🛡️" },
  { id: "settings", label: "Settings", emoji: "🏰" },
  { id: "addons", label: "Add-ons", emoji: "📦" },
];

export function cut(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

export function navigationRow(
  active: HubView,
): ActionRowBuilder<MessageActionRowComponentBuilder> {
  return tabRow("lumi", HubTabs, active);
}

export async function showPanel(
  interaction: PanelInteraction,
  render: () => Promise<CardReply>,
): Promise<void> {
  if (!interaction.deferred && !interaction.replied) {
    await interaction.deferUpdate();
  }
  await interaction.editReply(await render());
}

export async function replyEphemeralError(
  interaction: PanelInteraction,
  title: string,
  body: string,
): Promise<void> {
  const card = ephemeralCard(makeErrorCard(title, body));
  if (interaction.deferred && !interaction.replied) {
    await interaction.editReply(card).catch(async () => {
      await interaction.followUp(card).catch(() => undefined);
    });
  } else if (interaction.replied) {
    await interaction.followUp(card).catch(() => undefined);
  } else {
    await interaction.reply(card).catch(() => undefined);
  }
}

export function backButton(
  customId: string,
  label = "Back",
  emoji: string | null = "⬅️",
): ButtonBuilder {
  return createActionButton({
    customId,
    label,
    ...(emoji === null ? {} : { emoji }),
    style: ButtonStyle.Secondary,
  });
}

export function panelOptions(
  interaction: HubInteraction,
  active: HubView,
  breadcrumbs: string[],
  extraRows: ActionRowBuilder<MessageActionRowComponentBuilder>[] = [],
  footer?: string,
  showTabs = true,
): CardOptions {
  return {
    breadcrumbs,
    thumbnailUrl: interaction.guild?.iconURL({ size: 128 }) ?? undefined,
    footer,
    actionRows: [...(showTabs ? [navigationRow(active)] : []), ...extraRows],
    separatorAboveActionRows: true,
  };
}

export function pageRow(prefix: string, page: number, totalPages: number) {
  return row(
    createActionButton({
      customId: `${prefix}:${page - 1}`,
      label: "Previous",
      emoji: "◀️",
      style: ButtonStyle.Secondary,
      disabled: page <= 0,
    }),
    createActionButton({
      customId: `${prefix}:${page + 1}`,
      label: "Next",
      emoji: "▶️",
      style: ButtonStyle.Secondary,
      disabled: page >= totalPages - 1,
    }),
  );
}
