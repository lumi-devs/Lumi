import { logger } from "@lumi/observability";
import type { AudioQueueStats } from "../../../../../modules/community/audio/lib/types.js";
import { serverConfig } from "./env.js";

export interface PermitNodesResponse {
  nodes: string[];
}

export interface RpcConfigField {
  key: string;
  label: string;
  type: string;
  description?: string;
  required?: boolean;
  default?: unknown;
  choices?: string[];
  category?: string;
  min?: number;
  max?: number;
  integer?: boolean;
  channelTypes?: number[];
}

export interface RpcModule {
  name: string;
  displayName: string;
  emoji: string;
  description: string;
  version: string;
  configKey?: string;
  configFields: RpcConfigField[];
  category: string | null;
  origin: "bundled" | "addon";
  enabled: boolean;
}

export interface RpcError {
  error: string;
}

export type RpcResult<T> = { ok: true; data: T } | { ok: false; error: string };

export interface DiscordRole {
  id: string;
  name: string;
  color?: number;
  position?: number;
}

export interface DiscordChannel {
  id: string;
  name: string;
  type: number;
  position?: number;
  parentId?: string | null;
}

export const VoiceChannelTypes = [2, 13] as const;

function isRpcError(value: unknown): value is RpcError {
  return (
    typeof value === "object" &&
    value !== null &&
    "error" in value &&
    typeof (value as RpcError).error === "string"
  );
}

