import type { ModuleServices } from "@lumi/module-kit";
import { z } from "zod";

export const StickyConfigSchema = z.object({
  defaultThreshold: z.number().int().min(1).max(20).default(2),
  maxPerGuild: z.number().int().min(1).max(20).default(6),
});

export type StickyConfig = z.infer<typeof StickyConfigSchema>;

export const StickyRecordSchema = z.object({
  channelId: z.string(),
  content: z.string().min(1).max(2000),
  lastMessageId: z.string().nullable(),
  threshold: z.number().int().min(1).max(20),
  messageCount: z.number().int().min(0),
  createdBy: z.string(),
  updatedAt: z.number(),
});

export type StickyRecord = z.infer<typeof StickyRecordSchema>;

const KeyPrefix = "channel:";

function stickyKey(channelId: string): string {
  return `${KeyPrefix}${channelId}`;
}

export async function getSticky(
  services: ModuleServices,
  guildId: string,
  channelId: string,
): Promise<StickyRecord | null> {
  const raw = await services.data
    .guild(guildId)
    .get<unknown>(stickyKey(channelId));
  if (!raw) return null;
  const parsed = StickyRecordSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export async function setSticky(
  services: ModuleServices,
  guildId: string,
  record: StickyRecord,
): Promise<void> {
  await services.data
    .guild(guildId)
    .set(stickyKey(record.channelId), record);
}

export async function deleteSticky(
  services: ModuleServices,
  guildId: string,
  channelId: string,
): Promise<void> {
  await services.data.guild(guildId).delete(stickyKey(channelId));
}

export async function listStickies(
  services: ModuleServices,
  guildId: string,
): Promise<StickyRecord[]> {
  const { rows } = await services.data.guild(guildId).list<unknown>({
    prefix: KeyPrefix,
    limit: 50,
  });
  const records: StickyRecord[] = [];
  for (const row of rows) {
    const parsed = StickyRecordSchema.safeParse(row.value);
    if (parsed.success) records.push(parsed.data);
  }
  return records.sort((a, b) => a.updatedAt - b.updatedAt);
}

export async function clearStickies(
  services: ModuleServices,
  guildId: string,
): Promise<number> {
  const existing = await listStickies(services, guildId);
  for (const record of existing) {
    await deleteSticky(services, guildId, record.channelId);
  }
  return existing.length;
}

export interface StickyTemplateContext {
  readonly guildName: string;
  readonly guildId: string;
  readonly memberCount: number;
  readonly channelId: string;
  readonly channelName: string;
  readonly userId?: string;
  readonly username?: string;
}

export function renderStickyContent(
  template: string,
  ctx: StickyTemplateContext,
): string {
  return template
    .replaceAll("{servername}", ctx.guildName)
    .replaceAll("{serverid}", ctx.guildId)
    .replaceAll("{membercount}", String(ctx.memberCount))
    .replaceAll("{channel}", `<#${ctx.channelId}>`)
    .replaceAll("{channelname}", ctx.channelName)
    .replaceAll("{user}", ctx.userId ? `<@${ctx.userId}>` : "")
    .replaceAll("{username}", ctx.username ?? "");
}
