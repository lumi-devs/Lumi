import { mkdir, open, readFile, unlink } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { ModuleServices } from "@lumi/module-kit";
import {
  type CardSection,
  cardCreateOptions,
  makeCard,
} from "@lumi/ui";
import { AttachmentBuilder, type Guild } from "discord.js";
import type { TicketsConfig } from "./config.js";
import {
  type TranscriptData,
  type TranscriptMessage,
  type TranscriptNote,
  transcriptChunks,
} from "./html.js";
import type {
  TicketMessageRecord,
  TicketNoteRecord,
  TicketRecord,
} from "./repository.js";

const TranscriptRoot = "data/transcripts";

/** Hard cap on the HTML written for one ticket transcript. */
export const TranscriptMaxBytes = 5 * 1024 * 1024;

/** Discord's non-boosted attachment ceiling; larger files are never uploaded. */
export const TranscriptUploadMaxBytes = 8 * 1024 * 1024;

function safeSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 100) || "unknown";
}

export function transcriptRelativePath(
  guildId: string,
  ticketId: string,
): string {
  return `${TranscriptRoot}/${safeSegment(guildId)}/${safeSegment(ticketId)}.html`;
}

export function transcriptAbsolutePath(
  guildId: string,
  ticketId: string,
): string {
  return resolve(process.cwd(), transcriptRelativePath(guildId, ticketId));
}

export async function deleteTranscriptFile(
  guildId: string,
  ticketId: string,
): Promise<void> {
  await unlink(transcriptAbsolutePath(guildId, ticketId)).catch(
    () => undefined,
  );
}

export interface TranscriptFileResult {
  readonly path: string;
  readonly bytes: number;
  readonly truncated: boolean;
  readonly renderedMessages: number;
  readonly totalMessages: number;
  readonly renderedNotes: number;
  readonly totalNotes: number;
}

/**
 * Streams the transcript to disk fragment by fragment. The document is capped
 * at `maxBytes`; messages beyond the cap are replaced with a truncation banner
 * inside the HTML and reported on the returned result.
 */
export async function writeTranscriptFile(
  guildId: string,
  ticketId: string,
  data: {
    ticket: TicketRecord;
    guild: Guild | null;
    messages: readonly TicketMessageRecord[];
    notes: readonly TicketNoteRecord[];
  },
  maxBytes = TranscriptMaxBytes,
): Promise<TranscriptFileResult> {
  const path = transcriptAbsolutePath(guildId, ticketId);
  await mkdir(dirname(path), { recursive: true });
  const chunks = transcriptChunks(buildTranscriptData(data), maxBytes);
  const handle = await open(path, "w");
  try {
    for (const chunk of chunks.chunks) {
      await handle.write(chunk);
    }
  } finally {
    await handle.close();
  }
  return {
    path,
    bytes: chunks.bytes,
    truncated: chunks.truncated,
    renderedMessages: chunks.renderedMessages,
    totalMessages: chunks.totalMessages,
    renderedNotes: chunks.renderedNotes,
    totalNotes: chunks.totalNotes,
  };
}

export function buildTranscriptData(input: {
  ticket: TicketRecord;
  guild: Guild | null;
  messages: readonly TicketMessageRecord[];
  notes: readonly TicketNoteRecord[];
}): TranscriptData {
  const messages: TranscriptMessage[] = input.messages.map((message) => ({
    authorId: message.authorId,
    authorName: message.authorName,
    content: message.content,
    createdAt: message.createdAt,
    attachments: message.attachments,
  }));
  const notes: TranscriptNote[] = input.notes.map((note) => ({
    authorId: note.authorId,
    content: note.content,
    createdAt: note.createdAt,
  }));
  return {
    ticketId: input.ticket.id,
    guildId: input.ticket.guildId,
    guildName: input.guild?.name ?? null,
    categoryName: input.ticket.category?.name ?? null,
    userId: input.ticket.userId,
    subject: input.ticket.subject,
    status: input.ticket.status,
    priority: input.ticket.priority,
    claimedBy: input.ticket.claimedBy,
    closeReason: input.ticket.closeReason,
    closedBy: input.ticket.closedBy,
    createdAt: input.ticket.createdAt,
    closedAt: input.ticket.closedAt,
    messages,
    notes,
  };
}

/**
 * Uploads the written transcript file to the configured channel. Returns the
 * message URL, or `null` when no channel is configured, the file is over the
 * upload ceiling, or the upload fails. A local filesystem path is never
 * returned as a URL.
 */
export async function uploadTranscript(
  services: ModuleServices,
  config: TicketsConfig,
  ticket: TicketRecord,
  file: TranscriptFileResult,
): Promise<string | null> {
  if (!config.transcriptChannelId) return null;
  if (file.bytes > TranscriptUploadMaxBytes) return null;
  const channel = await services.client.channels
    .fetch(config.transcriptChannelId)
    .catch(() => null);
  if (!channel?.isTextBased() || !("send" in channel)) return null;

  const html = await readFile(file.path);
  const attachment = new AttachmentBuilder(html, {
    name: `ticket-${safeSegment(ticket.id)}.html`,
  });
  const messages = file.truncated
    ? `${file.renderedMessages} of ${file.totalMessages}`
    : `${file.totalMessages}`;
  const notes = file.truncated
    ? `${file.renderedNotes} of ${file.totalNotes}`
    : `${file.totalNotes}`;
  const sections: CardSection[] = [
    {
      label: "Ticket",
      rows: [
        { label: "Opened by", value: `<@${ticket.userId}>` },
        {
          label: "Closed by",
          value:
            ticket.closedBy === "system"
              ? "Closed automatically"
              : ticket.closedBy
                ? `<@${ticket.closedBy}>`
                : "Unknown",
        },
        { label: "Reason", value: ticket.closeReason ?? "No reason given" },
      ],
    },
    {
      label: "Contents",
      rows: [
        { label: "Messages", value: messages },
        { label: "Staff notes", value: notes },
        {
          label: "Size",
          value: `${Math.max(1, Math.round(file.bytes / 1024))} KB`,
        },
        ...(file.truncated
          ? [
              {
                label: "Truncated",
                value: "Saved up to the 5 MB document limit",
              },
            ]
          : []),
      ],
    },
  ];
  const card = makeCard("info", "Ticket transcript", sections, {
    subtitle: ticket.category?.name ?? "Support ticket",
    footer: `Ticket ${ticket.id} · HTML attachment does not expire`,
  });

  const message = await channel
    .send({
      ...cardCreateOptions(card),
      files: [attachment],
      allowedMentions: { parse: [] },
    })
    .catch(() => null);
  return message?.url ?? null;
}
