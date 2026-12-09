import {
  type CardReply,
  type CardRow,
  type CardSection,
  confirmCard,
  createActionButton,
  createStringSelectMenu,
  formatTimestamp,
  makeCard,
  makeEmptyCard,
  makeInfoCard,
  row,
} from "@lumi/ui";
import { ButtonStyle } from "discord.js";
import type { TicketQuestion } from "./config.js";
import { Priorities, type Priority, PriorityEmoji } from "./constants.js";
import type {
  TicketCategoryRecord,
  TicketPanelRecord,
  TicketRecord,
} from "./repository.js";
import { TicketIds } from "./routing.js";

const clip = (value: string, max: number): string =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;

const RowsPerSection = 5;
const MaxSections = 3;

const priorityLabel = (value: string): string =>
  `${value.charAt(0).toUpperCase()}${value.slice(1)}`;

const priorityRowValue = (value: string): string =>
  `${PriorityEmoji[value as Priority] ?? "🔵"} ${priorityLabel(value)}`;

function priorityActionRows(ticket: TicketRecord): ReturnType<typeof row>[] {
  return [
    row(
      createStringSelectMenu({
        customId: TicketIds.prioritySet(ticket.id),
        placeholder: "Set priority…",
        options: Priorities.map((priority) => ({
          label: `${PriorityEmoji[priority]} ${priorityLabel(priority)}`,
          value: priority,
          default: priority === ticket.priority,
        })),
      }),
    ),
  ];
}

const closedByLabel = (closedBy: string | null): string => {
  if (!closedBy) return "Unknown";
  if (closedBy === "system") return "Closed automatically";
  return `<@${closedBy}>`;
};

export function panelCard(
  panel: TicketPanelRecord,
  categories: readonly TicketCategoryRecord[],
): CardReply {
  const usable = categories.filter((category) => category.enabled).slice(0, 25);

  if (usable.length === 0) {
    return makeEmptyCard(
      "No categories yet",
      "This ticket panel has no categories to choose from.",
      "Add one with `/ticket category add`, then post the panel again.",
    );
  }

  const capacity = RowsPerSection * MaxSections;
  const shown = usable.length > capacity ? capacity - 1 : usable.length;
  const visible = usable.slice(0, shown);
  const hidden = usable.length - shown;
  const categoryRows: string[] = visible.map(
    (category) =>
      `${category.emoji ? `${category.emoji} ` : ""}**${clip(category.name, 60)}** — ${
        category.description
          ? clip(category.description, 120)
          : `Default priority: ${priorityLabel(category.defaultPriority)}`
      }`,
  );
  if (hidden > 0) {
    categoryRows.push(`-# ${hidden} more categories in the menu below.`);
  }

  const sections: CardSection[] = [];
  for (let index = 0; index < categoryRows.length; index += RowsPerSection) {
    sections.push({
      ...(index === 0 ? { label: "Categories" } : {}),
      rows: categoryRows.slice(index, index + RowsPerSection),
    });
  }

  const actionRows = [
    row(
      createStringSelectMenu({
        customId: TicketIds.panelSelect(panel.id),
        placeholder: "Select a ticket category…",
        options: usable.map((category) => ({
          label: clip(category.name, 100),
          value: category.id,
          ...(category.description
            ? { description: clip(category.description, 100) }
            : {}),
          ...(category.emoji ? { emoji: category.emoji } : {}),
        })),
      }),
    ),
  ];
  const defaultCategory = usable[0];
  if (defaultCategory) {
    actionRows.push(
      row(
        createActionButton({
          customId: TicketIds.panelOpen(panel.id, defaultCategory.id),
          label: "Open ticket",
          emoji: "🎫",
          style: ButtonStyle.Success,
        }),
      ),
    );
  }

  return makeCard("info", panel.title, sections, {
    subtitle:
      panel.description ?? "Choose a category to open a private support thread.",
    footer:
      "Private threads are visible to you, ticket staff, and members with Manage Threads here.",
    actionRows,
    separatorAboveActionRows: true,
  });
}

