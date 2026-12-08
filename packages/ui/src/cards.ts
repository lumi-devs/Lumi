import {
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
  formatStatusBadge,
  formatSubtitle,
} from "./layout.js";
import { resolveCardColor } from "./palette.js";
import { buildSafeActionRows, type Row } from "./panels.js";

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

export interface CardOptions {
  readonly subtitle?: string | undefined;
  readonly breadcrumbs?: readonly string[] | undefined;
  readonly statusBadge?:
    | { readonly status: string; readonly label?: string | undefined }
    | undefined;
  readonly footer?: string | undefined;
  readonly thumbnailUrl?: string | undefined;
  readonly divider?: boolean | undefined;
  readonly hideTitle?: boolean | undefined;
  readonly noAccent?: boolean | undefined;
  readonly sections?: readonly SectionBuilder[] | undefined;
  readonly separatorBetweenSections?: boolean | undefined;
  readonly actionRows?: readonly Row[] | undefined;
  readonly separatorAboveActionRows?: boolean | undefined;
  readonly mediaGallery?: MediaGalleryBuilder | undefined;
  readonly headerImages?: readonly string[] | undefined;
}

export const ephemeralCard = (card: CardReply): CardReply => ({
  ...card,
  flags: (card.flags ?? MessageFlags.IsComponentsV2) | MessageFlags.Ephemeral,
});

export const noPingCard = (card: CardReply): CardReply => ({
  ...card,
  allowedMentions: { parse: [] },
});

function appendHeader(
  c: ContainerBuilder,
  title: string,
  opts: CardOptions,
): boolean {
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
    headerTexts.push(`## ${title}`);
    if (opts.subtitle) {
      headerTexts.push(formatSubtitle(opts.subtitle));
    }
  }

  let usedThumbnail = false;
  if (opts.thumbnailUrl && headerTexts.length > 0) {
    const headerSection = new SectionBuilder().setThumbnailAccessory(
      new ThumbnailBuilder().setURL(opts.thumbnailUrl),
    );
    for (const text of headerTexts) {
      headerSection.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(text),
      );
    }
    c.addSectionComponents(headerSection);
    usedThumbnail = true;
  } else {
    for (const text of headerTexts) {
      c.addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
    }
  }

  if (hasTitle) {
    c.addSeparatorComponents((sep) =>
      sep.setSpacing(1).setDivider(opts.divider ?? true),
    );
  }

  return usedThumbnail;
}

function appendBody(
  c: ContainerBuilder,
  title: string,
  body: string | string[],
  opts: CardOptions,
  thumbnailPlacedInHeader: boolean,
): void {
  if (opts.sections && opts.sections.length > 0) {
    for (const [index, sec] of opts.sections.entries()) {
      if (index > 0 && opts.separatorBetweenSections) {
        c.addSeparatorComponents((sep) => sep.setSpacing(1).setDivider(true));
      }
      c.addSectionComponents(sec);
    }
  }

  const parts = Array.isArray(body) ? body : [body];
  const thumbUrl =
    !thumbnailPlacedInHeader && !opts.sections?.length && opts.thumbnailUrl;

  if (thumbUrl) {
    const thumbSec = new SectionBuilder().setThumbnailAccessory(
      new ThumbnailBuilder().setURL(thumbUrl),
    );
    const sectionParts = parts.filter((p) => p && p.length > 0).slice(0, 1);
    for (const part of sectionParts.length > 0 ? sectionParts : [title]) {
      thumbSec.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(part),
      );
    }
    c.addSectionComponents(thumbSec);
    for (const part of parts.filter((p) => p && p.length > 0).slice(1)) {
      c.addSeparatorComponents((sep) => sep.setSpacing(1).setDivider(true));
      c.addTextDisplayComponents(new TextDisplayBuilder().setContent(part));
    }
    return;
  }

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (i > 0) {
      c.addSeparatorComponents((sep) => sep.setSpacing(1).setDivider(true));
    }
    if (part && part.length > 0) {
      c.addTextDisplayComponents(new TextDisplayBuilder().setContent(part));
    }
  }
}