async function rpcRequest<T>(
  path: string,
  init: RequestInit = {},
  timeoutMs = 5000,
): Promise<RpcResult<T>> {
  const config = serverConfig();
  if (!config.rpcUrl) {
    return { ok: false, error: "RPC is not configured." };
  }

  const url = new URL(path, config.rpcUrl);
  const headers = new Headers(init.headers);
  headers.set("accept", "application/json");
  if (config.rpcInternalToken) {
    headers.set("authorization", `Bearer ${config.rpcInternalToken}`);
  }

  try {
    const response = await fetch(url, {
      ...init,
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      return {
        ok: false,
        error: isRpcError(data)
          ? data.error
          : `The bot rejected the request (HTTP ${response.status}).`,
      };
    }
    if (data === null || isRpcError(data)) {
      return { ok: false, error: "The bot returned an invalid response." };
    }
    return { ok: true, data: data as T };
  } catch (error) {
    logger.warn(`[dashboard] RPC request to ${path} failed:`, error);
    const isTimeout =
      error instanceof Error &&
      (error.name === "TimeoutError" || error.name === "AbortError");
    return {
      ok: false,
      error: isTimeout
        ? "The bot timed out while processing the request."
        : "The bot did not respond.",
    };
  }
}

export async function fetchPermitNodes(guildId: string): Promise<string[]> {
  const result = await rpcRequest<PermitNodesResponse>(
    `/api/v1/permits/nodes?guild_id=${encodeURIComponent(guildId)}`,
  );
  return result.ok ? result.data.nodes : [];
}

export async function fetchModules(
  guildId: string,
): Promise<RpcModule[] | null> {
  const result = await rpcRequest<{ modules: RpcModule[] }>(
    `/api/v1/guilds/${encodeURIComponent(guildId)}/modules`,
  );
  return result.ok ? result.data.modules : null;
}

export async function guildExists(guildId: string): Promise<boolean> {
  const result = await rpcRequest(`/api/v1/guilds/${encodeURIComponent(guildId)}`);
  return result.ok;
}

export async function fetchMemberDisplayName(
  guildId: string,
  userId: string,
): Promise<string | null> {
  const result = await rpcRequest<{
    username: string;
    globalName: string | null;
  }>(
    `/api/v1/guilds/${encodeURIComponent(guildId)}/members/${encodeURIComponent(userId)}`,
  );
  if (!result.ok) return null;
  return result.data.globalName || result.data.username || null;
}

export async function fetchGuildRoles(guildId: string): Promise<DiscordRole[]> {
  const result = await rpcRequest<{ roles: DiscordRole[] }>(
    `/api/v1/guilds/${encodeURIComponent(guildId)}/roles`,
  );
  if (!result.ok) throw new Error(result.error);
  return result.data.roles;
}

export async function fetchGuildChannels(
  guildId: string,
): Promise<DiscordChannel[]> {
  const result = await rpcRequest<{ channels: DiscordChannel[] }>(
    `/api/v1/guilds/${encodeURIComponent(guildId)}/channels`,
  );
  if (!result.ok) throw new Error(result.error);
  return result.data.channels;
}

export interface BackupStats {
  roles: number;
  channels: number;
  categories: number;
  text: number;
  voice: number;
  forums: number;
  announcements: number;
  media: number;
  stages: number;
  overwrites: number;
}

export interface BackupChange {
  id: string;
  name: string;
  action: "create" | "update";
  fields: string[];
}

export interface BackupDiff {
  roles: BackupChange[];
  channels: BackupChange[];
  unchangedRoles: number;
  unchangedChannels: number;
  warnings: string[];
}

export interface BackupSummary {
  id: string;
  reason: string;
  createdAt: string;
  stats: BackupStats;
}

export interface BackupPreview {
  backup: BackupSummary;
  diff: BackupDiff;
}

export interface BackupRestoreResult {
  rolesCreated: number;
  rolesUpdated: number;
  channelsCreated: number;
  channelsUpdated: number;
  warnings: string[];
}

export async function fetchBackupPreview(
  guildId: string,
  backupId: string,
): Promise<BackupPreview | null> {
  const result = await rpcRequest<BackupPreview>(
    `/api/v1/guilds/${encodeURIComponent(guildId)}/backups/${encodeURIComponent(backupId)}/preview`,
    {},
    15000,
  );
  return result.ok ? result.data : null;
}

export interface ModuleStateResult {
  ok: boolean;
  error?: string;
}

export interface AddonModule {
  name: string;
  displayName: string;
  emoji: string;
  description: string;
  version: string;
  installed: boolean;
}

export interface AddonRepo {
  id: number;
  name: string;
  url: string;
  branch: string | null;
  commit: string | null;
  installed: number;
  candidates: AddonModule[];
}

export interface InstalledAddon {
  name: string;
  version: string | null;
  commit: string | null;
  pinned: boolean;
  installedAt: string;
  repoName: string;
}

export interface AutoUpdateState {
  enabled: boolean;
  intervalMinutes: number;
  lastCheckedAt: string | null;
}

export interface AddonCatalog {
  repos: AddonRepo[];
  installed: InstalledAddon[];
  autoUpdate: AutoUpdateState;
}

export interface RepoUpdateResult {
  repo: string;
  oldCommit: string | null;
  newCommit: string;
  changed: boolean;
  updated: string[];
  pinned: string[];
  failures: Array<{ module: string; error: string }>;
}

export async function fetchAddons(): Promise<RpcResult<AddonCatalog>> {
  return rpcRequest<AddonCatalog>("/api/v1/addons", {}, 15000);
}

export async function addAddonRepo(
  name: string,
  url: string,
  branch: string,
): Promise<RpcResult<unknown>> {
  return rpcRequest("/api/v1/addons/repos", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, url, branch: branch || undefined }),
  });
}

export async function removeAddonRepo(
  name: string,
): Promise<RpcResult<unknown>> {
  return rpcRequest(
    `/api/v1/addons/repos/${encodeURIComponent(name)}`,
    { method: "DELETE" },
    15000,
  );
}

export async function updateAddonRepo(
  name: string,
): Promise<RpcResult<{ result: RepoUpdateResult }>> {
  return rpcRequest(
    `/api/v1/addons/repos/${encodeURIComponent(name)}/update`,
    { method: "POST" },
    60000,
  );
}

export async function installAddon(
  repo: string,
  moduleName: string,
): Promise<RpcResult<unknown>> {
  return rpcRequest(
    "/api/v1/addons/install",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ repo, module: moduleName }),
    },
    30000,
  );
}

export async function uninstallAddon(
  moduleName: string,
): Promise<RpcResult<unknown>> {
  return rpcRequest(
    `/api/v1/addons/modules/${encodeURIComponent(moduleName)}`,
    { method: "DELETE" },
    15000,
  );
}

