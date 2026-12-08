import type { IncomingMessage, ServerResponse } from "node:http";
import type { PermitRepository, PermitTargetType, Polarity } from "@lumi/permits";
import type { Prisma, PrismaClient } from "@prisma/client";
import type { Client } from "discord.js";
import { authorizeGuildActor, isSnowflake } from "./authz.js";
import {
  createResponseFinisher,
  isAuthorized,
  parseUrl,
  readJsonBody,
} from "./shared.js";

export interface PermitsRouteOptions {
  readonly client: Client;
  readonly prisma: PrismaClient;
  readonly permits: PermitRepository;
  readonly config: { get(guildId: string, key: string): Promise<unknown> };
  readonly token: string | undefined;
}

const Polarities = new Set<Polarity>(["Grant", "Deny"]);
const TargetTypes = new Set<PermitTargetType>(["USER", "ROLE", "CHANNEL"]);

interface PermitPatch {
  name?: string;
  nodes?: readonly string[];
  polarity?: Polarity;
  schedule?: string | null;
  timezone?: string | null;
  expiresAt?: Date | null;
  conditions?: Prisma.InputJsonValue | null;
  whitelistScopes?: readonly string[];
  privileged?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringList(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const entries = value
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim())
    .filter(Boolean);
  return entries.length === value.length ? entries : null;
}

function dateOrNull(value: unknown): Date | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") return undefined;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

