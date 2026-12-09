import {
  type APIMessageComponentEmoji,
  ButtonStyle,
  ComponentType,
  ContainerBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  type MessageCreateOptions,
  type MessageEditOptions,
  MessageFlags,
  type MessageMentionOptions,
  type MessageReplyOptions,
  SectionBuilder,
  TextDisplayBuilder,
  ThumbnailBuilder,
} from "discord.js";
import {
  formatBreadcrumbs,
  formatPageFooter,
  formatStatusBadge,
  formatSubtitle,
} from "./layout.js";
import { type CardAccent, CardAccents } from "./palette.js";
import {
  buildSafeActionRows,
  confirmRow,
  createActionButton,
  createPaginationRow,
  type Row,
} from "./panels.js";

export interface CardReply {
  readonly flags?: number;
  readonly components: readonly ContainerBuilder[];
  readonly allowedMentions?: MessageMentionOptions;
}

export type CardMessageOptions = MessageReplyOptions & MessageEditOptions;

export function cardMessage(card: CardReply): CardMessageOptions {
  return card;
}

export function cardCreateOptions(card: CardReply): MessageCreateOptions {
  return card;
}

export interface CardAction {
  readonly customId: string;
  readonly label: string;
  readonly emoji?: string | APIMessageComponentEmoji | undefined;
  readonly style?: ButtonStyle | undefined;
  readonly disabled?: boolean | undefined;
}

export interface CardRow {
  readonly label?: string | undefined;
  readonly value: string;
  readonly action?: CardAction | undefined;
}

export interface CardSection {
  readonly label?: string | undefined;
  readonly rows: readonly (string | CardRow)[];
}

export interface CardOptions {
  readonly subtitle?: string | undefined;
  readonly breadcrumbs?: readonly string[] | undefined;
  readonly statusBadge?:
    | { readonly status: string; readonly label?: string | undefined }
    | undefined;
  readonly footer?: string | undefined;
  readonly footerSpacing?: "small" | "large" | undefined;
  readonly thumbnailUrl?: string | undefined;
  readonly divider?: boolean | undefined;
  readonly hideTitle?: boolean | undefined;
  readonly noAccent?: boolean | undefined;
  readonly blocks?: readonly SectionBuilder[] | undefined;
  readonly actionRows?: readonly Row[] | undefined;
  readonly separatorAboveActionRows?: boolean | undefined;
  readonly headerImages?: readonly string[] | undefined;
  readonly mediaGallery?: MediaGalleryBuilder | undefined;
}

export interface CardChromeOptions {
  readonly breadcrumbs?: readonly string[] | undefined;
  readonly thumbnailUrl?: string | undefined;
  readonly footer?: string | undefined;
  readonly statusBadge?:
    | { readonly status: string; readonly label?: string | undefined }
    | undefined;
  readonly blocks?: readonly SectionBuilder[] | undefined;
  readonly headerImages?: readonly string[] | undefined;
}

export const ephemeralCard = (card: CardReply): CardReply => ({
  ...card,
  flags: (card.flags ?? MessageFlags.IsComponentsV2) | MessageFlags.Ephemeral,
});

const TextDisplayLimit = 4000;
const ComponentBudget = 40;
const MaxSections = 3;
const MaxRowsPerSection = 5;
const TruncationNotice = "-# Message truncated.";

const isNonEmpty = (part: string | undefined): part is string =>
  typeof part === "string" && part.length > 0;

const ellipsis = (text: string, limit: number): string =>
  text.length > limit ? `${text.slice(0, Math.max(0, limit - 1))}…` : text;

const clipBody = (text: string): string => {
  if (text.length <= TextDisplayLimit) return text;
  const tail = `\n${TruncationNotice}`;
  return `${text.slice(0, TextDisplayLimit - tail.length - 1)}…${tail}`;
};

const formatRow = (row: string | CardRow): string => {
  if (typeof row === "string") return row;
  const label = row.label ? `**${row.label}**` : "";
  if (!label) return row.value;
  return row.value.length > 0 ? `${label} — ${row.value}` : label;
};

