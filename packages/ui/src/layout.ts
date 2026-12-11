export const StatusGlyphs = {
  online: "●",
  paused: "○",
  degraded: "◐",
  done: "✓",
  warning: "!",
  failed: "✕",
} as const;

export type CardStatus = keyof typeof StatusGlyphs;

const StatusAliases: Record<string, CardStatus> = {
  online: "online",
  active: "online",
  enabled: "online",
  running: "online",
  open: "online",
  paused: "paused",
  disabled: "paused",
  inactive: "paused",
  off: "paused",
  offline: "paused",
  archived: "paused",
  degraded: "degraded",
  partial: "degraded",
  pending: "degraded",
  idle: "degraded",
  done: "done",
  success: "done",
  completed: "done",
  created: "done",
  saved: "done",
  closed: "done",
  warning: "warning",
  locked: "warning",
  attention: "warning",
  dnd: "warning",
  failed: "failed",
  error: "failed",
  danger: "failed",
};

export function statusGlyph(status: CardStatus | string): string {
  const key = StatusAliases[status.toLowerCase()];
  return key ? StatusGlyphs[key] : StatusGlyphs.paused;
}

export function formatStatusBadge(status: string, label?: string): string {
  const normalized = status.toLowerCase();
  let icon = "⚪";
  switch (normalized) {
    case "online":
    case "success":
    case "enabled":
    case "active":
      icon = "🟢";
      break;
    case "idle":
    case "warning":
    case "pending":
      icon = "🟡";
      break;
    case "dnd":
    case "error":
    case "disabled":
    case "failed":
      icon = "🔴";
      break;
    case "offline":
    case "inactive":
      icon = "⚪";
      break;
    default:
      icon = "🔘";
      break;
  }
  const text = label ?? status.toUpperCase();
  return `${icon} \`${text}\``;
}

export function formatSubtitle(text: string, icon?: string): string {
  const formatted = icon ? `${icon} ${text}` : text;
  return `-# ${formatted}`;
}

export function formatBreadcrumbs(
  crumbs: readonly string[],
  separator = " ❯ ",
): string {
  return crumbs
    .map((crumb, idx) => (idx === crumbs.length - 1 ? `**${crumb}**` : crumb))
    .join(separator);
}

export type TimestampStyle = "t" | "T" | "d" | "D" | "f" | "F" | "R";

export function formatTimestamp(
  value: Date | string,
  style: TimestampStyle = "f",
): string {
  const time = value instanceof Date ? value.getTime() : Date.parse(value);
  if (!Number.isFinite(time)) return "Unknown";
  return `<t:${Math.floor(time / 1000)}:${style}>`;
}

export function formatPageFooter(
  pageIndex: number,
  totalPages: number,
  hintOrTotalItems?: string | number,
): string {
  const pageStr = `Page ${pageIndex + 1} of ${Math.max(1, totalPages)}`;
  if (typeof hintOrTotalItems === "number") {
    return `${pageStr} · ${hintOrTotalItems} item${hintOrTotalItems === 1 ? "" : "s"}`;
  }
  if (typeof hintOrTotalItems === "string" && hintOrTotalItems.length > 0) {
    return `${pageStr} · ${hintOrTotalItems}`;
  }
  return pageStr;
}