export async function pinAddon(
  moduleName: string,
  pinned: boolean,
): Promise<RpcResult<unknown>> {
  return rpcRequest(
    `/api/v1/addons/modules/${encodeURIComponent(moduleName)}/pin`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pinned }),
    },
  );
}

export async function setModuleStateViaRpc(
  guildId: string,
  moduleName: string,
  enabled: boolean,
  actorId: string,
): Promise<ModuleStateResult> {
  const result = await rpcRequest(
    `/api/v1/guilds/${encodeURIComponent(guildId)}/modules/${encodeURIComponent(moduleName)}/state`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled, actorId }),
    },
  );
  return result.ok ? { ok: true } : { ok: false, error: result.error };
}

export async function deleteModuleStateViaRpc(
  guildId: string,
  moduleName: string,
  actorId: string,
): Promise<RpcResult<{ ok: true }>> {
  return write(
    `/api/v1/guilds/${encodeURIComponent(guildId)}/modules/${encodeURIComponent(moduleName)}`,
    "DELETE",
    { actorId },
  );
}

export async function invalidateGuildConfig(  guildId: string,
): Promise<{ ok: boolean; error?: string }> {
  const result = await rpcRequest(
    `/api/v1/guilds/${encodeURIComponent(guildId)}/config/invalidate`,
    { method: "POST" },
  );
  if (!result.ok) {
    logger.warn("[dashboard] guild config invalidation failed", {
      guildId,
      error: result.error,
    });
    return { ok: false, error: result.error };
  }
  return { ok: true };
}

export async function restoreBackupViaRpc(
  guildId: string,
  backupId: string,
): Promise<
  { ok: true; result: BackupRestoreResult } | { ok: false; error: string }
> {
  const result = await rpcRequest<{ result: BackupRestoreResult }>(
    `/api/v1/guilds/${encodeURIComponent(guildId)}/backups/${encodeURIComponent(backupId)}/restore`,
    { method: "POST" },
    60000,
  );
  return result.ok
    ? { ok: true, result: result.data.result }
    : { ok: false, error: `Restore failed: ${result.error}` };
}

export interface AudioControlRequest {
  action:
    | "play"
    | "pause"
    | "resume"
    | "skip"
    | "skipto"
    | "stop"
    | "volume"
    | "loop"
    | "shuffle"
    | "clear"
    | "move"
    | "remove";
  volume?: number;
  loopMode?: "off" | "track" | "queue";
  query?: string;
  position?: number;
  fromIndex?: number;
  toIndex?: number;
  removeIndices?: number[];
}

export async function getGuildAudioStats(
  guildId: string,
): Promise<RpcResult<{ stats: AudioQueueStats | null }>> {
  return rpcRequest<{ stats: AudioQueueStats | null }>(
    `/api/v1/guilds/${encodeURIComponent(guildId)}/audio`,
    { method: "GET" },
  );
}

export async function sendGuildAudioControl(
  guildId: string,
  control: AudioControlRequest,
): Promise<RpcResult<{ stats: AudioQueueStats }>> {
  return rpcRequest<{ stats: AudioQueueStats }>(
    `/api/v1/guilds/${encodeURIComponent(guildId)}/audio/control`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(control),
    },
  );
}

function guildPath(guildId: string, suffix: string): string {
  return `/api/v1/guilds/${encodeURIComponent(guildId)}/${suffix}`;
}

