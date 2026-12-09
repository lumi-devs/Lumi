import {
  type CardReply,
  type CardRow,
  formatTimestamp,
  makeEmptyCard,
  makeInfoCard,
  makeListCard,
  makeSuccessCard,
} from "@lumi/ui";
import type { ReminderRecord } from "./store.js";

const TextLimit = 1500;

function cut(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

export function shortReminderId(id: string): string {
  return id.slice(0, 8);
}

export function truncateReminderMessage(message: string): string {
  return cut(message, TextLimit);
}

const scheduledAt = (date: Date): string =>
  `${formatTimestamp(date, "F")} (${formatTimestamp(date, "R")})`;

function repeatRow(reminder: ReminderRecord): CardRow[] {
  return reminder.recurringCron
    ? [{ label: "Repeats", value: `\`${reminder.recurringCron}\` (UTC)` }]
    : [];
}

export function reminderDeliveryCard(
  reminder: ReminderRecord,
  viaChannel: boolean,
): CardReply {
  const rows: (string | CardRow)[] = [cut(reminder.message, TextLimit)];
  if (viaChannel) rows.push({ label: "For", value: `<@${reminder.userId}>` });
  rows.push(...repeatRow(reminder));

  return makeInfoCard("⏰ Reminder", [{ rows }], {
    subtitle: `Scheduled ${formatTimestamp(reminder.createdAt, "R")}`,
    footer: `Reminder ${shortReminderId(reminder.id)}`,
  });
}

export function reminderCreatedCard(
  reminder: ReminderRecord,
  nextAt: Date,
): CardReply {
  const rows: (string | CardRow)[] = [
    { label: "When", value: scheduledAt(nextAt) },
    { label: "Message", value: cut(reminder.message, TextLimit) },
    ...repeatRow(reminder),
  ];
  if (reminder.channelId) {
    rows.push({ label: "Fallback channel", value: `<#${reminder.channelId}>` });
  }
  rows.push({
    label: "Cancel",
    value: `\`/remind cancel id:${shortReminderId(reminder.id)}\``,
  });

  return makeSuccessCard("Reminder set", [{ rows }], {
    footer: `Reminder ${shortReminderId(reminder.id)}`,
  });
}

export function reminderListCard(
  reminders: ReminderRecord[],
  totalCount = reminders.length,
): CardReply {
  if (reminders.length === 0) {
    return makeEmptyCard(
      "⏰ Your reminders",
      "No active reminders.",
      "Create one with `/remind create`.",
    );
  }

  const items = reminders.map((reminder) => {
    const repeat = reminder.recurringCron
      ? ` · repeats \`${reminder.recurringCron}\``
      : "";
    const status = reminder.status === "pending" ? "" : ` · ${reminder.status}`;
    return `\`${shortReminderId(reminder.id)}\` · ${formatTimestamp(reminder.remindAt, "R")} · ${cut(reminder.message, 120)}${repeat}${status}`;
  });

  const footer =
    totalCount > reminders.length
      ? `Showing first ${reminders.length} of ${totalCount} active reminders`
      : `${reminders.length} active reminder${reminders.length === 1 ? "" : "s"}`;

  return makeListCard("⏰ Your reminders", items, {
    subtitle: "Soonest first",
    footer,
  });
}

export function reminderCancelledCard(reminder: ReminderRecord): CardReply {
  return makeSuccessCard("Reminder cancelled", [
    {
      rows: [
        { label: "Reminder", value: `\`${shortReminderId(reminder.id)}\`` },
        { label: "Message", value: cut(reminder.message, TextLimit) },
      ],
    },
  ]);
}

export function reminderClearedCard(count: number): CardReply {
  return makeSuccessCard(
    "Reminders cleared",
    count === 1
      ? "Cancelled 1 active reminder."
      : `Cancelled ${count} active reminders.`,
  );
}

export function reminderSnoozedCard(
  reminder: ReminderRecord,
  nextAt: Date,
): CardReply {
  return makeSuccessCard("Reminder snoozed", [
    {
      rows: [
        { label: "Reminder", value: `\`${shortReminderId(reminder.id)}\`` },
        { label: "When", value: scheduledAt(nextAt) },
        { label: "Message", value: cut(reminder.message, TextLimit) },
      ],
    },
  ]);
}