export function ticketOpenedCard(
  ticket: TicketRecord,
  category: TicketCategoryRecord | null,
  answers: readonly string[],
  questions: readonly TicketQuestion[],
  openerId: string,
  pingRoleIds: readonly string[] = [],
): CardReply {
  const details: CardRow[] = [
    { label: "Opened by", value: `<@${openerId}>` },
    { label: "Priority", value: priorityRowValue(ticket.priority) },
    ...(ticket.subject
      ? [{ label: "Subject", value: clip(ticket.subject, 200) }]
      : []),
    ...(pingRoleIds.length > 0
      ? [
          {
            label: "Staff pinged",
            value: pingRoleIds.map((roleId) => `<@&${roleId}>`).join(" "),
          },
        ]
      : []),
  ];

  const visibleAnswers =
    questions.length > 4 ? questions.slice(0, 4) : questions;
  const answerRows: (string | CardRow)[] = visibleAnswers.map(
    (question, index) => ({
      label: clip(question.label, 80),
      value: clip(answers[index]?.trim() || "No answer provided", 300),
    }),
  );
  if (questions.length > visibleAnswers.length) {
    const remaining = questions.length - visibleAnswers.length;
    answerRows.push(
      `-# ${remaining} more answer${remaining === 1 ? "" : "s"} in the transcript.`,
    );
  }

  const sections: CardSection[] = [{ label: "Details", rows: details }];
  if (answerRows.length > 0) {
    sections.push({ label: "Answers", rows: answerRows });
  }
  if (category?.openingMessage) {
    sections.push({ rows: [clip(category.openingMessage, 1500)] });
  }

  return makeCard("success", "Ticket opened", sections, {
    subtitle: category?.name ?? "Support ticket",
    statusBadge: { status: "open", label: "Open" },
    footer: `Ticket ${ticket.id}`,
    actionRows: priorityActionRows(ticket),
    separatorAboveActionRows: true,
  });
}

export function ticketInfoCard(
  ticket: TicketRecord,
  notesCount: number,
): CardReply {
  const open = ticket.status === "open";
  const feedback = ticket.feedback
    ? `${ticket.feedback}/5${ticket.feedbackComment ? ` — ${clip(ticket.feedbackComment, 200)}` : ""}`
    : "Not rated";

  const details: CardRow[] = [
    { label: "Opened by", value: `<@${ticket.userId}>` },
    {
      label: "Claimed by",
      value: ticket.claimedBy ? `<@${ticket.claimedBy}>` : "Unclaimed",
    },
    { label: "Priority", value: priorityRowValue(ticket.priority) },
    {
      label: "Opened",
      value: `${formatTimestamp(ticket.createdAt, "R")} · ${formatTimestamp(ticket.createdAt, "f")}`,
    },
  ];

  const activity: CardRow[] = [
    {
      label: "Last activity",
      value: formatTimestamp(ticket.lastActivityAt, "R"),
    },
    { label: "Staff notes", value: String(notesCount) },
    { label: "Feedback", value: feedback },
  ];

  const sections: CardSection[] = [
    { label: "Ticket", rows: details },
    { label: "Activity", rows: activity },
  ];

  if (!open) {
    const closure: CardRow[] = [
      { label: "Closed by", value: closedByLabel(ticket.closedBy) },
      {
        label: "Closed",
        value: ticket.closedAt
          ? formatTimestamp(ticket.closedAt, "R")
          : "Unknown",
      },
      { label: "Reason", value: ticket.closeReason ?? "No reason given" },
    ];
    if (ticket.transcriptUrl && /^https?:\/\//i.test(ticket.transcriptUrl)) {
      closure.push({
        label: "Transcript",
        value: `[Open transcript](${ticket.transcriptUrl})`,
      });
    }
    sections.push({ label: "Closure", rows: closure });
  }

  return makeCard(open ? "info" : "muted", "Ticket details", sections, {
    subtitle: ticket.category?.name ?? "Support ticket",
    statusBadge: {
      status: open ? "open" : "closed",
      label: open ? "Open" : "Closed",
    },
    footer: `Ticket ${ticket.id}`,
    ...(open
      ? {
          actionRows: priorityActionRows(ticket),
          separatorAboveActionRows: true,
        }
      : {}),
  });
}