const isCardRow = (row: string | CardRow): row is CardRow =>
  typeof row !== "string";

function enforceSections(
  sections: readonly CardSection[],
): readonly CardSection[] {
  const widest = sections.reduce(
    (max, section) => Math.max(max, section.rows.length),
    0,
  );
  if (sections.length <= MaxSections && widest <= MaxRowsPerSection) {
    return sections;
  }
  return sections.slice(0, MaxSections).map((section) => {
    if (section.rows.length <= MaxRowsPerSection) return section;
    const hidden = section.rows.length - (MaxRowsPerSection - 1);
    return {
      label: section.label,
      rows: [
        ...section.rows.slice(0, MaxRowsPerSection - 1),
        `-# ${hidden} more not shown.`,
      ],
    };
  });
}

export type CardBody =
  string | readonly string[] | readonly CardRow[] | readonly CardSection[];

const isSectionList = (body: CardBody): body is readonly CardSection[] =>
  Array.isArray(body) &&
  body.length > 0 &&
  typeof body[0] === "object" &&
  body[0] !== null &&
  "rows" in body[0];

function toSections(body: CardBody): readonly CardSection[] {
  if (typeof body === "string") return [{ rows: [body].filter(isNonEmpty) }];
  if (body.length === 0) return [];
  if (isSectionList(body)) return body;
  if (typeof body[0] === "string") {
    return (body as readonly string[])
      .filter(isNonEmpty)
      .map((part) => ({ rows: [part] }));
  }
  return (body as readonly CardRow[]).map((row) => ({ rows: [row] }));
}

function appendActionRow(
  c: ContainerBuilder,
  text: string,
  action: CardAction,
): void {
  const section = new SectionBuilder().setButtonAccessory(
    createActionButton({
      customId: action.customId,
      label: action.label,
      emoji: action.emoji,
      style: action.style ?? ButtonStyle.Secondary,
      disabled: action.disabled,
    }),
  );
  section.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(clipBody(text)),
  );
  c.addSectionComponents(section);
}

function appendText(c: ContainerBuilder, text: string): void {
  c.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(clipBody(text)),
  );
}

function addSeparator(
  c: ContainerBuilder,
  divider = true,
  spacing: 1 | 2 = 1,
): void {
  const last = c.components.at(-1) as { data?: { type?: number } } | undefined;
  if (last?.data?.type === ComponentType.Separator) return;
  c.addSeparatorComponents((sep) =>
    sep.setSpacing(spacing).setDivider(divider),
  );
}

function appendSections(
  c: ContainerBuilder,
  sections: readonly CardSection[],
  dividerEnabled: boolean,
): void {
  for (const [index, section] of sections.entries()) {
    if (index > 0) {
      addSeparator(c, dividerEnabled);
    }
    if (section.rows.length === 0) {
      if (section.label) appendText(c, `**${section.label}**`);
      continue;
    }
    for (const [rowIndex, row] of section.rows.entries()) {
      const text =
        rowIndex === 0 && section.label
          ? `**${section.label}**\n${formatRow(row)}`
          : formatRow(row);
      if (isCardRow(row) && row.action) {
        appendActionRow(c, text, row.action);
      } else {
        appendText(c, text);
      }
    }
  }
}

function appendHeader(
  c: ContainerBuilder,
  title: string,
  opts: CardOptions,
): void {
  const headerTexts: string[] = [];
  const headerParts: string[] = [];
  if (opts.breadcrumbs && opts.breadcrumbs.length > 0) {
    headerParts.push(formatBreadcrumbs(opts.breadcrumbs));
  }
  if (opts.statusBadge) {
    headerParts.push(
      formatStatusBadge(opts.statusBadge.status, opts.statusBadge.label),
    );
  }
  if (headerParts.length > 0) {
    headerTexts.push(headerParts.join(" · "));
  }

  const hasTitle = !opts.hideTitle && Boolean(title);
  if (hasTitle) {
    headerTexts.push(`## ${ellipsis(title, 256)}`);
    if (opts.subtitle) {
      headerTexts.push(formatSubtitle(clipBody(opts.subtitle)));
    }
  }

  if (headerTexts.length === 0) return;

  if (opts.thumbnailUrl) {
    const headerSection = new SectionBuilder().setThumbnailAccessory(
      new ThumbnailBuilder().setURL(opts.thumbnailUrl),
    );
    for (const text of headerTexts) {
      headerSection.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(text),
      );
    }
    c.addSectionComponents(headerSection);
    if (hasTitle) {
      addSeparator(c, opts.divider ?? true);
    }
    return;
  }

  for (const text of headerTexts) {
    c.addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
  }
  if (hasTitle) {
    addSeparator(c, opts.divider ?? true);
  }
}

