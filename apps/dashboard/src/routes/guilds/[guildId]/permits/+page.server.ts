import { fail, redirect } from "@sveltejs/kit";
import { z } from "zod";
import { recordAudit } from "#lib/server/audit.js";
import { requireGuildForm, requireGuildId } from "#lib/server/auth.js";
import { getPrisma } from "#lib/server/prisma.js";
import { createPermit, fetchPermitNodes } from "#lib/server/rpc.js";
import {
  formString,
  parseDateTimeInZone,
  parseInput,
  splitList,
} from "#lib/server/validation.js";
import type { Actions, PageServerLoad } from "./$types";

const PermitPageSize = 100;

const PermitCreateSchema = z.object({
  name: z.string().trim().min(1).max(64),
  nodes: z.array(z.string().min(1).max(200)).min(1).max(100),
  polarity: z.enum(["Grant", "Deny"]),
  position: z.coerce.number().int().min(0).max(100_000),
  expiresAt: z.string().trim().max(64),
  timezone: z.string().trim().max(64).nullable(),
  whitelistScopes: z.array(z.string().min(1).max(200)).max(100),
});

export const load: PageServerLoad = async (event) => {
  const guildId = await requireGuildId(event);
  const [permitRows, nodes] = await Promise.all([
    getPrisma().permit.findMany({
      where: { guildId },
      orderBy: { position: "asc" },
      include: { _count: { select: { assignments: true } } },
      take: PermitPageSize + 1,
    }),
    fetchPermitNodes(guildId),
  ]);
  const hasMorePermits = permitRows.length > PermitPageSize;

  return {
    permits: permitRows.slice(0, PermitPageSize).map((permit) => ({
      id: permit.id,
      name: permit.name,
      number: permit.number,
      nodes: permit.nodes,
      polarity: permit.polarity,
      position: permit.position,
      builtin: permit.builtin,
      expiresAt: permit.expiresAt?.toISOString() ?? null,
      assignments: permit._count.assignments,
    })),
    nodes,
    permitLimit: PermitPageSize,
    hasMorePermits,
  };
};

export const actions: Actions = {
  create: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);

    const parsed = parseInput(PermitCreateSchema, {
      name: formString(data, "name"),
      nodes: splitList(formString(data, "nodes")),
      polarity: formString(data, "polarity", "Grant"),
      position: formString(data, "position", "0"),
      expiresAt: formString(data, "expiresAt"),
      timezone: formString(data, "timezone").trim() || null,
      whitelistScopes: splitList(formString(data, "whitelistScopes")),
    });
    if (!parsed.ok) return fail(400, { error: parsed.message });

    const expiresAt = parseDateTimeInZone(
      parsed.data.expiresAt,
      parsed.data.timezone,
    );
    if (expiresAt === undefined) {
      return fail(400, {
        error: "Enter a valid expiry time in the selected timezone.",
      });
    }

    const result = await createPermit(guildId, userId, {
      name: parsed.data.name,
      nodes: parsed.data.nodes,
      polarity: parsed.data.polarity,
      position: parsed.data.position,
      expiresAt: expiresAt?.toISOString() ?? null,
      timezone: parsed.data.timezone,
      whitelistScopes: parsed.data.whitelistScopes,
    });
    if (!result.ok) {
      const privileged = /bot owner/i.test(result.error);
      return fail(privileged ? 403 : 502, {
        error: privileged
          ? "Only bot owners can create permits containing * or security scopes."
          : `The bot rejected the permit: ${result.error}`,
      });
    }

    const created = result.data.permit;
    await recordAudit({
      guildId,
      userId,
      action: "dashboard.permit.create",
      targetId: String(created.id),
      targetType: "permit",
      changes: { name: created.name, number: created.number },
    });
    throw redirect(303, `/guilds/${guildId}/permits/${created.id}`);
  },
};
