import type { ModuleServices } from "@lumi/module-kit";

const ReactionKeyPrefix = "reaction:";
const ReactionListLimit = 500;

export interface ReactionBinding {
  readonly emoji: string;
  readonly optionId: string;
  readonly roleId: string;
}

export interface ReactionMenuRecord {
  readonly guildId: string;
  readonly groupId: string;
  readonly channelId: string;
  readonly messageId: string;
  readonly created: boolean;
  readonly bindings: readonly ReactionBinding[];
}

function reactionMenuKey(messageId: string): string {
  return `${ReactionKeyPrefix}${messageId}`;
}

function isBinding(value: unknown): value is ReactionBinding {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.emoji === "string" &&
    typeof record.optionId === "string" &&
    typeof record.roleId === "string"
  );
}

function isReactionMenuRecord(value: unknown): value is ReactionMenuRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.guildId === "string" &&
    typeof record.groupId === "string" &&
    typeof record.channelId === "string" &&
    typeof record.messageId === "string" &&
    typeof record.created === "boolean" &&
    Array.isArray(record.bindings) &&
    record.bindings.every(isBinding)
  );
}

export async function loadReactionMenu(
  services: ModuleServices,
  guildId: string,
  messageId: string,
): Promise<ReactionMenuRecord | null> {
  const stored = await services.data
    .guild(guildId)
    .get<unknown>(reactionMenuKey(messageId));
  return isReactionMenuRecord(stored) ? stored : null;
}

export async function saveReactionMenu(
  services: ModuleServices,
  record: ReactionMenuRecord,
): Promise<void> {
  const accessor = services.data.guild(record.guildId);
  if (record.bindings.length === 0) {
    await accessor.delete(reactionMenuKey(record.messageId));
    return;
  }
  await accessor.set(reactionMenuKey(record.messageId), record);
}

export async function deleteReactionMenu(
  services: ModuleServices,
  guildId: string,
  messageId: string,
): Promise<void> {
  await services.data
    .guild(guildId)
    .delete(reactionMenuKey(messageId))
    .catch(() => undefined);
}

export async function listReactionMenus(
  services: ModuleServices,
  guildId: string,
  limit: number = ReactionListLimit,
): Promise<ReactionMenuRecord[]> {
  const page = await services.data.guild(guildId).list<unknown>({
    prefix: ReactionKeyPrefix,
    limit,
  });
  return page.rows
    .map((row) => row.value)
    .filter(isReactionMenuRecord);
}

export async function listReactionMenusForGroup(
  services: ModuleServices,
  guildId: string,
  groupId: string,
): Promise<ReactionMenuRecord[]> {
  const records = await listReactionMenus(services, guildId);
  return records.filter((record) => record.groupId === groupId);
}

export async function deleteReactionMenusForGroup(
  services: ModuleServices,
  guildId: string,
  groupId: string,
): Promise<ReactionMenuRecord[]> {
  const records = await listReactionMenusForGroup(
    services,
    guildId,
    groupId,
  );
  for (const record of records) {
    await deleteReactionMenu(services, guildId, record.messageId);
  }
  return records;
}