export function closeConfirmCard(
  ticket: TicketRecord,
  reopenOnUserMessage = false,
): CardReply {
  return confirmCard(
    "Close this ticket",
    [
      {
        label: "Ticket",
        rows: [
          { label: "Opened by", value: `<@${ticket.userId}>` },
          { label: "Category", value: ticket.category?.name ?? "No category" },
          { label: "Priority", value: priorityRowValue(ticket.priority) },
        ],
      },
      {
        rows: [
          reopenOnUserMessage
            ? "Closing archives the thread and saves a transcript. The opener can reply again to reopen it."
            : "Closing locks and archives the thread and saves a transcript. Members cannot reply here afterwards.",
        ],
      },
    ],
    {
      confirmId: TicketIds.closeConfirm(ticket.id),
      cancelId: TicketIds.closeCancel(ticket.id),
      danger: true,
      confirmLabel: "Close ticket",
      cancelLabel: "Keep open",
      footer: `Ticket ${ticket.id}`,
    },
  );
}

export function closeCancelledCard(): CardReply {
  return makeInfoCard(
    "Ticket left open",
    "Nothing changed. Run `/ticket close` again when you want to close it.",
  );
}

export interface TicketCloseSummary {
  readonly ticket: TicketRecord;
  readonly transcript: {
    readonly bytes: number;
    readonly truncated: boolean;
    readonly renderedMessages: number;
    readonly totalMessages: number;
    readonly renderedNotes: number;
    readonly totalNotes: number;
  } | null;
  readonly transcriptUrl: string | null;
  readonly threadArchived: boolean;
}

export function ticketClosedCard(
  summary: TicketCloseSummary,
  actorId: string,
): CardReply {
  const { ticket } = summary;
  const outcome: CardRow[] = [
    {
      label: "Closed by",
      value: actorId === "system" ? "Closed automatically" : `<@${actorId}>`,
    },
    {
      label: "Thread",
      value: summary.threadArchived
        ? "Locked and archived"
        : "Already gone from the server",
    },
    { label: "Reason", value: ticket.closeReason ?? "No reason given" },
  ];

  const transcript: CardRow[] = [];
  if (summary.transcriptUrl) {
    transcript.push({
      label: "Link",
      value: `[Open transcript](${summary.transcriptUrl})`,
    });
  } else if (summary.transcript) {
    transcript.push({
      label: "Upload",
      value:
        "Failed — set a transcript channel in the Tickets settings (`/lumi`) and check my Send Messages permission there.",
    });
  } else {
    transcript.push({
      label: "Transcript",
      value:
        "Not written — I could not save the transcript. Ask an administrator to check the ticket logs and free disk space.",
    });
  }
  if (summary.transcript) {
    transcript.push({
      label: "Size",
      value: `${Math.max(1, Math.round(summary.transcript.bytes / 1024))} KB`,
    });
    if (summary.transcript.truncated) {
      const cuts: string[] = [];
      if (
        summary.transcript.renderedMessages < summary.transcript.totalMessages
      ) {
        cuts.push(
          `${summary.transcript.renderedMessages} of ${summary.transcript.totalMessages} messages`,
        );
      }
      if (summary.transcript.renderedNotes < summary.transcript.totalNotes) {
        cuts.push(
          `${summary.transcript.renderedNotes} of ${summary.transcript.totalNotes} notes`,
        );
      }
      transcript.push({
        label: "Truncated",
        value: cuts.join(" · ") || "Stopped at the document size limit",
      });
    }
  }

  const sections: CardSection[] = [{ label: "Outcome", rows: outcome }];
  if (transcript.length > 0) {
    sections.push({ label: "Transcript", rows: transcript });
  }

  return makeCard("success", "Ticket closed", sections, {
    subtitle: ticket.category?.name ?? "Support ticket",
    footer: `Ticket ${ticket.id}`,
  });
}
