import type { ModuleRpcContext, ModuleServices } from "@lumi/module-kit";
import { authorizeDashboardActor, isSnowflakeId } from "../../shared/dashboard-auth.js";
import { botMember } from "../../shared/roles.js";
import { performGroupDelete } from "./commands/groups.js";
import { getRoleMenusConfig } from "./config.js";
import {
  postRoleMenu,
  refreshRoleMenuMessage,
  type SendableChannel,
} from "./posting.js";
import { pruneReactionBindingForRole } from "./reaction-menu.js";
import { invalidateGroupCache } from "./service.js";
import { groupMode } from "./ui.js";

const PathPrefix = "/api/v1/guilds/:guildId/role-menus";

interface Body {
  readonly [key: string]: unknown;
}

function isRecord(value: unknown): value is Body {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= max ? trimmed : null;
}

function optionalText(value: unknown, max: number): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed.length <= max ? trimmed : undefined;
}

function boundedInt(
  value: unknown,
  min: number,
  max: number,
): number | undefined {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= min && parsed <= max
    ? parsed
    : undefined;
}

async function readBody(ctx: ModuleRpcContext): Promise<Body | null> {
  try {
    const body = await ctx.readJsonBody();
    return isRecord(body) ? body : null;
  } catch {
    return null;
  }
}

async function loadGroup(services: ModuleServices, guildId: string, groupId: string) {
  return services.db.roleMenus.findGroupById(guildId, groupId);
}