async function write<T>(
  path: string,
  method: "POST" | "PATCH" | "DELETE",
  body: unknown,
  timeoutMs = 15000,
): Promise<RpcResult<T>> {
  return rpcRequest<T>(
    path,
    {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
    timeoutMs,
  );
}

export async function saveModuleConfig(
  guildId: string,
  actorId: string,
  module: string,
  patch: Record<string, unknown>,
): Promise<RpcResult<unknown>> {
  return write(guildPath(guildId, "settings"), "POST", {
    actorId,
    module,
    patch,
  });
}

export async function resetModuleConfig(
  guildId: string,
  actorId: string,
  module: string,
): Promise<RpcResult<unknown>> {
  return write(
    guildPath(guildId, `settings/${encodeURIComponent(module)}`),
    "DELETE",
    { actorId },
  );
}

export interface CoreSettingsInput {
  prefix: string;
  enforcePermits: boolean;
  logChannels: Record<string, string>;
}

export async function saveCoreSettings(
  guildId: string,
  actorId: string,
  input: CoreSettingsInput,
): Promise<RpcResult<{ ok: true }>> {
  return write(guildPath(guildId, "settings/core"), "POST", {
    actorId,
    ...input,
  });
}

export interface RoleMenuInput {
  name: string;
  description: string | null;
  mode: "multiple" | "single";
  requireOne: boolean;
  autoToggle: boolean;
  maxSelections: number | null;
  tempDurationSeconds: number | null;
}

export async function createRoleMenu(
  guildId: string,
  actorId: string,
  input: RoleMenuInput,
): Promise<RpcResult<{ menu: { id: string; name: string } }>> {
  return write(guildPath(guildId, "role-menus"), "POST", { actorId, ...input });
}

export async function updateRoleMenu(
  guildId: string,
  actorId: string,
  menuId: string,
  input: Partial<RoleMenuInput>,
): Promise<RpcResult<{ menu: { id: string } }>> {
  return write(
    guildPath(guildId, `role-menus/${encodeURIComponent(menuId)}`),
    "PATCH",
    { actorId, ...input },
  );
}

export async function deleteRoleMenu(
  guildId: string,
  actorId: string,
  menuId: string,
): Promise<RpcResult<{ ok: true }>> {
  return write(
    guildPath(guildId, `role-menus/${encodeURIComponent(menuId)}`),
    "DELETE",
    { actorId },
  );
}

export interface RoleMenuOptionInput {
  roleId: string;
  label: string;
  emoji: string | null;
  description: string | null;
  position: number;
}

export async function addRoleMenuOption(
  guildId: string,
  actorId: string,
  menuId: string,
  input: RoleMenuOptionInput,
): Promise<RpcResult<{ option: { id: string } }>> {
  return write(
    guildPath(guildId, `role-menus/${encodeURIComponent(menuId)}/options`),
    "POST",
    { actorId, ...input },
  );
}

export async function removeRoleMenuOption(
  guildId: string,
  actorId: string,
  menuId: string,
  optionId: string,
): Promise<RpcResult<{ ok: true }>> {
  return write(
    guildPath(
      guildId,
      `role-menus/${encodeURIComponent(menuId)}/options/${encodeURIComponent(optionId)}`,
    ),
    "DELETE",
    { actorId },
  );
}

export async function postRoleMenu(
  guildId: string,
  actorId: string,
  menuId: string,
  channelId: string,
  style: "buttons" | "select",
): Promise<RpcResult<{ message: { channelId: string; messageId: string } }>> {
  return write(
    guildPath(guildId, `role-menus/${encodeURIComponent(menuId)}/post`),
    "POST",
    { actorId, channelId, style },
  );
}

export async function refreshRoleMenu(
  guildId: string,
  actorId: string,
  menuId: string,
): Promise<RpcResult<{ refreshed: number; deleted: number; skipped: number }>> {
  return write(
    guildPath(guildId, `role-menus/${encodeURIComponent(menuId)}/refresh`),
    "POST",
    { actorId },
  );
}

export interface TicketCategoryInput {
  name: string;
  emoji: string | null;
  description: string | null;
  staffRoleIds: string[];
  pingRoleIds: string[];
  requiredRoleIds: string[];
  questions: unknown[];
  namingTemplate: string;
  defaultPriority: string;
  openingMessage: string | null;
  cooldownSeconds: number;
  memberLimit: number;
  totalLimit: number;
  claimingEnabled: boolean;
  feedbackEnabled: boolean;
  position: number;
  enabled: boolean;
}

export async function createTicketCategory(
  guildId: string,
  actorId: string,
  input: TicketCategoryInput,
): Promise<RpcResult<{ category: { id: string; name: string } }>> {
  return write(guildPath(guildId, "ticket-categories"), "POST", {
    actorId,
    ...input,
  });
}

export async function updateTicketCategory(
  guildId: string,
  actorId: string,
  categoryId: string,
  input: Partial<TicketCategoryInput>,
): Promise<RpcResult<{ category: { id: string } }>> {
  return write(
    guildPath(
      guildId,
      `ticket-categories/${encodeURIComponent(categoryId)}`,
    ),
    "PATCH",
    { actorId, ...input },
  );
}

export async function deleteTicketCategory(
  guildId: string,
  actorId: string,
  categoryId: string,
): Promise<RpcResult<{ ok: true }>> {
  return write(
    guildPath(
      guildId,
      `ticket-categories/${encodeURIComponent(categoryId)}`,
    ),
    "DELETE",
    { actorId },
  );
}

export interface TicketPanelInput {
  channelId: string;
  title: string;
  description: string | null;
  categoryIds: string[];
}

export async function createTicketPanel(
  guildId: string,
  actorId: string,
  input: TicketPanelInput,
): Promise<RpcResult<{ panel: { id: string } }>> {
  return write(guildPath(guildId, "ticket-panels"), "POST", {
    actorId,
    ...input,
  });
}

export async function deleteTicketPanel(
  guildId: string,
  actorId: string,
  panelId: string,
): Promise<RpcResult<{ ok: true }>> {
  return write(
    guildPath(guildId, `ticket-panels/${encodeURIComponent(panelId)}`),
    "DELETE",
    { actorId },
  );
}

export async function closeTicketViaRpc(
  guildId: string,
  actorId: string,
  ticketId: string,
  reason: string | null,
): Promise<RpcResult<{ closed: boolean; channelId: string }>> {
  return write(
    guildPath(guildId, `tickets/${encodeURIComponent(ticketId)}/close`),
    "POST",
    { actorId, reason },
    30000,
  );
}

export async function claimTicketViaRpc(
  guildId: string,
  actorId: string,
  ticketId: string,
  unclaim: boolean,
): Promise<RpcResult<{ claimedBy: string | null }>> {
  return write(
    guildPath(guildId, `tickets/${encodeURIComponent(ticketId)}/claim`),
    unclaim ? "DELETE" : "POST",
    { actorId },
  );
}

export interface PermitInput {
  name: string;
  nodes: string[];
  polarity: "Grant" | "Deny";
  position: number;
  expiresAt: string | null;
  timezone: string | null;
  whitelistScopes: string[];
}

export async function createPermit(
  guildId: string,
  actorId: string,
  input: PermitInput,
): Promise<RpcResult<{ permit: { id: number; name: string; number: number } }>> {
  return write(guildPath(guildId, "permits"), "POST", { actorId, ...input });
}

export async function updatePermit(
  guildId: string,
  actorId: string,
  permitId: number,
  input: Partial<PermitInput> & {
    schedule?: string | null;
    conditions?: unknown;
  },
): Promise<RpcResult<{ permit: { id: number; name: string } }>> {
  return write(
    guildPath(guildId, `permits/${permitId}`),
    "PATCH",
    { actorId, ...input },
  );
}

export async function deletePermit(
  guildId: string,
  actorId: string,
  permitId: number,
): Promise<RpcResult<{ ok: true }>> {
  return write(guildPath(guildId, `permits/${permitId}`), "DELETE", {
    actorId,
  });
}

export async function assignPermit(
  guildId: string,
  actorId: string,
  permitId: number,
  targetType: "USER" | "ROLE" | "CHANNEL",
  targetId: string,
  expiresAt: string | null,
): Promise<RpcResult<{ assignment: { id: number } }>> {
  return write(
    guildPath(guildId, `permits/${permitId}/assignments`),
    "POST",
    { actorId, targetType, targetId, expiresAt },
  );
}

export async function unassignPermit(
  guildId: string,
  actorId: string,
  permitId: number,
  assignmentId: number,
): Promise<RpcResult<{ ok: true }>> {
  return write(
    guildPath(guildId, `permits/${permitId}/assignments/${assignmentId}`),
    "DELETE",
    { actorId },
  );
}

export async function deleteSecurityBackupViaRpc(
  guildId: string,
  actorId: string,
  backupId: string,
): Promise<RpcResult<{ ok: true }>> {
  return write(
    guildPath(guildId, `backups/${encodeURIComponent(backupId)}`),
    "DELETE",
    { actorId },
  );
}

export interface PanicState {
  startedAt: number;
  until: number;
  reason: string;
  by: string;
  lockedModules: string[];
  startedAtIso: string;
  untilIso: string;
}

export async function fetchPanicState(
  guildId: string,
): Promise<RpcResult<{ panic: PanicState | null }>> {
  return rpcRequest(guildPath(guildId, "security/panic"));
}

export async function startPanicViaRpc(
  guildId: string,
  actorId: string,
  minutes: number,
  reason: string,
): Promise<RpcResult<{ panic: { untilIso: string } }>> {
  return write(guildPath(guildId, "security/panic"), "POST", {
    actorId,
    minutes,
    reason,
  });
}

export async function endPanicViaRpc(
  guildId: string,
  actorId: string,
): Promise<RpcResult<{ ok: true }>> {
  return write(guildPath(guildId, "security/panic"), "DELETE", { actorId });
}

export interface VerificationRenderer {
  state: "ready" | "used" | "expired" | "invalid" | "misconfigured" | "disabled";
  guild: { id: string; name: string; icon: string | null } | null;
  user: { id: string; username: string; avatar: string | null } | null;
  roles: {
    verifiedId: string;
    verifiedName: string;
    pendingName: string | null;
  } | null;
  captcha: { nonce: string; question: string } | null;
}

export async function fetchVerificationRenderer(
  token: string,
): Promise<RpcResult<VerificationRenderer>> {
  return rpcRequest<VerificationRenderer>(
    `/api/v1/verification/${encodeURIComponent(token)}`,
  );
}

export async function completeVerification(
  token: string,
  nonce: string,
  answer: string,
): Promise<
  RpcResult<{ ok: true; verifiedRoleId: string; pendingRoleRemoved: boolean }>
> {
  return write(
    `/api/v1/verification/${encodeURIComponent(token)}/complete`,
    "POST",
    { nonce, answer },
    15000,
  );
}

function readPath(
  guildId: string,
  suffix: string,
  actorId: string,
  params: Record<string, string | number | undefined> = {},
): string {
  const query = new URLSearchParams({ actorId });
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    query.set(key, String(value));
  }
  return `${guildPath(guildId, suffix)}?${query.toString()}`;
}