export function createPermitsHandler(
  options: PermitsRouteOptions,
): (req: IncomingMessage, res: ServerResponse) => Promise<boolean> {
  const { client, prisma, permits, config, token } = options;

  return async function handlePermitsRequest(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<boolean> {
    const url = parseUrl(req);
    const route = url.pathname;
    const method = (req.method ?? "GET").toUpperCase();

    const createMatch = route.match(/^\/api\/v1\/guilds\/([0-9]+)\/permits$/);
    const permitMatch = route.match(
      /^\/api\/v1\/guilds\/([0-9]+)\/permits\/([0-9]+)$/,
    );
    const assignMatch = route.match(
      /^\/api\/v1\/guilds\/([0-9]+)\/permits\/([0-9]+)\/assignments$/,
    );
    const unassignMatch = route.match(
      /^\/api\/v1\/guilds\/([0-9]+)\/permits\/([0-9]+)\/assignments\/([0-9]+)$/,
    );
    if (!createMatch && !permitMatch && !assignMatch && !unassignMatch) {
      return false;
    }

    const startedAt = performance.now();
    const finish = createResponseFinisher(req, res, route, startedAt);

    if (!isAuthorized(req, token)) {
      finish(401, { error: "unauthorized" });
      return true;
    }

    let payload: unknown;
    try {
      payload = await readJsonBody(req);
    } catch {
      finish(400, { error: "invalid_body" });
      return true;
    }
    if (!isRecord(payload)) {
      finish(400, { error: "invalid_body" });
      return true;
    }

    const guildId =
      createMatch?.[1] ?? permitMatch?.[1] ?? assignMatch?.[1] ?? unassignMatch?.[1] ?? "";
    const authorization = await authorizeGuildActor({
      client,
      permits,
      config,
      guildId,
      userId: payload.actorId,
    });
    if (!authorization.ok) {
      finish(authorization.status, { error: authorization.error });
      return true;
    }
    const actor = authorization.actor;
    const body = payload;

    try {
      if (createMatch) {
        await handleCreate();
        return true;
      }
      if (permitMatch) {
        await handlePermit();
        return true;
      }
      if (assignMatch) {
        await handleAssign();
        return true;
      }
      await handleUnassign();
      return true;
    } catch (error) {
      finish(400, {
        error: error instanceof Error ? error.message : "permit_failed",
      });
      return true;
    }

    async function handleCreate(): Promise<void> {
      if (method !== "POST") {
        finish(405, { error: "method_not_allowed" });
        return;
      }
      const name = typeof body.name === "string" ? body.name.trim() : "";
      const nodes = stringList(body.nodes);
      const whitelistScopes = body.whitelistScopes === undefined
        ? []
        : stringList(body.whitelistScopes);
      const polarity = body.polarity;
      const expiresAt = dateOrNull(body.expiresAt);
      if (
        !name ||
        !nodes ||
        nodes.length === 0 ||
        !whitelistScopes ||
        !Polarities.has(polarity as Polarity) ||
        expiresAt === undefined
      ) {
        finish(400, { error: "invalid_body" });
        return;
      }
      const position = Number(body.position ?? 0);
      if (!Number.isInteger(position) || position < 0) {
        finish(400, { error: "invalid_position" });
        return;
      }
      const timezone =
        typeof body.timezone === "string" ? body.timezone.trim() || null : null;
      const permit = await permits.createPermit({
        guildId,
        name,
        nodes,
        polarity: polarity as Polarity,
        position,
        expiresAt,
        timezone,
        whitelistScopes,
        privileged: actor.privileged,
      });
      finish(200, {
        permit: {
          id: permit.id,
          name: permit.name,
          number: permit.number,
        },
      });
    }

    async function handlePermit(): Promise<void> {
      const permitId = Number(permitMatch?.[2] ?? "");
      if (method === "DELETE") {
        const removed = await permits.deletePermit(guildId, permitId);
        if (!removed) {
          finish(404, { error: "permit_not_found" });
          return;
        }
        finish(200, { ok: true });
        return;
      }
      if (method !== "PATCH") {
        finish(405, { error: "method_not_allowed" });
        return;
      }

      const patch: PermitPatch = {
        privileged: actor.privileged,
      };
      if (body.name !== undefined) {
        if (typeof body.name !== "string" || !body.name.trim()) {
          finish(400, { error: "invalid_name" });
          return;
        }
        patch.name = body.name.trim();
      }
      if (body.nodes !== undefined) {
        const nodes = stringList(body.nodes);
        if (!nodes || nodes.length === 0) {
          finish(400, { error: "invalid_nodes" });
          return;
        }
        patch.nodes = nodes;
      }
      if (body.whitelistScopes !== undefined) {
        const scopes = stringList(body.whitelistScopes);
        if (!scopes) {
          finish(400, { error: "invalid_scopes" });
          return;
        }
        patch.whitelistScopes = scopes;
      }
      if (body.polarity !== undefined) {
        if (!Polarities.has(body.polarity as Polarity)) {
          finish(400, { error: "invalid_polarity" });
          return;
        }
        patch.polarity = body.polarity as Polarity;
      }
      if (body.expiresAt !== undefined) {
        const expiresAt = dateOrNull(body.expiresAt);
        if (expiresAt === undefined) {
          finish(400, { error: "invalid_expiry" });
          return;
        }
        patch.expiresAt = expiresAt;
      }
      if (body.timezone !== undefined) {
        patch.timezone =
          typeof body.timezone === "string"
            ? body.timezone.trim() || null
            : null;
      }
      if (body.schedule !== undefined) {
        if (body.schedule !== null && typeof body.schedule !== "string") {
          finish(400, { error: "invalid_schedule" });
          return;
        }
        patch.schedule =
          typeof body.schedule === "string" ? body.schedule.trim() || null : null;
      }
      if (body.conditions !== undefined) {
        patch.conditions =
          body.conditions === null
            ? null
            : (body.conditions as Prisma.InputJsonValue);
      }

      const updated = await permits.updatePermit(guildId, permitId, patch);
      if (!updated) {
        finish(404, { error: "permit_not_found_or_builtin" });
        return;
      }
      finish(200, { permit: { id: updated.id, name: updated.name } });
    }

    async function handleAssign(): Promise<void> {
      if (method !== "POST") {
        finish(405, { error: "method_not_allowed" });
        return;
      }
      const permitId = Number(assignMatch?.[2] ?? "");
      const targetType = body.targetType;
      const targetId = body.targetId;
      const expiresAt = dateOrNull(body.expiresAt);
      if (
        !TargetTypes.has(targetType as PermitTargetType) ||
        !isSnowflake(targetId) ||
        expiresAt === undefined
      ) {
        finish(400, { error: "invalid_body" });
        return;
      }
      const assignment = await permits.assignPermit(
        guildId,
        permitId,
        targetType as PermitTargetType,
        targetId,
        actor.userId,
        expiresAt,
        { privileged: actor.privileged },
      );
      finish(200, { assignment: { id: assignment.id } });
    }

    async function handleUnassign(): Promise<void> {
      if (method !== "DELETE") {
        finish(405, { error: "method_not_allowed" });
        return;
      }
      const permitId = Number(unassignMatch?.[2] ?? "");
      const assignmentId = Number(unassignMatch?.[3] ?? "");
      const assignment = await prisma.permitAssignment.findFirst({
        where: { id: assignmentId, guildId, permitId },
        select: { targetType: true, targetId: true },
      });
      if (!assignment) {
        finish(404, { error: "assignment_not_found" });
        return;
      }
      const removed = await permits.unassignPermit(
        guildId,
        permitId,
        assignment.targetType,
        assignment.targetId,
      );
      if (!removed) {
        finish(404, { error: "assignment_not_found" });
        return;
      }
      finish(200, { ok: true });
    }
  };
}