function appendMedia(c: ContainerBuilder, opts: CardOptions): void {
  const headerUrls = (opts.headerImages ?? [])
    .filter((url) => url && url.length > 0)
    .slice(0, 10);
  if (headerUrls.length > 0) {
    c.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        ...headerUrls.map(
          (url) => new MediaGalleryItemBuilder({ media: { url } }),
        ),
      ),
    );
  }

  if (opts.mediaGallery) {
    c.addMediaGalleryComponents(opts.mediaGallery);
  }
}

function appendFooter(c: ContainerBuilder, opts: CardOptions): void {
  if (opts.footer) {
    c.addSeparatorComponents((sep) => sep.setSpacing(1).setDivider(true));
    c.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`-# ${opts.footer}`),
    );
  }

  const actionRows = buildSafeActionRows(opts.actionRows ?? []);
  if (opts.separatorAboveActionRows && actionRows.length > 0) {
    c.addSeparatorComponents((sep) => sep.setSpacing(1).setDivider(true));
  }
  for (const row of actionRows) {
    c.addActionRowComponents((builder) => {
      builder.addComponents(...row.components);
      return builder;
    });
  }
}

function buildContainer(
  title: string,
  body: string | string[],
  opts: CardOptions = {},
  accentColor?: number,
): ContainerBuilder {
  const c = new ContainerBuilder();
  if (accentColor !== undefined && !opts.noAccent) {
    c.setAccentColor(accentColor);
  }

  const thumbnailPlacedInHeader = appendHeader(c, title, opts);
  appendBody(c, title, body, opts, thumbnailPlacedInHeader);
  appendMedia(c, opts);
  appendFooter(c, opts);

  return c;
}

const wrap = (c: ContainerBuilder): CardReply => ({
  flags: MessageFlags.IsComponentsV2,
  components: [c],
  allowedMentions: { parse: [] },
});

export const makeSuccessCard = (
  title: string,
  body: string | string[],
  opts?: CardOptions,
): CardReply => makeCard(resolveCardColor("success"), title, body, opts);

export const makeErrorCard = (
  title: string,
  body: string | string[],
  opts?: CardOptions,
): CardReply => makeCard(resolveCardColor("error"), title, body, opts);

export const makeWarningCard = (
  title: string,
  body: string | string[],
  opts?: CardOptions,
): CardReply => makeCard(resolveCardColor("warning"), title, body, opts);

export const makeInfoCard = (
  title: string,
  body: string | string[],
  opts?: CardOptions,
): CardReply => makeCard(undefined, title, body, opts);

export const makeCard = (
  color: number | undefined,
  title: string,
  body: string | string[],
  opts?: CardOptions,
): CardReply => wrap(buildContainer(title, body, opts, color));

const cutText = (text: string, limit: number): string =>
  text.length > limit ? `${text.slice(0, Math.max(0, limit - 1))}…` : text;

export const TextDisplayLimit = 4000;

export function fitLines(lines: string[], budget = TextDisplayLimit): string {
  const kept: string[] = [];
  let used = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const cost = kept.length > 0 ? line.length + 1 : line.length;

    if (used + cost > budget) {
      const remaining = lines.length - i;
      const notice = `-# ...and ${remaining} more item(s).`;
      const noticeCost = kept.length > 0 ? notice.length + 1 : notice.length;
      if (used + noticeCost <= budget) {
        kept.push(notice);
      } else if (kept.length === 0) {
        kept.push(cutText(line, budget));
      }
      break;
    }
    kept.push(line);
    used += cost;
  }

  return kept.join("\n");
}

export function makeListCard(
  title: string,
  items: string[],
  opts: CardOptions = {},
): CardReply {
  const bodyParts: string[] = [];
  if (items.length === 0) {
    bodyParts.push("-# *No items to display.*");
  } else {
    const maxVisibleItems = 25;
    const visibleItems = items.slice(0, maxVisibleItems);
    const lines = visibleItems.map((item) => `• ${cutText(item, 200)}`);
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