export interface EconomyLotteryPool {
  drawId: string;
  totalTickets: number;
  pot: string;
  participants: number;
  drawAt: string | null;
  createdAt: string | null;
}

export interface EconomyLotteryDraw {
  drawId: string;
  winnerId: string;
  payout: string;
  burned: string;
  totalTickets: number;
  drawnAt: string | null;
}

export interface EconomyState {
  currency: { name: string; symbol: string };
  lottery: {
    enabled: boolean;
    ticketPrice: number;
    maxTickets: number;
    maxTicketsPerUser: number;
    houseEdge: number;
    pool: EconomyLotteryPool | null;
    lastDraw: EconomyLotteryDraw | null;
  };
}

export async function fetchEconomyState(
  guildId: string,
  actorId: string,
): Promise<RpcResult<EconomyState>> {
  return rpcRequest<EconomyState>(
    readPath(guildId, "economy/state", actorId),
  );
}

export interface EconomyLeaderboardRow {
  userId: string;
  name: string | null;
  balance: string;
}

export interface EconomyLeaderboardPage {
  page: number;
  totalPages: number;
  total: number;
  perPage: number;
  rows: EconomyLeaderboardRow[];
}

export async function fetchEconomyLeaderboard(
  guildId: string,
  actorId: string,
  page: number,
): Promise<RpcResult<EconomyLeaderboardPage>> {
  return rpcRequest<EconomyLeaderboardPage>(
    readPath(guildId, "economy/leaderboard", actorId, { page }),
  );
}

