import type { CardAccent, CardReply, CardRow, CardSection } from "@lumi/ui";
import { formatTimestamp, makeCard } from "@lumi/ui";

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
  const text = value.slice(0, maxLength);
  if (!text) return "*No content*";
  const fence = "`".repeat(Math.max(3, longestBacktickRun(text) + 1));
  return `${fence}\n${text}\n${fence}`;
}

export function clipText(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  return `${value.slice(0, Math.max(0, maxLength - 1))}…`;
}

export function singleLine(value: string, maxLength: number): string {
  return clipText(value.replace(/\s+/g, " ").trim(), maxLength);
}

export interface GuildInfo {
  readonly id: string;
  readonly name: string;
}

export function userRef(userId: string): string {
  return `<@${userId}> (${inlineCode(userId)})`;
}

export function roleRef(roleId: string): string {
  return `<@&${roleId}> (${inlineCode(roleId)})`;
}

export function channelRef(channelId: string): string {
  return `<#${channelId}> (${inlineCode(channelId)})`;
}

export function row(
  label: string,
  value: string | null | undefined,
): CardRow | null {
  if (value === null || value === undefined || value.length === 0) return null;
  return { label, value };
}

export function compactRows(
  rows: readonly (CardRow | null | undefined)[],
): CardRow[] {
  return rows.filter(
    (entry): entry is CardRow => entry != null && entry.value.length > 0,
  );
}

export interface LogCardModel {
  readonly accent: CardAccent;
  readonly title: string;
  readonly context: readonly CardRow[];
  readonly details: readonly CardRow[];
  readonly footer: string;
  readonly thumbnailUrl?: string | undefined;
}

export interface LogCardInput {
  readonly accent: CardAccent;
  readonly title: string;
  readonly guild: GuildInfo;
  readonly target?: CardRow | null | undefined;
  readonly actorId?: string | null | undefined;
  readonly reason?: string | null | undefined;
  readonly details?: readonly (CardRow | null | undefined)[] | undefined;
  readonly thumbnailUrl?: string | null | undefined;
  readonly at?: Date | undefined;
}

export function guildFooter(guild: GuildInfo, at: Date = new Date()): string {
  return `Guild ${singleLine(guild.name, 60)} · ${formatTimestamp(at, "f")}`;
}

export function logCard(input: LogCardInput): LogCardModel {
  const reason = input.reason ? singleLine(input.reason, 400) : null;
  const context = compactRows([
    input.target,
    input.actorId ? row("Actor", userRef(input.actorId)) : null,
    reason ? row("Reason", inlineCode(reason)) : null,
  ]);
  return {
    accent: input.accent,
    title: input.title,
    context,
    details: compactRows(input.details ?? []),
    footer: guildFooter(input.guild, input.at),
    ...(input.thumbnailUrl ? { thumbnailUrl: input.thumbnailUrl } : {}),
  };
}

export function renderLogCard(model: LogCardModel): CardReply {
  const sections: CardSection[] = [];
  if (model.context.length > 0) {
    sections.push({ rows: model.context });
  }
  if (model.details.length > 0) {
    sections.push({ rows: model.details });
  }
  return makeCard(model.accent, model.title, sections, {
    ...(model.thumbnailUrl ? { thumbnailUrl: model.thumbnailUrl } : {}),
    footer: model.footer,
  });
}


export function boundedList(
  values: readonly string[],
  max: number,
  format: (value: string) => string = (value) => value,
): string | null {
  if (values.length === 0) return null;
  const shown = values.slice(0, max).map(format).join(", ");
  if (values.length <= max) return shown;
  return `${shown} and ${values.length - max} more`;
}
