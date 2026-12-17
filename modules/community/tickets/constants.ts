export const TicketsModuleName = "tickets";
export const TicketsConfigKey = "tickets";

export const Priorities = ["low", "normal", "high", "urgent"] as const;
export type Priority = (typeof Priorities)[number];

export const AssignmentModes = ["round-robin", "least-open"] as const;
export type AssignmentMode = (typeof AssignmentModes)[number];

export const PriorityEmoji: Record<Priority, string> = {
  low: "🟢",
  normal: "🔵",
  high: "🟠",
  urgent: "🔴",
};

export const TicketChannelCachePrefix = "lumi:tickets:ch:";
export const TicketOpenSessionPrefix = "tickets:open-session:";
export const TicketAssignLockPrefix = "tickets:assign:";
export const TicketSlaLockPrefix = "tickets:sla:";
export const TicketReopenLockPrefix = "tickets:reopen:";
export const TicketCreateLockPrefix = "tickets:create:";