export interface EconomyAdjustInput {
  targetId: string;
  action: "add" | "remove" | "set";
  amount: string;
  reason: string;
  operationId: string;
}

export interface EconomyAdjustment {
  targetId: string;
  action: string;
  amount: string;
  balanceBefore: string;
  balanceAfter: string;
  replayed: boolean;
}

export async function adjustEconomyBalance(
  guildId: string,
  actorId: string,
  input: EconomyAdjustInput,
): Promise<RpcResult<{ adjustment: EconomyAdjustment }>> {
  return write(guildPath(guildId, "economy/adjust"), "POST", {
    actorId,
    ...input,
  });
}

export async function reopenTicketViaRpc(
  guildId: string,
  actorId: string,
  ticketId: string,
): Promise<RpcResult<{ ticket: { id: string; status: string } }>> {
  return write(
    guildPath(guildId, `tickets/${encodeURIComponent(ticketId)}/reopen`),
    "POST",
    { actorId },
    30000,
  );
}

export async function assignTicketViaRpc(
  guildId: string,
  actorId: string,
  ticketId: string,
  userId: string | null,
): Promise<RpcResult<{ claimedBy: string | null }>> {
  return write(
    guildPath(guildId, `tickets/${encodeURIComponent(ticketId)}/assign`),
    "POST",
    { actorId, userId },
    15000,
  );
}