async function handleCreate(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<void> {
  const body = await readBody(ctx);
  if (!body) return ctx.finish(400, { error: "invalid_body" });
  const guildId = ctx.params.guildId ?? "";
  const actor = await authorizeDashboardActor(services, guildId, body.actorId);
  if (!actor.ok) return ctx.finish(actor.status, { error: actor.error });

  const name = text(body.name, 64);
  const description = optionalText(body.description, 500);
  const mode = body.mode === "single" ? "single" : "multiple";
  if (!name || description === undefined) {
    return ctx.finish(400, { error: "invalid_body" });
  }
  const maxSelections =
    body.maxSelections === null || body.maxSelections === undefined
      ? null
      : boundedInt(body.maxSelections, 1, 50);
  const tempDurationSeconds =
    body.tempDurationSeconds === null || body.tempDurationSeconds === undefined
      ? null
      : boundedInt(body.tempDurationSeconds, 1, 31_536_000);
  if (
    maxSelections === undefined ||
    tempDurationSeconds === undefined
  ) {
    return ctx.finish(400, { error: "invalid_body" });
  }

  const conflict = await services.db.roleMenus.findGroupNameConflict(
    guildId,
    name,
  );
  if (conflict) return ctx.finish(409, { error: "name_taken" });

  const group = await services.db.roleMenus.createGroup({
    guildId,
    name,
    description,
    mode,
    requireOne: body.requireOne === true,
    autoToggle: body.autoToggle === true,
    maxSelections,
    tempDurationSeconds,
  });
  ctx.finish(200, { menu: { id: group.id, name: group.name } });
}

async function handleUpdate(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<void> {
  const body = await readBody(ctx);
  if (!body) return ctx.finish(400, { error: "invalid_body" });
  const guildId = ctx.params.guildId ?? "";
  const actor = await authorizeDashboardActor(services, guildId, body.actorId);
  if (!actor.ok) return ctx.finish(actor.status, { error: actor.error });

  const groupId = ctx.params.groupId ?? "";
  const group = await loadGroup(services, guildId, groupId);
  if (!group) return ctx.finish(404, { error: "menu_not_found" });

  const update: Record<string, unknown> = {};
  if (body.name !== undefined) {
    const name = text(body.name, 64);
    if (!name) return ctx.finish(400, { error: "invalid_name" });
    const conflict = await services.db.roleMenus.findGroupNameConflict(
      guildId,
      name,
      group.id,
    );
    if (conflict) return ctx.finish(409, { error: "name_taken" });
    update.name = name;
  }
  if (body.description !== undefined) {
    const description = optionalText(body.description, 500);
    if (description === undefined) {
      return ctx.finish(400, { error: "invalid_body" });
    }
    update.description = description;
  }
  if (body.mode !== undefined) {
    if (body.mode !== "single" && body.mode !== "multiple") {
      return ctx.finish(400, { error: "invalid_mode" });
    }
    update.mode = body.mode;
  }
  for (const key of ["requireOne", "autoToggle"] as const) {
    if (body[key] !== undefined) {
      if (typeof body[key] !== "boolean") {
        return ctx.finish(400, { error: "invalid_body" });
      }
      update[key] = body[key];
    }
  }
  if (body.maxSelections !== undefined) {
    const value =
      body.maxSelections === null
        ? null
        : boundedInt(body.maxSelections, 1, 50);
    if (value === undefined) return ctx.finish(400, { error: "invalid_body" });
    update.maxSelections = value;
  }
  if (body.tempDurationSeconds !== undefined) {
    const value =
      body.tempDurationSeconds === null
        ? null
        : boundedInt(body.tempDurationSeconds, 1, 31_536_000);
    if (value === undefined) return ctx.finish(400, { error: "invalid_body" });
    update.tempDurationSeconds = value;
  }

  await services.db.roleMenus.updateGroup(group.id, update);
  await invalidateGroupCache(services, guildId, group.id);
  ctx.finish(200, { menu: { id: group.id } });
}

async function handleDelete(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<void> {
  const body = await readBody(ctx);
  if (!body) return ctx.finish(400, { error: "invalid_body" });
  const guildId = ctx.params.guildId ?? "";
  const actor = await authorizeDashboardActor(services, guildId, body.actorId);
  if (!actor.ok) return ctx.finish(actor.status, { error: actor.error });

  const groupId = ctx.params.groupId ?? "";
  const group = await loadGroup(services, guildId, groupId);
  if (!group) return ctx.finish(404, { error: "menu_not_found" });

  const result = await performGroupDelete(services, group);
  ctx.finish(200, { ok: true, messages: result.messages });
}

async function handleAddOption(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<void> {
  const body = await readBody(ctx);
  if (!body) return ctx.finish(400, { error: "invalid_body" });
  const guildId = ctx.params.guildId ?? "";
  const actor = await authorizeDashboardActor(services, guildId, body.actorId);
  if (!actor.ok) return ctx.finish(actor.status, { error: actor.error });

  const groupId = ctx.params.groupId ?? "";
  const group = await loadGroup(services, guildId, groupId);
  if (!group) return ctx.finish(404, { error: "menu_not_found" });

  const config = await getRoleMenusConfig(services, guildId);
  if (group.options.length >= config.maxOptionsPerGroup) {
    return ctx.finish(400, { error: "option_limit" });
  }

  const roleId = body.roleId;
  const label = text(body.label, 80);
  const emoji = optionalText(body.emoji, 32);
  const description = optionalText(body.description, 200);
  const position = boundedInt(body.position ?? 0, 0, 10_000);
  if (
    !isSnowflakeId(roleId) ||
    !label ||
    emoji === undefined ||
    description === undefined ||
    position === undefined
  ) {
    return ctx.finish(400, { error: "invalid_body" });
  }
  if (roleId === guildId) return ctx.finish(400, { error: "everyone_role" });
  if (group.options.some((option) => option.roleId === roleId)) {
    return ctx.finish(409, { error: "role_already_listed" });
  }

  const guild = actor.actor.guild;
  const me = await botMember(guild);
  if (!me) return ctx.finish(503, { error: "bot_member_unavailable" });
  const role = guild.roles.cache.get(roleId) ?? (await guild.roles.fetch(roleId).catch(() => null));
  if (!role) return ctx.finish(404, { error: "role_not_found" });
  if (role.managed) return ctx.finish(400, { error: "managed_role" });
  if (role.position >= me.roles.highest.position) {
    return ctx.finish(400, { error: "role_too_high" });
  }

  const option = await services.db.roleMenus.createOption({
    groupId: group.id,
    roleId,
    label,
    emoji,
    description,
    position,
  });
  await invalidateGroupCache(services, guildId, group.id);
  ctx.finish(200, { option: { id: option.id } });
}

async function handleDeleteOption(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<void> {
  const body = await readBody(ctx);
  if (!body) return ctx.finish(400, { error: "invalid_body" });
  const guildId = ctx.params.guildId ?? "";
  const actor = await authorizeDashboardActor(services, guildId, body.actorId);
  if (!actor.ok) return ctx.finish(actor.status, { error: actor.error });

  const groupId = ctx.params.groupId ?? "";
  const optionId = ctx.params.optionId ?? "";
  const group = await loadGroup(services, guildId, groupId);
  if (!group) return ctx.finish(404, { error: "menu_not_found" });
  const option = group.options.find((entry) => entry.id === optionId);
  if (!option) return ctx.finish(404, { error: "option_not_found" });

  await services.db.roleMenus.deleteOption(option.id);
  await services.db.roleMenus
    .deleteTempRolesForRole(guildId, option.roleId)
    .catch(() => undefined);
  await pruneReactionBindingForRole(
    services,
    guildId,
    group.id,
    option.roleId,
  ).catch(() => undefined);
  await invalidateGroupCache(services, guildId, group.id);
  ctx.finish(200, { ok: true });
}

async function handlePost(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<void> {
  const body = await readBody(ctx);
  if (!body) return ctx.finish(400, { error: "invalid_body" });
  const guildId = ctx.params.guildId ?? "";
  const actor = await authorizeDashboardActor(services, guildId, body.actorId);
  if (!actor.ok) return ctx.finish(actor.status, { error: actor.error });

  const groupId = ctx.params.groupId ?? "";
  const group = await loadGroup(services, guildId, groupId);
  if (!group) return ctx.finish(404, { error: "menu_not_found" });
  const channelId = body.channelId;
  if (!isSnowflakeId(channelId)) {
    return ctx.finish(400, { error: "invalid_channel" });
  }
  const style = body.style === "select" ? "select" : "buttons";

  const channel = await services.client.channels
    .fetch(channelId)
    .catch(() => null);
  if (!channel?.isTextBased() || channel.isDMBased() || !("send" in channel)) {
    return ctx.finish(400, { error: "channel_unavailable" });
  }

  const posted = await postRoleMenu(
    services,
    actor.actor.guild,
    { ...group, mode: groupMode(group) },
    group.options,
    style,
    channel as unknown as SendableChannel,
  );
  if ("error" in posted) {
    return ctx.finish(400, { error: posted.error });
  }
  ctx.finish(200, { message: posted });
}

async function handleRefresh(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<void> {
  const body = await readBody(ctx);
  if (!body) return ctx.finish(400, { error: "invalid_body" });
  const guildId = ctx.params.guildId ?? "";
  const actor = await authorizeDashboardActor(services, guildId, body.actorId);
  if (!actor.ok) return ctx.finish(actor.status, { error: actor.error });

  const groupId = ctx.params.groupId ?? "";
  const group = await loadGroup(services, guildId, groupId);
  if (!group) return ctx.finish(404, { error: "menu_not_found" });

  const messages = await services.db.roleMenus.listGroupMessages(group.id);
  const menu = { ...group, mode: groupMode(group) };
  let refreshed = 0;
  let deleted = 0;
  for (const message of messages) {
    const outcome = await refreshRoleMenuMessage(
      services,
      menu,
      group.options,
      message,
    );
    if (outcome === "refreshed") refreshed += 1;
    if (outcome === "deleted") deleted += 1;
  }
  ctx.finish(200, { refreshed, deleted, skipped: messages.length - refreshed - deleted });
}

export function registerRoleMenuRoutes(services: ModuleServices): Array<() => void> {
  const register = services.rpc?.registerRoute.bind(services.rpc);
  if (!register) return [];
  return [
    register({
      path: PathPrefix,
      method: "POST",
      handler: handleCreate,
    }),
    register({
      path: `${PathPrefix}/:groupId`,
      method: "PATCH",
      handler: handleUpdate,
    }),
    register({
      path: `${PathPrefix}/:groupId`,
      method: "DELETE",
      handler: handleDelete,
    }),
    register({
      path: `${PathPrefix}/:groupId/options`,
      method: "POST",
      handler: handleAddOption,
    }),
    register({
      path: `${PathPrefix}/:groupId/options/:optionId`,
      method: "DELETE",
      handler: handleDeleteOption,
    }),
    register({
      path: `${PathPrefix}/:groupId/post`,
      method: "POST",
      handler: handlePost,
    }),
    register({
      path: `${PathPrefix}/:groupId/refresh`,
      method: "POST",
      handler: handleRefresh,
    }),
  ];
}