function appendMedia(c: ContainerBuilder, opts: CardOptions): void {
  const urls = (opts.headerImages ?? []).filter(isNonEmpty).slice(0, 10);
  if (urls.length > 0) {
    c.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        ...urls.map((url) => new MediaGalleryItemBuilder({ media: { url } })),
      ),
    );
  }
  if (opts.mediaGallery) {
    c.addMediaGalleryComponents(opts.mediaGallery);
  }
}

function appendFooter(c: ContainerBuilder, opts: CardOptions): void {
  if (opts.footer) {
    if (c.components.length > 0) {
      addSeparator(c, true, opts.footerSpacing === "large" ? 2 : 1);
    }
    c.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`-# ${clipBody(opts.footer)}`),
    );
  }

  const actionRows = buildSafeActionRows(opts.actionRows ?? []);
  if (actionRows.length === 0) return;
  if (opts.separatorAboveActionRows && c.components.length > 0) {
    addSeparator(c, true);
  }
  for (const row of actionRows) {
    c.addActionRowComponents((builder) => {
      builder.addComponents(...row.components);
      return builder;
    });
  }
}

interface ComponentNode {
  readonly components?: readonly ComponentNode[];
  readonly accessory?: ComponentNode;
}

function countComponents(nodes: readonly ComponentNode[]): number {
  let total = 0;
  for (const node of nodes) {
    total += 1 + countComponents(node.components ?? []);
    if (node.accessory) {
      total += 1 + countComponents(node.accessory.components ?? []);
    }
  }
  return total;
}

function containerComponentCount(c: ContainerBuilder): number {
  const json = c.toJSON() as unknown as ComponentNode;
  return 1 + countComponents(json.components ?? []);
}

function enforceComponentBudget(c: ContainerBuilder): void {
  let trimmed = false;
  while (
    containerComponentCount(c) > ComponentBudget &&
    c.components.length > 1
  ) {
    c.spliceComponents(c.components.length - 1, 1);
    trimmed = true;
  }
  if (!trimmed) return;
  while (
    containerComponentCount(c) >= ComponentBudget &&
    c.components.length > 1
  ) {
    c.spliceComponents(c.components.length - 1, 1);
  }
  if (containerComponentCount(c) < ComponentBudget) {
    c.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(TruncationNotice),
    );
  }
}

function buildContainer(
  accent: CardAccent | undefined,
  title: string,
  body: CardBody,
  opts: CardOptions = {},
): ContainerBuilder {
  const c = new ContainerBuilder();
  if (accent !== undefined && !opts.noAccent) {
    c.setAccentColor(CardAccents[accent]);
  }

  appendHeader(c, title, opts);

  const sections = toSections(body);
  const structured = isSectionList(body);
  const content = structured ? enforceSections(sections) : sections;
  const blocks = opts.blocks ?? [];
  const groups = blocks.length + content.length;
  const dividerEnabled = opts.divider ?? true;

  for (const [index, block] of blocks.entries()) {
    if (groups > 1 && index > 0) {
      c.addSeparatorComponents((sep) =>
        sep.setSpacing(1).setDivider(dividerEnabled),
      );
    }
    c.addSectionComponents(block);
  }

  if (blocks.length > 0 && content.length > 0) {
    c.addSeparatorComponents((sep) =>
      sep.setSpacing(1).setDivider(dividerEnabled),
    );
  }

  appendSections(c, content, dividerEnabled);

  appendMedia(c, opts);
  appendFooter(c, opts);
  enforceComponentBudget(c);

  return c;
}