export interface TicketSlaRecord {
  priority: string;
  startedAt: string | null;
  firstResponseDueAt: string | null;
  resolutionDueAt: string | null;
  firstResponseBreachedAt: string | null;
  resolutionBreachedAt: string | null;
  firstResponseNotified: boolean;
  resolutionNotified: boolean;
}

export async function fetchTicketSla(
  guildId: string,
  actorId: string,
  ticketId: string,
): Promise<RpcResult<{ enabled: boolean; record: TicketSlaRecord | null }>> {
  return rpcRequest(
    readPath(guildId, `tickets/${encodeURIComponent(ticketId)}/sla`, actorId),
  );
}

export type LoggingChannelKey =
  | "membersLogChannel"
  | "messageLogChannel"
  | "editLogChannel"
  | "deleteLogChannel"
  | "rolesLogChannel"
  | "channelsLogChannel"
  | "voiceLogChannel"
  | "serverLogChannel"
  | "moderationLogChannel";

export type LoggingToggleKey =
  | "logMemberJoins"
  | "logMemberLeaves"
  | "logMemberNicknames"
  | "logMemberRoles"
  | "logMemberTimeouts"
  | "logMemberProfiles"
  | "logMessageCreates"
  | "logMessageEdits"
  | "logMessageDeletes"
  | "logMessageBulkDeletes"
  | "logRoleChanges"
  | "logChannelChanges"
  | "logThreadChanges"
  | "logVoiceJoins"
  | "logVoiceLeaves"
  | "logVoiceMoves"
  | "logVoiceStates"
  | "logServerChanges"
  | "logModerationActions";

export type LoggingConfigView = Record<LoggingChannelKey, string | null> &
  Record<LoggingToggleKey, boolean> & { ignoredChannels: string[] };

export async function fetchLoggingConfig(
  guildId: string,
  actorId: string,
): Promise<RpcResult<{ config: LoggingConfigView }>> {
  return rpcRequest(readPath(guildId, "logs/config", actorId));
}

export async function saveLoggingConfig(
  guildId: string,
  actorId: string,
  config: Partial<LoggingConfigView>,
): Promise<RpcResult<{ config: LoggingConfigView }>> {
  return write(guildPath(guildId, "logs/config"), "POST", {
    actorId,
    config,
  });
}

