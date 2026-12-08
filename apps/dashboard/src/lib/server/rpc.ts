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
