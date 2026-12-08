import {
  ActionRowBuilder,
  type AnyComponentBuilder,
  type APIMessageComponentEmoji,
  ButtonBuilder,
  ButtonStyle,
  type MessageActionRowComponentBuilder,
  SectionBuilder,
  TextDisplayBuilder,
} from "discord.js";
import { setEmojiIfPresent } from "./emoji.js";

export type Row = ActionRowBuilder<MessageActionRowComponentBuilder>;

export function row(...components: MessageActionRowComponentBuilder[]): Row {
  return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
    ...components,
  );
}

export interface CreateActionButtonOptions {
  readonly customId?: string | undefined;
  readonly url?: string | undefined;
  readonly label?: string | undefined;
  readonly style?: ButtonStyle | undefined;
  readonly emoji?: string | APIMessageComponentEmoji | undefined;
  readonly disabled?: boolean | undefined;
}

export interface CreatePaginationRowOptions {
  readonly customIdPrefix: string;
  readonly currentPage: number;
  readonly totalPages: number;
  readonly disabled?: boolean;
}

export const ButtonLabelLimit = 80;
const clipLabel = (label: string): string =>
  label.length > ButtonLabelLimit ? label.slice(0, ButtonLabelLimit) : label;

export function createBackButton(
  customId: string,
  label = "← Back",
): ButtonBuilder {
  return new ButtonBuilder()
    .setCustomId(customId)
    .setLabel(clipLabel(label))
    .setStyle(ButtonStyle.Secondary);
}

export function createActionButton(
  options: CreateActionButtonOptions,
): ButtonBuilder {
  if (options.customId && options.url) {
    throw new Error(
      "createActionButton: customId and url are mutually exclusive.",
    );
  }
  if (!options.customId && !options.url) {
    throw new Error("createActionButton: customId or url is required.");
  }
  if (!options.label && !options.emoji) {
    throw new Error("createActionButton: a label or emoji is required.");
  }
  const button = new ButtonBuilder();
  if (options.customId) button.setCustomId(options.customId);
  if (options.url) button.setURL(options.url);
  if (options.label) button.setLabel(clipLabel(options.label));
  button.setStyle(
    options.style ?? (options.url ? ButtonStyle.Link : ButtonStyle.Primary),
  );
  setEmojiIfPresent(button, options.emoji);
  if (options.disabled !== undefined) button.setDisabled(options.disabled);
  return button;
}

export function createPaginationRow(
  options: CreatePaginationRowOptions,
): ActionRowBuilder<ButtonBuilder> {
  const { customIdPrefix, currentPage, totalPages, disabled = false } = options;
  const safeTotalPages = Math.max(1, Math.trunc(totalPages) || 1);
  const safeCurrentPage = Math.min(
    Math.max(0, Math.trunc(currentPage) || 0),
    safeTotalPages - 1,
  );
  const isFirstPage = safeCurrentPage <= 0;
  const isLastPage = safeCurrentPage >= safeTotalPages - 1;

  const prevBtn = new ButtonBuilder()
    .setCustomId(`${customIdPrefix}:prev:${Math.max(0, safeCurrentPage - 1)}`)
    .setLabel("Previous")
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(disabled || isFirstPage);

  const indicatorBtn = new ButtonBuilder()
    .setCustomId(`${customIdPrefix}:indicator`)
    .setLabel(`${safeCurrentPage + 1} / ${safeTotalPages}`)
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(true);

  const nextBtn = new ButtonBuilder()
    .setCustomId(`${customIdPrefix}:next:${safeCurrentPage + 1}`)
    .setLabel("Next")
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(disabled || isLastPage);

  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    prevBtn,
    indicatorBtn,
    nextBtn,
  );
}

export const MaxActionRows = 5;
export const MaxRowComponents = 5;

export function buildSafeActionRows<
  T extends AnyComponentBuilder = MessageActionRowComponentBuilder,
>(rows: readonly ActionRowBuilder<T>[]): ActionRowBuilder<T>[] {
  if (rows.length > MaxActionRows) {
    throw new RangeError(
      `Card has ${rows.length} action rows; Discord allows ${MaxActionRows}.`,
    );
  }
  for (const row of rows) {
    if (row.components.length > MaxRowComponents) {
      throw new RangeError(
        `Action row has ${row.components.length} components; Discord allows ${MaxRowComponents}.`,
      );
    }
  }
  return [...rows];
}

export interface Tab {
  readonly id: string;
  readonly label: string;
  readonly emoji?: string | APIMessageComponentEmoji;
}

export function tabRow(
  prefix: string,
  tabs: readonly Tab[],
  activeId: string,
): ActionRowBuilder<ButtonBuilder> {
  const row = new ActionRowBuilder<ButtonBuilder>();
  for (const tab of tabs.slice(0, MaxRowComponents)) {
    const active = tab.id === activeId;
    row.addComponents(
      createActionButton({
        customId: `${prefix}:${tab.id}`,
        label: tab.label,
        style: active ? ButtonStyle.Primary : ButtonStyle.Secondary,
        emoji: tab.emoji,
        disabled: active,
      }),
    );
  }
  return row;
}

export interface AccessoryButton {
  readonly customId: string;
  readonly label?: string;
  readonly style?: ButtonStyle;
  readonly emoji?: string | APIMessageComponentEmoji;
  readonly disabled?: boolean;
}

export const SectionLineLimit = 3;
const clipLines = (lines: string | string[]): string[] =>
  (Array.isArray(lines) ? lines : [lines]).slice(0, SectionLineLimit);

const toButton = (b: AccessoryButton): ButtonBuilder =>
  createActionButton({
    customId: b.customId,
    label: b.label,
    style: b.style ?? ButtonStyle.Secondary,
    emoji: b.emoji,
    disabled: b.disabled,
  });

export function settingRow(
  lines: string | string[],
  button: AccessoryButton,
): SectionBuilder {
  const section = new SectionBuilder().setButtonAccessory(toButton(button));
  for (const line of clipLines(lines)) {
    section.addTextDisplayComponents(new TextDisplayBuilder().setContent(line));
  }
  return section;
}

export function confirmRow(
  options: ConfirmRowOptions,
): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    toButton({
      customId: options.cancelId,
      label: options.cancelLabel ?? "Cancel",
    }),
    toButton({
      customId: options.confirmId,
      label: options.confirmLabel ?? "Confirm",
      style: options.confirmStyle ?? ButtonStyle.Danger,
    }),
  );
}

export interface ConfirmRowOptions {
  readonly confirmId: string;
  readonly cancelId: string;
  readonly confirmLabel?: string;
  readonly cancelLabel?: string;
  readonly confirmStyle?: ButtonStyle;
}