const wrap = (c: ContainerBuilder): CardReply => ({
  flags: MessageFlags.IsComponentsV2,
  components: [c],
  allowedMentions: { parse: [] },
});

export const makeSuccessCard = (
  title: string,
  body: CardBody,
  opts?: CardOptions,
): CardReply => makeCard("success", title, body, opts);

export const makeWarningCard = (
  title: string,
  body: CardBody,
  opts?: CardOptions,
): CardReply => makeCard("warning", title, body, opts);

export const makeErrorCard = (
  title: string,
  body: CardBody,
  opts?: CardOptions,
): CardReply => makeCard("danger", title, body, opts);

export const makeInfoCard = (
  title: string,
  body: CardBody,
  opts?: CardOptions,
): CardReply => makeCard(undefined, title, body, opts);

export const makeCard = (
  accent: CardAccent | undefined,
  title: string,
  body: CardBody,
  opts?: CardOptions,
): CardReply => wrap(buildContainer(accent, title, body, opts));

export function fitLines(
  lines: readonly string[],
  budget = TextDisplayLimit,
  notice: (hidden: number) => string = (hidden) =>
    `-# ...and ${hidden} more item(s).`,
): string {
  const kept: string[] = [];
  let used = 0;
  let index = 0;

  for (; index < lines.length; index++) {
    const line = lines[index]!;
    const cost = kept.length > 0 ? line.length + 1 : line.length;
    if (used + cost > budget) break;
    kept.push(line);
    used += cost;
  }

  if (index >= lines.length) return kept.join("\n");

  const tail = notice(lines.length - index);
  while (kept.length > 0 && used + tail.length + 1 > budget) {
    const removed = kept.pop()!;
    used = kept.length === 0 ? 0 : used - removed.length - 1;
  }
  if (kept.length === 0) return ellipsis(lines[0]!, budget);

  kept.push(tail);
  return kept.join("\n");
}

export function makeListCard(
  title: string,
  items: readonly string[],
  opts: CardOptions = {},
): CardReply {
  const bodyParts: string[] = [];
  if (items.length === 0) {
    bodyParts.push("-# *No items to display.*");
  } else {
    const maxVisibleItems = 25;
    const lines = items
      .slice(0, maxVisibleItems)
      .map((item) => `• ${ellipsis(item, 200)}`);
    if (items.length > maxVisibleItems) {
      lines.push(`-# ...and ${items.length - maxVisibleItems} more item(s).`);
    }
    bodyParts.push(fitLines(lines));
  }
  return makeInfoCard(title, bodyParts, opts);
}

export function makeEmptyCard(
  title: string,
  reason: string,
  suggestion?: string,
  opts?: CardOptions,
): CardReply {
  const body = suggestion
    ? fitLines([reason, "", `**Try:** ${suggestion}`])
    : reason;
  return makeCard(undefined, `📭 ${title}`, body, {
    ...opts,
    footer: opts?.footer ?? "No items to display",
  });
}

export interface SettingsCardOptions extends CardChromeOptions {
  readonly accent?: CardAccent | undefined;
}

export function settingsCard(
  title: string,
  description: string | undefined,
  sections: readonly CardSection[],
  actions: readonly Row[] = [],
  opts: SettingsCardOptions = {},
): CardReply {
  return makeCard(opts.accent, title, sections, {
    subtitle: description,
    breadcrumbs: opts.breadcrumbs,
    statusBadge: opts.statusBadge,
    thumbnailUrl: opts.thumbnailUrl,
    footer: opts.footer,
    blocks: opts.blocks,
    headerImages: opts.headerImages,
    actionRows: actions,
    separatorAboveActionRows: true,
  });
}

export interface PaginatedCardOptions extends CardChromeOptions {
  readonly page: number;
  readonly totalPages: number;
  readonly pageCustomId: string;
  readonly accent?: CardAccent | undefined;
}

