export const TicketsModuleName = "tickets";
export const TicketsConfigKey = "tickets";

export const Priorities = ["low", "normal", "high", "urgent"] as const;
export type Priority = (typeof Priorities)[number];

export const PriorityEmoji: Record<Priority, string> = {
  low: "🟢",
  normal: "🔵",
  high: "🟠",
  urgent: "🔴",
};


