import { error, fail, redirect } from "@sveltejs/kit";
import { z } from "zod";
import { recordAudit } from "#lib/server/audit.js";
import { requireGuildForm, requireGuildId } from "#lib/server/auth.js";
import { verifyGuildTargets } from "#lib/server/guildTargets.js";
import { getPrisma } from "#lib/server/prisma.js";
import {
  assignPermit,
  deletePermit,
  fetchPermitNodes,
  unassignPermit,
  updatePermit,
} from "#lib/server/rpc.js";
import {
  formString,
  IdSchema,
  parseDateTimeInZone,
  parseInput,
  splitList,
} from "#lib/server/validation.js";
import type { Actions, PageServerLoad } from "./$types";

const IdParam = z.coerce.number().int().positive();

const JsonField = z
  .string()
  .trim()
  .max(50_000)
  .transform((value, ctx) => {
    if (value === "") return null;
    try {
      return JSON.parse(value) as unknown;
    } catch {
      ctx.addIssue({ code: "custom", message: "Expected valid JSON." });
      return z.NEVER;
    }
  });

const PermitUpdateSchema = z.object({
  name: z.string().trim().min(1).max(64),
  nodes: z.array(z.string().min(1).max(200)).min(1).max(100),
  polarity: z.enum(["Grant", "Deny"]),
  position: z.coerce.number().int().min(0).max(100_000),
  expiresAt: z.string().trim().max(64),
  timezone: z.string().trim().max(64).nullable(),
  whitelistScopes: z.array(z.string().min(1).max(200)).max(100),
  schedule: JsonField,
  conditions: JsonField,
});

const AssignSchema = z.object({
  targetType: z.enum(["USER", "ROLE", "CHANNEL"]),
  targetId: IdSchema,
  expiresAt: z.string().trim().max(64),
});

async function loadPermit(guildId: string, permitId: number) {
  return getPrisma().permit.findFirst({
    where: { id: permitId, guildId },
    include: {
      assignments: { orderBy: { grantedAt: "desc" } },
    },
  });
}

export const load: PageServerLoad = async (event) => {
  const guildId = await requireGuildId(event);
  const parsedId = IdParam.safeParse(event.params.permitId);
  if (!parsedId.success) throw error(404, "Permit not found.");

  const [permit, nodes] = await Promise.all([
    loadPermit(guildId, parsedId.data),
    fetchPermitNodes(guildId),
  ]);
  if (!permit) throw error(404, "Permit not found.");

  return {
    nodes,
    permit: {
      id: permit.id,
      name: permit.name,
      number: permit.number,
      nodes: permit.nodes,
      polarity: permit.polarity,
      position: permit.position,
      builtin: permit.builtin,
      expiresAt: permit.expiresAt?.toISOString() ?? null,
      timezone: permit.timezone,
      whitelistScopes: permit.whitelistScopes,
      schedule: permit.schedule,
      conditions: permit.conditions,
      updatedAt: permit.updatedAt.toISOString(),
      assignments: permit.assignments.map((assignment) => ({
        id: assignment.id,
        targetType: assignment.targetType,
        targetId: assignment.targetId,
        grantedBy: assignment.grantedBy,
        grantedAt: assignment.grantedAt.toISOString(),
        expiresAt: assignment.expiresAt?.toISOString() ?? null,
      })),
    },
  };
};

