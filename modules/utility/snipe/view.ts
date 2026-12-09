import {
  type CardAccent,
  type CardReply,
  type CardRow,
  type CardSection,
  formatTimestamp,
  makeCard,
  makeEmptyCard,
  makeErrorCard,
  makeInfoCard,
  makeWarningCard,
} from "@lumi/ui";
import type { SnipeEntry, SnipeKind } from "./store.js";

const MaxContentLength = 900;
const MaxAfterLength = 400;
const MaxAttachmentLinks = 5;

const ImageExtensions = /\.(?:png|jpe?g|gif|webp|avif)$/i;

function longestBacktickRun(value: string): number {
  let longest = 0;
  let current = 0;
  for (const char of value) {
    if (char === "`") {
      current += 1;
      longest = Math.max(longest, current);
    } else {
      current = 0;
    }
  }
  return longest;
}

export function inlineCode(value: string): string {
  const fence = "`".repeat(Math.max(1, longestBacktickRun(value) + 1));
  return `${fence}${value}${fence}`;
}

export function fencedCode(value: string, maxLength: number): string {
  if (value.trim().length === 0) return "*No text content*";
  const text = value.slice(0, maxLength);
  const fence = "`".repeat(Math.max(3, longestBacktickRun(text) + 1));
  return `${fence}\n${text}\n${fence}`;
}

function singleLine(value: string, maxLength: number): string {
  const collapsed = value.replace(/\s+/g, " ").trim();
  return collapsed.length > maxLength
    ? `${collapsed.slice(0, Math.max(0, maxLength - 1))}…`
    : collapsed;
}

function safeHttpsUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function isImageAttachment(attachment: {
  readonly name: string;
  readonly contentType: string | null;
}): boolean {
  if (attachment.contentType?.toLowerCase().startsWith("image/")) return true;
  return (
    attachment.contentType === null && ImageExtensions.test(attachment.name)
  );
}

function authorValue(entry: SnipeEntry): string {
  return entry.author ? `<@${entry.author.id}>` : "*Unknown author*";
}

function attachmentRows(entry: SnipeEntry): CardRow[] {
  if (entry.attachments.length === 0) return [];
  const lines = entry.attachments
    .slice(0, MaxAttachmentLinks)
    .map((attachment) => {
      const name = inlineCode(singleLine(attachment.name, 60));
      const url = safeHttpsUrl(attachment.url);
      return url ? `• ${name} — ${url}` : `• ${name}`;
    });
  const hidden = entry.attachments.length - MaxAttachmentLinks;
  if (hidden > 0) lines.push(`-# ${hidden} more attachment(s).`);
  return [{ label: "Attachments", value: lines.join("\n") }];
}

function thumbnailFor(entry: SnipeEntry): string | undefined {
  for (const attachment of entry.attachments) {
    if (!isImageAttachment(attachment)) continue;
    const url = safeHttpsUrl(attachment.url);
    if (url) return url;
  }
  return undefined;
}

export interface SnipeViewOptions {
  readonly index: number;
  readonly total: number;
}

export interface SnipeView {
  readonly title: string;
  readonly accent: CardAccent;
  readonly sections: readonly CardSection[];
  readonly thumbnailUrl?: string | undefined;
  readonly footer: string;
}