export interface ModerationCaseSummary {
  id: string;
  caseNumber: number;
  type: string;
  typeLabel: string;
  targetId: string;
  moderatorId: string;
  reason: string | null;
  active: boolean;
  archived: boolean;
  channelId: string | null;
  messageId: string | null;
  duration: number | null;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ModerationCasePage {
  rows: ModerationCaseSummary[];
  total: number;
  limit: number;
  direction: "older" | "newer";
  hasOlder: boolean;
  hasNewer: boolean;
}

export interface ModerationAppealState {
  caseId: string;
  caseNumber: number;
  status: "open" | "upheld" | "reduced" | "revoked";
  userId: string;
  threadId: string;
  reason: string;
  createdAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  decisionReason: string | null;
}

export interface ModerationCaseDetail {
  case: ModerationCaseSummary & { metadata: unknown };
  link: { channelId: string; messageId: string | null; url: string | null } | null;
  appeal: ModerationAppealState | null;
  appealsConfigured: boolean;
}

export interface ModerationAppealPage {
  rows: ModerationAppealState[];
  hasMore: boolean;
  nextCursor: string | null;
  status: "open" | "decided";
  limit: number;
}

export interface ModerationRestrictionRow {
  userId: string;
  type: string;
  caseNumber: number | null;
  expiresAt: string;
  appliedAt: string;
  moderatorId: string;
  reason: string;
  roleIds: string[];
}

export interface ModerationRestrictionType {
  type: string;
  label: string;
  description: string;
  roleIds: string[];
}

export interface ModerationRestrictionsPage {
  rows: ModerationRestrictionRow[];
  hasMore: boolean;
  nextCursor: string | null;
  configured: ModerationRestrictionType[];
}

export interface ReconcileReportItem {
  kind: "action_without_case" | "case_without_action" | "executor_mismatch";
  action: "ban" | "kick" | "timeout" | "quarantine";
  targetId: string;
  caseNumber?: number;
  moderatorId?: string;
  executorId?: string | null;
  at: string;
  detail: string;
}

export interface ReconcileReport {
  generatedAt: string;
  windowStart: string;
  windowEnd: string;
  windowMinutes: number;
  driftCount: number;
  items: ReconcileReportItem[];
  truncated: boolean;
}

export type ModerationCaseQuery = Record<string, string | number | undefined>;

export async function fetchModerationCases(
  guildId: string,
  actorId: string,
  query: ModerationCaseQuery,
): Promise<RpcResult<ModerationCasePage>> {
  return rpcRequest<ModerationCasePage>(
    readPath(guildId, "moderation/cases", actorId, query),
  );
}

export async function fetchModerationCase(
  guildId: string,
  actorId: string,
  caseNumber: number,
): Promise<RpcResult<ModerationCaseDetail>> {
  return rpcRequest<ModerationCaseDetail>(
    readPath(
      guildId,
      `moderation/cases/${encodeURIComponent(String(caseNumber))}`,
      actorId,
    ),
  );
}

export async function archiveModerationCase(
  guildId: string,
  actorId: string,
  caseNumber: number,
  archived: boolean,
): Promise<RpcResult<{ archived: boolean; changed: boolean }>> {
  return write(
    guildPath(
      guildId,
      `moderation/cases/${encodeURIComponent(String(caseNumber))}/${archived ? "archive" : "unarchive"}`,
    ),
    "POST",
    { actorId },
  );
}

export async function fetchModerationAppeals(
  guildId: string,
  actorId: string,
  query: ModerationCaseQuery,
): Promise<RpcResult<ModerationAppealPage>> {
  return rpcRequest<ModerationAppealPage>(
    readPath(guildId, "moderation/appeals", actorId, query),
  );
}

export async function decideModerationAppeal(
  guildId: string,
  actorId: string,
  caseNumber: number,
  decision: "uphold" | "reduce" | "revoke",
  reason: string,
): Promise<
  RpcResult<{
    record: ModerationAppealState | null;
    detail: string;
    alreadyDecided: boolean;
  }>
> {
  return write(
    guildPath(
      guildId,
      `moderation/appeals/${encodeURIComponent(String(caseNumber))}/decision`,
    ),
    "POST",
    { actorId, decision, reason },
    30000,
  );
}

export async function fetchModerationReconciliation(
  guildId: string,
  actorId: string,
): Promise<RpcResult<{ report: ReconcileReport | null }>> {
  return rpcRequest<{ report: ReconcileReport | null }>(
    readPath(guildId, "moderation/reconciliation/latest", actorId),
  );
}

export async function fetchModerationRestrictions(
  guildId: string,
  actorId: string,
  query: ModerationCaseQuery,
): Promise<RpcResult<ModerationRestrictionsPage>> {
  return rpcRequest<ModerationRestrictionsPage>(
    readPath(guildId, "moderation/restrictions", actorId, query),
  );
}