export const actions: Actions = {
  update: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);

    const parsedId = IdParam.safeParse(event.params.permitId);
    if (!parsedId.success) return fail(404, { error: "Permit not found." });
    const permit = await loadPermit(guildId, parsedId.data);
    if (!permit) return fail(404, { error: "Permit not found." });
    if (permit.builtin) {
      return fail(403, { error: "Built-in permits cannot be edited." });
    }

    const parsed = parseInput(PermitUpdateSchema, {
      name: formString(data, "name"),
      nodes: splitList(formString(data, "nodes")),
      polarity: formString(data, "polarity", "Grant"),
      position: formString(data, "position", "0"),
      expiresAt: formString(data, "expiresAt"),
      timezone: formString(data, "timezone").trim() || null,
      whitelistScopes: splitList(formString(data, "whitelistScopes")),
      schedule: formString(data, "schedule"),
      conditions: formString(data, "conditions"),
    });
    if (!parsed.ok) return fail(400, { error: parsed.message });
    if (
      parsed.data.schedule !== null &&
      typeof parsed.data.schedule !== "string"
    ) {
      return fail(400, {
        error: "Schedule must be a cron string or empty.",
      });
    }
    const expiresAt = parseDateTimeInZone(
      parsed.data.expiresAt,
      parsed.data.timezone,
    );
    if (expiresAt === undefined) {
      return fail(400, {
        error: "Enter a valid expiry time in the selected timezone.",
      });
    }

    const result = await updatePermit(guildId, userId, permit.id, {
      name: parsed.data.name,
      nodes: parsed.data.nodes,
      polarity: parsed.data.polarity,
      position: parsed.data.position,
      expiresAt: expiresAt?.toISOString() ?? null,
      timezone: parsed.data.timezone,
      whitelistScopes: parsed.data.whitelistScopes,
      schedule: parsed.data.schedule,
      conditions: parsed.data.conditions,
    });
    if (!result.ok) {
      const privileged = /bot owner/i.test(result.error);
      return fail(privileged ? 403 : 502, {
        error: privileged
          ? "Only bot owners can grant * or security scopes."
          : `The bot rejected the change: ${result.error}`,
      });
    }

    await recordAudit({
      guildId,
      userId,
      action: "dashboard.permit.update",
      targetId: String(permit.id),
      targetType: "permit",
      changes: { name: parsed.data.name },
    });
    return { success: "Permit updated." };
  },

  delete: async (event) => {
    const { guildId, userId } = await requireGuildForm(event);

    const parsedId = IdParam.safeParse(event.params.permitId);
    if (!parsedId.success) return fail(404, { error: "Permit not found." });
    const permit = await loadPermit(guildId, parsedId.data);
    if (!permit) return fail(404, { error: "Permit not found." });
    if (permit.builtin) {
      return fail(403, { error: "Built-in permits cannot be deleted." });
    }

    const result = await deletePermit(guildId, userId, permit.id);
    if (!result.ok) {
      return fail(502, {
        error: `The bot rejected the change: ${result.error}`,
      });
    }
    await recordAudit({
      guildId,
      userId,
      action: "dashboard.permit.delete",
      targetId: String(permit.id),
      targetType: "permit",
      changes: { name: permit.name, number: permit.number },
    });
    throw redirect(303, `/guilds/${guildId}/permits`);
  },

  assign: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);

    const parsedId = IdParam.safeParse(event.params.permitId);
    if (!parsedId.success) return fail(404, { error: "Permit not found." });
    const permit = await loadPermit(guildId, parsedId.data);
    if (!permit) return fail(404, { error: "Permit not found." });

    const parsed = parseInput(AssignSchema, {
      targetType: formString(data, "targetType"),
      targetId: formString(data, "targetId"),
      expiresAt: formString(data, "expiresAt"),
    });
    if (!parsed.ok) return fail(400, { error: parsed.message });
    const expiresAt = parseDateTimeInZone(
      parsed.data.expiresAt,
      permit.timezone,
    );
    if (expiresAt === undefined) {
      return fail(400, {
        error: "Enter a valid expiry time in this permit's timezone.",
      });
    }
    if (permit.builtin && parsed.data.targetType !== "USER") {
      return fail(400, {
        error: "Built-in permits can only be assigned to users.",
      });
    }
    if (parsed.data.targetType !== "USER") {
      const target = await verifyGuildTargets(
        guildId,
        parsed.data.targetType === "ROLE"
          ? { roles: [parsed.data.targetId] }
          : { channels: [parsed.data.targetId] },
      );
      if (!target.ok) return fail(target.status, { error: target.message });
    }

    const result = await assignPermit(
      guildId,
      userId,
      permit.id,
      parsed.data.targetType,
      parsed.data.targetId,
      expiresAt?.toISOString() ?? null,
    );
    if (!result.ok) {
      const duplicate = /unique|already|exists/i.test(result.error);
      return fail(duplicate ? 409 : 502, {
        error: duplicate
          ? "That target is already assigned to this permit."
          : `The bot rejected the assignment: ${result.error}`,
      });
    }

    await recordAudit({
      guildId,
      userId,
      action: "dashboard.permit.assign",
      targetId: parsed.data.targetId,
      targetType: parsed.data.targetType.toLowerCase(),
      changes: { permitId: permit.id, permit: permit.name },
    });
    return { success: "Assignment created." };
  },

  unassign: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);

    const parsedId = IdParam.safeParse(event.params.permitId);
    if (!parsedId.success) return fail(404, { error: "Permit not found." });
    const permit = await loadPermit(guildId, parsedId.data);
    if (!permit) return fail(404, { error: "Permit not found." });

    const assignmentId = z.coerce
      .number()
      .int()
      .positive()
      .safeParse(formString(data, "assignmentId"));
    if (!assignmentId.success) {
      return fail(400, { error: "Invalid assignment." });
    }

    const result = await unassignPermit(
      guildId,
      userId,
      permit.id,
      assignmentId.data,
    );
    if (!result.ok) {
      return fail(502, {
        error: `The bot rejected the change: ${result.error}`,
      });
    }

    await recordAudit({
      guildId,
      userId,
      action: "dashboard.permit.unassign",
      targetId: String(assignmentId.data),
      targetType: "permit_assignment",
      changes: { permitId: permit.id, permit: permit.name },
    });
    return { success: "Assignment removed." };
  },
};