export function paginatedCard(
  title: string,
  body: CardBody,
  options: PaginatedCardOptions,
): CardReply {
  const totalPages = Math.max(1, Math.trunc(options.totalPages) || 1);
  const page = Math.min(
    Math.max(0, Math.trunc(options.page) || 0),
    totalPages - 1,
  );
  const actions =
    totalPages > 1
      ? [
          createPaginationRow({
            customIdPrefix: options.pageCustomId,
            currentPage: page,
            totalPages,
          }),
        ]
      : [];

  return makeCard(options.accent, title, body, {
    breadcrumbs: options.breadcrumbs,
    thumbnailUrl: options.thumbnailUrl,
    blocks: options.blocks,
    footer: formatPageFooter(page, totalPages, options.footer),
    actionRows: actions,
    separatorAboveActionRows: true,
  });
}

export interface DetailField {
  readonly label: string;
  readonly value: string;
}

export interface DetailCardOptions extends CardChromeOptions {
  readonly page?: number | undefined;
  readonly pageCustomId?: string | undefined;
  readonly accent?: CardAccent | undefined;
}

const DetailFieldsPerPage = 5;

export function detailCard(
  title: string,
  fields: readonly DetailField[],
  options: DetailCardOptions = {},
): CardReply {
  const totalPages = Math.max(
    1,
    Math.ceil(fields.length / DetailFieldsPerPage),
  );
  const page = Math.min(
    Math.max(0, Math.trunc(options.page ?? 0) || 0),
    totalPages - 1,
  );
  const visible = fields.slice(
    page * DetailFieldsPerPage,
    (page + 1) * DetailFieldsPerPage,
  );
  const rows: CardRow[] = visible.map((field) => ({
    label: ellipsis(field.label, 80),
    value: ellipsis(field.value, 400),
  }));

  if (totalPages > 1 && !options.pageCustomId) {
    throw new RangeError(
      "detailCard needs pageCustomId when fields exceed one page.",
    );
  }

  return makeCard(options.accent, title, [{ rows }], {
    breadcrumbs: options.breadcrumbs,
    thumbnailUrl: options.thumbnailUrl,
    blocks: options.blocks,
    footer:
      totalPages > 1
        ? formatPageFooter(page, totalPages, options.footer)
        : options.footer,
    actionRows:
      totalPages > 1 && options.pageCustomId
        ? [
            createPaginationRow({
              customIdPrefix: options.pageCustomId,
              currentPage: page,
              totalPages,
            }),
          ]
        : [],
    separatorAboveActionRows: true,
  });
}

export interface ConfirmCardOptions {
  readonly confirmId: string;
  readonly cancelId: string;
  readonly danger?: boolean | undefined;
  readonly confirmLabel?: string | undefined;
  readonly cancelLabel?: string | undefined;
  readonly footer?: string | undefined;
}

export function confirmCard(
  title: string,
  body: CardBody,
  options: ConfirmCardOptions,
): CardReply {
  const danger = options.danger ?? false;
  return makeCard(danger ? "danger" : undefined, title, body, {
    footer: options.footer,
    actionRows: [
      confirmRow({
        confirmId: options.confirmId,
        cancelId: options.cancelId,
        confirmLabel: options.confirmLabel,
        cancelLabel: options.cancelLabel,
        confirmStyle: danger ? ButtonStyle.Danger : ButtonStyle.Primary,
      }),
    ],
    separatorAboveActionRows: true,
  });
}

export interface MediaCardOptions extends CardChromeOptions {
  readonly accent?: CardAccent | undefined;
  readonly subtitle?: string | undefined;
}

export function mediaCard(
  title: string,
  body: CardBody,
  imageUrl: string,
  actions: readonly Row[] = [],
  options: MediaCardOptions = {},
): CardReply {
  return makeCard(options.accent, title, body, {
    subtitle: options.subtitle,
    breadcrumbs: options.breadcrumbs,
    thumbnailUrl: options.thumbnailUrl,
    footer: options.footer,
    blocks: options.blocks,
    headerImages: [imageUrl],
    actionRows: actions,
    separatorAboveActionRows: true,
  });
}