export function buildSnipeView(
  entry: SnipeEntry,
  options: SnipeViewOptions,
): SnipeView {
  const edited = entry.kind === "edit";
  const contextRows: CardRow[] = [
    { label: "Author", value: authorValue(entry) },
    {
      label: "Sent",
      value: `${formatTimestamp(new Date(entry.createdAt), "f")} (${formatTimestamp(
        new Date(entry.createdAt),
        "R",
      )})`,
    },
    {
      label: edited ? "Edited" : "Deleted",
      value: `${formatTimestamp(new Date(entry.recordedAt), "f")} (${formatTimestamp(
        new Date(entry.recordedAt),
        "R",
      )})`,
    },
  ];
  if (entry.author?.bot) {
    contextRows.push({ label: "Note", value: "This message was sent by a bot." });
  }

  const contentRows: CardRow[] =
    entry.kind === "delete"
      ? [
          {
            label: "Content",
            value: fencedCode(entry.content, MaxContentLength),
          },
        ]
      : [
          {
            label: "Before",
            value: fencedCode(entry.content, MaxContentLength),
          },
          {
            label: "After",
            value: fencedCode(entry.afterContent ?? "", MaxAfterLength),
          },
        ];

  const sections: CardSection[] = [
    { rows: contextRows },
    { rows: contentRows },
  ];
  const attachments = attachmentRows(entry);
  if (attachments.length > 0) sections.push({ rows: attachments });

  const index = Math.max(1, Math.trunc(options.index));
  const total = Math.max(1, Math.trunc(options.total));

  return {
    title: entry.kind === "delete" ? "Deleted message" : "Edited message",
    accent: entry.kind === "delete" ? "danger" : "warning",
    sections,
    thumbnailUrl: thumbnailFor(entry),
    footer: `Message ${entry.messageId} · ${index} of ${total} · <#${entry.channelId}>`,
  };
}

export function renderSnipeCard(
  entry: SnipeEntry,
  options: SnipeViewOptions,
): CardReply {
  const view = buildSnipeView(entry, options);
  return makeCard(view.accent, view.title, view.sections, {
    ...(view.thumbnailUrl ? { thumbnailUrl: view.thumbnailUrl } : {}),
    footer: view.footer,
  });
}

export function renderEmptySnipeCard(kind: SnipeKind): CardReply {
  const noun = kind === "delete" ? "deleted" : "edited";
  return makeEmptyCard(
    kind === "delete" ? "No deleted messages" : "No edited messages",
    `Nothing ${noun} has been cached for this channel within the configured window.`,
    `Messages are only available after a${kind === "edit" ? "n edit" : " deletion"} the bot can see.`,
  );
}

export function renderIndexOutOfRangeCard(
  kind: SnipeKind,
  index: number,
  total: number,
): CardReply {
  const noun = kind === "delete" ? "deleted" : "edited";
  return makeInfoCard("Nothing at that index", [
    `Only **${total}** ${noun} message(s) are cached for this channel.`,
    `Use an index from **1** to **${total}** (you asked for ${index}).`,
  ]);
}

export function renderPermissionDeniedCard(): CardReply {
  return makeErrorCard(
    "Missing permissions",
    "You need the **Manage Messages** permission in the target channel to view cached message content.",
  );
}

export function renderInvalidConfigCard(): CardReply {
  return makeWarningCard(
    "Snipe unavailable",
    "This server's snipe configuration is invalid, so the feature is disabled. An administrator must correct it in the dashboard or the `/lumi` panel.",
  );
}

export function renderChannelUnavailableCard(): CardReply {
  return makeErrorCard(
    "Channel unavailable",
    "I could not resolve a readable text channel for that request.",
  );
}

export function renderServerOnlyCard(): CardReply {
  return makeErrorCard(
    "Server only",
    "Snipe only works inside a server channel.",
  );
}

export interface SnipeAuditInput {
  readonly actorId: string;
  readonly kind: SnipeKind;
  readonly index: number;
  readonly entry: SnipeEntry;
}

export function renderSnipeAuditCard(input: SnipeAuditInput): CardReply {
  return makeCard(
    "warning",
    "Snipe used",
    [
      {
        rows: [
          { label: "Actor", value: `<@${input.actorId}>` },
          { label: "Channel", value: `<#${input.entry.channelId}>` },
          { label: "Message", value: inlineCode(input.entry.messageId) },
          { label: "Author", value: authorValue(input.entry) },
          {
            label: "Action",
            value: input.kind === "delete" ? "Deleted message" : "Edited message",
          },
        ],
      },
    ],
    {
      footer: `Snipe index ${input.index} · ${formatTimestamp(new Date(), "f")}`,
    },
  );
}
