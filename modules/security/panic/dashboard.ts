import type { ModuleRpcContext, ModuleServices } from "@lumi/module-kit";
import { formatTimestamp } from "@lumi/ui";
import { z } from "zod";
import { authorizeDashboardActor } from "../../shared/dashboard-auth.js";
import {
  notifyGuildOwner,
  readModuleConfig,
  securityCard,
  sendSecurityLog,
} from "../../shared/security.js";
import { endLockdown, engageLockdown, expireIfDue, readLockdown } from "./state.js";

const ModuleName = "panic";
const Path = "/api/v1/guilds/:guildId/security/panic";

const PanicConfigSchema = z.object({
  durationMinutes: z.number().int().min(1).max(1440).default(30),
  notifyOwners: z.boolean().default(true),
  lockedModules: z.array(z.string()).max(20).default(["mod"]),
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function handlePanicRead(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<void> {
  const guildId = ctx.params.guildId ?? "";
  await expireIfDue(services, guildId).catch(() => false);
  const state = await readLockdown(services, guildId);
  ctx.finish(200, {
    panic: state
      ? {
          ...state,
          startedAtIso: new Date(state.startedAt).toISOString(),
          untilIso: new Date(state.until).toISOString(),
        }
      : null,
  });
}

export async function handlePanicStart(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<void> {
  const body = await ctx.readJsonBody().catch(() => null);
  if (!isRecord(body)) {
    ctx.finish(400, { error: "invalid_body" });
    return;
  }
  const actor = await authorizeDashboardActor(
    services,
    ctx.params.guildId ?? "",
    body.actorId,
  );
  if (!actor.ok) {
    ctx.finish(actor.status, { error: actor.error });
    return;
  }

  const minutes = Number(body.minutes);
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440 || !reason) {
    ctx.finish(400, { error: "invalid_body" });
    return;
  }

  const read = await readModuleConfig(
    services,
    actor.actor.guild.id,
    ModuleName,
    PanicConfigSchema,
    ModuleName,
  );
  const config = read.ok ? read.config : PanicConfigSchema.parse({});

  const state = await engageLockdown(services, actor.actor.guild.id, {
    minutes,
    reason,
    by: actor.actor.userId,
    lockedModules: config.lockedModules,
  });
  if (!state) {
    ctx.finish(409, { error: "panic_already_active" });
    return;
  }

  await sendSecurityLog(
    services,
    actor.actor.guild.id,
    securityCard(
      "Panic mode engaged",
      [
        {
          rows: [
            { label: "Reason", value: reason },
            { label: "Started by", value: actor.actor.userId },
            {
              label: "Until",
              value: formatTimestamp(new Date(state.until), "R"),
            },
            {
              label: "Locked modules",
              value: state.lockedModules.join(", ") || "None",
            },
          ],
        },
      ],
      { accent: "danger" },
    ),
  );
  if (config.notifyOwners) {
    await notifyGuildOwner(
      services,
      actor.actor.guild,
      [
        { label: "Server", value: actor.actor.guild.name },
        { label: "Reason", value: reason },
        {
          label: "Until",
          value: formatTimestamp(new Date(state.until), "R"),
        },
      ],
      "Panic mode engaged",
      { accent: "danger" },
    );
  }

  ctx.finish(200, { panic: { untilIso: new Date(state.until).toISOString() } });
}

export async function handlePanicEnd(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<void> {
  const body = await ctx.readJsonBody().catch(() => null);
  if (!isRecord(body)) {
    ctx.finish(400, { error: "invalid_body" });
    return;
  }
  const actor = await authorizeDashboardActor(
    services,
    ctx.params.guildId ?? "",
    body.actorId,
  );
  if (!actor.ok) {
    ctx.finish(actor.status, { error: actor.error });
    return;
  }

  await endLockdown(services, actor.actor.guild.id);
  await sendSecurityLog(
    services,
    actor.actor.guild.id,
    securityCard("Panic mode ended", [
      {
        rows: [{ label: "Ended by", value: actor.actor.userId }],
      },
    ]),
  );
  ctx.finish(200, { ok: true });
}

export const PanicRoutes = [
  { path: Path, method: "GET", handler: handlePanicRead },
  { path: Path, method: "POST", handler: handlePanicStart },
  { path: Path, method: "DELETE", handler: handlePanicEnd },
] as const;
